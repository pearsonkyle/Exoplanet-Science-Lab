// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's timing stage (src/core/survey.js): the ephemeris, chi-square probability and curvature against numpy
// and scipy (test/make_survey_reference.py); how often noise is flagged; injected signals; systems with known TTVs.
import { readFileSync } from 'node:fs';
import { mergeProducts, timingAnalysis, chi2Tail, keptTimes, SURVEY_LIMITS, matchByTimes, bandOffsets, magnitudeCheck, robustStats, planningEntry, surveyEphemeris, packEphemerides, ephemerisLookup, surveyHeading, isProminent, baselineAnalysis, tidalQuality, BASELINE_LIMITS, sectorTiming } from '../src/core/survey.js';
import { residualViews } from '../src/core/searchapi.js';
import { surveySummary, surveySystem } from '../src/core/surveyapi.js';
import { nbody } from '../src/core/nbody.js';
import { midTimeUncertainty } from '../src/core/observability.js';
import { rng } from '../src/core/lcprep.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const ref = JSON.parse(readFileSync(new URL('./survey_reference.json', import.meta.url), 'utf8'));
const fixture = (n) => JSON.parse(readFileSync(new URL(`./fixtures/survey/${n}.json`, import.meta.url), 'utf8'));
const YR_MS = 365.25 * 86400e3;

// ---- 1. chi-square tail against scipy ----
{
  let worst = 0; for (const c of ref.tail) worst = Math.max(worst, Math.abs(chi2Tail(c.x, c.k) / c.p - 1));
  check(`chi-square tail probabilities equal scipy's (${ref.tail.length} values from 0.9 down to 1e-200)`, worst < 1e-9, `largest relative difference ${worst.toExponential(1)}`);
}

// ---- 2. ephemeris, scatter and curvature against numpy ----
{
  let dP = 0, dT = 0, dE = 0, dC = 0, dQ = 0, dB = 0, dp = 0;
  for (const c of ref.cases) {
    const a = timingAnalysis({ planet: c.name, times: c.epoch.map((e, i) => ({ epoch: e, bjd_tdb: c.t[i], err: c.err[i], sector: 1 + Math.floor(i / 8) })) }), e = a.ephemeris, sc = e.scaled ? Math.sqrt(e.chi2r) : 1;
    dP = Math.max(dP, Math.abs(e.per - c.per)); dT = Math.max(dT, Math.abs(e.t0 - c.t0)); dE = Math.max(dE, Math.abs(e.per_err / sc / c.per_err - 1), Math.abs(e.t0_err / sc / c.t0_err - 1));
    dC = Math.max(dC, Math.abs(e.chi2 / c.chi2 - 1)); dp = Math.max(dp, Math.abs(Math.log(e.p_chi2 / c.p_chi2)));
    dQ = Math.max(dQ, Math.abs(a.quadratic.dPdt_ms_yr - c.dPdt * YR_MS) / (c.dPdt_err * YR_MS), Math.abs(a.quadratic.err_ms_yr / sc / (c.dPdt_err * YR_MS) - 1)); dB = Math.max(dB, Math.abs(a.quadratic.d_bic - c.d_bic));
    if (e.epoch0 !== c.epoch0 || Math.abs(a.rms_min / c.rms_min - 1) > 1e-6) dP = 1;
  }
  check('ephemeris (T0 at the weighted mean epoch, P), their errors, chi-square and its probability, dP/dt and its BIC equal numpy and scipy on a synthetic series and two real ones',
    dP < 2e-12 && dT < 2e-8 && dE < 1e-6 && dC < 1e-6 && dp < 1e-3 && dQ < 1e-3 && dB < 1e-4,
    `period ${dP.toExponential(1)} d, T0 ${(dT * 86400).toExponential(1)} s, errors ${dE.toExponential(1)}, chi2 ${dC.toExponential(1)}, ln p ${dp.toExponential(1)}, dP/dt ${dQ.toExponential(1)} sigma, ΔBIC ${dB.toExponential(1)}`);
}

// ---- 3. noise: how often a planet with nothing in its times is flagged ----
// TESS-like sampling: 3 to 8 sectors of 27 d scattered over six years, every transit in them, Gaussian errors of
// mixed size. 600 planets.
const gauss = (rand) => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
function series(rand, { per = 1 + 9 * rand(), sectors = 3 + Math.floor(rand() * 6), signal = () => 0 } = {}) {
  const starts = Array.from({ length: sectors }, () => Math.floor(rand() * 80) * 27).sort((a, b) => a - b), times = [];
  const sig = (0.5 + 2 * rand()) / 1440;
  for (const [k, s0] of starts.entries()) for (let E = Math.ceil(s0 / per); E * per < s0 + 27; E++) { if (times.length && times[times.length - 1].epoch >= E) continue; const err = sig * (0.7 + 0.6 * rand()); times.push({ epoch: E, bjd_tdb: 2458500 + per * E + signal(E, per, sig) + gauss(rand) * err, err, sector: k + 1 }); }
  return { planet: 'sim', ephemeris: { per, tmid: 2458500 }, times, sig };
}
{
  const rand = rng(11), N = 600, hit = { 'excess scatter': 0, 'period change candidate': 0, 'periodic candidate': 0 }; let any = 0, searched = 0;
  for (let i = 0; i < N; i++) { const a = timingAnalysis(series(rand)); if (a.periodic) searched++; for (const f of a.flags) hit[f]++; if (a.candidate) any++; }
  check(`noise only (${N} simulated planets, 3 to 8 sectors over six years): each flag is raised for under 1%, any flag for under 2%`, Object.values(hit).every((h) => h <= 0.01 * N) && any <= 0.02 * N && searched > 0.8 * N,
    `excess scatter ${hit['excess scatter']}, period change ${hit['period change candidate']}, periodic ${hit['periodic candidate']}, any ${any} of ${N}; ${searched} had 10 or more times`);
}

// ---- 4. injected signals ----
{
  const rand = rng(5); let found = 0, right = 0, n = 0, quad = 0, qn = 0, qok = 0;
  for (let i = 0; i < 150; i++) {
    const Pt = 40 + 160 * rand(), A = 5, ph = 2 * Math.PI * rand();          // a sinusoid of 5 sigma (of one time), 40 to 200 d
    const p = series(rand, { per: 1 + 4 * rand(), sectors: 6, signal: (E, per, sig) => A * sig * Math.sin(2 * Math.PI * E * per / Pt + ph) });
    const a = timingAnalysis(p); if (!a.periodic) continue; n++;
    if (a.flags.includes('periodic candidate')) { found++; const r = a.periodic.period_days / Pt; if (Math.abs(r - 1) < 0.05) right++; }
  }
  for (let i = 0; i < 100; i++) {
    const dPdt = -6e-8;                                                        // days per day: about -1,900 ms/yr
    const p = series(rand, { per: 1 + 2 * rand(), sectors: 7, signal: (E, per) => 0.5 * per * dPdt * E * E });   // T = T0 + P E + (P dP/dt / 2) E^2
    const a = timingAnalysis(p); if (!a.quadratic) continue; qn++;
    if (a.flags.includes('period change candidate')) quad++;
    if (Math.abs(a.quadratic.dPdt_ms_yr - dPdt * YR_MS) < 3 * a.quadratic.err_ms_yr) qok++;
  }
  check('injected signals: a sinusoid of 5σ (40 to 200 d, six sectors) is flagged, mostly at its period; a period change of −1,900 ms/yr is flagged and measured within its errors',
    found > 0.85 * n && right > 0.6 * found && quad > 0.9 * qn && qok > 0.95 * qn, `sinusoid: ${found} of ${n} flagged, ${right} of them within 5% of the period (the rest at an alias of the sector gaps); period change: ${quad} of ${qn} flagged, ${qok} within 3σ of the truth`);
}

// ---- 5. real systems ----
{
  const A = Object.fromEntries(['WASP-148_b', 'TOI-270_c', 'TOI-2818_b', 'HAT-P-7_b', 'WASP-12_b'].map((n) => [n, timingAnalysis(fixture(n))]));
  const w12 = A['WASP-12_b'], h7 = A['HAT-P-7_b'];
  check('known TTV systems are flagged (WASP-148 b, TOI-270 c: periodic; TOI-2818 b: a changing period); HAT-P-7 b and WASP-12 b (TESS alone: 121 times over 6 sectors) are not',
    A['WASP-148_b'].flags.includes('periodic candidate') && A['TOI-270_c'].flags.includes('periodic candidate') && A['TOI-2818_b'].flags.includes('period change candidate') && !h7.candidate && !w12.candidate
      && keptTimes(fixture('WASP-12_b')).length === w12.n && SURVEY_LIMITS.fap === 1e-3,
    `WASP-148 b: ${A['WASP-148_b'].periodic.amp_min.toFixed(0)} min at ${A['WASP-148_b'].periodic.period_days.toFixed(0)} d (FAP ${A['WASP-148_b'].periodic.fap.toExponential(0)}); TOI-270 c: ${A['TOI-270_c'].periodic.amp_min.toFixed(0)} min, χ²r ${A['TOI-270_c'].ephemeris.chi2r.toFixed(0)}; TOI-2818 b: ${A['TOI-2818_b'].quadratic.dPdt_ms_yr.toFixed(0)} ± ${A['TOI-2818_b'].quadratic.err_ms_yr.toFixed(0)} ms/yr; WASP-12 b: ${w12.quadratic.dPdt_ms_yr.toFixed(0)} ± ${w12.quadratic.err_ms_yr.toFixed(0)} ms/yr (ΔBIC ${w12.quadratic.d_bic.toFixed(1)}), rms ${w12.rms_min.toFixed(2)} min`);
  // HAT-P-7 b's period from Wang et al. 2024's TESS times alone (66 times, 2019 to 2022; a straight line through the
  // times in public/timing with numpy, 2026-12-08): 2.20473796 ± 0.00000021 d. Ours uses TESS to 2024.
  const wang = { per: 2.20473796, err: 2.1e-7 }, d = (h7.ephemeris.per - wang.per) / Math.hypot(h7.ephemeris.per_err, wang.err);
  check('HAT-P-7 b: our TESS period agrees with the one from Wang et al. 2024\'s TESS times (3σ); against the catalogue\'s Kepler-era ephemeris the prediction a year after the last transit moves by minutes, given with its error',
    Math.abs(d) < 3 && h7.catalogue.drift_err_min > 0 && h7.catalogue.drift_err_min < 1 && Math.abs(h7.catalogue.drift_min) > 3 && w12.catalogue.d_per_sigma < -5,
    `ours ${h7.ephemeris.per.toFixed(8)} ± ${h7.ephemeris.per_err.toExponential(1)} d, ${d.toFixed(1)}σ from Wang et al.; the catalogue's ephemeris (P ${fixture('HAT-P-7_b').ephemeris.per}) is ${h7.catalogue.drift_min.toFixed(1)} ± ${h7.catalogue.drift_err_min.toFixed(1)} min from ours by then; WASP-12 b (a decaying orbit): ${w12.catalogue.drift_min.toFixed(1)} min`);
}

// ---- 7. a found signal against measured transits: a planet with timing variations is one planet ----
{
  const rand = rng(11), gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
  // a planet at 34.5 d whose transits wander by ±1.5 d over 30 orbits (as TOI-216 c's do); the search folds it at two
  // nearby periods, each fold catching some of the transits (deep) among empty epochs (noise)
  const P = 34.5, T0 = 2458330, times = Array.from({ length: 30 }, (_, n) => T0 + n * P + 1.5 * Math.sin((2 * Math.PI * n) / 25));
  const fold = (per, t0) => { const epochs = [], depths = [], errs = []; for (let e = 0; e < 30; e++) { const x = t0 + e * per, hit = times.some((t) => Math.abs(t - x) < 0.1); epochs.push(e); depths.push(hit ? 5000 + 200 * gauss() : 200 * gauss()); errs.push(200); } return { per, t0, dur: 0.2, epochs, depths, errs }; };
  const a = fold(34.43, times[0]), b = fold(34.56, times[12] - 12 * 34.56), planets = [{ name: 'c', per: P, times }, { name: 'b', per: 17.1, times: Array.from({ length: 60 }, (_, n) => T0 + 3 + n * 17.1) }];
  const ma = matchByTimes(a, planets), mb = matchByTimes(b, planets);
  // signals that are not the planet: random periods and phases, real dips at every epoch
  let wrong = 0; const N = 2000;
  for (let k = 0; k < N; k++) { const per = 1 + 40 * rand(), t0 = T0 + per * rand(), n = Math.max(3, Math.floor(1000 / per)); if (matchByTimes({ per, t0, dur: 0.05 + 0.2 * rand(), epochs: Array.from({ length: n }, (_, e) => e) }, planets)) wrong++; }
  const plain = matchByTimes({ ...a, depths: null, errs: null }, planets);
  check('a planet with timing variations of days, folded at two wrong periods, is matched by its measured transits; other signals are not', ma && ma.name === 'c' && mb && mb.name === 'c' && wrong <= 2 && !plain,
    `folds at 34.43 and 34.56 d: ${(100 * ma.share).toFixed(0)}% and ${(100 * mb.share).toFixed(0)}% of the signal's weight in ${ma.n} and ${mb.n} of 30 epochs at measured transits (without the depths as weights: not matched); ${wrong} of ${N} unrelated signals matched`);
}

// ---- 8. the stars: a band off the others' scale, and a wrong star's magnitudes ----
{
  const rand = rng(5), gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
  const bands = ['Gaia BP', 'Gaia G', 'Gaia RP', '2MASS J', '2MASS H', '2MASS Ks', 'WISE W1', 'WISE W2'];
  const make = (off) => Array.from({ length: 60 }, () => ({ bands: bands.map((band, j) => ({ band, pivot: j, residual: 0.02 * gauss() + (band === 'WISE W2' ? off : 0) })) }));
  let falseOff = 0; for (let k = 0; k < 200; k++) falseOff += bandOffsets(make(0)).filter((b) => b.off).length;
  const o = bandOffsets(make(0.05)), w2 = o.find((b) => b.band === 'WISE W2'), st = robustStats([1, 2, 3, 4, 100]);
  const good = magnitudeCheck([{ band: 'Gaia G', mag: 11.52 }, { band: '2MASS J', mag: 10.41 }, { band: 'WISE W1', mag: 9.9 }], { 'Gaia G': 11.5, '2MASS J': 10.43 });
  const bad = magnitudeCheck([{ band: 'Gaia G', mag: 13.9 }, { band: '2MASS J', mag: 10.41 }], { 'Gaia G': 11.5, '2MASS J': 10.43 }), none = magnitudeCheck([{ band: 'Gaia G', mag: 13.9 }], {});
  check('a band 0.05 mag off the others is found over 60 stars, none in 200 samples without an offset; another star\'s magnitude is caught', w2.off && o.filter((b) => b.off).length === 1 && Math.abs(w2.median - 0.05) < 0.01 && falseOff === 0 && st.median === 3 && Math.abs(st.scatter - 1.4826) < 1e-9 && good.ok === true && good.checks.length === 2 && bad.ok === false && none.ok === null,
    `WISE W2 ${w2.median.toFixed(3)} ± ${w2.err.toFixed(3)} mag (scatter ${w2.scatter.toFixed(3)}); ${falseOff} bands flagged in 200 × 8 without an offset`);
}
// ---- 9. planning from the survey's ephemeris: a planet with timing variations, predicted years ahead ----
// Two giant planets near 4:1 (WASP-148 b and c's published elements) integrated with the N-body code; b's transits
// "observed" in three seasons of two months with 2 min errors, as TESS would; the planning entry made from them must
// predict the transits of the following three years: with the allowance for timing variations the departures are
// within the stated uncertainty as often as a normal error would be; without it they are not.
{
  const sys = { mstar: 0.954, rstar: 0.912, planets: [{ per: 8.803809, tmid: 2457957.4876, ecc: 0.208, omega: 60.6, inc: 89.3, mplanet: 0.287 }, { per: 34.524, tmid: 2457935.6, ecc: 0.1809, omega: 26.1, inc: 104.9, mplanet: 0.392 }] };
  const sim = nbody(sys, { tEnd: 2457957 + 3700, transits: true }), tr = sim.transits[0], T = Array.from(tr.t.subarray(0, tr.n));
  const rand = rng(31), gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
  const t0 = T[0], seasons = [[400, 480], [1130, 1190], [1870, 1930]], err = 2 / 1440;
  const times = T.map((t, i) => ({ epoch: i, bjd_tdb: t + err * gauss(), err, sector: 1 + seasons.findIndex(([a, b]) => t - t0 >= a && t - t0 < b) })).filter((r) => r.sector > 0);
  const a = timingAnalysis({ planet: 'two giants b', times }), e = planningEntry(a), eph = surveyEphemeris(e);
  const future = T.map((t, i) => ({ t, i })).filter((r) => r.t - t0 > 1930), pull = (te, pe, ttv) => future.map((r) => { const n = Math.round((r.t - eph.tmid) / eph.per); return (r.t - (eph.tmid + n * eph.per)) / midTimeUncertainty(n, te, pe, ttv); });
  const within = (v, k) => v.filter((x) => Math.abs(x) <= k).length / v.length, withT = pull(eph.tmidErr, eph.perErr, eph.ttvErr), without = pull(a.ephemeris.t0_err, a.ephemeris.per_err, 0);   // without: the line fit's own errors
  const amp = 0.5 * (Math.max(...a.oc.map((r) => r.oc_min)) - Math.min(...a.oc.map((r) => r.oc_min)));
  check('planning: the survey ephemeris of a planet with timing variations predicts its transits three years on within its stated uncertainty', sim.ok && a.flags.includes('excess scatter') && e.ttv_min > 5 && within(withT, 2) > 0.9 && within(withT, 1) > 0.5 && within(withT, 1) < 0.9 && within(without, 2) < 0.6,
    `${times.length} times in 3 seasons, O−C ±${amp.toFixed(0)} min, allowance ${e.ttv_min.toFixed(1)} min; ${future.length} later transits of the integration: ${(100 * within(withT, 1)).toFixed(0)}% within 1σ and ${(100 * within(withT, 2)).toFixed(0)}% within 2σ with the allowance and the seasons' term (σ ${(1440 * midTimeUncertainty(future.length, eph.tmidErr, eph.perErr, eph.ttvErr)).toFixed(0)} min at the end), ${(100 * within(without, 2)).toFixed(0)}% within 2σ with the line fit's errors alone`);
  // a quiet planet gets no allowance, and one sector is not an ephemeris to plan from
  const q = timingAnalysis({ planet: 'quiet', times: Array.from({ length: 30 }, (_, i) => ({ epoch: i * 9, bjd_tdb: 2459000 + i * 9 * 3.3 + err * gauss(), err, sector: 1 + Math.floor(i / 6) })) }), qe = planningEntry(q);
  const one = planningEntry(timingAnalysis({ planet: 'one sector', times: Array.from({ length: 7 }, (_, i) => ({ epoch: i, bjd_tdb: 2459000 + i * 3.3 + err * gauss(), err, sector: 1 })) }));
  const L = ephemerisLookup(packEphemerides([{ name: 'Two Giants b', entry: e }, { name: 'quiet', entry: qe }]));
  check('planning: no allowance without excess scatter; one sector is refused; the packed file gives the entry back by name', qe.ttv_min === 0 && surveyEphemeris(qe).ttvErr === 0 && surveyEphemeris(one) === null && Math.abs(L('two-giants b').per - e.per) < 1e-8 && Math.abs(L('TWO GIANTS B').ttv_min - e.ttv_min) < 0.01 && L('nobody') === null,
    `quiet planet: P ± ${qe.per_err.toExponential(1)} d from 30 times; one sector: ${one.n} times over ${one.span_days.toFixed(0)} d`);
}

{
  const H = surveyHeading, T = { host: 'TOI-270', planets: ['b', 'c', 'd'].map((l) => ({ name: `TOI-270 ${l}` })) };
  const got = [H({ host: 'WASP-12', planets: [{ name: 'WASP-12 b' }] }), H(T), H(T, 'toi-270 c'), H(T, 'TOI-270'), H({ host: 'TOI-216', planets: [{ name: 'TOI-216.01' }, { name: 'TOI-216.02' }] }), H({ tic: 7, planets: [] })];
  check('page heading: the planet on its own page, the system\'s planets on the system page, the host or TIC without planets', got.join('|') === 'WASP-12 b|TOI-270 b, c and d|TOI-270 c|TOI-270 b, c and d|TOI-216.01 and TOI-216.02|TIC 7', got.join(' | '));
}

{
  // the reader's reference is the latest transit: epochs 0, −1, … back from it; the line stays at the mean epoch
  const P = 3.2, T = 2459000.3, ep = [-120, -119, -80, -79, -40, -2, 0, 3, 41, 44], sig = 0.0008;
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const times = ep.map((e) => ({ epoch: e, bjd_tdb: T + P * e + sig * 2 * rnd(), err: sig, sector: 1 }));
  const a = timingAnalysis({ planet: 'x', times }), e = a.ephemeris, eLast = 44;
  const lineAt = e.t0 + e.per * (eLast - e.epoch0), sd = Math.hypot(e.t0_err, e.per_err * (eLast - e.epoch0));
  check('epochs from the latest transit: all ≤ 0, the latest 0, the product\'s numbers kept; T0 there on the line, its error with the covariance (between the uncorrelated sum and its upper bound)',
    a.oc.every((r) => r.epoch <= 0) && a.oc[a.oc.length - 1].epoch === 0 && a.oc[0].epoch === -164 && a.oc.every((r) => r.product_epoch - r.epoch === eLast) && e.epoch_last === eLast
    && Math.abs(e.t0_last - lineAt) < 1e-9 && e.t0_last_err >= sd * 0.999 && e.t0_last_err <= (e.t0_err + e.per_err * (eLast - e.epoch0)) * 1.001,
    `T0 last ${e.t0_last.toFixed(6)} ± ${(e.t0_last_err * 1440).toFixed(3)} min (at the mean epoch ± ${(e.t0_err * 1440).toFixed(3)} min)`);
}

{
  // the follow-up's two periodograms and their anti-aliased versions; what counts as prominent
  const periods = Array.from({ length: 2000 }, (_, i) => 0.5 * 1.002 ** i), at = (p) => periods.reduce((k, x, i) => (Math.abs(x / p - 1) < Math.abs(periods[k] / p - 1) ? i : k), 0), bump = (y, p, h) => { const i = at(p); if (i >= 0) y[i] = h; return y; };
  const flat = () => periods.map(() => 4);
  const s0 = bump(bump(bump(flat(), 5, 40), 10, 15), 2.5, 12), s1 = bump(bump(flat(), 7, 9), 14, 7), s2 = flat();
  const R = { span: 300, rho: 1, masked: [{ name: 'b', period: 5 }], spectrum: { periods, snr: s1 }, iterations: [{ step: 0, snr: s0 }, { step: 1, snr: s1 }, { step: 2, snr: s2, removed: { per: 7, dur: 0.1 } }],
    floor_snr: 6,
    peaks: [{ per: 7, flag: 'candidate', repeats: true, snr: 9 }, { per: 14, flag: 'alias', repeats: true, snr: 7 }, { per: 3.3, flag: 'candidate', repeats: false, snr: 8 }, { per: 1.1, flag: 'threshold', snr: 12, snr_robust: 11 },
      { per: 5, flag: 'residue', snr: 30, snr_robust: 29 }, { per: 2.2, flag: 'threshold', snr: 20, snr_robust: 2 }, { per: 0.8, flag: 'threshold', snr: 5.5 },
      { per: 60, flag: 'candidate', repeats: true, snr: 9, transits: 2 }, { per: 40, flag: 'threshold', snr: 9, snr_robust: 8, transits: 5, floor_snr: 9.5 }, { per: 41, flag: 'threshold', snr: 5, snr_robust: 8, transits: 5, floor_snr: 4 }] };
  const V = residualViews(R), o = V.observed.snr_clean, c = V.residual.snr_clean;
  const one = residualViews({ ...R, iterations: R.iterations.slice(0, 2) });
  check('anti-aliased periodograms: as observed, the known planet\'s 2P and P/2 go and its own peak stays; with it out, the strongest dip\'s 2P goes and the dip stays; with no dip taken out the two are equal; prominent: above the threshold also without its strongest transit, or a candidate in every season that is not an alias, with three transits or more and above the noise near its period (its own floor where it has one, else that of the whole search); never a residue of a known planet; a dip from pairs of single events only with its SNR without the strongest transit at 7.1',
    o[at(5)] === 40 && o[at(10)] === 4 && o[at(2.5)] === 4 && c[at(7)] === 9 && c[at(14)] === 4 && one.residual.snr_clean.every((v, i) => v === s1[i]) && V.prominent.map((p) => p.per).join() === '7,1.1,41' && !isProminent(null) && isProminent(R.peaks[6]) && !isProminent(R.peaks[6], 6)
      && !isProminent({ flag: 'candidate', repeats: true, snr: 9, snr_robust: 5, transits: 3, from_pairs: true }, 6) && isProminent({ flag: 'candidate', repeats: true, snr: 9, snr_robust: 8, transits: 3, from_pairs: true }, 6),
    `observed at P, 2P, P/2: ${o[at(5)]}, ${o[at(10)]}, ${o[at(2.5)]}; residual at the dip and its 2P: ${c[at(7)]}, ${c[at(14)]}`);
}

{
  // the reader of a system for MCP and Python: fits side by side, T0 at the latest transit, the follow-up's dips
  const q = (m, a = 0.01) => ({ median: m, lo: m - a, hi: m + a, best: m });
  const fitP = { rprs: q(0.1, 0.001), depth_ppm: q(10000, 100), inc: q(88), b: q(0.3), ars: q(10), t14_h: q(2.5), ld0: q(0.4), ld1: q(0.2), rho_star: q(1.4), per: q(3.2, 1e-6), t0: q(2459000.1, 1e-4), t0_last: q(2459300.1, 2e-4) };
  const S = { host: 'Test-1', tic: 42, star: null, planets: [{ name: 'Test-1 b', fit: { status: 'ok', windows: 9, points: 900, parameters: fitP, individual: { status: 'ok', n: 9, parameters: { rprs: { median: 0.101, scatter: 0.002, n: 9 } } }, star: { mstar: [1, 0.1], rstar: [1, 0.1] }, priors: { ld: { u: [0.4, 0.2], sigma: 0.1 } } },
    timing: { status: 'ok', n: 9, sectors: 2, span_days: 300, rms_min: 1, median_err_min: 1, flags: [], ephemeris: { per: 3.2, per_err: 1e-6, t0: 2459150.1, t0_err: 1e-4, chi2r: 1, t0_last: 2459300.1, t0_last_err: 2e-4, epoch_last: 47 }, oc: [{ epoch: -1, t: 2459296.9, oc_min: 0.5, err_min: 1, sector: 2 }, { epoch: 0, t: 2459300.1, oc_min: -0.2, err_min: 1, sector: 2 }] } }],
    followup: { residual: { floor_snr: 5, masked: [{ name: 'Test-1 b' }], peaks: [{ per: 7.5, t0: 2459001.2, dur: 0.1, depth: 4e-4, err: 7e-5, snr: 6.4, snr_robust: 5.8, transits: 20, flag: 'candidate', repeats: true }, { per: 1.07, flag: 'alias', repeats: false }] } } };
  const sm = surveySummary(S), P0 = sm.planets[0];
  const files = { '/site/survey/index.json': { systems: [{ tic: 42, host: 'Test-1', planets: ['Test-1 b'] }] }, '/site/survey/systems/42.json': S, 'https://repo/index.json': { systems: [{ tic: 7, host: 'Other', planets: ['Other b'] }] }, 'https://repo/systems/7.json': { ...S, host: 'Other', tic: 7 } };
  const getJson = async (u) => files[u] ?? null;
  const [a, b, none] = await Promise.all([surveySystem('test-1b', { getJson, siteRoots: ['/site/'], bases: ['https://repo/'] }), surveySystem('TIC 7', { getJson, siteRoots: ['/site/'], bases: ['https://repo/'] }), surveySystem('Nobody', { getJson, siteRoots: ['/site/'], bases: ['https://repo/'] })]);
  check('survey_system\'s reader: the fit of all transits beside the median of the single fits, T0 at the latest transit (epoch 0), the prominent dip with what opens its follow-up; found by planet on the site, by TIC in the data repository (unreviewed), null when absent',
    P0.fit.all_transits.rprs.value === 0.1 && P0.fit.single_transits.rprs.median === 0.101 && P0.fit.single_transits.n === 9 && P0.fit.t0_latest_transit.value === 2459300.1 && P0.ephemeris.t0_latest === 2459300.1 && P0.oc[1].epoch === 0
    && sm.followup.prominent.length === 1 && sm.followup.prominent[0].open.params.signal.startsWith('7.500000,2459001.200000,2.400,') && /latest transit/.test(sm.facts) && /fitted on its own/.test(sm.facts)
    && a && a.host === 'Test-1' && !a.unreviewed && b && b.host === 'Other' && b.unreviewed && none === null);
}

// ---- the long baseline: WASP-12 b's decay against numpy and the published values; injections; one offset set ----
{
  const fx = fixture('wasp12_baseline_times'), ref = JSON.parse(readFileSync(new URL('./baseline_reference.json', import.meta.url), 'utf8')), B = baselineAnalysis(fx.times, fx.ephemeris), Q = B.quadratic, pub = ref.published;
  const qs = tidalQuality(Q.dPdt_ms_yr / (365.25 * 86400e3), 1.47 * 9.5458e-4 / 1.434, 3.039), yee = tidalQuality(-29e-3 / (365.25 * 86400), 1.47 * 9.5458e-4 / 1.434, 3.039);
  check('WASP-12 b, TESS and literature times together: dP/dt, its error and ΔBIC equal numpy\'s weighted least squares; within 2σ of Yee et al. 2020 and Wong et al. 2022; flagged as a decay candidate also without any one paper; Q′★ from Yee et al.\'s rate is their 1.75e5',
    B.status === 'ok' && B.n === ref.n && Math.abs(Q.dPdt_ms_yr - ref.quadratic.dPdt_ms_yr) < 1e-3 && Math.abs(Q.err_ms_yr / ref.quadratic.err_ms_yr - 1) < 1e-3 && Math.abs(Q.d_bic - ref.quadratic.d_bic) < 0.05 && Math.abs(B.linear.per - ref.linear.per) < 1e-10
      && Math.abs(Q.dPdt_ms_yr - pub.yee2020.dPdt_ms_yr) < 2 * Math.hypot(Q.err_ms_yr, pub.yee2020.err) && Math.abs(Q.dPdt_ms_yr - pub.wong2022.dPdt_ms_yr) < 2 * Math.hypot(Q.err_ms_yr, pub.wong2022.err)
      && B.flags.includes('decay candidate') && Q.sigma_min > 5 && Q.without.length >= 5 && Math.abs(yee / pub.yee2020.q_star - 1) < 0.02,
    `${B.n} times over ${B.span_years.toFixed(1)} yr (${Object.entries(B.groups).map(([k, v]) => `${k} ${v}`).join(', ')}): dP/dt ${Q.dPdt_ms_yr.toFixed(2)} ± ${Q.err_ms_yr.toFixed(2)} ms/yr (numpy ${ref.quadratic.dPdt_ms_yr.toFixed(2)} ± ${ref.quadratic.err_ms_yr.toFixed(2)}; Yee et al. 2020 ${pub.yee2020.dPdt_ms_yr} ± ${pub.yee2020.err}; Wong et al. 2022 ${pub.wong2022.dPdt_ms_yr} ± ${pub.wong2022.err}), ΔBIC ${Q.d_bic.toFixed(0)}, at least ${Q.sigma_min.toFixed(1)}σ without any one of ${Q.without.length} papers; P/|dP/dt| ${Q.timescale_myr.toFixed(2)} Myr; Q′★ ${qs.toExponential(2)} (${yee.toExponential(2)} at Yee et al.'s rate)`);
  // injections: three sets over 12 years, a constant period or a shrinking one; and one set with a clock offset of 2 min
  const R = rng(7), g = () => Math.sqrt(-2 * Math.log(R() + 1e-12)) * Math.cos(2 * Math.PI * R()), per = 1.3, sim = (dPdt, offset = 0) => { const out = []; for (const [lo, hi, data, ref2, off] of [[0, 400, 'literature', 'Paper A', 0], [1200, 1700, 'literature', 'Paper B', offset], [3000, 3370, 'TESS', 'ESL TESS survey', 0]]) for (let E = lo; E < hi; E += 9) out.push({ t: 2455000 + per * E + 0.5 * dPdt * per * E * E + off + 0.0004 * g(), err: 0.0004, data, ref: ref2 }); return out; };
  const rate = -50e-3 / (365.25 * 86400), flat = baselineAnalysis(sim(0), { t0: 2455000, per }), dec = baselineAnalysis(sim(rate), { t0: 2455000, per }), off = baselineAnalysis(sim(0, 2 / 1440), { t0: 2455000, per });
  const out1 = sim(0); out1[5].t += 0.02; const clip = baselineAnalysis(out1, { t0: 2455000, per });
  check('injections over 12 years in three sets: a constant period is not flagged; −50 ms/yr is recovered within 2σ and flagged; a 2-minute clock offset of the middle set bends the times but is not flagged, because the curvature does not stay without that set; a 29-minute outlier is left out',
    !flat.flags.length && Math.abs(flat.quadratic.sigma) < 3 && dec.flags.includes('decay candidate') && Math.abs(dec.quadratic.dPdt_ms_yr + 50) < 2 * dec.quadratic.err_ms_yr && off.quadratic.sigma > BASELINE_LIMITS.sigma && !off.flags.length && off.notes.some((x) => /not flagged/.test(x)) && clip.n_clipped === 1 && !clip.flags.length
      && baselineAnalysis(sim(0).slice(0, 2), { t0: 2455000, per }).status === 'too few' && tidalQuality(1e-10, 1e-3, 3) === null,
    `constant: ${flat.quadratic.dPdt_ms_yr.toFixed(1)} ± ${flat.quadratic.err_ms_yr.toFixed(1)} ms/yr; −50 injected: ${dec.quadratic.dPdt_ms_yr.toFixed(1)} ± ${dec.quadratic.err_ms_yr.toFixed(1)}; offset set: ${off.quadratic.dPdt_ms_yr.toFixed(1)} ± ${off.quadratic.err_ms_yr.toFixed(1)} (${off.quadratic.sigma.toFixed(1)}σ, ${off.quadratic.sigma_min.toFixed(1)}σ without it)`);
}

// ---- the peaks of a periodogram above its own local level (localPeaks) ----
// Reference: a made spectrum. The level rises with log period from 3 to 9 (as the survey's spectra do), Gaussian
// scatter of 0.5 on it, one peak 4 above the level at 2.4 d; and the same without the peak, 200 times, for the rate
// at which noise alone passes.
{
  const { localPeaks, PEAK_SIGMA } = await import('../src/core/survey.js');
  const R = rng(5), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R()), n = 1500, periods = Array.from({ length: n }, (_, i) => 100 * (0.5 / 100) ** (i / (n - 1)));
  const made = (peak) => periods.map((p) => 3 + 6 * (Math.log10(p / 0.5) / Math.log10(200)) + 0.5 * g() + (peak && Math.abs(p / 2.4 - 1) < 0.004 ? 4 : 0));
  const A = localPeaks(periods, made(true)), hit = A.peaks.find((p) => Math.abs(p.per / 2.4 - 1) < 0.01), i24 = periods.findIndex((p) => p < 2.4);
  let falseP = 0, trials = 200; for (let k = 0; k < trials; k++) falseP += localPeaks(periods, made(false)).peaks.length;
  const flat = made(true).filter((v, i) => v > 9 - 1e-9 || Math.abs(periods[i] / 2.4 - 1) < 0.004).length;
  check('a peak 4 above a rising level is found, and noise alone gives none in most spectra', !!hit && hit.excess >= PEAK_SIGMA && A.peaks.length <= 2 && falseP <= 0.1 * trials,
    `at ${hit ? hit.per.toFixed(3) : '-'} d: SNR ${hit ? hit.snr.toFixed(1) : '-'}, ${hit ? hit.above.toFixed(1) : '-'} above a level of ${A.trend[i24].toFixed(2)} (scatter ${A.scatter[i24].toFixed(2)}; made 0.5), ${hit ? hit.excess.toFixed(1) : '-'} scatters; ${falseP} peaks in ${trials} spectra without one; one threshold at the long end's level (9) would pass ${flat} of the ${n} points`);
  const withGap = made(true).map((v, i) => (periods[i] > 4 && periods[i] < 5 ? null : v)), B = localPeaks(periods, withGap);
  check('ranges that were not searched are skipped', B.level.every((v, i) => (withGap[i] === null) === (v === null)) && B.peaks.some((p) => Math.abs(p.per / 2.4 - 1) < 0.01));
  // a step in the level (where the survey's spectra change from a grid to pairs of dips): the level beside it is not raised
  const step = made(false).map((v, i) => (periods[i] > 40 ? v - 3 : v)), i39 = periods.findIndex((p) => p < 39), C0 = localPeaks(periods, step), C1 = localPeaks(periods, step, { breaks: [40] });
  check('with a break at a step of 3 in the level, the scatter beside it is the made one (without the break it is not)', C1.scatter[i39] < 0.8 && C0.scatter[i39] > 2 * C1.scatter[i39] && C1.peaks.length === 0,
    `scatter at 39 d: ${C1.scatter[i39].toFixed(2)} with the break, ${C0.scatter[i39].toFixed(2)} without (made 0.5)`);
}


// ---- a planet's times from several missions on one count (mergeProducts) ----
{
  const per = 3.2130598, t0 = 2455000.123, R = rng(77), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R());
  const make = (mission, E0, E1, zero, err, tag) => ({ planet: 'X b', host: 'X', tic: 1, mission, ephemeris: { per: per + 2e-6, tmid: t0 + zero * per }, times: Array.from({ length: E1 - E0 }, (_, i) => ({ epoch: E0 + i - zero, bjd_tdb: t0 + (E0 + i) * per + err * g(), err, sector: tag + (i % 3), bad: i === 2 ? ['low signal'] : [], flags: [] })) });
  const K = make('Kepler', 0, 400, 0, 0.0003, 1), T = make('TESS', 1130, 1160, 1140, 0.0008, 14), M = mergeProducts([T, K]);
  const dE = M.times.map((r) => Math.round((r.bjd_tdb - t0) / per) - r.epoch), A = timingAnalysis(M);
  check('times of two missions counted on one line: every epoch the true one (up to one offset)', new Set(dE).size === 1 && M.ambiguous === 0 && M.times.length === 430 && M.missions.find((m) => m.mission === 'Kepler').kept === 399, `${M.times.length} times, offset ${dE[0]}; Kepler ${M.missions.find((m) => m.mission === 'Kepler').kept} kept, TESS ${M.missions.find((m) => m.mission === 'TESS').kept}`);
  check('the joint ephemeris is the injected one within 3σ, and its period error is smaller than that of Kepler alone', A.status === 'ok' && Math.abs(A.ephemeris.per - per) < 3 * A.ephemeris.per_err && A.ephemeris.per_err < 0.9 * timingAnalysis(K).ephemeris.per_err && M.times[0].sector === 'Q1' && M.times[M.times.length - 1].sector.startsWith('S'), `P ${A.ephemeris.per.toFixed(8)} ± ${A.ephemeris.per_err.toExponential(1)} d against ${per}; Kepler alone ± ${timingAnalysis(K).ephemeris.per_err.toExponential(1)}`);
  check('no product with two kept times: nothing to merge', mergeProducts([{ planet: 'Y', times: [{ epoch: 0, bjd_tdb: 1, err: 0.001, bad: ['low signal'] }] }]) === null && mergeProducts([]) === null);
}

// ---- the O − C of a planet found sector by sector (sectorTiming): the sectors' mid-times on a line, the one far off left out ----
{
  const P = 38.95, t0 = 2455047.3, rows = [0, 2, 5, 11, 13, 16, 18, 21, 23, 25, 28, 30, 33].map((E, i) => ({ sector: 3 + i, epoch: E, t: t0 + P * E + 0.004 * ((i * 7) % 5 - 2), err_min: 8.6, detected: true }));
  rows.push({ sector: 17, epoch: 34, t: t0 + P * 33 + 49.2, err_min: 8.6, detected: true }, { sector: 18, epoch: 36, t: t0 + P * 36, err_min: 8.6, detected: false });
  const T = sectorTiming({ mode: 'sectors', ephemeris: { per: 39.11, oc: rows } });
  check('sector mid-times: a sector 1.26 orbits after the one before is left out, one below its control is not used, the period is the line\'s', T.status === 'ok' && T.n === 13 && T.left_out.length === 1 && T.left_out[0] === 17 && Math.abs(T.ephemeris.per - P) < 1e-3,
    `${T.n} times, left out sector ${T.left_out.join(', ')}; P ${T.ephemeris.per.toFixed(4)} d`);
  check('a planet not found sector by sector has no sector O − C', sectorTiming({ mode: 'folded', ephemeris: { per: 3, oc: [] } }) === null && sectorTiming(null) === null);
}
process.exit(ok ? 0 : 1);
