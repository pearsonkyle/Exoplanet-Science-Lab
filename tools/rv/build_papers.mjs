// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Radial-velocity tables of single papers that no archive searched here holds, as a bundle kept with the site:
// public/rv/papers/. Each entry of PAPERS is one table of a VizieR catalogue for one star: its columns, its time
// frame and its units are written out here from the catalogue's ReadMe, not guessed.
//
//   node tools/rv/build_papers.mjs [--offline]
//
// Tables are cached in data-src/rv-papers/ (source `rv-papers` of the data repository). A star is added when a
// survey follow-up needs velocities the archives lack (WASP-148: the SOPHIE velocities of its discovery paper).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBundle } from './bundle.mjs';
import { tdbMinusUtc } from '../../src/core/timescale.js';
import { VIZIER_MIRRORS } from '../../src/core/rvsources.js';
import { fetchRetry } from '../../src/core/retry.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src/rv-papers');
/** frame: 'BJD-UTC' | 'BJD-TDB'; offset: added to the time column; scale: velocity and error to m/s. */
export const PAPERS = [
  { star: 'WASP-148', table: 'J/A+A/640/A32/table2', columns: { t: 'BJD', v: 'RV', e: 'e_RV' }, offset: 2450000, frame: 'BJD-UTC', scale: 1000, instrument: 'SOPHIE', family: 'SOPHIE',
    reference: 'Hébrard, G., et al. 2020, A&A, 640, A32 (table 2: SOPHIE measurements of WASP-148)', bibcode: '2020A&A...640A..32H', doi: '10.1051/0004-6361/202038296' },
];
const slug = (p) => p.table.replace(/[^A-Za-z0-9]+/g, '_');
async function tableText(p, offline) {
  const f = join(SRC, slug(p) + '.tsv'); if (existsSync(f)) return readFileSync(f, 'utf8');
  if (offline) throw new Error(`${p.table} is not cached in data-src/rv-papers`);
  let last;
  for (const base of VIZIER_MIRRORS) {
    try {
      const r = await fetchRetry(`${base}/viz-bin/asu-tsv?-source=${encodeURIComponent(p.table)}&-out.max=99999&-out=${Object.values(p.columns).map(encodeURIComponent).join(',')}`, {}, { timeout: 60000, tries: 2 });
      if (!r.ok) throw new Error(`${r.status}`); const txt = await r.text(); if (!/^#Name:/m.test(txt)) throw new Error('not a VizieR table');
      mkdirSync(SRC, { recursive: true }); writeFileSync(f, txt); return txt;
    } catch (err) { last = err; }
  }
  throw new Error(`${p.table}: ${last && last.message}`);
}
/** A VizieR TSV answer -> rows of numbers in the order of `cols`; a row with a blank cell is left out (a blank is not 0). */
export function parseTsv(text, cols) {
  const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith('#')), head = lines[0].split('\t').map((x) => x.trim()), ix = cols.map((c) => head.indexOf(c));
  if (ix.some((i) => i < 0)) throw new Error(`columns ${cols.join(', ')} not all in ${head.join(', ')}`);
  return lines.slice(3).map((l) => { const c = l.split('\t'); return ix.map((i) => (String(c[i] ?? '').trim() === '' ? NaN : Number(c[i]))); }).filter((r) => r.every(Number.isFinite));
}
export async function build({ offline = false, quiet = false } = {}) {
  const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = nea.columns.map((c) => c[0]), cell = (x) => (Array.isArray(x) ? x[0] : x);
  const stars = new Map();
  for (const p of PAPERS) {
    const row = nea.rows.find((r) => cell(r[C.indexOf('hostname')]) === p.star); if (!row) throw new Error(`${p.star} is not a host of the archive's table`);
    const rows = parseTsv(await tableText(p, offline), [p.columns.t, p.columns.v, p.columns.e]).filter((r) => r[2] > 0);
    const t = rows.map((r) => { const x = r[0] + p.offset; return p.frame === 'BJD-UTC' ? x + tdbMinusUtc(x) : x; });
    const set = { name: `${p.family} · ${p.reference.match(/^([^,]+),.*?((?:19|20)\d{2})/).slice(1).join(' ')}`, instrument: p.instrument, family: p.family, reference: p.reference, bibcode: p.bibcode, doi: p.doi,
      notes: [`VizieR ${p.table}; times published as ${p.frame}${p.frame === 'BJD-UTC' ? ', converted to BJD_TDB' : ''}; velocities ${p.scale === 1000 ? 'published in km/s' : 'in m/s'}, absolute (the systemic velocity is in them)`], t, v: rows.map((r) => r[1] * p.scale), e: rows.map((r) => r[2] * p.scale) };
    if (!stars.has(p.star)) stars.set(p.star, { name: p.star, ra: cell(row[C.indexOf('ra')]), dec: cell(row[C.indexOf('dec')]), sets: [] });
    stars.get(p.star).sets.push(set);
    if (!quiet) console.log(`${p.star}: ${set.name}, ${t.length} velocities, ${Math.min(...t).toFixed(1)} to ${Math.max(...t).toFixed(1)}, median error ${[...set.e].sort((a, b) => a - b)[t.length >> 1]} m/s`);
  }
  const out = writeBundle('papers', [...stars.values()], { about: { title: 'Radial-velocity tables of single papers (VizieR)', credit: 'CDS VizieR; cite each table\'s paper', tables: PAPERS.map((p) => p.table) } });
  if (!quiet) console.log(`papers: ${out.stars} stars, ${out.sets} sets, ${out.points} velocities, ${(out.bytes / 1e3).toFixed(1)} kB`);
  return out;
}
if (import.meta.url === `file://${process.argv[1]}`) await build({ offline: process.argv.includes('--offline') });
