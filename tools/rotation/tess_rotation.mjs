// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Can the survey's TESS light curves give a star's rotation? An experiment on the stars of known period.
//   node tools/rotation/tess_rotation.mjs [--stars "HD 189733,AU Mic"] [--offline]
// For each star: MAST's light curves from its AWS bucket (SPOC 2 min first, else TESS-SPOC; cached in data-src/rotation-tess/<tic>/),
// read three ways: PDCSAP as delivered, SAP as delivered, and the flux the survey fits (prepareParts: flattened
// with a window of hours). Transits of the archive's planets are masked (1.5 durations) before anything else.
// Each sector, binned to 30 min: Lomb-Scargle peak (0.2 d to half the sector), the autocorrelation period
// (denseRotation in src/core/rotation.js) and the 5-95 % range; the same with the transits left in, to see
// what they do. Writes tools/rotation/tess_rotation.json; --fixtures also test/fixtures/dense-rotation/tess_<star>.json.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchRetry } from '../../src/core/retry.js';
import { tessProducts, chooseProducts, BUCKET } from '../../src/photometry/mast.js';
import { partFromLcFits, planetsForMask, prepareParts } from '../../src/photometry/prep.js';
import { transitMask } from '../../src/core/lcprep.js';
import { denseRotation, segmentsFrom } from '../../src/core/rotation.js';
import { LITERATURE } from './literature.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(ROOT, 'data-src/rotation-tess');
const FIX = join(ROOT, 'test/fixtures/dense-rotation'), fixtures = process.argv.includes('--fixtures');
const round = (a, d) => Array.from(a, (v) => +v.toFixed(d));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, offline = process.argv.includes('--offline');
const STARS = arg('--stars', Object.keys(LITERATURE).join(',')).split(',').map((s) => s.trim());
mkdirSync(SRC, { recursive: true });

async function planetsOf(host) {
  const f = join(SRC, `${host.replace(/\W+/g, '_')}.planets.json`); if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const q = `select pl_name,tic_id,pl_orbper,pl_tranmid,pl_trandur,pl_ratror,pl_ratdor,pl_orbincl from pscomppars where hostname='${host}'`;
  const r = await fetchRetry(`https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=${encodeURIComponent(q)}&format=json`, {}, { what: 'the NASA Exoplanet Archive', timeout: 120e3 });
  const rows = await r.json(); writeFileSync(f, JSON.stringify(rows)); return rows;
}

async function partsOf(tic, flux) {
  const dir = join(SRC, String(tic)); mkdirSync(dir, { recursive: true });
  // the AWS bucket (MAST's portal API did not answer on 2026-12-18): SPOC 2 min first, else TESS-SPOC (FFI)
  const listF = join(dir, 'list.json'), list = existsSync(listF) ? JSON.parse(readFileSync(listF, 'utf8')) : offline ? [] : chooseProducts((await tessProducts(tic, () => {}, (u) => fetchRetry(u, {}, { what: 'the MAST bucket' }))).filter((p) => p.exptime >= 100), { kind: 'lc', cadence: 'shortest', authors: ['SPOC', 'TESS-SPOC'] }).chosen;
  writeFileSync(listF, JSON.stringify(list));
  const parts = [];
  for (const p of list) {
    const f = join(dir, p.id);
    if (!existsSync(f)) { if (offline) continue; const r = await fetchRetry(BUCKET + p.key, {}, { what: 'the MAST bucket', timeout: 300e3 }); writeFileSync(f, Buffer.from(await r.arrayBuffer())); }
    try { parts.push({ ...(await partFromLcFits(readFileSync(f), p.id, { flux })), author: p.author }); } catch (e) { console.warn(p.id, e.message); }
  }
  return parts;
}

const out = { built: new Date().toISOString().slice(0, 10), stars: {} };
for (const host of STARS) {
  const rows = await planetsOf(host), tic = rows[0]?.tic_id?.replace(/\D/g, '');
  if (!tic) { console.log(`${host}: no TIC id`); continue; }
  const planets = planetsForMask(rows.map((r) => ({ name: r.pl_name, per: r.pl_orbper, tmid: r.pl_tranmid, t14: r.pl_trandur / 24, rprs: r.pl_ratror, ars: r.pl_ratdor, inc: r.pl_orbincl })));
  const pdc = await partsOf(tic, 'pdcsap'), sap = await partsOf(tic, 'sap');
  if (!pdc.length) { console.log(`${host}: no SPOC or TESS-SPOC light curve`); continue; }
  const R = { tic, literature: LITERATURE[host], planets: planets.map((p) => p.name) };
  const masked = (parts) => segmentsFrom(parts.map((P) => ({ ...P, mask: transitMask(P.t, planets, 1.5) })));
  const segPdc = masked(pdc);
  R.pdcsap = denseRotation(segPdc); R.sap = denseRotation(masked(sap));
  // --fixtures: the masked, 30-min PDCSAP segments for test/rotation.test.mjs and test/make_rotation_reference.py
  if (fixtures) { mkdirSync(FIX, { recursive: true }); writeFileSync(join(FIX, `tess_${host.replace(/\W+/g, '_')}.json`), JSON.stringify({ star: host, source: 'TESS SPOC PDCSAP (MAST), transits masked, 30-min bins (segmentsFrom)', literature: LITERATURE[host] ?? null, segments: segPdc.map((g) => ({ name: g.name, t: round(g.t, 5), f: round(g.f, 7) })) })); }
  R.pdcsapTransitsIn = denseRotation(segmentsFrom(pdc));
  // the survey's flux: flattened for the transit search
  try { const P = prepareParts(pdc, planets.map((p) => ({ ...p }))); const segs = []; for (let s = 0; s <= Math.max(...P.segment); s++) { const t = [], f = []; for (let i = 0; i < P.n; i++) if (P.segment[i] === s && !P.inTransit[i]) { t.push(P.t[i]); f.push(P.flatRaw[i]); } if (t.length > 100) segs.push({ name: P.names[s], t, f }); } R.flattened = denseRotation(segmentsFrom(segs)); } catch (e) { R.flattened = { error: e.message }; }
  out.stars[host] = R;
  const fmt = (x) => (x == null ? '   -  ' : x.toFixed(2).padStart(6));
  console.log(`\n${host}  TIC ${tic}  literature ${LITERATURE[host]} d  ${pdc.length} sectors (${[...new Set(pdc.map((p) => p.author))].join(', ')})`);
  console.log('  sector  author     PDC LS   PDC ACF  chosen  SAP LS   SAP ACF  in-tr LS  flat LS | range ppt: PDC   SAP   flat');
  R.pdcsap.segments.forEach((s, k) => { const a = R.sap.segments[k] || {}, b = R.pdcsapTransitsIn.segments[k] || {}, c = R.flattened.segments?.[k] || {};
    console.log(`  ${String(s.name.match(/s00(\d\d)|-(\d{4})-/)?.slice(1).find(Boolean) ?? k).padStart(6)}  ${(pdc[k].author || '').padEnd(9)} ${fmt(s.ls)}   ${fmt(s.acf)} ${fmt(s.period)}${s.detected ? '*' : ' '} ${fmt(a.ls)}   ${fmt(a.acf)}  ${fmt(b.ls)}   ${fmt(c.ls)}  |     ${fmt(1e3 * s.range)} ${fmt(1e3 * a.range)} ${fmt(1e3 * (c.range ?? NaN))}`); });
  console.log(`  all sectors: PDC ${fmt(R.pdcsap.period)} d (detected in ${R.pdcsap.detected} of ${R.pdcsap.segments.length} sectors, ${R.pdcsap.agree} within 10 % of it), SAP ${fmt(R.sap.period)} d, flattened ${fmt(R.flattened.period)}`);
}
writeFileSync(join(ROOT, 'tools/rotation/tess_rotation.json'), JSON.stringify(out, null, 1));
