// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR4 rotation and variability of planet hosts, as a bundle kept with the site: public/rotation/.
//
//   node tools/rotation/build_rotation.mjs            # hosts (NASA archive), DR3 -> DR4 ids, the two tables (TAP)
//   node tools/rotation/build_rotation.mjs --offline  # the bundle again from what is cached in data-src/rotation/
//   node tools/rotation/build_rotation.mjs --fixtures # also the test fixtures (test/fixtures/gaia-dr4/) for FIXTURE_STARS
//
// Why a bundle: the Gaia archive's TAP sends no CORS header, so the Star page cannot ask it. The epoch photometry
// itself needs no bundle: the bulk repository (a CDN) answers range requests with Access-Control-Allow-Origin *, and
// src/core/rotation.js reads a star's rows from it in place; the page only needs the list of its files, which this
// tool writes as public/rotation/epoch_files.json (file sizes per region and sector; the names follow from them, and the sizes are
// needed because the repository answers a ranged GET with the CORS header but not a HEAD).
//
// Writes public/rotation/hosts.json: per host with a DR3 id, its DR4 id (gaiadr4.dr3_neighbourhood, probable_match),
// the row of gaiadr4.vari_rotation_modulation (best period, error, FAP, segments' periods and activity indices) and
// the classifiers' results of gaiadr4.vari_classifier_result, when the star is in them.
// Licence: Gaia DR4 data are CC BY-NC 3.0 IGO (tools/data/sources.json, id gaia-dr4-variability): the bundle is
// derived data under that licence, not under the site's MIT licence.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchRetry } from '../../src/core/retry.js';
import { parseTapCsv, rotationRowFrom, classifierRowsFrom, EPOCH_BULK, epochFileIndex, ROTATION_COLUMNS, CLASSIFIER_COLUMNS, LICENCE, CREDIT, REFERENCE, readEpochPhotometry } from '../../src/core/rotation.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(ROOT, 'data-src', 'rotation'), OUT = join(ROOT, 'public', 'rotation');
const TAP = 'https://gea.esac.esa.int/tap-server/tap/sync', NEA = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync';
const args = process.argv.slice(2), offline = args.includes('--offline');
// stars whose rows the tests read offline: the six SED benchmarks and rotators of the DR4 table among the hosts
// and hosts whose rotation was measured from long, dense light curves (references in test/make_rotation_reference.py)
export const FIXTURE_STARS = ['HD 189733', 'HD 209458', 'GJ 436', 'HD 97658', 'GJ 1214', 'WASP-39'];
export const ROTATORS = ['AU Mic', 'V1298 Tau', 'TOI-837', 'Kepler-17', 'CoRoT-2', 'K2-33', 'WASP-10', 'HD 189733'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function tap(query, url = TAP) {
  const r = await fetchRetry(url, { method: 'POST', body: new URLSearchParams({ REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'csv', QUERY: query }), headers: { 'User-Agent': 'esl-rotation-builder' } }, { tries: 4, timeout: 300e3, wait: 10e3, what: 'the Gaia archive' });
  const t = await r.text();
  if (!r.ok || /<html|<!DOCTYPE|<VOTABLE/i.test(t.slice(0, 400))) throw new Error(`TAP: HTTP ${r.status}: ${t.slice(0, 200).replace(/\s+/g, ' ')}`);
  return t;
}
const cached = async (name, make) => { const f = join(SRC, name); if (existsSync(f)) return readFileSync(f, 'utf8'); if (offline) throw new Error(`${f} is missing (run without --offline)`); const t = await make(); writeFileSync(f, t); return t; };

async function main() {
  mkdirSync(SRC, { recursive: true }); mkdirSync(OUT, { recursive: true });
  // 1. hosts with a DR3 id
  const hostsCsv = await cached('hosts.csv', async () => { const r = await fetchRetry(`${NEA}?query=${encodeURIComponent('select hostname,gaia_dr3_id,sy_gaiamag from pscomppars')}&format=csv`, {}, { what: 'the NASA Exoplanet Archive', timeout: 180e3 }); return r.text(); });
  const hosts = new Map();
  for (const r of parseTapCsv(hostsCsv)) { const id = String(r.gaia_dr3_id || '').replace(/^Gaia DR3\s*/, ''); if (/^\d+$/.test(id) && !hosts.has(r.hostname)) hosts.set(r.hostname, { dr3: id, g: Number(r.sy_gaiamag) }); }
  const dr3 = [...new Set([...hosts.values()].map((h) => h.dr3))];
  console.log(`${hosts.size} hosts, ${dr3.length} DR3 ids`);
  // 2. DR3 -> DR4 (probable_match), 3. the rotation table, 4. the classifiers: 400 ids a query
  const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
  let k = 0; const map = new Map();
  for (const c of chunks(dr3, 400)) {
    const t = await cached(`ids-${k++}.csv`, async () => { await sleep(1000); return tap(`SELECT dr3_source_id, source_id FROM gaiadr4.dr3_neighbourhood WHERE probable_match = 'true' AND dr3_source_id IN (${c.join(',')})`); });
    for (const r of parseTapCsv(t)) if (!map.has(String(r.dr3_source_id))) map.set(String(r.dr3_source_id), String(r.source_id));
  }
  const dr4 = [...new Set(map.values())];
  console.log(`${map.size} of ${dr3.length} DR3 ids have a probable DR4 match (${[...map].filter(([a, b]) => a !== b).length} with a new id)`);
  const rot = new Map(), cls = new Map(); k = 0;
  for (const c of chunks(dr4, 400)) {
    const t = await cached(`rot-${k}.csv`, async () => { await sleep(1000); return tap(`SELECT ${ROTATION_COLUMNS.join(', ')} FROM gaiadr4.vari_rotation_modulation WHERE source_id IN (${c.join(',')})`); });
    for (const r of parseTapCsv(t)) rot.set(String(r.source_id), rotationRowFrom(r));
    const u = await cached(`cls-${k++}.csv`, async () => { await sleep(1000); return tap(`SELECT ${CLASSIFIER_COLUMNS.join(', ')} FROM gaiadr4.vari_classifier_result WHERE source_id IN (${c.join(',')})`); });
    for (const [id, rows] of classifierRowsFrom(parseTapCsv(u))) cls.set(id, rows);
  }
  console.log(`${rot.size} hosts in vari_rotation_modulation, ${cls.size} in vari_classifier_result`);
  // 5. the bulk repository's file list -> counts per region and sector
  const list = await cached('epoch_file_sizes.txt', async () => (await fetchRetry(EPOCH_BULK + '_data_file_sizes.txt', {}, { what: 'the Gaia bulk repository', timeout: 300e3 })).text());
  const index = epochFileIndex(list);
  writeFileSync(join(OUT, 'epoch_files.json'), JSON.stringify(index));
  // the bundle: one row per host (name, DR3, DR4, rotation row or null, classifier rows or null)
  const rows = [...hosts].map(([name, h]) => { const d4 = map.get(h.dr3) ?? null; return [name, h.dr3, d4, d4 ? rot.get(d4) ?? null : null, d4 ? cls.get(d4) ?? null : null]; }).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const meta = { release: 'Gaia DR4', built: new Date().toISOString().slice(0, 10), licence: LICENCE, credit: CREDIT, reference: REFERENCE, columns: ['host', 'dr3_source_id', 'dr4_source_id', 'rotation', 'classifiers'], counts: { hosts: rows.length, dr4: rows.filter((r) => r[2]).length, rotation: rows.filter((r) => r[3]).length, classified: rows.filter((r) => r[4]).length } };
  const round = (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v);   // six digits: the table's floats are single precision
  writeFileSync(join(OUT, 'hosts.json'), JSON.stringify({ meta, rows }, round));
  console.log(`wrote ${join(OUT, 'hosts.json')} (${meta.counts.rotation} with a rotation period) and epoch_files.json (${Object.keys(index.regions).length} regions)`);
  if (args.includes('--fixtures')) await fixtures(index, rows);
}

/** Test fixtures: each FIXTURE_STARS star's epoch rows (as read from the bulk files) and its bundle row; and the rotators. */
async function fixtures(index, rows) {
  const dir = join(ROOT, 'test', 'fixtures', 'gaia-dr4'); mkdirSync(dir, { recursive: true });
  const want = Object.fromEntries(FIXTURE_STARS.map((n) => [n, rows.find((r) => r[0] === n)?.[1]]).filter(([, d]) => d));
  for (const n of ROTATORS) { const r = rows.find((x) => x[0] === n); if (r) want[n] = r[1]; }
  const out = {};
  for (const [name, d3] of Object.entries(want)) {
    const row = rows.find((r) => r[1] === d3), id = row?.[2] ?? d3, f = join(dir, `${id}.json`);
    out[name] = { dr3: d3, dr4: id, rotation: row?.[3] ?? null, classifiers: row?.[4] ?? null, file: `${id}.json` };
    if (existsSync(f)) continue;
    const t0 = Date.now(), stats = { bytes: 0 };
    const ep = await readEpochPhotometry(id, { index, stats });
    writeFileSync(f, JSON.stringify(ep, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    console.log(`${name} (${id}): ${ep.rows.length} transits, ${(stats.bytes / 1e6).toFixed(1)} MB in ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
  }
  writeFileSync(join(dir, 'stars.json'), JSON.stringify({ note: 'Gaia DR4 (CC BY-NC 3.0 IGO): epoch photometry rows from the bulk repository and the hosts bundle rows, written by tools/rotation/build_rotation.mjs --fixtures', stars: out }, null, 1));
}

main().catch((e) => { console.error(e); process.exit(1); });
