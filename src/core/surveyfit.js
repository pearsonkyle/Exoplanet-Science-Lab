// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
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
//
// With radial velocities (opts.rv, the joint fit: jointFit) the same model also draws the star's velocity: the planet's
// mass, √e cos ω and √e sin ω are sampled (the eccentricity then enters the transit's duration and timing too), every
// velocity set has its own zero point (solved inside the likelihood) and jitter, and K, e, ω and the mass are reported
// with 95% upper limits. Which archive sets are worth fitting is usefulSets' rule.
// No DOM, no network.
import { buildProblem, jitterKey } from './model.js';
import { MiniNest } from './nested.js';
import { arsFromKepler, semiAmplitude, massFromK } from './rv.js';
import { impactParameter, transitDuration, rhoFromMR } from './catalog.js';
import { robustStats } from './survey.js';
import { twoTermFit } from './ttvtable.js';

const TREF = 2457000, fin = Number.isFinite, DEG = Math.PI / 180;
/** Fewer effective samples than this in a run that stopped before converging: no intervals are given ('no posterior'). */
export const MIN_EFFECTIVE = 10;
export const GLOBAL_FIT_DEFAULTS = { nlive: 200, maxCalls: 600000, maxSeconds: 3600, ldSigma: 0.1, mstarFrac: 0.1, rstarFrac: 0.05, maxPoints: 60000, binAbove: 20000, binSeconds: 300, binCadence: 60 };
/** The joint fit: e is free from `minForEcc` velocities beyond one zero point a set, and below `eccMax`; a set enters from `minSetPoints`. */
export const JOINT_FIT_DEFAULTS = { eccMax: 0.97, minForEcc: 10, minSetPoints: 3, useful: 1, maxCalls: 2000000, aroundSigma: 10, maxPoints: 20000, minForTimed: 5, minForUntimed: 15, heldPhase: 0.01 };
const MEARTH_PER_MJUP = 317.83;

/**
 * The mass (M Jup) a radius alone suggests, for choosing velocity sets only (never reported as a mass): rocky below
 * 1.6 R⊕ (R³), 2.7 R^1.3 M⊕ to 9 R⊕, and 0.5 M Jup above, where the radius no longer tells the mass.
 */
export const massGuess = (rEarth) => (!(rEarth > 0) ? null : (rEarth < 1.6 ? rEarth ** 3 : rEarth < 9 ? 2.7 * rEarth ** 1.3 : 0.5 * MEARTH_PER_MJUP) / MEARTH_PER_MJUP);

/**
 * Which velocity sets can say something about this planet (the survey's rule): a set of N points with median error σ
 * enters when K_expected √(N/2) / σ ≥ `useful` (1: the set alone would see the expected amplitude at 1σ), so a coarse
 * set counts for a massive close-in planet and is left out for a small one. sets: [{ name, t, v, e }];
 * Returns { used: [set], left: [{ name, n, median_error, score, why }], scores: [{ name, n, median_error, score }] }.
 */
export function usefulSets(sets, kExpected, { useful = JOINT_FIT_DEFAULTS.useful, minSetPoints = JOINT_FIT_DEFAULTS.minSetPoints } = {}) {
  const used = [], left = [], scores = [];
  for (const s of sets || []) {
    const n = s.t.length, es = Array.from(s.e).filter((x) => x > 0).sort((a, b) => a - b), med = es.length ? es[es.length >> 1] : NaN, score = kExpected > 0 && med > 0 ? kExpected * Math.sqrt(n / 2) / med : NaN;
    const row = { name: s.name, n, median_error: fin(med) ? +med.toPrecision(4) : null, score: fin(score) ? +score.toPrecision(3) : null };
    scores.push(row);
    if (n < minSetPoints) left.push({ ...row, why: `fewer than ${minSetPoints} points` });
    else if (!(med > 0)) left.push({ ...row, why: 'no errors' });
    else if (fin(score) && score < useful) left.push({ ...row, why: `too coarse for an amplitude of ${kExpected.toPrecision(2)} m/s` });
    else used.push(s);
  }
  return { used, left, scores };
}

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
 * Returns { status: 'ok' | 'no windows' | 'no star' | 'no posterior' (stopped with under MIN_EFFECTIVE effective samples:
 * only `best`, no intervals), parameters: { rprs, inc, per, t0 (BJD_TDB), t0_last (the latest window's), ld0, ld1, mstar,
 * rstar, ars, b, t14_h, depth_ppm, rho_star (g/cm³) each { median, lo, hi, best } }, epoch0, chi2, points, windows,
 * windows_available, converged, ncalls, seconds, warnings }.
 */
export function globalFit(product, star, opts = {}) {
  const o = { ...GLOBAL_FIT_DEFAULTS, ...opts }, warnings = [];
  if (!(star && star.mstar && star.rstar && star.mstar[0] > 0 && star.rstar[0] > 0)) return { status: 'no star', warnings: ['The star\'s mass and radius are needed: a/R★ follows from them.'] };
  // other missions' transits of the same planet in the same fit (opts.also: [{ product, shifts, label }]): one Rp/R★,
  // inclination, period and T0, limb darkening of each band under its own prior. The point budget is shared equally.
  const also = (o.also || []).filter((a) => a && a.product && a.product.windows && a.product.windows.length), nB = 1 + also.length;
  const gd = (prod, shifts) => globalData(prod, { shifts: shifts || null, maxPoints: Math.floor(o.maxPoints / nB), binAbove: o.binAbove, binSeconds: o.binSeconds, binCadence: o.binCadence });
  const G = gd(product, o.shifts), bandInfo = [{ label: product.mission || o.label || 'band 1', windows: G.windows, windows_available: G.windows_available, points: G.points }];
  if (G.windows < 1) return { status: 'no windows', warnings };
  for (const [j, a] of also.entries()) { const Gb = gd(a.product, a.shifts); if (Gb.windows < 1) { warnings.push(`${a.label || a.product.mission || `band ${j + 2}`}: no usable window, left out.`); continue; }
    const b = bandInfo.length, n0 = G.points, n1 = n0 + Gb.points, s0 = G.data.segments.length, cat = (A, B, T) => { const out = new T(n1); out.set(A); out.set(B, n0); return out; };
    G.data = { t: cat(G.data.t, Gb.data.t, Float64Array), f: cat(G.data.f, Gb.data.f, Float64Array), e: cat(G.data.e, Gb.data.e, Float64Array), epoch: cat(G.data.epoch, Gb.data.epoch.map((v) => v + s0), Int32Array), regressors: [cat(G.data.regressors[0], Gb.data.regressors[0], Float64Array)], segments: [...G.data.segments, ...Gb.data.segments.map((sg) => ({ ...sg, band: b }))] };
    G.points = n1; G.windows += Gb.windows; G.windows_available += Gb.windows_available; G.binned_windows += Gb.binned_windows;
    bandInfo.push({ label: a.label || a.product.mission || `band ${b + 1}`, windows: Gb.windows, windows_available: Gb.windows_available, points: Gb.points, ld_prior: a.product.ld_prior || null }); }
  const multi = bandInfo.length > 1; let tMin = Infinity, tMax = -Infinity; for (let i = 0; i < G.points; i++) { const x = G.data.t[i]; if (x < tMin) tMin = x; if (x > tMax) tMax = x; }
  if (multi) warnings.push(`${bandInfo.map((b) => b.label).join(' and ')} fitted together with one Rp/R★: light of another star that differs between the missions' apertures is not modelled.`);
  if (G.binned_windows) warnings.push(`Short cadence binned to ${o.binSeconds} s in ${G.binned_windows} windows (the model integrates over the longer exposure).`);
  if (G.windows < G.windows_available) warnings.push(`${G.windows} of ${G.windows_available} windows fitted (one in ${Math.ceil(G.windows_available / G.windows)}), to keep the fit under ${o.maxPoints} points.`);
  const sh = product.shape || {}, ecc = o.ecc ?? sh.ecc ?? 0, omega = o.omega ?? sh.omega ?? 90, eph = o.ephemeris || { per: product.ephemeris.per, t0: product.ephemeris.tmid };
  const M = star.mstar[0], R = star.rstar[0], sM = star.mstar[1] > 0 ? star.mstar[1] : o.mstarFrac * M, sR = star.rstar[1] > 0 ? star.rstar[1] : o.rstarFrac * R;
  // T0 at the transit nearest the middle of the data
  const tm = 0.5 * (tMin + tMax) + TREF, nE = Math.round((tm - eph.t0) / eph.per), t0 = eph.t0 + nE * eph.per, span = Math.max(eph.per, tMax - tMin);
  const nL = Math.round((tMax + TREF - eph.t0) / eph.per);   // the latest window's transit
  const k0 = sh.rprs > 0 ? sh.rprs : 0.05, ars0 = arsFromKepler(eph.per, M, 0, R);
  const incLo = Math.max(40, Math.acos(Math.min(0.999, (1 + 2 * k0) / (0.7 * ars0))) / DEG - 3);
  // (several missions: the ephemeris is carried over nE orbits to the middle of all the data, and its period's error with it)
  const dT = eph.t0_err > 0 ? Math.max(20 * (multi ? Math.hypot(eph.t0_err, nE * (eph.per_err || 0)) : eph.t0_err), 1 / 1440) : 15 / 1440, dP = eph.per_err > 0 ? Math.max(20 * eph.per_err, (1 / 1440) * eph.per / span) : (30 / 1440) * eph.per / span;   // ±20σ of the timing stage's ephemeris; without one, 15 min and 30 min over the span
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
  // bounds from an earlier fit of the same windows (opts.around: { rprs, per, t0 (BJD): [lo, hi] }): the sampler then starts
  // near the transit's answer and spends its calls on what the velocities add
  if (o.around) for (const f of free) { const r = o.around[f.key === 'tmid' ? 't0' : f.key]; if (!r || !(r[1] > r[0]) || f.prior.type !== 'uniform') continue;
    const sh0 = f.key === 'tmid' ? Math.round((t0 - 0.5 * (r[0] + r[1])) / eph.per) * eph.per - TREF : 0, lo = Math.max(f.prior.a, r[0] + sh0), hi = Math.min(f.prior.b, r[1] + sh0); if (hi > lo) { f.prior.a = lo; f.prior.b = hi; } }
  const values = { rprs: k0, inc: Math.max(incLo + 1, Math.min(90, sh.inc ?? 88)), per: eph.per, tmid: t0 - TREF, ecc, omega, ld0: u[0], ld1: u[1], mstar: M, rstar: R, mplanet: 0 };
  for (let b = 1; b < bandInfo.length; b++) { const pr = bandInfo[b].ld_prior, ub = (pr && pr.u) || [0.35, 0.25], sb = (pr && pr.sigma) || o.ldSigma;
    free.push({ key: `ld0@band${b + 1}`, prior: { type: 'truncnormal', a: ub[0], b: sb, lo: 0, hi: 1.2 } }, { key: `ld1@band${b + 1}`, prior: { type: 'truncnormal', a: ub[1], b: sb, lo: -0.5, hi: 0.9 } });
    values[`ld0@band${b + 1}`] = ub[0]; values[`ld1@band${b + 1}`] = ub[1]; }
  for (const s of G.data.segments) s.supersample = supersampleFor(s.exptime, eph.per, k0, ars0);
  // ---- radial velocities: the mass, the eccentricity, a jitter per set
  const sets = (o.rv || []).filter((s) => s && s.t && s.t.length >= 2), joint = sets.length > 0, J = { ...JOINT_FIT_DEFAULTS, ...opts };
  const nRv = sets.reduce((a, s) => a + s.t.length, 0), eccFree = joint && o.circular !== true && nRv - sets.length >= J.minForEcc;
  // the other planets that the velocities can hold: three parameters each, and at least five velocities left over
  let others = joint ? (o.others || []).filter((p) => p && p.per > 0 && p.suffix).slice(0, 4) : [];
  while (others.length && nRv - sets.length - 3 - 3 * others.length < 5) others = others.slice(0, -1);
  // and enough velocities to place each: a planet with a conjunction time needs minForTimed of its own beyond the
  // transiting planet's minForEcc, one without (its phase is searched over the whole orbit) minForUntimed. Without
  // that, 21 velocities and an untimed neighbour near the 2:1 resonance gave a fit that did not converge (TOI-2202 b)
  const needs = (L) => J.minForEcc + L.reduce((a, p) => a + (fin(p.tmid) ? J.minForTimed : J.minForUntimed), 0), offered = others.length;
  while (others.length && nRv - sets.length < needs(others)) { const i = others.map((p) => fin(p.tmid)).lastIndexOf(false); others = others.filter((_, j) => j !== (i >= 0 ? i : others.length - 1)); }
  let rvData = null, mHi = 0;
  if (joint) {
    rvData = sets.map((s) => ({ name: s.name, t: Float64Array.from(s.t, (x) => x - TREF), v: Float64Array.from(s.v), e: Float64Array.from(s.e) }));
    // the amplitude cannot exceed the widest spread a set shows (and the mass, what that amplitude means on a circular orbit)
    let range = 0; const spread = rvData.map((s) => { let lo = Infinity, hi = -Infinity, se = 0; for (let i = 0; i < s.v.length; i++) { if (s.v[i] < lo) lo = s.v[i]; if (s.v[i] > hi) hi = s.v[i]; se += s.e[i]; } const w = Math.max(hi - lo, 5 * se / s.v.length); range = Math.max(range, w); return w; });
    mHi = massFromK(range, eph.per, 0, 90, M);
    free.push({ key: 'mplanet', prior: { type: 'uniform', a: 0, b: mHi } });
    values.mplanet = o.mplanet > 0 && o.mplanet < mHi ? o.mplanet : 0.25 * mHi;
    if (eccFree) { const q = Math.sqrt(J.eccMax), e0 = Math.min(ecc, 0.9 * J.eccMax);
      free.push({ key: 'secosw', prior: { type: 'uniform', a: -q, b: q } }, { key: 'sesinw', prior: { type: 'uniform', a: -q, b: q } });
      values.secosw = Math.sqrt(e0) * Math.cos(omega * DEG); values.sesinw = Math.sqrt(e0) * Math.sin(omega * DEG); }
    rvData.forEach((s, i) => { free.push({ key: jitterKey(i), prior: { type: 'uniform', a: 0, b: spread[i] } }); values[jitterKey(i)] = 0; });
    values.rvlin = 0; values.rvquad = 0;
    // the star's other planets, as velocity signals only (they are given no transit: a grazing-free inclination and a
    // vanishing radius): K free, the period within its catalogue error (or 2%), the conjunction time within a tenth of
    // an orbit of the catalogue's when it has one, else anywhere in one orbit. Circular unless the catalogue says otherwise.
    for (const p of others) { const sfx = p.suffix, dP = Math.max(5 * (p.per_err || 0), p.per_err > 0 ? 0 : 0.02 * p.per, 1e-6 * p.per), tc = fin(p.tmid) ? p.tmid + Math.round((t0 - p.tmid) / p.per) * p.per : t0, half = (fin(p.tmid) ? 0.1 : 0.5) * p.per;
      Object.assign(values, { [`rprs@${sfx}`]: 1e-4, [`inc@${sfx}`]: 30, [`per@${sfx}`]: p.per, [`tmid@${sfx}`]: tc - TREF, [`ecc@${sfx}`]: p.ecc > 0 ? Math.min(p.ecc, 0.9) : 0, [`omega@${sfx}`]: p.omega ?? 90, [`K@${sfx}`]: Math.min(p.k > 0 ? p.k : 0.1 * range, 0.9 * range) });
      // a neighbour whose ephemeris places it within a hundredth of its orbit at every velocity (a transiting planet) has
      // nothing left to find in period or phase: only its amplitude is free. Kepler-37's three neighbours otherwise made
      // a 22-parameter fit that never sampled.
      let far = 0; for (const st of rvData) for (let i = 0; i < st.t.length; i++) far = Math.max(far, Math.abs(st.t[i] + TREF - tc));
      p.held = fin(p.tmid) && p.per_err > 0 && Math.hypot(p.tmid_err > 0 ? p.tmid_err : 0, p.per_err * far / p.per) < J.heldPhase * p.per;
      free.push({ key: `K@${sfx}`, prior: { type: 'uniform', a: 0, b: range } });
      if (!p.held) free.push({ key: `per@${sfx}`, prior: { type: 'uniform', a: p.per - dP, b: p.per + dP } }, { key: `tmid@${sfx}`, prior: { type: 'uniform', a: tc - TREF - half, b: tc - TREF + half } }); }
    if (o.trend) free.push({ key: 'rvlin', prior: { type: 'uniform', a: -range / Math.max(1, o.trendSpan || 1), b: range / Math.max(1, o.trendSpan || 1) } });
  }
  const prob = buildProblem({ data: G.data, values, ldLaw: 'quadratic', kepler: true, free, ...(joint ? { rv: rvData, rvTref: t0 - TREF, ...(others.length ? { planets: ['', ...others.map((p) => p.suffix)], rvOnly: others.map((p) => p.suffix) } : {}) } : {}) });
  const keys = prob.keys, ix = Object.fromEntries(keys.map((k, i) => [k, i])), d = prob.ndim, start = Date.now();
  const ldPairs = bandInfo.slice(1).map((_, j) => [ix[`ld0@band${j + 2}`], ix[`ld1@band${j + 2}`]]);
  const loglike = (th) => (th[ix.ld0] + th[ix.ld1] > 1 || ldPairs.some(([a, b]) => th[a] + th[b] > 1) || (eccFree && th[ix.secosw] ** 2 + th[ix.sesinw] ** 2 >= J.eccMax) ? -1e300 : prob.loglike(th));    // the star darkens to the limb; e inside its bound
  const ns = new MiniNest({ ndim: d, loglike, transform: prob.transform, nlive: o.nlive, seed: o.seed ?? 42, maxCalls: o.maxCalls, maxSeconds: o.maxSeconds, names: keys });
  while (!ns.step(100)) { /* to its end or its budget */ }
  const res = ns.result(), n = res.n, best = res.maxPoint;
  // stopped short with the weight on a few samples: the percentiles would all be one sample's value, an interval of zero
  // width that reads as a perfect measurement. That is no fit: only the best values go out, under a status that says so.
  if (!res.converged && !(res.ess >= MIN_EFFECTIVE)) {
    warnings.push(`The sampler stopped (${res.stopReason || 'budget'}) with ${res.ess >= 1 ? res.ess.toFixed(1) : 'under 1'} effective samples: no uncertainties can be given. Run it for longer.`);
    return { status: 'no posterior', best: Object.fromEntries(keys.map((k, i) => [k === 'tmid' ? 't0' : k, k === 'tmid' ? best[i] + TREF : best[i]])), effective_samples: res.ess, converged: false, ncalls: res.ncalls, stopped: res.stopReason || 'budget', points: G.points, windows: G.windows, windows_available: G.windows_available, seconds: (Date.now() - start) / 1000, warnings };
  }
  const quant = (v) => { const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => v[a] - v[b]); let c = 0, kq = 0; const q = [0.16, 0.5, 0.84], out = []; for (const i of idx) { c += res.weights[i]; while (kq < 3 && c >= q[kq]) { out.push(v[i]); kq++; } } while (out.length < 3) out.push(v[idx[n - 1]]); return out; };
  const mp = joint ? (t) => t[ix.mplanet] : () => 0, eOf = eccFree ? (t) => t[ix.secosw] ** 2 + t[ix.sesinw] ** 2 : () => ecc, wOf = eccFree ? (t) => Math.atan2(t[ix.sesinw], t[ix.secosw]) / DEG : () => omega;
  const ars = (t) => arsFromKepler(t[ix.per], t[ix.mstar], mp(t), t[ix.rstar]);
  const defs = {
    rprs: (t) => t[ix.rprs], inc: (t) => t[ix.inc], per: (t) => t[ix.per], t0: (t) => t[ix.tmid] + TREF, t0_last: (t) => t[ix.tmid] + TREF + (nL - nE) * t[ix.per], ld0: (t) => t[ix.ld0], ld1: (t) => t[ix.ld1], mstar: (t) => t[ix.mstar], rstar: (t) => t[ix.rstar],
    ars, b: (t) => impactParameter(ars(t), t[ix.inc], eOf(t), wOf(t)), t14_h: (t) => 24 * transitDuration(t[ix.per], ars(t), t[ix.inc], t[ix.rprs], eOf(t), wOf(t)),
    depth_ppm: (t) => 1e6 * t[ix.rprs] ** 2, rho_star: (t) => rhoFromMR(t[ix.mstar], t[ix.rstar]),
  };
  ldPairs.forEach(([a, b], j) => { defs[`ld0_band${j + 2}`] = (t) => t[a]; defs[`ld1_band${j + 2}`] = (t) => t[b]; });
  if (joint) {
    Object.assign(defs, { mplanet: mp, mplanet_earth: (t) => MEARTH_PER_MJUP * mp(t), k_ms: (t) => semiAmplitude(t[ix.per], eOf(t), t[ix.inc], mp(t), t[ix.mstar]) });
    if (eccFree) Object.assign(defs, { ecc: eOf, omega: wOf, secosw: (t) => t[ix.secosw], sesinw: (t) => t[ix.sesinw] });
    rvData.forEach((_, i) => { defs[`jitter_${i + 1}`] = (t) => t[ix[jitterKey(i)]]; });
    if (o.trend) defs.rvlin = (t) => t[ix.rvlin];
    for (const p of others) { defs[`k_ms@${p.suffix}`] = (t) => t[ix[`K@${p.suffix}`]]; defs[`per@${p.suffix}`] = p.held ? () => values[`per@${p.suffix}`] : (t) => t[ix[`per@${p.suffix}`]]; defs[`tconj@${p.suffix}`] = p.held ? () => values[`tmid@${p.suffix}`] + TREF : (t) => t[ix[`tmid@${p.suffix}`]] + TREF; }
  }
  const q95 = (v) => { const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => v[a] - v[b]); let c = 0; for (const i of idx) { c += res.weights[i]; if (c >= 0.95) return v[i]; } return v[idx[n - 1]]; };
  const parameters = {};
  for (const [k, f] of Object.entries(defs)) { const v = new Float64Array(n); for (let i = 0; i < n; i++) v[i] = f(res.samples.subarray(i * d, i * d + d)); const [lo, median, hi] = quant(v); parameters[k] = { median, lo, hi, best: f(best) }; if (k === 'mplanet' || k === 'mplanet_earth' || k === 'k_ms' || k === 'ecc') parameters[k].upper95 = q95(v); }
  const det = prob.detail(best);
  let rvOut = null;
  if (joint) {
    // is the amplitude measured? K over its own half-interval; under 3 the mass is an upper limit
    const K = parameters.k_ms, kSig = K.median / Math.max(1e-12, 0.5 * (K.hi - K.lo)), detected = kSig >= 3;
    if (!detected) warnings.push(`The velocity amplitude is not measured (${kSig.toFixed(1)}σ): the mass is an upper limit, ${parameters.mplanet.upper95.toPrecision(3)} M Jup at 95%.`);
    if (eccFree && parameters.ecc.median < 2.45 * 0.5 * (parameters.ecc.hi - parameters.ecc.lo)) warnings.push(`The eccentricity is consistent with zero (under ${parameters.ecc.upper95.toFixed(3)} at 95%); ω is then not defined.`);
    if (offered > others.length) warnings.push(`${offered - others.length} of the star's other planets ${offered - others.length === 1 ? 'is' : 'are'} not in the velocity model: ${nRv} velocities are too few to place ${offered - others.length === 1 ? 'it' : 'them'}. The signal is then left in the scatter and the jitter.`);
    if (parameters.mplanet.upper95 > 0.9 * mHi) warnings.push('The mass runs into the upper edge of its prior (the widest spread of the velocities): other signals or outliers dominate them.');
    rvOut = { points: nRv, ecc_free: eccFree, detected, others_left_out: offered - others.length, others: others.map((p) => { const K2 = parameters[`k_ms@${p.suffix}`]; return { name: p.name || p.suffix, suffix: p.suffix, k_ms: K2.median, k_sigma: +(K2.median / Math.max(1e-12, 0.5 * (K2.hi - K2.lo))).toFixed(2), per: parameters[`per@${p.suffix}`].median, ephemeris_held: !!p.held, ecc_held: p.ecc > 0 ? Math.min(p.ecc, 0.9) : 0 }; }), k_sigma: +kSig.toFixed(2), mass_prior_max: mHi,
      sets: rvData.map((s, i) => { const r = det && det.rv && det.rv[i]; let ss = 0; if (r) for (let j = 0; j < s.v.length; j++) ss += (s.v[j] - r.gamma - r.model[j]) ** 2; return { name: s.name, n: s.v.length, gamma: r ? r.gamma : null, chi2: r ? r.chi2 : null, rms: r ? Math.sqrt(ss / s.v.length) : null, jitter: parameters[`jitter_${i + 1}`].median }; }) };
  }
  if (!res.converged) warnings.push(`The sampler stopped before it converged (${res.stopReason || 'budget'}): the uncertainties are approximate.`);
  for (const [k, p] of [['rprs', free[0].prior], ['inc', free[1].prior], ['per', free[2].prior]]) { const m = k === 'inc' ? parameters.inc : parameters[k], w = p.b - p.a; if ((m.median - p.a < 0.02 * w && !(k === 'inc')) || (p.b - m.median < 0.02 * w && k !== 'inc')) warnings.push(`${k} sits at the edge of its prior.`); }
  if (parameters.b.median > 1 - parameters.rprs.median) warnings.push('A grazing transit: Rp/R★ and the inclination are degenerate, and the radius ratio is a lower limit.');
  // each band's share of χ² at the best values (the model: each window's baseline times the transit)
  if (multi && det && det.base && det.transit) { const c = bandInfo.map(() => 0), sb = G.data.segments.map((sg) => sg.band | 0); for (let i = 0; i < G.points; i++) { const r = (G.data.f[i] - det.base[i] * det.transit[i]) / G.data.e[i]; c[sb[G.data.epoch[i]]] += r * r; } bandInfo.forEach((b, j) => { b.chi2 = c[j]; }); }
  return { status: 'ok', ...(multi ? { bands: bandInfo.map(({ ld_prior, ...b }) => b) } : {}), parameters, epoch0: nE, epochs_to_last: nL - nE, ecc: eccFree ? parameters.ecc.median : ecc, omega: eccFree ? parameters.omega.median : omega, ...(joint ? { rv: rvOut, ...(det ? { chi2_lc: det.chi2lc, chi2_rv: det.chi2rv } : {}) } : {}), chi2: det ? det.chi2 : null, points: G.points, windows: G.windows, windows_available: G.windows_available, converged: !!res.converged, ncalls: res.ncalls, logZ: res.logZ, seconds: (Date.now() - start) / 1000,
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

/**
 * The mid-time shift of each transit of a planet with timing variations, to take them out before the shape is fitted.
 * oc: the measured O − C, [{ product_epoch, oc_min, err_min }] (timingAnalysis); epochs: every window's epoch.
 * A transit with a time of its own keeps its measured O − C when that is better known than the curve (its error under
 * the scatter of the times about the curve); every other transit, those too shallow to time among them, takes the
 * curve: a line and two sinusoids fitted to the measured O − C (twoTermFit, the terms the timing table is made of),
 * used when it explains half the variance or more, only inside the span of the measured times and never beyond
 * the largest measured O − C; no period shorter than twice the usual spacing of the times is fitted. The curve has
 * eight numbers, so it is fitted from SHIFT_CURVE_MIN times on and its scatter is counted per degree of freedom
 * (WASP-148 b's 12 times once gave a curve 0.9 min from every one of them, and no transit kept its own time).
 * Returns { shifts: Map(epoch -> days), measured, curve (numbers of each), unshifted, terms: [{ period_epochs, amp_min }] | null, rms_curve_min }.
 */
export const SHIFT_CURVE_MIN = 20;
export function timingShifts(oc, epochs, { minExplained = 0.5 } = {}) {
  const M = new Map((oc || []).filter((r) => fin(r.oc_min)).map((r) => [r.product_epoch ?? r.epoch, r])), shifts = new Map(); let F = null, rms = Infinity;
  const rows = [...M.entries()].sort((a, b) => a[0] - b[0]);
  if (rows.length >= SHIFT_CURVE_MIN) { try { const gaps = rows.slice(1).map((r, i) => r[0] - rows[i][0]).sort((x, y) => x - y), step = gaps[gaps.length >> 1];   // no period under twice the usual spacing of the times: it could not be told from its alias
    const f = twoTermFit(rows.map((r) => r[0]), rows.map((r) => r[1].oc_min / 1440), rows.map((r) => Math.max(r[1].err_min, 1e-3) / 1440), { minPeriod: Math.max(2, 2 * step) }); if (f.terms.length && f.explained >= minExplained) { F = f; rms = f.rms * 1440 * Math.sqrt(rows.length / (rows.length - 8)); } } catch { /* too few times for two terms */ } }
  const lo = rows.length ? rows[0][0] : 0, hi = rows.length ? rows[rows.length - 1][0] : 0; let measured = 0, curve = 0, unshifted = 0;
  // the curve's value at E is the model's O − C: twoTermFit's model is about its own line, fitted to the O − C given
  let vLo = Infinity, vHi = -Infinity; for (const [, r] of rows) { vLo = Math.min(vLo, r.oc_min / 1440); vHi = Math.max(vHi, r.oc_min / 1440); }
  const at = (E) => Math.min(vHi, Math.max(vLo, F.model(E) + (F.t0 + F.per * E)));   // never beyond what was measured
  for (const E of new Set(epochs)) { const r = M.get(E);
    if (r && (!F || r.err_min <= rms)) { shifts.set(E, r.oc_min / 1440); measured++; }
    else if (F && E >= lo && E <= hi) { shifts.set(E, at(E)); curve++; }
    else if (r) { shifts.set(E, r.oc_min / 1440); measured++; }
    else unshifted++; }
  return { shifts, measured, curve, unshifted, terms: F ? F.terms.map((t) => ({ period_epochs: t.period, amp_min: t.amp * 1440 })) : null, rms_curve_min: F ? rms : null };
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

/**
 * The joint fit of one planet: the global fit's windows with radial velocities (the example hd80606-joint, for the
 * survey). rv: [{ name, t (BJD_TDB), v, e (m/s) }], already chosen (usefulSets). opts as globalFit's, and { circular
 * (hold e at opts.ecc), mplanet (a starting mass, M Jup), trend (a linear drift, with trendSpan days), around (bounds of
 * rprs, per and t0 from the transit-only fit, [lo, hi] each) }.
 * Returns globalFit's record with parameters.mplanet (M Jup), mplanet_earth, k_ms (each with upper95), ecc, omega (when
 * e is free), jitter_<i>, and rv: { points, ecc_free, detected (K at 3σ or more), k_sigma, sets: [{ name, n, gamma, rms, jitter }],
 * others: [{ name, k_ms, k_sigma, per }] }. opts.others: the star's other planets as velocity signals, [{ suffix ('c'), name, per,
 * per_err, tmid (BJD of a conjunction, or null), ecc, omega, k (a starting amplitude) }], as many as the velocities can hold.
 */
export function jointFit(product, star, rv, opts = {}) {
  if (!(rv && rv.some((s) => s && s.t && s.t.length >= 2))) return { status: 'no velocities', warnings: [] };
  // fewer windows than the transit-only fit (maxPoints): the shape is already bounded by that fit (`around`), and the
  // velocities' parameters do not gain from every transit, while the sampler's time goes with the points
  return globalFit(product, star, { maxCalls: JOINT_FIT_DEFAULTS.maxCalls, maxPoints: JOINT_FIT_DEFAULTS.maxPoints, ...opts, rv });
}

/**
 * Every transiting planet of one star in one fit (one mission): each planet's windows (the other planets divided out,
 * as the timing products hold them; its measured timing variations taken out by its shifts) model that planet only
 * (data.segments[s].planets of buildProblem), each planet has its own Rp/R★, inclination, period and T0, and the star
 * is shared: one M★ and R★ under their priors, so every planet's a/R★ follows from one stellar density by Kepler's law
 * (never sampled), and one pair of limb-darkening coefficients. Circular orbits.
 * planets: [{ product, shifts (Map epoch -> days | null), ephemeris ({ t0, per, t0_err, per_err } | null: the product's),
 *   around ({ rprs, per, t0: [lo, hi] } from the planet's own fit, optional) }],
 * at least two; star as in globalFit; opts as globalFit's (maxPoints is shared equally among the planets).
 * Returns { status: 'ok' | 'no windows' | 'no star' | 'too few planets' | 'no posterior', planets: [{ planet, suffix,
 * windows, windows_available, points, parameters: { rprs, inc, per, t0, ars, b, t14_h, depth_ppm } }], star:
 * { ld0, ld1, mstar, rstar, rho_star } (each { median, lo, hi, best }), converged, ncalls, seconds, points, warnings }.
 */
export function systemFit(planets, star, opts = {}) {
  const o = { ...GLOBAL_FIT_DEFAULTS, ...opts }, warnings = [], t0c = Date.now();
  if (!(star && star.mstar && star.rstar && star.mstar[0] > 0 && star.rstar[0] > 0)) return { status: 'no star', warnings: ['The star\'s mass and radius are needed: a/R★ follows from them.'] };
  const use = (planets || []).filter((p) => p && p.product && p.product.windows && p.product.windows.length);
  if (use.length < 2) return { status: 'too few planets', warnings };
  const M = star.mstar[0], R = star.rstar[0], sM = star.mstar[1] > 0 ? star.mstar[1] : o.mstarFrac * M, sR = star.rstar[1] > 0 ? star.rstar[1] : o.rstarFrac * R;
  const parts = [];
  for (const p of use) { const G = globalData(p.product, { shifts: p.shifts || null, maxPoints: Math.floor(o.maxPoints / use.length), binAbove: Math.floor(o.binAbove / use.length), binSeconds: o.binSeconds, binCadence: o.binCadence });
    if (G.windows < 1) { warnings.push(`${p.product.planet}: no usable window, left out.`); continue; } parts.push({ p, G }); }
  if (parts.length < 2) return { status: parts.length ? 'too few planets' : 'no windows', warnings };
  const sfx = parts.map((_, j) => (j === 0 ? '' : `p${j + 1}`)), key = (k, j) => (j === 0 ? k : `${k}@${sfx[j]}`);
  // the windows of all planets, one after the other; each segment names its planet
  const N = parts.reduce((a, x) => a + x.G.points, 0), t = new Float64Array(N), f = new Float64Array(N), e = new Float64Array(N), ep = new Int32Array(N), xr = new Float64Array(N), segments = [];
  let k = 0;
  parts.forEach(({ G }, j) => { const s0 = segments.length; for (let i = 0; i < G.points; i++, k++) { t[k] = G.data.t[i]; f[k] = G.data.f[i]; e[k] = G.data.e[i]; ep[k] = G.data.epoch[i] + s0; xr[k] = G.data.regressors[0][i]; }
    for (const sg of G.data.segments) segments.push({ ...sg, planets: [sfx[j]], planet: j }); });
  const free = [], values = { ld0: 0, ld1: 0, mstar: M, rstar: R }, info = [];
  parts.forEach(({ p, G }, j) => {
    const prod = p.product, sh = prod.shape || {}, eph = p.ephemeris || { per: prod.ephemeris.per, t0: prod.ephemeris.tmid };
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < G.points; i++) { lo = Math.min(lo, G.data.t[i]); hi = Math.max(hi, G.data.t[i]); }
    const nE = Math.round((0.5 * (lo + hi) + TREF - eph.t0) / eph.per), tc = eph.t0 + nE * eph.per, span = Math.max(eph.per, hi - lo), nL = Math.round((hi + TREF - eph.t0) / eph.per);
    const k0 = sh.rprs > 0 ? sh.rprs : 0.05, ars0 = arsFromKepler(eph.per, M, 0, R), incLo = Math.max(40, Math.acos(Math.min(0.999, (1 + 2 * k0) / (0.7 * ars0))) / DEG - 3);
    const dT = eph.t0_err > 0 ? Math.max(20 * eph.t0_err, 1 / 1440) : 15 / 1440, dP = eph.per_err > 0 ? Math.max(20 * eph.per_err, (1 / 1440) * eph.per / span) : (30 / 1440) * eph.per / span;
    const fr = [{ key: key('rprs', j), prior: { type: 'uniform', a: Math.max(0.003, 0.3 * k0), b: Math.min(0.8, 3 * k0) } }, { key: key('inc', j), prior: { type: 'uniform', a: incLo, b: 90 } },
      { key: key('per', j), prior: { type: 'uniform', a: eph.per - dP, b: eph.per + dP } }, { key: key('tmid', j), prior: { type: 'uniform', a: tc - TREF - dT, b: tc - TREF + dT } }];
    // bounds from the planet's own fit (p.around: { rprs, per, t0 (BJD): [lo, hi] }), as the joint fit takes them: the
    // sampler starts near each planet's answer and spends its calls on what the shared star adds
    if (p.around) fr.forEach((f, i) => { if (i === 1) return; const r = p.around[['rprs', 'inc', 'per', 't0'][i]]; if (!r || !(r[1] > r[0])) return;
      // T0 moved to this fit's reference epoch, widened by the period's band over the cycles between
      const Pa = p.around.per ? 0.5 * (p.around.per[0] + p.around.per[1]) : eph.per, n = i === 3 ? Math.round((tc - 0.5 * (r[0] + r[1])) / Pa) : 0, s0 = i === 3 ? n * Pa - TREF : 0,
        w = i === 3 && p.around.per ? Math.abs(n) * 0.5 * (p.around.per[1] - p.around.per[0]) : 0,
        lo = Math.max(f.prior.a, r[0] + s0 - w), hi = Math.min(f.prior.b, r[1] + s0 + w); if (hi > lo) { f.prior.a = lo; f.prior.b = hi; } });
    free.push(...fr);
    values[key('rprs', j)] = Math.min(fr[0].prior.b, Math.max(fr[0].prior.a, k0));
    Object.assign(values, { [key('inc', j)]: Math.max(incLo + 1, Math.min(90, sh.inc ?? 88)), [key('per', j)]: eph.per, [key('tmid', j)]: tc - TREF, [key('ecc', j)]: 0, [key('omega', j)]: 90, [key('mplanet', j)]: 0 });
    for (const sg of segments) if (sg.planet === j) sg.supersample = supersampleFor(sg.exptime, eph.per, k0, ars0);
    info.push({ planet: prod.planet, suffix: sfx[j], nE, nL, windows: G.windows, windows_available: G.windows_available, points: G.points,
      bounds: { rprs: [fr[0].prior.a, fr[0].prior.b], per: [fr[2].prior.a, fr[2].prior.b], t0: [fr[3].prior.a + TREF, fr[3].prior.b + TREF], from_own_fit: !!p.around } });
  });
  // limb darkening: the first planet's prior (one star, one band)
  const ldp = parts[0].p.product.ld_prior, u = (ldp && ldp.u) || [0.35, 0.25], sig = (ldp && ldp.sigma) || o.ldSigma; values.ld0 = u[0]; values.ld1 = u[1];
  free.push({ key: 'ld0', prior: { type: 'truncnormal', a: u[0], b: sig, lo: 0, hi: 1.2 } }, { key: 'ld1', prior: { type: 'truncnormal', a: u[1], b: sig, lo: -0.5, hi: 0.9 } },
    { key: 'mstar', prior: { type: 'truncnormal', a: M, b: sM, lo: Math.max(0.05, M - 5 * sM), hi: M + 5 * sM } }, { key: 'rstar', prior: { type: 'truncnormal', a: R, b: sR, lo: Math.max(0.05, R - 5 * sR), hi: R + 5 * sR } });
  segments.forEach((sg) => { delete sg.planet; });
  const prob = buildProblem({ data: { t, f, e, epoch: ep, regressors: [xr], segments }, values, ldLaw: 'quadratic', kepler: true, planets: sfx, free });
  const keys = prob.keys, ix = Object.fromEntries(keys.map((x, i) => [x, i])), d = prob.ndim;
  const loglike = (th) => (th[ix.ld0] + th[ix.ld1] > 1 ? -1e300 : prob.loglike(th));
  const ns = new MiniNest({ ndim: d, loglike, transform: prob.transform, nlive: o.nlive, seed: o.seed ?? 42, maxCalls: o.maxCalls, maxSeconds: o.maxSeconds, names: keys });
  while (!ns.step(100)) { /* to its end or its budget */ }
  const res = ns.result(), n = res.n, best = res.maxPoint, seconds = (Date.now() - t0c) / 1000;
  if (!res.converged && !(res.ess >= MIN_EFFECTIVE)) { warnings.push(`The sampler stopped (${res.stopReason || 'budget'}) with ${res.ess >= 1 ? res.ess.toFixed(1) : 'under 1'} effective samples: no uncertainties can be given.`);
    return { status: 'no posterior', planets: info, effective_samples: res.ess, converged: false, ncalls: res.ncalls, seconds, points: N, warnings }; }
  const quant = (v) => { const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => v[a] - v[b]); let c = 0, kq = 0; const q = [0.16, 0.5, 0.84], out = []; for (const i of idx) { c += res.weights[i]; while (kq < 3 && c >= q[kq]) { out.push(v[i]); kq++; } } while (out.length < 3) out.push(v[idx[n - 1]]); return out; };
  const summary = (fn) => { const v = new Float64Array(n); for (let i = 0; i < n; i++) v[i] = fn(res.samples.subarray(i * d, i * d + d)); const [lo, median, hi] = quant(v); return { median, lo, hi, best: fn(best) }; };
  const starOut = { ld0: summary((th) => th[ix.ld0]), ld1: summary((th) => th[ix.ld1]), mstar: summary((th) => th[ix.mstar]), rstar: summary((th) => th[ix.rstar]), rho_star: summary((th) => rhoFromMR(th[ix.mstar], th[ix.rstar])) };
  const out = info.map((pl, j) => { const g = (x) => (th) => th[ix[key(x, j)]], ars = (th) => arsFromKepler(th[ix[key('per', j)]], th[ix.mstar], 0, th[ix.rstar]);
    const parameters = { rprs: summary(g('rprs')), inc: summary(g('inc')), per: summary(g('per')), t0: summary((th) => th[ix[key('tmid', j)]] + TREF), t0_last: summary((th) => th[ix[key('tmid', j)]] + TREF + (pl.nL - pl.nE) * th[ix[key('per', j)]]),
      ars: summary(ars), b: summary((th) => impactParameter(ars(th), th[ix[key('inc', j)]], 0, 90)), t14_h: summary((th) => 24 * transitDuration(th[ix[key('per', j)]], ars(th), th[ix[key('inc', j)]], th[ix[key('rprs', j)]], 0, 90)), depth_ppm: summary((th) => 1e6 * th[ix[key('rprs', j)]] ** 2) };
    if (parameters.b.median > 1 - parameters.rprs.median) warnings.push(`${pl.planet}: a grazing transit; its Rp/R★ is a lower limit.`);
    return { ...pl, parameters }; });
  if (!res.converged) warnings.push(`The sampler stopped before it converged (${res.stopReason || 'budget'}): the uncertainties are approximate.`);
  return { status: 'ok', planets: out, star: starOut, converged: !!res.converged, ncalls: res.ncalls, seconds, points: N, priors: { ld: { u, sigma: sig }, mstar: [M, sM], rstar: [R, sR] }, warnings };
}
