// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Downloads the raw files the bundle builders read (data-src/, README.md of tools/rv/), adding only what is new:
//
//   node tools/rv/fetch.mjs nea         # the NASA Exoplanet Archive's RV tables (its bulk list), and its host table
//   node tools/rv/fetch.mjs carmenes    # CARMENES DR1: the star list (VizieR) and one file per star (CAB archive)
//   node tools/rv/fetch.mjs all [--max-minutes N]
//
// One request at a time, 0.5 s apart, retried with backoff; a file is written only when complete. DACE has its own
// script (tools/dace/clone_dace.py update) and Gaia its own fetch (build_gaia.mjs fetch).
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../data-src/', import.meta.url));
const UA = { 'User-Agent': 'esl-rv-archive-copy (Exoplanet Science Lab)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let deadline = Infinity;

async function get(url, { tries = 5, ok = () => true } = {}) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(180e3) });
      const txt = await r.text();
      if (r.ok && ok(txt)) return txt;
      if (r.status === 404) return null;
      throw new Error(`HTTP ${r.status}`);
    } catch (e) { if (k + 1 >= tries) throw new Error(`${url}: ${e.message}`); await sleep(5000 * 3 ** k); }
  }
}
const put = (path, txt) => { writeFileSync(path + '.part', txt); renameSync(path + '.part', path); };

export async function fetchNea() {
  const dir = join(ROOT, 'nea-rv'), tbl = join(dir, 'tbl'); mkdirSync(tbl, { recursive: true });
  const bat = await get('https://exoplanetarchive.ipac.caltech.edu/bulk_data_download/wget_RADIAL.bat', { ok: (t) => /\.tbl/.test(t) });
  put(join(dir, 'wget_RADIAL.bat'), bat);
  const urls = [...bat.matchAll(/https?:\/\/\S+?\/(UID_\w+\.tbl)/g)].map((m) => [m[1], m[0]]);
  const todo = urls.filter(([f]) => !existsSync(join(tbl, f)));
  console.log(`nea: ${urls.length} tables listed, ${todo.length} new`);
  for (const [f, u] of todo) {
    if (Date.now() > deadline) { console.log('nea: time budget spent'); break; }
    const t = await get(u, { ok: (x) => /\\STAR_ID/.test(x) }); if (t) put(join(tbl, f), t); await sleep(500);
  }
  // the hosts (names and positions for the tables' stars); plain queries only: the archive's firewall refuses quotes
  const q = 'select+hostname,hd_name,hip_name,ra,dec+from+pscomppars';
  const hosts = await get(`https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=${q}&format=csv`, { ok: (x) => /^hostname,/.test(x) });
  put(join(dir, 'hosts.csv'), hosts);
  const q2 = 'select+distinct+hostname,gaia_dr3_id,ra,dec,sy_pmra,sy_pmdec,sy_gaiamag+from+pscomppars';
  const g = await get(`https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=${q2}&format=csv`, { ok: (x) => /^hostname,/.test(x) });
  mkdirSync(join(ROOT, 'gaia-rv'), { recursive: true }); put(join(ROOT, 'gaia-rv', 'hosts.csv'), g);
  console.log(`nea: ${readdirSync(tbl).length} tables on disk; hosts ${hosts.split('\n').length - 2}`);
}

export async function fetchCarmenes() {
  const dir = join(ROOT, 'carmenes'), csv = join(dir, 'csv'); mkdirSync(csv, { recursive: true });
  const list = await get('https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=J/A%2BA/670/A139/table1&-out.max=unlimited&-out=Karmn,Name,_RA,_DE&-out.add=_RA,_DE', { ok: (x) => /Karmn/.test(x) });
  put(join(dir, 'table1.tsv'), list);
  const ids = [...new Set(list.split('\n').filter((l) => /^\d/.test(l)).map((l) => l.split('\t')[2].trim()))];
  const missing = new Set(existsSync(join(dir, 'missing.txt')) ? readFileSync(join(dir, 'missing.txt'), 'utf8').split(/\s+/) : []);
  const todo = ids.filter((k) => !existsSync(join(csv, `${k}.csv`)) && !missing.has(k));
  console.log(`carmenes: ${ids.length} stars listed, ${todo.length} to fetch`);
  for (const k of todo) {
    if (Date.now() > deadline) { console.log('carmenes: time budget spent'); break; }
    const u = `http://carmenes.cab.inta-csic.es/gto/getDR1DataPublic.action?id=${encodeURIComponent(k)}_SERVAL%2BRACOON.csv`;
    const t = await get(u, { ok: () => true });
    if (t && /^BJD,/.test(t)) put(join(csv, `${k}.csv`), t); else missing.add(k);   // not in the public release
    await sleep(500);
  }
  writeFileSync(join(dir, 'missing.txt'), [...missing].filter(Boolean).sort().join('\n') + '\n');
  console.log(`carmenes: ${readdirSync(csv).length} files on disk, ${[...missing].filter(Boolean).length} not public`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const what = process.argv[2] || 'all', i = process.argv.indexOf('--max-minutes');
  if (i > 0) deadline = Date.now() + Number(process.argv[i + 1]) * 60e3;
  if (what === 'nea' || what === 'all') await fetchNea();
  if (what === 'carmenes' || what === 'all') await fetchCarmenes();
}
