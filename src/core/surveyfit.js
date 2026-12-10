// The survey's global fit of one planet: every transit window of a TESS product in one light-curve model with a
// linear ephemeris, sampled (MiniNest), so each number has an uncertainty. The model and likelihood are buildProblem's
// (src/core/model.js). a/R★ is not sampled: it follows from Kepler's law with the star's mass and radius, which are
// sampled under their priors (the star's density is what the transit's duration is weighed against).
//
// Sampled: Rp/R★, inclination, P, T0 (at the middle epoch, where it is least correlated with P; the latest window's
// time t0_last follows from each sample, so its error carries the covariance), two quadratic
// limb-darkening coefficients (Gaussian prior from the TESS-band table), M★, R★ (Gaussian priors). Each window has its
// own baseline (a level and a slope in time, solved inside the likelihood). Each window's error bars are scaled by its
// own sqrt(χ²/dof) and red-noise factor β from the timing stage, so the uncertainties carry the correlated noise.
// No DOM, no network.
import { buildProblem } from './model.js';
import { MiniNest } from './nested.js';
import { arsFromKepler } from './rv.js';
import { impactParameter, transitDuration, rhoFromMR } from './catalog.js';
import { robustStats } from './survey.js';

const TREF = 2457000, fin = Number.isFinite, DEG = Math.PI / 180;
export const GLOBAL_FIT_DEFAULTS = { nlive: 200, maxCalls: 600000, maxSeconds: 3600, ldSigma: 0.1, mstarFrac: 0.1, rstarFrac: 0.05, maxPoints: 60000, binAbove: 20000, binSeconds: 300, binCadence: 60 };

/** The windows of the transits with a good time, as buildProblem's data (times relative to BJD 2457000). */
export function globalData(product, { shifts = null, maxPoints = GLOBAL_FIT_DEFAULTS.maxPoints, binAbove = GLOBAL_FIT_DEFAULTS.binAbove, binSeconds = GLOBAL_FIT_DEFAULTS.binSeconds, binCadence = GLOBAL_FIT_DEFAULTS.binCadence } = {}) {
  const row = new Map(product.times.map((r) => [r.epoch + ':' + r.sector, r]));
  let wins = product.windows.map((w) => ({ w, r: row.get(w.epoch + ':' + w.sector) })).filter((x) => x.r && !(x.r.bad && x.r.bad.length) && x.w.t.length >= 8).sort((a, b) => a.w.t[0] - b.w.t[0]);
  // short cadence (a minute or less) in more points than `binAbove`: each window binned in time to `binSeconds` before any
  // window is left out (Kepler's one-minute data: 5 points to one, the exposure five times as long and supersampled by
  // the model; HAT-P-7 b keeps 206 of its 618 windows where thinning alone kept 42)
  // and never to more than a third of the ingress: in test/surveyfit.test.mjs bins of a third fit as all points do,
  // bins of 0.6 of it give errors 1.6 times as large
  let n0 = wins.reduce((s, x) => s + x.w.t.length, 0), binned = 0;
  const sh0 = product.shape || {}, per0 = sh0.per > 0 ? sh0.per : product.ephemeris && product.ephemeris.per, ars00 = sh0.ars > 0 ? sh0.ars : 4.2 * per0 ** (2 / 3),   // a star of the Sun's density where the product has no a/R★
    ingress = per0 > 0 && sh0.rprs > 0 ? (per0 / Math.PI) * sh0.rprs / ars00 * 86400 : Infinity;   // seconds
  if (n0 > binAbove) wins = wins.map((x) => { const ex = x.r.exptime_s || 120, k = ex <= binCadence ? Math.floor(Math.min(binSeconds, Math.max(ex, ingress / 3)) / ex) : 1; if (k < 2) return x;
    const { t, f, e } = x.w, T = [], F = [], E = []; let i = 0;
    while (i < t.length) { let j = i, sw = 0, sf = 0, st = 0; while (j < t.length && j - i < k && t[j] - t[i] < (k + 0.5) * ex / 86400) { const w = 1 / (e[j] * e[j]); sw += w; sf += w * f[j]; st += w * t[j]; j++; }
      if (j - i >= Math.ceil(k / 2) && sw > 0) { T.push(st / sw); F.push(sf / sw); E.push(1 / Math.sqrt(sw)); } i = j; }
    binned++; return T.length >= 8 ? { w: { ...x.w, t: T, f: F, e: E }, r: { ...x.r, exptime_s: ex * k } } : x; });
  // more points than the budget: every k-th window, spread over the whole span
  let n = wins.reduce((s, x) => s + x.w.t.length, 0); const all = wins.length;
  if (n > maxPoints) { const k = Math.ceil(n / maxPoints); wins = wins.filter((_, i) => i % k === 0); n = wins.reduce((s, x) => s + x.w.t.length, 0); }
  const t = new Float64Array(n), f = new Float64Array(n), e = new Float64Array(n), epoch = new Int32Array(n), x = new Float64Array(n), segments = [];
  let k = 0;
  wins.forEach(({ w, r }, s) => {
    const half = Math.max(1e-6, (w.t[w.t.length - 1] - w.t[0]) / 2), mid = (w.t[w.t.length - 1] + w.t[0]) / 2, scale = Math.sqrt(Math.max(1, r.chi2r || 1)) * Math.max(1, r.beta || 1), sh = shifts ? shifts.get(r.epoch) || 0 : 0;
    for (let i = 0; i < w.t.length; i++, k++) { t[k] = w.t[i] - sh; f[k] = w.f[i]; e[k] = w.e[i] * scale; epoch[k] = s; x[k] = (w.t[i] - mid) / half; }
    segments.push({ exptime: (r.exptime_s || 120) / 86400, epoch: r.epoch, sector: r.sector });
  });
  return { data: { t, f, e, epoch, regressors: [x], segments }, windows: wins.length, windows_available: all, points: n, binned_windows: binned };
}

const supersampleFor = (ex, per, rprs, ars) => { const ingress = Math.max(5 / 1440, (per / Math.PI) * rprs / ars), n = Math.ceil(ex / (ingress / 3)); return n <= 1 ? 1 : n | 1; };

/**
 * product: a TESS timing product (windows, times, shape, ld_prior, ephemeris). star: { mstar: [M☉, σ], rstar: [R☉, σ] }
 * (σ optional: 10% and 5%). opts: { ephemeris: { t0 (BJD), per, t0_err, per_err, epoch0 } (the timing stage's; else the
 * product's), shifts: Map(epoch -> days) to take measured timing variations out before the shape is fitted, nlive,
 * maxCalls, maxSeconds, seed, ecc, omega }.
 * Returns { status: 'ok' | 'no windows' | 'no star', parameters: { rprs, inc, per, t0 (BJD_TDB), t0_last (the latest window's), ld0, ld1, mstar,
 * rstar, ars, b, t14_h, depth_ppm, rho_star (g/cm³) each { median, lo, hi, best } }, epoch0, chi2, points, windows,
 * windows_available, converged, ncalls, seconds, warnings }.
 */
export function globalFit(product, star, opts = {}) {
  const o = { ...GLOBAL_FIT_DEFAULTS, ...opts }, warnings = [];
  if (!(star && star.mstar && star.rstar && star.mstar[0] > 0 && star.rstar[0] > 0)) return { status: 'no star', warnings: ['The star\'s mass and radius are needed: a/R★ follows from them.'] };
  const G = globalData(product, { shifts: o.shifts || null, maxPoints: o.maxPoints, binAbove: o.binAbove, binSeconds: o.binSeconds, binCadence: o.binCadence });
  if (G.windows < 1) return { status: 'no windows', warnings };
  if (G.binned_windows) warnings.push(`Short cadence binned to ${o.binSeconds} s in ${G.binned_windows} windows (the model integrates over the longer exposure).`);
  if (G.windows < G.windows_available) warnings.push(`${G.windows} of ${G.windows_available} windows fitted (one in ${Math.ceil(G.windows_available / G.windows)}), to keep the fit under ${o.maxPoints} points.`);
  const sh = product.shape || {}, ecc = o.ecc ?? sh.ecc ?? 0, omega = o.omega ?? sh.omega ?? 90, eph = o.ephemeris || { per: product.ephemeris.per, t0: product.ephemeris.tmid };
  const M = star.mstar[0], R = star.rstar[0], sM = star.mstar[1] > 0 ? star.mstar[1] : o.mstarFrac * M, sR = star.rstar[1] > 0 ? star.rstar[1] : o.rstarFrac * R;
  // T0 at the transit nearest the middle of the data
  const tm = 0.5 * (G.data.t[0] + G.data.t[G.points - 1]) + TREF, nE = Math.round((tm - eph.t0) / eph.per), t0 = eph.t0 + nE * eph.per, span = Math.max(eph.per, G.data.t[G.points - 1] - G.data.t[0]);
  const nL = Math.round((G.data.t[G.points - 1] + TREF - eph.t0) / eph.per);   // the latest window's transit
  const k0 = sh.rprs > 0 ? sh.rprs : 0.05, ars0 = arsFromKepler(eph.per, M, 0, R);
  const incLo = Math.max(40, Math.acos(Math.min(0.999, (1 + 2 * k0) / (0.7 * ars0))) / DEG - 3);
  const dT = eph.t0_err > 0 ? Math.max(20 * eph.t0_err, 1 / 1440) : 15 / 1440, dP = eph.per_err > 0 ? Math.max(20 * eph.per_err, (1 / 1440) * eph.per / span) : (30 / 1440) * eph.per / span;   // ±20σ of the timing stage's ephemeris; without one, 15 min and 30 min over the span
  const u = (product.ld_prior && product.ld_prior.u) || [0.35, 0.25], sig = (product.ld_prior && product.ld_prior.sigma) || o.ldSigma;
  const free = [
    { key: 'rprs', prior: { type: 'uniform', a: Math.max(0.003, 0.3 * k0), b: Math.min(0.8, 3 * k0) } },
    { key: 'inc', prior: { type: 'uniform', a: incLo, b: 90 } },
    { key: 'per', prior: { type: 'uniform', a: eph.per - dP, b: eph.per + dP } },
    { key: 'tmid', prior: { type: 'uniform', a: t0 - TREF - dT, b: t0 - TREF + dT } },
    { key: 'ld0', prior: { type: 'truncnormal', a: u[0], b: sig, lo: 0, hi: 1.2 } },
    { key: 'ld1', prior: { type: 'truncnormal', a: u[1], b: sig, lo: -0.5, hi: 0.9 } },
    { key: 'mstar', prior: { type: 'truncnormal', a: M, b: sM, lo: Math.max(0.05, M - 5 * sM), hi: M + 5 * sM } },
    { key: 'rstar', prior: { type: 'truncnormal', a: R, b: sR, lo: Math.max(0.05, R - 5 * sR), hi: R + 5 * sR } },
  ];
  const values = { rprs: k0, inc: Math.max(incLo + 1, Math.min(90, sh.inc ?? 88)), per: eph.per, tmid: t0 - TREF, ecc, omega, ld0: u[0], ld1: u[1], mstar: M, rstar: R, mplanet: 0 };
  for (const s of G.data.segments) s.supersample = supersampleFor(s.exptime, eph.per, k0, ars0);
  const prob = buildProblem({ data: G.data, values, ldLaw: 'quadratic', kepler: true, free });
  const keys = prob.keys, ix = Object.fromEntries(keys.map((k, i) => [k, i])), d = prob.ndim, start = Date.now();
  const loglike = (th) => (th[ix.ld0] + th[ix.ld1] > 1 ? -1e300 : prob.loglike(th));    // the star darkens to the limb
  const ns = new MiniNest({ ndim: d, loglike, transform: prob.transform, nlive: o.nlive, seed: o.seed ?? 42, maxCalls: o.maxCalls, maxSeconds: o.maxSeconds, names: keys });
  while (!ns.step(100)) { /* to its end or its budget */ }
  const res = ns.result(), n = res.n, best = res.maxPoint;
  const quant = (v) => { const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => v[a] - v[b]); let c = 0, kq = 0; const q = [0.16, 0.5, 0.84], out = []; for (const i of idx) { c += res.weights[i]; while (kq < 3 && c >= q[kq]) { out.push(v[i]); kq++; } } while (out.length < 3) out.push(v[idx[n - 1]]); return out; };
  const ars = (t) => arsFromKepler(t[ix.per], t[ix.mstar], 0, t[ix.rstar]);
  const defs = {
    rprs: (t) => t[ix.rprs], inc: (t) => t[ix.inc], per: (t) => t[ix.per], t0: (t) => t[ix.tmid] + TREF, t0_last: (t) => t[ix.tmid] + TREF + (nL - nE) * t[ix.per], ld0: (t) => t[ix.ld0], ld1: (t) => t[ix.ld1], mstar: (t) => t[ix.mstar], rstar: (t) => t[ix.rstar],
    ars, b: (t) => impactParameter(ars(t), t[ix.inc], ecc, omega), t14_h: (t) => 24 * transitDuration(t[ix.per], ars(t), t[ix.inc], t[ix.rprs], ecc, omega),
    depth_ppm: (t) => 1e6 * t[ix.rprs] ** 2, rho_star: (t) => rhoFromMR(t[ix.mstar], t[ix.rstar]),
  };
  const parameters = {};
  for (const [k, f] of Object.entries(defs)) { const v = new Float64Array(n); for (let i = 0; i < n; i++) v[i] = f(res.samples.subarray(i * d, i * d + d)); const [lo, median, hi] = quant(v); parameters[k] = { median, lo, hi, best: f(best) }; }
  const det = prob.detail(best);
  if (!res.converged) warnings.push(`The sampler stopped before it converged (${res.stopReason || 'budget'}): the uncertainties are approximate.`);
  for (const [k, p] of [['rprs', free[0].prior], ['inc', free[1].prior], ['per', free[2].prior]]) { const m = k === 'inc' ? parameters.inc : parameters[k], w = p.b - p.a; if ((m.median - p.a < 0.02 * w && !(k === 'inc')) || (p.b - m.median < 0.02 * w && k !== 'inc')) warnings.push(`${k} sits at the edge of its prior.`); }
  if (parameters.b.median > 1 - parameters.rprs.median) warnings.push('A grazing transit: Rp/R★ and the inclination are degenerate, and the radius ratio is a lower limit.');
  return { status: 'ok', parameters, epoch0: nE, epochs_to_last: nL - nE, ecc, omega, chi2: det ? det.chi2 : null, points: G.points, windows: G.windows, windows_available: G.windows_available, converged: !!res.converged, ncalls: res.ncalls, logZ: res.logZ, seconds: (Date.now() - start) / 1000,
    priors: { ld: { u, sigma: sig }, mstar: [M, sM], rstar: [R, sR] }, shifted: !!o.shifts, warnings };
}

/**
 * The global fit as a figure: every window of the fit, its baseline divided out and its measured timing variation
 * taken out (`shifts`, as in the fit), against the time from mid-transit, binned, with the model at the fit's best
 * values. product, star as in globalFit; fit: its result. opts: { shifts, bins (61), ecc, omega }.
 * Returns { hours, flux, err, n (per bin), model: { hours, flux } (the model averaged in fine bins, exposure included),
 * rms_ppm (of the binned residuals), half_hours } or null when the fit has no values.
 */
export function globalFold(product, star, fit, opts = {}) {
  if (!fit || fit.status !== 'ok' || !fit.parameters) return null;
  const G = globalData(product, { shifts: opts.shifts || null, maxPoints: GLOBAL_FIT_DEFAULTS.maxPoints }); if (G.windows < 1) return null;
  const P = fit.parameters, b = (k) => (fin(P[k].best) ? P[k].best : P[k].median), per = b('per'), tmid = b('t0') - TREF;
  const values = { rprs: b('rprs'), inc: b('inc'), per, tmid, ecc: opts.ecc ?? fit.ecc ?? 0, omega: opts.omega ?? fit.omega ?? 90, ld0: b('ld0'), ld1: b('ld1'), mstar: b('mstar'), rstar: b('rstar'), mplanet: 0 };
  const ars0 = arsFromKepler(per, values.mstar, 0, values.rstar);
  for (const sg of G.data.segments) sg.supersample = supersampleFor(sg.exptime, per, values.rprs, ars0);
  const prob = buildProblem({ data: G.data, values, ldLaw: 'quadratic', kepler: true, free: [{ key: 'rprs', prior: { type: 'uniform', a: values.rprs * 0.5, b: values.rprs * 2 } }] });
  const det = prob.detail([values.rprs]); if (!det || !det.base) return null;
  const n = G.points, ph = new Float64Array(n), y = new Float64Array(n), m = new Float64Array(n); let half = 0;
  for (let i = 0; i < n; i++) { const d = G.data.t[i] - tmid; ph[i] = (d - per * Math.round(d / per)) * 24; y[i] = G.data.f[i] / det.base[i]; m[i] = det.transit[i]; half = Math.max(half, Math.abs(ph[i])); }
  const bin = (nb) => { const w = (2 * half) / nb, sy = new Float64Array(nb), sw = new Float64Array(nb), sm = new Float64Array(nb), c = new Int32Array(nb);
    for (let i = 0; i < n; i++) { const k = Math.min(nb - 1, Math.max(0, Math.floor((ph[i] + half) / w))), wt = 1 / (G.data.e[i] * G.data.e[i]); sy[k] += wt * y[i]; sw[k] += wt; sm[k] += m[i]; c[k]++; }
    const out = { hours: [], flux: [], err: [], n: [], model: [] };
    for (let k = 0; k < nb; k++) if (c[k] > 0) { out.hours.push(-half + (k + 0.5) * w); out.flux.push(sy[k] / sw[k]); out.err.push(1 / Math.sqrt(sw[k])); out.n.push(c[k]); out.model.push(sm[k] / c[k]); }
    return out; };
  const B = bin(opts.bins || 61), F = bin(Math.max(120, 4 * (opts.bins || 61))), r6 = (v) => +v.toFixed(6), r4 = (v) => +v.toFixed(4);
  const res = B.flux.map((v, i) => v - B.model[i]), rms = Math.sqrt(res.reduce((a, v) => a + v * v, 0) / Math.max(1, res.length));
  return { hours: B.hours.map(r4), flux: B.flux.map(r6), err: B.err.map(r6), n: B.n, binned_model: B.model.map(r6), model: { hours: F.hours.map(r4), flux: F.model.map(r6) }, rms_ppm: +(rms * 1e6).toFixed(1), half_hours: r4(half), windows: G.windows, points: n };
}

/** What the individual fits report: every parameter but the times (T0 and P are the ephemeris's, not a window's). */
export const WINDOW_KEYS = ['rprs', 'depth_ppm', 'inc', 'b', 'ars', 't14_h', 'ld0', 'ld1', 'rho_star'];
export const WINDOW_FIT_DEFAULTS = { nlive: 100, maxCalls: 150000, maxSeconds: 120, minPoints: 20 };

/**
 * Each transit window fitted on its own, with the global fit's model, priors and a/R★ from Kepler's law (globalFit on a
 * product of one window): the mid-time free about the window's measured time (±20σ), P held at the ephemeris's (one
 * transit holds no period). opts: { ephemeris: { per, per_err }, shifts, nlive, maxCalls, maxSeconds, minPoints, ecc, omega, seed,
 * onWindow(i, n) }. Returns { status: 'ok' | 'no windows' | 'no star', n, parameters: { key: { median, scatter (1.4826
 * MAD), err (of the median), single_err (the median of the fits' own 1σ), n } } for WINDOW_KEYS, windows: [{ epoch, sector, points,
 * converged, values: { key: median }, errors: { key: half the 68% interval } }],
 * failed }. The medians are of the windows' medians, so a window that holds little (few points, a gap) counts as one.
 */
export function windowFits(product, star, opts = {}) {
  const o = { ...WINDOW_FIT_DEFAULTS, ...opts };
  if (!(star && star.mstar && star.rstar && star.mstar[0] > 0 && star.rstar[0] > 0)) return { status: 'no star', n: 0 };
  const per = (o.ephemeris && o.ephemeris.per) || product.ephemeris.per, perErr = (o.ephemeris && o.ephemeris.per_err) || 0;
  const row = new Map(product.times.map((r) => [r.epoch + ':' + r.sector, r]));
  const wins = product.windows.map((w) => ({ w, r: row.get(w.epoch + ':' + w.sector) })).filter((x) => x.r && !(x.r.bad && x.r.bad.length) && x.w.t.length >= o.minPoints && fin(x.r.bjd_tdb) && x.r.err > 0)
    .sort((a, b) => a.w.t[0] - b.w.t[0]);
  if (!wins.length) return { status: 'no windows', n: 0 };
  const out = [], failed = [];
  wins.forEach(({ w, r }, i) => {
    if (o.onWindow) o.onWindow(i, wins.length);
    const one = { ...product, windows: [w], times: [r] };
    const g = globalFit(one, star, { ephemeris: { t0: r.bjd_tdb, per, t0_err: r.err, per_err: perErr }, shifts: o.shifts ? new Map([[r.epoch, o.shifts.get(r.epoch) || 0]]) : null,
      nlive: o.nlive, maxCalls: o.maxCalls, maxSeconds: o.maxSeconds, seed: (o.seed ?? 42) + i, ecc: o.ecc, omega: o.omega });
    if (g.status !== 'ok') { failed.push({ epoch: r.epoch, sector: r.sector, why: g.status }); return; }
    out.push({ epoch: r.epoch, sector: r.sector, points: g.points, converged: g.converged, values: Object.fromEntries(WINDOW_KEYS.map((k) => [k, +g.parameters[k].median.toPrecision(8)])), errors: Object.fromEntries(WINDOW_KEYS.map((k) => [k, +(0.5 * (g.parameters[k].hi - g.parameters[k].lo)).toPrecision(3)])) });
  });
  const parameters = Object.fromEntries(WINDOW_KEYS.map((k) => { const st = robustStats(out.map((x) => x.values[k])), e1 = robustStats(out.map((x) => x.errors[k])).median; return [k, { median: st.median, scatter: st.scatter, err: st.err, single_err: e1, n: st.n }]; }));
  return { status: out.length ? 'ok' : 'no windows', n: out.length, parameters, windows: out, failed };
}
