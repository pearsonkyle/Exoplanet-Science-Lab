// Gaia DR4 rotation and variability (src/core/rotation.js) against independent references:
//  1. the bulk repository's layout: region paths, the file index, the file each fixture star was read from;
//  2. the archive's CSV (arrays in parentheses) and the hosts bundle;
//  3. light curves, periods, FAPs and amplitudes against numpy + astropy (test/make_rotation_reference.py) on the
//     epoch rows of 13 hosts (test/fixtures/gaia-dr4/, from the bulk repository);
//  4. periods against the literature (dense light curves: Kepler, K2, CoRoT, TESS, ground) and against DR4's own table;
//  5. injections on the real Gaia sampling of those 13 stars: how often a spot signal's period comes back;
//  6. the variability as an error for magnitudes of other epochs (variabilityErrors) and its use in fitSed.
// ESL_LIVE=1 also reads HD 189733 from the bulk repository and compares the rows with the fixture.
import { readFileSync } from 'node:fs';
import { regionPath, epochFileIndex, epochFilesOf, parseTapCsv, parseArray, rotationRowFrom, hostRow, cleanEpochs, rotationPeriod, variability, variabilityErrors, detrendWindows, sinusoidAt, fold, readEpochPhotometry, BANDS } from '../src/core/rotation.js';
import { makeRng } from '../src/core/stats.js';
let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ref = JSON.parse(read('./rotation_reference.json')).stars, fx = JSON.parse(read('./fixtures/gaia-dr4/stars.json')).stars;
const bundle = JSON.parse(read('../public/rotation/hosts.json')), index = JSON.parse(read('../public/rotation/epoch_files.json'));
const ex = (x) => x.toExponential(1), rows = (s) => JSON.parse(read(`./fixtures/gaia-dr4/${fx[s].file}`));

// --- 1. layout of the bulk repository
{
  // the region path is the level-12 nested HEALPix index in base 4 behind the base pixel: build one from its parts
  const base = 6, digits = [3, 1, 2, 0, 3, 0, 2, 3, 2, 3, 3, 2], hp = digits.reduce((h, d) => h * 4n + BigInt(d), BigInt(base)), id = (hp << 35n) + 12345n;
  check('region path: base pixel in hex, then one base-4 digit per level', regionPath(id) === '6' + digits.join(''), regionPath(id));
  check('region path of base pixel 11 is "B"', regionPath((11n << 59n) + 1n).startsWith('B'));
  const idx = epochFileIndex(['./data/region=631/sector_001/EpochPhotometry_631_001_001.parquet\t11', './data/region=631/sector_001/EpochPhotometry_631_001_002.parquet\t12', './data/region=631/sector_002/EpochPhotometry_631_002_001.parquet\t21'].join('\n'));
  const names = epochFilesOf(idx, '3946945413106333696');
  check('file index: sizes per sector, names rebuilt in source_id order', JSON.stringify(idx.regions) === '{"631":[[11,12],[21]]}' && names.length === 3 && names[2].path === 'data/region=631/sector_002/EpochPhotometry_631_002_001.parquet' && names[2].bytes === 21, names.map((x) => x.path).join(' '));
  let found = 0, n = 0;
  for (const [s, v] of Object.entries(fx)) { const f = rows(s).file; n++; if (f && (epochFilesOf(index, v.dr4) || []).some((x) => x.path === f)) found++; }
  check('each fixture star was read from a file of its own region in the shipped index', found === n, `${found} of ${n}`);
  const total = Object.values(index.regions).reduce((s, a) => s + a.reduce((x, y) => x + y.length, 0), 0);
  check('the shipped index lists the repository\'s 33,470 files in 1,788 regions', total === 33470 && Object.keys(index.regions).length === 1788, `${total} files`);
}

// --- 2. the archive's CSV and the bundle
{
  check('arrays in parentheses, NaN as null', JSON.stringify(parseArray('(1.5, NaN, -2e-3)')) === '[1.5,null,-0.002]');
  const t = parseTapCsv(read('./fixtures/gaia-dr4/rotation_rows.csv')), r = rotationRowFrom(t.find((x) => x.source_id === '1827242816201846144'));
  const b = hostRow(bundle, { host: 'HD 189733' }), close = (a, c) => Math.abs(a - c) <= 1e-5 * Math.abs(c);
  check('HD 189733: the bundle row equals the archive\'s (to its six digits)', b && b.dr4 === '1827242816201846144' && close(b.rotation.best_rotation_period, r.best_rotation_period) && b.rotation.segments_rotation_period.length === r.num_segments && b.rotation.segments_rotation_period.every((v, i) => (v == null ? r.segments_rotation_period[i] == null : close(v, r.segments_rotation_period[i]))), `P = ${r.best_rotation_period.toFixed(3)} d, ${r.num_segments} segments`);
  check('look-up by DR3 id and by DR4 id give the same row', hostRow(bundle, { dr3: '1827242816201846144' })?.host === 'HD 189733' && hostRow(bundle, { dr4: '1827242816201846144' })?.host === 'HD 189733');
  const m = bundle.meta.counts;
  check('bundle: hosts, DR4 matches, rotation rows', m.hosts > 4000 && m.dr4 > 0.9 * m.hosts && m.rotation > 1000, JSON.stringify(m));
}

// --- 3. against numpy + astropy
const L = {}, R = {};
{
  const w = { n: 0, t: 0, med: 0, P: 0, pow: 0, gpow: 0, fap: 0, rms: 0, ptp: 0, fit: 0 };
  for (const s of Object.keys(ref)) {
    const c = ref[s], lc = (L[s] = cleanEpochs(rows(s).rows));
    for (const B of BANDS) { const v = c.variability[B]; if (lc[B].n !== v.n) w.n++; w.t = Math.max(w.t, Math.abs(lc[B].t[0] - v.t0) * 86400, Math.abs(lc[B].t[lc[B].n - 1] - v.t_last) * 86400); }
    const r = (R[s] = rotationPeriod(lc));
    w.P = Math.max(w.P, Math.abs(r.period / c.period - 1)); w.pow = Math.max(w.pow, Math.abs(r.power - c.power) / c.power); w.fap = Math.max(w.fap, Math.abs(Math.log10(r.fap) - Math.log10(c.fap_g)));
    const g = r.perBand.G; for (const [f, p] of c.g_power_at) { const i = r.freqs.findIndex((x) => Math.abs(x - f) <= 1e-12 * f); w.gpow = Math.max(w.gpow, i < 0 ? 1 : Math.abs(g[i] - p)); }
    const v = variability(lc, r.period);
    for (const B of BANDS) { const a = v[B], b = c.variability[B]; w.med = Math.max(w.med, Math.abs(a.median - b.median)); w.rms = Math.max(w.rms, Math.abs(a.rms - b.rms)); w.ptp = Math.max(w.ptp, Math.abs(a.ptp - b.ptp)); w.fit = Math.max(w.fit, Math.abs(a.ptp_fit - b.ptp_fit)); }
  }
  const N = Object.keys(ref).length;
  check(`epochs kept per band equal numpy's (${N} stars, 3 bands)`, w.n === 0, `${w.n} differ`);
  check('BJD_TDB of the first and last epochs equal astropy\'s TCB -> TDB', w.t < 1e-3, `max ${w.t.toFixed(5)} s`);
  check('median magnitudes equal', w.med < 1e-9, `max ${ex(w.med)} mag`);
  check('G periodogram equals astropy LombScargle at five frequencies per star', w.gpow < 1e-8, `max |dP| ${ex(w.gpow)}`);
  check('periods (highest peak of the bands\' average) equal astropy\'s', w.P < 1e-9, `max rel ${ex(w.P)}`);
  check('peak power equals astropy\'s', w.pow < 1e-8, `max rel ${ex(w.pow)}`);
  check('Baluev FAP of G equals astropy\'s', w.fap < 1e-3, `max |dlog10| ${ex(w.fap)}`);
  check('rms beyond the errors, 5-95 % range and sinusoid peak-to-peak equal numpy\'s', w.rms < 1e-9 && w.ptp < 1e-9 && w.fit < 1e-8, `max ${ex(Math.max(w.rms, w.ptp, w.fit))} mag`);
}

// --- 4. against the literature and DR4's table
{
  const lit = Object.entries(ref).filter(([, c]) => c.literature), within = (P, Q) => Math.abs(P / Q - 1) < 0.05;
  const ours = lit.filter(([s, c]) => within(R[s].period, c.literature[0])).map(([s]) => s), top5 = lit.filter(([s, c]) => R[s].peaks.some((p) => within(p.period, c.literature[0]))).map(([s]) => s);
  const dr4 = lit.filter(([, c]) => c.dr4_period > 0 && within(c.dr4_period, c.literature[0])).map(([s]) => s), dr4any = lit.filter(([, c]) => c.dr4_period > 0).length;
  for (const [s, c] of lit) console.log(`      ${s.padEnd(10)} literature ${c.literature[0].toFixed(3)} d   ours ${R[s].period.toFixed(3)} d (FAP ${ex(R[s].fap)})   DR4 ${c.dr4_period > 0 ? c.dr4_period.toFixed(3) + ' d' : 'none'}`);
  check('our period is the literature\'s (within 5 %) for HD 189733, AU Mic and TOI-837 (3 of 8; the rule was chosen on these)', ours.length === 3 && ['HD 189733', 'AU Mic', 'TOI-837'].every((s) => ours.includes(s)), ours.join(', '));
  check('where the highest peak is wrong, the literature\'s period is not among the next four either (3 of 8 in the top five)', top5.length === 3, top5.join(', '));
  check(`DR4's best_rotation_period is the literature's for none of the ${dr4any} with a period (AU Mic at half)`, dr4.length === 0 && Math.abs(ref['AU Mic'].dr4_period / 4.863 - 0.5) < 0.03, `${dr4.length} of ${dr4any}`);
  const wrongDetections = lit.filter(([s, c]) => R[s].detected && !within(R[s].period, c.literature[0])).map(([s]) => s);
  check('FAP below 1e-3 at a wrong period happens (K2-33, WASP-10): the FAP is not a test of being right on Gaia\'s sampling', wrongDetections.length === 2, wrongDetections.join(', '));
}

// --- 5. injections on the real sampling: sinusoid (coherent) and spots whose phase is drawn again every 90 d (evolving)
{
  const R0 = makeRng(20261218), rng = () => R0.next(), gauss = () => R0.normal();
  const periods = [1.3, 2.9, 4.8, 7.5, 11.9, 20], A = 0.008, rec = { coherent: 0, evolving: 0 }; let n = 0;
  const table = {};
  for (const s of Object.keys(ref)) for (const P of periods) for (const kind of ['coherent', 'evolving']) {
    const lc = {}, ph = []; for (let k = 0; k < 40; k++) ph.push(2 * Math.PI * rng());
    for (const B of BANDS) { const src = L[s][B], amp = B === 'BP' ? 1.25 * A : B === 'RP' ? 0.8 * A : A; lc[B] = { t: src.t, err: src.err, n: src.n, mag: src.t.map((t, i) => { const blk = kind === 'evolving' ? Math.floor((t - src.t[0]) / 90) : 0; return 10 + amp * Math.sin((2 * Math.PI * t) / P + ph[blk]) + Math.hypot(src.err[i], 0.002) * gauss(); }) }; }
    const r = rotationPeriod(lc), hit = Math.abs(r.period / P - 1) < 0.05;
    if (kind === 'coherent') n++; rec[kind] += hit ? 1 : 0; (table[P] ??= { coherent: 0, evolving: 0 })[kind] += hit ? 1 : 0;
  }
  console.log('      recovered of 13 stars, 8 mmag semi-amplitude in G:   P (d)  ' + periods.map((P) => `${P}: ${table[P].coherent}/${table[P].evolving}`).join('   ') + '   (coherent/evolving)');
  check('a coherent 8 mmag signal comes back on Gaia\'s sampling in at least 90 % of injections', rec.coherent >= 0.9 * n, `${rec.coherent} of ${n}`);
  check('spots whose phase jumps every 90 d: recovered far less often (the real stars\' 3 of 8 lie between the two cases)', rec.evolving < 0.5 * rec.coherent && rec.evolving / n < 3 / 8 && rec.coherent / n > 3 / 8, `${rec.evolving} of ${n}`);
}

// --- 6. the variability as an error for other epochs
{
  const v = { G: { rms: 0.01 }, BP: { rms: 0.014 }, RP: { rms: 0.008 } }, piv = { 'Gaia G': 0.62, 'Gaia BP': 0.51, 'Gaia RP': 0.78, 'Tycho BT': 0.42, 'Tycho VT': 0.53, '2MASS J': 1.24, 'WISE W2': 4.6, 'Sloan r': 0.6218 };
  const o = variabilityErrors(Object.keys(piv).map((b) => ({ band: b, mag: 8, err: 0.02 })), v, (b) => piv[b]), at = (b) => o.find((x) => x.band === b).var;
  check('Gaia\'s own mean magnitudes get no variability term', at('Gaia G') === 0 && at('Gaia BP') === 0 && at('Gaia RP') === 0);
  check('bluer than BP: BP\'s rms; redder than RP: RP\'s; at G\'s pivot: G\'s', at('Tycho BT') === 0.014 && at('2MASS J') === 0.008 && at('WISE W2') === 0.008 && Math.abs(at('Sloan r') - 0.01) < 1e-12);
  check('between the pivots: linear in wavelength', Math.abs(at('Tycho VT') - (0.014 + ((0.53 - 0.511) / (0.6218 - 0.511)) * (0.01 - 0.014))) < 1e-12, at('Tycho VT').toFixed(5));
}

// --- small pieces: detrending, sinusoid, fold
{
  const t = Array.from({ length: 200 }, (_, i) => i * 3.1), e = t.map(() => 0.001), y = t.map((x) => 5 + (x > 300 ? 0.1 : 0) + 0.02 * Math.cos((2 * Math.PI * (x - 1.7)) / 7.3));
  const d = detrendWindows(t, y, e, 300), s = sinusoidAt(t, d.y, e, 7.3), f = fold({ t, mag: y, err: e }, 7.3, 1.7);
  check('window means taken out, sinusoid amplitude and time of faintest recovered', d.windows.length === 3 && Math.abs(s.amp - 0.02) < 1e-3 && (() => { const d = (((s.tFaint - 1.7) % 7.3) + 7.3) % 7.3; return Math.min(d, 7.3 - d) < 0.05; })(), `amp ${s.amp.toFixed(4)}`);
  check('fold: phases in [0, 1), phase 0 at t0', f.phase.every((p) => p >= 0 && p < 1) && Math.abs(f.phase[0] - (((0 - 1.7) / 7.3) % 1 + 1)) < 1e-12);
  let threw = 0; try { rotationPeriod({ t: [1, 2, 3], mag: [1, 1, 1], err: [1, 1, 1] }); } catch { threw++; }
  check('too few epochs are refused', threw === 1);
}

if (process.env.ESL_LIVE) {
  const got = await readEpochPhotometry('1827242816201846144', { index }), want = rows('HD 189733');
  check('live: HD 189733 read again from the bulk repository equals the fixture', got.rows.length === want.rows.length && got.file === want.file && got.rows.every((r, i) => r.transit_id === want.rows[i].transit_id && r.g_flux === want.rows[i].g_flux), `${got.rows.length} rows from ${got.file}`);
}

process.exit(ok ? 0 : 1);
