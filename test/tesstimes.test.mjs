// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL TESS timing survey (src/core/tesstimes.js, tools/tess/tess_times.mjs, the `esl-tess` timing source).
// References: injected transits with known mid-times (the truth); Ivshina & Winn 2022 and Wang et al. 2024, who
// measured the same TESS transits independently (public/timing/); the published decay of WASP-12 b (Wang et al. 2024,
// -30.19 ± 0.92 ms/yr).
import { existsSync, readFileSync } from 'node:fs';
import { makeTransit } from '../src/core/transit.js';
import { rng, durationT14, flatten, ocAt, transitTime, transitDistance, transitWindows, transitMask } from '../src/core/lcprep.js';
import { measureTimes, betaFactor, flagTimes, fitMidTime, fillGeometry, ephemerisOffset, overlapping, ocTable, seasonEphemeris } from '../src/core/tesstimes.js';
import { parseEslTess, uniqueTimes, timesCount, readTimingIndex, timingOf, TIMING_SOURCES } from '../src/core/timesources.js';
import { fitEphemeris, assignEpochs, MS_PER_YEAR } from '../src/core/ephemeris.js';
import { toiCandidates, addCandidates } from '../tools/tess/toi.mjs';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// ---- injected transits: WASP-12 b's shape at TESS's 2-min cadence, a sinusoidal TTV of 1 min, a slope per window ----
const P = { name: 'X b', per: 1.0914, tmid: 2459000.3, rprs: 0.117, ars: 3.0, inc: 83, ecc: 0, omega: 90, ld: [0.32, 0.22], t14: 3 / 24 };
function inject(seed, { n = 60, sigma = 0.0025, red = 0, cad = 120 / 86400, edit = null } = {}) {
  const R = rng(seed), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R()), wins = [], truth = [];
  for (let E = 0; E < n; E++) {
    const tc = P.tmid + E * P.per + 0.0007 * Math.sin(E / 3), m = makeTransit({ ...P, tmid: tc, ldLaw: 'quadratic' }); truth.push(tc);
    const t = [], f = []; let ar = 0;
    for (let x = tc - 3 * P.t14; x < tc + 3 * P.t14; x += cad) { ar = 0.9 * ar + red * g(); t.push(x); f.push(m(x) * (1 + 0.001 * (x - tc)) + sigma * g() + ar); }
    const w = { t: Float64Array.from(t), f: Float64Array.from(f), e: new Float64Array(t.length).fill(sigma), tc: P.tmid + E * P.per, epoch: E, exptime: cad, coverage: 1, before: 100, after: 100, overlaps: [] };
    wins.push(edit ? edit(w, E) : w);
  }
  return { wins, truth };
}
{
  const pulls = [], shapes = [];
  for (const seed of [1, 2, 3]) {
    const { wins, truth } = inject(seed), r = measureTimes(wins, { ...P, rprs: 0.11, ars: 3.2, inc: 85 });
    r.rows.forEach((x, i) => pulls.push((x.tc - truth[i]) / x.e)); shapes.push(r.shape);
  }
  check('injected transits (3 × 60, white noise): mid-times unbiased, errors right (pulls mean 0, sd 1)', Math.abs(mean(pulls)) < 3 / Math.sqrt(pulls.length) && sd(pulls) > 0.85 && sd(pulls) < 1.15,
    `pull mean ${mean(pulls).toFixed(3)} (limit ±${(3 / Math.sqrt(pulls.length)).toFixed(3)}), sd ${sd(pulls).toFixed(3)} from ${pulls.length} transits`);
  check('injected transits: the joint shape is recovered (Rp/R★ within 1%, a/R★ within 3%)', shapes.every((s) => Math.abs(s.rprs / P.rprs - 1) < 0.01 && Math.abs(s.ars / P.ars - 1) < 0.03),
    shapes.map((s) => `${s.rprs.toFixed(4)}/${s.ars.toFixed(3)}`).join(', '));
  // correlated noise: beta widens the errors so the pulls stay near 1
  const { wins, truth } = inject(4, { sigma: 0.0015, red: 0.0006 }), r = measureTimes(wins, { ...P });
  const pr = r.rows.map((x, i) => (x.tc - truth[i]) / x.e), pw = r.rows.map((x, i) => (x.tc - truth[i]) / x.eWhite);
  check('red noise (AR(1), 0.9): beta > 1 and widened errors give pulls of sd near 1, white-noise errors too small', med(r.rows.map((x) => x.beta)) > 1.2 && sd(pr) < 1.3 && sd(pw) > sd(pr),
    `median beta ${med(r.rows.map((x) => x.beta)).toFixed(2)}; pull sd ${sd(pr).toFixed(2)} with beta, ${sd(pw).toFixed(2)} without`);
  const R = rng(9), wn = Float64Array.from({ length: 400 }, () => Math.sqrt(-2 * Math.log(R())) * Math.cos(2 * Math.PI * R()));
  check('beta of white noise is about 1', betaFactor(Float64Array.from({ length: 400 }, (_, i) => i / 720), wn, 1 / 720) < 1.15, betaFactor(Float64Array.from({ length: 400 }, (_, i) => i / 720), wn, 1 / 720).toFixed(3));
  // flags: a transit with half its window missing, one with no signal, one moved by 20 minutes
  const fl = inject(5, { n: 30, edit: (w, E) => {
    if (E === 7) { const k = w.t.findIndex((x) => x > w.tc); return { ...w, t: w.t.slice(k), f: w.f.slice(k), e: w.e.slice(k), coverage: 0.5, before: 0 }; }
    if (E === 12) return { ...w, f: Float64Array.from(w.f, (v, i) => 1 + (v - 1) * 0 + 0.0025 * Math.sin(i * 12.9898) * 1.7) };
    if (E === 20) return { ...w, t: Float64Array.from(w.t, (x) => x + 20 / 1440) };
    return w;
  } });
  const fr = measureTimes(fl.wins, { ...P }).rows, row = (E) => fr.find((x) => x.epoch === E);
  check('flags: partial transit flagged and kept; no-signal window and a 20-min outlier marked bad; the rest clean',
    /partial/.test(row(7).flags.join()) && !row(7).bad.length && row(12).bad.length > 0 && /ephemeris/.test(row(20).bad.join()) && fr.filter((x) => x.bad.length || x.flags.length).length === 3,
    `E7 ${row(7).flags.join()}; E12 ${row(12).bad.join()}; E20 ${row(20).bad.join()}`);
}

// ---- the batch's failures (tools/tess/tess_times.mjs --all, first 38 hosts), one check each ----
{
  // Gaia-1 b, Gaia-2 b: the archive has no a/R★; the shape could not be evaluated (a null detail, "reading 'chi2'")
  const kp = fillGeometry({ per: 365.25, t14: 0.5, rprs: 0.01 }, { mass: 1, rad: 1 });
  check("fillGeometry: a/R★ from Kepler's law (the Earth: 215.0)", Math.abs(kp.ars - 215.03) < 0.2 && /Kepler/.test(kp.derived.join()), kp.ars.toFixed(2));
  const k = 0.1, ars = 8, b = 0.3, inc = (Math.acos(b / ars) * 180) / Math.PI, per = 3, t14 = durationT14(per, k, ars, inc);
  const dg = fillGeometry({ per, t14, rprs: k, inc });
  check('fillGeometry: a/R★ from the duration, inverting durationT14 (8 with b = 0.3)', Math.abs(dg.ars - ars) < 0.01 && dg.inc === inc, `${dg.ars.toFixed(4)}; derived ${dg.derived.join(', ')}`);
  const dp = fillGeometry({ per, t14, depth: 0.0121 });
  check('fillGeometry: Rp/R★ from the depth, i from b = 0.5 when nothing else is given; given values kept', Math.abs(dp.rprs - 0.11) < 1e-9 && Math.abs(Math.cos((dp.inc * Math.PI) / 180) * dp.ars - 0.5) < 1e-9 && fillGeometry({ per, t14, rprs: k, ars, inc }).derived.length === 0, dp.derived.join(', '));
  // no duration in the catalogue: T14 of the geometry, against the closed form for a central transit of the Earth
  const et = fillGeometry({ per: 365.25, rprs: 0.009168, b: 0 }, { mass: 1, rad: 1 }), eArs = et.ars;
  const eT14 = (365.25 / Math.PI) * Math.asin((1 + 0.009168) / eArs);
  check('fillGeometry: T14 from the geometry when the catalogue has none (the Earth, b = 0: 13.1 h); a given T14 kept', Math.abs(et.t14 - eT14) < 1e-9 && Math.abs(et.t14 * 24 - 13.1) < 0.1 && /T14/.test(et.derived.join()) && fillGeometry({ per, t14, rprs: k, inc }).t14 === t14,
    `${(et.t14 * 24).toFixed(3)} h; derived ${et.derived.join(', ')}`);
  // the TOI table (tools/tess/toi.mjs): open candidates kept, confirmed, false positives, single transits and a period
  // already confirmed on the same star left out; a candidate on an archive host joins it
  {
    const head = 'TIC ID,TOI,TFOPWG Disposition,Epoch (BJD),Epoch (BJD) err,Period (days),Period (days) err,Duration (hours),Depth (ppm),Stellar Eff Temp (K),Stellar log(g) (cm/s^2),Stellar Metallicity,Stellar Mass (M_Sun),Stellar Radius (R_Sun)';
    const rows = ['100,500.01,PC,2459000.5,0.001,3.0,0.0001,2.4,10000,5800,4.4,0,1,1', '100,500.02,APC,2459001.5,0.001,7.0,0.0002,3.0,2500,5800,4.4,0,1,1', '200,501.01,CP,2459000.5,0.001,2.0,0.0001,2,5000,5800,4.4,0,1,1',
      '300,502.01,FP,2459000.5,0.001,2.0,0.0001,2,5000,5800,4.4,0,1,1', '400,503.01,PC,2459000.5,,0,,5,5000,5800,4.4,0,1,1', '600,505.01,PC,2459000.5,0.001,4.0005,0.0001,2,5000,5800,4.4,0,1,1', '600,505.02,,2459000.5,0.001,9.0,0.0001,2,5000,5800,4.4,0,1,1'];
    const { candidates, left } = toiCandidates(head + '\n' + rows.join('\n') + '\n', new Map([['600', [4.0]]]));
    const hosts = new Map([['Known-1', { host: 'Known-1', tic: '600', mass: 1, rad: 1, planets: [{ name: 'Known-1 b', per: 4.0 }] }]]), touched = addCandidates(hosts, candidates);
    const t = hosts.get('TOI-500'), k = hosts.get('Known-1');
    check('TOIs: open candidates kept (PC, APC, none); KP/CP, FP/FA, no period, and a confirmed period on the same TIC left out; a candidate joins its archive host', candidates.map((c) => c.name).join() === 'TOI-500.01,TOI-500.02,TOI-505.02' && left.confirmed === 1 && left.false_positive === 1 && left.no_ephemeris === 1 && left.same_as_confirmed === 1
      && t.planets.length === 2 && t.planets[0].candidate && Math.abs(t.planets[0].rprs - 0.1) < 1e-9 && Math.abs(t.planets[0].t14 - 0.1) < 1e-12 && k.planets.map((p) => p.name).join() === 'Known-1 b,TOI-505.02' && touched.size === 2, JSON.stringify(left));
  }
  let msg = '';
  try { measureTimes(inject(6, { n: 4 }).wins, { ...P, ars: undefined }); } catch (err) { msg = err.message; }
  check('a planet with no a/R★ given to measureTimes: a clear error, not a null dereference', /a\/R★ undefined/.test(msg) && !/reading/.test(msg), msg);

  // AU Mic b: a spotted star, the posterior wider than the fine grid once the errors were scaled up (chi2r ≫ 1), every
  // time flagged "posterior at the grid edge"
  const { wins, truth } = inject(7, { n: 6, sigma: 0.0025, edit: (w) => ({ ...w, e: Float64Array.from(w.e, (v) => v / 4) }) });
  const fm = wins.map((w) => fitMidTime(w, { ...P, ld0: P.ld[0], ld1: P.ld[1], tmid: 0 }, { t14: P.t14, exptime: w.exptime }));
  check('errors 4× too small (chi2r ≈ 16): the fine grid widens with them, no time at the grid edge, pulls near 1', fm.every((r) => !r.edge && r.scale > 3) && fm.every((r, i) => Math.abs(r.tc - truth[i]) / r.e < 4),
    fm.map((r, i) => `${((r.tc - truth[i]) / r.e).toFixed(2)}`).join(' ') + `; scale ${fm[0].scale.toFixed(2)}`);

  {
  // timing variations of hours (HD 28109 c): the transit is up to 5 h from where the ephemeris puts it, beyond the first
  // grid of ±1 h. The wider search finds it; a window with no transit keeps its flag.
  const Rw = rng(8), gw = () => Math.sqrt(-2 * Math.log(Rw() + 1e-300)) * Math.cos(2 * Math.PI * Rw());
  const moved = (w, dt) => { const m = makeTransit({ ...P, tmid: w.tc + dt, ldLaw: 'quadratic' }); return { ...w, f: Float64Array.from(w.t, (x) => m(x) + 0.0025 * gw()) }; };
  const offs = [-5, -3.5, -2, 2, 3, 4.5].map((v) => v / 24), base = inject(8, { n: 6 }).wins.map((w) => { const t = []; for (let x = w.tc - 3 * P.t14; x < w.tc + 3 * P.t14; x += 120 / 86400) t.push(x); return { ...w, t: Float64Array.from(t), e: new Float64Array(t.length).fill(0.0025) }; });
  const farW = base.map((w, E) => moved(w, offs[E])), shapeW = { ...P, ld0: P.ld[0], ld1: P.ld[1], tmid: 0 };
  const ffar = farW.map((w) => fitMidTime(w, shapeW, { t14: P.t14, exptime: w.exptime }));
  check('transits 2 to 5 h from the ephemeris: found by the wider search, not at the grid edge, pulls under 4', ffar.every((r) => r.wide && !r.edge) && ffar.every((r, i) => Math.abs(r.tc - (farW[i].tc + offs[i])) / r.e < 4),
    ffar.map((r, i) => `${((r.tc - (farW[i].tc + offs[i])) / r.e).toFixed(2)}`).join(' ') + `; errors ${ffar.map((r) => (r.e * 1440).toFixed(1)).join(', ')} min`);
  const fnarrow = farW.map((w) => fitMidTime(w, shapeW, { t14: P.t14, exptime: w.exptime, wide: false }));
  check('without the wider search every one of them is at the grid edge (as before)', fnarrow.every((r) => r.edge && !r.wide), `${fnarrow.filter((r) => r.edge).length} of 6`);
  const fnoise = base.map((w) => ({ ...w, f: Float64Array.from(w.t, () => 1 + 0.0025 * gw()) })).map((w) => fitMidTime(w, { ...shapeW, rprs: 0.02 }, { t14: P.t14, exptime: w.exptime }));
  check('windows of noise alone (a planet of 400 ppm sought): the wider search takes nothing', fnoise.every((r) => !r.wide), `largest Δχ² ${Math.max(...fnoise.map((r) => r.dchi2)).toFixed(1)}`);
  // the whole measurement on a planet whose transits wander by ±3 h: the times are kept, and they follow the wander
  const wander = (E) => (3 / 24) * Math.sin(E / 4), wset = inject(10, { n: 40 }).wins.map((w) => moved(w, wander(w.epoch))), rwide = measureTimes(wset, { ...P, rprs: 0.11, ars: 3.2, inc: 85 });
  const keptW = rwide.rows.filter((r) => !r.bad.length), pullW = keptW.map((r) => (r.tc - (wset[r.epoch].tc + wander(r.epoch))) / r.e);
  check('a planet whose transits wander by ±3 h: nine in ten times kept, each within 4σ of the injected one', keptW.length >= 36 && pullW.every((z) => Math.abs(z) < 4), `${keptW.length} of 40 kept; pulls sd ${sd(pullW).toFixed(2)}; ${rwide.rows.filter((r) => r.wide).length} found by the wider search`);
  }

  // CoRoT-10 b: the catalogue's ephemeris (2007) 3.6 h off in 2022 (a TESS-epoch time in the NASA archive agrees); the
  // windows missed the transits and the shape collapsed (CoRoT-3 b's Rp/R★ fell to 0.005 the same way)
  const Q = { per: 4.2568, tmid: 2459700.1, t14: 3.7 / 24 }, off = 3.5 / 24, R = rng(11), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R());
  const tt = [], ff = [], cad = 600 / 86400;
  const mm = makeTransit({ per: Q.per, tmid: Q.tmid + off, rprs: 0.066, ars: 7.9, inc: 86, ecc: 0, omega: 90, ld: [0.4, 0.2], ldLaw: 'quadratic' });
  for (let x = Q.tmid - 2; x < Q.tmid + 25; x += cad) { tt.push(x); ff.push(mm(x) * (1 + 0.002 * Math.sin(x / 1.7)) + 0.0012 * g()); }
  const T = Float64Array.from(tt), fl = flatten(T, Float64Array.from(ff), { window: 3 * Q.t14 }).flat, E = new Float64Array(T.length).fill(0.0012);
  const o = ephemerisOffset(T, fl, E, Q), o0 = ephemerisOffset(T, fl, E, { ...Q, tmid: Q.tmid + off });
  check('ephemerisOffset: a 3.5-h late ephemeris found (within 10 min) and moved; none when the prediction is right', o.moved && Math.abs(o.shift - off) * 1440 < 10 && !o0.moved,
    `shift ${(o.shift * 1440).toFixed(1)} min (SNR ${o.snr.toFixed(1)}, ${o.snr0.toFixed(1)} at the prediction); right ephemeris: moved ${o0.moved}, best ${(o0.best * 1440).toFixed(1)} min`);
  // AU Mic c: another planet's transit inside the scanned range was taken for this one's (moved by -386 min)
  const ob = { per: Q.per * 2.37, tmid: Q.tmid - 2.5 / 24, t14: Q.t14 }, mb = makeTransit({ per: ob.per, tmid: ob.tmid, rprs: 0.08, ars: 14, inc: 89, ecc: 0, omega: 90, ld: [0.4, 0.2], ldLaw: 'quadratic' });
  const fB = Float64Array.from(T, (x) => mb(x) + 0.0012 * g()), oB = ephemerisOffset(T, fB, E, { ...Q, tmid: Q.tmid + Q.per * 0 }, { others: [ob] }), oN = ephemerisOffset(T, fB, E, Q);
  check("ephemerisOffset: another planet's transit near the prediction is not taken for this planet's", !oB.moved, `with the other planet masked: moved ${oB.moved}; without: moved ${oN.moved} by ${(oN.shift * 1440).toFixed(0)} min`);
  // and AU Mic c itself: one deep dip (a spot, a gap's edge) in one of the transits, none of them shifted
  const fS = Float64Array.from(T, (x, i) => fl[i] * 0 + 1 + 0.0012 * g() - (Math.abs(x - (Q.tmid + 2 * Q.per - 0.2)) < Q.t14 / 2 ? 0.01 : 0));
  const oS = ephemerisOffset(T, fS, E, Q);
  check('ephemerisOffset: a deep dip in one transit window only is not a shifted ephemeris', !oS.moved && oS.snr > 7, `best ${(oS.best * 1440).toFixed(0)} min, SNR ${oS.snr.toFixed(1)}, deeper in ${Math.round(oS.agree * oS.transits)} of ${oS.transits}`);
  const weak = (amp) => flatten(T, Float64Array.from(T, (x) => 1 + (mm(x) - 1) * amp + 0.0012 * g()), { window: 3 * Q.t14 }).flat, fw = weak(0.27);
  const oT = ephemerisOffset(T, fw, E, { ...Q, sigma: 10 / 1440 }), oL = ephemerisOffset(T, fw, E, { ...Q, sigma: 125 / 1440 });
  check("ephemerisOffset: a weak offset (SNR 5 to 7) is taken within 3σ of the catalogue's prediction, not beyond it", oL.moved && !oT.moved && oT.snr >= 5 && oT.snr < 7,
    `SNR ${oT.snr.toFixed(1)}: catalogue ±125 min moved ${oL.moved}, ±10 min moved ${oT.moved}`);
  const flatNoise = Float64Array.from(T, () => 1 + 0.0012 * g());
  check('ephemerisOffset: no transit in the data, nothing moved', !ephemerisOffset(T, flatNoise, E, Q).moved);

  // "sector 1751" TESS-SPOC files: a sector number MAST really gives (SECTOR = 1751 in the header, Jan 2026); kept unless
  // it covers days a better-ranked light curve covers
  check('overlapping: the worse-ranked of two light curves on the same days dropped, the longer kept on a tie, disjoint ones kept',
    JSON.stringify(overlapping([{ start: 0, end: 27, rank: 2 }, { start: 1, end: 26, rank: 0 }, { start: 30, end: 57, rank: 3 }, { start: 60, end: 70, rank: 1 }, { start: 59, end: 71, rank: 1 }])) === '[0,3]');
}

// ---- the timing source: our times rank above the catalogues' TESS times ----
check('esl-tess ranks first among the timing sources, tagged TESS', TIMING_SOURCES[0].id === 'esl-tess' && TIMING_SOURCES[0].data === 'TESS');
const esl = parseEslTess('planet,epoch,bjd_tdb,err_days,sector,author,exptime_s,flags,bad\n"X b",0,2459000.1000,0.0005,20,SPOC,120,"",""\n"X b",1,2459002.6000,0.0005,20,SPOC,120,"partial transit",""\n"X b",2,2459005.1,0.0005,20,SPOC,120,"","low signal"\n"X b",3,2459007.6,0.0009,21,QLP,600,"",""\n');
check('parseEslTess: bad times dropped, partial kept with its flag, FFI light curves named', esl.rows.length === 3 && esl.dropped['marked bad by the pipeline: low signal'] === 1 && /partial/.test(esl.rows[1].flag) && /QLP 10 min/.test(esl.rows[2].flag));
const mk = (t, data, ref) => ({ t, e: 0.0005, data, ref });
const un = uniqueTimes([{ source: 'esl-tess', rows: esl.rows }, { source: 'ivshina2022', rows: [mk(2459000.1003, 'TESS', '2022ApJS..259...62I'), mk(2459005.1001, 'TESS', '2022ApJS..259...62I'), mk(2458000.2, 'literature', '2010X')] }], 2.5);
const cnt = timesCount(un), isU = (src, t) => un.find((r) => r.source === src && Math.abs(r.t - t) < 1e-3).unique;
check('a transit we measured: the catalogue\'s TESS time is not counted again; a transit we marked bad keeps the catalogue\'s; literature stays',
  !isU('ivshina2022', 2459000.1003) && isU('ivshina2022', 2459005.1001) && isU('ivshina2022', 2458000.2) && cnt.tess === 4 && cnt.literature === 1, JSON.stringify(cnt));

// ---- real TESS data: our times against two independent reductions, and the decay of WASP-12 b ----
const dir = new URL('../public/timing/', import.meta.url);
const raw = existsSync(new URL('index.json', dir)) ? JSON.parse(readFileSync(new URL('index.json', dir), 'utf8')) : null;
if (!raw || !raw.sources.some((s) => s.id === 'esl-tess' && s.times > 0)) console.log('note: public/timing/ holds no esl-tess times (node tools/tess/tess_times.mjs, then tools/timing/build_timing.mjs --offline); real-data checks skipped');
else {
  const ix = readTimingIndex(raw), of = (name) => { const e = ix.find(name); return e ? timingOf(raw, JSON.parse(readFileSync(new URL(`s${e.shard}.json`, dir), 'utf8')), e.name) : []; };
  const compare = (name, src) => {
    const all = of(name), ours = all.filter((r) => r.source === 'esl-tess'), per = 1.09, theirs = all.filter((r) => r.source === src && r.data === 'TESS'), d = [], pull = [], eo = [], et = [];
    for (const r of theirs) { const o = ours.find((x) => Math.abs(x.t - r.t) < 0.1 * per); if (!o) continue; d.push((o.t - r.t) * 1440); pull.push((o.t - r.t) / Math.hypot(o.e, r.e)); eo.push(o.e * 1440); et.push(r.e * 1440); }
    return { n: d.length, of: theirs.length, ours: ours.length, mean: mean(d), sem: sd(d) / Math.sqrt(d.length), medAbs: med(d.map(Math.abs)), sd: sd(d), pullSd: sd(pull), eo: med(eo), et: med(et) };
  };
  const iv = compare('WASP-12 b', 'ivshina2022'), wa = compare('WASP-12 b', 'wang2024');
  const line = (c) => `${c.n} of their ${c.of} transits matched; ours − theirs ${c.mean.toFixed(3)} ± ${c.sem.toFixed(3)} min, median |Δ| ${c.medAbs.toFixed(2)} min, sd ${c.sd.toFixed(2)} min; median errors ${c.eo.toFixed(2)} (ours) and ${c.et.toFixed(2)} min`;
  check('WASP-12 b against Ivshina & Winn 2022: every TESS transit matched, median |Δ| under 0.3 min, no offset (3σ)', iv.n === iv.of && iv.medAbs < 0.3 && Math.abs(iv.mean) < 3 * iv.sem + 0.05, line(iv));
  check('WASP-12 b against Wang et al. 2024: every TESS transit matched, median |Δ| under 0.5 min (they agree with Ivshina & Winn at 0.46), no offset (3σ)', wa.n === wa.of && wa.medAbs < 0.5 && Math.abs(wa.mean) < 3 * wa.sem + 0.05, line(wa));
  check('WASP-12 b: our errors equal Ivshina & Winn\'s within 20%', Math.abs(iv.eo / iv.et - 1) < 0.2, `${iv.eo.toFixed(2)} and ${iv.et.toFixed(2)} min`);
  // the decay: our TESS times with the literature (ground) times, each transit once
  const w = of('WASP-12 b').filter((r) => r.unique && r.source !== 'nea-ps').sort((a, b) => a.t - b.t), wt = w.map((r) => r.t);
  const nOurs = w.filter((r) => r.source === 'esl-tess').length, nCatTess = w.filter((r) => r.data === 'TESS' && r.source !== 'esl-tess').length;
  const { epochs } = assignEpochs(wt, 1.0914203, wt[0]), q = fitEphemeris(epochs, wt, w.map((r) => r.e), 2);
  const dP = q.dPdt * MS_PER_YEAR, sdP = q.dPdtErr * MS_PER_YEAR, z = (dP - -30.19) / Math.hypot(sdP, 0.92);
  check('WASP-12 b: dP/dt with our TESS times in place of the catalogues\' within 2σ of Wang et al. 2024 (-30.19 ± 0.92 ms/yr)', Math.abs(z) < 2 && q.chi2 / q.dof < 1.5 && nCatTess === 0,
    `${dP.toFixed(2)} ± ${sdP.toFixed(2)} ms/yr (${z.toFixed(1)}σ), χ²/dof ${(q.chi2 / q.dof).toFixed(2)}; ${w.length} times, ${nOurs} ours, ${nCatTess} catalogue TESS`);
  for (const name of ['HAT-P-7 b', 'TrES-2 b', 'TOI-519 b']) {
    const a = of(name), ours = a.filter((r) => r.source === 'esl-tess'), cat = a.filter((r) => r.data === 'TESS' && r.source !== 'esl-tess');
    if (!ours.length) { console.log(`note ${name}: no esl-tess times`); continue; }
    const c = cat.length ? compare(name, cat[0].source) : null;
    console.log(`note ${name}: ${ours.length} of our times (median error ${(med(ours.map((r) => r.e)) * 1440).toFixed(2)} min)${c && c.n ? `; against ${cat[0].source === 'nea-ps' ? 'a paper\'s reference epoch (NASA archive)' : cat[0].source}: ${line(c)}` : '; no catalogue TESS times to compare'}`);
  }
}

// ---- transits that wander by more than a window (TOI-216: days), and seasons with none of them timed ----
{
  // a planet of 17.4 d, 0.7% deep, 3 h long, whose times follow a sinusoid of 1.5 d; two seasons a year apart at 2 min
  const Q = { name: 'W b', per: 17.4, tmid: 2459000.2, rprs: 0.085, ars: 30, inc: 89.2, ecc: 0, omega: 90, ld: [0.4, 0.2], t14: 4 / 24 }, wob = (E) => 1.5 * Math.sin(E / 9), cad = 2 / 1440;
  const Rs = rng(31), gs = () => Math.sqrt(-2 * Math.log(Rs() + 1e-300)) * Math.cos(2 * Math.PI * Rs()), t = [], truth = [];
  for (const [a, b] of [[2459000, 2459130], [2459365, 2459470]]) for (let x = a; x < b; x += cad) t.push(x);
  const T = Float64Array.from(t), F = new Float64Array(T.length).fill(1), Er = new Float64Array(T.length).fill(0.002);
  for (let E = -1; E < 30; E++) { const tc = Q.tmid + E * Q.per + wob(E); if (tc < T[0] || tc > T[T.length - 1]) continue; const m = makeTransit({ ...Q, tmid: tc, ldLaw: 'quadratic' }); let any = false; for (let i = 0; i < T.length; i++) if (Math.abs(T[i] - tc) < 0.3) { F[i] *= m(T[i]); any = true; } if (any) truth.push({ E, tc }); }
  for (let i = 0; i < T.length; i++) F[i] += 0.002 * gs();
  // the table of departures: between its rows a line, outside them the end rows' values
  const tab = [[0, 0.1], [4, 0.5], [10, -0.2]];
  check('the table of departures is linear between its rows and flat outside them', Math.abs(ocAt(tab, 2) - 0.3) < 1e-12 && ocAt(tab, -5) === 0.1 && ocAt(tab, 30) === -0.2 && Math.abs(ocAt(tab, 7) - 0.15) < 1e-12 && ocAt(null, 3) === 0, `at epoch 2: ${ocAt(tab, 2)}, at 7: ${ocAt(tab, 7).toFixed(2)}`);
  const Qt = { ...Q, oc: truth.map((r) => [r.E, r.tc - (Q.tmid + r.E * Q.per)]) };
  const W0 = transitWindows(T, F, [Q], { durations: 3 }).windows, W1 = transitWindows(T, F, [Qt], { durations: 3 }).windows;
  const dip = (W) => W.filter((w) => { const inb = w.idx.filter((i) => Math.abs(T[i] - w.tc) < Q.t14 / 4), v = inb.reduce((a, i) => a + F[i], 0) / inb.length; return v < 1 - 0.004; }).length;
  check('windows placed by the table hold every transit; at the linear ephemeris they hold few', dip(W1) === truth.length && W1.every((w) => Math.abs(w.oc - ocAt(Qt.oc, w.epoch)) < 1e-9) && dip(W0) <= 2 && Math.abs(transitTime(Qt, truth[3].E) - truth[3].tc) < 1e-9, `${dip(W1)} of ${truth.length} with the table, ${dip(W0)} without`);
  const mk = transitMask(T, [Qt], 1.5), inM = truth.every((r) => mk[T.findIndex((x) => x >= r.tc)] === 1), dd = transitDistance(truth[5].tc + 0.01, Qt);
  check('the transit mask and the distance to the nearest transit follow the table', inM && Math.abs(dd - 0.01) < 1e-9, `distance ${dd.toFixed(4)} d`);
  // a season with nothing timed: found along a line of its own
  const s2 = seasonEphemeris(T, F, Er, Q, { a: 2459365, b: 2459470 }), tr2 = truth.filter((r) => r.tc > 2459365), worst = Math.max(...s2.epochs.map(([E, d]) => { const q = tr2.find((r) => r.E === E); return q ? Math.abs(d - (q.tc - (Q.tmid + E * Q.per))) : 9; }));
  check('a season whose transits are a day from the ephemeris: found, each within half a duration', s2.found && s2.transits >= tr2.length - 1 && worst < Q.t14 / 2, `${s2.transits} transits, ${(s2.shift * 24).toFixed(1)} h off at the middle, drifting ${(s2.drift * 24).toFixed(2)} h per orbit; SNR ${s2.snr.toFixed(0)}, ${s2.z.toFixed(0)} above the grid; worst ${(worst * 1440).toFixed(0)} min`);
  const Fn = Float64Array.from(T, () => 1 + 0.002 * gs()), sn = seasonEphemeris(T, Fn, Er, Q, { a: 2459365, b: 2459470 });
  const sd = seasonEphemeris(T, F, Er, { ...Q, rprs: 0.03 }, { a: 2459365, b: 2459470 });
  check('noise alone gives nothing, and dips eight times too deep for the planet are not taken as its transits', !sn.found && !sd.found, `noise: SNR ${sn.snr.toFixed(1)}, ${sn.z.toFixed(1)} above the grid; too deep: ${(sd.depth * 1e6).toFixed(0)} ppm against ${(0.03 ** 2 * 1e6).toFixed(0)}`);
  // ocTable: only when a moved window could recover something
  const rowsA = truth.filter((_, i) => i % 3 === 0).map((r) => ({ epoch: r.E, tc: r.tc, bad: [] })).concat([{ epoch: 9, tc: 0, bad: ['posterior at the grid edge'] }]);
  const tA = ocTable(rowsA, Q, { reach: 2.4 * Q.t14 }), tB = ocTable(rowsA.slice(0, -1), Q, { reach: 2.4 * Q.t14 }), tC = ocTable(rowsA, Q, { reach: 2.4 * Q.t14, extra: [[12, 0.7], [truth[0].E, 9]] });
  check('the table is built from the good times (and what a season search found) only when a flagged transit could be recovered', tA && tA.length === rowsA.length - 1 && tB === null && tC.length === rowsA.length && tC.find((r) => r[0] === truth[0].E)[1] !== 9, `${tA.length} rows; none when nothing is flagged; ${tC.length} with one found another way`);
  // the whole measurement with windows placed by the table: times within their errors, and the shape is the injected one
  const wins = W1.map((w) => ({ t: Float64Array.from(w.idx, (i) => T[i]), f: Float64Array.from(w.f), e: Float64Array.from(w.idx, (i) => Er[i]), tc: w.tc, oc: w.oc, epoch: w.epoch, exptime: cad, coverage: w.coverage, before: w.before, after: w.after, overlaps: [], sector: 1 }));
  const Mw = measureTimes(wins, Q), okW = Mw.rows.filter((r) => !r.bad.length), pulls = okW.map((r) => (r.tc - truth.find((q) => q.E === r.epoch).tc) / r.e);
  check('measured with the windows placed by the table: every time kept and within 4σ, Rp/R★ within 4%', okW.length === truth.length && pulls.every((z) => Math.abs(z) < 4) && Math.abs(Mw.shape.rprs / Q.rprs - 1) < 0.04, `${okW.length} of ${truth.length} kept; pulls sd ${sd0(pulls).toFixed(2)}; Rp/R★ ${Mw.shape.rprs.toFixed(4)} against ${Q.rprs}`);
}
function sd0(a) { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); }
process.exit(ok ? 0 : 1);
