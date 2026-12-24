// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The follow-up analyses for scripts: residualSearch (src/core/searchapi.js: the known planets taken out at their
// measured times, then the periodogram of what is left) and systemDynamics (src/core/followup.js: simulated against
// measured timing variations; the stability of a planet added). References: the injected numbers themselves
// (white-noise expectations depth/σ √N and 7.1 σ/√N), the masking rule counted here point by point, textbook
// velocity amplitudes, and nbody() called directly.
import { residualSearch, isProminent, isIsolated, aboveNull, listedDips, hillPeriodZone, hillStableZone, massRatioFromDepth, longTrains } from '../src/core/searchapi.js';
import { systemDynamics, rvSemiAmplitude, massFromRadius, radiusFromDepth, companionWindows } from '../src/core/followup.js';
import { aRstar, centralDuration, twoTransitCoverage, longestTestedPeriod } from '../src/core/transitsearch.js';
import { makeTransit } from '../src/core/transit.js';
import { nbody } from '../src/core/nbody.js';
import { rng } from '../src/core/lcprep.js';
import { systemFacts } from '../src/core/surveyreport.js';
import { readFileSync } from 'node:fs';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const gauss = (u) => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());

// ---- the light curve: three "sectors" of 27 d at 10 min, 500 ppm white noise ------------------------------------------
const SIGMA = 500e-6, CAD = 10 / 1440, T0 = 2459000;
const B = { per: 3.7, t0: T0 + 1.3, rprs: 0.1 };            // the known planet: 1% deep, timing variations of ±ttv
const C = { per: 5.93, t0: T0 + 2.1, rprs: 0.022 };         // the planet to be found in what is left: about 500 ppm
const model = (p) => makeTransit({ rprs: p.rprs, per: p.per, tmid: 0, ars: aRstar(p.per, 1), inc: 90, ecc: 0, omega: 90, ldLaw: 'quadratic', ld: [0.4, 0.2] });
function lightCurve(ttvMin, seed = 7) {
  const u = rng(seed), t = [], f = [], dB = [], dC = [], mb = model(B), mc = model(C), ttv = (e) => (ttvMin / 1440) * Math.sin((2 * Math.PI * e * B.per) / 31 + 0.6);
  for (const start of [0, 28, 56]) for (let x = T0 + start; x < T0 + start + 27; x += CAD) {
    const e = Math.round((x - B.t0) / B.per), fb = mb(x - (B.t0 + e * B.per + ttv(e))), ec = Math.round((x - C.t0) / C.per), fc = mc(x - (C.t0 + ec * C.per));
    t.push(x); f.push(fb * fc + SIGMA * gauss(u)); dB.push(1 - fb); dC.push(1 - fc);
  }
  const e0 = Math.ceil((t[0] - B.t0) / B.per), e1 = Math.floor((t[t.length - 1] - B.t0) / B.per), times = [];
  for (let e = e0; e <= e1; e++) times.push({ epoch: e, tc: B.t0 + e * B.per + ttv(e) });
  return { t, f, dB, dC, times };
}
// the masking rule, counted here: ±(D/2 + 1 h) about a measured time; about the ephemeris, widened by the largest departure
function maskCount(t, known, times) {
  const half = 0.5 * centralDuration(known.period, 1) + 1 / 24, at = new Map(times.map((x) => [x.epoch, x.tc])), dev = Math.max(0, ...times.map((x) => Math.abs(x.tc - (known.t0 + x.epoch * known.period))));
  const out = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) { const e = Math.round((t[i] - known.t0) / known.period), tc = at.get(e) ?? known.t0 + e * known.period; if (Math.abs(t[i] - tc) < (at.has(e) ? half : half + dev)) out[i] = 1; }
  return { out, n: out.reduce((a, b) => a + b, 0), dev };
}
const known = (times) => [{ name: 'Test b', period: B.per, t0: B.t0, ...(times ? { times: times.map((x) => x.tc) } : {}) }];
const t0ms = Date.now();

// ---- 1. the second planet is the strongest dip left, at the white-noise SNR ---------------------------------------------
{
  const L = lightCurve(40), R = residualSearch({ t: L.t, f: L.f }, known(L.times), { pmin: 1, pmax: 12, rho: 1, limit_periods: [C.per] }), p = R.peaks[0];
  // the expectation from the injected numbers: mean depth of the injected transit × √(points in transit) / σ, over
  // the points the mask leaves
  const M = maskCount(L.t, known()[0], L.times); let n = 0, sum = 0;
  for (let i = 0; i < L.t.length; i++) if (!M.out[i] && L.dC[i] > 0) { n++; sum += L.dC[i]; }
  const depth = sum / n, snr = (depth / SIGMA) * Math.sqrt(n);
  check('the known planet is masked at its measured times: every one counted, the largest departure as injected', R.masked.length === 1 && R.masked[0].measured_times === L.times.length && Math.abs(R.masked[0].largest_departure_min - M.dev * 1440) < 0.06, `${R.masked[0].measured_times} times, largest departure ${R.masked[0].largest_departure_min} min (injected ${(M.dev * 1440).toFixed(1)}), ${R.masked[0].points} points out`);
  check('the weaker planet is the strongest peak left, at its period within 0.1%', p && Math.abs(p.per / C.per - 1) < 1e-3, p ? `P ${p.per.toFixed(5)} d against ${C.per} (${(1e2 * (p.per / C.per - 1)).toFixed(3)}%)` : 'no peak');
  check('its SNR is depth/σ × √(points in transit) of the injected transit within 20%', p && Math.abs(p.snr / snr - 1) < 0.2, p ? `SNR ${p.snr.toFixed(2)} against ${snr.toFixed(2)} (${n} points of mean depth ${(depth * 1e6).toFixed(0)} ppm in ${SIGMA * 1e6} ppm); depth found ${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)} ppm` : '');
  check('the record has the fields the survey page reads', ['per', 't0', 'dur', 'depth', 'err', 'snr', 'sde', 'transits', 'seasons', 'near_ratio', 'per_transit'].every((k) => k in p) && R.spectrum.periods.length === R.spectrum.snr.length && R.spectrum.snr.length === R.spectrum.sde.length && R.points > 0 && R.pmin === 1 && R.pmax === 12, `${R.points} points, ${R.trial_periods} trial periods, ${R.peaks.length} peaks`);
  // ---- 3. the 7.1σ limit at that period: 7.1 σ / √(points in a transit of the central duration) ------------------------
  let nIn = 0; const D = centralDuration(C.per, 1), tl = L.t[0] + 0.37 * C.per;
  for (let i = 0; i < L.t.length; i++) if (!M.out[i]) { const d = L.t[i] - tl, x = d - C.per * Math.round(d / C.per); if (Math.abs(x) < D / 2) nIn++; }
  const lim = R.limits.find((l) => l.per === C.per), want = (7.1 * SIGMA) / Math.sqrt(nIn);
  check('the 7.1σ limit at that period is 7.1 σ/√N within 25%', lim && Math.abs(lim.depth_7_1 / want - 1) < 0.25, lim ? `${(lim.depth_7_1 * 1e6).toFixed(0)} ppm against ${(want * 1e6).toFixed(0)} ppm (${nIn} points in transit); white noise measured ${(R.white * 1e6).toFixed(0)} ppm (injected ${SIGMA * 1e6})` : 'no limit');
}

// ---- 2. the mask: measured times, the ephemeris, and the widening of the transits without a time -----------------------
{
  const L = lightCurve(40), lc = { t: L.t, f: L.f }, o = { pmin: 1, pmax: 12, rho: 1, flatten: false, peaks: 3 };
  const half = L.times.filter((x) => x.epoch % 2 === 0);
  const all = residualSearch(lc, known(L.times), o), some = residualSearch(lc, known(half), o), none = residualSearch(lc, known(null), o);
  const cAll = maskCount(L.t, known()[0], L.times), cSome = maskCount(L.t, known()[0], half), cNone = maskCount(L.t, known()[0], []);
  check('masked points equal the rule counted here: all times, every other time (the rest widened), no times', all.masked[0].points === cAll.n && some.masked[0].points === cSome.n && none.masked[0].points === cNone.n, `${all.masked[0].points}/${cAll.n}, ${some.masked[0].points}/${cSome.n}, ${none.masked[0].points}/${cNone.n}`);
  check('transits without a measured time get a mask wider by the largest measured departure', some.masked[0].points > all.masked[0].points && Math.abs(some.masked[0].largest_departure_min - cSome.dev * 1440) < 0.06 && none.masked[0].largest_departure_min === 0 && none.masked[0].measured_times === 0, `largest departure ${some.masked[0].largest_departure_min} min from ${some.masked[0].measured_times} times; ${some.masked[0].points} points out against ${all.masked[0].points}`);
  // in-transit points of the known planet the mask leaves (injected depth over 100 ppm)
  const left = (M) => { let n = 0; for (let i = 0; i < L.t.length; i++) if (!M.out[i] && L.dB[i] > 1e-4) n++; return n; };
  console.log(`      timing variations of ±40 min: the mask at the ephemeris leaves ${left(cNone)} in-transit points of the known planet, at the measured times ${left(cAll)} (the 1-h margin holds 40 min)`);
}
{
  // larger variations than the mask's 1-h margin (±150 min): at the linear ephemeris the known planet's ingress or egress stays
  const L = lightCurve(150, 11), lc = { t: L.t, f: L.f }, o = { pmin: 1, pmax: 12, rho: 1, flatten: false, peaks: 3 };
  const withT = residualSearch(lc, known(L.times), o), without = residualSearch(lc, known(null), o);
  const near = (R) => { let m = 0; for (let i = 0; i < R.spectrum.periods.length; i++) if (Math.abs(R.spectrum.periods[i] / B.per - 1) < 0.02 && R.spectrum.snr[i] > m) m = R.spectrum.snr[i]; return m; };
  const cT = maskCount(L.t, known()[0], L.times), cN = maskCount(L.t, known()[0], []), left = (M) => { let n = 0; for (let i = 0; i < L.t.length; i++) if (!M.out[i] && L.dB[i] > 1e-4) n++; return n; };
  check('variations of ±150 min: masked at the ephemeris the known planet stays in the spectrum; at the measured times it does not', near(without) > 7.1 && near(withT) < 7.1 && near(without) > 2 * near(withT) && left(cN) > 0 && left(cT) === 0, `SNR at the known period ${near(without).toFixed(1)} against ${near(withT).toFixed(1)}; in-transit points left ${left(cN)} against ${left(cT)}`);
  check('and the weaker planet is then the top peak only with the measured times', Math.abs(withT.peaks[0].per / C.per - 1) < 1e-3 && Math.abs(without.peaks[0].per / C.per - 1) > 1e-3, `top peak ${withT.peaks[0].per.toFixed(4)} d with the times, ${without.peaks[0].per.toFixed(4)} d without`);
}

// ---- 3b. subtraction, the steps, the flag level and the networks ------------------------------------------------------
{
  const L = lightCurve(40), o = { pmin: 1, pmax: 12, rho: 1, limit_periods: [C.per] }, K = known(L.times);
  const nets = { alias: new Uint8Array(readFileSync(new URL('../public/ml/alias.eslm', import.meta.url))), event: new Uint8Array(readFileSync(new URL('../public/ml/event.eslm', import.meta.url))) };
  const R = residualSearch({ t: L.t, f: L.f }, K, { ...o, classifier: nets }), Rm = residualSearch({ t: L.t, f: L.f }, K, { ...o, remove: 'mask' }), m = R.masked[0], p = R.peaks[0], pm = Rm.peaks[0];
  // the injected transit's depth at mid-transit, from the model the light curve was made with
  const deep = Math.max(...L.dB);
  check('the known planet is subtracted, not cut out: its mean transit has the injected depth within 3%, and the scatter left in its windows equals the scatter outside within 5%',
    m.removed === 'subtracted' && Math.abs(m.depth / deep - 1) < 0.03 && Math.abs(m.rms_in / m.rms_out - 1) < 0.05 && Math.abs(m.rms_out / SIGMA - 1) < 0.05, `depth ${(m.depth * 1e6).toFixed(0)} ppm (injected ${(deep * 1e6).toFixed(0)}); scatter in the windows ${(m.rms_in * 1e6).toFixed(0)} ppm, outside ${(m.rms_out * 1e6).toFixed(0)} ppm (injected ${SIGMA * 1e6})`);
  // with every point kept, the white-noise expectation counts the weak planet's transits inside the known planet's windows too
  let n = 0, sum = 0; for (let i = 0; i < L.t.length; i++) if (L.dC[i] > 0) { n++; sum += L.dC[i]; }
  const want = (sum / n / SIGMA) * Math.sqrt(n);
  check('the weaker planet is found with the points of the known transits kept: SNR within 20% of the white-noise expectation over all its transits, and not below the masked search\'s',
    Math.abs(p.per / C.per - 1) < 2e-3 && Math.abs(p.snr / want - 1) < 0.2 && p.snr >= 0.97 * pm.snr && Rm.masked[0].removed === 'masked' && R.points === Rm.points, `subtracted: SNR ${p.snr.toFixed(2)} (expected ${want.toFixed(2)}); masked: ${pm.snr.toFixed(2)}`);
  // no measured times given: every transit is timed against the mean transit before it is subtracted
  const R0 = residualSearch({ t: L.t, f: L.f }, known(null), { ...o, iterations: 0 }), m0 = R0.masked[0], nearB = Math.max(...R0.spectrum.snr.filter((_, i) => Math.abs(R0.spectrum.periods[i] / B.per - 1) < 0.01));
  check('timing variations of ±40 min and no times given: each transit is timed here and subtracted where it was observed; the windows are as quiet as the rest within 10% and the known planet is gone from the periodogram',
    m0.removed === 'subtracted' && m0.measured_times === 0 && m0.fitted_times >= L.times.length - 2 && Math.abs(m0.rms_in / m0.rms_out - 1) < 0.1 && nearB < 7.1 && Math.abs(R0.peaks[0].per / C.per - 1) < 2e-3,
    `${m0.fitted_times} of ${m0.transits} transits timed; scatter in the windows ${(m0.rms_in * 1e6).toFixed(0)} ppm, outside ${(m0.rms_out * 1e6).toFixed(0)} ppm; SNR left at the known period ${nearB.toFixed(1)}`);
  const it = R.iterations, at = (x, per) => { let best = -Infinity; R.spectrum.periods.forEach((q, i) => { if (Math.abs(q / per - 1) < 0.01 && x.snr[i] > best) best = x.snr[i]; }); return best; };
  check('the steps: as observed the strongest peak is the known planet; with it subtracted, the weaker planet; with that subtracted too (one step, the default), its peak is gone',
    it.length === 3 && it[0].step === 0 && Math.abs(it[0].top.per / B.per - 1) < 0.01 && Math.abs(it[1].top.per / C.per - 1) < 0.01 && it[2].removed && Math.abs(it[2].removed.per / C.per - 1) < 2e-3 && at(it[1], C.per) > 7.1 && at(it[2], C.per) < 0.6 * at(it[1], C.per) && at(it[1], B.per) < 0.2 * at(it[0], B.per),
    `SNR at the known period ${at(it[0], B.per).toFixed(1)} → ${at(it[1], B.per).toFixed(1)}; at the weaker planet's ${at(it[1], C.per).toFixed(1)} → ${at(it[2], C.per).toFixed(1)}`);
  check('flags: the planet is above the threshold; every other dip flagged has SNR 4 or more and two transits; with the flag level at 100 none is; the noise floor is reported',
    p.flag === 'threshold' && R.peaks.slice(1).every((q) => !q.flag || (q.snr >= 4 && q.transits >= 2)) && R.threshold.flag_snr === 4 && residualSearch({ t: L.t, f: L.f }, K, { ...o, flag_snr: 100, iterations: 0 }).peaks.every((q) => q.flag !== 'candidate' && q.flag !== 'alias') && R.floor_snr > 1 && R.floor_snr < 7.1 && Math.abs(R.limits[0].depth_flag / R.limits[0].depth_7_1 - 4 / 7.1) < 1e-9,
    `${R.peaks.filter((q) => q.flag === 'candidate').length} candidates, ${R.peaks.filter((q) => q.flag === 'alias').length} aliases among ${R.peaks.length} dips; floor SNR ${R.floor_snr.toFixed(1)}`);
  // the dips at twice and half the planet's period are the same transits: the alias rule or the network must not call them candidates
  const mult = R.peaks.filter((q) => q !== p && [2, 0.5, 3, 1 / 3].some((k) => Math.abs(q.per / (k * p.per) - 1) < 0.01));
  check('the networks: the planet\'s period is read as its own (P), its transits score over 0.5, and every dip at 2, 3, 1/2 or 1/3 of its period is flagged an alias, also those above the threshold',
    p.ml && p.ml.alias.true_period === 'P' && p.ml.median_score > 0.5 && mult.every((q) => q.flag === 'alias' || q.ml.alias.true_period === 'P') && !Rm.peaks[0].ml,
    `planet: read as ${p.ml && p.ml.alias.true_period} (${p.ml && p.ml.alias.p}), median score ${p.ml && p.ml.median_score}; ${mult.length} dips at its multiples: ${mult.map((q) => `${q.per.toFixed(2)} d ${q.flag} (${q.ml.alias.true_period})`).join(', ') || 'none'}`);
}
// ---- 3c. a transit that changes from season to season (a grazing planet whose depth drifts): the mean transit
// subtracted leaves it behind; the peaks at its period and at ratios of it are its residue, never a dip to follow up
{
  const L = lightCurve(0), scale = (x) => (x < T0 + 28 ? 0.15 : x < T0 + 56 ? 0 : -0.15);
  const f = L.f.map((v, i) => v - scale(L.t[i]) * L.dB[i]);
  const R = residualSearch({ t: L.t, f }, known(L.times), { pmin: 1, pmax: 12, rho: 1, limit_periods: [C.per] }), m = R.masked[0];
  const atB = R.peaks.filter((q) => Math.abs(q.per / B.per - 1) < 0.005), c = R.peaks.find((q) => Math.abs(q.per / C.per - 1) < 2e-3);
  const res = R.peaks.filter((q) => q.flag === 'residue');
  check('a known transit that changes depth by ±15% between seasons is left behind by the subtraction; the peak at its period is its residue (1/1), and no residue counts as prominent; the weaker planet stays prominent',
    m.left_behind === true && atB.length === 1 && atB[0].flag === 'residue' && /^1\/1 of Test b/.test(atB[0].near_ratio) && res.every((q) => !isProminent(q, R.floor_snr)) && !!c && isProminent(c, R.floor_snr),
    `scatter in the windows ${(m.rms_in * 1e6).toFixed(0)} ppm against ${(m.rms_out * 1e6).toFixed(0)} ppm; ${res.length} residue peaks (${res.map((q) => `${q.per.toFixed(3)} d ${q.near_ratio.split(',')[0]}, SNR ${q.snr.toFixed(1)}`).join('; ')}); weaker planet SNR ${c ? c.snr.toFixed(1) : '—'}, ${c ? c.flag : ''}`);
}

// ---- 3c'. the known planet's occultation (a hot planet seen by Kepler: HAT-P-7 b): a dip of 400 ppm at phase 0.5 is
// left in by the subtraction of the transits; the peaks at the planet's period and at half of it are its residue
{
  const L = lightCurve(0), dur = 0.11, f = L.f.map((v, i) => { const ph = (((L.t[i] - B.t0) / B.per) % 1 + 1) % 1; return Math.abs(ph - 0.5) * B.per < dur / 2 ? v - 4e-4 : v; });
  const R = residualSearch({ t: L.t, f }, known(L.times), { pmin: 1, pmax: 12, rho: 1 }), harm = R.peaks.filter((q) => [1, 2, 3, 4].some((a) => [1, 2, 3, 4].some((b) => Math.abs((q.per * b) / (B.per * a) - 1) < 1e-3)));
  check('the known planet\'s occultation: the dips at small ratios of its period are its residue, never listed, and the other planet still is',
    harm.length >= 1 && harm.every((q) => q.flag === 'residue' || q.flag === null) && harm.some((q) => /occultation/.test(q.near_ratio || '')) && !listedDips(R).listed.some((q) => harm.includes(q)) && listedDips(R).listed.some((q) => Math.abs(q.per / C.per - 1) < 2e-3),
    `${harm.map((q) => `${q.per.toFixed(4)} d SNR ${q.snr.toFixed(1)} ${q.flag}`).join('; ')}; listed: ${listedDips(R).listed.map((q) => q.per.toFixed(3)).join(', ') || 'none'}`);
}

// ---- 3d. the Hill sphere of a known planet (no second planet stays there: not searched), and the long periods of a
// search over seasons years apart (drawn from the pair search's trains)
{
  // Jupiter: Hill radius 0.355 au at 5.203 au (q = 1/1047.3); the zone against Kepler's third law at a (1 ± R_H/a)
  const q = 1 / 1047.3, h = Math.cbrt(q / 3), z = hillPeriodZone(q), out = (1 + h) ** 1.5 - 1, inn = 1 - (1 - h) ** 1.5;
  check('Hill sphere: Jupiter\'s radius of 0.355 au, and the zone in period equal to Kepler\'s law at one Hill radius inside and outside within 6%',
    Math.abs(h * 5.203 - 0.355) < 0.002 && Math.abs(z / out - 1) < 0.06 && Math.abs(z / inn - 1) < 0.06, `R_H ${(h * 5.203).toFixed(3)} au; zone ±${(100 * z).toFixed(2)}% of the period (Kepler: +${(100 * out).toFixed(2)}%, −${(100 * inn).toFixed(2)}%)`);
  // Neptune in front of the Sun: 3.88 R⊕, depth 1263 ppm; its mass ratio 5.15e-5 (Chen & Kipping's mean planet of that radius is lighter)
  const qn = massRatioFromDepth((3.883 / 109.2) ** 2, 1, { rstar: 1, mstar: 1 });
  check('mass ratio from a depth: Neptune\'s within a factor 1.5 (Chen & Kipping 2017); a Jupiter-sized planet is given Jupiter\'s mass', qn > 5.15e-5 / 1.5 && qn < 5.15e-5 * 1.5 && Math.abs(massRatioFromDepth(0.0121, 1, { rstar: 1, mstar: 1 }) / 9.54e-4 - 1) < 0.01, `Neptune ${qn.toExponential(2)} (5.15e-5)`);
  const L = lightCurve(0), R = residualSearch({ t: L.t, f: L.f }, known(L.times), { pmin: 1, pmax: 12, rho: 1, limit_periods: [C.per], iterations: 0 }), zb = R.masked[0].hill, sp = R.spectrum;
  const zu = zb.unstable, hz = hillStableZone(zb.mass_ratio), inZ = sp.periods.map((p) => p > zu.lo && p < zu.hi), nIn = inZ.filter(Boolean).length, ex = sp.excluded.filter((z) => z.kind === 'unstable');
  check('beside the known planet (mass from its depth) the cleaned periodogram is empty inside its Hill sphere and keeps its values in the wider range that is not Hill-stable, which is listed for shading; a dip there is never a candidate; the second planet outside is kept',
    zb.from === 'depth' && zb.lo < B.per && zb.hi > B.per && zb.half > 0.03 && zb.half < 0.12 && zu.lo < zb.lo && zu.hi > zb.hi && Math.abs(zu.lo / (B.per * hz[0]) - 1) < 1e-4 && Math.abs(zu.hi / (B.per * hz[1]) - 1) < 1e-4 && nIn > 5 && sp.periods.every((p, i) => (p > zb.lo && p < zb.hi) === (sp.snr_clean[i] === null) || sp.coverage[i] < 0.5) && inZ.some((z, i) => z && sp.snr_clean[i] !== null) && ex.length === 1 && ex[0].lo === zu.lo && ex[0].hill[0] === zb.lo
      && !(C.per > zu.lo && C.per < zu.hi) && R.peaks.every((p) => !(p.per > zu.lo && p.per < zu.hi) || ['residue', 'unstable', 'alias', null].includes(p.flag)) && R.peaks.some((p) => Math.abs(p.per / C.per - 1) < 2e-3 && isProminent(p, R.floor_snr)),
    `q ${zb.mass_ratio} from the depth: Hill sphere ${zb.lo.toFixed(2)} to ${zb.hi.toFixed(2)} d, not Hill-stable ${zu.lo.toFixed(2)} to ${zu.hi.toFixed(2)} d (${nIn} of ${sp.periods.length} points)`);
  // two transits: one unbroken stretch of T days shows two for every phase up to T/2 and for (T − P)/P of them beyond
  const tt = Array.from({ length: 27 * 144 }, (_, i) => i / 144), Tn = tt[tt.length - 1], pp = [5, 13, 15, 18, 20, 26], cv = twoTransitCoverage(tt, pp, { phases: 200 }), an = pp.map((P) => Math.min(1, Math.max(0, (Tn - P) / P)));
  const lt = longestTestedPeriod(tt, { cap: 400 }), lt2 = longestTestedPeriod([...tt, ...tt.map((x) => x + 400)]), cov = sp.coverage, far = sp.excluded.filter((z) => z.kind === 'untested');
  check('two-transit coverage of one 27 d stretch equals (T − P)/P, the longest tested period (half the phases) is half the span for one stretch (the search needs two transits within it) and, with a second stretch 400 d later, a period that fits the gap, never beyond 2 T (a transit in a stretch for half the phases); the search stops there by default and every period it lists carries its coverage',
    cv.every((v, i) => Math.abs(v - an[i]) < 0.011) && Math.abs(lt / (Tn / 2) - 1) < 1e-9 && lt2 > Tn / 1.5 && lt2 <= 2 * Tn && cov.length === sp.periods.length && cov.every((v) => v >= 0 && v <= 1) && R.peaks.every((p) => p.coverage >= 0 && p.coverage <= 1) && far.every((z) => z.hi > z.lo),
    `coverage at ${pp.join(', ')} d: ${Array.from(cv, (v) => v.toFixed(2)).join(', ')} (${an.map((v) => v.toFixed(2)).join(', ')}); longest tested ${lt.toFixed(1)} d alone (span/2), ${lt2.toFixed(1)} d with a second stretch 400 d later (2 T = ${(2 * Tn).toFixed(1)})`);
  const T = longTrains({ periods: [10, 5, 1], trains: [[12, 5], [12.01, 7], [30, 6], [45, 9], [8, 9]] }, 40), filled = T.snr.filter((v) => v !== null);
  check('long periods of a figure: the best train per bin from the grid\'s end to pmax, empty bins null', T.periods.length === 200 && T.periods[0] < 40 && T.periods[0] > 39.5 && T.periods[199] > 10 && filled.length === 2 && filled.join() === '6,7', `${filled.length} bins filled of ${T.periods.length}`);
  // three seasons 400 d apart with a planet of 20 d (two transits in a season at most: found from pairs)
  const u = rng(11), D = { per: 20.3, t0: T0 + 4.2, rprs: 0.045 }, md = model(D), t = [], f = [];
  for (const start of [0, 400, 800]) for (let x = T0 + start; x < T0 + start + 27; x += CAD) { const e = Math.round((x - D.t0) / D.per); t.push(x); f.push(md(x - (D.t0 + e * D.per)) + SIGMA * gauss(u)); }
  const R3 = residualSearch({ t, f }, [], { pmin: 1, pmax: 40, rho: 1, iterations: 0 }), s3 = R3.spectrum, d = R3.peaks.find((p) => p.from_pairs && [1, 2, 3, 0.5].some((k) => Math.abs(p.per / (D.per * k) - 1) < 0.01));
  check('seasons 400 d apart: the periodogram runs to pmax, from the pair search beyond half a season, and a 20.3 d planet is found there as a dip from pairs, prominent while its SNR without the strongest transit holds 7.1',
    s3.trains_above > 12 && s3.trains_above < 14 && s3.periods[0] > 39 && s3.periods[0] <= 40 && s3.snr.length === s3.periods.length && !!d && isProminent(d, R3.floor_snr) && !isProminent({ ...d, snr_robust: 6 }, R3.floor_snr), `grid to ${s3.trains_above.toFixed(1)} d, figure to ${s3.periods[0].toFixed(1)} d; dip at ${d ? d.per.toFixed(3) : '—'} d, SNR ${d ? d.snr.toFixed(1) : '—'}, SDE ${d ? d.sde.toFixed(1) : '—'}, ${d ? d.transits : 0} transits`);
  // the same three seasons as three parts: the dip is isolated (its SNR over the level near its period), and its fold
  // says what each part adds (transits counted here from the injected ephemeris; the depth of each part's bins)
  const cut = (a) => { const i = t.findIndex((x) => x >= T0 + a), j = t.findIndex((x) => x >= T0 + a + 27); return { sector: a / 400 + 1, t: t.slice(i, j < 0 ? undefined : j), f: f.slice(i, j < 0 ? undefined : j) }; };
  const R4 = residualSearch({ parts: [cut(0), cut(400), cut(800)] }, [], { pmin: 1, pmax: 40, rho: 1, flatten: false }), d4 = R4.peaks.find((p) => Math.abs(p.per / D.per - 1) < 0.01), sec = d4 && d4.fold && d4.fold.sectors;
  const nTr = (a) => { let n = 0; for (let e = -5; e < 60; e++) { const tc = D.t0 + e * D.per; if (tc > T0 + a && tc < T0 + a + 27 - CAD) n++; } return n; }, depthOf = (q) => 1 - q.flux[q.hours.reduce((b, h, i) => (Math.abs(h) < Math.abs(q.hours[b]) ? i : b), 0)];
  const weak = R4.peaks.filter((p) => p !== d4 && !isIsolated(p, R4.floor_snr) && !isProminent(p, R4.floor_snr));
  check('a dip is isolated when its SNR is 2 or more above the level near its period (taken with the strongest dip out); only listed dips carry a fold, and the fold gives each part of the light curve apart with its number of transits and the injected depth',
    !!d4 && d4.isolation >= 2 && Math.abs(d4.isolation - (d4.snr - d4.floor_snr)) < 0.011 && isIsolated(d4, R4.floor_snr) && !isIsolated({ snr: 7.9, floor_snr: 6 }) && isIsolated({ snr: 8, floor_snr: 6 }) && isIsolated({ snr: 8 }, 6) && !isIsolated({ snr: 8 }, 6.1) && !isIsolated(null) && weak.every((p) => p.fold === null)
      && !!sec && sec.every((q) => q.transits === nTr((q.sector - 1) * 400)) && sec.reduce((a, q) => a + q.transits, 0) === d4.transits && sec.every((q) => Math.abs(depthOf(q) / D.rprs ** 2 - 1) < 0.35),
    d4 && sec ? `isolation ${d4.isolation} (SNR ${d4.snr.toFixed(1)} above ${d4.floor_snr ? d4.floor_snr.toFixed(1) : R4.floor_snr.toFixed(1)}); parts ${sec.map((q) => `S${q.sector}: ${q.transits} transits, ${(depthOf(q) * 1e6).toFixed(0)} ppm`).join('; ')} (injected ${(D.rprs ** 2 * 1e6).toFixed(0)} ppm); ${weak.length} weaker dips without a fold` : 'no dip');
  // the null test: the same light curve upside down holds no transit, so its strongest dip is what the noise gives;
  // the injected planet stands far above it, and the planet itself is not found in the inverted search
  const R5 = residualSearch({ parts: [cut(0), cut(400), cut(800)] }, [], { pmin: 1, pmax: 40, rho: 1, flatten: false, null_test: true }), d5 = R5.peaks.find((p) => Math.abs(p.per / D.per - 1) < 0.01), N5 = R5.null;
  const R6 = residualSearch({ parts: [cut(0), cut(400), cut(800)] }, [], { pmin: 1, pmax: 40, rho: 1, flatten: false, invert: true }), top6 = Math.max(...R6.peaks.map((p) => p.snr)), L5 = listedDips(R5);
  const fake = { floor_snr: 5, null: { grid: 5.7, pairs: 7.9 }, peaks: [{ per: 95.8, snr: 8.5, clean: { snr: 8.5 }, isolation: 3.1, from_pairs: true, flag: 'candidate', transits: 2 }, { per: 12, snr: 8, clean: { snr: 8 }, isolation: 2.5, flag: 'candidate', transits: 9 }, { per: 30, snr: 6, clean: { snr: 6 }, isolation: 0.5, flag: 'candidate', transits: 4 }] }, Lf = listedDips(fake);
  check('the null test (the light curve upside down): no dip of the inverted search reaches the planet\'s SNR, the planet is 2 or more above the null and listed, and a dip is compared with the null of its own kind (a pair of events 0.6 above the null\'s pairs is set aside, a dip on the grid 2.3 above the null\'s grid is listed)',
    !!N5 && N5.method === 'inverted light curve' && Math.max(N5.grid || 0, N5.pairs || 0) === +top6.toFixed(2) && top6 < 0.75 * d5.snr && R6.peaks.every((p) => Math.abs(p.per / D.per - 1) > 0.01 || p.snr < 5) && d5.null_excess >= 2 && L5.listed.includes(d5)
      && aboveNull({ clean: { snr: 9.9 }, from_pairs: true }, { pairs: 7.9, grid: 5 }) && !aboveNull({ clean: { snr: 9.8 }, from_pairs: true }, { pairs: 7.9, grid: 5 }) && aboveNull({ snr: 7 }, { pairs: 7.9, grid: 5 }) && aboveNull({ snr: 3 }, null) && aboveNull({ clean: { snr: 9 }, from_pairs: true }, { pairs: null, grid: 7 })
      && Lf.listed.length === 1 && Lf.listed[0].per === 12 && Lf.matched.length === 1 && Lf.matched[0].per === 95.8 && Lf.strongest.per === 95.8,
    `planet SNR ${d5.snr.toFixed(1)}; inverted light curve: strongest dip ${top6.toFixed(1)} (grid ${N5.grid}, pairs ${N5.pairs}); the planet ${d5.null_excess} above`);
  // two single dips 803.6 d apart and nothing else: a train passes through both at every period Δt/n. After the
  // strongest is subtracted (the anti-aliased analysis) the others hold nothing, are aliases, and are not listed
  const u7 = rng(23), tA = T0 + 10.3, tB = T0 + 813.9, m35 = makeTransit({ rprs: 0.05, per: 35, tmid: 0, ars: aRstar(35, 1), inc: 90, ecc: 0, omega: 90, ldLaw: 'quadratic', ld: [0.4, 0.2] }), m7 = (x) => (Math.abs(x) < 1 ? m35(x) : 1), t7 = [], f7 = [];
  for (const start of [0, 400, 800]) for (let x = T0 + start; x < T0 + start + 27; x += CAD) { t7.push(x); f7.push(m7(x - tA) * m7(x - tB) + SIGMA * gauss(u7)); }
  const R7 = residualSearch({ t: t7, f: f7 }, [], { pmin: 1, pmax: 40, rho: 1, peaks: 10 }), dt = tB - tA, onPair = R7.peaks.filter((p) => { const n = dt / p.per; return Math.abs(n - Math.round(n)) < 0.02 && p.snr > 15; });
  const own = onPair.filter((p) => !p.same_events_as), rest = onPair.filter((p) => p.same_events_as), L7 = listedDips(R7);
  check('two single dips: the trains at Δt/n are one dip and its aliases. The subtracted dip keeps its values and names the other periods, the others have nothing left on the light curve without it (clean), are flagged alias and are not listed',
    onPair.length >= 3 && own.length === 1 && own[0].clean.snr === +own[0].snr.toFixed(2) && own[0].same_events.length === rest.length && rest.every((p) => p.clean.snr < 1.5 && p.clean.transits === 0 && p.flag === 'alias' && p.isolation < 0 && Math.abs(p.same_events_as / own[0].per - 1) < 1e-9 && own[0].same_events.includes(+p.per.toFixed(4)))
      && L7.listed.filter((p) => onPair.includes(p)).length === 1 && L7.listed.includes(own[0]),
    `Δt ${dt.toFixed(1)} d: ${onPair.length} trains at Δt/n (${onPair.map((p) => `${p.per.toFixed(2)} d SNR ${p.snr.toFixed(0)}`).join(', ')}); kept ${own.map((p) => p.per.toFixed(2)).join()} d, the others' SNR after its subtraction ${rest.map((p) => p.clean.snr).join(', ')}`);
}

const msResidual = Date.now() - t0ms;

// ---- 4. velocity amplitudes: textbook values ----------------------------------------------------------------------------
{
  const kJ = rvSemiAmplitude(1, 1, 4332.59), kE = rvSemiAmplitude(1 / 317.83, 1, 365.25);
  check('K of Jupiter about the Sun is 12.5 m/s within 1%', Math.abs(kJ / 12.5 - 1) < 0.01, `${kJ.toFixed(3)} m/s`);
  check('K of the Earth is 0.0894 m/s within 1%', Math.abs(kE / 0.0894 - 1) < 0.01, `${kE.toFixed(5)} m/s`);
  check('K scales as sin i and 1/√(1 − e²)', Math.abs(rvSemiAmplitude(1, 1, 4332.59, { inc: 30 }) / kJ - 0.5) < 1e-12 && Math.abs(rvSemiAmplitude(1, 1, 4332.59, { ecc: 0.6 }) / kJ - 1.25) < 1e-12);
  check('mass from radius: Earth at 1 R⊕, 2.7 × 2^1.3 M⊕ at 2 R⊕; radius from depth: 1 R⊕ on the Sun is 84 ppm', massFromRadius(1) === 1 && Math.abs(massFromRadius(2) - 2.7 * 2 ** 1.3) < 1e-12 && Math.abs(radiusFromDepth((1 / 109.2) ** 2, 1) - 1) < 1e-12, `${massFromRadius(2).toFixed(2)} M⊕`);
}

// ---- 5. simulated timing variations equal those of nbody() called here ------------------------------------------------
{
  const star = { mstar: 1, rstar: 1 }, planets = [
    { name: 'Sys b', per: 10, tmid: 2459001, ecc: 0.02, omega: 90, inc: 90, mplanet: 0.1, transiting: true },
    { name: 'Sys c', per: 20.4, tmid: 2459004, ecc: 0.03, omega: 40, inc: 90, mplanet: 0.3, transiting: false }];
  const tEnd = 2459001 + 600;
  const sim = nbody({ ...star, planets: planets.map((p) => ({ per: p.per, tmid: p.tmid, ecc: p.ecc, omega: p.omega, inc: p.inc, mplanet: p.mplanet })) }, { tEnd: tEnd + planets[0].per, transits: true });
  const tr = sim.transits[0], T = Array.from(tr.t.subarray(0, tr.n));
  // a straight line by least squares, here
  const fit = (y) => { const n = y.length; let sx = 0, sy = 0, sxx = 0, sxy = 0; y.forEach((v, i) => { sx += i; sy += v - y[0]; sxx += i * i; sxy += i * (v - y[0]); }); const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n; return { per: b, oc: y.map((v, i) => (v - y[0] - a - b * i) * 1440) }; };
  const F = fit(T), amp = 0.5 * (Math.max(...F.oc) - Math.min(...F.oc));
  // "measured" times: the simulated ones from the 20th on (the span of the measured times is where the second amplitude is taken)
  const meas = T.slice(20), Fm = fit(meas), last = meas[meas.length - 1];
  const timing = { 'Sys b': { oc: meas.map((t, i) => ({ t, oc_min: Fm.oc[i], err_min: 0.5 })), ephemeris: { per: Fm.per, t0: meas[0] } } };
  // the integration ends one period after the last measured time
  const sim2 = nbody({ ...star, planets: planets.map((p) => ({ per: p.per, tmid: p.tmid, ecc: p.ecc, omega: p.omega, inc: p.inc, mplanet: p.mplanet })) }, { tEnd: last + planets[0].per, transits: true });
  const T2 = Array.from(sim2.transits[0].t.subarray(0, sim2.transits[0].n)), F2 = fit(T2), amp2 = 0.5 * (Math.max(...F2.oc) - Math.min(...F2.oc));
  const inSpan = T2.filter((x) => x > meas[0] - planets[0].per), F3 = fit(inSpan), amp3 = 0.5 * (Math.max(...F3.oc) - Math.min(...F3.oc));
  const D = systemDynamics({ star, planets, timing }), r = D.ttv[0];
  check('one entry per transiting planet with times; the non-transiting one has none', D.ttv.length === 1 && r.planet === 'Sys b' && r.status === 'ok');
  check('simulated half-amplitude equals that of nbody() transit times fitted here (0.01 min)', r && Math.abs(r.simulated.half_amplitude_min - amp2) < 0.011 && Math.abs(r.simulated.half_amplitude_in_tess_span_min - amp3) < 0.011 && r.simulated.transits === T2.length, r ? `±${r.simulated.half_amplitude_min} min against ±${amp2.toFixed(3)}; over the measured span ±${r.simulated.half_amplitude_in_tess_span_min} against ±${amp3.toFixed(3)}; ${r.simulated.transits} transits (a first integration to ${tEnd - 2459001} d gave ±${amp.toFixed(2)})` : '');
  check('measured half-amplitude and mean period are those given', r && Math.abs(r.measured.half_amplitude_min - 0.5 * (Math.max(...Fm.oc) - Math.min(...Fm.oc))) < 0.011 && r.measured.mean_period === Fm.per && r.measured.n === meas.length && Math.abs(r.simulated.mean_period - F2.per) < 1e-6, r ? `±${r.measured.half_amplitude_min} min, P ${r.measured.mean_period.toFixed(6)} d; simulated mean period ${r.simulated.mean_period}` : '');
  check('amplitude is minutes, not seconds: a 0.3 MJ companion near 2:1 moves a 10-d planet by over a minute', amp2 > 1, `±${amp2.toFixed(2)} min`);
  check('the catalogued pair is not reported unstable', D.stability && D.stability.known.stable !== false && D.stability.known.pairs.length === 1 && Math.abs(D.stability.known.pairs[0].ratio - 2.04) < 1e-9, D.stability ? `stable: ${D.stability.known.stable}; ${D.stability.known.pairs[0].delta_hill} Hill radii` : '');
}

// ---- 6. a planet next to a giant is unstable; one far inside is not -----------------------------------------------------
// (the candidate starts 9° from the giant: started 50° ahead, near the giant's L4 point, the same period survives the
// 2000 orbits as a co-orbital and the verdict is null, undecided)
{
  const star = { mstar: 1, rstar: 1 }, giant = [{ name: 'G b', per: 20, tmid: 2459000, ecc: 0, omega: 90, inc: 90, mplanet: 1, transiting: true }];
  const D = systemDynamics({ star, planets: giant, candidates: [{ per: 21, t0: 2459000.5, depth: 4e-4, snr: 5 }, { per: 4, t0: 2459001, depth: 4e-4, snr: 5 }, { per: 4 }] }), [a, b, c] = D.stability.candidates;
  check('a candidate at 1.05 × a giant planet\'s period is reported not stable', a.stable === false, `${a.min_delta_hill} Hill radii; ${a.findings[0] || ''}`);
  check('a candidate at 0.2 × its period is not reported unstable', b.stable !== false, `stable: ${b.stable}, ${b.min_delta_hill} Hill radii, MEGNO ${b.megno == null ? '-' : b.megno.toFixed(2)}`);
  const rE = Math.sqrt(4e-4) * 109.2, mE = 2.7 * rE ** 1.3, K = 28.4329 * (mE / 317.83) * (4 / 365.25) ** (-1 / 3);
  check('its radius, assumed mass and K follow from the depth', Math.abs(b.radius_earth - rE) < 0.006 && Math.abs(b.mass_earth_assumed - mE) < 0.06 && Math.abs(b.k_ms - K) < 0.006, `${b.radius_earth} R⊕, ${b.mass_earth_assumed} M⊕, K ${b.k_ms} m/s`);
  check('a candidate without a depth is given 1 M⊕ and no radius', c.radius_earth === null && c.mass_earth_assumed === 1 && c.snr === null && c.stable !== false);
  // Hill stability (hillStableZone, Gladman 1993) against the integration: inside the zone of a Jupiter at 20 d a planet is lost, outside it is not
  const hz = hillStableZone(9.546e-4), inside = [15.5, 17.5, 23.5, 26], outside = [9, 12, 31, 36];
  const Z = systemDynamics({ star, planets: giant, candidates: [...inside, ...outside].map((per) => ({ per, t0: 2459000.5, depth: 4e-4, snr: 5 })) }).stability.candidates;
  check('Hill stability beside a Jupiter at 20 d: planets at four periods inside the zone are lost in the integration, at four outside none is', hz[0] * 20 < 15.5 && hz[1] * 20 > 26 && hz[0] * 20 > 12 && hz[1] * 20 < 31 && Z.slice(0, 4).every((z) => z.stable === false) && Z.slice(4).every((z) => z.stable !== false),
    `zone ${(hz[0] * 20).toFixed(1)} to ${(hz[1] * 20).toFixed(1)} d; inside ${Z.slice(0, 4).map((z, i) => `${inside[i]} d ${z.stable === false ? 'unstable' : z.stable}`).join(', ')}; outside ${Z.slice(4).map((z, i) => `${outside[i]} d ${z.stable === false ? 'unstable' : z.stable === true ? 'stable' : 'undecided'}${z.megno != null ? ` (MEGNO ${z.megno.toFixed(2)})` : ''}`).join(', ')}`);
  check('a single planet has no timing comparison; no planet with a mass, no stability', D.ttv.length === 0 && systemDynamics({ star, planets: [{ name: 'x', per: 3, tmid: 1, transiting: true }] }).stability === null);
}

// ---- 7. where timing says a companion could be, read off the residual search (companionWindows) ------------------------
// every expected number is worked out here from the definitions: logarithms by hand, Kepler's law in SI units
{
  const periods = [], snr = [], cleaned = []; for (let i = 0; i < 400; i++) { const p = 0.5 * (24 ** (i / 399)); periods.push(p); snr.push(3 + (Math.abs(p - 11) < 0.05 ? 9 : 0)); cleaned.push(Math.abs(p - 9.5) < 0.5 ? null : 3 + (Math.abs(p - 8.6) < 0.03 ? 2.4 : 0)); }
  const top = periods.reduce((a, p, i) => (Math.abs(p - 8.6) < 0.03 && (a === null || Math.abs(p - 8.6) < Math.abs(a - 8.6)) ? p : a), null);
  const R = { pmin: 0.5, pmax: 12, floor_snr: 5.0, spectrum: { periods, snr, snr_clean: cleaned, excluded: [{ kind: 'hill', lo: 9, hi: 10 }, { kind: 'untested', lo: 9.5, hi: 10 }] },
    limits: [{ per: 5, depth_7_1: 100e-6 }, { per: 20, depth_7_1: 300e-6 }], peaks: [{ per: 8.6, snr: 5.4, depth: 2.1e-4, flag: 'threshold' }, { per: 3, snr: 9, depth: 1e-4 }] };
  const W = companionWindows([{ period_days: [8, 16], mass_mearth: [5, 20] }, { period_days: [14, 30] }, { period_days: [3, 3] }], R, { rstar: 0.8, b: 0.3, per: 5 }), w = W[0];
  const share = (Math.log(12 / 8) - Math.log(10 / 9)) / Math.log(2);
  check('the share of a group\'s periods the search tested: its overlap with the search less what is left out, in log period (overlapping ranges taken off once)', W.length === 2 && Math.abs(w.searched - share) < 6e-4 && W[1].searched === 0 && W[1].peak === null && W[1].depth_limit_ppm === null, `${w.searched} (by hand ${share.toFixed(4)})`);
  check('the peak is the highest of the cleaned periodogram inside the range (not the uncleaned value at 11 d, not the bins left out), judged against the strongest dip of the upside-down light curve, else the threshold', w.peak && Math.abs(w.peak.per - top) < 1e-9 && w.peak.snr === 5.4 && w.above_noise === false && w.noise_snr === 7.1 && companionWindows([{ period_days: [8, 16] }], { ...R, null: { dips: [{ snr: 4.9 }, { snr: 5.2 }] } })[0].above_noise === true && w.listed.length === 1 && w.listed[0].per === 8.6 && w.listed[0].depth_ppm === 210, `SNR ${w.peak.snr} at ${w.peak.per.toFixed(2)} d; noise ${w.noise_snr} without a null test, 5.2 with one`);
  // the limit at the middle of the tested range, sqrt(8 × 12) d, on the line between the two limits in log period; the radius in km
  const mid = Math.sqrt(96), dl = 100e-6 + (Math.log(mid / 5) / Math.log(4)) * 200e-6, rE = (Math.sqrt(dl) * 0.8 * 695700) / 6371.0;
  check('the depth limit is interpolated in log period and gives a radius around this star (R☉ and R⊕ in km)', Math.abs(w.depth_limit_ppm - dl * 1e6) < 0.6 && Math.abs(w.radius_limit_rearth / rE - 1) < 4e-3 && Math.abs(w.limit_at_days - mid) < 5e-3, `${w.depth_limit_ppm} ppm at ${w.limit_at_days} d: ${w.radius_limit_rearth} R⊕ (by hand ${rE.toFixed(3)})`);
  // b of a coplanar companion from Kepler's law in SI: a = (G M P² / 4π²)^(1/3), b = a cos i / R★, with cos i set by the inner planet's b
  const G = 6.6743e-11, Ms = 1.98841e30 * 0.9, Rs = 0.8 * 6.957e8, aOf = (P) => ((G * Ms * (P * 86400) ** 2) / (4 * Math.PI ** 2)) ** (1 / 3), cosi = (0.3 * Rs) / aOf(5), bAt = (P) => (aOf(P) * cosi) / Rs;
  check('a coplanar companion\'s impact parameter follows Kepler\'s law; whether it transits is read from it', Math.abs(w.b_coplanar[0] - bAt(8)) < 6e-4 && Math.abs(w.b_coplanar[1] - bAt(16)) < 6e-4 && w.transits_if_coplanar === 'yes'
    && companionWindows([{ period_days: [8, 16] }], R, { b: 0.7, per: 5 })[0].transits_if_coplanar === 'part of the range' && companionWindows([{ period_days: [8, 16] }], R, { b: 0.9, per: 5 })[0].transits_if_coplanar === 'no', `b ${w.b_coplanar.join(' to ')} (SI: ${bAt(8).toFixed(3)} to ${bAt(16).toFixed(3)})`);
  check('no spectrum, no rows; no impact parameter, no statement on transiting', companionWindows([{ period_days: [8, 16] }], {}).length === 0 && companionWindows([{ period_days: [8, 16] }], R)[0].transits_if_coplanar === null && companionWindows([{ period_days: [8, 16] }], R)[0].radius_limit_rearth === null);
}

console.log(`${ok ? 'all passed' : 'FAILED'} (${((Date.now() - t0ms) / 1000).toFixed(0)} s; the residual searches ${(msResidual / 1000).toFixed(0)} s)`);
// ---- a star's variability near half a known planet's period keeps its flag (it was renamed 'alias', which lists show) ----
{
  const g = rng(5), n = () => Math.sqrt(-2 * Math.log(g() || 1e-12)) * Math.cos(2 * Math.PI * g()), per = 2.8, Pv = 0.5 * per * 1.007;
  const t = Float64Array.from({ length: 17000 }, (_, i) => (i * 10) / 1440), f = Float64Array.from(t, (x) => { const q = x - 1 - Math.round((x - 1) / per) * per; return 1 + 4e-4 * n() + 0.8e-4 * Math.sin((2 * Math.PI * x) / Pv) - (Math.abs(q) < 0.05 ? 5e-3 : 0); });
  const R = residualSearch({ t, f }, [{ name: 'X b', period: per, t0: 1, duration_hours: 2.4 }], { pmin: 1, pmax: 6, rho: 1, flatten: false }), d = R.peaks.filter((p) => /^1\/2 of/.test(p.near_ratio || ''));
  check('variability near half a known planet\'s period stays flagged variability and is not listed', d.length > 0 && d.every((p) => p.flag === 'variability') && listedDips(R).listed.every((p) => !d.includes(p)), d.map((p) => `P ${p.per.toFixed(3)} d SNR ${p.snr.toFixed(1)} ${p.flag}`).join('; '));
  // the report of a system reads stored dips by the same rule as its page
  const S = { host: 'X', tic: 1, planets: [], followup: { residual: { rho: 0.9, floor_snr: 3, masked: [], peaks: [{ per: 0.81, t0: 1, dur: 9.4 / 24, depth: 1e-4, snr: 20, snr_robust: 18, transits: 90, flag: 'threshold' }, { per: 5, t0: 1, dur: 3 / 24, depth: 1e-4, snr: 9, snr_robust: 8, transits: 12, flag: 'threshold' }] } } };
  const text = JSON.stringify(systemFacts(S));
  check('the report leaves out a stored dip longer than any transit of the star, and keeps the other', /1 dip at the threshold/.test(text) && !/0\.81 d/.test(text) && /at 5 d/.test(text));
}
process.exit(ok ? 0 : 1);
