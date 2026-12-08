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
import { timingPeriodogram } from './periodogram.js';
import { gammaln } from './periodogram.js';

const fin = Number.isFinite;
export const SURVEY_VERSION = 'esl-survey 0.1';
export const SURVEY_LIMITS = { minLinear: 3, minPeriodic: 10, minQuadratic: 8, minSectors: 2, fap: 1e-3, dBic: 10, sigma: 3 };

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
 * The timing analysis of one planet. `product`: an esl-tess-times product (or { planet, ephemeris: { per, tmid },
 * times: [{ epoch, bjd_tdb, err, bad }] }). opts: { bootstrap (number of resamplings for the false-alarm
 * probability; 0 = analytic only), limits (SURVEY_LIMITS), at (BJD at which the two ephemerides are compared;
 * default the last kept time + 1 yr) }.
 * Returns { planet, n, n_all, sectors, span_days, status: 'no times' | 'too few' | 'ok',
 *   ephemeris: { t0, per, t0_err, per_err, epoch0 (the catalogue epoch number T0 belongs to), chi2, dof, chi2r, p_chi2, scaled },
 *   catalogue: { per, tmid, d_per_sigma, drift_min (ours minus the catalogue's prediction at `at`), at },
 *   oc: [{ epoch, t, oc_min, err_min, sector }], rms_min, median_err_min,
 *   quadratic: { dPdt_ms_yr, err_ms_yr, sigma, d_bic } | null,
 *   periodic: { period_epochs, period_days, amp_min, amp_err_min, fap, fap_bootstrap, d_bic, power, alias_risk } | null,
 *   flags: ['excess scatter', 'period change candidate', 'periodic candidate'], candidate: any flag, notes: [] }
 */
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
  out.ephemeris = { t0: lin.t0, per: lin.per, t0_err: lin.err.t0 * scale, per_err: lin.err.per * scale, epoch0: e0, chi2: lin.chi2, dof: lin.dof, chi2r, p_chi2: p, scaled: scale > 1 };
  out.oc = K.map((r, i) => ({ epoch: r.epoch, t: r.t, oc_min: (r.t - (lin.t0 + lin.per * E[i])) * 1440, err_min: r.err * 1440, sector: r.sector }));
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
      }
      for (const s of pg.notes || []) if (!/^Transits sample whole orbits|^False-alarm probabilities use/.test(s)) out.notes.push(s);   // the two notes every series gets are in the method text
    } catch (err) { out.notes.push('periodogram: ' + String(err.message || err)); }
  }
  // any of the three is a reason to look: a period found, a curvature, or times that do not lie on a line at all
  // (too few transits for a period to be significant, as for long-period planets with large TTVs)
  out.candidate = out.flags.length > 0;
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
