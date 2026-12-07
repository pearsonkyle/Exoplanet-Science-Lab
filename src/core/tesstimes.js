// Individual mid-transit times from space light curves (the ESL TESS timing survey, tools/tess/tess_times.mjs).
//
// Input: windows of ±3 transit durations around every predicted transit of one planet, already flattened (the
// photometry page's preparation, src/photometry/prep.js prepareParts). Per planet:
//   1. the transit shape (Rp/R★, a/R★, i, quadratic limb darkening with a Gaussian prior from the TESS-band table)
//      fitted jointly to every window, with a linear ephemeris, each window with its own normalisation and slope
//      integrated out analytically (buildProblem's per-epoch a1 and regressors);
//   2. each transit's mid-time from its own window with that shape fixed: the marginal posterior of Tc on a grid
//      (normalisation and slope integrated out, so this is the exact one-parameter posterior, no sampler), with the
//      window's errors scaled so that its reduced chi-square is one and the result widened by the time-averaging
//      beta of its residuals (red noise; Pont et al. 2006, Winn et al. 2008);
//   3. the windows shifted by a quadratic ephemeris through the measured times and the shape fitted again (a
//      decaying orbit does not smear it), then step 2 once more;
//   4. flags: partial coverage, a nearby planet's transit, low signal, a posterior at the edge of its grid, and
//      times more than 5 sigma from an ephemeris through the others.
// Times stay in the system of the input (BJD_TDB for TESS: TIME + BJDREFI + BJDREFF). No DOM, no network.
import { buildProblem } from './model.js';
import { nelderMead } from './gp.js';
import { fitEphemeris } from './ephemeris.js';

const fin = Number.isFinite;
const TREF = 2457000;   // times inside the fit are relative to this (the TESS reference), for the model's arithmetic

/** Weighted straight line through (x, y): chi-square of the best line (the window without a transit). */
function chi2Line(x, y, e) {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < x.length; i++) { const w = 1 / (e[i] * e[i]); sw += w; sx += w * x[i]; sy += w * y[i]; sxx += w * x[i] * x[i]; sxy += w * x[i] * y[i]; }
  const d = sw * sxx - sx * sx, b = d ? (sw * sxy - sx * sy) / d : 0, a = (sy - b * sx) / sw;
  let c = 0; for (let i = 0; i < x.length; i++) c += ((y[i] - a - b * x[i]) / e[i]) ** 2;
  return c;
}

/**
 * Time-averaging beta (Winn et al. 2008): the residuals binned to 5 ... 30 min, their scatter over the white-noise
 * expectation sigma_1 / sqrt(N) sqrt(M / (M - 1)), averaged over the bin sizes, at least 1.
 */
export function betaFactor(t, r, cadenceDays, minutes = [5, 10, 15, 20, 30]) {
  const n = r.length; if (n < 20) return 1;
  let m = 0; for (const v of r) m += v; m /= n;
  let s1 = 0; for (const v of r) s1 += (v - m) ** 2; s1 = Math.sqrt(s1 / n);
  const out = [];
  for (const min of minutes) {
    const N = Math.round(min / 1440 / cadenceDays); if (N < 2) continue;
    const bins = []; let k = 0;
    while (k < n) { let j = k, sum = 0; while (j < n && t[j] - t[k] < N * cadenceDays) { sum += r[j]; j++; } if (j - k >= Math.max(2, N / 2)) bins.push(sum / (j - k)); k = j; }
    const M = bins.length; if (M < 4) continue;
    let bm = 0; for (const v of bins) bm += v; bm /= M; let sN = 0; for (const v of bins) sN += (v - bm) ** 2; sN = Math.sqrt(sN / M);
    out.push(sN / ((s1 / Math.sqrt(N)) * Math.sqrt(M / (M - 1))));
  }
  return out.length ? Math.max(1, out.reduce((a, b) => a + b, 0) / out.length) : 1;
}

/** The data of a set of windows in buildProblem's form: one epoch per window, a slope regressor (t - tc) / half-width. */
function windowData(wins, shifts = null) {
  let N = 0; for (const w of wins) N += w.t.length;
  const t = new Float64Array(N), f = new Float64Array(N), e = new Float64Array(N), ep = new Int32Array(N), x = new Float64Array(N);
  let k = 0;
  wins.forEach((w, s) => {
    const half = Math.max(1e-6, (w.t[w.t.length - 1] - w.t[0]) / 2), mid = (w.t[w.t.length - 1] + w.t[0]) / 2, sh = shifts ? shifts[s] : 0;
    for (let i = 0; i < w.t.length; i++, k++) { t[k] = w.t[i] - TREF - sh; f[k] = w.f[i]; e[k] = w.e[i]; ep[k] = s; x[k] = (w.t[i] - mid) / half; }
  });
  return { t, f, e, epoch: ep, regressors: [x] };
}

/** Exposure averaging: sub-samples so each step is under ~a third of ingress (model.js autoSupersample's rule, made odd). */
function supersampleFor(exptimeDays, shape) {
  if (!(exptimeDays > 0)) return 1;
  const ingress = Math.max(5 / 1440, (shape.per / Math.PI) * shape.rprs / shape.ars);   // rough ingress duration
  const n = Math.ceil(exptimeDays / (ingress / 3)); return n <= 1 ? 1 : n | 1;
}

/**
 * Fit the transit shape to every window jointly (linear ephemeris free).
 * wins: [{ t (BJD), f, e, tc (predicted), exptime (days) }] of one cadence; shape0: { rprs, ars, inc, ecc, omega, per,
 * tmid, ld: [u1, u2], ldSigma }; opts.shifts: per-window time shifts to remove (step 3).
 * Returns { values (rprs, ars, inc, ld0, ld1, per, tmid, ecc, omega), chi2, n, evals }.
 */
export function fitShape(wins, shape0, opts = {}) {
  const data = windowData(wins, opts.shifts), exptime = opts.exptime ?? wins[0].exptime ?? 0;
  const base = { rprs: shape0.rprs, ars: shape0.ars, inc: shape0.inc, ecc: shape0.ecc || 0, omega: shape0.omega ?? 90, per: shape0.per, tmid: shape0.tmid - TREF, ld0: shape0.ld[0], ld1: shape0.ld[1] };
  const keys = ['rprs', 'ars', 'inc', 'ld0', 'ld1', 'tmid', 'per'];
  const scale = { rprs: 0.01, ars: 0.3, inc: 1, ld0: 0.1, ld1: 0.1, tmid: 2 / 1440, per: 2 / 1440 / Math.max(1, (data.t[data.t.length - 1] - data.t[0]) / base.per) };
  const lo = { rprs: 0.005, ars: 1.2, inc: 50, ld0: -1, ld1: -1, tmid: -Infinity, per: 0 }, hi = { rprs: 0.6, ars: 200, inc: 90, ld0: 2, ld1: 2, tmid: Infinity, per: Infinity };
  const prob = buildProblem({ data, values: base, ldLaw: 'quadratic', free: keys.map((key) => ({ key, prior: { type: 'uniform', a: lo[key], b: hi[key] } })), exptime, supersample: supersampleFor(exptime, base) });
  const sig = shape0.ldSigma ?? 0.1, theta = new Float64Array(keys.length);
  const toTheta = (x) => { keys.forEach((k, i) => (theta[i] = base[k] + x[i] * scale[k])); return theta; };
  const cost = (x) => {
    const th = toTheta(x);
    for (let i = 0; i < keys.length; i++) if (!(th[i] >= lo[keys[i]] && th[i] <= hi[keys[i]])) return 1e30;
    if (th[3] + th[4] > 1 || th[3] < 0) return 1e30;                                 // quadratic law: positive, darkening to the limb
    const l = prob.loglike(th); if (!(l > -1e90)) return 1e30;
    return -l + 0.5 * (((th[3] - shape0.ld[0]) / sig) ** 2 + ((th[4] - shape0.ld[1]) / sig) ** 2);
  };
  let x = new Array(keys.length).fill(0), best = { f: cost(x) }, evals = 0;
  for (let r = 0; r < (opts.restarts ?? 6); r++) { const o = nelderMead(cost, x, 1, opts.maxEvals ?? 3000, 1e-8); evals += o.evals; if (o.f <= best.f) { best = o; x = o.x; } }
  const th = toTheta(best.x), d = prob.detail(th), values = { ...base };
  keys.forEach((k, i) => (values[k] = th[i])); values.tmid += TREF;
  return { values, chi2: d.chi2, n: data.t.length, evals };
}

/**
 * One window's mid-transit time with the shape fixed: the marginal posterior of Tc on a grid. win: { t (BJD), f, e,
 * tc (predicted), exptime }; shape: fitShape's values. opts: { t14 (days), errScale: true, beta: true }.
 * Returns { tc, e, eWhite, beta, chi2r, n, dchi2 (transit against a straight line), edge (posterior reaches the grid's
 * end), lo, hi (16th, 84th percentiles) } in BJD.
 */
export function fitMidTime(win, shape, opts = {}) {
  const t14 = opts.t14, n = win.t.length, exptime = opts.exptime ?? win.exptime ?? 0;
  const values = { ...shape, tmid: win.tc - TREF };
  const mk = (scaleE) => buildProblem({ data: { ...windowData([{ ...win, e: Float64Array.from(win.e, (v) => v * scaleE) }]) }, values, ldLaw: 'quadratic', free: [{ key: 'tmid', prior: { type: 'uniform', a: -1e9, b: 1e9 } }], exptime, supersample: supersampleFor(exptime, shape) });
  const grid = (prob, c, half, m) => { const xs = new Float64Array(m), ls = new Float64Array(m); for (let i = 0; i < m; i++) { xs[i] = c - half + (2 * half * i) / (m - 1); ls[i] = prob.loglike([xs[i]]); } return { xs, ls }; };
  const stats = ({ xs, ls }) => {
    let mx = -Infinity, im = 0; for (let i = 0; i < ls.length; i++) if (ls[i] > mx) { mx = ls[i]; im = i; }
    const w = Float64Array.from(ls, (l) => Math.exp(l - mx)); let s = 0, s1 = 0; for (let i = 0; i < w.length; i++) { s += w[i]; s1 += w[i] * xs[i]; }
    const mean = s1 / s; let s2 = 0; for (let i = 0; i < w.length; i++) s2 += w[i] * (xs[i] - mean) ** 2;
    let c = 0, lo = NaN, hi = NaN; for (let i = 0; i < w.length; i++) { c += w[i] / s; if (!(lo === lo) && c >= 0.1587) lo = xs[i]; if (!(hi === hi) && c >= 0.8413) hi = xs[i]; }
    return { mean, sd: Math.sqrt(s2 / s), best: xs[im], im, lo, hi, edge: (w[0] > 1e-3 || w[w.length - 1] > 1e-3) };
  };
  // coarse: ±0.3 T14 (or 1 h) around the prediction; fine: ±10 sigma around the peak
  let prob = mk(1); const c0 = win.tc - TREF, half0 = Math.min(0.3 * t14, 1 / 24);
  let g = stats(grid(prob, c0, half0, 241));
  const fine = (p, s) => stats(grid(p, s.best, Math.max(10 * s.sd, 2 * (2 * half0) / 240), 301));
  let st = fine(prob, g);
  // errors scaled to a reduced chi-square of one (a1, slope and Tc fitted)
  const d0 = prob.detail([st.best]), chi2r = d0.chi2 / Math.max(1, n - 3), k = opts.errScale === false ? 1 : Math.sqrt(Math.max(1, chi2r));
  if (k > 1) { prob = mk(k); st = fine(prob, st); }
  const dd = prob.detail([st.best]), res = Float64Array.from(win.f, (v, i) => v - dd.model[i]);
  const cad = (win.t[n - 1] - win.t[0]) / Math.max(1, n - 1), beta = opts.beta === false ? 1 : betaFactor(win.t, res, opts.cadence ?? cad);
  const xs = Float64Array.from(win.t, (v) => v), dchi2 = chi2Line(xs.map((v) => v - win.tc), win.f, win.e) - d0.chi2;
  return { tc: st.mean + TREF, e: st.sd * beta, eWhite: st.sd, beta, chi2r, n, dchi2, edge: g.edge && Math.abs(st.best - c0) > 0.9 * half0 || st.edge, lo: st.lo + TREF, hi: st.hi + TREF, scale: k };
}

/**
 * Flags of the measured times. rows: [{ epoch, tc, e, coverage, before, after, overlaps, dchi2, edge }]. A row is 'bad'
 * (left out of the timing source, kept in the product) when its signal is low, its posterior reaches the grid's end, or
 * it lies more than `clip` sigma from a quadratic ephemeris through the others (iterated); 'partial' and 'overlap' are
 * kept with their flag.
 */
export function flagTimes(rows, { t14, cadence, clip = 5, minDchi2 = 30 } = {}) {
  for (const r of rows) {
    const f = [];
    const cad = r.exptime || cadence; if (r.coverage < 0.75 || r.before * cad < 0.5 * t14 || r.after * cad < 0.5 * t14) f.push('partial transit');
    if (r.overlaps && r.overlaps.length) f.push(`overlaps ${r.overlaps.join(', ')}`);
    r.flags = f; r.bad = [];
    if (!(r.dchi2 >= minDchi2)) r.bad.push('low signal');
    if (r.edge) r.bad.push('posterior at the grid edge');
    if (!(r.e > 0) || r.e > t14 / 4) r.bad.push('uncertainty over T14/4');
  }
  for (let it = 0; it < 5; it++) {
    const ok = rows.filter((r) => !r.bad.length); if (ok.length < 4) break;
    const order = ok.length >= 8 && ok[ok.length - 1].epoch - ok[0].epoch > 300 ? 2 : 1;
    const q = fitEphemeris(ok.map((r) => r.epoch), ok.map((r) => r.tc), ok.map((r) => r.e), order);
    // scale of the scatter: robust (median absolute O - C over the errors), so an outlier does not hide itself
    const z = ok.map((r) => Math.abs(r.tc - q.model(r.epoch)) / r.e).sort((a, b) => a - b), s = Math.max(1, 1.4826 * z[z.length >> 1]);
    let changed = false;
    for (const r of rows) { r.oc = r.tc - q.model(r.epoch); if (!r.bad.length && Math.abs(r.oc) / (r.e * s) > clip) { r.bad.push(`${clip}σ from the ephemeris`); changed = true; } }
    if (!changed) break;
  }
  return rows;
}

/**
 * The whole per-planet measurement (steps 1 to 4). wins: [{ t, f, e, tc, epoch, exptime, coverage, before, after,
 * overlaps, sector, author }] (BJD_TDB); planet: { name, per, tmid, t14, rprs, ars, inc, ecc, omega, ld: [u1, u2] }.
 * Windows of different cadence get their own shape fit only for exposure averaging; the shape is fitted on the
 * shortest cadence. Returns { shape, rows: [{ planet, epoch, tc, e, eWhite, beta, chi2r, n, coverage, sector, author,
 * exptime, flags, bad, oc }], iterations }.
 */
export function measureTimes(wins, planet, opts = {}) {
  if (!wins.length) return { shape: null, rows: [] };
  const exps = [...new Set(wins.map((w) => w.exptime))].sort((a, b) => a - b), shortest = wins.filter((w) => w.exptime === exps[0]);
  const shape0 = { ...planet, ld: planet.ld || [0.3, 0.2] };
  let S = fitShape(shortest, shape0, { exptime: exps[0], maxEvals: opts.maxEvals });
  let rows = [];
  const measure = () => wins.map((w) => {
    const r = fitMidTime(w, S.values, { t14: planet.t14, exptime: w.exptime });
    return { planet: planet.name, epoch: w.epoch, tc: r.tc, e: r.e, eWhite: r.eWhite, beta: r.beta, chi2r: r.chi2r, n: r.n, dchi2: r.dchi2, edge: r.edge, coverage: w.coverage, before: w.before, after: w.after, overlaps: w.overlaps || [], sector: w.sector, author: w.author, exptime: w.exptime };
  });
  rows = measure();
  for (let it = 0; it < (opts.iterations ?? 1); it++) {
    flagTimes(rows, { t14: planet.t14, cadence: exps[0] });
    // shift the windows by a quadratic ephemeris through the good times, less the linear one of the shape fit (a
    // decaying orbit), then refit. Not by each window's own measured time: that would align the noise and sharpen
    // the ingress (a/R★ biased high by ~3% in the injection test).
    const ok = rows.filter((r) => !r.bad.length), lin = (E) => S.values.tmid + E * S.values.per;
    let curve = () => 0;
    if (ok.length >= 8) { const q = fitEphemeris(ok.map((r) => r.epoch), ok.map((r) => r.tc), ok.map((r) => r.e), 2); curve = (E) => q.model(E) - lin(E); }
    const shifts = shortest.map((w) => curve(w.epoch));
    S = fitShape(shortest, { ...shape0, ...S.values, ld: [S.values.ld0, S.values.ld1] }, { exptime: exps[0], shifts, maxEvals: opts.maxEvals, restarts: 3 });
    rows = measure();
  }
  flagTimes(rows, { t14: planet.t14, cadence: exps[0] });
  return { shape: S.values, chi2: S.chi2, n: S.n, rows };
}
