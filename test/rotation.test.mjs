// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR4 rotation and variability (src/core/rotation.js) against independent references:
//  1. the bulk repository's layout: region paths, the file index, the file each fixture star was read from;
//  2. the archive's CSV (arrays in parentheses) and the hosts bundle;
//  3. light curves, periods, FAPs and amplitudes against numpy + astropy (test/make_rotation_reference.py) on the
//     epoch rows of 13 hosts (test/fixtures/gaia-dr4/, from the bulk repository);
//  4. periods against the literature (dense light curves: Kepler, K2, CoRoT, TESS, ground) and against DR4's own table;
//  5. injections on the real Gaia sampling of those 13 stars: how often a spot signal's period comes back;
//  6. the variability as an error for magnitudes of other epochs (variabilityErrors) and its use in fitSed;
//  7. dense light curves (segmentsFrom, acfPeriod, denseRotation) against numpy + astropy on two synthetic light curves
//     and on TESS PDCSAP and ZTF segments of the same hosts (test/fixtures/dense-rotation/), and their periods against
//     the literature: TESS 30-min sectors, ZTF nights (test/rotation_dense_reference.json);
//  8. the wrappers the survey stage (tools/survey/rotation.mjs) and the Star page use: tessRotation (authors, the
//     cautions on long periods), parseZtfCsv, ztfRotation on a synthetic ZTF table, rotationSummary's choice.
// ESL_LIVE=1 also reads HD 189733 from the bulk repository and compares the rows with the fixture.
import { readFileSync } from 'node:fs';
import { regionPath, epochFileIndex, epochFilesOf, parseTapCsv, parseArray, rotationRowFrom, hostRow, cleanEpochs, rotationPeriod, variability, variabilityErrors, detrendWindows, sinusoidAt, fold, readEpochPhotometry, BANDS, segmentsFrom, denseRotation, seasonsOf, DENSE_BIN, tessRotation, parseZtfCsv, ztfRotation, rotationSummary, ZTF_EXCLUDE } from '../src/core/rotation.js';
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

// --- 7. dense light curves (TESS, ZTF) against numpy + astropy, then against the literature
{
  const D = JSON.parse(read('./rotation_dense_reference.json')), rel = (a, b) => (a == null || b == null ? (a == b ? 0 : Infinity) : Math.abs(a / b - 1));
  const same = (A, B) => { let worst = 0, flags = 0; if (A.segments.length !== B.segments.length) return { worst: Infinity, flags: Infinity };
    A.segments.forEach((a, i) => { const b = B.segments[i]; worst = Math.max(worst, rel(a.ls, b.ls), rel(a.lsPower, b.lsPower), rel(a.acf, b.acf), rel(a.range, b.range)); if (a.detected !== b.detected || a.acfAgrees !== b.acfAgrees || a.n !== b.n) flags++; });
    worst = Math.max(worst, rel(A.period, B.period)); if (A.detected !== B.detected || A.agree !== B.agree || A.reliable !== B.reliable) flags++; return { worst, flags }; };
  const T = D.synthetic.tess, G = D.synthetic.ground;
  const segT = segmentsFrom(T.input), segG = segmentsFrom(G.input, { bin: 1, origin: 0, minBins: 15, clip: Infinity });
  const binOk = segT.length === T.segments.length && segT.every((g, i) => g.t.length === T.segments[i].n && Math.abs(g.f.reduce((a, b) => a + b, 0) - T.segments[i].sum) < 1e-9 && T.segments[i].t.every((v, k) => Math.abs(v - g.t[k]) < 1e-9))
    && segG.length === G.segments.length && segG.every((g, i) => g.t.length === G.segments[i].n && Math.abs(g.f.reduce((a, b) => a + b, 0) - G.segments[i].sum) < 1e-9);
  check('binning, masking and the flare clip equal numpy\'s (synthetic TESS-like and ground-like light curves)', binOk, `${segT.map((g) => g.t.length).join('+')} and ${segG.map((g) => g.t.length).join('+')} bins`);
  const sT = same(denseRotation(segT), T.rotation), sG = same(denseRotation(segG, { pmin: 2, bin: 1 }), G.rotation);
  check('synthetic: LS peak and power, ACF period, range and the detection rule equal numpy + astropy\'s', sT.worst < 1e-6 && sG.worst < 1e-6 && !sT.flags && !sG.flags, `max rel ${ex(Math.max(sT.worst, sG.worst))}`);
  check('synthetic: the injected periods come back (4.3 d with two spot groups, 9.7 d on nightly ground data)', rel(T.rotation.period, 4.3) < 0.02 && rel(G.rotation.period, 9.7) < 0.02, `${T.rotation.period.toFixed(3)} d, ${G.rotation.period.toFixed(3)} d`);
  let worst = 0, flags = 0; const got = {};
  for (const [file, R] of Object.entries(D.fixtures)) { const F = JSON.parse(read(`./fixtures/dense-rotation/${file}`)), night = file.startsWith('ztf_'); got[file] = denseRotation(F.segments, night ? { pmin: 2, bin: 1 } : {}); const c = same(got[file], R); worst = Math.max(worst, c.worst); flags += c.flags; }
  check('real segments (10 TESS hosts, 6 ZTF sets): every segment\'s LS, ACF and detection equal numpy + astropy\'s', worst < 1e-6 && !flags, `max rel ${ex(worst)}, ${Object.keys(D.fixtures).length} files`);
  const right = (f, tol = 0.05) => got[f].period != null && rel(got[f].period, D.fixtures[f].literature) <= tol;
  const tessRight = ['HD_189733', 'AU_Mic', 'V1298_Tau', 'TOI_837', 'CoRoT_2', 'K2_33'].filter((k) => right(`tess_${k}.json`));
  check('TESS PDCSAP, transits masked: the literature\'s period (within 5 %) for six of the eight rotators', tessRight.length === 6, tessRight.join(', '));
  check('TESS misses the faint 12-day stars: Kepler-17 short by over 10 % (PDC), WASP-10 not detected', rel(got['tess_Kepler_17.json'].period, 11.89) > 0.1 && got['tess_WASP_10.json'].period == null, `Kepler-17 ${got['tess_Kepler_17.json'].period.toFixed(2)} d for 11.89`);
  check('TESS: no detection on the quiet hosts HD 209458 and WASP-39', got['tess_HD_209458.json'].detected === 0 && got['tess_WASP_39.json'].detected === 0, 'sectors detected 0 and 0');
  const ztfOk = Object.entries(got).filter(([f, R]) => f.startsWith('ztf_') && R.reliable), ztfRight = ztfOk.filter(([f]) => right(f));
  check('ZTF (two agreeing seasons): Kepler-17 in r and g and CoRoT-2 in g, all within 5 % of the literature; none wrong', ztfOk.length === 3 && ztfRight.length === 3, ztfRight.map(([f, R]) => `${f.replace(/\.json$/, '')} ${R.period.toFixed(2)}`).join(', '));
  check('seasons: split where the gap exceeds 30 d', JSON.stringify(seasonsOf([0, 1, 2, 40, 41, 100])) === '[[0,3],[3,5],[5,6]]' && DENSE_BIN === 1 / 48);
}

// --- 8. the wrappers: TESS by author with its cautions, ZTF's table, the summary's one number
{
  const F = (k) => JSON.parse(read(`./fixtures/dense-rotation/tess_${k}.json`)).segments.map((g) => ({ name: g.name, t: g.t, f: g.f, author: 'SPOC' }));
  const hd = F('HD_189733'), qlp = { ...hd[0], name: 'S99', author: 'QLP' };
  const T = tessRotation([...hd, qlp], { vmag: 7.7 }), D = denseRotation(segmentsFrom(hd));
  check('tessRotation: QLP left out (detrended), the period equals denseRotation of the SPOC sectors, no caution at 12.1 d on V 7.7', T.left_out.length === 1 && /QLP/.test(T.left_out[0]) && T.sectors === hd.length && Math.abs(T.period - D.period) < 1e-12 && T.reliable && T.caution == null, `${T.period.toFixed(3)} d, left out ${T.left_out.join(', ')}`);
  const faint = tessRotation(hd, { vmag: 14.3 }), long = tessRotation(F('Kepler_17'), {});
  check('tessRotation: over 10 d on a star fainter than V 12 (or of unknown V) carries the caution', /PDC may have taken/.test(faint.caution) && /V 14\.3/.test(faint.caution) && /PDC may have taken/.test(long.caution), faint.caution);
  // a ZTF table as IRSA writes it: two fields in g, one in r, three seasons, a spot signal of 7.3 d and 15 mmag
  const rng = makeRng(7), P = 7.3, lines = ['oid,expid,hjd,mjd,mag,magerr,catflags,filtercode,ra,dec'];
  for (const [oid, fc, ph] of [['1001', 'zg', 0], ['1002', 'zg', 0.1], ['2001', 'zr', 0.2]]) for (let s0 = 0; s0 < 3; s0++) for (let d = 0; d < 200; d += 1 + Math.floor(rng.next() * 3)) {
    const t = 2458300 + 365 * s0 + d + 0.3 * rng.next(), m = 13 + 0.015 * Math.sin(2 * Math.PI * (t / P + ph)) + 0.004 * (rng.next() + rng.next() + rng.next() - 1.5);
    lines.push([oid, 1, t.toFixed(5), (t - 2400000.5).toFixed(5), m.toFixed(5), '0.004', d === 50 ? 32768 : d % 17 === 0 ? 4096 : 0, fc, 10, 20].join(',')); }
  const rows = parseZtfCsv(lines.join('\n'));
  check('parseZtfCsv: bad rows (catflags 32768) dropped, the moon flag (4096) kept, bands g and r', rows.length === lines.length - 1 - lines.filter((l) => l.includes(',32768,')).length && rows.some((r) => r.band === 'g') && rows.some((r) => r.band === 'r') && !rows.some((r) => /^z/.test(r.band)), `${rows.length} of ${lines.length - 1} rows`);
  const Z = ztfRotation(rows, () => null, { shuffles: 5, rng: makeRng(3) });
  check('ztfRotation: one segment per field and season, the injected 7.3 d reliable in g and r, shuffled nights rarely pass', Z.g.segments.length === 6 && Z.r.segments.length === 3 && Z.g.reliable && Z.r.reliable && Math.abs(Z.g.period / P - 1) < 0.03 && Math.abs(Z.r.period / P - 1) < 0.03 && Z.g.null_rate <= 0.2 && /^ZTF g 1001 season 1$/.test(Z.g.segments[0].name), `g ${Z.g.period.toFixed(2)} d (${Z.g.agree}/6), r ${Z.r.period.toFixed(2)} d, null ${Z.g.null_rate.toFixed(2)}`);
  // rmsBeyond is a robust scale (1.4826 MAD): for a sinusoid of semi-amplitude A that is 1.4826 A/√2 = 1.05 A (its rms
  // is 0.71 A); the noise drawn has σ 2 mmag and the errors quoted are 4 mmag, which come off in quadrature
  const want = Math.sqrt((1.4826 * 0.015 / Math.SQRT2) ** 2 + 0.002 ** 2 - 0.004 ** 2);
  check('ztfRotation: scatter beyond the errors equals the robust scale of the injected sinusoid (1.05 × 15 mmag) within 10 %', Math.abs(Z.r.rms / want - 1) < 0.1 && Math.abs(Z.g.rms / want - 1) < 0.1, `g ${(1e3 * Z.g.rms).toFixed(1)}, r ${(1e3 * Z.r.rms).toFixed(1)} mmag for ${(1e3 * want).toFixed(1)}`);
  // the same table with a 29.5-day signal: the synodic month, which moonlight puts into ZTF seasons (ZTF_EXCLUDE)
  const rngM = makeRng(11), linesM = [lines[0]];
  for (const [oid, fc, ph] of [['1001', 'zg', 0], ['1002', 'zg', 0.1]]) for (let s0 = 0; s0 < 3; s0++) for (let d = 0; d < 200; d += 1 + Math.floor(rngM.next() * 3)) {
    const t = 2458300 + 365 * s0 + d + 0.3 * rngM.next(), m = 13 + 0.015 * Math.sin(2 * Math.PI * (t / 29.5 + ph)) + 0.004 * (rngM.next() + rngM.next() + rngM.next() - 1.5);
    linesM.push([oid, 1, t.toFixed(5), (t - 2400000.5).toFixed(5), m.toFixed(5), '0.004', 0, fc, 10, 20].join(',')); }
  const ZM = ztfRotation(parseZtfCsv(linesM.join('\n'))), open = denseRotation(ZM.g.nights, { bin: 1, pmin: 2 });
  check('ztfRotation: a 29.5 d signal found without the lunar band (reliable) is set aside with it (excluded, not reliable)', open.reliable && Math.abs(open.period / 29.5 - 1) < 0.1 && !ZM.g.reliable && ZM.g.detected === 0 && ZM.g.segments.filter((s) => s.excluded).length === open.detected && ZTF_EXCLUDE[0][0] < 29.53 && ZTF_EXCLUDE[0][1] > 29.53, `without: ${open.period.toFixed(2)} d (${open.agree}/${ZM.g.segments.length}); with: ${ZM.g.segments.filter((s) => s.excluded).length} excluded`);
  const S1 = rotationSummary(T, Z), S2 = rotationSummary(faint, Z), S3 = rotationSummary(null, { g: { ...Z.g, reliable: false }, r: Z.r }), S4 = rotationSummary(tessRotation(F('HD_209458')), null);
  check('rotationSummary: TESS when reliable without a caution, else the ZTF band with most agreeing seasons, else none', S1.best.source === 'TESS' && S2.best.source === 'ZTF g' && S3.best.source === 'ZTF r' && S4.best === null && S4.tess.detected === 0, `${S1.best.source} ${S1.best.period}, ${S2.best.source} ${S2.best.period}, ${S3.best.source}, quiet star: none`);
}

if (process.env.ESL_LIVE) {
  const got = await readEpochPhotometry('1827242816201846144', { index }), want = rows('HD 189733');
  check('live: HD 189733 read again from the bulk repository equals the fixture', got.rows.length === want.rows.length && got.file === want.file && got.rows.every((r, i) => r.transit_id === want.rows[i].transit_id && r.g_flux === want.rows[i].g_flux), `${got.rows.length} rows from ${got.file}`);
}

process.exit(ok ? 0 : 1);
