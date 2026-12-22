// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Radial velocities from archives (src/core/rvsources.js): query building, the parsers against saved VizieR responses
// (test/data/rv/, fetched 2026-11-16), the search driver with a fake fetch, and two systems end to end: the archive's
// velocities fitted here, K compared with the value published from the same data.
//   51 Peg b, HIRES (Butler et al. 2017 table): Butler et al. (2017) Table 2 give K = 56.05 ± 0.60 m/s from these 43 velocities.
//   HD 80606 b, HIRES (Tal-Or et al. 2019): published K from other data sets 465.5-476.1 m/s (NASA Exoplanet Archive
//   rows); this repository's stored fit of the EXOTIC compilation (public/examples/results/hd80606-rv.json) 469.6 ± 0.4.
import { readFileSync } from 'node:fs';
import { RV_SOURCES, sourceById, listQuery, dataQuery, parseASU, parseStarList, parseRVTable, findRadialVelocities, provenanceOf, moved, trackSep, VIZIER_MIRRORS, parseCSV, parseEsoRV, esoQuery, robustKeep, butlerTime, BUTLER_GEOCENTRIC, uniqueOf } from '../src/core/rvsources.js';
import { matchExposures, markRepeats, clockOffset } from '../src/core/rvunique.js';
import { tdbMinusUtc } from '../src/core/timescale.js';
import { runSession, FORMAT, FORMAT_VERSION } from '../src/core/session.js';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const fx = (f) => readFileSync(new URL('./data/rv/' + f, import.meta.url), 'utf8');
const talor = sourceById('hires-talor2019'), butler = sourceById('hires-butler2017'), bank = sourceById('harps-rvbank'), lick = sourceById('lick-fischer2014'), cls = sourceById('hires-cls2021'), eso = sourceById('harps-eso-rvcat');
const PEG = { ra: 344.36754, dec: 20.769096 }, H80606 = { ra: 140.6566, dec: 50.6036 };

// ---- queries
{
  const u = listQuery(talor, 344.36754, 20.769096, { base: VIZIER_MIRRORS[0] });
  check('star-list query', u === 'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=J%2FMNRAS%2F484%2FL8%2Fstars&-c=344.367540%20%2B20.769096&-c.rs=10&-out=Name&-out.add=_r&-sort=_r', u);
  const d = dataQuery(bank, 'GJ882');
  check('data query (HARPS RVBank, with its flag column)', d.includes('-source=J%2FA%2BA%2F636%2FA74%2Frvbank') && d.includes('Name=GJ882') && d.includes('-out=Name%2CBJD%2CDRVmlcnzp%2Ce_DRVmlcnzp%2CFlag') && d.endsWith('-out.max=unlimited'), d);
  let threw = false; try { listQuery(talor, NaN, 1); } catch { threw = true; } check('a search without coordinates is refused', threw);
}

// ---- parsers
{
  check('server fault is an error, not an empty answer', parseASU(fx('server_error.tsv')).status === 'error');
  check('valid answer with no rows is empty', parseASU(fx('hd80606_lick_list_norows.tsv')).status === 'empty' && parseASU(fx('empty_result.tsv')).status === 'empty');
  check('an HTML page is an error', parseASU('<!doctype html><html>Page unavailable</html>').status === 'error');
  let threw = false; try { parseStarList(fx('server_error.tsv'), talor); } catch { threw = true; } check('star list throws on a server fault (the driver then tries another mirror)', threw);
  const sl = parseStarList(fx('51peg_rvbank_list.tsv'), bank);
  check('star list by position: 51 Peg is GJ 882 in the RVBank', sl.length === 1 && sl[0].name === 'GJ882' && Math.abs(sl[0].sep - 3.356) < 1e-9, JSON.stringify(sl));
  const sl2 = parseStarList(fx('51peg_lick_list.tsv'), lick);
  check('star list: Lick names stars by HD number', sl2[0].name === '217014', JSON.stringify(sl2));

  const a = parseRVTable(fx('51peg_talor_data.tsv'), talor, 'HD217014'), a2 = parseRVTable(fx('51peg_butler_data.tsv'), butler, 'HD217014');
  check('51 Peg, HIRES: one set after the CCD upgrade; 43 velocities in Butler 2017, 46 in Tal-Or 2019', a.sets.length === 1 && a.sets[0].name === 'HIRES post-2004' && a.sets[0].n === 46 && a2.sets.length === 1 && a2.sets[0].n === 43, `${a.sets.map((s) => s.name + ' ' + s.n).join(', ')}; ${a2.sets[0].n}`);
  check('51 Peg, HIRES: first row as in the files (Tal-Or corrects the velocity), its BJD_UTC put on TDB (+65.18 s in 2006)', Math.abs(a.sets[0].t[0] - (2453927.05042 + 65.184 / 86400)) < 2e-7 && a.sets[0].v[0] === 39.999 && a.sets[0].e[0] === 0.998 && a2.sets[0].v[0] === 40.54 && a2.sets[0].e[0] === 0.97, `t0 ${a.sets[0].t[0]} v0 ${a.sets[0].v[0]} / ${a2.sets[0].v[0]}`);
  const b = parseRVTable(fx('hd80606_talor_data.tsv'), talor, 'HD80606');
  check('HD 80606, HIRES: split at the 2004 CCD upgrade', b.sets.length === 2 && b.sets[0].name === 'HIRES pre-2004' && b.sets[0].t1 < 2453225 && b.sets[1].t0 > 2453225, b.sets.map((s) => `${s.name} ${s.n} pts ${s.span.toFixed(0)} d`).join(', '));
  const nb = b.sets.reduce((x, s) => x + s.n, 0), bb = parseRVTable(fx('hd80606_butler_data.tsv'), butler, 'HD80606');
  check('HD 80606: Butler 2017 and Tal-Or 2019 hold the same 97 epochs', nb === 97 && bb.sets.reduce((x, s) => x + s.n, 0) === 97 && bb.sets[1].t.every((t, i) => t === b.sets[1].t[i]), `${nb} and ${bb.sets.reduce((x, s) => x + s.n, 0)}`);
  const c = parseRVTable(fx('51peg_rvbank_data.tsv'), bank, 'GJ882');
  // TOI-2202 in RVBank 2024 (VizieR, December 2026): five of 26 exposures are failed spectra (CCF contrast 1.5 % against
  // 55 %, FWHM 3.5 km/s against 7.3) with Flag 0 and velocities 43 km/s from the rest; they would wreck any fit
  const toi = parseRVTable(fx('toi2202_rvbank2024_data.tsv'), sourceById('harps-rvbank2024'), 'TOI-2202'), tv = toi.sets.flatMap((s) => Array.from(s.v));
  check('TOI-2202, RVBank 2024: the failed exposures (43 km/s off, not flagged) are left out, counted and kept known by time', toi.dropped.outlier === 5 && tv.length === 21 && Math.max(...tv) - Math.min(...tv) < 400 && toi.sets[0].rejectedT.length === 5 && toi.notes.some((n) => /5 velocities far from the rest/.test(n)), `${tv.length} kept; dropped ${JSON.stringify(toi.dropped)}`);
  const nc = c.sets.reduce((x, s) => x + s.n, 0);
  check('51 Peg, HARPS RVBank: NZP-corrected velocities, flagged points out', c.sets.length >= 1 && nc === 87 && c.dropped.flagged === 4 && c.sets.every((s) => s.medErr > 0.3 && s.medErr < 3), `${c.sets.map((s) => s.name + ' ' + s.n).join(', ')}; dropped ${JSON.stringify(c.dropped)}`);
  const d = parseRVTable(fx('51peg_lick_data.tsv'), lick, '217014');
  check('51 Peg, Lick: one set per dewar, times + 2400000', d.sets.map((s) => s.name).sort().join() === 'Lick dewar 13,Lick dewar 6,Lick dewar 8' && d.sets.reduce((x, s) => x + s.n, 0) === 354 && d.sets.every((s) => s.t0 > 2.44e6 && s.t1 < 2.46e6), `${d.sets.map((s) => s.name + ' ' + s.n).join(', ')}; missing ${d.dropped.missing}`);
  const pv = provenanceOf(talor, a.sets[0], { star: 'HD217014', url: 'u', retrieved: '2026-11-16' });
  check('provenance carries the reference and bibcode', pv.bibcode === '2019MNRAS.484L...8T' && pv.doi === '10.1093/mnrasl/sly227' && pv.n === 46 && pv.time_standard.startsWith('BJD'));
}

// ---- the search driver with saved responses; the first mirror always fails
{
  const calls = [];
  const fetchText = async (url) => {
    calls.push(url);
    if (url.startsWith(VIZIER_MIRRORS[0])) return fx('server_error.tsv');
    if (url.startsWith(eso.tap)) return fx('51peg_eso.csv');
    const src = RV_SOURCES.find((s) => s.list && (url.includes(encodeURIComponent(s.list)) || url.includes(encodeURIComponent(s.data))));
    const key = { 'hires-talor2019': 'talor', 'hires-butler2017': 'butler', 'harps-rvbank': 'rvbank', 'lick-fischer2014': 'lick', 'hires-cls2021': 'cls', 'harps-rvbank2024': 'rvbank2024' }[src.id];
    return fx(`51peg_${key}_${url.includes(encodeURIComponent(src.list)) ? 'list' : 'data'}.tsv`);
  };
  const out = await findRadialVelocities({ ...PEG, fetchText, now: () => '2026-11-16T00:00:00Z', sources: RV_SOURCES.filter((x) => x.kind !== 'bundle') });
  const by = Object.fromEntries(out.map((r) => [r.source.id, r]));
  check('search: every source found 51 Peg (VizieR ones via the second mirror)', out.every((r) => r.status === 'found' && (r.source.kind === 'tap' || r.mirror === VIZIER_MIRRORS[1])), out.map((r) => `${r.source.id} ${r.status} ${r.sets.map((s) => s.n).join('+')}`).join('; '));
  // the same exposures in several archives: each is kept once, by the better-ranked reduction
  const rep = (id, set) => by[id].sets.find((x) => x.name === set).repeat;
  const line = out.flatMap((r) => r.sets.map((x) => `${r.source.id}:${x.name} ${x.repeat.nUnique}/${x.n}`)).join('; ');
  check('repeats: Butler 2017 is all in Tal-Or 2019 (43 of 43), at 0 s clock offset', rep('hires-butler2017', 'HIRES post-2004').nUnique === 0 && rep('hires-butler2017', 'HIRES post-2004').dupOf[0].offset_s === 0, line);
  check('repeats: every Tal-Or exposure of 51 Peg is in the CLS (46 of its 74; 28 later ones unique), offset < 3 s once both are BJD_TDB', rep('hires-cls2021', 'HIRES post-2004').nUnique === 28 && rep('hires-cls2021', 'HIRES post-2004').dupOf[0].n === 46 && Math.abs(rep('hires-cls2021', 'HIRES post-2004').dupOf[0].offset_s) < 3, JSON.stringify(rep('hires-cls2021', 'HIRES post-2004').dupOf));
  const v24 = by['harps-rvbank2024'];
  check('RVBank 2024: 51 Peg in two fibre eras (87 + 171), 50 flagged (S/N too high) left out, times BJD_UTC -> TDB', v24.sets.map((x) => `${x.name}:${x.n}`).join() === 'HARPS pre-2015:87,HARPS post-2015:171' && /BJD_UTC converted/.test(v24.notes.join()) && /50 flagged/.test(v24.notes.join()), v24.notes.join(' | '));
  check('repeats: RVBank 2020 is all in RVBank 2024 at 0 s once the 2024 BJD_UTC is put on TDB (it was 67.19 s apart)', rep('harps-rvbank', 'HARPS pre-2015').nUnique === 0 && Math.abs(rep('harps-rvbank', 'HARPS pre-2015').dupOf[0].offset_s) < 1, JSON.stringify(rep('harps-rvbank', 'HARPS pre-2015').dupOf));
  check('repeats: ESO 2013 pipeline velocities are the RVBank exposures (91 = 87 kept + 4 flagged), offset < 2 s after BJD_UTC -> TDB', rep('harps-eso-rvcat', 'HARPS pre-2015 DRS G2 mask v3.5').nUnique === 0 && rep('harps-eso-rvcat', 'HARPS pre-2015 DRS G2 mask v3.5').nDup === 91 && Math.abs(rep('harps-eso-rvcat', 'HARPS pre-2015 DRS G2 mask v3.5').dupOf[0].offset_s) < 2, JSON.stringify(rep('harps-eso-rvcat', 'HARPS pre-2015 DRS G2 mask v3.5').dupOf));
  check('repeats: ESO 2018 velocities: 217 of 218 are RVBank 2024 exposures (171 kept, 46 it flagged); APF (283) is in no other archive', rep('harps-eso-rvcat', 'HARPS post-2015 DRS G2 mask v3.8').nUnique === 1 && rep('hires-cls2021', 'APF').nUnique === 283, JSON.stringify(rep('harps-eso-rvcat', 'HARPS post-2015 DRS G2 mask v3.8').dupOf));
  check('repeats: all 340 CLS Lick velocities are Fischer 2014 exposures (dewars 13, 8, 6)', rep('hires-cls2021', 'Lick (CLS)').nUnique === 0 && rep('hires-cls2021', 'Lick (CLS)').dupOf.length === 3);
  const u = uniqueOf(by['hires-cls2021'].sets.find((x) => x.name === 'HIRES post-2004'));
  check('uniqueOf: the 28 unique CLS HIRES velocities include those after Tal-Or’s last (2014)', u.t.length === 28 && u.t.filter((x) => x > 2456913.76).length >= 10, `${u.t.length}, ${u.t.filter((x) => x > 2456913.76).length} after 2014`);
  check('search: sets carry provenance', by['lick-fischer2014'].sets[0].provenance.retrieved === '2026-11-16T00:00:00Z' && by['harps-rvbank'].star === 'GJ882');
  const none = await findRadialVelocities({ ra: 140.6566, dec: 50.6036, fetchText: async () => fx('empty_result.tsv'), sources: [bank] });
  check('search: no star at the position (on two mirrors) is "none"', none[0].status === 'none');
  const flaky = await findRadialVelocities({ ra: 344.36754, dec: 20.769096, sources: [bank], fetchText: async (u) => (u.startsWith(VIZIER_MIRRORS[0]) ? fx('empty_result.tsv') : u.includes('rvbank') ? fx('51peg_rvbank_data.tsv') : fx('51peg_rvbank_list.tsv')) });
  check('search: an empty answer from one mirror is checked on the next', flaky[0].status === 'found' && flaky[0].mirror === VIZIER_MIRRORS[1], `${flaky[0].status} via ${flaky[0].mirror}`);
  // a mirror whose database is down answers HTTP 200 with an error page (the CfA mirror's own answer of 2026-12-14, kept as a fixture)
  { const { vizierError } = await import('../src/core/starcat.js'), page = readFileSync(new URL('./fixtures/vizier/cfa_database_down.txt', import.meta.url), 'utf8');
    check('a mirror\'s error page is named as an error; a table, an empty table and no text are not', vizierError(page) === 'VizieR: The database is not currently reachable.' && vizierError(fx('empty_result.tsv')) === null && vizierError(fx('51peg_rvbank_list.tsv')) === null && vizierError(null) === null, vizierError(page));
    const down = await findRadialVelocities({ ra: 344.36754, dec: 20.769096, sources: [bank], retryWait: 0, fetchText: async () => page });
    check('search: the error page on every mirror is "error" with the mirror\'s message, never "no star here"', down[0].status === 'error' && /database is not currently reachable/.test(down[0].message), `${down[0].status}: ${down[0].message}`);
    const half = await findRadialVelocities({ ra: 344.36754, dec: 20.769096, sources: [bank], retryWait: 0, fetchText: async (u) => (u.startsWith(VIZIER_MIRRORS[0]) ? page : u.includes('rvbank') ? fx('51peg_rvbank_data.tsv') : fx('51peg_rvbank_list.tsv')) });
    check('search: with the first mirror\'s database down the star is found on the next', half[0].status === 'found' && half[0].mirror === VIZIER_MIRRORS[1], `${half[0].status} via ${half[0].mirror}`); }
  const bad = await findRadialVelocities({ ra: 1, dec: 1, fetchText: async () => { throw new Error('Failed to fetch'); }, sources: [bank] });
  check('search: a cross-origin refusal on every mirror is "error", said as such', bad[0].status === 'error' && /cannot be reached from a browser/.test(bad[0].message), bad[0].message);
  const one = await findRadialVelocities({ ra: 1, dec: 1, sources: [bank], fetchText: async (u) => { if (u.startsWith(VIZIER_MIRRORS[0])) return fx('empty_result.tsv'); throw new TypeError('Failed to fetch'); } });
  check('search: "none" from one mirror while the others are unreachable says so', one[0].status === 'none' && /one mirror answered/.test(one[0].message), one[0].message);
}

// ---- ESO's HARPS catalogue (TAP, CSV) and the California Legacy Survey
{
  const c = parseCSV('a,b,c\n1,"x, y",""""\n2,,z\r\n');
  check('CSV: quoted commas and quotes, CRLF', c.columns.join() === 'a,b,c' && c.rows.length === 2 && c.rows[0][1] === 'x, y' && c.rows[0][2] === '"' && c.rows[1][1] === '' && c.rows[1][2] === 'z', JSON.stringify(c));
  let threw = ''; try { parseCSV('<?xml version="1.0"?><VOTABLE><RESOURCE><INFO name="QUERY_STATUS" value="ERROR"> Encountered &quot;SUM&quot;.</INFO></RESOURCE></VOTABLE>'); } catch (e) { threw = e.message; }
  check('CSV: a TAP error document is an error naming the reason', /refused the query: Encountered "SUM"/.test(threw), threw);
  const q = esoQuery(eso, PEG.ra, PEG.dec);
  check('ESO query: one ADQL cone on the SIMBAD position, CSV', q.startsWith('https://archive.eso.org/tap_cat/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=csv&QUERY=') && decodeURIComponent(q).includes("CIRCLE('ICRS',344.367540,20.769096,0.002778)") && decodeURIComponent(q).includes('FROM safcat.HARPS_RVCAT_V1'), decodeURIComponent(q).slice(0, 160));
  const r = parseEsoRV(fx('51peg_eso.csv'), eso, PEG);
  const pre = r.sets.find((x) => /pre-2015/.test(x.name)), post = r.sets.find((x) => /post-2015/.test(x.name));
  check('ESO 51 Peg: 309 rows in two sets (2013 DRS 3.5, 2018 DRS 3.8), SIMBAD star found', r.star === '* 51 Peg' && r.sets.length === 2 && pre.n === 91 && post.n === 218 && r.sep < 5, `${r.star} at ${r.sep.toFixed(2)}″: ${r.sets.map((x) => x.name + ' ' + x.n).join(', ')}`);
  const raw = parseCSV(fx('51peg_eso.csv')), i0 = raw.rows.findIndex((x) => Number(x[raw.columns.indexOf('drs_bjd')]) === Math.min(...raw.rows.map((y) => Number(y[raw.columns.indexOf('drs_bjd')]))));
  const bjd = Number(raw.rows[i0][raw.columns.indexOf('drs_bjd')]), vk = Number(raw.rows[i0][raw.columns.indexOf('drs_ccf_rvc')]), nk = Number(raw.rows[i0][raw.columns.indexOf('drs_ccf_noise')]), dn = Number(raw.rows[i0][raw.columns.indexOf('drs_drift_noise')]);
  check('ESO 51 Peg first row: BJD_UTC + TDB − UTC (67.18 s in 2013), km/s -> m/s, error √(ccf² + drift²)', Math.abs(pre.t[0] - (bjd + 67.184 / 86400)) < 1e-8 && Math.abs(pre.v[0] - vk * 1000) < 1e-9 && Math.abs(pre.e[0] - Math.hypot(nk * 1000, dn)) < 1e-12, `t ${pre.t[0]} v ${pre.v[0].toFixed(2)} e ${pre.e[0].toFixed(3)}`);
  const tc = parseEsoRV(fx('taucet_eso.csv'), eso, { ra: 26.01701, dec: -15.93748 }), names = tc.sets.map((x) => x.name);
  check('ESO tau Ceti: G2 and K5 masks and EGGS are their own sets', names.some((x) => /pre-2015 DRS K5/.test(x)) && names.some((x) => /pre-2015 DRS G2/.test(x)) && names.some((x) => /EGGS/.test(x)), names.join(', '));
  const g2 = tc.sets.find((x) => x.name === 'HARPS pre-2015 DRS G2 mask v3.5'), k5 = tc.sets.find((x) => x.name === 'HARPS pre-2015 DRS K5 mask v3.5');
  const med = (a) => Float64Array.from(a).sort()[a.length >> 1], dmask = med(k5.v) - med(g2.v);
  check('ESO tau Ceti: the K5 and G2 masks differ by 16 m/s, so one zero point for both would be wrong', Math.abs(dmask - 16) < 3, `${dmask.toFixed(1)} m/s`);
  const sd = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
  check('ESO tau Ceti: sentinel, sign-flipped and 7 km/s-error rows left out (scatter of the G2 set below 10 m/s)', tc.dropped.flagged >= 1 && tc.dropped.outlier >= 5 && sd(Array.from(g2.v)) < 10, `dropped ${JSON.stringify(tc.dropped)}; G2 n ${g2.n}, sd ${sd(Array.from(g2.v)).toFixed(2)} m/s`);
  check('robustKeep: a binary’s ±20 km/s orbit is kept, a 900 km/s point is not', robustKeep([0, 20000, -20000, 15000, -15000, 900000], [1, 1, 1, 1, 1, 1]).length === 5);

  const cl = parseStarList(fx('51peg_cls_list.tsv'), cls), cd = parseRVTable(fx('51peg_cls_data.tsv'), cls, '217014', PEG);
  check('CLS 51 Peg: star 217014; sets HIRES post-2004 (74), APF (283), Lick (CLS) (340), each its instrument', cl[0].name === '217014' && cd.sets.map((x) => `${x.name}:${x.n}:${x.family}`).sort().join() === 'APF:283:APF,HIRES post-2004:74:HIRES,Lick (CLS):340:Lick', cd.sets.map((x) => `${x.name}:${x.n}:${x.family}`).join(', '));
}

// ---- time scales of the California Planet Search tables (src/core/rvsources.js butlerTime)
{
  const tal = parseRVTable(fx('51peg_talor_data.tsv'), talor, 'HD217014', PEG).sets[0], talNoPos = parseRVTable(fx('51peg_talor_data.tsv'), talor, 'HD217014').sets[0];
  const clsH = parseRVTable(fx('51peg_cls_data.tsv'), cls, '217014', PEG).sets.find((x) => x.name === 'HIRES post-2004');
  const near = (a, t) => a.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), Infinity);
  const after = Array.from(tal.t).filter((t) => t > BUTLER_GEOCENTRIC[1][0]);
  const dFix = after.map((t) => (near(clsH.t, t) - t) * 86400), dRaw = Array.from(talNoPos.t).filter((t) => t > BUTLER_GEOCENTRIC[1][0]).map((t) => (near(clsH.t, t) - t) * 86400);
  check('Butler/Tal-Or after 2008-12-17 are geocentric: made barycentric they meet the CLS within 3 s (34 exposures of 51 Peg)', after.length === 34 && dFix.every((d) => Math.abs(d) < 3), `max |Δ| ${Math.max(...dFix.map(Math.abs)).toFixed(1)} s`);
  check('... and left geocentric they would miss it by up to 8 min (the barycentric light time)', Math.max(...dRaw.map(Math.abs)) > 400, `max |Δ| ${Math.max(...dRaw.map(Math.abs)).toFixed(0)} s`);
  check('butlerTime: before 2008 only TDB − UTC; geocentric nights need the position', Math.abs(butlerTime(2453000, NaN, NaN) - 2453000 - tdbMinusUtc(2453000)) < 1e-9 && (() => { try { butlerTime(2455000, NaN, NaN); return false; } catch { return true; } })());
}

// ---- matching exposures between archives (src/core/rvunique.js)
{
  const seq = Array.from({ length: 10 }, (_, i) => 2455000 + (i * 64) / 86400);
  const m1 = matchExposures(seq, seq.map((t) => t + 67 / 86400));
  check('match: a 64-s sequence with a 67-s clock offset pairs one to one, the offset measured', m1.pairs.length === 10 && m1.pairs.every(([k, j]) => k === j) && Math.abs(m1.offset * 86400 - 67) < 0.01 && m1.clear, `${m1.pairs.length} pairs, offset ${(m1.offset * 86400).toFixed(2)} s`);
  const m2 = matchExposures(seq, seq.filter((_, i) => i % 2).map((t) => t + 0.5 / 86400));
  check('match: half the sequence in the other archive pairs with exactly its own exposures', m2.pairs.length === 5 && m2.pairs.every(([k, j]) => j === 2 * k + 1));
  const iso = [2455000.5, 2455010.5, 2455020.5], m3 = matchExposures(iso, iso.map((t) => t + 400 / 86400));
  check('match: isolated exposures stamped 400 s apart (start vs middle of a long exposure) still pair', m3.pairs.length === 3, `${m3.pairs.length}`);
  const m4 = matchExposures(seq, [2455001.5, 2455002.5]);
  check('match: different nights do not pair', m4.pairs.length === 0 && !clockOffset(seq, [2455001.5]).clear);
  const marks = markRepeats([{ key: 'A:1', family: 'X', rank: 1, source: 'A', t: seq }, { key: 'B:1', family: 'X', rank: 2, source: 'B', t: [...seq.slice(0, 4), 2455003] }, { key: 'C:1', family: 'Y', rank: 3, source: 'C', t: seq }]);
  check('markRepeats: the worse-ranked set loses its shared exposures; another instrument keeps all', marks.get('B:1').nDup === 4 && marks.get('B:1').nUnique === 1 && marks.get('A:1').nDup === 0 && marks.get('C:1').nDup === 0);
}

// ---- end to end: fit the archive's velocities and compare K
const session = (name, star, planet, sets, free, extraPriors = {}) => ({
  format: FORMAT, version: FORMAT_VERSION, name, star, planets: [{ letter: 'b', parameters: planet }], kepler: true, time_reference: 0,
  limb_darkening: { law: 'quadratic', coefficients: [0.4, 0.25] },
  data: { light_curve: null, radial_velocity: sets.map((s) => ({ name: s.name, time: Array.from(s.t), velocity: Array.from(s.v), velocity_err: Array.from(s.e) })), timing: [] },
  fit: { use: { lc: false, rv: true, timing: false }, free, fixed: { rvlin: 0, rvquad: 0, ...Object.fromEntries(sets.map((_, k) => [`jit@rv${k + 1}`, 0])) }, priors: extraPriors, sampler: { nlive: 300, fracRemain: 0.01, seed: 11, maxCalls: 4e5 } },
});
const U = (a, b) => ({ type: 'uniform', a, b });
{
  const sets = parseRVTable(fx('51peg_butler_data.tsv'), butler, 'HD217014', PEG).sets, t0 = sets[0].t[0];
  const s = session('51 Peg', { teff: 5768, mstar: 1.09, rstar: 1.15, feh: 0.2 }, { rprs: 0.1, ars: 9, inc: 90, per: 4.2307969, tmid: t0, ecc: 0, omega: 90, mplanet: 0.46 }, sets,
    [{ key: 'per', prior: U(4.2306, 4.2310) }, { key: 'tmid', prior: U(t0 - 2.2, t0 + 2.2) }, { key: 'mplanet', prior: U(0.2, 0.8) }, { key: 'jit@rv1', prior: U(0, 15) }]);
  const t = Date.now(), r = (await runSession(s)).session.result, K = r.derived.K;
  const z = (K.median - 56.05) / Math.hypot(0.5 * (K.plus + K.minus), 0.60);
  check('51 Peg b from the archive’s HIRES velocities (Butler 2017 table): K against Butler et al. 2017 (same 43 velocities)', r.converged && Math.abs(z) < 2,
    `K = ${K.median.toFixed(2)} +${K.plus.toFixed(2)} −${K.minus.toFixed(2)} m/s against 56.05 ± 0.60 (${z.toFixed(2)}σ); P = ${r.parameters[0].median.toFixed(6)} d; ${r.ncalls} calls, ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
{
  const sets = parseRVTable(fx('hd80606_talor_data.tsv'), talor, 'HD80606', H80606).sets;
  const s = session('HD 80606', { teff: 5565, mstar: 1.05, rstar: 1.066, feh: 0.35 }, { rprs: 0.1, ars: 94.45, inc: 89.269, per: 111.4367, tmid: 2458888.0757, ecc: 0.9316, omega: -58.8, mplanet: 4.19 }, sets,
    [{ key: 'per', prior: U(111.40, 111.47) }, { key: 'tmid', prior: U(2458887.0757, 2458889.0757) }, { key: 'ecc', prior: U(0.90, 0.96) }, { key: 'omega', prior: U(-70, -50) }, { key: 'mplanet', prior: U(3, 5.5) }, { key: 'jit@rv1', prior: U(0, 40) }, { key: 'jit@rv2', prior: U(0, 40) }]);
  const t = Date.now(), r = (await runSession(s)).session.result, K = r.derived.K, sk = 0.5 * (K.plus + K.minus);
  const z = (K.median - 469.62) / Math.hypot(sk, 0.39);
  const ecc = r.parameters.find((p) => p.key === 'ecc');
  check('HD 80606 b from the archive’s HIRES velocities (two eras): K against the compilation fit and the published range', r.converged && Math.abs(z) < 3 && K.median > 462 && K.median < 480,
    `K = ${K.median.toFixed(1)} ± ${sk.toFixed(1)} m/s; compilation fit 469.6 ± 0.4 (${z.toFixed(2)}σ); published 465.5-476.1; e = ${ecc.median.toFixed(4)} ± ${(0.5 * (ecc.plus + ecc.minus)).toFixed(4)}; ${sets.map((x) => x.name + ' ' + x.n).join(', ')}; ${r.ncalls} calls, ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
{
  const sets = parseEsoRV(fx('51peg_eso.csv'), eso, PEG).sets.filter((x) => /post-2015/.test(x.name)), t0 = sets[0].t[0];
  const s = session('51 Peg (ESO)', { teff: 5768, mstar: 1.09, rstar: 1.15, feh: 0.2 }, { rprs: 0.1, ars: 9, inc: 90, per: 4.2307869, tmid: t0, ecc: 0, omega: 90, mplanet: 0.46 }, sets,
    [{ key: 'tmid', prior: U(t0 - 2.2, t0 + 2.2) }, { key: 'mplanet', prior: U(0.2, 0.8) }, { key: 'jit@rv1', prior: U(0, 15) }]);
  s.fit.fixed.per = 4.2307869;
  const t = Date.now(), r = (await runSession(s)).session.result, K = r.derived.K;
  const z = (K.median - 56.05) / Math.hypot(0.5 * (K.plus + K.minus), 0.60);
  check('51 Peg b from ESO’s HARPS pipeline velocities alone (2018, 218 exposures, after calibration): K against Butler et al. 2017 (HIRES)', r.converged && Math.abs(z) < 3,
    `K = ${K.median.toFixed(2)} +${K.plus.toFixed(2)} −${K.minus.toFixed(2)} m/s against 56.05 ± 0.60 (${z.toFixed(2)}σ); ${r.ncalls} calls, ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
{ // a fast-moving star: GJ 436 (pm +895, -814 mas/yr) is listed by Butler et al. 2017 at its J2000 position (VizieR's
  // answer of 2026-12-06: HIP57087 at 175.5462225 +26.7065717), 18" from the catalogue's 2016 position. A stand-in for
  // VizieR answers that row only when it lies inside the circle asked for, as VizieR does.
  const row = { name: 'HIP57087', ra: 175.5462225, dec: 26.7065717 }, gj = { ra: 175.5505363, dec: 26.7030669, pmra: 895.047, pmdec: -814.031 };
  const sepAs = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((d - b) * r / 2) ** 2 + Math.cos(b * r) * Math.cos(d * r) * Math.sin((c - a) * r / 2) ** 2; return 2 * Math.asin(Math.sqrt(x)) / r * 3600; };
  const asked = [];
  const fetchText = async (u) => {
    const q = new URL(u).searchParams;
    if (q.get('-c')) {
      const [a, d] = q.get('-c').split(/\s+/).map(Number), rs = Number(q.get('-c.rs')), cols = (q.get('-out.add') || '').includes('_RAJ'), r = sepAs(a, d, row.ra, row.dec);
      asked.push(rs);
      const head = '#Table\tJ/AJ/153/208/targets\n' + (cols ? '_r\t_RAJ2000\t_DEJ2000\tName\narcsec\tdeg\tdeg\t\n-----\t-----\t-----\t-----\n' : '_r\tName\narcsec\t\n-----\t-----\n');
      return r <= rs ? head + (cols ? `${r.toFixed(2)}\t${row.ra}\t+${row.dec}\t${row.name}\n` : `${r.toFixed(2)}\t${row.name}\n`) : head;
    }
    return '#\n';   // the data table: nothing (only the match is tested here)
  };
  const src = [RV_SOURCES.find((x) => x.id === 'hires-butler2017')];
  const j2000 = moved(gj.ra, gj.dec, gj.pmra, gj.pmdec, -16);
  check('moved(): GJ 436 taken back 16 years lands within 1" of where Butler 2017 lists it (J2000)', sepAs(j2000.ra, j2000.dec, row.ra, row.dec) < 1, `${sepAs(j2000.ra, j2000.dec, row.ra, row.dec).toFixed(2)}" (18.1" from the 2016 position)`);
  check('trackSep(): the J2000 position is on the 1990-2030 track; a point 0.01° east of the 2016 position is well off it', trackSep(j2000.ra, j2000.dec, { ...gj, epoch: 2016 }) < 0.7 && trackSep(gj.ra + 0.01, gj.dec, { ...gj, epoch: 2016 }) > 15);
  const without = await findRadialVelocities({ ra: gj.ra, dec: gj.dec, fetchText, sources: src, mirrors: [VIZIER_MIRRORS[0]], retryWait: 0 });
  const withPm = await findRadialVelocities({ ra: gj.ra, dec: gj.dec, pmra: gj.pmra, pmdec: gj.pmdec, fetchText, sources: src, mirrors: [VIZIER_MIRRORS[0]], retryWait: 0 });
  check('a fast-moving star: missed at its 2016 position alone, found with its proper motion (the list asked out to where it moves, the match made on its track)', without[0].status === 'none' && withPm[0].star === 'HIP57087' && withPm[0].sep < 1 && Math.max(...asked) > 30,
    `without: ${without[0].status}; with: ${withPm[0].star} at ${withPm[0].sep?.toFixed(2)}" from the track, asked out to ${Math.max(...asked).toFixed(1)}"`);
}
process.exit(ok ? 0 : 1);
