// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL survey, stage 2: from one planet's measured mid-transit times (a product of the TESS timing survey,
// src/core/tesstimes.js) to our own ephemeris, the O-C residuals from it, and a search of those residuals for a
// period and for a changing period. No N-body: a planet is only *flagged* here (docs/ARCHIVE.md, "The survey").
//
//   times kept     not marked bad by the timing survey (low signal, partial, a neighbour's transit, an outlier)
//   ephemeris      weighted least squares T(E) = T0 + P E on the kept times, epochs re-centred on the weighted mean
//                  epoch so T0 and P are uncorrelated; the errors are scaled by sqrt(chi2/dof) when that is above 1
//   O-C            each kept time minus that line, with the time's own error
//   scatter        chi2 of the line and its probability: are the times as close to a line as their errors say?
//   period change  a quadratic term (dP/dt), taken as a candidate only if it lowers the BIC by 10 and is 3 sigma
//   periodic       timingPeriodogram (src/core/periodogram.js): generalised Lomb-Scargle of the residuals with the line
//                  refitted at every frequency; a candidate only if the peak's false-alarm probability (Baluev, the
//                  bootstrap when asked) is under the threshold AND a sinusoid lowers the BIC AND its amplitude is
//                  3 sigma. TESS sectors are years apart, so a period near the gaps is noted as an alias risk.
// Everything is deterministic; no DOM, no network.
import { fitEphemeris } from './ephemeris.js';
import { durationLimits } from './transitsearch.js';
import { timingPeriodogram } from './periodogram.js';
import { gammaln } from './periodogram.js';

/** How far a dip must stand above the periodogram around it to be listed: this much SNR over the level near its period. */
export const ISOLATED_EXCESS = 2;
/** A dip that stands alone in the periodogram: its SNR is ISOLATED_EXCESS or more above the level near its period (its
 * `isolation`: SNR minus floor_snr; else against `floor`). A flat periodogram holds many peaks a little above the
 * threshold; this is what a list of dips shows. Says nothing about what the dip is: a residue can be isolated. */
export const isIsolated = (p, floor = NaN) => { if (!p) return false; const x = Number.isFinite(p.isolation) ? p.isolation : p.snr - (Number.isFinite(p.floor_snr) ? p.floor_snr : floor); return x >= ISOLATED_EXCESS; };
/** How far a dip must stand above the strongest dip of the null test (the same search on the light curve upside down). */
export const NULL_EXCESS = 2;
/** Does a dip stand above the null test? `nul`: the residual search's `null` ({ grid, pairs }: the strongest dip the
 * inverted light curve gives on the period grid and among the trains through pairs of single events; a dip is
 * compared with its own kind). A dip less than NULL_EXCESS above the null's strongest is what this star's noise gives.
 * The reverse does not hold: in a first run on 31 stars the inverted light curve's strongest pair of events beat the
 * real one by 2 or more on 4 of 21 (docs/guide/validation.md; tools/survey/nullcheck.mjs repeats it), so about one star
 * in five passes by noise alone. Standing above the null is needed for a candidate, and is not a detection. True
 * without a null test. */
export const aboveNull = (p, nul) => { if (!p || !nul) return true; const lvl = p.from_pairs ? nul.pairs ?? nul.grid : nul.grid ?? nul.pairs; return !(lvl > 0) || (p.clean ? p.clean.snr : p.snr) >= lvl + NULL_EXCESS; };
/** The flags of a dip whose shape is not a transit's (residualSearch): never listed, never a candidate. */
export const SHAPE_FLAGS = Object.freeze(['duration', 'variability', 'undersampled']);
/** Why a dip of the residual search R is set aside by its shape, or null: its own flag (SHAPE_FLAGS), or, for searches
 * stored before those checks, a duration longer than durationLimits allows at R's stellar density (2% over: refine
 * now stops at the limit) or, where R has its cadence, shorter than one exposure. */
export function shapeSetAside(p, R) {
  if (!p) return null;
  if (SHAPE_FLAGS.includes(p.flag)) return p.flag;
  // a density that was assumed limits nothing (rho_known; older files have only rho, 1 where the star had none)
  const known = R && (R.rho_known ?? R.rho !== 1), q = durationLimits(p.per, { rho: known ? R.rho : null, cadence: R && R.cadence });
  return p.dur > 1.02 * q.hi || p.dur < 0.98 * q.lo ? 'duration' : null;
}

/** The dips of a residual search (R: its result or stored file) a list shows: isolated or prominent, with the values of
 * the anti-aliased analysis (each dip's `clean`, `isolation`), and above the null test where one was run. Returns
 * { listed, matched (isolated, but no stronger than the null: noise), residues (isolated, but what the subtraction
 * of a known planet left: flag 'residue', never listed), shape (isolated or prominent, but not a transit's shape:
 * shapeSetAside; never listed), strongest (by isolation, for a line when the list is empty) }. */
export function listedDips(R) {
  const peaks = (R && R.peaks) || [], all = peaks.filter((p) => isIsolated(p, R.floor_snr) || isProminent(p, R.floor_snr)), iso = all.filter((p) => p.flag !== 'residue' && !shapeSetAside(p, R));
  // (a dip asked for by period, residualSearch's look_at, is listed whatever it is: the reader wants its numbers)
  return { listed: [...iso.filter((p) => aboveNull(p, R.null)), ...peaks.filter((p) => p.asked && !(iso.includes(p) && aboveNull(p, R.null)))], matched: iso.filter((p) => !aboveNull(p, R.null) && !p.asked), residues: all.filter((p) => p.flag === 'residue' && !p.asked), shape: all.filter((p) => p.flag !== 'residue' && shapeSetAside(p, R) && !p.asked), strongest: peaks.reduce((a, p) => (Number.isFinite(p.isolation) && (!a || p.isolation > a.isolation) ? p : a), null) };
}
/** How far above its surroundings a periodogram peak must stand to be named (localPeaks): in units of the local scatter. */
export const PEAK_SIGMA = 5;
/**
 * The peaks of a periodogram above its own local level. A periodogram's SNR is not flat: it rises with period (fewer
 * transits, more red noise per transit), so one number for all periods is too strict at the short end and too loose
 * at the long end. Here the level at each period is the running median of the spectrum within `window` (dex in
 * period, either side), the scatter the robust one (1.4826 × the median absolute deviation) in the same window, and a
 * peak is a local maximum at least `sigma` scatters above the level. Values that are null (ranges not searched) are
 * skipped. periods, snr: the spectrum (any order); breaks: periods a window does not reach across. Returns { trend, scatter, level (trend + sigma × scatter), each as an
 * array beside periods, null where not searched; peaks: [{ per, snr, above (snr − trend), excess (in scatters), index }]
 * strongest first, one per 1% in period }.
 */
export function localPeaks(periods, snr, { window = 0.15, sigma = PEAK_SIGMA, breaks = [] } = {}) {
  const n = periods.length, ok = (i) => Number.isFinite(snr[i]) && periods[i] > 0, idx = Array.from({ length: n }, (_, i) => i).filter(ok).sort((a, b) => periods[a] - periods[b]);
  const x = idx.map((i) => Math.log10(periods[i])), y = idx.map((i) => snr[i]), m = idx.length, trend = new Array(n).fill(null), scatter = new Array(n).fill(null), level = new Array(n).fill(null), z = new Float64Array(m);
  const medOf = (v) => { const q = v.slice().sort((a, b) => a - b), k = q.length; return k ? (k % 2 ? q[k >> 1] : 0.5 * (q[k / 2 - 1] + q[k / 2])) : NaN; };
  // a window does not reach across a break (a period where the spectrum changes kind: its level steps there)
  const br = breaks.filter((b) => b > 0).map((b) => Math.log10(b)), seg = x.map((v) => br.filter((b) => v > b).length);
  let lo = 0, hi = 0;
  for (let k = 0; k < m; k++) {
    while (x[k] - x[lo] > window || seg[lo] < seg[k]) lo++; while (hi < m && x[hi] - x[k] <= window && seg[hi] <= seg[k]) hi++;
    const w = y.slice(lo, hi), t = medOf(w), sc = Math.max(1e-9, 1.4826 * medOf(w.map((v) => Math.abs(v - t))));
    trend[idx[k]] = t; scatter[idx[k]] = sc; level[idx[k]] = t + sigma * sc; z[k] = (y[k] - t) / sc;
  }
  const cand = []; for (let k = 0; k < m; k++) if (z[k] >= sigma && (k === 0 || y[k] >= y[k - 1]) && (k === m - 1 || y[k] >= y[k + 1])) cand.push(k);
  cand.sort((a, b) => z[b] - z[a]); const peaks = [];
  for (const k of cand) { const per = periods[idx[k]]; if (peaks.some((p) => Math.abs(p.per / per - 1) < 0.01)) continue; peaks.push({ per, snr: y[k], above: y[k] - trend[idx[k]], excess: z[k], index: idx[k] }); }
  return { trend, scatter, level, peaks, sigma, window };
}

/** The dips of a residual search (its result or stored file) offered for a closer look: prominent (isProminent) and,
 * where the null test was run, above it (aboveNull): the summaries' rule, the same as the list's. */
export const prominentDips = (R) => ((R && R.peaks) || []).filter((p) => isProminent(p, R.floor_snr) && aboveNull(p, R.null) && !shapeSetAside(p, R));
/** A dip of the residual search worth a closer look: above the search's threshold with its SNR without the strongest
 * transit (snr_robust) at 7.1 too, or a candidate that repeats (2σ in every season, snr_robust at the flag level) and
 * is not an alias; with three transits or more (two events line up at many periods); and with its SNR above the noise
 * level of the periodogram: the dip's own floor_snr (near its period) where it has one, else `floor` (the search's
 * floor_snr over all periods); and, for a dip found from pairs of single events (from_pairs: a long period, the best of
 * thousands of pairs), with its SNR without the strongest transit at 7.1. A peak flagged 'alias' or 'residue' (what a known planet's subtraction left) never is.
 * Still not a detection. Pass floor explicitly: as a filter callback the second argument would be the index. */
export const isProminent = (p, floor = NaN) => !!p && !(p.snr <= (Number.isFinite(p.floor_snr) ? p.floor_snr : floor)) && !(p.transits < 3) && !(p.from_pairs && p.snr_robust < 7.1)
  && ((p.flag === 'threshold' && !(p.snr_robust < 7.1)) || (p.flag === 'candidate' && !!p.repeats));

const fin = Number.isFinite;
export const SURVEY_VERSION = 'esl-survey 0.3';
export const SURVEY_LIMITS = { minLinear: 3, minPeriodic: 10, firmPeriodic: 15, minQuadratic: 8, minSectors: 2, fap: 1e-3, dBic: 10, sigma: 3 };

/** Upper tail of chi-square with k degrees of freedom at x (regularised incomplete gamma, series / continued fraction). */
export function chi2Tail(x, k) {
  if (!(x > 0) || !(k > 0)) return 1;
  const a = k / 2, z = x / 2, lg = gammaln(a);
  if (z < a + 1) { let s = 1 / a, t = s; for (let n = 1; n < 500; n++) { t *= z / (a + n); s += t; if (t < s * 1e-15) break; } return Math.max(0, 1 - s * Math.exp(-z + a * Math.log(z) - lg)); }
  let b = z + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) { const an = -i * (i - a); b += 2; d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300; c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-15) break; }
  return Math.min(1, Math.exp(-z + a * Math.log(z) - lg) * h);
}

/** The kept times of a product: [{ epoch, t, err, sector }] in epoch order. */
export function keptTimes(product) {
  return (product.times || []).filter((r) => !(r.bad && r.bad.length) && fin(r.bjd_tdb) && r.err > 0 && Number.isInteger(r.epoch))
    .map((r) => ({ epoch: r.epoch, t: r.bjd_tdb, err: r.err, sector: r.sector ?? null })).sort((a, b) => a.epoch - b.epoch);
}

/**
 * A planet's times from several missions (its TESS, Kepler and K2 timing products) as one product for
 * timingAnalysis: each product counts its epochs from its own ephemeris, so they are counted again on one line. The
 * line starts as the weighted fit to the product with the most kept times (their own epochs), every time gets the
 * epoch nearest to it on that line, and the line is fitted again to all of them until the count stops changing.
 * products: [{ planet, host, tic, mission, ephemeris, times: [{ epoch, bjd_tdb, err, sector, bad }] }].
 * Returns { format: 'esl-times-merged', planet, host, tic, missions: [{ mission, n, kept }], ephemeris (of the
 * product with the most kept times: the catalogue's), line: { t0, per }, times: [{ epoch, bjd_tdb, err, sector (a
 * label: 'S14', 'Q3', 'C7'), mission, bad, flags }], ambiguous: times more than a quarter of the period from the
 * line (their epoch is then not certain: timing variations of that size, or a period too poorly known to carry the
 * count across the years between the missions) } or null when no product has two kept times.
 */
export function mergeProducts(products) {
  const P = (products || []).filter((p) => p && p.times && p.times.length), kept = (p) => p.times.filter((r) => !(r.bad && r.bad.length) && r.err > 0);
  const ref = P.slice().sort((a, b) => kept(b).length - kept(a).length)[0]; if (!ref || kept(ref).length < 2) return null;
  const K0 = kept(ref); let lin = K0.length >= 3 ? fitEphemeris(K0.map((r) => r.epoch), K0.map((r) => r.bjd_tdb), K0.map((r) => r.err), 1) : { t0: K0[0].bjd_tdb, per: (K0[K0.length - 1].bjd_tdb - K0[0].bjd_tdb) / Math.max(1, K0[K0.length - 1].epoch - K0[0].epoch) };
  let t0 = lin.t0 + lin.per * K0[0].epoch, per = lin.per;           // the line, counted from the reference's first kept transit
  const tag = { TESS: 'S', Kepler: 'Q', K2: 'C' }, all = P.flatMap((p) => p.times.map((r) => ({ ...r, mission: p.mission || 'TESS', sector: `${tag[p.mission || 'TESS'] || ''}${r.sector}` })));
  for (let it = 0; it < 5; it++) {
    let changed = false; for (const r of all) { const E = Math.round((r.bjd_tdb - t0) / per); if (E !== r.epoch || it === 0) { changed = changed || E !== r.epoch; r.epoch = E; } }
    const K = all.filter((r) => !(r.bad && r.bad.length) && r.err > 0); if (K.length < 3) break;
    const f = fitEphemeris(K.map((r) => r.epoch), K.map((r) => r.bjd_tdb), K.map((r) => r.err), 1); t0 = f.t0; per = f.per;
    if (!changed && it > 0) break;
  }
  all.sort((a, b) => a.bjd_tdb - b.bjd_tdb);
  const ambiguous = all.filter((r) => !(r.bad && r.bad.length) && Math.abs(r.bjd_tdb - (t0 + per * r.epoch)) > 0.25 * per).length;
  return { format: 'esl-times-merged', planet: ref.planet, host: ref.host ?? null, tic: ref.tic ?? null, missions: P.map((p) => ({ mission: p.mission || 'TESS', n: p.times.length, kept: kept(p).length })),
    ephemeris: ref.ephemeris && ref.ephemeris.catalogue ? { ...ref.ephemeris.catalogue } : ref.ephemeris, line: { t0, per }, times: all, ambiguous };
}

/**
 * The timing analysis of one planet. `product`: an esl-tess-times product (or { planet, ephemeris: { per, tmid },
 * times: [{ epoch, bjd_tdb, err, bad }] }). opts: { bootstrap (number of resamplings for the false-alarm
 * probability; 0 = analytic only), limits (SURVEY_LIMITS), at (BJD at which the two ephemerides are compared;
 * default the last kept time + 1 yr) }.
 * Returns { planet, n, n_all, sectors, span_days, status: 'no times' | 'too few' | 'ok',
 *   ephemeris: { t0, per, t0_err, per_err, epoch0 (the catalogue epoch number T0 belongs to), chi2, dof, chi2r, p_chi2, scaled,
 *     t0_last, t0_last_err (the latest kept transit's time on the line, its error with the covariance of T0 and P),
 *     epoch_last (its number in the product's count) },
 *   catalogue: { per, tmid, d_per_sigma, drift_min (ours minus the catalogue's prediction at `at`), at },
 *   oc: [{ epoch (counted from the latest kept transit: 0, then −1, −2, … back), product_epoch (the product's own number,
 *     which finds the transit's window), t, oc_min, err_min, sector }], rms_min, median_err_min,
 *   quadratic: { dPdt_ms_yr, err_ms_yr, sigma, d_bic } | null,
 *   periodic: { period_epochs, period_days, amp_min, amp_err_min, fap, fap_bootstrap, d_bic, power, alias_risk } | null,
 *   flags: ['excess scatter', 'period change candidate', 'periodic candidate'], candidate: any flag, notes: [] }
 */
/**
 * The O − C of a planet found sector by sector (tools/survey/shallow.mjs, mode 'sectors'): the sectors' mid-times above
 * their control search, through timingAnalysis (a line, the scatter about it, the period search). sh: the shallow
 * record; ephemeris: the catalogue's { per, tmid } for the drift. Returns timingAnalysis's result, or null.
 */
export function sectorTiming(sh, ephemeris = null) {
  if (!sh || sh.mode !== 'sectors' || !sh.ephemeris || !sh.ephemeris.oc) return null;
  let rows = sh.ephemeris.oc.filter((r) => r.detected && fin(r.t) && r.err_min > 0);
  // a sector whose mid-time lies more than an eighth of an orbit from the line through the others is another cycle or
  // another dip, not this planet's transit: left out one at a time, the farthest first (Kepler-9 c's last quarter,
  // 1.26 orbits after the one before), and counted
  const per = sh.ephemeris.per, left_out = [];
  while (rows.length >= 4 && per > 0) { const E = rows.map((r) => r.epoch), T = rows.map((r) => r.t), n = rows.length;
    let worst = -1, dmax = 0;
    for (let i = 0; i < n; i++) { let sx = 0, sy = 0, sxx = 0, sxy = 0; for (let j = 0; j < n; j++) if (j !== i) { sx += E[j]; sy += T[j]; sxx += E[j] * E[j]; sxy += E[j] * T[j]; }
      const m = n - 1, b = (m * sxy - sx * sy) / (m * sxx - sx * sx), a = (sy - b * sx) / m, d = Math.abs(T[i] - (a + b * E[i])); if (d > dmax) { dmax = d; worst = i; } }
    if (dmax <= per / 8) break; left_out.push(rows[worst].sector); rows = rows.filter((_, i) => i !== worst); }
  const T = timingAnalysis({ planet: sh.planet ?? null, ephemeris, times: rows.map((r) => ({ epoch: r.epoch, bjd_tdb: r.t, err: r.err_min / 1440, sector: r.sector, bad: [] })) });
  T.left_out = left_out; return T;
}

export function timingAnalysis(product, opts = {}) {
  const L = { ...SURVEY_LIMITS, ...(opts.limits || {}) }, all = (product.times || []).length, K = keptTimes(product), n = K.length;
  const out = { planet: product.planet ?? null, n, n_all: all, sectors: [...new Set(K.map((r) => r.sector).filter((s) => s != null))].length, span_days: n ? K[n - 1].t - K[0].t : 0,
    status: n === 0 ? 'no times' : n < L.minLinear ? 'too few' : 'ok', ephemeris: null, catalogue: null, oc: [], rms_min: null, median_err_min: null, quadratic: null, periodic: null, flags: [], candidate: false, notes: [] };
  if (out.status !== 'ok') return out;
  // epochs re-centred on the weighted mean epoch: T0 is then the best-determined time, uncorrelated with P
  let sw = 0, se = 0; for (const r of K) { const w = 1 / (r.err * r.err); sw += w; se += w * r.epoch; }
  const e0 = Math.round(se / sw), E = K.map((r) => r.epoch - e0), T = K.map((r) => r.t), S = K.map((r) => r.err);
  let lin; try { lin = fitEphemeris(E, T, S, 1); } catch (err) { out.status = 'too few'; out.notes.push(String(err.message || err)); return out; }
  const chi2r = lin.dof > 0 ? lin.chi2 / lin.dof : null, scale = chi2r > 1 ? Math.sqrt(chi2r) : 1, p = lin.dof > 0 ? chi2Tail(lin.chi2, lin.dof) : null;
  // the reference shown to the reader is the latest transit (epochs 0, −1, −2, … back from it), whose time is what
  // a prediction starts from; the line itself stays at the weighted mean epoch, where T0 and P are uncorrelated, which
  // the planner's errors rely on (planningEntry). The latest time's error carries their covariance (predict).
  const eL = K[n - 1].epoch, last = lin.predict(eL - e0);
  out.ephemeris = { t0: lin.t0, per: lin.per, t0_err: lin.err.t0 * scale, per_err: lin.err.per * scale, epoch0: e0, chi2: lin.chi2, dof: lin.dof, chi2r, p_chi2: p, scaled: scale > 1,
    t0_last: last.t, t0_last_err: last.sigma * scale, epoch_last: eL };
  out.oc = K.map((r, i) => ({ epoch: r.epoch - eL, product_epoch: r.epoch, t: r.t, oc_min: (r.t - (lin.t0 + lin.per * E[i])) * 1440, err_min: r.err * 1440, sector: r.sector }));
  out.rms_min = Math.sqrt(out.oc.reduce((s, r) => s + r.oc_min * r.oc_min, 0) / n);
  out.median_err_min = S.slice().sort((a, b) => a - b)[n >> 1] * 1440;
  const c = product.ephemeris;
  if (c && c.per > 0 && fin(c.tmid)) {
    const at = opts.at ?? K[n - 1].t + 365.25, Ec = Math.round((at - c.tmid) / c.per), tc = c.tmid + c.per * Ec, Eo = Math.round((tc - lin.t0) / lin.per), to = lin.t0 + lin.per * Eo;
    out.catalogue = { per: c.per, tmid: c.tmid, d_per_sigma: (lin.per - c.per) / (lin.err.per * scale), drift_min: (to - tc) * 1440, drift_err_min: Math.hypot(lin.err.t0, lin.err.per * Eo) * scale * 1440, at };
  }
  if (p != null && p < L.fap && n >= 5) out.flags.push('excess scatter');

  if (n >= L.minQuadratic && out.sectors >= L.minSectors) {
    try {
      const q = fitEphemeris(E, T, S, 2), yr = 365.25, dBic = q.bic - lin.bic, sig = Math.abs(q.dPdt) / (q.dPdtErr * scale);
      out.quadratic = { dPdt_ms_yr: q.dPdt * yr * 86400e3, err_ms_yr: q.dPdtErr * scale * yr * 86400e3, sigma: sig, d_bic: dBic };
      if (dBic < -L.dBic && sig >= L.sigma) out.flags.push('period change candidate');
    } catch { /* the epochs cannot hold a curvature */ }
  }
  if (n >= L.minPeriodic) {
    try {
      const pg = timingPeriodogram(E, T, S, { fapThreshold: L.fap, bootstrap: opts.bootstrap || 0, seed: opts.seed ?? 1 });
      const pk = pg.periodograms && pg.periodograms[0] && pg.periodograms[0].peaks && pg.periodograms[0].peaks[0], m = pg.models[1], term = m && m.terms && m.terms[0];
      if (pk && term) {
        const Pd = term.periodDays ?? term.period * lin.per, gaps = [];
        for (let i = 1; i < n; i++) if (K[i].t - K[i - 1].t > 60) gaps.push(K[i].t - K[i - 1].t);
        const alias = gaps.some((g) => Math.abs(Pd / g - 1) < 0.15 || Math.abs(2 * Pd / g - 1) < 0.1) || Pd > 0.8 * out.span_days;
        out.periodic = { period_epochs: term.period, period_days: Pd, amp_min: term.amp * 1440, amp_err_min: term.ampErr * 1440, fap: pk.fap, fap_bootstrap: pk.fapBootstrap ?? null, d_bic: pg.deltaBic[1], power: pk.power, alias_risk: alias };
        const strong = term.amp >= L.sigma * term.ampErr && pg.deltaBic[1] < -L.dBic;
        if (pg.significant && strong) out.flags.push('periodic candidate');
        if (pg.significant && strong && alias) out.notes.push('the period is close to a gap between sectors or to the span: it may be an alias');
        if (pg.significant && strong && n < L.firmPeriodic) out.notes.push(`a period from ${n} times: under ${L.firmPeriodic}, it is a reason to look, and its period and amplitude are provisional`);
      }
      for (const s of pg.notes || []) if (!/^Transits sample whole orbits|^False-alarm probabilities use/.test(s)) out.notes.push(s);   // the two notes every series gets are in the method text
    } catch (err) { out.notes.push('periodogram: ' + String(err.message || err)); }
  }
  // any of the three is a reason to look: a period found, a curvature, or times that do not lie on a line at all
  // (too few transits for a period to be significant, as for long-period planets with large TTVs)
  out.candidate = out.flags.length > 0;
  return out;
}

// ---- the long baseline: our TESS times with Kepler's and the literature's, a constant period against a changing one ---
/** A changing period is fitted from `minTimes` over `minYears`; a candidate lowers the BIC by `dBic`, is `sigma` from zero and stays so without any one paper. */
export const BASELINE_LIMITS = { minTimes: 8, minYears: 3, clip: 5, dBic: 10, sigma: 3, robustSigma: 2, seasonGap: 120, decayMaxPeriod: 5, decayMinMyr: 0.1 };

/**
 * The modified tidal quality factor of the star that a period change dP/dt (days per day, negative) means for a planet
 * of mass ratio q = Mp/M★ at a/R★, with the equilibrium tide of a slowly rotating star (Goldreich & Soter 1966):
 * Q′★ = −(27π/2) q (R★/a)⁵ / (dP/dt). Null unless the period shrinks.
 */
export const tidalQuality = (dPdt, q, ars) => (dPdt < 0 && q > 0 && ars > 1 ? (-13.5 * Math.PI * q) / (ars ** 5 * dPdt) : null);

/**
 * Every time of one planet on one line, and on a parabola. times: [{ t (BJD_TDB), err (days), data ('TESS' | 'Kepler' |
 * 'literature'), ref (the paper or catalogue it is from) }], each transit once; eph: { t0, per } to count the orbits with.
 * Times further than `clip` σ from the line (errors grown to χ²r = 1; at least 5 are kept) are left out and counted.
 * Returns { status: 'ok' | 'too few' | 'epochs uncertain', n, n_clipped, span_years, groups: { name: n }, per data kind,
 *   linear: { t0, per, t0_err, per_err, epoch0, chi2, dof, chi2r },
 *   quadratic: { dPdt_ms_yr, err_ms_yr, sigma, d_bic, t0, per, dPdE, epoch0, timescale_myr (P / |dP/dt|),
 *     without: [{ ref, n, dPdt_ms_yr, sigma }] (the same fit without each paper or catalogue in turn; with fewer than three, without each season), without_by, sigma_min } | null,
 *   oc: [{ t, epoch, oc_min, err_min, data, ref, curve_min (the parabola minus the line there) }],
 *   flags: ['decay candidate' (the period shrinks, P under 5 d, lasting 0.1 Myr or more) | 'period change candidate'], notes }.
 * The errors of both fits are scaled by sqrt(χ²r) of their own fit when it is above 1.
 */
export function baselineAnalysis(times, eph, opts = {}) {
  const L = { ...BASELINE_LIMITS, ...(opts.limits || {}) }, yr = 365.25;
  let K = (times || []).filter((r) => fin(r.t) && r.err > 0).map((r) => ({ ...r, epoch: Math.round((r.t - eph.t0) / eph.per), frac: Math.abs((r.t - eph.t0) / eph.per - Math.round((r.t - eph.t0) / eph.per)) })).sort((a, b) => a.t - b.t);
  const out = { status: 'ok', n: K.length, n_clipped: 0, span_years: K.length ? (K[K.length - 1].t - K[0].t) / yr : 0, groups: {}, linear: null, quadratic: null, oc: [], flags: [], notes: [] };
  if (K.length < 3) { out.status = 'too few'; return out; }
  if (K.some((r) => r.frac > 0.25)) { const bad = K.filter((r) => r.frac > 0.25).length; out.notes.push(`${bad} time${bad > 1 ? 's' : ''} more than a quarter of an orbit from the ephemeris left out`); K = K.filter((r) => r.frac <= 0.25); out.n_clipped += bad; }
  const fit = (R, order) => { let sw = 0, se = 0; for (const r of R) { const w = 1 / (r.err * r.err); sw += w; se += w * r.epoch; } const e0 = Math.round(se / sw), f = fitEphemeris(R.map((r) => r.epoch - e0), R.map((r) => r.t), R.map((r) => r.err), order); return { f, e0, scale: f.dof > 0 && f.chi2 / f.dof > 1 ? Math.sqrt(f.chi2 / f.dof) : 1 }; };
  // outliers: against the line, with the errors grown to the scatter; one pass at a time, the worst first
  let lin;
  try {
    for (let pass = 0; pass < 20; pass++) {
      lin = fit(K, 1); if (K.length <= 5) break;
      let worst = -1, wz = L.clip; K.forEach((r, i) => { const z = Math.abs(r.t - lin.f.model(r.epoch - lin.e0)) / (r.err * lin.scale); if (z > wz) { wz = z; worst = i; } });
      if (worst < 0) break; K.splice(worst, 1); out.n_clipped++;
    }
  } catch (err) { out.status = 'too few'; out.notes.push(String(err.message || err)); return out; }
  out.n = K.length; out.span_years = (K[K.length - 1].t - K[0].t) / yr;
  for (const r of K) out.groups[r.data || 'literature'] = (out.groups[r.data || 'literature'] || 0) + 1;
  const lf = lin.f;
  out.linear = { t0: lf.t0, per: lf.per, t0_err: lf.err.t0 * lin.scale, per_err: lf.err.per * lin.scale, epoch0: lin.e0, chi2: lf.chi2, dof: lf.dof, chi2r: lf.dof > 0 ? lf.chi2 / lf.dof : null };
  const line = (r) => lf.model(r.epoch - lin.e0);
  let quad = null;
  if (out.n >= L.minTimes && out.span_years >= L.minYears) {
    try {
      quad = fit(K, 2); const q = quad.f, ms = yr * 86400e3, sig = Math.abs(q.dPdt) / (q.dPdtErr * quad.scale);
      // the same without each paper or catalogue: one set with an offset clock must not carry the curvature
      // (times of fewer than three sources: without each season instead, seasons being runs with no gap of `seasonGap` days)
      let key = (r) => r.ref || r.data || 'literature', refs = [...new Set(K.map(key))]; const without = [], bySeason = refs.length < 3;
      if (bySeason) { let k = 0; const season = new Map(); K.forEach((r, i) => { if (i && r.t - K[i - 1].t > L.seasonGap) k++; season.set(r, `season ${k + 1}`); }); key = (r) => season.get(r); refs = [...new Set(K.map(key))]; }
      if (refs.length >= 3) for (const ref of refs) { const R = K.filter((r) => key(r) !== ref); if (R.length < Math.max(L.minTimes, 4) || R.length === K.length) continue;
        try { const w = fit(R, 2); if ((R[R.length - 1].t - R[0].t) / yr >= L.minYears) without.push({ ref, n: K.length - R.length, dPdt_ms_yr: w.f.dPdt * ms, sigma: Math.abs(w.f.dPdt) / (w.f.dPdtErr * w.scale), same_sign: Math.sign(w.f.dPdt) === Math.sign(q.dPdt) }); } catch { /* the rest cannot hold a curvature */ } }
      const sMin = without.length ? Math.min(...without.map((w) => (w.same_sign ? w.sigma : 0))) : null;
      // BIC with both fits' errors on the scale of the parabola's scatter, so excess scatter does not pass for curvature
      const s2 = quad.scale * quad.scale, dBic = (q.chi2 - lf.chi2) / s2 + Math.log(out.n);
      out.quadratic = { dPdt_ms_yr: q.dPdt * ms, err_ms_yr: q.dPdtErr * quad.scale * ms, sigma: sig, d_bic: dBic, chi2r: q.dof > 0 ? q.chi2 / q.dof : null, t0: q.t0, per: q.per, dPdE: q.dPdE, epoch0: quad.e0,
        timescale_myr: Math.abs(q.dPdt) > 0 ? q.per / Math.abs(q.dPdt) / yr / 1e6 : null, without, without_by: bySeason ? 'season' : 'source', sigma_min: sMin };
      // a candidate must hold without any one source or season (with fewer than three of them it cannot be checked: no flag).
      // "Decay" only where tides could do it: a close-in planet and a period that would last longer than `decayMinMyr`;
      // a faster or wider change is a period change (a companion's pull, most often).
      const firm = dBic < -L.dBic && sig >= L.sigma, robust = sMin != null && sMin >= L.robustSigma, tau = out.quadratic.timescale_myr;
      if (firm && robust) out.flags.push(q.dPdt < 0 && q.per < L.decayMaxPeriod && tau >= L.decayMinMyr ? 'decay candidate' : 'period change candidate');
      else if (firm && sMin == null) out.notes.push(`a changing period is preferred (${(q.dPdt * ms).toFixed(1)} ms/yr, ${sig.toFixed(1)}σ) but the times are of fewer than three sources or seasons, so it could not be checked without each: not flagged`);
      else if (firm && sMin != null) out.notes.push(`a changing period is preferred (${(q.dPdt * ms).toFixed(1)} ms/yr, ${sig.toFixed(1)}σ) but not without ${without.filter((w) => !w.same_sign || w.sigma < L.robustSigma).map((w) => w.ref).slice(0, 3).join(', ')}: not flagged`);
    } catch (err) { out.notes.push('quadratic: ' + String(err.message || err)); }
  } else out.notes.push(`a changing period is fitted from ${L.minTimes} times over ${L.minYears} years; here ${out.n} over ${out.span_years.toFixed(1)}`);
  out.oc = K.map((r) => ({ t: r.t, epoch: r.epoch, oc_min: (r.t - line(r)) * 1440, err_min: r.err * 1440, data: r.data || 'literature', ref: r.ref || null, ...(quad ? { curve_min: (quad.f.model(r.epoch - quad.e0) - line(r)) * 1440 } : {}) }));
  return out;
}

// ---- the stars: are the magnitudes the star's, and are the bands on one scale? --------------------------------------
const medianOf = (v) => { const a = v.filter(fin).sort((x, y) => x - y), n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : 0.5 * (a[n / 2 - 1] + a[n / 2])) : NaN; };
/** Median, robust scatter (1.4826 MAD) and the median's standard error (1.2533 scatter / sqrt n) of a list. */
export function robustStats(v) {
  const a = v.filter(fin), med = medianOf(a), sig = 1.4826 * medianOf(a.map((x) => Math.abs(x - med)));
  return { n: a.length, median: med, scatter: sig, err: a.length ? (1.2533 * sig) / Math.sqrt(a.length) : NaN };
}
export const STAR_LIMITS = { offset: 0.03, offsetSigma: 3, minStars: 8, magDiff: 0.1, heldOut: 0.05 };

/**
 * Residuals (observed - model, mag) of many stars' SED fits, by band: is a band off the others' scale?
 * fits: [{ bands: [{ band, residual, use? }] }] (fitSed's `bands`, or held-out predictions). A band is `off` when its
 * median residual exceeds `limit` mag (default STAR_LIMITS.offset) and 3 of its own standard errors, over at least
 * STAR_LIMITS.minStars stars. Returns [{ band, n, median, scatter, err, off }], bluest band first when pivots are given.
 */
export function bandOffsets(fits, { limit = STAR_LIMITS.offset } = {}) {
  const by = new Map();
  for (const f of fits) for (const b of f.bands || []) { if (b.use === false || !fin(b.residual)) continue; if (!by.has(b.band)) by.set(b.band, { pivot: b.pivot ?? Infinity, r: [] }); by.get(b.band).r.push(b.residual); }
  return [...by.entries()].sort((a, b) => a[1].pivot - b[1].pivot).map(([band, { r }]) => { const s = robustStats(r); return { band, ...s, off: s.n >= STAR_LIMITS.minStars && Math.abs(s.median) > limit && Math.abs(s.median) > STAR_LIMITS.offsetSigma * s.err }; });
}

/**
 * The magnitudes fetched for a star against a catalogue's for the same star (e.g. the NASA archive's sy_gaiamag,
 * sy_jmag, sy_kmag): a difference above STAR_LIMITS.magDiff mag means the wrong star was matched (a neighbour, a
 * companion) or a blend. obs: [{ band, mag }]; cat: { 'Gaia G': mag, ... }. Returns { checks: [{ band, ours,
 * catalogue, diff }], ok (no band differs; null when nothing could be compared) }.
 */
export function magnitudeCheck(obs, cat, { limit = STAR_LIMITS.magDiff } = {}) {
  const checks = [];
  for (const o of obs) { const c = cat[o.band]; if (fin(c) && fin(o.mag)) checks.push({ band: o.band, ours: o.mag, catalogue: c, diff: o.mag - c }); }
  return { checks, ok: checks.length ? checks.every((c) => Math.abs(c.diff) <= limit) : null };
}

// ---- a found signal against the transits already measured at the star ------------------------------------------------
/**
 * Is a signal of the transit search a known planet whose transits do not keep a period (timing variations of hours to
 * days split one planet into several signals at nearby periods, none of which matches the catalogue's)? The signal's
 * transits (t0 + epoch per, for the epochs with data) are compared with the mid-times measured for each known planet.
 * signal: { per, t0, dur (days), epochs: [int], depths?: [number], errs?: [number] }; planets: [{ name, per, times: [BJD] }].
 * Each of the signal's transits counts with the weight depth / err² it gives the signal (1 when no depths are given;
 * 0 when its depth is negative), so a fold that catches a few deep transits of a planet among many empty ones is
 * read by what makes it. A planet is a match when at least `share` (default 0.5) of that weight, from at least three
 * transits (two when they hold 0.8 of it), falls within `tol` (default the signal's duration, at least 1 h) of its
 * measured transits, and the share is at least three times the fraction of the signal's transits that coincide by
 * chance (2 tol / the planet's period). Returns { name, share, n, chance } of the best match, or null.
 */
export function matchByTimes(signal, planets, { share = 0.5, tol = null } = {}) {
  const w = tol ?? Math.max(signal.dur || 0, 1 / 24), ep = signal.epochs || [], ts = ep.map((e) => signal.t0 + e * signal.per); let best = null;
  if (ts.length < 3) return null;
  const wt = ep.map((_, i) => (signal.depths && signal.errs ? (signal.errs[i] > 0 ? Math.max(0, signal.depths[i]) / signal.errs[i] ** 2 : 0) : 1)), tot = wt.reduce((a, b) => a + b, 0);
  if (!(tot > 0)) return null;
  for (const p of planets) {
    const t = Float64Array.from(p.times || []).sort(); if (t.length < 2) continue;
    let hit = 0, hw = 0;
    ts.forEach((x, i) => { let a = 0, b = t.length - 1; while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; } if (Math.abs(t[a] - x) <= w || (a > 0 && Math.abs(t[a - 1] - x) <= w)) { hit++; hw += wt[i]; } });
    const sh = hw / tot, chance = Math.min(1, (2 * w) / p.per);
    if ((hit >= 3 || (hit >= 2 && sh >= 0.8)) && sh >= share && sh >= 3 * chance && (!best || sh > best.share)) best = { name: p.name, share: +sh.toFixed(3), n: hit, chance: +chance.toFixed(3) };
  }
  return best;
}

// ---- the survey's ephemerides for planning ----------------------------------------------------------------------------------
export const PLAN_LIMITS = { minTimes: 3, minSpan: 100 };   // transits, and days between the first and last: one sector does not hold a period
/**
 * What the planner needs of a timing result (timingAnalysis, as tools/survey/timing.mjs stores it): the linear
 * ephemeris, and for a planet whose times scatter more than their errors an allowance for where a single transit
 * falls about it: the O-C scatter with the measurement errors taken out in quadrature. The periodic term is NOT
 * extrapolated: a sinusoid through a few seasons of TESS can sit on an alias (WASP-148 b: 275 d from 12 times, 450 d in
 * the N-body model of its two planets), and a wrong period gives a wrong shift with a small error.
 * Returns { per, per_err, t0, t0_err (days; with the seasons' term below when ttv_min > 0), n, span_days, last (BJD of
 * the last transit used), ttv_min, flags } | null.
 */
export function planningEntry(t) {
  if (!t || t.status !== 'ok' || !t.ephemeris || !(t.ephemeris.per > 0)) return null;
  const e = t.ephemeris, flagged = (t.flags || []).some((f) => f === 'excess scatter' || f === 'periodic candidate');
  let ttv = flagged && fin(t.rms_min) ? Math.sqrt(Math.max(0, t.rms_min ** 2 - (t.median_err_min || 0) ** 2)) : 0;
  // The fit's errors assume independent departures. Timing variations are not: the transits of one season share a
  // phase of the cycle, so each season is one draw of the scatter. The period then has the error of a line through the
  // seasons' means (scatter / sqrt(sum of squared epoch distances from their mean)) and T0 scatter / sqrt(seasons),
  // added in quadrature. Without this a planet like WASP-148 b is predicted three years on with a third of the true error.
  let perT = 0, t0T = 0;
  if (ttv > 0 && t.oc && t.oc.length) {
    const groups = []; let last = -Infinity;
    for (const r of [...t.oc].sort((x, y) => x.t - y.t)) { if (r.t - last > 60) groups.push([]); groups[groups.length - 1].push(r.epoch); last = r.t; }
    // ... and the scatter seen is what a line through k seasons left of it: (k - 2) / k of the variance (k = 3 where
    // fewer seasons leave nothing to measure it by). Conservative when the cycle is short enough to be sampled within a season.
    const k = Math.max(3, groups.length); ttv *= Math.sqrt(k / (k - 2));
    const m = groups.map((g) => g.reduce((x, y) => x + y, 0) / g.length), mean = m.reduce((x, y) => x + y, 0) / m.length, sxx = m.reduce((x, y) => x + (y - mean) ** 2, 0), d = ttv / 1440;
    t0T = d / Math.sqrt(m.length); perT = sxx > 0 ? d / Math.sqrt(sxx) : Infinity;
  }
  if (!fin(perT)) return null;   // timing variations seen in one season only: no period to plan from
  return { per: e.per, per_err: Math.hypot(e.per_err, perT), t0: e.t0, t0_err: Math.hypot(e.t0_err, t0T), n: t.n, span_days: t.span_days, last: t.oc && t.oc.length ? Math.max(...t.oc.map((r) => r.t)) : null, ttv_min: ttv, flags: t.flags || [] };
}
/**
 * A planning entry as the ephemeris the planner predicts from (src/plan/targets.js, src/core/observability.js):
 * { kind: 'survey', per, tmid, perErr, tmidErr, ttvErr (days, added in quadrature to every predicted time), hasErr,
 * ref, tsys }, or null when the entry has too few transits or too short a span to hold a period (PLAN_LIMITS).
 */
export function surveyEphemeris(entry, limits = PLAN_LIMITS) {
  if (!entry || !(entry.per > 0) || !fin(entry.t0) || !(entry.n >= limits.minTimes) || !(entry.span_days >= limits.minSpan)) return null;
  return { kind: 'survey', per: entry.per, tmid: entry.t0, perErr: entry.per_err, tmidErr: entry.t0_err, ttvErr: (entry.ttv_min || 0) / 1440, hasErr: entry.per_err > 0 && entry.t0_err > 0,
    ref: `ESL survey (${entry.n} TESS transits${entry.last ? ` to ${new Date((entry.last - 2440587.5) * 86400e3).toISOString().slice(0, 7)}` : ''})`, tsys: 'BJD-TDB', n: entry.n, last: entry.last };
}
/** The file of planning entries (public/survey/ephemerides.json) and its look-up by planet name. */
const PLAN_COLUMNS = ['per', 'per_err', 't0', 't0_err', 'n', 'span_days', 'last', 'ttv_min'];
const planKey = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
export function packEphemerides(list, meta = {}) {
  const planets = {}, r = (x, d) => (fin(x) ? +x.toFixed(d) : null);
  for (const { name, entry } of list) if (entry) planets[name] = [r(entry.per, 8), +entry.per_err.toExponential(3), r(entry.t0, 6), +entry.t0_err.toExponential(3), entry.n, r(entry.span_days, 1), r(entry.last, 4), r(entry.ttv_min, 2)];
  return { format: 'esl-survey-ephemerides', ...meta, columns: PLAN_COLUMNS, planets };
}
export function ephemerisLookup(file) {
  const m = new Map();
  if (file && file.planets) for (const [name, row] of Object.entries(file.planets)) m.set(planKey(name), Object.fromEntries(file.columns.map((c, i) => [c, row[i]])));
  return (name) => m.get(planKey(name)) || null;
}

/**
 * The heading of a survey page: the planet's name on a planet's own page (opened by that name), else the system's
 * planets ("TOI-270 b, c and d"; "WASP-12 b"), else the host. Shared by the page and its static copy (tools/seo/survey_pages.mjs).
 */
export function surveyHeading(S, open = null) {
  const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const names = (S.planets || []).map((p) => p.name).filter(Boolean), host = S.host || (S.tic ? `TIC ${S.tic}` : 'Survey');
  const hit = open && names.find((n) => key(n) === key(open)); if (hit) return hit;
  if (!names.length) return host;
  const tails = names.map((n) => (n.startsWith(host + ' ') ? n.slice(host.length + 1) : null));
  const join = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  return tails.every((t) => t && /^[a-z]$/.test(t)) ? `${host} ${join(tails)}` : join(names);
}
