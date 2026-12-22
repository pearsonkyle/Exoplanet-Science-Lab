// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's catalogue (src/core/surveycatalogue.js): one row per planet from a host's record.
// Reference: records written by hand, whose expected cells are stated here; the CSV read back with the archive tools'
// parser (parseCSV of rvsources.js, written for other files); and the benchmark record of WASP-12 kept as a fixture,
// whose cells must equal the numbers of that record.
import { readFileSync } from 'node:fs';
import { CATALOGUE_COLUMNS, catalogueRows, catalogueCsv, catalogueReadme, bestFit } from '../src/core/surveycatalogue.js';
import { parseCSV } from '../src/core/rvsources.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const v = (value, lo, hi, upper95) => ({ value, lo, hi, ...(upper95 !== undefined ? { upper95 } : {}) });
const fit = (rprs, lo, hi, converged = true) => ({ status: 'ok', converged, rprs: v(rprs, lo, hi), inc: v(87, 86.5, 87.5), b: v(0.3, 0.2, 0.4), ars: v(8, 7.9, 8.1), t14_h: v(2.5, 2.4, 2.6), depth_ppm: v(10000, 9900, 10100) });

const S = { host: 'Star, A', tic: 42, version: 'esl-survey 0.2', built: '2026-12-13', star: { status: 'ok', teff: v(5500, 5400, 5600), rstar: v(1.02, 1.0, 1.04), scatter_mag: 0.012 },
  residual: [{ listed: [{ per: 3 }] }, { listed: [{ per: 9 }, { per: 20 }] }],
  planets: [
    // b: two missions, Kepler's fit the narrower; times of both in one line; velocities show it, eccentric
    { planet: 'Star, A b', missions: [{ mission: 'TESS', transits: 10, timed: 8, ephemeris: { t0: 2459000.1, per: 3.00001, t0_err: 2e-4, per_err: 3e-6, rms_min: 1.1, flags: [] }, fit: fit(0.1, 0.098, 0.102) }, { mission: 'Kepler', transits: 400, timed: 390, ephemeris: { t0: 2455000.2, per: 3.000002, t0_err: 1e-5, per_err: 1e-8, flags: [] }, fit: fit(0.1005, 0.1004, 0.1006, false) }],
      timing: { n: 398, t0: 2457000.5, t0_err: 5e-6, per: 3.0000021, per_err: 4e-9, rms_min: 0.4, flags: ['periodic candidate'] },
      joint: { status: 'ok', converged: true, velocities: 30, detected: true, k_ms: v(120, 115, 125, 128), mplanet: v(1.0, 0.95, 1.05, 1.08), ecc: v(0.3, 0.28, 0.32, 0.33), omega: v(-58.7, -60, -57) },
      baseline: { n: 420, span_years: 12.5, flags: ['decay candidate'], quadratic: { dPdt_ms_yr: -12.3, err_ms_yr: 1.1 } } },
    // c: too shallow to time, folded; velocities do not show it
    { planet: 'Star, A c', candidate: true, missions: [{ mission: 'TESS', transits: 40, timed: 0, ephemeris: null, fit: null, shallow: { mode: 'folded', ephemeris: { t0: 2459001.5, per: 7.5, t0_err: 2e-3, per_err: 1e-5 } } }],
      joint: { status: 'ok', converged: true, velocities: 30, detected: false, k_ms: v(1.2, 0.3, 2.4, 4.1), mplanet: v(0.01, 0.003, 0.02, 0.035), ecc: v(0.05, 0.01, 0.2, 0.4), omega: v(10, -100, 100) } },
    // d: nothing recovered; no velocities
    { planet: 'Star, A d', missions: [{ mission: 'TESS', transits: 5, timed: 0, ephemeris: null, fit: null, shallow: { mode: 'none', ephemeris: null } }], joint: { status: 'no velocities' } }] };
const R = catalogueRows(S), [b, c, d] = R;

check('one row per planet, every column present in each', R.length === 3 && R.every((r) => CATALOGUE_COLUMNS.every(([k]) => k in r)) && Object.keys(b).length === CATALOGUE_COLUMNS.length, `${CATALOGUE_COLUMNS.length} columns`);
check('the quoted fit is the mission with the narrowest Rp/R★ interval, with its convergence', bestFit(S.planets[0].missions).mission === 'Kepler' && b.fit_mission === 'Kepler' && b.rprs === 0.1005 && b.rprs_lo === 0.1004 && b.rprs_hi === 0.1006 && b.fit_converged === 0 && b.t14 === 2.5 && b.depth === 10000);
check('the ephemeris is the line through all missions\' times; transits and timed are summed over missions', b.ephemeris_from === 'times' && b.period === 3.0000021 && b.period_err === 4e-9 && b.t0_bjd_tdb === 2457000.5 && b.oc_rms === 0.4 && b.transits === 410 && b.timed === 398 && b.missions === 'TESS;Kepler' && b.timing_flags === 'periodic candidate');
check('a measured planet has K, mass, e and ω in 0 to 360°', b.rv_status === 'ok' && b.rv_detected === 1 && b.k === 120 && b.k_lo === 115 && b.mass === 1.0 && b.ecc === 0.3 && Math.abs(b.omega - 301.3) < 1e-9 && b.rv_points === 30, `ω ${b.omega}`);
check('the long baseline and the star are copied; the residual count is the host\'s', b.dpdt === -12.3 && b.dpdt_err === 1.1 && b.baseline_n === 420 && b.baseline_flags === 'decay candidate' && b.star_teff === 5500 && b.star_radius === 1.02 && b.star_scatter === 0.012 && b.residual_listed === 3 && c.residual_listed === 3);
check('a shallow planet takes the fold\'s ephemeris and has no fit; a candidate is marked', c.ephemeris_from === 'TESS fold' && c.period === 7.5 && c.period_err === 1e-5 && c.rprs === null && c.fit_mission === null && c.candidate === 1 && b.candidate === 0);
check('velocities that do not show the planet give upper limits only: no K, mass, e or ω', c.rv_detected === 0 && c.k === null && c.mass === null && c.ecc === null && c.omega === null && c.k_upper95 === 4.1 && c.mass_upper95 === 0.035 && c.ecc_upper95 === 0.4);
check('a planet not recovered has no ephemeris and no numbers, only why', d.period === null && d.t0_bjd_tdb === null && d.ephemeris_from === null && d.rv_status === 'no velocities' && d.rv_points === null && d.k_upper95 === null);
{ // the star's rotation (tools/survey/rotation.mjs, rotationSummary): the best period with its source, TESS's own with its sectors and caution
  const S4 = JSON.parse(JSON.stringify(S)); S4.rotation = { tess: { period: 10.53, detected: 2, sectors: 9, agree: 2, reliable: true, range_ppt: 23, caution: 'over 10 d on a star of V 14.3: PDC may have taken part of it out' }, ztf: { r: { period: 12.22, detected: 3, seasons: 10, agree: 3, reliable: true } }, best: { period: 12.22, source: 'ZTF r' } };
  const r = catalogueRows(S4)[0], r0 = catalogueRows(S)[0];
  check('the star\'s rotation: the best period and its source, TESS\'s with sectors and caution; none without a record', r.star_prot === 12.22 && r.star_prot_source === 'ZTF r' && r.star_prot_tess === 10.53 && r.star_prot_tess_sectors === '2/9' && /PDC/.test(r.star_prot_tess_caution) && r0.star_prot === null && r0.star_prot_tess === null); }
{ // an eccentricity consistent with zero is not quoted, though the planet is measured
  const S2 = JSON.parse(JSON.stringify(S)); S2.planets[0].joint.ecc = v(0.011, 0.003, 0.021, 0.028); const r = catalogueRows(S2)[0];
  check('an eccentricity within 2.45 of its errors of zero is an upper limit, and ω is left empty', r.ecc === null && r.omega === null && r.ecc_upper95 === 0.028 && r.k === 120); }
{ // a fit of both missions together is quoted when its Rp/R★ interval is the narrowest, and named by its missions
  const S3 = JSON.parse(JSON.stringify(S)); S3.planets[0].multi = { status: 'ok', missions: ['Kepler', 'TESS'], ...fit(0.10048, 0.10041, 0.10055) }; const r = catalogueRows(S3)[0];
  S3.planets[0].multi = { status: 'ok', missions: ['Kepler', 'TESS'], ...fit(0.1, 0.09, 0.11) }; const r2 = catalogueRows(S3)[0];
  check('two missions fitted together are quoted when narrower than either alone, as "Kepler+TESS"; not when wider', r.fit_mission === 'Kepler+TESS' && r.rprs === 0.10048 && r2.fit_mission === 'Kepler'); }
{ // no star record, a failed star fit, no residual
  const r = catalogueRows({ host: 'X', planets: [{ planet: 'X b', missions: [] }], star: { status: 'too few bands' } })[0];
  check('a host without a star fit, missions or searches gives an empty row, not an error', r.star_teff === null && r.transits === 0 && r.residual_listed === 0 && r.missions === ''); }
{ // the CSV read back by another parser
  const text = catalogueCsv(R), { columns, rows } = parseCSV(text), at = (r, k) => r[columns.indexOf(k)];
  check('the CSV reads back: header equal to the columns, names with commas whole, empty cells for what is not measured', columns.join() === CATALOGUE_COLUMNS.map(([k]) => k).join() && rows.length === 3 && at(rows[0], 'host') === 'Star, A' && at(rows[1], 'planet') === 'Star, A c' && Number(at(rows[0], 'period')) === 3.0000021 && at(rows[1], 'k') === '' && at(rows[2], 'period') === '' && rows.every((r) => r.length === columns.length), `${text.length} bytes`);
  const md = catalogueReadme(); check('the column table names every column', CATALOGUE_COLUMNS.every(([k]) => md.includes(`\`${k}\``)) && md.split('\n').length === CATALOGUE_COLUMNS.length + 3); }
{ // the benchmark record of WASP-12 (tools/survey/system.mjs, 2026-12-13)
  const W = JSON.parse(readFileSync(new URL('./fixtures/survey/system_WASP-12.json', import.meta.url), 'utf8')), r = catalogueRows(W)[0], P = W.planets[0];
  check('WASP-12 b from its record: the cells are the record\'s numbers', r.planet === 'WASP-12 b' && r.period === P.timing.per && r.rprs === P.missions[0].fit.rprs.value && r.k === P.joint.k_ms.value && r.mass === P.joint.mplanet.value && r.ecc === null && r.ecc_upper95 === P.joint.ecc.upper95 && r.dpdt === P.baseline.quadratic.dPdt_ms_yr && r.baseline_flags === 'decay candidate',
    `P ${r.period} d, Rp/R★ ${r.rprs}, K ${r.k} m/s, ${r.mass} MJ, e < ${r.ecc_upper95}, dP/dt ${r.dpdt} ± ${r.dpdt_err} ms/yr`); }

{ // the catalogue read back for look-ups (the Search page's survey block), with the numbers written by hand
  const { readCatalogue, valueWithError, catalogueSummary, catalogueKey } = await import('../src/core/surveycatalogue.js');
  const W = JSON.parse(readFileSync(new URL('./fixtures/survey/system_WASP-12.json', import.meta.url), 'utf8')), rows = catalogueRows(W);
  const J = JSON.parse(JSON.stringify({ format: 'esl-survey-catalogue', built: '2026-12-13', columns: CATALOGUE_COLUMNS.map(([key, unit, meaning]) => ({ key, unit, meaning })), rows: rows.map((r) => CATALOGUE_COLUMNS.map(([k]) => r[k] ?? null)) }));
  const C = readCatalogue(J), o = C.of('  wasp-12   B ');
  check('the catalogue file reads back by planet name without regard to case and spacing; another format or a missing planet gives null', C.planets === rows.length && o && o.planet === 'WASP-12 b' && o.period === rows[0].period && C.of('WASP-12 c') === null && readCatalogue({ rows: [] }) === null && catalogueKey(' A  b') === 'a b');
  check('a value is written at its error\'s two leading digits, two-sided where the sides differ', valueWithError(1.09141892, 0.00000031) === '1.09141892 ± 0.00000031' && valueWithError(0.1174, 0.1164, 0.1185) === '0.1174 +0.0011 −0.0010' && valueWithError(226.4, 4.1) === '226.4 ± 4.1' && valueWithError(NaN, 1) === '' && valueWithError(3.5, null) === '3.5');
  const T = catalogueSummary(o), at = (l) => T.find((x) => x.label.startsWith(l));
  check('the summary copies the row: period, Rp/R★, K and mass where detected, the period change with its flag as a candidate', at('Period').text === valueWithError(o.period, o.period_err) && at('Velocity amplitude').text === valueWithError(o.k, o.k_lo, o.k_hi) && at('Mass') && (!o.baseline_flags || /candidate, not a detection/.test(at('Period change').note)), T.map((x) => `${x.label}: ${x.text}`).slice(0, 4).join('; '));
  const U = catalogueSummary({ ...o, rv_detected: 0, k: null, mass: null, k_upper95: 12.34, mass_upper95: 0.0567, timing_flags: 'periodic candidate' }), ua = (l) => U.find((x) => x.label.startsWith(l));
  check('an undetected amplitude is an upper limit, never a value; timing flags are named as candidates; no row, no summary', ua('Velocity amplitude').text === '< 12.3 (95%)' && ua('Mass').text === '< 0.0567 (95%)' && ua('Timing flags').note === 'candidates, not detections' && catalogueSummary(null).length === 0); }
{ // the host's page file (tools/survey/hostpage.mjs): which mission the cards show, and the fold of a report's figure
  const { pageMission, reportFold } = await import('../tools/survey/hostpage.mjs'), { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const d = mkdtempSync(join(tmpdir(), 'esl-hostpage-test-')); mkdirSync(join(d, 'tess')); mkdirSync(join(d, 'kepler'));
  const H = { planets: [{ planet: 'b', missions: [{ mission: 'TESS', timed: 8, transits: 10 }, { mission: 'Kepler', timed: 390, transits: 400 }, { mission: 'K2', timed: 900, transits: 900 }] }] };
  check('the page shows the mission with the most timed transits among those with files (K2 has none here)', pageMission(H, d) === 'kepler' && pageMission({ planets: [{ planet: 'b', missions: [{ mission: 'K2', timed: 3 }] }] }, d) === null);
  // a transit of 1000 ppm with residuals of +100 and -100 ppm in turn: rms 100 ppm
  const hrs = [-2, -1, 0, 1, 2], mod = [1, 0.9995, 0.999, 0.9995, 1], f = mod.map((v, i) => v + (i % 2 ? -1e-4 : 1e-4));
  writeFileSync(join(d, 'fold.csv'), 'hours_from_mid_transit,flux,flux_err,model\n' + hrs.map((h, i) => `${h},${f[i]},0.0001,${mod[i]}`).join('\n') + '\n');
  const F = reportFold(join(d, 'fold.csv'), { windows: 41 });
  check('a report\'s fold is read into the figure\'s shape: bins, model in the same bins, rms of the residuals, the fit\'s number of windows; no file, no fold', F && F.hours.join() === hrs.join() && F.binned_model[2] === 0.999 && F.model.flux[2] === 0.999 && Math.abs(F.rms_ppm - 100) < 0.1 && F.windows === 41 && F.half_hours === 2 && F.from_report === true && reportFold(join(d, 'none.csv'), {}) === null, `rms ${F && F.rms_ppm} ppm`);
  rmSync(d, { recursive: true, force: true }); }

// a fit of sets too coarse for the planet: limits only, even when K comes out above 3σ
{ const S2 = JSON.parse(JSON.stringify(S)); S2.planets[0].joint = { ...S2.planets[0].joint, limit_only: true }; const r = catalogueRows(S2)[0];
  check('a limit-only velocity fit gives no mass, only its upper limit', r.rv_detected === 0 && r.mass == null && r.mass_upper95 === 1.08 && r.rv_status === 'upper limit only', `rv_status ${r.rv_status}, mass ${r.mass}, upper ${r.mass_upper95}`); }

console.log(ok ? '\nall passed' : '\nFAILED'); process.exit(ok ? 0 : 1);
