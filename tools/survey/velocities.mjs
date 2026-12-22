// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The archive velocities of one survey star, kept as data-src/survey/rv/<tic>.csv (velocityCsv of
// src/core/rvarchive.js: every archive of src/core/rvsources.js, each exposure once). A star that was asked and has
// none gets rv/<tic>.none, so a batch does not ask again. Used by joint.mjs; dynamics.mjs writes the same file.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { archiveVelocities, pickSets, velocityCsv } from '../../src/core/rvarchive.js';
import { fetchRetry } from '../../src/core/retry.js';

/** The CSV back as sets: [{ name, t (BJD_TDB), v, e (m/s) }], with `about` (the # line of each set) and `retrieved`. */
export function parseVelocityCsv(text) {
  const sets = new Map(), about = new Map(); let retrieved = null;
  for (const l of text.split('\n')) {
    if (l.startsWith('#')) { const m = l.match(/^# (.+?): (\d+ points from .*)$/); if (m) about.set(m[1], m[2]); const r = l.match(/ on (\d{4}-\d\d-\d\dT[\d:.]+Z)/); if (r) retrieved = r[1]; continue; }
    const c = l.split(','); if (c.length < 4 || c[0] === 'bjd_tdb') continue;
    const t = +c[0], v = +c[1], e = +c[2], name = c.slice(3).join(',');
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    if (!sets.has(name)) sets.set(name, { name, t: [], v: [], e: [], about: about.get(name) || null });
    const s = sets.get(name); s.t.push(t); s.v.push(v); s.e.push(e);
  }
  return { sets: [...sets.values()], retrieved };
}

/**
 * { tic, ra, dec (degrees), repo, out (data-src/survey), offline, refresh } -> { sets, retrieved, file, fetched,
 * sources (when fetched: each archive's status) }. The proper motion comes from the star stage's Gaia row.
 */
export async function starVelocities({ tic, ra, dec, repo, out, offline = false, refresh = false }) {
  const dir = join(out, 'rv'), file = join(dir, `${tic}.csv`), none = join(dir, `${tic}.none`);
  if (!refresh && existsSync(file)) return { ...parseVelocityCsv(readFileSync(file, 'utf8')), file: `rv/${tic}.csv`, fetched: false };
  if (!refresh && existsSync(none)) return { sets: [], retrieved: readFileSync(none, 'utf8').trim(), file: null, fetched: false };
  if (offline || !Number.isFinite(ra) || !Number.isFinite(dec)) return { sets: [], retrieved: null, file: null, fetched: false, unknown: true };
  const fetchText = async (url) => { const r = await fetchRetry(url, { headers: { 'user-agent': 'exoplanet-science-lab' } }, { timeout: 30000, tries: 2 }); if (!r.ok) throw new Error(`${r.status} ${r.statusText}`); return r.text(); };
  const fetchSite = async (p) => readFileSync(join(repo, 'public', p), 'utf8');
  let g = null; try { g = JSON.parse(readFileSync(join(out, 'vizier', `${tic}.json`), 'utf8')).gaia; } catch { /* the star stage has not run: no proper motion */ }
  const found = await archiveVelocities({ ra, dec, pmra: g ? g.pmRA : null, pmdec: g ? g.pmDE : null, fetchText, fetchSite }), picked = pickSets(found, { minPoints: 2 });
  const sources = found.sources.map((s) => ({ source: s.source, status: s.status, sets: s.sets, ...(s.message ? { message: s.message } : {}) }));
  mkdirSync(dir, { recursive: true });
  // an archive that failed may hold the star: only a clean "none" is remembered
  const failed = sources.filter((s) => s.status === 'error');
  if (!picked.length) { if (!failed.length) writeFileSync(none, found.retrieved + '\n'); return { sets: [], retrieved: found.retrieved, file: null, fetched: true, sources }; }
  const csv = velocityCsv(found, picked); writeFileSync(file, csv);
  return { ...parseVelocityCsv(csv), file: `rv/${tic}.csv`, fetched: true, sources };
}
