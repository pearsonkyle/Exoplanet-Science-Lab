// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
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
//   4. flags: partial coverage, a nearby planet's transit, low signal (Δχ² under 30, or a detection under 3σ with the
//      errors scaled as the time's), a posterior at the edge of its grid, and
//      times more than 5 sigma from an ephemeris through the others.
// Times stay in the system of the input (BJD_TDB for TESS: TIME + BJDREFI + BJDREFF). No DOM, no network.
import { buildProblem } from './model.js';
import { nelderMead } from './gp.js';
import { fitEphemeris } from './ephemeris.js';
import { durationT14, ocAt, transitDistance } from './lcprep.js';
import { transitSnr } from './tessproducts.js';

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
  if (!d) throw new Error(`transit shape could not be evaluated (Rp/R★ ${base.rprs}, a/R★ ${base.ars}, i ${base.inc}): a geometry value is missing or impossible`);
  keys.forEach((k, i) => (values[k] = th[i])); values.tmid += TREF;
  return { values, chi2: d.chi2, n: data.t.length, evals };
}

/**
 * One window's mid-transit time with the shape fixed: the marginal posterior of Tc on a grid. win: { t (BJD), f, e,
 * tc (predicted), exptime }; shape: fitShape's values. opts: { t14 (days), errScale: true, beta: true }.
 * Returns { tc, e, eWhite, beta, chi2r, n, dchi2 (transit against a straight line), edge (posterior reaches the grid's
 * end), wide (the transit was found beyond the first grid, by the wider search), lo, hi (16th, 84th percentiles) } in BJD.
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
  // a transit that is not where the ephemeris puts it (timing variations of hours: HD 28109 c) leaves the posterior at
  // the end of that grid. The search then goes as far as the window covers the whole transit (opts.maxShift, days;
  // else the window's margin less 0.6 T14), in steps of T14/60, and is taken only when a clear transit is there (Δχ²
  // against a straight line of wideDchi2, 30, or more): a window that holds only noise keeps its flag.
  let wide = false;
  if (g.edge && opts.wide !== false) {
    const reach = opts.maxShift ?? Math.min(win.tc - win.t[0], win.t[n - 1] - win.tc) - 0.6 * t14;
    if (reach > 1.5 * half0) {
      const gw = stats(grid(prob, c0, reach, Math.min(4001, 2 * Math.ceil(reach / (t14 / 60)) + 1))), xs0 = Float64Array.from(win.t, (v) => v - win.tc);
      if (Math.abs(gw.best - c0) > half0 && chi2Line(xs0, win.f, win.e) - prob.detail([gw.best]).chi2 >= (opts.wideDchi2 ?? 30)) {
        // a grid of the usual width about the place found
        const g2 = stats(grid(prob, gw.best, half0, 241)); if (!(Math.abs(g2.best - gw.best) > 0.9 * half0)) { g = { ...g2, edge: false }; wide = true; }
      }
    }
  }
  // the fine grid spans ±10 sigma of the posterior; when the posterior still reaches its ends (the width was taken from a
  // narrower posterior: before the errors were scaled, or a coarse grid that held it in one step), it is widened, up to
  // the coarse grid's own half-width
  const fine = (p, s, k = 1) => {
    let half = Math.max(10 * s.sd * k, 2 * (2 * half0) / 240), r = stats(grid(p, s.best, half, 301));
    for (let i = 0; i < 6 && r.edge && half < half0; i++) { half = Math.min(half0, half * 3); r = stats(grid(p, r.best, half, 301)); }
    return r;
  };
  let st = fine(prob, g);
  // errors scaled to a reduced chi-square of one (a1, slope and Tc fitted)
  const d0 = prob.detail([st.best]), chi2r = d0.chi2 / Math.max(1, n - 3), k = opts.errScale === false ? 1 : Math.sqrt(Math.max(1, chi2r));
  if (k > 1) { prob = mk(k); st = fine(prob, st, k); }
  const dd = prob.detail([st.best]), res = Float64Array.from(win.f, (v, i) => v - dd.model[i]);
  const cad = (win.t[n - 1] - win.t[0]) / Math.max(1, n - 1), beta = opts.beta === false ? 1 : betaFactor(win.t, res, opts.cadence ?? cad);
  const xs = Float64Array.from(win.t, (v) => v), dchi2 = chi2Line(xs.map((v) => v - win.tc), win.f, win.e) - d0.chi2;
  return { tc: st.mean + TREF, e: st.sd * beta, eWhite: st.sd, beta, chi2r, n, dchi2, edge: g.edge && Math.abs(st.best - c0) > 0.9 * half0 || st.edge, wide, lo: st.lo + TREF, hi: st.hi + TREF, scale: k };
}

/**
 * Flags of the measured times. rows: [{ epoch, tc, e, coverage, before, after, overlaps, dchi2, edge }]. A row is 'bad'
 * (left out of the timing source, kept in the product) when its signal is low (Δχ² under minDchi2 against a straight
 * line, or under minSnr σ once the errors are scaled to a reduced χ² of one and by β: tessproducts.transitSnr), its posterior reaches the grid's end, or
 * it lies more than `clip` sigma from a quadratic ephemeris through the others (iterated); 'partial' and 'overlap' are
 * kept with their flag.
 */
export function flagTimes(rows, { t14, cadence, clip = 5, minDchi2 = 30, minSnr = 3 } = {}) {
  for (const r of rows) {
    const f = [];
    const cad = r.exptime || cadence; if (r.coverage < 0.75 || r.before * cad < 0.5 * t14 || r.after * cad < 0.5 * t14) f.push('partial transit');
    if (r.overlaps && r.overlaps.length) f.push(`overlaps ${r.overlaps.join(', ')}`);
    r.flags = f; r.bad = [];
    if (!(r.dchi2 >= minDchi2)) r.bad.push('low signal');
    // the same Δχ² with the window's errors scaled as its time's are (reduced χ², red-noise β): under 3σ the dip may be noise
    else if (r.chi2r !== undefined && transitSnr(r) < minSnr) r.bad.push(`detection under ${minSnr}σ`);
    if (r.edge) r.bad.push('posterior at the grid edge');
    if (!(r.e > 0) || r.e > t14 / 4) r.bad.push('uncertainty over T14/4');
  }
  for (let it = 0; it < 5; it++) {
    const ok = rows.filter((r) => !r.bad.length); if (ok.length < 4) break;
    const order = ok.length >= 8 && ok[ok.length - 1].epoch - ok[0].epoch > 300 ? 2 : 1;
    const q = fitEphemeris(ok.map((r) => r.epoch), ok.map((r) => r.tc - (r.placed || 0)), ok.map((r) => r.e), order);
    // scale of the scatter: robust (median absolute O - C over the errors), so an outlier does not hide itself
    const z = ok.map((r) => Math.abs(r.tc - (r.placed || 0) - q.model(r.epoch)) / r.e).sort((a, b) => a - b), s = Math.max(1, 1.4826 * z[z.length >> 1]);
    let changed = false;
    for (const r of rows) { r.oc = r.tc - q.model(r.epoch); if (!r.bad.length && Math.abs(r.oc - (r.placed || 0)) / (r.e * s) > clip) { r.bad.push(`${clip}σ from the ephemeris`); changed = true; } }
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
  // windows placed off the linear ephemeris (w.oc, days: a planet with a table of its departures, lcprep.js ocAt) are
  // moved back by that for the shape fit, and the outlier test is made on the times less it
  const oc0 = shortest.map((w) => w.oc || 0), moved = wins.some((w) => w.oc);
  let S = fitShape(shortest, shape0, { exptime: exps[0], maxEvals: opts.maxEvals, shifts: moved ? oc0 : null });
  let rows = [], wandering = false;
  const measure = () => wins.map((w) => {
    const r = fitMidTime(w, S.values, { t14: planet.t14, exptime: w.exptime });
    return { planet: planet.name, epoch: w.epoch, tc: r.tc, e: r.e, eWhite: r.eWhite, beta: r.beta, chi2r: r.chi2r, n: r.n, dchi2: r.dchi2, edge: r.edge, wide: r.wide, coverage: w.coverage, before: w.before, after: w.after, overlaps: w.overlaps || [], sector: w.sector, author: w.author, exptime: w.exptime, placed: w.oc || 0 };
  });
  rows = measure();
  for (let it = 0; it < (opts.iterations ?? 1); it++) {
    flagTimes(rows, { t14: planet.t14, cadence: exps[0] });
    // shift the windows by a quadratic ephemeris through the good times, less the linear one of the shape fit (a
    // decaying orbit), then refit. Not by each window's own measured time: that would align the noise and sharpen
    // the ingress (a/R★ biased high by ~3% in the injection test).
    const ok = rows.filter((r) => !r.bad.length), lin = (E) => S.values.tmid + E * S.values.per;
    let curve = () => 0, wander = false;
    if (ok.length >= 8) { const q = fitEphemeris(ok.map((r) => r.epoch), ok.map((r) => r.tc - r.placed), ok.map((r) => r.e), 2); curve = (E) => q.model(E) - lin(E); }
    // real timing variations (the good times scatter about that curve by over 5 of their errors, robustly, and by more
    // than a tenth of the duration): then each timed window is moved by its own time, since a smear of that size
    // harms the shape more than aligning the noise does, and the shape is fitted from the catalogue's again
    if (ok.length >= 4) { const res = ok.map((r) => r.tc - r.placed - lin(r.epoch) - curve(r.epoch)), z = res.map((v, i) => Math.abs(v) / ok[i].e).sort((a, b) => a - b), ab = res.map(Math.abs).sort((a, b) => a - b); wander = 1.4826 * z[z.length >> 1] > 5 && ab[ab.length >> 1] > 0.1 * planet.t14; }
    const own = new Map(ok.map((r) => [r.epoch + ':' + r.sector, r.tc - lin(r.epoch)]));
    const shifts = shortest.map((w, i) => (wander && own.has(w.epoch + ':' + w.sector) ? own.get(w.epoch + ':' + w.sector) : curve(w.epoch) + oc0[i]));
    S = fitShape(wander ? shortest.filter((w) => own.has(w.epoch + ':' + w.sector)) : shortest, wander ? { ...shape0, per: S.values.per, tmid: S.values.tmid } : { ...shape0, ...S.values, ld: [S.values.ld0, S.values.ld1] }, { exptime: exps[0], shifts: wander ? shifts.filter((_, i) => own.has(shortest[i].epoch + ':' + shortest[i].sector)) : shifts, maxEvals: opts.maxEvals, restarts: wander ? 6 : 3 });
    wandering = wander;
    rows = measure();
  }
  flagTimes(rows, { t14: planet.t14, cadence: exps[0] });
  return { shape: S.values, chi2: S.chi2, n: S.n, rows, wandering };
}

/**
 * The table of a planet's departures from its linear ephemeris, from the times measured so far: [[epoch, days], ...]
 * of the good rows (tc less tmid + E per) and of `extra` ([[epoch, days]] found another way, seasonEphemeris; a good
 * row of the same epoch wins), sorted, or null when it is not needed: fewer than three entries, or no bad row that a
 * moved window could recover (one flagged for the grid's edge or low signal), or the departures all within a quarter
 * of the window's reach about a line (`reach`, days: the windows as they stand already hold every transit).
 * A second measurement with windows placed by this table (lcprep.js transitTime) follows transits that wander by more
 * than a window: each pass reaches the neighbours of the transits already found.
 */
export function ocTable(rows, planet, { reach, extra = null } = {}) {
  const by = new Map((extra || []).map(([E, d]) => [E, d]));
  for (const r of rows) if (!r.bad.length) by.set(r.epoch, r.tc - (planet.tmid + r.epoch * planet.per));
  const tab = [...by.entries()].sort((a, b) => a[0] - b[0]); if (tab.length < 3) return null;
  // against a line through them: what a linear ephemeris cannot follow
  let sx = 0, sy = 0, sxx = 0, sxy = 0; for (const [x, y] of tab) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const n = tab.length, b = (n * sxy - sx * sy) / Math.max(1e-30, n * sxx - sx * sx), a = (sy - b * sx) / n, dev = Math.max(...tab.map(([x, y]) => Math.abs(y - a - b * x)));
  const lost = rows.some((r) => r.bad.some((m) => /grid edge|low signal|under \d/.test(m)));
  return lost && dev > 0.25 * (reach ?? planet.t14) ? tab : null;
}

/**
 * Where a planet's transits are in one stretch of data (a season) when they are not at the ephemeris: a box of the
 * transit's duration slid over ±maxShift about every predicted transit of the stretch, the epochs joined along a line
 * (a shift at the stretch's middle epoch and a drift per epoch: the local period is not the mean one when the
 * transit times wander; TOI-216's inner planet runs 1.7% off its catalogued period for years). t, f, e: the light curve flattened without a mask (f ≈ 1); planet: { per, tmid, t14, oc? }
 * (the prediction is lcprep's transitTime); opts: { a, b (the stretch, days), maxShift (0.45 P), maxDrift (days per
 * epoch, 0.02 P), others: the star's other planets ({ per, tmid, t14, oc? }), left out within 0.75 T14 of their
 * transits }.
 * Returns { found, shift, drift, snr (of the joined depth), z (that against the same statistic over the whole grid:
 * median and 1.4826 MAD), depth, transits, agree (fraction of them more than 1σ deep there), epochs: [[E, days from
 * tmid + E per]] }. found: z and snr at least 7 with three quarters of two or more transits agreeing, or one transit
 * at z of 10 with nothing else on the grid above 0.7 of it.
 */
export function seasonEphemeris(t, f, e, planet, opts = {}) {
  const { per, tmid, t14 } = planet, ms = opts.maxShift ?? 0.45 * per, dt = t14 / 8, nj = 2 * Math.round(ms / dt) + 1, others = opts.others || [];
  const pred = (E) => tmid + E * per + ocOf(planet, E), a = opts.a ?? t[0], b = opts.b ?? t[t.length - 1];
  const E0 = Math.ceil((a - tmid) / per - 0.5), E1 = Math.floor((b - tmid) / per + 0.5), eps = [];
  for (let E = E0; E <= E1; E++) {
    const c0 = pred(E), xs = [], ys = [], ws = [];
    for (let i = lowerBound(t, c0 - ms - t14); i < t.length && t[i] <= c0 + ms + t14; i++) {
      if (t[i] < a || t[i] > b || !(Number.isFinite(f[i]) && e[i] > 0)) continue;
      if (others.some((q) => transitDistance(t[i], q) < 0.75 * q.t14)) continue;
      xs.push(t[i] - c0); ys.push(1 - f[i]); ws.push(1 / (e[i] * e[i]));
    }
    if (xs.length < 8) continue;
    // the box at every shift: sums over the points within T14/2 (two pointers), and how full the box is
    const d = new Float64Array(nj), w = new Float64Array(nj), cad = median(xs.slice(1).map((v, k) => v - xs[k])), full = t14 / Math.max(cad, 1e-9); let lo = 0, hi = 0, sw = 0, sy = 0, cnt = 0;
    for (let j = 0; j < nj; j++) { const c = -ms + j * dt;
      while (hi < xs.length && xs[hi] < c + t14 / 2) { sw += ws[hi]; sy += ws[hi] * ys[hi]; cnt++; hi++; }
      while (lo < hi && xs[lo] < c - t14 / 2) { sw -= ws[lo]; sy -= ws[lo] * ys[lo]; cnt--; lo++; }
      if (cnt >= 0.6 * full && sw > 0) { d[j] = sy / sw; w[j] = sw; } }
    eps.push({ E, d, w });
  }
  const none = { found: false, shift: 0, drift: 0, snr: 0, z: 0, depth: 0, transits: 0, agree: 0, epochs: [] }; if (!eps.length) return none;
  const Em = 0.5 * (eps[0].E + eps[eps.length - 1].E), half = Math.max(1, 0.5 * (eps[eps.length - 1].E - eps[0].E)), gMax = eps.length > 1 ? opts.maxDrift ?? 0.02 * per : 0, ng = gMax > 0 ? Math.ceil(gMax / (dt / half)) : 0;
  let best = null; const all = [];
  for (let k = -ng; k <= ng; k++) { const g = ng ? (k * gMax) / ng : 0;
    for (let j = 0; j < nj; j++) { let num = 0, den = 0, n = 0;
      for (const q of eps) { const jj = j + Math.round((g * (q.E - Em)) / dt); if (jj < 0 || jj >= nj || !(q.w[jj] > 0)) continue; num += q.w[jj] * q.d[jj]; den += q.w[jj]; n++; }
      if (!n) continue; const snr = num / Math.sqrt(den); all.push(snr); if (!best || snr > best.snr) best = { snr, j, g, n, depth: num / den }; } }
  if (!best) return none;
  const srt = Float64Array.from(all).sort(), med = srt[srt.length >> 1], mad = Float64Array.from(all, (v) => Math.abs(v - med)).sort()[all.length >> 1], z = (best.snr - med) / Math.max(1e-9, 1.4826 * mad);
  const at = eps.map((q) => { const jj = best.j + Math.round((best.g * (q.E - Em)) / dt); return jj >= 0 && jj < nj && q.w[jj] > 0 ? { E: q.E, oc: -ms + jj * dt, s: q.d[jj] * Math.sqrt(q.w[jj]) } : null; }).filter(Boolean);
  const agree = at.filter((x) => x.s > 1).length / at.length;
  // one transit alone: nothing else on its grid may come near it
  let lone = true; if (at.length === 1) { const q = eps.find((x) => x.E === at[0].E); for (let j = 0; j < nj; j++) if (Math.abs(j - best.j) * dt > 1.5 * t14 && q.w[j] > 0 && q.d[j] * Math.sqrt(q.w[j]) > 0.7 * best.snr) { lone = false; break; } }
  // the depth must be the planet's (0.25 to 2.5 of Rp/R★ squared; a grazing planet's depth changes as its orbit precesses: TOI-216, where that is known): another body's transits are not its
  const k2 = planet.rprs > 0 ? planet.rprs * planet.rprs : null, own = !k2 || (best.depth > 0.25 * k2 && best.depth < 2.5 * k2);
  const found = own && (at.length >= 2 ? z >= 7 && best.snr >= 7 && agree >= 0.75 : z >= 10 && best.snr >= 10 && lone);
  return { found, shift: -ms + best.j * dt, drift: best.g, snr: best.snr, z, depth: best.depth, transits: at.length, agree, epochs: at.map((x) => [x.E, x.oc + ocOf(planet, x.E)]) };
}
const lowerBound = (t, x) => { let a = 0, b = t.length; while (a < b) { const c = (a + b) >> 1; if (t[c] < x) a = c + 1; else b = c; } return a; };
const median = (v) => { if (!v.length) return NaN; const s = [...v].sort((p, q) => p - q); return s[s.length >> 1]; };
const ocOf = (p, E) => ocAt(p.oc, E);

// ---- inputs from the catalogue ------------------------------------------------------------------------------------

/**
 * A planet's transit geometry from what the catalogue gives (the archive leaves Rp/R★ or a/R★ empty for some planets,
 * Gaia-1 b and Gaia-2 b among them). p: { per (d), t14 (d), rprs?, ars?, inc?, b?, depth? (fraction) }; star: { mass (M☉),
 * rad (R☉) }. Rp/R★ from the depth when missing; a/R★ from Kepler's law with the star's mass and radius, else from the
 * duration, a/R★ = sqrt(((1 + k)^2 - b^2) / sin^2(pi T14 / P) + b^2) (circular orbit; b given, else 0.5), or with i given
 * a/R★ = (1 + k) / sqrt(sin^2(pi T14 / P) sin^2 i + cos^2 i);
 * i from b, else from a/R★ with b = 0.5. Returns { rprs, ars, inc, derived: [what was filled] } (values that were given
 * are kept).
 */
export function fillGeometry(p, star = {}) {
  const out = { rprs: p.rprs, ars: p.ars, inc: p.inc, derived: [] }, fin = Number.isFinite;
  if (!(out.rprs > 0)) { out.rprs = Math.sqrt(Math.max(1e-4, p.depth > 0 ? p.depth : 0.01)); out.derived.push('Rp/R★ from the depth'); }
  if (!(out.ars > 1)) {
    if (star.mass > 0 && star.rad > 0 && p.per > 0) {
      const G = 6.674e-11, Ms = 1.989e30, Rs = 6.957e8, P = p.per * 86400;
      out.ars = Math.cbrt((G * star.mass * Ms * P * P) / (4 * Math.PI * Math.PI)) / (star.rad * Rs); out.derived.push("a/R★ from Kepler's law");
    } else if (p.t14 > 0 && p.per > 0) {
      const s = Math.sin((Math.PI * p.t14) / p.per), k = out.rprs;
      if (out.inc > 0 && out.inc < 90 && !fin(p.b)) {   // i given: sin(pi T14 / P) sin i = sqrt((1 + k)^2 - b^2) / (a/R★), b = (a/R★) cos i
        const si = Math.sin((out.inc * Math.PI) / 180), ci = Math.cos((out.inc * Math.PI) / 180);
        out.ars = (1 + k) / Math.sqrt(s * s * si * si + ci * ci);
      } else { const b = fin(p.b) ? p.b : 0.5; out.ars = Math.sqrt(Math.max(0, ((1 + k) ** 2 - b * b) / (s * s)) + b * b); }
      out.derived.push('a/R★ from the duration');
    }
  }
  if (!(out.inc > 0 && out.inc <= 90)) {
    const b = fin(p.b) ? p.b : 0.5; out.inc = out.ars > 1 ? (Math.acos(Math.min(1, b / out.ars)) * 180) / Math.PI : 88; out.derived.push(`i from b = ${b}`);
  }
  // no duration in the catalogue (86 planets on TESS hosts, 2026-12): T14 of the geometry, with the eccentricity when given
  out.t14 = p.t14 > 0 ? p.t14 : null;
  if (!(out.t14 > 0) && out.ars > 1 && p.per > 0) {
    const t = durationT14(p.per, out.rprs, out.ars, out.inc, p.ecc || 0, fin(p.omega) ? p.omega : 90);
    if (t > 0) { out.t14 = t; out.derived.push('T14 from the geometry'); }
  }
  return out;
}

/**
 * How far the transits sit from the catalogue's prediction (an old ephemeris carried years forward: CoRoT-10 b's 2007
 * one is about 3.6 h early in 2022 and 2024, as a TESS-epoch time in the NASA archive confirms). A box of the transit's duration and depth slid over ±maxShift around every predicted
 * transit of flux flattened without a transit mask; returns { shift (days, add to tmid), snr (at the best shift), snr0
 * (at the prediction), both divided by scale (the box's scatter at control phases between transits, at least 1), moved:
 * whether the shift is taken } — taken only when the best box is clearly better (snr at
 * least `need` and 3 above snr0), more than a quarter of T14 away, and deeper than its surroundings by more than 1σ in at
 * least three quarters of the transits (two at least) taken one by one (noise alone passes 16% of them). Also returns
 * scale, need, agree (that fraction) and transits.
 * The box SNR must reach 5 when the shift is within 3 sigma of the catalogue's prediction (planet.sigma: its 1-sigma
 * error at these epochs, days), 7 otherwise; the scan reaches max(1.5 T14, 4 sigma), at most 0.45 P.
 * t, f, e: the flattened light curve (f ≈ 1). planet: { per, tmid, t14, sigma? }. others: the star's other planets ({ per, tmid,
 * t14 }); points within 0.75 T14 of their predicted transits are left out (AU Mic c's box otherwise found AU Mic b).
 */
export function ephemerisOffset(t, f, e, planet, { maxShift = null, step = null, others = [] } = {}) {
  const { per, tmid, t14 } = planet, sig = planet.sigma > 0 ? planet.sigma : null, ms = maxShift ?? Math.min(0.45 * per, Math.max(1.5 * t14, sig ? 4 * sig : 0)), dt = step ?? t14 / 24;
  // every point with its offset from the nearest predicted transit (the other planets' transits left out)
  const ph = [], ff = [], ww = [], ep = [];
  for (let i = 0; i < t.length; i++) {
    if (!(Number.isFinite(t[i]) && Number.isFinite(f[i]) && e[i] > 0)) continue;
    if (others.some((q) => { const y = t[i] - q.tmid; return Math.abs(y - Math.round(y / q.per) * q.per) < 0.75 * q.t14; })) continue;
    const x = t[i] - tmid; ph.push(x - Math.round(x / per) * per); ff.push(f[i]); ww.push(1 / (e[i] * e[i])); ep.push(Math.round(x / per));
  }
  const near = ph.filter((d) => Math.abs(d) <= ms + 1.5 * t14).length;
  if (near < 20) return { shift: 0, best: 0, snr: 0, snr0: 0, scale: 1, agree: 0, transits: 0, moved: false };
  const box = (c, only = null) => {   // weighted mean deficit inside the box against the points just outside it (within one T14)
    let si = 0, wi = 0, so = 0, wo = 0;
    for (let i = 0; i < ph.length; i++) { if (only !== null && ep[i] !== only) continue; const a = Math.abs(ph[i] - c); if (a < t14 / 2) { si += ww[i] * ff[i]; wi += ww[i]; } else if (a < 1.5 * t14) { so += ww[i] * ff[i]; wo += ww[i]; } }
    if (!(wi > 0 && wo > 0)) return NaN;
    return (so / wo - si / wi) / Math.sqrt(1 / wi + 1 / wo);
  };
  // the scale of the box statistic where no transit is: the same box at control phases between the transits. White
  // noise gives a scatter of 1; a spotted star's residuals more (AU Mic: its spots, left by the unmasked flattening,
  // made a box of white-noise SNR 66 at -386 min, in four of five transits). Without room for controls (short periods),
  // 1.
  const ctl = [];
  for (let c = ms + 2.5 * t14; c <= per / 2 - 1.5 * t14; c += t14 / 2) for (const s of [c, -c]) { const v = box(s); if (v === v) ctl.push(v); }
  let scale = 1;
  if (ctl.length >= 8) { const sorted = [...ctl].sort((x, y) => x - y), m = sorted[sorted.length >> 1], dev = ctl.map((v) => Math.abs(v - m)).sort((x, y) => x - y); scale = Math.max(1, 1.4826 * dev[dev.length >> 1]); }
  const snr0 = (box(0) || 0) / scale; let best = 0, snr = snr0;
  for (let c = -ms; c <= ms + 1e-12; c += dt) { const v = box(c) / scale; if (v > snr) { snr = v; best = c; } }
  // each transit on its own at the best shift, more than 1 (scaled) sigma deep: one deep event (a flare's dip, a gap's
  // edge) makes a high box in one transit; a real offset shows in most of them (noise alone passes 16%)
  const eps = [...new Set(ep.filter((x, i) => Math.abs(ph[i] - best) < 1.5 * t14))], each = eps.map((n) => box(best, n) / scale).filter((v) => v === v);
  const agree = each.length ? each.filter((v) => v > 1).length / each.length : 0;
  // the threshold: SNR 5 for a shift the catalogue's own uncertainty allows (within 3 sigma), 7 beyond it or unknown
  // (CoRoT-10 b: 216 min at the catalogue's ±125 min, taken; CoRoT-3 b: a box 212 min off at ±10 min needs 7)
  const need = sig && Math.abs(best) <= 3 * sig ? 5 : 7;
  const moved = Math.abs(best) > t14 / 4 && snr >= need && snr >= snr0 + 3 && each.length >= 2 && agree >= 0.75;
  return { shift: moved ? best : 0, best, snr, snr0, scale, need, agree, transits: each.length, moved };
}

/**
 * Light curves of one star that overlap in time (TESS-SPOC files numbered outside the sectors, such as "s1751", hold
 * days a regular sector also covers): which to leave out so no photons count twice. ranges: [{ start, end, rank }]
 * (lower rank is better). Returns the indices to drop: of two overlapping by more than a tenth of the shorter, the
 * worse-ranked (the shorter on a tie).
 */
export function overlapping(ranges) {
  const drop = new Set(), order = ranges.map((r, i) => i).sort((a, b) => ranges[a].rank - ranges[b].rank || (ranges[b].end - ranges[b].start) - (ranges[a].end - ranges[a].start));
  const kept = [];
  for (const i of order) {
    const r = ranges[i], clash = kept.some((j) => { const q = ranges[j], o = Math.min(r.end, q.end) - Math.max(r.start, q.start); return o > 0.1 * Math.min(r.end - r.start, q.end - q.start); });
    if (clash) drop.add(i); else kept.push(i);
  }
  return [...drop].sort((a, b) => a - b);
}
