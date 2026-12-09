// A transiting planet too shallow to time one transit at a time, whose transits do not keep one period (timing
// variations of hours): TOI-1408 c is the case this was written for. Folding the whole light curve at a constant period
// smears such a planet away, and the per-transit timing of src/core/tesstimes.js has nothing to hold on to. What the
// data do allow is a local ephemeris: within one TESS sector (27 d, short against the variations' period) the transits
// are close to evenly spaced, so each sector is searched on its own for the period and phase near the catalogue's that
// give the deepest mean transit. The sectors' mid-times, one per sector, are then the planet's O − C, and the transits
// can be laid on one another at their local times (a stack corrected for the timing variations) and fitted.
//
//   localEphemerides(L, ranges, opts)   one row per sector: local period, the mid-time of the transit nearest the
//                                       sector's middle, depth, SNR, and the same search where no planet is (control)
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
 * Returns { rows: [{ sector, a, b, per, per_err, tc, tc_err, depth, err, snr, transits, points, control_snr }],
 *   control: { median, max } (over the sectors: what noise gives), threshold (control.max), detected (rows above it) }.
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
  ctl.sort((p, q) => p - q);
  const control = ctl.length ? { median: ctl[ctl.length >> 1], max: ctl[ctl.length - 1], n: ctl.length } : null, threshold = control ? control.max : 5;
  for (const r of rows) r.detected = r.snr > threshold;
  return { rows, control, threshold, detected: rows.filter((r) => r.detected).length, per, width: w, dur };
}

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
 * tic, shape ({ rprs, inc }), ld_prior }.
 * Returns { product, shifts: Map(epoch -> days), transits }.
 */
export function stackedProduct(L, rows, eph, opts = {}) {
  const dur = opts.dur, half = opts.half ?? 2.5 * dur, list = localTransits(rows, L.t[0], L.t[L.t.length - 1]), windows = [], times = [], shifts = new Map();
  for (const x of list) {
    const S = sliceL(L, x.tc - half, x.tc + half); if (S.t.length < 20) continue;
    let inside = 0; for (let i = 0; i < S.t.length; i++) if (Math.abs(S.t[i] - x.tc) < dur / 2) inside++;
    if (inside < 5) continue;
    const epoch = Math.round((x.tc - eph.t0) / eph.per); if (shifts.has(epoch)) continue;
    // times relative to BJD 2457000, as the products store them
    const off = off0(L) ? 2457000 : 0;
    windows.push({ epoch, sector: x.sector ?? 0, t: Array.from(S.t, (v) => v - off), f: Array.from(S.f, (v) => v / L.base), e: Array.from(S.sigma) });
    times.push({ epoch, sector: x.sector ?? 0, bjd_tdb: x.tc + (off ? 0 : 2457000), err: null, chi2r: 1, beta: Math.max(1, L.noise.beta(dur)), exptime_s: opts.exptime_s || 120, bad: [] });
    shifts.set(epoch, x.tc - (eph.t0 + epoch * eph.per));
  }
  const tm = eph.t0 + (off0(L) ? 0 : 2457000);
  return { product: { planet: opts.planet || null, host: opts.host || null, tic: opts.tic ?? null, ephemeris: { per: eph.per, tmid: tm }, shape: opts.shape || {}, ld_prior: opts.ld_prior || null, times, windows }, shifts, transits: windows.length };
}
const off0 = (L) => L.t[0] > 2400000;
