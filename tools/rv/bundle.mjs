// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Writes a radial-velocity bundle (public/rv/<id>/): the copy of an archive kept with the site, read by bundleSearch in
// src/core/rvsources.js. Every builder in tools/rv/ hands its stars to writeBundle after calibrating them (times on
// BJD_TDB, velocities and errors in m/s, one set per zero point, notes saying what was done).
//
//   writeBundle(id, stars, { about, outDir, shardBytes }) -> { stars, sets, points, shards, bytes }
//   stars: [{ name, ra, dec (epoch `epoch`, default 2016.0), pmra?, pmdec? (mas/yr, pmra with cos dec), sets: [{ name, instrument, family, reference?, bibcode?, doi?, notes?, t, v, e, rejectedT? }] }]
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PUBLIC_RV = fileURLToPath(new URL('../../public/rv/', import.meta.url));

// decimals kept: times to 1e-6 d (0.09 s), velocities and errors to 1e-3 m/s (below every archive's precision)
const r6 = (x) => Math.round(x * 1e6) / 1e6, r3 = (x) => Math.round(x * 1e3) / 1e3;
const r5deg = (x) => Math.round(x * 1e5) / 1e5;

function packSet(s) {
  const idx = Array.from(s.t.keys()).sort((a, b) => s.t[a] - s.t[b]);
  const t0 = Math.floor(s.t[idx[0]]);
  const o = { name: s.name, instrument: s.instrument, family: s.family || s.instrument };
  for (const k of ['reference', 'bibcode', 'doi']) if (s[k]) o[k] = s[k];
  if (Number.isFinite(s.rank)) o.rank = s.rank;   // a set ranked apart from its bundle (DACE: pipeline 2, papers 7)
  if (s.notes && s.notes.length) o.notes = s.notes;
  o.t0 = t0; o.t = idx.map((i) => r6(s.t[i] - t0)); o.v = idx.map((i) => r3(s.v[i])); o.e = idx.map((i) => r3(s.e[i]));
  if (s.rejectedT && s.rejectedT.length) o.rejectedT = Array.from(s.rejectedT, (x) => r6(x - t0)).sort((a, b) => a - b);
  return o;
}

export function writeBundle(id, stars, { about = {}, outDir = join(PUBLIC_RV, id), shardBytes = 250e3, built = new Date().toISOString().slice(0, 10), epoch = 2016 } = {}) {
  if (existsSync(outDir)) for (const f of readdirSync(outDir)) if (/^(index|s\d+)\.json$/.test(f)) rmSync(join(outDir, f));
  mkdirSync(outDir, { recursive: true });
  const kept = stars.filter((s) => s.sets.some((x) => x.t.length) && Number.isFinite(s.ra) && Number.isFinite(s.dec)).sort((a, b) => a.ra - b.ra);
  const index = [], shards = [];
  let cur = {}, curBytes = 0, nSets = 0, nPts = 0, bytes = 0;
  const flush = () => { if (!Object.keys(cur).length) return; const txt = JSON.stringify({ stars: cur }); writeFileSync(join(outDir, `s${shards.length}.json`), txt); bytes += txt.length; shards.push(Object.keys(cur).length); cur = {}; curBytes = 0; };
  for (const s of kept) {
    const sets = s.sets.filter((x) => x.t.length).map(packSet), txt = JSON.stringify(sets);
    if (curBytes && curBytes + txt.length > shardBytes) flush();
    if (cur[s.name]) throw new Error(`${id}: two stars named ${s.name}`);
    cur[s.name] = sets; curBytes += txt.length;
    const n = sets.reduce((a, x) => a + x.t.length, 0); nSets += sets.length; nPts += n;
    index.push(Number.isFinite(s.pmra) && Number.isFinite(s.pmdec) && (s.pmra || s.pmdec) ? [s.name, r5deg(s.ra), r5deg(s.dec), shards.length, n, Math.round(s.pmra), Math.round(s.pmdec)] : [s.name, r5deg(s.ra), r5deg(s.dec), shards.length, n]);
  }
  flush();
  const idx = JSON.stringify({ format: 'esl-rv-bundle', version: 1, id, built, epoch, about, stars: index });
  writeFileSync(join(outDir, 'index.json'), idx); bytes += idx.length;
  return { stars: index.length, sets: nSets, points: nPts, shards: shards.length, bytes };
}

/**
 * Gaia DR3 positions (2016.0) and proper motions for a builder's stars: writes <dir>/stars.csv (name, ra, dec) for
 * tools/rv/gaia_pm.py, and, when that script's <dir>/gaia.csv exists, puts its positions and motions on the stars
 * it matched. Returns the number of stars given a proper motion (the rest keep the builder's position, no motion).
 */
export function withGaia(stars, dir) {
  const q = (s) => (/[",]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  writeFileSync(join(dir, 'stars.csv'), 'name,ra,dec\n' + stars.map((s) => `${q(s.name)},${s.ra},${s.dec}`).join('\n') + '\n');
  const f = join(dir, 'gaia.csv'); if (!existsSync(f)) return 0;
  const lines = readFileSync(f, 'utf8').trim().split(/\r?\n/), head = lines[0].split(','), g = new Map();
  for (const line of lines.slice(1)) {
    const cells = []; let cur = '', inq = false;
    for (const ch of line) { if (ch === '"') inq = !inq; else if (ch === ',' && !inq) { cells.push(cur); cur = ''; } else cur += ch; }
    cells.push(cur); const r = Object.fromEntries(head.map((h, i) => [h, cells[i]])); g.set(r.name, r);
  }
  let n = 0;
  for (const s of stars) { const r = g.get(s.name); if (!r) continue; s.ra = Number(r.ra); s.dec = Number(r.dec); s.pmra = Number(r.pmra); s.pmdec = Number(r.pmdec); s.gaia = r.gaia_dr3; n++; }
  return n;
}
