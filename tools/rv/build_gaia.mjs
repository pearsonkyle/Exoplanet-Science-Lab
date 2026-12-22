// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR4 epoch radial velocities (RVS, 2014-07-25 to 2020-01-20) of planet hosts and of the stars of the other
// bundles, as a bundle kept with the site: public/rv/gaia/. The Gaia archive sends no CORS header and serves epoch
// velocities only through DataLink, so the page cannot ask it; this copy is how the page uses them.
//
//   node tools/rv/build_gaia.mjs fetch     # ids (TAP), then epochs (DataLink, 20 sources a call) into data-src/gaia-rv/
//   node tools/rv/build_gaia.mjs fetch --bulk   # epochs from the bulk files instead (tools/rv/gaia_bulk.mjs): the
//                                               # same rows (checked on 51 Peg and tau Boo), used while DataLink is down
//   node tools/rv/build_gaia.mjs           # the bundle from what was fetched
//
// Stars: the NASA Exoplanet Archive's hosts with a Gaia DR3 id (data-src/gaia-rv/hosts.csv: pscomppars hostname,
// gaia_dr3_id, ra, dec, sy_pmra, sy_pmdec) and the stars of the NASA and CARMENES bundles (their gaia.csv). DR3 ids are
// mapped to DR4 with gaiadr4.dr3_neighbourhood (probable_match); only sources with external_apparent_grvs < 14 have
// epoch velocities (all_source_flags.has_epoch_rv is wrong: true for 296 million sources, DR4 known issues).
//
// Calibrations (Gaia DR4 documentation sect. 6.4.8; Blomme et al. 2026, arXiv:2612.04042, Table 1 and App. B.3):
//   time: obs_time_rv + 2455197.5 is a barycentric JD in TCB; put on TDB (src/core/timescale.js tcbToTdb, 18-21 s).
//   velocity: radial_velocity in km/s, the magnitude- and time-dependent zero point already applied by the pipeline
//     (rv_systematic_corr records it): converted to m/s, nothing added.
//   error: radial_velocity_error is already the inflated error sqrt(0.02 km²/s² + B(G_RVS) raw²) (floor 0.141 km/s):
//     used as given (checked against the formula in test/rvbundle.test.mjs).
//   epochs: kept when rv_invalid_reason == 0 (Blomme et al. Table 1); the others are rejected (their times kept, so
//     no other copy of them comes back). Double-lined epochs (rvs_epoch_parameters_double) are not used.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBundle } from './bundle.mjs';
import { parseCSV } from '../../src/core/rvsources.js';
import { tcbToTdb } from '../../src/core/timescale.js';
import { BULK, readFileList, regionOf, epochsFromFile } from './gaia_bulk.mjs';

const ROOT = fileURLToPath(new URL('../../data-src/', import.meta.url)), SRC = join(ROOT, 'gaia-rv');
const TAP = 'https://gea.esac.esa.int/tap-server/tap/sync', DATALINK = 'https://gea.esac.esa.int/data-server/data';
export const GAIA_JD0 = 2455197.5;
const BATCH = 20;   // sources per DataLink call (the limit is 50; 50 timed out on 2026-12-06)
export const REFERENCE = 'Gaia Collaboration 2026, Gaia Data Release 4; Blomme, R., et al. 2026, arXiv:2612.04042 (RVS epoch radial velocities)';
export const CREDIT = 'This work has made use of data from the European Space Agency (ESA) mission Gaia (https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium (DPAC, https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the DPAC has been provided by national institutions, in particular the institutions participating in the Gaia Multilateral Agreement.';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(url, body, tries = 6) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams(body), headers: { 'User-Agent': 'esl-rv-bundle-builder' }, signal: AbortSignal.timeout(300e3) });
      const txt = await r.text();
      if (r.ok && !/<html|<!DOCTYPE/i.test(txt)) return txt;   // the archive can stream a 502 page into the middle of a CSV
      throw new Error(`HTTP ${r.status}: ${txt.slice(0, 160).replace(/\s+/g, ' ')}`);
    } catch (e) { if (k + 1 >= tries) throw e; await sleep(10000 * (k + 1)); }
  }
}

/** The stars to look for: { name, ra, dec, pmra, pmdec, dr3 } by DR3 id. */
function starList() {
  const out = new Map(), add = (dr3, s) => { if (dr3 && /^\d+$/.test(dr3) && !out.has(dr3)) out.set(dr3, { ...s, dr3 }); };
  const h = parseCSV(readFileSync(join(SRC, 'hosts.csv'), 'utf8')), c = (n) => h.columns.indexOf(n);
  for (const r of h.rows) add(String(r[c('gaia_dr3_id')] || '').replace(/^Gaia DR3\s*/, ''), { name: r[c('hostname')], ra: Number(r[c('ra')]), dec: Number(r[c('dec')]), pmra: Number(r[c('sy_pmra')]), pmdec: Number(r[c('sy_pmdec')]) });
  for (const d of ['nea-rv', 'carmenes']) {
    const f = join(ROOT, d, 'gaia.csv'); if (!existsSync(f)) continue;
    const g = parseCSV(readFileSync(f, 'utf8')), e = (n) => g.columns.indexOf(n);
    for (const r of g.rows) add(r[e('gaia_dr3')], { name: r[e('name')], ra: Number(r[e('ra')]), dec: Number(r[e('dec')]), pmra: Number(r[e('pmra')]), pmdec: Number(r[e('pmdec')]) });
  }
  return out;
}

export async function fetchAll({ maxMinutes = Infinity, bulk = false } = {}) {
  const deadline = Date.now() + maxMinutes * 60e3;
  mkdirSync(join(SRC, 'epoch'), { recursive: true });
  const stars = starList(), allIds = [...stars.keys()], idf = join(SRC, 'ids.csv');
  const map = existsSync(idf) ? parseCSV(readFileSync(idf, 'utf8')).rows : [];
  const mappedF = join(SRC, 'mapped.txt'), mapped = new Set(existsSync(mappedF) ? readFileSync(mappedF, 'utf8').split(/\s+/).filter(Boolean) : map.map((r) => r[0]));
  const ids = allIds.filter((x) => !mapped.has(x));
  if (ids.length) {
    for (let i = 0; i < ids.length; i += 400) {
      const q = `SELECT n.dr3_source_id, n.source_id, r.external_apparent_grvs FROM gaiadr4.dr3_neighbourhood AS n JOIN gaiadr4.all_source_rvs AS r ON r.source_id = n.source_id WHERE n.probable_match = 'true' AND r.external_apparent_grvs < 14 AND n.dr3_source_id IN (${ids.slice(i, i + 400).join(',')})`;
      const t = parseCSV(await ask(TAP, { REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'csv', QUERY: q }));
      map.push(...t.rows); appendFileSync(mappedF, ids.slice(i, i + 400).join('\n') + '\n'); console.log(`ids ${Math.min(i + 400, ids.length)}/${ids.length}: ${map.length} with G_RVS < 14`); await sleep(1500);
    }
    writeFileSync(idf, 'dr3_source_id,source_id,external_apparent_grvs\n' + map.map((r) => r.join(',')).join('\n') + '\n');
  }
  // resumable by source: ids already asked for (in an epoch file, or listed in asked.txt when they had no epochs)
  const askedF = join(SRC, 'asked.txt'), asked = new Set(existsSync(askedF) ? readFileSync(askedF, 'utf8').split(/\s+/).filter(Boolean) : []);
  for (const f of readdirSync(join(SRC, 'epoch')).filter((x) => x.endsWith('.csv'))) for (const id of parseEpochs(readFileSync(join(SRC, 'epoch', f), 'utf8')).keys()) asked.add(id);
  const todo = [...new Set(map.map((r) => r[1]))].filter((id) => !asked.has(id));
  if (bulk) return fetchBulk(todo, askedF, deadline);
  let k = readdirSync(join(SRC, 'epoch')).length;
  for (let i = 0; i < todo.length; i += BATCH, k++) {
    if (Date.now() > deadline) { console.log(`epochs: time budget spent, ${todo.length - i} sources left for the next run`); break; }
    const batch = todo.slice(i, i + BATCH);
    const txt = await ask(DATALINK, { RETRIEVAL_TYPE: 'EPOCH_PARAMETERS_RVS_SINGLE', ID: batch.join(','), RELEASE: 'Gaia DR4', FORMAT: 'csv', DATA_STRUCTURE: 'DATAMODEL_GAIA' });
    writeFileSync(join(SRC, 'epoch', `b${String(k).padStart(4, '0')}.csv`), txt); appendFileSync(askedF, batch.join('\n') + '\n');
    console.log(`epochs: ${Math.min(i + BATCH, todo.length)}/${todo.length} sources`); await sleep(2000);
  }
}

/** The epochs of `todo` (DR4 source ids) from the bulk repository, one CSV per file read (epoch/bulk-<region>-<n>.csv). */
async function fetchBulk(todo, askedF, deadline, parallel = 4) {
  const regions = readFileList(await (await fetch(BULK + '_data_file_sizes.txt')).text()), by = new Map();
  for (const id of todo) { const r = regionOf(regions, id); if (!r) { console.log(`bulk: no region for ${id}`); continue; } if (!by.has(r)) by.set(r, []); by.get(r).push(id); }
  // a file read is never read again (its CSV is there, even when none of our sources had an epoch in it): that is
  // what makes a run resumable, so asked.txt is not used here
  const files = [...by].flatMap(([r, ids]) => regions.get(r).map((f, n) => ({ out: join(SRC, 'epoch', `bulk-${r}-${n}.csv`), f, ids }))).filter((x) => !existsSync(x.out));
  const stats = { bytes: 0 }, t0 = Date.now(); let done = 0, rows = 0, next = 0, over = false;
  console.log(`bulk: ${files.length} files to read for ${todo.length} sources, ${parallel} at a time`);
  const worker = async () => {
    while (next < files.length) {
      if (Date.now() > deadline) { over = true; return; }
      const { out, f, ids } = files[next++];
      let x = null;
      for (let k = 0; ; k++) { try { x = await epochsFromFile(f, new Set(ids), stats); break; } catch (e) { if (k >= 4) throw e; await sleep(10000 * (k + 1)); } }
      writeFileSync(out + '.part', x.csv); renameSync(out + '.part', out); rows += x.rows; done++;
      if (done % 20 === 0 || done === files.length) console.log(`bulk: ${done}/${files.length} files, ${rows} epochs, ${(stats.bytes / 1e9).toFixed(2)} GB fetched, ${((Date.now() - t0) / 60e3).toFixed(1)} min`);
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  if (over) console.log(`bulk: time budget spent, ${files.length - done} files left for the next run`);
}

/** One DataLink CSV (several sources) -> Map source_id -> { t, v, e, rejectedT, raw: [{ err, raw }] }. */
export function parseEpochs(text) {
  const { columns, rows } = parseCSV(text), c = (n) => columns.indexOf(n), out = new Map();
  for (const n of ['source_id', 'obs_time_rv', 'radial_velocity', 'radial_velocity_error', 'rv_invalid_reason']) if (c(n) < 0) throw new Error(`no ${n} column`);
  for (const r of rows) {
    const id = r[c('source_id')]; if (!/^\d+$/.test(id || '') || r.length !== columns.length) continue;   // a cut-off line
    if (!out.has(id)) out.set(id, { t: [], v: [], e: [], rejectedT: [] });
    const s = out.get(id), tt = Number(r[c('obs_time_rv')]); if (!Number.isFinite(tt)) continue;
    const t = tcbToTdb(tt + GAIA_JD0), v = Number(r[c('radial_velocity')]), e = Number(r[c('radial_velocity_error')]);
    if (r[c('rv_invalid_reason')] !== '0' || r[c('radial_velocity')] === '' || !Number.isFinite(v) || !(e > 0)) { s.rejectedT.push(t); continue; }
    s.t.push(t); s.v.push(v * 1000); s.e.push(e * 1000);
  }
  return out;
}

export function build({ quiet = false } = {}) {
  const stars = starList(), map = parseCSV(readFileSync(join(SRC, 'ids.csv'), 'utf8')).rows, byDr4 = new Map();
  for (const [dr3, dr4, g] of map) if (stars.has(dr3) && !byDr4.has(dr4)) byDr4.set(dr4, { ...stars.get(dr3), grvs: Number(g) });
  const epochs = new Map();
  for (const f of readdirSync(join(SRC, 'epoch')).filter((x) => x.endsWith('.csv')).sort()) for (const [id, s] of parseEpochs(readFileSync(join(SRC, 'epoch', f), 'utf8'))) epochs.set(id, s);
  const out = [], names = new Set(); let none = 0;
  for (const [id, st] of byDr4) {
    const s = epochs.get(id); if (!s || !s.t.length) { none++; continue; }
    let name = st.name; if (names.has(name)) name = `${name} (Gaia DR4 ${id})`; names.add(name);
    const notes = ['times obs_time_rv (barycentric, TCB) put on BJD_TDB; velocities km/s -> m/s with the pipeline’s zero-point correction already in; errors as published (already inflated; none below 141 m/s)'];
    if (s.rejectedT.length) notes.push(`${s.rejectedT.length} epoch${s.rejectedT.length > 1 ? 's' : ''} with rv_invalid_reason ≠ 0 left out`);
    out.push({ name, ra: st.ra, dec: st.dec, pmra: st.pmra, pmdec: st.pmdec, sets: [{ name: 'Gaia RVS', instrument: 'Gaia RVS', family: 'Gaia-RVS', reference: REFERENCE, notes, t: s.t, v: s.v, e: s.e, rejectedT: s.rejectedT }] });
  }
  const res = writeBundle('gaia', out, { about: { title: 'Gaia DR4 RVS epoch radial velocities of planet hosts', url: 'https://gea.esac.esa.int/archive/', reference: REFERENCE, credit: CREDIT, sources: byDr4.size, without_valid_epochs: none } });
  if (!quiet) console.log(`gaia: ${res.stars} stars, ${res.points} epochs, ${res.shards} shards, ${(res.bytes / 1e6).toFixed(2)} MB (${none} of ${byDr4.size} sources with no valid epoch)`);
  return res;
}

if (import.meta.url === `file://${process.argv[1]}`) { if (process.argv[2] === 'fetch') { const i = process.argv.indexOf('--max-minutes'); await fetchAll({ maxMinutes: i > 0 ? Number(process.argv[i + 1]) : Infinity, bulk: process.argv.includes('--bulk') }); } else build(); }
