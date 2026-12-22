// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A transiting planet too shallow to time one transit at a time, whose transits do not keep one period (timing
// variations of hours): TOI-1408 c is the case this was written for. Folding the whole light curve at a constant period
// smears such a planet away, and the per-transit timing of src/core/tesstimes.js has nothing to hold on to. What the
// data do allow is a local ephemeris: within one TESS sector (27 d, short against the variations' period) the transits
// are close to evenly spaced, so each sector is searched on its own for the period and phase near the catalogue's that
// give the deepest mean transit. The sectors' mid-times, one per sector, are then the planet's O − C, and the transits
// can be laid on one another at their local times (a stack corrected for the timing variations) and fitted.
//
//   foldedEphemeris(L, opts)            the plain case first: one period through all the data, refined about the
//                                       catalogue's, with the same search at other phases as its control
//   localEphemerides(L, ranges, opts)   one row per sector: local period, the mid-time of the transit nearest the
//                                       sector's middle, depth, SNR, and the same search where no planet is (control)
//   shallowMode(loc, fold)              which of the two the data support: 'sectors', 'folded' or 'none'
//   linearRows(ranges, eph)             rows that all keep one ephemeris (what a folded planet passes on below)
//   stitchEphemeris(rows, opts)         the linear ephemeris through the sectors' mid-times (the cycle count across
//                                       the gaps chosen by the fit), their O − C, the next-best cycle count
//   localTransits(rows, lo, hi)         every transit's time from its sector's local ephemeris
//   stackedProduct(L, rows, eph, opts)  the windows about those times as a timing product, for globalFit (surveyfit.js)
//
// The alignment is chosen on the data it is then measured from, so the depth of a sector is biased high; the control
// rows (the same search at periods beside the planet's) say how much noise alone gives, and test/shallow.test.mjs
// measures the bias with injected planets. No DOM, no network.
import { fitAt } from './transitsearch.js';

const fin = Number.isFinite;

/** The part of a prepared light curve (prepareSearch's L) between two times, as an L of its own (shared buffers). */
export function sliceL(L, a, b) {
  let i0 = 0, n = L.t.length; { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (L.t[m] < a) lo = m + 1; else hi = m; } i0 = lo; }
  let i1 = i0; while (i1 < n && L.t[i1] <= b) i1++;
  return { t: L.t.subarray(i0, i1), f: L.f.subarray(i0, i1), sigma: L.sigma.subarray(i0, i1), noise: L.noise, base: L.base, span: i1 > i0 ? L.t[i1 - 1] - L.t[i0] : 0, i0, i1 };
}

// the best (period, phase) of one stretch between two periods: a coarse grid, then a finer one about its best
function bestLocal(Ls, pLo, pHi, dur, keep = null) {
  const n = Ls.t.length; if (n < 50) return null;
  const tm = 0.5 * (Ls.t[0] + Ls.t[n - 1]), span = Math.max(1, Ls.span), pm = 0.5 * (pLo + pHi);
  const dP = Math.min(0.5 * (pHi - pLo) || 1e-4, 0.5 * pm * (dur / 4) / (span / 2)), dT = dur / 4, k = keep ? { keep } : {};
  const at = (P, tc) => { const x = fitAt(Ls, P, tc, dur, k); return x && x.transits.length >= 2 ? x : null; };
  let best = null, trials = 0;
  for (let P = pLo; P <= pHi + 1e-12; P += dP) for (let ph = -P / 2; ph < P / 2; ph += dT) { const x = at(P, tm + ph); trials++; if (x && (!best || x.snr > best.snr)) best = { ...x, P, tc: tm + ph }; }
  if (!best) return null;
  // refine, and the range of (P, tc) within 1 of the best χ² (snr² is the χ² gained over no transit): the errors
  const c = { P: best.P, tc: best.tc }; let tLo = Infinity, tHi = -Infinity, qLo = Infinity, qHi = -Infinity; const near = [];
  for (let i = -8; i <= 8; i++) for (let j = -12; j <= 12; j++) { const P = c.P + (i * dP) / 4, tc = c.tc + (j * dT) / 4; if (P < pLo - dP || P > pHi + dP) continue; const x = at(P, tc); if (!x) continue; near.push({ P, tc, snr: x.snr }); if (x.snr > best.snr) best = { ...x, P, tc }; }
  for (const q of near) if (q.snr * q.snr >= best.snr * best.snr - 1) { tLo = Math.min(tLo, q.tc); tHi = Math.max(tHi, q.tc); qLo = Math.min(qLo, q.P); qHi = Math.max(qHi, q.P); }
  const tc = best.tc - best.P * Math.round((best.tc - tm) / best.P);
  return { per: best.P, tc, tc_err: Math.max(dT / 8, 0.5 * (tHi - tLo)), per_err: Math.max(dP / 8, 0.5 * (qHi - qLo)), depth: best.depth, err: best.err, snr: best.snr, transits: best.transits.length, points: best.points, trials };
}

/**
 * The planet's local ephemeris in each stretch of data.
 * L: prepareSearch's light curve (flat; other planets already subtracted). ranges: [{ sector?, a, b }] (times as L's).
 * opts: { per (the catalogue's period, days), width (0.035: periods searched, as a fraction either side), dur (days:
 * the transit's duration), control (true: the same search in the two period ranges beside the planet's, 3 widths away,
 * where it is not), keep }.
 * Returns { rows: [{ sector, a, b, per, per_err, tc, tc_err, depth, err, snr, transits, points, control_snr,
 *   contaminated (its control is far above the others: something else dips there), detected }],
 *   control: { median, max, n, outliers } (over the sectors, the outliers left out: what noise gives), threshold
 *   (control.max), detected (rows above it) }.
 */
export function localEphemerides(L, ranges, opts = {}) {
  const per = opts.per, w = opts.width ?? 0.035, dur = opts.dur; if (!(per > 0 && dur > 0)) throw new Error('localEphemerides: per and dur are needed');
  const rows = [], ctl = [];
  for (const r of ranges) {
    const Ls = sliceL(L, r.a, r.b), keep = opts.keep ? opts.keep.subarray(Ls.i0, Ls.i1) : null, x = bestLocal(Ls, per * (1 - w), per * (1 + w), dur, keep); if (!x) continue;
    let cs = null;
    if (opts.control !== false) for (const s of [-1, 1]) { const c0 = per * (1 + 3 * s * w), c = bestLocal(Ls, c0 * (1 - w), c0 * (1 + w), dur, keep); if (c) { ctl.push(c.snr); cs = Math.max(cs ?? -Infinity, c.snr); } }
    rows.push({ sector: r.sector ?? null, a: r.a, b: r.b, ...x, control_snr: cs });
  }
  // what noise gives: the control rows, without those far above the rest (a sector where something else dips: an
  // eclipse, another planet's transit left in). Such a sector's own row is not counted either.
  ctl.sort((p, q) => p - q);
  const cm = ctl.length ? ctl[ctl.length >> 1] : null, dev = ctl.map((c) => Math.abs(c - cm)).sort((p, q) => p - q), cut = ctl.length ? cm + 5 * 1.4826 * Math.max(0.2, dev[dev.length >> 1]) : Infinity;
  const clean = ctl.filter((c) => c <= cut), control = ctl.length ? { median: cm, max: clean[clean.length - 1], n: ctl.length, outliers: ctl.length - clean.length } : null, threshold = control ? control.max : 5;
  for (const r of rows) { r.contaminated = r.control_snr != null && r.control_snr > cut; r.detected = !r.contaminated && r.snr > threshold; }
  return { rows, control, threshold, detected: rows.filter((r) => r.detected).length, per, width: w, dur };
}

/** The SNR a fold at one period has to reach (the search's own limit for a signal, transitsearch.js). */
export const FOLD_SNR = 7.1;
/** A transit whose depth is this many of its own errors from the median of the others is not this planet's. */
export const SINGLE_MAX_SIGMA = 5;

// fitAt without the transits that stand out from the others (an eclipse, another planet's transit, a flare's wake):
// the weighted mean depth of the rest
function fitShallow(L, per, t0, dur, keep = null) {
  const x = fitAt(L, per, t0, dur, keep ? { keep } : {}); if (!x) return null;
  const d = x.transits.map((q) => q.depth).sort((p, q) => p - q), med = d[d.length >> 1];
  let a = 0, b = 0, n = 0; for (const q of x.transits) if (Math.abs(q.depth - med) <= SINGLE_MAX_SIGMA * q.err) { a += q.depth / (q.err * q.err); b += 1 / (q.err * q.err); n++; }
  return b > 0 ? { per, t0, dur, depth: a / b, err: 1 / Math.sqrt(b), snr: a / Math.sqrt(b), transits: n, set_aside: x.transits.length - n, each: x.transits } : null;
}

/**
 * One period through all the data: the ephemeris near the catalogue's (opts: { per, t0, dur, keep (0 where a point is
 * left out: another planet's masked transit) }, times as L's) that
 * gives the deepest mean transit. A grid of ±12 steps in period (a step moves the ends of the data by a quarter of a
 * duration) and ±1.5 durations in mid-time, then finer steps about its best with the duration free. Transits that stand out from the
 * others (SINGLE_MAX_SIGMA) are set aside: something else dips there. The control is the same search started a
 * quarter, a half and three quarters of an orbit away, where the planet is not.
 * Returns { per, per_err, t0 (the transit nearest the middle of the data), t0_err, dur, depth, err, snr, transits,
 * set_aside, single_snr (the median SNR of one transit: at 5 or more the transits could be timed one by one),
 * control: { max, n }, detected (SNR of FOLD_SNR or more, and above the control) } or null.
 */
export function foldedEphemeris(L, opts = {}) {
  const { per, t0, dur } = opts, keep = opts.keep || null; if (!(per > 0 && dur > 0 && fin(t0))) throw new Error('foldedEphemeris: per, t0 and dur are needed');
  const n = L.t.length, mid = 0.5 * (L.t[0] + L.t[n - 1]), span = Math.max(per, L.t[n - 1] - L.t[0]), dP = (0.25 * dur * per) / span, dT = dur / 4;
  const from = (tc0) => { const c = tc0 + Math.round((mid - tc0) / per) * per; let best = null;
    for (let i = -12; i <= 12; i++) for (let j = -6; j <= 6; j++) { const x = fitShallow(L, per + i * dP, c + j * dT, dur, keep); if (x && (!best || x.snr > best.snr)) best = x; }
    // finer steps about the best, the duration free as well: a template shorter than the transit leaves the mid-time
    // and the period free to wander inside it
    for (let s = 0.5; best && s > 0.05; s /= 2) for (let rep = 0, moved = true; moved && rep < 3; rep++) { moved = false; const c0 = best;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (const d of [1 - 0.4 * s, 1, 1 + 0.4 * s]) { const x = fitShallow(L, c0.per + i * s * dP, c0.t0 + j * s * dT, c0.dur * d, keep); if (x && x.snr > best.snr) { best = x; moved = true; } } }
    return best; };
  const B = from(t0); if (!B) return null;
  const ctl = [0.25, 0.5, 0.75].map((s) => from(t0 + s * per)).filter(Boolean).map((x) => x.snr), cmax = ctl.length ? Math.max(...ctl) : 0;
  // the errors: how far the period and the mid-time (at the middle of the data) go before χ² rises by 1
  const s2 = B.snr * B.snr;
  const reach = (f, step) => { let lo = 0, hi = 0; for (let k = 1; k <= 60; k++) { const x = f(-k * step); if (x && x.snr * x.snr >= s2 - 1) lo = k; else break; } for (let k = 1; k <= 60; k++) { const x = f(k * step); if (x && x.snr * x.snr >= s2 - 1) hi = k; else break; } return Math.max(step, 0.5 * (lo + hi + 1) * step); };
  // floors: a transit's mid-time is not known better than a quarter of its duration over the SNR (the ingress is what
  // times it), and the period not better than that over the span of the data
  const t0_err = Math.max(reach((d) => fitShallow(L, B.per, B.t0 + d, B.dur, keep), B.dur / 48), (0.25 * B.dur) / B.snr), per_err = Math.max(reach((d) => fitShallow(L, B.per + d, B.t0, B.dur, keep), dP / 12), (t0_err * B.per * Math.sqrt(12)) / span);
  const one = B.each.map((q) => q.snr).sort((p, q) => p - q), single_snr = one[one.length >> 1];
  return { per: B.per, per_err, t0: B.t0, t0_err, dur: B.dur, depth: B.depth, err: B.err, snr: B.snr, transits: B.transits, set_aside: B.set_aside, single_snr, control: { max: cmax, n: ctl.length }, detected: B.snr >= FOLD_SNR && B.snr > cmax };
}

/**
 * Which treatment the data support. 'sectors': at least three sectors and a third of them above the control, and,
 * where the fold at one period is a detection too, the fold is under 0.7 of their mean depth (timing variations smear
 * it: shallower and longer) and the sectors carry more signal than it (their SNRs joined, each less what the same
 * search gives where no planet is, loc.control.median: a few sectors just above the control are the noise's high side
 * of a planet the fold has, and their depths are biased high). 'folded': the fold at one period is a detection.
 * 'none': neither, and nothing is to be built on the rows.
 */
export function shallowMode(loc, fold) {
  const rows = (loc && loc.rows) || [], det = rows.filter((r) => r.detected), c = (loc && loc.control && loc.control.median) || 0; let a = 0, b = 0, j = 0;
  for (const r of det) { a += r.depth / (r.err * r.err); b += 1 / (r.err * r.err); j += Math.max(0, r.snr * r.snr - c * c); }
  const sectors = det.length >= 3 && det.length >= rows.length / 3, folded = !!(fold && fold.detected);
  if (sectors && !(folded && (fold.depth >= 0.7 * (a / b) || fold.snr >= Math.sqrt(j)))) return 'sectors';
  return folded ? 'folded' : 'none';
}

/** Rows that all keep one ephemeris { t0, per }: one per stretch, in the shape localTransits and stackedProduct read. */
export const linearRows = (ranges, eph) => ranges.map((r) => ({ sector: r.sector ?? null, a: r.a, b: r.b, per: eph.per, tc: eph.t0 + Math.round((0.5 * (r.a + r.b) - eph.t0) / eph.per) * eph.per }));

// weighted least squares of y on the columns of X (small systems): coefficients and the weighted rms
function wls(X, y, wt) {
  const m = X[0].length, A = Array.from({ length: m }, () => new Float64Array(m)), bv = new Float64Array(m);
  for (let i = 0; i < y.length; i++) for (let j = 0; j < m; j++) { bv[j] += wt[i] * X[i][j] * y[i]; for (let k = 0; k < m; k++) A[j][k] += wt[i] * X[i][j] * X[i][k]; }
  for (let c = 0; c < m; c++) { let p = c; for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; if (Math.abs(A[p][c]) < 1e-300) return null; [A[c], A[p]] = [A[p], A[c]]; [bv[c], bv[p]] = [bv[p], bv[c]];
    for (let r = 0; r < m; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < m; k++) A[r][k] -= f * A[c][k]; bv[r] -= f * bv[c]; } }
  const co = Array.from(bv, (v, j) => v / A[j][j]); let s = 0, sw = 0;
  for (let i = 0; i < y.length; i++) { let v = y[i]; for (let j = 0; j < m; j++) v -= co[j] * X[i][j]; s += wt[i] * v * v; sw += wt[i]; }
  return { co, rms: Math.sqrt(s / sw), chi2: s };
}

/**
 * One linear ephemeris through the sectors' mid-times. The number of orbits between two sectors is not known from
 * the local periods alone when years lie between them, so every mean period between the smallest and the largest
 * local one is tried: the cycle counts it implies, then a line through the times (with opts.ttv_period, days, also a
 * sinusoid of that period: the planet's neighbour shows the period of their interaction in its own O − C). The mean
 * period with the smallest scatter is taken; `alternatives` lists the other cycle counts and their scatter, and
 * `ambiguous` is true when one of them is within 20% of the best.
 * rows: localEphemerides' (opts.all false: only the detected ones). Returns { t0, per, per_err, rms_min, n, ttv:
 * { period_days, amp_min, phase } | null, rows: [{ ...row, epoch, oc_min, err_min, model_min }], alternatives, ambiguous } or null.
 */
export function stitchEphemeris(rows, opts = {}) {
  const use = rows.filter((r) => fin(r.tc) && (opts.all || r.detected !== false)); if (use.length < 3) return null;
  const pMin = Math.min(...use.map((r) => r.per)), pMax = Math.max(...use.map((r) => r.per)), span = use[use.length - 1].tc - use[0].tc, pm = 0.5 * (pMin + pMax);
  const step = (pm * pm * 0.02) / Math.max(span, 1), tp = opts.ttv_period > 0 ? opts.ttv_period : null, t00 = use[0].tc, wt = use.map((r) => 1 / (r.tc_err * r.tc_err)), seen = new Map();
  const fitAtP = (P) => { const E = use.map((r) => Math.round((r.tc - t00) / P)), key = E.join(','); if (seen.has(key)) return null;
    const X = use.map((r, i) => (tp ? [1, E[i], Math.sin((2 * Math.PI * (r.tc - t00)) / tp), Math.cos((2 * Math.PI * (r.tc - t00)) / tp)] : [1, E[i]]));
    if (new Set(E).size < use.length) { seen.set(key, null); return null; }
    const f = wls(X, use.map((r) => r.tc), wt); seen.set(key, f ? { E, ...f } : null); return seen.get(key); };
  for (let P = pMin - 2 * step; P <= pMax + 2 * step; P += step) fitAtP(P);
  const sols = [...seen.values()].filter(Boolean).sort((a, b) => a.rms - b.rms); if (!sols.length) return null;
  const B = sols[0], [t0, per] = B.co, amp = tp ? Math.hypot(B.co[2], B.co[3]) : 0;
  // the period's error: the slope's, with the scatter about the model as each time's error
  const eBar = B.E.reduce((a, e) => a + e, 0) / use.length, sEE = B.E.reduce((a, e) => a + (e - eBar) ** 2, 0), dofs = Math.max(1, use.length - (tp ? 4 : 2));
  const varP = (B.rms * B.rms * use.length) / dofs / Math.max(1e-300, sEE);
  const out = use.map((r, i) => { const lin = t0 + per * B.E[i], mod = tp ? B.co[2] * Math.sin((2 * Math.PI * (r.tc - t00)) / tp) + B.co[3] * Math.cos((2 * Math.PI * (r.tc - t00)) / tp) : 0; return { ...r, epoch: B.E[i], oc_min: (r.tc - lin) * 1440, err_min: r.tc_err * 1440, model_min: mod * 1440 }; });
  const alternatives = sols.slice(1, 4).map((s) => ({ per: s.co[1], rms_min: s.rms * 1440, cycles_differ: s.E[s.E.length - 1] - B.E[B.E.length - 1] }));
  return { t0, per, per_err: Math.sqrt(varP), rms_min: B.rms * 1440, n: use.length, ttv: tp ? { period_days: tp, amp_min: amp * 1440, phase: Math.atan2(B.co[3], B.co[2]), t_ref: t00 } : null, rows: out, alternatives, ambiguous: alternatives.length > 0 && alternatives[0].rms_min < 1.2 * B.rms * 1440 };
}

/** Every transit between lo and hi from the rows' local ephemerides: [{ tc, sector, k (count from the row's tc) }],
 * each once: a transit belongs to the row whose stretch holds it. */
export function localTransits(rows, lo = -Infinity, hi = Infinity) {
  const R = rows.slice().sort((p, q) => p.a - q.a), out = [];
  R.forEach((r, i) => {
    // a row's own stretch, widened by half a period, or to the middle of the gap to its neighbour when that is nearer
    const from = i > 0 ? Math.max(r.a - 0.5 * r.per, 0.5 * (R[i - 1].b + r.a)) : r.a - 0.5 * r.per, to = i < R.length - 1 ? Math.min(r.b + 0.5 * r.per, 0.5 * (r.b + R[i + 1].a)) : r.b + 0.5 * r.per;
    for (let k = Math.ceil((from - r.tc) / r.per); r.tc + k * r.per < to; k++) { const tc = r.tc + k * r.per; if (tc >= lo && tc <= hi) out.push({ tc, sector: r.sector, k }); }
  });
  return out.sort((p, q) => p.tc - q.tc);
}

/**
 * The windows about the local transit times as a timing product (the shape globalFit reads: windows, times, shape,
 * ephemeris), so the stack can be fitted like any other planet: each window is a transit at its local time, and the
 * times' departures from the linear ephemeris go to the fit as `shifts`.
 * L: the light curve (other planets subtracted), rows: localEphemerides' rows, eph: { t0, per } (stitchEphemeris's or
 * the catalogue's), opts: { half (days: the window's half-width, 2.5 durations), dur, exptime_s (120), planet, host,
 * tic, shape ({ rprs, inc }), ld_prior, keep (points with 0 are left out of the windows) }.
 * Returns { product, shifts: Map(epoch -> days), transits }.
 */
export function stackedProduct(L, rows, eph, opts = {}) {
  const dur = opts.dur, half = opts.half ?? 2.5 * dur, list = localTransits(rows, L.t[0], L.t[L.t.length - 1]), windows = [], times = [], shifts = new Map();
  for (const x of list) {
    const S = sliceL(L, x.tc - half, x.tc + half); if (S.t.length < 8) continue;
    // the cadence of this window (Kepler's and K2's long cadence is 29.4 min, TESS's 2 min to 30 min): the points asked
    // for scale with it, so a transit of 1.5 h at long cadence (3 points inside) is kept, and the exposure the fit
    // integrates over is this cadence, not 2 min (stacked fits on long-cadence data once used 120 s)
    const dts = []; for (let i = 1; i < S.t.length; i++) { const d = S.t[i] - S.t[i - 1]; if (d > 0) dts.push(d); } dts.sort((a, b) => a - b);
    const dt = dts.length ? dts[dts.length >> 1] : 120 / 86400, minPts = Math.min(20, Math.max(8, Math.floor((0.6 * 2 * half) / dt))), minIn = Math.min(5, Math.max(2, Math.floor((0.6 * dur) / dt)));
    if (S.t.length < minPts) continue;
    let inside = 0; for (let i = 0; i < S.t.length; i++) if (Math.abs(S.t[i] - x.tc) < dur / 2) inside++;
    if (inside < minIn) continue;
    const epoch = Math.round((x.tc - eph.t0) / eph.per); if (shifts.has(epoch)) continue;
    // times relative to BJD 2457000, as the products store them
    const off = off0(L) ? 2457000 : 0;
    const ok = opts.keep ? Array.from(S.t, (_, i) => opts.keep[S.i0 + i] !== 0) : null, pick = (a) => (ok ? a.filter((_, i) => ok[i]) : a);
    if (ok && ok.filter(Boolean).length < minPts) continue;
    windows.push({ epoch, sector: x.sector ?? 0, t: pick(Array.from(S.t, (v) => v - off)), f: pick(Array.from(S.f, (v) => v / L.base)), e: pick(Array.from(S.sigma)) });
    times.push({ epoch, sector: x.sector ?? 0, bjd_tdb: x.tc + (off ? 0 : 2457000), err: null, chi2r: 1, beta: Math.max(1, L.noise.beta(dur)), exptime_s: opts.exptime_s || Math.round(dt * 86400), bad: [] });
    shifts.set(epoch, x.tc - (eph.t0 + epoch * eph.per));
  }
  const tm = eph.t0 + (off0(L) ? 0 : 2457000);
  return { product: { planet: opts.planet || null, host: opts.host || null, tic: opts.tic ?? null, ephemeris: { per: eph.per, tmid: tm }, shape: opts.shape || {}, ld_prior: opts.ld_prior || null, times, windows }, shifts, transits: windows.length };
}
const off0 = (L) => L.t[0] > 2400000;
