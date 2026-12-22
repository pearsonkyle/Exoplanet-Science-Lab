// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A shallow planet with timing variations of hours, found sector by sector (src/core/shallow.js).
// Reference: injected transits with known mid-times. A planet of 180 ppm at 2.2 d whose transits wander by ±5 h with
// a period of 140 d (TOI-1408 c's size of effect) in eight TESS-like sectors of white noise, two seasons 700 d apart;
// the same planet keeping its period; and the same noise with no planet. The treatment (sector by sector, one period,
// or none) must follow from the data: shallowMode.
import { makeTransit } from '../src/core/transit.js';
import { rng } from '../src/core/lcprep.js';
import { prepareSearch, fitAt } from '../src/core/transitsearch.js';
import { localEphemerides, stitchEphemeris, localTransits, stackedProduct, foldedEphemeris, shallowMode, linearRows } from '../src/core/shallow.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

const P = { per: 2.2, t0: 2459000.4, rprs: 0.0134, ars: 5.3, inc: 84, ecc: 0, omega: 90, ld: [0.38, 0.15], ldLaw: 'quadratic' }, AMP = 5 / 24, PTTV = 140, SIG = 570e-6, CAD = 120 / 86400;
const ttv = (tc, amp = AMP) => amp * Math.sin((2 * Math.PI * (tc - P.t0)) / PTTV);
const starts = [0, 27.4, 54.8, 82.2, 700, 727.4, 754.8, 782.2].map((d) => 2459000 + d), ranges = starts.map((a, i) => ({ sector: i + 1, a, b: a + 26.5 }));
function star(seed, planet, amp = AMP, extra = null) {
  const R = rng(seed), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R()), t = [], f = [], truth = [];
  if (planet) for (let E = -5; E < 380; E++) { const lin = P.t0 + E * P.per, tc = lin + ttv(lin, amp); if (ranges.some((r) => tc > r.a && tc < r.b)) truth.push({ E, tc, m: makeTransit({ ...P, tmid: tc }) }); }
  for (const r of ranges) for (let x = r.a; x < r.b; x += CAD) { if (Math.abs(x - r.a - 13.2) < 0.5) continue;   // the gap in the middle of a sector
    let v = 1; for (const q of truth) if (Math.abs(x - q.tc) < 0.15) v *= q.m(x); if (extra) v *= extra(x); t.push(x); f.push(v + SIG * g()); }
  return { L: prepareSearch(Float64Array.from(t), Float64Array.from(f)), truth };
}
const depthTrue = (() => { const m = makeTransit({ ...P, tmid: 0 }); return 1 - m(0); })(), dur = 2.3 / 24;

const A = star(11, true), t0 = Date.now(), loc = localEphemerides(A.L, ranges, { per: 2.21, width: 0.035, dur });
console.log(`     ${A.L.t.length} points, ${A.truth.length} transits of ${(depthTrue * 1e6).toFixed(0)} ppm injected; the search took ${((Date.now() - t0) / 1000).toFixed(0)} s`);
for (const r of loc.rows) console.log(`     sector ${r.sector}: P ${r.per.toFixed(4)} d, ${(r.depth * 1e6).toFixed(0)} ± ${(r.err * 1e6).toFixed(0)} ppm, SNR ${r.snr.toFixed(1)}, control ${r.control_snr.toFixed(1)}`);
check('every sector gives a row, most above the control search', loc.rows.length === 8 && loc.detected >= 6, `${loc.detected} of 8 above the control's largest (${loc.threshold.toFixed(1)}); control median ${loc.control.median.toFixed(1)}`);
// each sector's mid-time against the injected transit nearest to it, and its local period against the local spacing of the injected transits
const dt = loc.rows.map((r) => { const q = A.truth.reduce((a, b) => (Math.abs(b.tc - r.tc) < Math.abs(a.tc - r.tc) ? b : a)); return (r.tc - q.tc) * 1440; });
const dP = loc.rows.map((r) => { const ins = A.truth.filter((q) => q.tc > r.a && q.tc < r.b), n = ins.length, pl = (ins[n - 1].tc - ins[0].tc) / (ins[n - 1].E - ins[0].E); return r.per - pl; });
check('the sectors\' mid-times are the injected ones within 45 min (the variations curve inside a sector)', dt.every((v) => Math.abs(v) < 45), `departures ${dt.map((v) => v.toFixed(0)).join(', ')} min; quoted errors ${loc.rows.map((r) => (r.tc_err * 1440).toFixed(0)).join(', ')} min`);
check('the local periods follow the injected spacing within 0.004 d', dP.every((v) => Math.abs(v) < 0.004), `departures ${dP.map((v) => v.toFixed(4)).join(', ')} d; local periods ${Math.min(...loc.rows.map((r) => r.per)).toFixed(3)} to ${Math.max(...loc.rows.map((r) => r.per)).toFixed(3)} d`);
// the depth: biased high, because the alignment is chosen on the same data
const ratio = loc.rows.reduce((a, r) => a + r.depth, 0) / loc.rows.length / depthTrue;
check('the mean depth of the sectors is the injected one, biased high by less than half', ratio > 0.9 && ratio < 1.5, `recovered over injected ${ratio.toFixed(2)}`);

// ---- one ephemeris through the sectors: the cycle count across 700 d, the period, the sinusoid ----
const eph = stitchEphemeris(loc.rows, { ttv_period: PTTV, all: true });
const Etrue = loc.rows.map((r) => A.truth.reduce((a, b) => (Math.abs(b.tc - r.tc) < Math.abs(a.tc - r.tc) ? b : a)).E), dE = eph.rows.map((r, i) => r.epoch - eph.rows[0].epoch - (Etrue[i] - Etrue[0]));
check('the cycle count across the gap is the injected one', dE.every((v) => v === 0), `epochs ${eph.rows.map((r) => r.epoch).join(', ')}; the next-best count leaves ${eph.alternatives[0] ? eph.alternatives[0].rms_min.toFixed(0) : '-'} min against ${eph.rms_min.toFixed(0)} min`);
check('the mean period is the injected one within 3σ (and 2e-4 d)', Math.abs(eph.per - P.per) < Math.max(3 * eph.per_err, 1e-5) && Math.abs(eph.per - P.per) < 2e-4, `${eph.per.toFixed(6)} ± ${eph.per_err.toFixed(6)} d against ${P.per}`);
check('the sinusoid\'s half-amplitude is the injected one within 20%', Math.abs(eph.ttv.amp_min / (AMP * 1440) - 1) < 0.2, `${eph.ttv.amp_min.toFixed(0)} min against ${(AMP * 1440).toFixed(0)} min; scatter about it ${eph.rms_min.toFixed(0)} min`);
// (not a check: a line alone need not find the count when the variations are hours; the neighbour's O − C period is what settles it)
const noSin = stitchEphemeris(loc.rows, { all: true });
console.log(`     without the sinusoid: scatter ${noSin.rms_min.toFixed(0)} min about a line, cycle count ${noSin.rows.every((r, i) => r.epoch - noSin.rows[0].epoch === Etrue[i] - Etrue[0]) ? 'right' : 'wrong'}, period ${noSin.per.toFixed(5)} d`);

// ---- every transit at its local time: once each, and near the injected one ----
const list = localTransits(loc.rows, A.L.t[0], A.L.t[A.L.t.length - 1]).filter((x) => ranges.some((r) => x.tc > r.a && x.tc < r.b)), near = list.map((x) => Math.min(...A.truth.map((q) => Math.abs(q.tc - x.tc))) * 1440);
const gaps = list.slice(1).map((x, i) => x.tc - list[i].tc).filter((g) => g < 5);
check('the transit list holds each transit in the data once', Math.abs(list.length - A.truth.length) <= 2 && Math.min(...gaps) > 0.8 * P.per, `${list.length} listed, ${A.truth.length} injected; smallest spacing ${Math.min(...gaps).toFixed(2)} d`);
check('nine in ten listed transits are within 60 min of an injected one', near.filter((v) => v < 60).length >= 0.9 * list.length, `median ${med(near).toFixed(0)} min, largest ${Math.max(...near).toFixed(0)} min`);
// stacked at the local times the transit is deeper than folded at the mean period (the reason for all this)
const stackDepth = (() => { let gg = 0, gy = 0; for (const r of loc.rows) { gg += 1 / (r.err * r.err); gy += r.depth / (r.err * r.err); } return gy / gg; })(), flat = fitAt(A.L, eph.per, eph.t0, dur);
check('folded at the mean period the transit is smeared away; at the local times it is not', flat.depth < 0.5 * depthTrue && stackDepth > 0.9 * depthTrue, `${(flat.depth * 1e6).toFixed(0)} ppm at one period (SNR ${flat.snr.toFixed(1)}), ${(stackDepth * 1e6).toFixed(0)} ppm at the local times, ${(depthTrue * 1e6).toFixed(0)} ppm injected`);
// the product for the global fit: one window per transit, the shifts as the departures from the line
const SP = stackedProduct(A.L, loc.rows, eph, { dur, planet: 'X c' }), sh = [...SP.shifts.values()].map((v) => Math.abs(v) * 1440);
check('the stacked product has a window per transit and shifts of the size of the variations', Math.abs(SP.transits - A.truth.length) <= 4 && SP.product.windows.length === SP.product.times.length && Math.max(...sh) < 1.4 * AMP * 1440 && Math.max(...sh) > 0.6 * AMP * 1440, `${SP.transits} windows; largest shift ${Math.max(...sh).toFixed(0)} min`);

// ---- no planet: what the search gives on noise ----
const N = star(12, false), locN = localEphemerides(N.L, ranges, { per: 2.21, width: 0.035, dur }), sN = locN.rows.map((r) => r.snr), sA = loc.rows.map((r) => r.snr);
check('with no planet the rows are no stronger than the control rows; with it they are well above', med(sN) < locN.control.median + 1 && med(sA) > loc.control.median + 1.5, `no planet: median SNR ${med(sN).toFixed(1)} (control ${locN.control.median.toFixed(1)}), ${locN.detected} of 8 above the control's largest; planet: median ${med(sA).toFixed(1)} (control ${loc.control.median.toFixed(1)})`);
const ephN = stitchEphemeris(locN.rows, { ttv_period: PTTV, all: true });
console.log(`     no planet: the stitched ephemeris leaves ${ephN ? ephN.rms_min.toFixed(0) : '-'} min of scatter (planet: ${eph.rms_min.toFixed(0)} min)`);


// ---- which treatment: the fold at one period against the sectors ----
const cat = { per: P.per + 2e-5, t0: P.t0 + 0.01, dur };   // a catalogue's ephemeris, a little off
const foldA = foldedEphemeris(A.L, cat), foldN = foldedEphemeris(N.L, cat);
const jointA = Math.sqrt(loc.rows.filter((r) => r.detected).reduce((x, r) => x + r.snr * r.snr, 0));
check('timing variations of hours: the fold is under half as deep as the sectors, and the sectors are taken', foldA.depth < 0.5 * depthTrue && shallowMode(loc, foldA) === 'sectors', `fold SNR ${foldA.snr.toFixed(1)} (other phases ${foldA.control.max.toFixed(1)}), ${(foldA.depth * 1e6).toFixed(0)} ppm; ${loc.detected} of 8 sectors, joint SNR ${jointA.toFixed(1)}`);
check('no planet: nothing is taken', !foldN.detected && shallowMode(locN, foldN) === 'none', `fold SNR ${foldN.snr.toFixed(1)} (other phases ${foldN.control.max.toFixed(1)}); ${locN.detected} of 8 sectors`);
// the same planet keeping its period: the fold finds it, with the injected period and mid-time inside its errors
const C = star(13, true, 0), foldC = foldedEphemeris(C.L, cat), locC = localEphemerides(C.L, ranges, { per: 2.21, width: 0.035, dur });
const tcTrue = P.t0 + Math.round((foldC.t0 - P.t0) / P.per) * P.per;
check('a planet that keeps its period: the fold is a detection and is taken', foldC.detected && shallowMode(locC, foldC) === 'folded', `fold SNR ${foldC.snr.toFixed(1)} (other phases ${foldC.control.max.toFixed(1)}); ${locC.detected} of 8 sectors, their joint SNR ${Math.sqrt(locC.rows.filter((r) => r.detected).reduce((a, r) => a + r.snr * r.snr, 0)).toFixed(1)}`);
check('its period and mid-time are the injected ones within 3σ', Math.abs(foldC.per - P.per) < 3 * foldC.per_err && Math.abs(foldC.t0 - tcTrue) < 3 * foldC.t0_err, `P ${foldC.per.toFixed(6)} ± ${foldC.per_err.toFixed(6)} d against ${P.per}; mid-time ${((foldC.t0 - tcTrue) * 1440).toFixed(1)} ± ${(foldC.t0_err * 1440).toFixed(1)} min off`);
check('its depth is the injected one within 3σ', Math.abs(foldC.depth - depthTrue) < 3 * foldC.err, `${(foldC.depth * 1e6).toFixed(0)} ± ${(foldC.err * 1e6).toFixed(0)} ppm against ${(depthTrue * 1e6).toFixed(0)} ppm`);
// the errors over ten noise realisations: the departures in units of the quoted error
{ const zP = [], zT = [], zD = [];
  for (let seed = 21; seed <= 30; seed++) { const X = star(seed, true, 0), F = foldedEphemeris(X.L, cat), tT = P.t0 + Math.round((F.t0 - P.t0) / P.per) * P.per; zP.push((F.per - P.per) / F.per_err); zT.push((F.t0 - tT) / F.t0_err); zD.push((F.depth - depthTrue) / F.err); }
  const rms = (a) => Math.sqrt(a.reduce((x, v) => x + v * v, 0) / a.length), mean = (a) => a.reduce((x, v) => x + v, 0) / a.length;
  check('over ten realisations the period and mid-time errors cover the departures (rms of the pulls under 1.5, none over 3.5)', rms(zP) < 1.5 && rms(zT) < 1.5 && [...zP, ...zT].every((z) => Math.abs(z) < 3.5), `rms pull: period ${rms(zP).toFixed(2)}, mid-time ${rms(zT).toFixed(2)}`);
  console.log(`     depth: mean pull ${mean(zD).toFixed(2)}, rms ${rms(zD).toFixed(2)} (the template is not the transit's shape: the fit that follows measures the depth)`); }
const lin = localTransits(linearRows(ranges, foldC), C.L.t[0], C.L.t[C.L.t.length - 1]).filter((x) => ranges.some((r) => x.tc > r.a && x.tc < r.b));
check('the transit list of a folded planet holds each transit once', Math.abs(lin.length - C.truth.length) <= 1 && lin.every((x) => Math.abs(x.tc - (P.t0 + Math.round((x.tc - P.t0) / P.per) * P.per)) * 1440 < 10) && lin.slice(1).every((x, i) => x.tc - lin[i].tc > 0.9 * P.per), `${lin.length} listed, ${C.truth.length} injected`);
// another body's transit, 3 mmag deep, on top of two of the planet's own: those two are set aside and the fold's
// depth stays the planet's
{ const hit = [C.truth[10].tc, C.truth[60].tc], E = star(13, true, 0, (x) => (hit.some((h) => Math.abs(x - h) < 0.08) ? 1 - 3e-3 : 1)), F = foldedEphemeris(E.L, cat);
  check('transits that another body deepens are set aside; the fold keeps the planet\'s depth and period', F.set_aside >= 2 && F.detected && Math.abs(F.depth - foldC.depth) < 2 * F.err && Math.abs(F.per - P.per) < 3 * F.per_err, `${F.set_aside} set aside; ${(F.depth * 1e6).toFixed(0)} ± ${(F.err * 1e6).toFixed(0)} ppm (without them ${(foldC.depth * 1e6).toFixed(0)} ppm)`); }
// something else dips in one sector (an eclipse 2 mmag deep every 1.9 d in sector 3): that sector's control is far
// above the others and is set aside, the other sectors keep their threshold
const D = star(11, true, AMP, (x) => (x > ranges[2].a && x < ranges[2].b && Math.abs(((x - ranges[2].a) % 1.9) - 0.95) < 0.06 ? 1 - 2e-3 : 1)), locD = localEphemerides(D.L, ranges, { per: 2.21, width: 0.035, dur });
check('a sector where something else dips is set aside and does not raise the threshold', locD.rows[2].contaminated && !locD.rows[2].detected && locD.control.outliers >= 1 && locD.threshold < loc.threshold + 1 && locD.detected >= loc.detected - 2, `threshold ${locD.threshold.toFixed(1)} (without the eclipse ${loc.threshold.toFixed(1)}); ${locD.detected} of 8 sectors above it; sector 3's control ${locD.rows[2].control_snr.toFixed(1)}`);

// a neighbour the subtraction cannot take out (one transit of a long-period planet, 2 mmag for 5 h in sector 3):
// with the residual search's mask (keep = 0 on those points) the sector is clean again and the fold is the clean star's
{
  const tDip = ranges[2].a + 6.31, dip = (x) => (Math.abs(x - tDip) < 2.5 / 24 ? 1 - 2e-3 : 1), K = star(13, true, 0, dip);
  const keep = Uint8Array.from(K.L.t, (x) => (Math.abs(x - tDip) < 3.5 / 24 ? 0 : 1)), nM = keep.reduce((n, v) => n + (v ? 0 : 1), 0);
  const locU = localEphemerides(K.L, ranges, { per: 2.21, width: 0.035, dur }), locK = localEphemerides(K.L, ranges, { per: 2.21, width: 0.035, dur, keep });
  check('one deep dip of a neighbour: its sector is set aside without the mask and clean with it', locU.rows[2].contaminated && !locK.rows[2].contaminated && Math.abs(locK.rows[2].control_snr - locC.rows[2].control_snr) < 1.5, `sector 3's control ${locU.rows[2].control_snr.toFixed(1)} without the mask, ${locK.rows[2].control_snr.toFixed(1)} with it (${nM} points masked), ${locC.rows[2].control_snr.toFixed(1)} with no dip`);
  const foldK = foldedEphemeris(K.L, { ...cat, keep });
  check('with the mask the fold is the clean star\'s', foldK.detected && Math.abs(foldK.snr - foldC.snr) < 1 && Math.abs(foldK.per - foldC.per) < foldC.per_err && Math.abs(foldK.depth - foldC.depth) < foldC.err, `SNR ${foldK.snr.toFixed(1)} against ${foldC.snr.toFixed(1)}; depth ${(foldK.depth * 1e6).toFixed(0)} against ${(foldC.depth * 1e6).toFixed(0)} ppm`);
  const SPk = stackedProduct(K.L, linearRows(ranges, foldK), foldK, { dur, planet: 'X c', keep }), inDip = SPk.product.windows.reduce((n, w) => n + Array.from(w.t).filter((x) => Math.abs(x - tDip) < 3.5 / 24).length, 0);
  check('the stacked windows hold none of the masked points', inDip === 0 && SPk.product.windows.length > 0, `${SPk.product.windows.length} windows`);
}

// long cadence (Kepler and K2, 29.4 min): a planet of 1.5 h duration has 3 points inside each transit. The stacked
// product keeps a window per transit and carries the cadence as its exposure (once: no window, or 120 s)
{
  const LC = 1765.5 / 86400, Q = { ...P, per: 3.1, ars: 12, inc: 89.5, rprs: 0.02 }, R = rng(5), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R()), t = [], f = [];
  const durL = 1.5 / 24, m = makeTransit({ ...Q, tmid: 0 });
  for (let x = 2459000; x < 2459090; x += LC) { const ph = x - Q.t0 - Math.round((x - Q.t0) / Q.per) * Q.per; t.push(x); f.push(m(ph) + 1e-4 * g()); }
  const L = prepareSearch(Float64Array.from(t), Float64Array.from(f)), eph = { t0: Q.t0, per: Q.per, t0_err: 1e-3, per_err: 1e-5 };
  const rngs = [{ sector: 1, a: t[0], b: t[t.length - 1] }], SPl = stackedProduct(L, linearRows(rngs, eph), eph, { dur: durL, planet: 'X b' }), n = Math.round(90 / Q.per);
  const ex = [...new Set(SPl.product.times.map((r) => r.exptime_s))];
  check('long cadence, 1.5 h transits: a window per transit, its exposure the cadence', Math.abs(SPl.transits - n) <= 1 && ex.length === 1 && Math.abs(ex[0] - 1765.5) < 1, `${SPl.transits} windows of ${n} transits; exposure ${ex.join(', ')} s`);
}

// the rule on its own, with the numbers of HD 23472 d (116 ppm, 15 sectors): five sectors sit just above the control
// (SNR 5.2 to 5.7 against 5.1) with depths biased high, and the fold has more signal than they do: it stays folded
{
  const row = (snr, depth, detected) => ({ snr, depth, err: depth / snr, detected }), marg = [5.3, 5.3, 5.4, 5.7, 5.2].map((v) => row(v, 165e-6, true)).concat(Array.from({ length: 10 }, () => row(3.9, 125e-6, false)));
  const m1 = shallowMode({ rows: marg, control: { median: 3.7 } }, { detected: true, snr: 12.9, depth: 106e-6 });
  const m2 = shallowMode({ rows: marg.map((r) => (r.detected ? row(2.4 * r.snr, 165e-6, true) : r)), control: { median: 3.7 } }, { detected: true, snr: 12.9, depth: 106e-6 });
  check('a few sectors just above the control do not outvote a fold with more signal; sectors with more signal do', m1 === 'folded' && m2 === 'sectors', `${m1}, ${m2}`);
}

console.log(ok ? '\nall passed' : '\nFAILED'); process.exit(ok ? 0 : 1);
