// The survey's timing stage (src/core/survey.js): the ephemeris, chi-square probability and curvature against numpy
// and scipy (test/make_survey_reference.py); how often noise is flagged; injected signals; systems with known TTVs.
import { readFileSync } from 'node:fs';
import { timingAnalysis, chi2Tail, keptTimes, SURVEY_LIMITS, matchByTimes, bandOffsets, magnitudeCheck, robustStats } from '../src/core/survey.js';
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
process.exit(ok ? 0 : 1);
