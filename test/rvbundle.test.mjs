// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Radial-velocity archives kept with the site (public/rv/<id>/, src/core/rvsources.js bundleSearch, tools/rv/): a
// bundle written and read back, the cone search, repeats between a bundle and an archive, and the NASA Exoplanet
// Archive tables' parser and time conversions (tools/rv/build_nea.mjs) on a saved table.
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeBundle } from '../tools/rv/bundle.mjs';
import { parseIPAC, tableTimes, familyOf } from '../tools/rv/build_nea.mjs';
import { parseDR1 } from '../tools/rv/build_carmenes.mjs';
import { readTarget, daceSets, daceFamily } from '../tools/rv/build_dace.mjs';
import { parseEpochs, GAIA_JD0 } from '../tools/rv/build_gaia.mjs';
import { parseTsv, PAPERS } from '../tools/rv/build_papers.mjs';
import { regionPath, readFileList, regionOf, epochsFromFile } from '../tools/rv/gaia_bulk.mjs';
import { tcbToTdb } from '../src/core/timescale.js';
import { parseRVTable, parseEsoRV } from '../src/core/rvsources.js';
import { clockOffset } from '../src/core/rvunique.js';
import { parseCSV, bundleSearch, bundleCone, parseBundleIndex, findRadialVelocities, clearBundleCache, sourceById, annotateRepeats } from '../src/core/rvsources.js';
import { utcToBjdTdb } from '../src/core/fits.js';
import { toBjdTdb } from '../src/core/data.js';
import { tdbMinusUtc } from '../src/core/timescale.js';
import { runSession, FORMAT, FORMAT_VERSION } from '../src/core/session.js';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };

// ---- write and read a bundle
{
  const dir = mkdtempSync(join(tmpdir(), 'eslrv-'));
  const t = [2455000.123456, 2455001.5, 2455002.25], stars = [
    { name: 'Star A', ra: 10, dec: 20, sets: [{ name: 'X · Doe 2001', instrument: 'X', family: 'HIRES', reference: 'Doe, J. 2001', bibcode: '2001X', notes: ['a note'], t, v: [1.23456, -2, 3], e: [1, 1, 1] }] },
    { name: 'Star B', ra: 10.001, dec: 20, sets: [{ name: 'Y', instrument: 'Y', family: '*', t: [2455000.5], v: [5], e: [2] }] },
    { name: 'Star C', ra: 200, dec: -30, sets: [{ name: 'Z', instrument: 'Z', family: 'Z', t: [2456000.5, 2456001.5], v: [0, 1], e: [1, 1] }] },
  ];
  const w = writeBundle('test', stars, { outDir: dir, shardBytes: 10, built: '2026-12-06' });
  check('bundle written: 3 stars, one shard each (tiny shard size), 6 points', w.stars === 3 && w.shards === 3 && w.points === 6, JSON.stringify(w));
  const index = parseBundleIndex(readFileSync(join(dir, 'index.json'), 'utf8'));
  const cone = bundleCone(index, 10, 20, 10);
  check('cone: Star A at 0″, Star B at 3.4″; Star C far away', cone.length === 2 && cone[0].name === 'Star A' && Math.abs(cone[1].sep - 3.38) < 0.02, JSON.stringify(cone));
  check('cone: across RA 0/360', bundleCone({ stars: [['W', 359.9999, 0, 0, 1]] }, 0.0001, 0, 1).length === 1);
  const src = { id: 'b', kind: 'bundle', bundle: 'rv/test/', instrument: 'various', family: '*', rank: 8, catalog: 'test bundle', reference: 'test', short: 'T' };
  const fetchSite = async (p) => readFileSync(join(dir, p.replace('rv/test/', '')), 'utf8');
  const r = await bundleSearch(src, { ra: 10, dec: 20, radius: 10, fetchSite, now: () => 'now' });
  const s = r.sets[0];
  check('bundleSearch: Star A, times to 1e-6 d, velocities to 1e-3 m/s, provenance with the paper', r.status === 'found' && r.star === 'Star A' && Math.abs(s.t[0] - 2455000.123456) < 1e-9 && s.v[0] === 1.235 && s.provenance.bibcode === '2001X' && s.provenance.reference === 'Doe, J. 2001' && s.family === 'HIRES' && r.notes[0] === 'a note', JSON.stringify({ t: s.t[0], v: s.v[0], p: s.provenance }));
  const none = await bundleSearch(src, { ra: 100, dec: 0, radius: 10, fetchSite });
  check('bundleSearch: nothing near is "none"', none.status === 'none');
  clearBundleCache();
  const other = await bundleSearch(src, { ra: 10, dec: 20, fetchSite: async () => '{"format":"other"}' }), msg = other.message;
  check('a file that is not a bundle index is refused: the copy is said to be missing from the site', other.status === 'error' && /not in this copy of the site/.test(msg) && /not a radial-velocity bundle/.test(msg), msg);
  clearBundleCache();
  const gone = await bundleSearch(src, { ra: 10, dec: 20, fetchSite: async () => { throw new Error('HTTP 404'); } });
  check('a bundle this site has no copy of (404) is "none", not an outage', gone.status === 'none' && /no copy on this site yet/.test(gone.message), gone.message);
  clearBundleCache();
  // repeats: a literature set (unknown instrument) against an archive's HIRES set
  const fake = { id: 'arch', rank: 1, family: 'HIRES' }, lit = { id: 'b', rank: 8 };
  const res = annotateRepeats([
    { source: fake, sets: [{ name: 'HIRES', family: 'HIRES', t: Float64Array.from([2455000.123456 + 30 / 86400, 2455001.5]) }] },
    { source: lit, sets: [{ name: 'Y', family: '*', t: Float64Array.from([2455000.1234, 2455001.5 + 200 / 86400, 2455009]), ref: {} }] },
  ]);
  // a paper (rank 8, known instrument) that binned a night's three exposures, and gives a geocentric JD 6 min off another night's
  const night = annotateRepeats([
    { source: fake, sets: [{ name: 'HIRES', family: 'HIRES', t: Float64Array.from([2455000.40, 2455000.414, 2455000.428, 2455003.5]) }] },
    { source: lit, sets: [{ name: 'HIRES · paper', family: 'HIRES', t: Float64Array.from([2455000.414 + 30 / 86400, 2455003.5 + 360 / 86400, 2455007.5]), ref: { bibcode: 'P' } }] },
  ]);
  check('repeats: a paper’s velocities are matched by night (a binned night, a geocentric time 6 min off); a night the archive lacks stays', night[1].sets[0].repeat.nDup === 2 && night[1].sets[0].repeat.nUnique === 1, JSON.stringify(night[1].sets[0].repeat));
  check('repeats: an unknown-instrument literature set loses the exposures an archive holds (isolated ones within 10 min)', res[1].sets[0].repeat.nDup === 2 && res[1].sets[0].repeat.nUnique === 1, JSON.stringify(res[1].sets[0].repeat.dupOf));
}

// ---- the NASA Exoplanet Archive tables (tools/rv/build_nea.mjs)
{
  const tb = parseIPAC(readFileSync(new URL('./data/rv/nea_sample.tbl', import.meta.url), 'utf8'));
  check('IPAC table: header keywords, columns, rows', tb.meta.STAR_ID === 'HD 142' && tb.meta.INSTRUMENT === 'UCLES' && tb.columns[0] === 'JD' && tb.rows.length === Number(tb.meta.NUMBER_OF_POINTS), `${tb.meta.STAR_ID} ${tb.columns.join(',')} ${tb.rows.length}`);
  const ra = 5.3, dec = -49.1, x = 2455000.5;
  check('frame JD-UTC and FCJD: geocentric UTC to BJD_TDB', tableTimes('JD-UTC', [x], ra, dec).t[0] === utcToBjdTdb(x, ra, dec) && tableTimes('FCJD', [x], ra, dec).t[0] === utcToBjdTdb(x, ra, dec));
  check('frame HJD: heliocentric to BJD_TDB', tableTimes('HJD', [x], ra, dec).t[0] === toBjdTdb(x, 'hjd_utc', ra, dec));
  check('frame BJD-UTC: + TDB − UTC; BJD and JD kept, said so', tableTimes('BJD-UTC', [x], ra, dec).t[0] === x + tdbMinusUtc(x) && tableTimes('BJD', [x]).t[0] === x && /no scale/.test(tableTimes('JD', [x]).note));
  check('frame MJD: + 2400000.5, geocentric UTC', tableTimes('MJD', [55000], ra, dec).t[0] === utcToBjdTdb(2455000.5, ra, dec));
  const q = parseIPAC(readFileSync(new URL('./data/rv/nea_hd166_quoted.tbl', import.meta.url), 'utf8'));
  check('IPAC table with single-quoted header values (Howard & Fulton 2016): read like the double-quoted ones', q.meta.STAR_ID === 'HD 166' && q.meta.VALUE_UNITS === 'm/s' && q.meta.TIME_REFERENCE_FRAME === 'HJD' && q.rows.length === 17 && familyOf(q.meta.INSTRUMENT) === 'HIRES', JSON.stringify(q.meta.STAR_ID));
  check('frames BJD-TDB (kept) and HJD on TDB (to UTC, then heliocentric to barycentric)', tableTimes('BJD-TDB', [x]).t[0] === x && Math.abs(tableTimes('HJD-TDB', [x], ra, dec).t[0] - toBjdTdb(x - tdbMinusUtc(x), 'hjd_utc', ra, dec)) < 1e-12);
  check('instrument families', familyOf('Hamilton echelle spectrograph') === 'Lick' && familyOf('Hamlton echelle spectrograph') === 'Lick' && familyOf('l: Hamilton Spectrograph post-dewar 16 (after November 1994)') === 'Lick' && familyOf('k: pre-upgrade Keck HIRES (on or before August 19 2004)') === 'HIRES' && familyOf('HRS') === 'HET-HRS' && familyOf('HARPS') === 'HARPS' && familyOf('2d coude spectrograph (2dCS)') === 'McDonald-2dCS' && familyOf('Not given') === '*');
}

// ---- proper motion: a star is found along its track, from a position of any epoch
{
  // Barnard's star: Gaia DR3 at 2016.0 and its proper motion; asked with the J2000 position (SIMBAD's, 166″ away)
  const idx = { epoch: 2016, stars: [['Barnard', 269.4485025, 4.7394201, 0, 10, -801.55, 10362.39], ['Fixed', 269.45208, 4.69336, 0, 5]] };
  const j2000 = bundleCone(idx, 269.452083, 4.693364, 10);
  check('cone with proper motion: Barnard’s star from its J2000 position (166″ from Gaia’s 2016.0 one), within 1″ of its track', j2000.length === 2 && j2000.some((x) => x.name === 'Barnard' && x.sep < 1), JSON.stringify(j2000));
  const g = bundleCone(idx, 269.4485025, 4.7394201, 10);
  check('cone with proper motion: from Gaia’s own position, at 0″; the fixed star 166″ away is not found', g.length === 1 && g[0].name === 'Barnard' && g[0].sep < 0.01, JSON.stringify(g));
  check('cone with proper motion: not beyond the track (2050 position is 360″ past 2035’s end, refused)', bundleCone(idx, 269.4485025 - 0.80155 * 34 / 3600 / Math.cos(4.74 * Math.PI / 180), 4.7394201 + 10.36239 * 34 / 3600, 10).every((x) => x.name !== 'Barnard'));
}

// ---- CARMENES DR1 (tools/rv/build_carmenes.mjs) on rows of GJ 2's file
{
  const d = parseDR1(readFileSync(new URL('./data/rv/gj2_carmenes_dr1.csv', import.meta.url), 'utf8'));
  check('CARMENES DR1: AVC kept (8 rows), the row without AVC left out, the 2 twilight-flagged rows kept as rejected times', d.t.length === 8 && d.blank === 1 && d.rejectedT.length === 2 && d.flagged.twilight === 2 && d.t.every((x) => x > 2457000 && x < 2459500), JSON.stringify({ n: d.t.length, blank: d.blank, flagged: d.flagged }));
}

// ---- CARMENES science check: GJ 436 b's semi-amplitude from the DR1 velocities alone (97 usable of 440 rows)
{
  const d = parseDR1(readFileSync(new URL('./data/rv/gj436_carmenes_dr1.csv', import.meta.url), 'utf8')), t0 = d.t[0];
  const U = (a, b) => ({ type: 'uniform', a, b });
  const s = { format: FORMAT, version: FORMAT_VERSION, name: 'GJ 436', star: { teff: 3416, mstar: 0.445, rstar: 0.425, feh: 0.0 }, planets: [{ letter: 'b', parameters: { rprs: 0.08, ars: 14, inc: 86.4, per: 2.64389803, tmid: t0, ecc: 0.16, omega: 327, mplanet: 0.07 } }], kepler: true, time_reference: 0,
    limb_darkening: { law: 'quadratic', coefficients: [0.4, 0.25] },
    data: { light_curve: null, radial_velocity: [{ name: 'CARMENES VIS', time: d.t, velocity: d.v, velocity_err: d.e }], timing: [] },
    fit: { use: { lc: false, rv: true, timing: false }, free: [{ key: 'tmid', prior: U(t0 - 1.33, t0 + 1.33) }, { key: 'mplanet', prior: U(0.03, 0.12) }, { key: 'ecc', prior: U(0, 0.35) }, { key: 'omega', prior: U(0, 360) }, { key: 'jit@rv1', prior: U(0, 10) }],
      fixed: { rvlin: 0, rvquad: 0, per: 2.64389803 }, priors: {}, sampler: { nlive: 300, fracRemain: 0.01, seed: 11, maxCalls: 4e5 } } };
  const t = Date.now(), r = (await runSession(s)).session.result, K = r.derived.K, sk = 0.5 * (K.plus + K.minus), z = (K.median - 17.38) / Math.hypot(sk, 0.17);
  check('GJ 436 b from CARMENES DR1 alone (AVC, flagged and drift-less rows out): K against Lanotte et al. 2014 (17.38 ± 0.17 m/s, HARPS+HIRES)', r.converged && Math.abs(z) < 3,
    `K = ${K.median.toFixed(2)} ± ${sk.toFixed(2)} m/s (${z.toFixed(2)}σ); e = ${r.parameters.find((p) => p.key === 'ecc').median.toFixed(3)}; ${d.t.length} velocities; ${r.ncalls} calls, ${((Date.now() - t) / 1000).toFixed(1)} s`);
}

// ---- DACE (tools/rv/build_dace.mjs) on 51 Peg's rows (HARPS pipeline, Fischer 2014, Butler 2017): sets, and the
// time scales checked against the same exposures in ESO's catalogue and on VizieR
{
  const PEG = { ra: 344.36754, dec: 20.769096 }, fx = (f) => readFileSync(new URL('./data/rv/' + f, import.meta.url), 'utf8');
  const d = readTarget(new URL('./data/rv/51peg_dace.json.gz', import.meta.url)), sets = daceSets(d.columns, PEG), by = (n) => sets.find((x) => x.name === n);
  check('DACE sets: the standard velocity of each HARPS era (not the telluric-corrected or sky-subtracted copies), papers apart, ranked after the pipelines', by('HARPS15 · DRS 3.3.6').t.length === 217 && by('HARPS03 · DRS 3.3.6').t.length === 91 && by('HAMILTON · Fischer 2014').rank === 7 && by('HARPS15 · DRS 3.3.6').rank === 2 && by('HAMILTON · Fischer 2014').family === 'Lick' && daceFamily('HARPS15') === 'HARPS' && daceFamily('CORALIE07') === 'CORALIE', sets.map((x) => `${x.name}:${x.t.length}`).join(', '));
  const eso = parseEsoRV(fx('51peg_eso.csv'), sourceById('harps-eso-rvcat'), PEG).sets.find((x) => /post-2015/.test(x.name));
  const o1 = clockOffset(eso.t, by('HARPS15 · DRS 3.3.6').t);
  check('DACE HARPS 3.3.6 times are BJD_TDB: within 2 s of ESO’s catalogue (BJD_UTC put on TDB) for the same exposures', o1.clear && Math.abs(o1.offset * 86400) < 2, `offset ${(o1.offset * 86400).toFixed(2)} s over ${o1.n} pairs`);
  const lick = parseRVTable(fx('51peg_lick_data.tsv'), sourceById('lick-fischer2014'), '217014'), lt = Float64Array.from(lick.sets.flatMap((x) => Array.from(x.t))).sort();
  const o2 = clockOffset(lt, by('HAMILTON · Fischer 2014').t);
  check('DACE’s Fischer 2014 rows, BJD_UTC put on TDB as on VizieR: the same instants (0 s)', o2.clear && Math.abs(o2.offset * 86400) < 0.5, `offset ${(o2.offset * 86400).toFixed(2)} s over ${o2.n} pairs`);
}

// ---- Gaia DR4 epoch velocities (tools/rv/build_gaia.mjs): calibrations on 51 Peg's 60 epochs, and tau Boo b's K
{
  const fxt = (f) => readFileSync(new URL('./data/rv/' + f, import.meta.url), 'utf8');
  const peg = parseEpochs(fxt('51peg_gaia_dr4_epochs.csv')).get('2835207319109249920'), { columns, rows } = parseCSV(fxt('51peg_gaia_dr4_epochs.csv')), c = (n) => columns.indexOf(n);
  const r0 = rows[0], t0 = Number(r0[c('obs_time_rv')]);
  check('Gaia epochs: 60 of 51 Peg, all valid; time obs_time_rv + 2455197.5 (TCB) put on TDB (18-21 s earlier); km/s to m/s', peg.t.length === 60 && peg.rejectedT.length === 0 && peg.t[0] === tcbToTdb(t0 + GAIA_JD0) && Math.abs((t0 + GAIA_JD0 - peg.t[0]) * 86400 - 18.9) < 1 && peg.v[0] === Number(r0[c('radial_velocity')]) * 1000, `first t ${peg.t[0]}, TCB − TDB ${((t0 + GAIA_JD0 - peg.t[0]) * 86400).toFixed(2)} s, v ${peg.v[0]}`);
  // the published error is already sqrt(0.02 + B(G_RVS) raw^2) km/s (Gaia DR4 documentation sect. 6.4.8.7): not inflated again
  const B = (G) => 7.8146038320653192e-4 * G ** 5 - 2.8485029136372929e-2 * G ** 4 + 3.8110718469028160e-1 * G ** 3 - 2.2406743009303907 * G ** 2 + 5.3790510926722277 * G - 2.7580932807261211;
  let worst = 0; rows.forEach((r, i) => { const want = Math.sqrt(0.02 + B(4.5850134) * Number(r[c('raw_radial_velocity_error')]) ** 2) * 1000; worst = Math.max(worst, Math.abs(peg.e[i] - want)); });
  check('Gaia epochs: the errors used are the published, already inflated ones (equal to sqrt(0.02 + B(G_RVS) raw²) within 1e-3 m/s for all 60)', worst < 1e-3, `worst ${worst.toExponential(2)} m/s`);
  // tau Boo b from Gaia alone against the Lick velocities of Howard & Fulton 2016 (two dewars), both fitted here
  const U = (a, b) => ({ type: 'uniform', a, b }), tb = parseEpochs(fxt('taubooa_gaia_dr4_epochs.csv')).get('1244571953471006720');
  const fitK = async (sets, jmax) => { const t0 = sets[0].t[0], s = { format: FORMAT, version: FORMAT_VERSION, name: 'tau Boo', star: { teff: 6399, mstar: 1.39, rstar: 1.42, feh: 0.26 }, planets: [{ letter: 'b', parameters: { rprs: 0.08, ars: 7.3, inc: 90, per: 3.3124568, tmid: t0, ecc: 0, omega: 90, mplanet: 6 } }], kepler: true, time_reference: 0,
    limb_darkening: { law: 'quadratic', coefficients: [0.4, 0.25] }, data: { light_curve: null, radial_velocity: sets.map((x) => ({ name: x.name, time: Array.from(x.t), velocity: Array.from(x.v), velocity_err: Array.from(x.e) })), timing: [] },
    fit: { use: { lc: false, rv: true, timing: false }, free: [{ key: 'tmid', prior: U(t0 - 1.66, t0 + 1.66) }, { key: 'mplanet', prior: U(3, 9) }, ...sets.map((_, k) => ({ key: `jit@rv${k + 1}`, prior: U(0, jmax) }))], fixed: { rvlin: 0, rvquad: 0, per: 3.3124568 }, priors: {}, sampler: { nlive: 300, fracRemain: 0.01, seed: 11, maxCalls: 4e5 } } };
    const r = (await runSession(s)).session.result; return { K: r.derived.K, ok: r.converged }; };
  const lick = ['taubooa_lick_UID_0067275_RVC_002.tbl', 'taubooa_lick_UID_0067275_RVC_003.tbl'].map((f) => { const q = parseIPAC(fxt(f)); const x = q.rows.map((r) => r.map(Number)); return { name: q.meta.INSTRUMENT.slice(0, 2), t: x.map((r) => toBjdTdb(r[0], 'hjd_utc', 206.81560, 17.45690)), v: x.map((r) => r[1]), e: x.map((r) => r[2]) }; });
  const g = await fitK([{ name: 'Gaia RVS', t: tb.t, v: tb.v, e: tb.e }], 500), l = await fitK(lick, 100), sg = 0.5 * (g.K.plus + g.K.minus), sl = 0.5 * (l.K.plus + l.K.minus), z = (g.K.median - l.K.median) / Math.hypot(sg, sl);
  check('tau Boo b from Gaia DR4 epochs alone (33): K against the Lick velocities (Howard & Fulton 2016, 123), both fitted here', g.ok && l.ok && Math.abs(z) < 3, `Gaia K = ${g.K.median.toFixed(0)} ± ${sg.toFixed(0)} m/s, Lick ${l.K.median.toFixed(1)} ± ${sl.toFixed(1)} m/s (${z.toFixed(2)}σ); ${tb.t.length} Gaia epochs, ${tb.rejectedT.length} rejected`);
}

// ---- the bundle shipped with the site, if built
{
  const idx = new URL('../public/rv/nea/index.json', import.meta.url);
  if (!existsSync(idx)) console.log('skip public/rv/nea not built (node tools/rv/build_nea.mjs)');
  else {
    const fetchSite = async (p) => readFileSync(new URL('../public/' + p, import.meta.url), 'utf8');
    const out = await findRadialVelocities({ ra: 344.36754, dec: 20.769096, fetchSite, fetchText: async () => { throw new Error('offline'); }, sources: [sourceById('nea-literature')] });
    const r = out[0];
    check('site copy: 51 Peg found offline among the NASA archive’s published curves', r.status === 'found' && r.sets.length >= 1 && r.sets.every((s) => s.provenance.bibcode), `${r.status} ${r.star}: ${r.sets.map((s) => `${s.name} ${s.n}`).join(', ')}`);
  }
}
// ---- Gaia DR4 epochs from the bulk files (tools/rv/gaia_bulk.mjs), used while DataLink answers 503 ----
{
  // the region of a source from its id: against the source_id range of the file region=0010 (its Parquet statistics,
  // read 2026-12-07: 36028973114873216 to 45035931851009408) and the regions where 51 Peg's and tau Boo's rows were found
  const regions = readFileList('./data/region=0010/sector_001/a.parquet\t1\n./data/region=0011/sector_001/b.parquet\t1\n./data/region=432/sector_001/c.parquet\t1\n./data/region=202/sector_001/d.parquet\t1\n./data/region=B333/sector_001/e.parquet\t1\n');
  check('Gaia bulk: a source_id gives its region (HEALPix level 12 from source_id >> 35, base pixel then base-4 digits)', regionOf(regions, '36028973114873216') === '0010' && regionOf(regions, '45035931851009408') === '0010' && regionOf(regions, '2835207319109249920') === '432' && regionOf(regions, '1244571953471006720') === '202' && regionPath('2835207319109249920').length === 13,
    `51 Peg ${regionPath('2835207319109249920')}, tau Boo ${regionPath('1244571953471006720')}`);
  if (process.env.ESL_LIVE) {
    const fxt = (f) => readFileSync(new URL('./data/rv/' + f, import.meta.url), 'utf8');
    const all = readFileList(await (await fetch('https://gaia-dr4.eu-1.cdn77-storage.com/Gaia/gdr4/Spectroscopy/RvsEpochParametersSingle/_data_file_sizes.txt')).text());
    for (const [id, fx] of [['2835207319109249920', '51peg'], ['1244571953471006720', 'taubooa']]) {
      let csv = ''; for (const f of all.get(regionOf(all, id))) { const x = await epochsFromFile(f, new Set([id])); if (x.rows) csv = x.csv; }
      const a = parseEpochs(csv).get(id), b = parseEpochs(fxt(`${fx}_gaia_dr4_epochs.csv`)).get(id);
      const dv = Math.max(...a.v.map((v, i) => Math.abs(v - b.v[i]))), same = a.t.length === b.t.length && a.t.every((t, i) => t === b.t[i]);
      check(`live: Gaia bulk file = DataLink for ${fx} (same epochs and times, velocities within 0.01 m/s)`, same && dv < 0.01 && a.rejectedT.length === b.rejectedT.length, `${a.t.length} epochs, max |dv| ${dv.toExponential(2)} m/s`);
    }
  }
}
// ---- tables of single papers (tools/rv/build_papers.mjs): the VizieR answer's parser, and WASP-148's SOPHIE velocities ----
{
  const tsv = '#Name: J/A+A/640/A32/table2\nBJD\tRV\te_RV\nd\tkm/s\tkm/s\n---------\t------\t------\n6775.4133\t-5.586\t 0.011\n6807.4844\t-5.667\t 0.008\n \t \t \n';
  const rows = parseTsv(tsv, ['BJD', 'RV', 'e_RV']); let threw = false; try { parseTsv(tsv, ['BJD', 'vrad']); } catch { threw = true; }
  check('paper tables: a VizieR answer is read by column name; blank rows are left out; a missing column is an error', rows.length === 2 && rows[1][0] === 6807.4844 && rows[0][1] === -5.586 && rows[0][2] === 0.011 && threw);
  const idx = new URL('../public/rv/papers/index.json', import.meta.url);
  if (!existsSync(idx)) console.log('skip public/rv/papers not built (node tools/rv/build_papers.mjs)');
  else {
    const fetchSite = async (p) => readFileSync(new URL('../public/' + p, import.meta.url), 'utf8');
    const out = await findRadialVelocities({ ra: 254.1305022, dec: 44.3025361, fetchSite, fetchText: async () => { throw new Error('offline'); }, sources: [sourceById('papers')] }), r = out[0], st = r.sets && r.sets[0];
    // the table's first row, 2456775.4133 BJD_UTC, -5.586 ± 0.011 km/s: TDB - UTC was 35 leap seconds + 32.184 s = 67.184 s in 2014
    const dt = st ? (st.t[0] - 2456775.4133) * 86400 : NaN;
    check('paper tables: WASP-148\'s SOPHIE velocities (Hébrard et al. 2020) are found offline, on BJD_TDB and in m/s', r.status === 'found' && st.t.length === 116 && Math.abs(dt - 67.184) < 0.1 && st.v[0] === -5586 && st.e[0] === 11 && st.provenance.bibcode === '2020A&A...640A..32H' && PAPERS.every((p) => p.bibcode && p.reference),
      `${r.status} ${r.star}: ${st && st.name}, ${st && st.t.length} velocities; first time ${dt.toFixed(2)} s after the published BJD_UTC (67.18 expected)`);
  }
}
process.exit(ok ? 0 : 1);
