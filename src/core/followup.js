// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A system's follow-up, for scripts: do the catalogued planets explain the timing variations measured, and could a
// planet at a given period stay in the system? The survey's tool (tools/survey/dynamics.mjs), the MCP tool
// system_dynamics and Python's esl.system_dynamics call systemDynamics, so they share one calculation.
//
//   systemDynamics({ star, planets, timing, candidates, grid })   → { ttv, stability }
//   radiusFromDepth, massFromRadius, rvSemiAmplitude                the assumptions behind a candidate's mass and K
//
// Nothing here confirms a planet; it says what the numbers at hand allow. No DOM, no network.
import { nbody, stabilityReport, ttvSummary, ttvGrid } from './nbody.js';

const fin = Number.isFinite;

/** Earth masses in a Jupiter mass, and Earth radii in a solar radius (the constants of the survey's tool). */
export const MEARTH_PER_MJUP = 317.83, REARTH_PER_RSUN = 109.2;

/** The radius (Earth radii) of a planet whose transit has the given depth (fraction) on a star of radius rstar
 * (solar radii; 1 when not given): R = sqrt(depth) R★ × 109.2 (no limb darkening, no grazing). */
export const radiusFromDepth = (depth, rstar = 1) => Math.sqrt(depth) * (rstar || 1) * REARTH_PER_RSUN;

/** A mass (Earth masses) for a radius (Earth radii): Earth's density up to 1.6 R⊕ (M = R³), above it M = 2.7 R^1.3
 * (Wolfgang, Rogers & Ford 2016, ApJ 825, 19: the mean of their relation for sub-Neptunes; the scatter about it is
 * about 1.9 M⊕, and above about 8 R⊕ a radius says little about the mass). An assumption, not a measurement. */
export const massFromRadius = (rE) => (rE < 1.6 ? rE ** 3 : 2.7 * rE ** 1.3);

/**
 * The radial-velocity semi-amplitude (m/s) a planet gives its star:
 *   K = 28.4329 m/s × (m sin i / M_Jup) (M★ / M☉)^(-2/3) (P / yr)^(-1/3) / sqrt(1 − e²)
 * (the planet's mass neglected beside the star's; e.g. Lovis & Fischer 2010, in Exoplanets, ed. Seager, eq. 14).
 * mplanet in Jupiter masses, mstar in solar masses, per in days; opts: ecc (0), inc (90°: edge-on). Jupiter about
 * the Sun: 12.5 m/s; the Earth: 0.089 m/s.
 */
export function rvSemiAmplitude(mplanet, mstar, per, { ecc = 0, inc = 90 } = {}) {
  return (28.4329 * mplanet * Math.sin((inc * Math.PI) / 180) * mstar ** (-2 / 3) * (per / 365.25) ** (-1 / 3)) / Math.sqrt(1 - ecc * ecc);
}

const sysOf = (star, list) => ({ mstar: star.mstar, rstar: star.rstar, planets: list.map((p) => ({ per: p.per, tmid: p.tmid, ecc: p.ecc, omega: p.omega, inc: p.inc, mplanet: p.mplanet || 0, letter: p.letter })) });

/**
 * The dynamics of a planetary system against what was measured.
 *
 * star: { mstar (M☉), rstar (R☉) }.
 * planets: [{ name, letter?, per (d), tmid (same time system as the timing), ecc (0), omega (deg; 90), inc (deg; 90),
 *   mplanet (M_Jup), transiting }]: the catalogue's elements.
 * timing: { [planet name]: a timingAnalysis result (src/core/survey.js), or { oc: [{ t, oc_min, err_min }], n, rms_min,
 *   ephemeris: { per, t0 }, periodic?: { period_days, amp_min } } }: the measured O − C of the transiting planets.
 * candidates: [{ per, t0?, depth?, snr?, mass_earth? }]: hypothetical planets (the residual search's peaks). The mass
 *   is mass_earth when given, else that of the radius the depth implies on this star (radiusFromDepth,
 *   massFromRadius), else 1 M⊕; the orbit circular and edge-on, at mid-transit t0 (the first planet's when not given).
 * grid: also the companion the times alone prefer (ttvGrid: a circular, coplanar planet outside, 14 masses from
 *   0.02 M_Jup × 80 period ratios from 1.3; minutes). integrate: orbits of the stability integrations (2000).
 *
 * Returns {
 *   ttv: [ per transiting planet with measured times, when there are two planets or more, all with a mass and a
 *     mid-time: { planet, status: 'ok', simulated: { transits, half_amplitude_min (half the peak-to-peak of the O − C of
 *     the N-body integration of the catalogue's planets from their published elements, up to the last measured time),
 *     half_amplitude_in_tess_span_min (over the span of the measured times only), periods_days (the three strongest of
 *     its periodogram), mean_period }, measured: { n, half_amplitude_min, rms_min, period_days, amp_min (the
 *     periodogram's, or null), mean_period }, grid? } or { planet, status } when the integration failed ],
 *     to be compared in amplitude and period, not phase (published elements are years old);
 *   stability: null (no planet with a mass and a mid-time) | { known: { stable, findings, pairs: [{ ratio, delta_hill,
 *     hill_stable }] } (stabilityReport of the catalogued system), candidates: [{ per, snr, radius_earth,
 *     mass_earth_assumed, k_ms (rvSemiAmplitude of the assumed mass), stable (true | false | null: undecided),
 *     min_delta_hill (the closest pair, mutual Hill radii), megno, integration_ok, findings (the first three) }] (the
 *     same with the candidate added) } }.
 */
export function systemDynamics({ star = {}, planets = [], timing = {}, candidates = [], grid = false, integrate = 2000 } = {}) {
  const { mstar, rstar } = star, ttv = [];
  planets = planets.filter((p) => p && p.per > 0).map((p) => ({ ...p, ecc: p.ecc ?? 0, omega: p.omega ?? 90, inc: p.inc ?? 90, letter: p.letter ?? (p.name ? String(p.name).split(' ').pop() : undefined) }));
  // ---- do the catalogued planets explain the measured times? ------------------------------------------------------------
  if (planets.length > 1 && planets.every((p) => p.mplanet > 0 && p.tmid > 0) && mstar > 0) {
    for (const [k, p] of planets.entries()) {
      const t = (timing || {})[p.name]; if (!t || (t.status && t.status !== 'ok') || !t.oc || !t.oc.length || !t.ephemeris || !p.transiting) continue;
      const t1 = Math.max(...t.oc.map((x) => x.t)) + p.per, sim = nbody(sysOf(star, planets), { tEnd: t1, transits: true });
      if (!sim.ok) { ttv.push({ planet: p.name, status: sim.status }); continue; }
      const tr = sim.transits[k], times = Array.from(tr.t.subarray(0, tr.n)), s = ttvSummary(times, { periodogram: times.length >= 6 });
      // over the span the measured times cover only, as the measured ones are
      const tFirst = Math.min(...t.oc.map((x) => x.t)), inSpan = times.filter((x) => x > tFirst - p.per), s2 = ttvSummary(inSpan, { periodogram: false });
      const obsAmp = 0.5 * (Math.max(...t.oc.map((x) => x.oc_min)) - Math.min(...t.oc.map((x) => x.oc_min)));
      const rms = t.rms_min ?? Math.sqrt(t.oc.reduce((a, x) => a + x.oc_min * x.oc_min, 0) / t.oc.length);
      const r = { planet: p.name, status: 'ok', simulated: { transits: times.length, half_amplitude_min: +(s.amplitude * 1440).toFixed(2), half_amplitude_in_tess_span_min: +(s2.amplitude * 1440).toFixed(2), periods_days: (s.periods || []).slice(0, 3).map((x) => +x.periodDays.toFixed(1)), mean_period: +s.per.toFixed(7) },
        measured: { n: t.n ?? t.oc.length, half_amplitude_min: +obsAmp.toFixed(2), rms_min: +rms.toFixed(2), period_days: t.periodic ? +t.periodic.period_days.toFixed(1) : null, amp_min: t.periodic ? +t.periodic.amp_min.toFixed(2) : null, mean_period: t.ephemeris.per } };
      ttv.push(r);
      if (grid) {
        const others = planets.filter((q) => q !== p), obs = { t: t.oc.map((x) => x.t), e: t.oc.map((x) => x.err_min / 1440) };
        const G = ttvGrid(obs, { mstar, rstar, planet: { per: t.ephemeris.per, tmid: t.ephemeris.t0, ecc: p.ecc, omega: p.omega, inc: p.inc, mplanet: p.mplanet }, perturber: { ecc: 0, inc: p.inc } },
          { mass: Array.from({ length: 14 }, (_, i) => 0.02 * 10 ** (i * 0.15)), periodRatio: Array.from({ length: 80 }, (_, i) => 1.3 + i * 0.06) }, { phases: 8 });
        r.grid = { best: { mass_mjup: +G.best.mass.toFixed(3), period_days: +G.best.period.toFixed(2), chi2: +G.best.chi2.toFixed(1) }, chi2_linear: +G.chi2Linear.toFixed(1), ndata: G.ndata, within_1sigma: G.region.n1, period_range_1sigma: G.region.periodRange1, mass_range_1sigma: G.region.massRange1, cells: G.nm * G.np, seconds: +G.seconds.toFixed(0),
          catalogue_companions: others.map((q) => ({ name: q.name, period: q.per, mass: q.mplanet })) };
      }
    }
  }
  // ---- could a planet at each candidate period stay? ----------------------------------------------------------------------
  const base = planets.filter((p) => p.mplanet > 0 && p.tmid > 0);
  let stability = null;
  if (base.length && mstar > 0) {
    const s0 = stabilityReport(sysOf(star, base), base.length > 1 ? { integrate } : {});
    stability = { known: { stable: s0.stable, findings: s0.findings, pairs: s0.pairs.map((q) => ({ ratio: +q.periodRatio.toFixed(3), delta_hill: +q.deltaHill.toFixed(1), hill_stable: q.hillStable })) }, candidates: [] };
    for (const c of candidates || []) {
      if (!(c && c.per > 0)) continue;
      // a mass for the radius the depth implies: Earth's density up to 1.6 R⊕, then M = 2.7 R^1.3 (Wolfgang et al. 2016), in Jupiter masses
      const rE = c.depth > 0 ? radiusFromDepth(c.depth, rstar) : null, mE = c.mass_earth > 0 ? c.mass_earth : rE != null ? massFromRadius(rE) : 1;
      const pl = { per: c.per, tmid: fin(c.t0) ? c.t0 : base[0].tmid, ecc: 0, omega: 90, inc: 90, mplanet: mE / MEARTH_PER_MJUP, letter: 'x' };
      let s; try { s = stabilityReport(sysOf(star, [...base, pl]), { integrate }); } catch (e) { s = { stable: false, findings: [e.message], pairs: [], integration: null }; }
      const minHill = Math.min(...s.pairs.map((q) => q.deltaHill));
      // the velocity amplitude such a planet would give (circular, edge-on)
      const K = rvSemiAmplitude(mE / MEARTH_PER_MJUP, mstar, c.per);
      stability.candidates.push({ per: c.per, snr: c.snr ?? null, radius_earth: rE == null ? null : +rE.toFixed(2), mass_earth_assumed: +mE.toFixed(1), k_ms: +K.toFixed(2), stable: s.stable, min_delta_hill: fin(minHill) ? +minHill.toFixed(1) : null, megno: s.integration ? s.integration.megno : null, integration_ok: s.integration ? s.integration.ok : null, findings: s.findings.slice(0, 3) });
    }
  }
  return { ttv, stability };
}

/** Where timing says a companion could be, looked at in the residual search of the same star.
 *
 * The look-up table of timing variations (ttvtable.js) gives groups of companions that would produce a planet's
 * measured O − C: a range of periods and masses each. The residual search (searchapi.js `residualSearch`) has already
 * folded the light curve, known planets subtracted, at every period it tests. This reads the one against the other,
 * and computes nothing new from the photometry:
 *
 *   searched   the share of the group's period range (in log period) that the search tested: inside its period limits
 *              and outside the ranges it leaves out (`spectrum.excluded`: a known planet's Hill sphere, periods the
 *              data show twice for too few phases);
 *   peak       the highest value of the cleaned periodogram in the range { per, snr }, and `above_noise`: whether it
 *              is above `noise_snr`, the strongest dip the same search finds in the light curve upside down (the
 *              record's null test; without one, the detection threshold). Every range holds some peak: one under
 *              that level is the star's noise, and one above it is a candidate to look at, never a detection;
 *   depth_limit_ppm, radius_limit_rearth
 *              the transit depth the search would have found at SNR 7.1 at the range's middle (the record's
 *              `limits`, interpolated in log period), and the radius that is around a star of `rstar` solar radii;
 *   b_coplanar the companion's impact parameter if it shared the transiting planet's orbital plane: b scales with
 *              a/R★, so b (P_c / P)^(2/3) for circular orbits; `transits_if_coplanar` is 'yes', 'no' (b of 1 or more:
 *              its centre misses the disc; it could at most graze) or 'part of the range'; then no limit on its size follows;
 *   listed     the residual search's own peaks (`peaks`) that fall in the range.
 *
 * The limit assumes transits that repeat on a line: a companion that makes its neighbour's transits wander has its own
 * timing variation, which smears a fold and makes the true limit weaker than the one given (`limit_assumes`).
 *
 * modes: [{ period_days: [lo, hi], ... }] (kept on each row as `mode`); R: the residual record; opt: { rstar, b, per }
 * (the transiting planet's impact parameter and period). Returns a row per group; [] without a spectrum. */
export function companionWindows(modes, R, { rstar = null, b = null, per = null } = {}) {
  const S = R && R.spectrum; if (!S || !Array.isArray(S.periods) || !Array.isArray(modes)) return [];
  const fin = Number.isFinite, clean = S.snr_clean || S.snr, pmin = R.pmin ?? S.periods[0], pmax = R.pmax ?? S.periods[S.periods.length - 1];
  const out = (R.spectrum.excluded || []).map((z) => (z.kind === 'unstable' && z.hill ? { lo: z.hill[0], hi: z.hill[1] } : { lo: z.lo, hi: z.hi })).filter((z) => z.hi > z.lo).sort((x, y) => x.lo - y.lo);
  const L = (R.limits || []).filter((l) => l.per > 0 && l.depth_7_1 > 0).sort((x, y) => x.per - y.per);
  const depthAt = (p) => { if (!L.length || p < L[0].per || p > L[L.length - 1].per) return null; let i = 1; while (i < L.length - 1 && L[i].per < p) i++;
    const a = L[i - 1], c = L[i]; if (L.length === 1) return a.depth_7_1; const w = Math.log(p / a.per) / Math.log(c.per / a.per); return a.depth_7_1 + w * (c.depth_7_1 - a.depth_7_1); };
  return modes.filter((m) => m && Array.isArray(m.period_days) && m.period_days[1] > m.period_days[0] && m.period_days[0] > 0).map((m) => {
    const [lo, hi] = m.period_days, a = Math.max(lo, pmin), c = Math.min(hi, pmax), width = Math.log(hi / lo);
    // the tested share of the range in log period: its overlap with the search, less the overlap with what is left out (merged, so nothing is taken off twice)
    let tested = c > a ? Math.log(c / a) : 0, end = 0;
    for (const z of out) { const zl = Math.max(z.lo, a, end), zh = Math.min(z.hi, c); if (zh > zl) { tested -= Math.log(zh / zl); end = zh; } }
    let peak = null;
    for (let i = 0; i < S.periods.length; i++) { const p = S.periods[i], v = clean[i]; if (p < a || p > c || !fin(v)) continue; if (!peak || v > peak.snr) peak = { per: p, snr: v }; }
    const mid = Math.sqrt(Math.max(a, lo) * Math.min(c, hi)), d = tested > 1e-9 ? depthAt(mid) : null;
    const nd = R.null && Array.isArray(R.null.dips) ? R.null.dips.map((x) => x.snr).filter(fin) : [], noise = nd.length ? Math.max(...nd) : R.threshold && fin(R.threshold.snr) ? R.threshold.snr : 7.1;
    const bc = fin(b) && per > 0 ? [b * (lo / per) ** (2 / 3), b * (hi / per) ** (2 / 3)] : null;
    return { mode: m, period_days: [lo, hi], searched: +(Math.max(0, tested) / width).toFixed(3),
      peak: peak ? { per: peak.per, snr: +peak.snr.toFixed(2) } : null, above_noise: peak ? peak.snr > noise : null, noise_snr: +noise.toFixed(2), noise_from: nd.length ? 'the light curve upside down' : 'the detection threshold',
      depth_limit_ppm: d ? +(d * 1e6).toPrecision(3) : null, radius_limit_rearth: d && rstar > 0 ? +radiusFromDepth(d, rstar).toPrecision(3) : null, limit_at_days: d ? +mid.toPrecision(4) : null,
      limit_assumes: 'transits on a line: the companion\'s own timing variation smears the fold and weakens the limit',
      b_coplanar: bc ? bc.map((v) => +v.toFixed(3)) : null, transits_if_coplanar: bc ? (bc[1] < 1 ? 'yes' : bc[0] >= 1 ? 'no' : 'part of the range') : null,
      listed: (R.peaks || []).filter((p) => p.per >= lo && p.per <= hi).map((p) => ({ per: p.per, snr: +(+p.snr).toFixed(2), depth_ppm: +(p.depth * 1e6).toPrecision(3), flag: p.flag || null })) };
  });
}
