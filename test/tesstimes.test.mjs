// The ESL TESS timing survey (src/core/tesstimes.js, tools/tess/tess_times.mjs, the `esl-tess` timing source).
// References: injected transits with known mid-times (the truth); Ivshina & Winn 2022 and Wang et al. 2024, who
// measured the same TESS transits independently (public/timing/); the published decay of WASP-12 b (Wang et al. 2024,
// -30.19 ± 0.92 ms/yr).
import { existsSync, readFileSync } from 'node:fs';
import { makeTransit } from '../src/core/transit.js';
import { rng } from '../src/core/lcprep.js';
import { measureTimes, betaFactor, flagTimes } from '../src/core/tesstimes.js';
import { parseEslTess, uniqueTimes, timesCount, readTimingIndex, timingOf, TIMING_SOURCES } from '../src/core/timesources.js';
import { fitEphemeris, assignEpochs, MS_PER_YEAR } from '../src/core/ephemeris.js';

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
process.exit(ok ? 0 : 1);
