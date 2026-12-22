// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Published mid-transit times (src/core/timesources.js) and the site's copy (public/timing/, tools/timing/build_timing.mjs).
// References: astropy for HJD_TDB -> BJD_TDB (test/make_timing_reference.py); published period changes of WASP-12 b
// and HAT-P-7 b (Wang et al. 2024, VizieR J/ApJS/270/14/table2); Kepler against TESS for the same planets.
import { existsSync, readFileSync } from 'node:fs';
import { TIMING_SOURCES, timeToBjdTdb, timingKey, parseTimingTable, parseNeaTranmid, uniqueTimes, timesCount, readTimingIndex, timingOf, timingRows } from '../src/core/timesources.js';
import { fitEphemeris, assignEpochs, MS_PER_YEAR } from '../src/core/ephemeris.js';
import { compareTimes } from '../tools/tess/compare_times.mjs';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const src = (id) => TIMING_SOURCES.find((s) => s.id === id);

// ---- time systems ----
const ref = JSON.parse(readFileSync(new URL('./timing_reference.json', import.meta.url), 'utf8'));
const worst = Math.max(...ref.cases.map((c) => Math.abs(timeToBjdTdb(c.hjd_tdb, 'HJD_TDB', c.ra, c.dec).t - c.bjd_tdb) * 86400));
check('HJD_TDB -> BJD_TDB against astropy (four positions and dates)', worst < 0.1, `worst ${worst.toFixed(3)} s; the corrections are ${ref.cases.map((c) => ((c.bjd_tdb - c.hjd_tdb) * 86400).toFixed(2)).join(', ')} s`);
check('BJD-TDB spellings of the NASA archive are taken as they are', ['BJD-TDB', 'BJD/TDB', 'BJD-TBD', 'BJD_TT'].every((s) => timeToBjdTdb(2458000, s).t === 2458000 && !timeToBjdTdb(2458000, s).flag));
const u = timeToBjdTdb(2458000, 'BJD-UTC'), u2 = timeToBjdTdb(2458000, 'UTC-BJD');
check('BJD_UTC gains TDB - UTC (69.18 s in 2017)', Math.abs((u.t - 2458000) * 86400 - 69.184) < 0.01 && u2.t === u.t, `${((u.t - 2458000) * 86400).toFixed(3)} s`);
check('an unstated scale is kept and flagged; HJD without a position is refused', /not stated/.test(timeToBjdTdb(1, 'BJD').flag) && /not stated/.test(timeToBjdTdb(1, 'JD').flag) && timeToBjdTdb(2455000, 'HJD') === null && timeToBjdTdb(1, 'MJD') === null);
check('names compare without padding, case or spacing', timingKey('CoRoT-01') === timingKey('corot 1') && timingKey('WASP-012 b') === timingKey('WASP-12b') && timingKey('KOI-10.01') !== timingKey('KOI-1.01'));

// ---- the readers ----
const asu = (name, cols, units, rows) => `#Table\tx\n#Name: ${name}\n${cols.join('\t')}\n${units.join('\t')}\n${cols.map(() => '---').join('\t')}\n${rows.map((r) => r.join('\t')).join('\n')}\n`;
const iv = parseTimingTable(asu('J/ApJS/259/62/table4', ['Sys', 'Orbit', 'TTmid', 'e_TTmid', 'n_TTmid', 'Ntr', 'Ref'], ['', '', 'd', 'd', '', '', ''],
  [['WASP-012', '-10', '2457000.10000', '0.00030', 'BJD_TDB', '1', 'This work'], ['WASP-012', '-900', '2456000.20000', '0.00050', 'HJD_TDB', '1', '2013A&A...551A.108M'], ['WASP-012', '-950', '2455945.0', '0.001', 'MJD', '1', 'x'], ['WASP-012', '-5', '2457005.5', '', 'BJD_TDB', '1', 'This work']]),
  src('ivshina2022'), { position: () => ({ ra: 97.6366, dec: 29.6723 }) });
check('Ivshina & Winn: own times are TESS, compiled ones keep their paper; HJD converted; unknown scales and missing errors dropped',
  iv.rows.length === 2 && iv.rows[0].data === 'TESS' && iv.rows[1].data === 'literature' && iv.rows[1].ref === '2013A&A...551A.108M' && Math.abs(iv.rows[1].t - 2456000.2) * 86400 < 5 && /HJD_TDB/.test(iv.rows[1].flag) && iv.dropped['time system MJD'] === 1 && iv.dropped['no usable uncertainty'] === 1, JSON.stringify(iv.dropped));
const ho = parseTimingTable(asu('J/ApJS/225/9/table3', ['KOI', 'N', 'tn', 'O-C', 'e_O-C', 'Out', 'Over'], ['', '', 'd', 'min', 'min', '', ''], [['1.01', '3', '63.175389', '1.4400', '0.09', '0', '0'], ['1.01', '4', '65.645790', '-0.2710', '0.09', '4', '1']]), src('holczer2016'));
check('Holczer: t = 2454900 + tn + O-C, errors from minutes; outliers and overlaps flagged', ho.rows.length === 2 && Math.abs(ho.rows[0].t - (2454963.175389 + 0.001)) < 1e-9 && Math.abs(ho.rows[0].e - 0.0000625) < 1e-12 && ho.rows[0].name === 'KOI-1.01' && /outlier/.test(ho.rows[1].flag) && /overlaps/.test(ho.rows[1].flag));
const csv = 'pl_name,pl_tranmid,pl_tranmiderr1,pl_tranmiderr2,pl_tsystemref,pl_refname,pl_pubdate\n' +
  '"X b",2455000.1,0.001,-0.003,"BJD-TDB","<a href=https://ui.adsabs.harvard.edu/abs/2010ApJ...1A/abstract target=ref>A et al. 2010</a>","2010-01"\n' +
  '"X b",2455000.1,0.001,-0.001,"BJD","<a refstr=Q1 href=https://x target=ref>Q1-Q16 KOI Table</a>","2014-01"\n' +
  '"X b",2456000.1,0.001,-0.001,"BJD","<a refstr=Q1 href=https://x target=ref>Q1-Q17 DR25 KOI Table</a>","2018-01"\n' +
  '"X b",2459000.1,,,"BJD","<a href=https://x>ExoFOP</a>","2020-01"\n';
const ps = parseNeaTranmid(csv);
check('NASA archive: one time per paper, errors averaged, copies of an earlier value dropped, Kepler pipeline epochs tagged Kepler',
  ps.rows.length === 2 && ps.rows[0].e === 0.002 && ps.rows[0].ref === '2010ApJ...1A' && ps.rows[1].data === 'Kepler' && ps.dropped['the same value as an earlier paper'] === 1 && ps.dropped['no usable uncertainty'] === 1, JSON.stringify(ps.dropped));

// ---- one measurement once ----
const P = 2.5, mk = (t, data, ref) => ({ t, e: 0.001, data, ref });
const un = uniqueTimes([
  { source: 'a', rows: [mk(100, 'TESS', 'A'), mk(200.0, 'literature', '2010X')] },
  { source: 'b', rows: [mk(100.0005, 'TESS', 'B'), mk(102.5, 'TESS', 'B'), mk(200.001, 'literature', '2010X'), mk(200.002, 'literature', '2011Y')] },
], P);
const flag = (src, t) => un.find((r) => r.source === src && Math.abs(r.t - t) < 1e-6).unique;
check('the same TESS transit in two catalogues counts once; another transit counts', flag('a', 100) && !flag('b', 100.0005) && flag('b', 102.5));
check('a paper\'s time copied by a second catalogue counts once; another paper on the same transit counts', !flag('b', 200.001) && flag('b', 200.002));
// a paper's reference epoch (the NASA archive's table) on a transit that has a time is not counted, whatever its data
const ep = uniqueTimes([{ source: 'ivshina2022', rows: [mk(100, 'TESS', 'A')] }, { source: 'nea-ps', rows: [mk(100.002, 'literature', '2020Z'), mk(105, 'literature', '2021Z')] }], P);
const epc = timesCount(ep);
check('a paper\'s reference epoch on a TESS transit counts once; on a transit with no other time it counts as a paper\'s epoch, not a transit',
  !ep[1].unique && ep[2].unique && epc.transits === 1 && epc.tess === 1 && epc.papers === 1, JSON.stringify(epc));
check('timingRows: unique times only, labelled by catalogue', timingRows(un).length === 4 && timingRows(un, { whole: true }).length === 6 && /· TESS$/.test(timingRows(un)[0].src), timingRows(un)[0].src);

// ---- the site's copy, when built ----
const dir = new URL('../public/timing/', import.meta.url);
if (existsSync(new URL('index.json', dir))) {
  const raw = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8')), ix = readTimingIndex(raw);
  { // issue #38: the ESL TESS product of a planet the survey measured under its TOI name, and the catalogue's period
    const hd = ix.find('HD 31221 b'), w12 = ix.find('WASP-12 b');
    check('timing index: a planet\'s ESL TESS product under another of its names (HD 31221 b is TOI-4597.01), under its own (WASP-12 b); the catalogue\'s period', hd && hd.tessProduct === 'TOI-4597.01' && hd.oddEven && w12.tessProduct === 'WASP-12 b' && Math.abs(w12.per - 1.0914) < 1e-3,
      hd ? `HD 31221 b: ${hd.tessProduct}, odd/even ${hd.oddEven && hd.oddEven.depth_sigma}σ; WASP-12 b P ${w12.per}` : 'not in the index');
  }
  const of = (name) => { const e = ix.find(name); return e ? timingOf(raw, JSON.parse(readFileSync(new URL(`s${e.shard}.json`, dir), 'utf8')), e.name) : []; };
  const n = raw.planets.reduce((a, p) => a + p[3], 0), nu = raw.planets.reduce((a, p) => a + p[4], 0);
  check('copy: counts per planet add up to the counts per catalogue', raw.sources.reduce((a, s) => a + s.times, 0) === n && raw.sources.reduce((a, s) => a + s.times_unique, 0) === nu, `${raw.planets.length} planets, ${n} times, ${nu} unique`);
  const c = raw.count, ivw = raw.sources.filter((x) => x.id !== 'nea-ps').reduce((a, x) => a + x.times_unique, 0);
  const cc = raw.count_candidates || { candidates: 0, transits: 0 }, isC = (p) => p[7] === 1;
  const perPlanet = raw.planets.filter((p) => !isC(p)).reduce((a, p) => a + p[6][0] + p[6][1] + p[6][2], 0);
  check('copy: transits with an individual time = TESS + Kepler + literature = the catalogues\' unique times (papers\' epochs apart; TOI candidates counted apart)',
    c.transits === c.tess + c.kepler + c.literature && c.transits + cc.transits === ivw && perPlanet === c.transits && c.kepler === raw.sources.find((x) => x.id === 'holczer2016').times_unique,
    `${c.transits} transits (TESS ${c.tess}, Kepler ${c.kepler}, literature ${c.literature}); ${c.papers} papers' epochs`);
  // TESS Objects of Interest: flagged candidates, every time ours (ESL TESS), none a confirmed planet's
  const cands = ix.planets().filter((e) => e.candidate);
  check('copy: TOI candidates are flagged, named TOI-n.nn, timed only by the ESL TESS survey, and counted apart (a planet the archive itself names TOI-n.nn, as TOI-216.01, stays confirmed)', cands.length === cc.candidates && cands.every((e) => /^TOI-\d+\.\d\d$/.test(e.name) && Object.keys(e.sources).join() === 'esl-tess') && !cands.some((e) => e.sources['nea-ps']),
    `${cands.length} candidates, ${cc.transits} transits`);
  // WASP-12 b: the decay of its orbit from the per-transit times
  const w = of('WASP-12 b').filter((r) => r.unique && r.source !== 'nea-ps').sort((a, b) => a.t - b.t), wt = w.map((r) => r.t);
  const { epochs } = assignEpochs(wt, 1.0914203, wt[0]), q = fitEphemeris(epochs, wt, w.map((r) => r.e), 2);
  const dP = q.dPdt * MS_PER_YEAR, sdP = q.dPdtErr * MS_PER_YEAR, z = (dP - -30.19) / Math.hypot(sdP, 0.92);
  check('WASP-12 b: dP/dt from the unique per-transit times against Wang et al. 2024 (-30.19 ± 0.92 ms/yr)', Math.abs(z) < 2 && q.chi2 / q.dof < 1.5, `${dP.toFixed(2)} ± ${sdP.toFixed(2)} ms/yr from ${w.length} times (${z.toFixed(1)}σ), χ²/dof ${(q.chi2 / q.dof).toFixed(2)}`);
  const tessDup = of('WASP-12 b').filter((r) => r.source === 'wang2024' && !r.unique).length;
  check('WASP-12 b: Wang et al.\'s TESS times of transits Ivshina & Winn also measured are not counted again', tessDup > 30, `${tessDup} of Wang's times`);
  // Kepler (Holczer) against TESS: a Kepler-only linear ephemeris carried 11 years forward
  const kt = (name) => {
    const all = of(name), kep = all.filter((r) => r.source === 'holczer2016' && !r.flag), tess = all.filter((r) => r.data === 'TESS' && r.unique);
    const lin = fitEphemeris(kep.map((r) => r.epoch), kep.map((r) => r.t), kep.map((r) => r.e), 1);
    // q: what a period change of 1 ms/yr adds to each TESS time, 1/2 (dP/dt) T^2 / P with T from the middle of the Kepler
    // times, weighted like the O - C (taken at the mid-span instead it is 10% low once the TESS times spread over five years)
    const tK = (kep[0].t + kep[kep.length - 1].t) / 2, unit = 1e-3 / (365.25 * 86400);
    let sw = 0, swx = 0, sig = 0, swq = 0; for (const r of tess) { const p = lin.predict(Math.round((r.t - lin.t0) / lin.per)); sw += 1 / r.e ** 2; swx += (r.t - p.t) / r.e ** 2; sig = p.sigma; swq += (0.5 * unit * ((r.t - tK) * 86400) ** 2 / (lin.per * 86400) / 60) / r.e ** 2; }
    const oc = (swx / sw) * 1440, s = Math.hypot(1440 / Math.sqrt(sw), sig * 1440), yrs = (tess[0].t - kep[kep.length - 1].t) / 365.25;
    return { oc, s, z: oc / s, nk: kep.length, nt: tess.length, yrs, per: lin.per, perMsYr: swq / sw };
  };
  const t2 = kt('TrES-2 b');
  check('TrES-2 b: the Kepler ephemeris predicts the TESS transits (no offset between the missions\' clocks)', Math.abs(t2.z) < 3, `TESS − prediction ${t2.oc.toFixed(2)} ± ${t2.s.toFixed(2)} min (${t2.z.toFixed(1)}σ), ${t2.nk} Kepler and ${t2.nt} TESS times`);
  // HAT-P-7 b's period grows (Wang et al. 2024: +18.28 ± 4.05 ms/yr): the TESS times come late by 1/2 (dP/dt) T^2 / P
  const h7 = kt('HAT-P-7 b'), exp = 18.28 * h7.perMsYr, sexp = exp * 4.05 / 18.28;
  check('HAT-P-7 b: TESS late against Kepler by what its published period change predicts', Math.abs(h7.oc - exp) < 2 * Math.hypot(h7.s, sexp), `${h7.oc.toFixed(2)} ± ${h7.s.toFixed(2)} min measured, ${exp.toFixed(2)} ± ${sexp.toFixed(2)} min from Wang et al.'s dP/dt`);
  const h11 = kt('HAT-P-11 b');
  console.log(`note HAT-P-11 b: TESS − Kepler prediction ${h11.oc.toFixed(2)} ± ${h11.s.toFixed(2)} min (${h11.z.toFixed(1)}σ; not explained here, docs/guide/validation.md)`);
}
// our TESS times (esl-tess) against the catalogues' times of the same transits, over every planet both hold
// (tools/tess/compare_times.mjs; the same photons, so the pulls are well under 1: what is checked is no offset and few outliers)
if (existsSync(new URL('../public/timing/index.json', import.meta.url))) {
  const cmp = compareTimes(), iw = cmp.ivshina2022, wg = cmp.wang2024;
  if (iw.transits > 100) check('ESL TESS times against Ivshina & Winn 2022, every transit in both: no offset, median |Δ| under 0.3 min, under 0.5% beyond 5σ', Math.abs(iw.wmean_dt_min) < 3 * iw.wmean_err_min + 0.02 && iw.median_abs_dt_min < 0.3 && iw.pull_beyond5 < 0.005 * iw.transits,
    `${iw.transits} transits on ${iw.planets} planets: ours − theirs ${iw.wmean_dt_min.toFixed(3)} ± ${iw.wmean_err_min.toFixed(3)} min, median |Δ| ${iw.median_abs_dt_min.toFixed(2)} min, ${iw.pull_beyond5} beyond 5σ; errors ${iw.median_err_ours.toFixed(2)} and ${iw.median_err_theirs.toFixed(2)} min`);
  if (wg.transits > 100) check('ESL TESS times against Wang et al. 2024, every transit in both: offset under 0.1 min, median |Δ| under 0.7 min, under 0.5% beyond 5σ', Math.abs(wg.wmean_dt_min) < 0.1 && wg.median_abs_dt_min < 0.7 && wg.pull_beyond5 < 0.005 * wg.transits,
    `${wg.transits} transits on ${wg.planets} planets: ours − theirs ${wg.wmean_dt_min.toFixed(3)} ± ${wg.wmean_err_min.toFixed(3)} min, median |Δ| ${wg.median_abs_dt_min.toFixed(2)} min, ${wg.pull_beyond5} beyond 5σ; errors ${wg.median_err_ours.toFixed(2)} and ${wg.median_err_theirs.toFixed(2)} min; offset planets ${wg.planets_offset.map((x) => x.name).join(', ')}`);
}
process.exit(ok ? 0 : 1);
