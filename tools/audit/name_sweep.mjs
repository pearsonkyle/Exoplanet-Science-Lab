#!/usr/bin/env node
// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Every planet the archive tally lists (public/archive/tally.json, which archive_holdings and the Search page show),
// run through the name lookups of the tools a user would call next: the catalogue (lookup_planet, the Analyze page),
// the Exoplanet Encyclopaedia fallback (find_radial_velocities), the timing index (find_transit_times, the Timing tab),
// the ESL TESS survey's products (tess_windows) and the catalogue tables (transit_search's known planets). Offline.
//   node tools/audit/name_sweep.mjs [--json out.json] [--products data-src/tess/products/index.json]
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIndex, resolveName } from '../../src/core/catalog.js';
import { readTally, encyclopaediaStar } from '../../src/core/archivetally.js';
import { readTimingIndex } from '../../src/core/timesources.js';
import { knownTransits } from '../../src/core/searchapi.js';
import { readTessIndex } from '../../src/core/tessproducts.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), PUB = resolve(ROOT, 'public');
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };

/** The sweep itself, on loaded tables; exported for test/namesweep.test.mjs. */
export async function sweep({ tally, catalog, timing, eu, products = null, tables = null }) {
  const T = readTally(tally), ix = readTimingIndex(timing), out = { planets: 0, problems: [], counts: {} };
  const bump = (k) => (out.counts[k] = (out.counts[k] || 0) + 1);
  const problem = (planet, kind, detail) => out.problems.push({ planet, kind, detail });
  const known = new Map();
  for (const p of T.planets()) {
    out.planets++;
    const r = resolveName(catalog, p.name);
    if (r) {
      bump('catalogue');
      if (!r.planet) problem(p.name, 'catalogue-host-only', `resolves to host ${r.host}, not a planet`);
      else if (p.host && resolveName(catalog, p.host) && resolveName(catalog, p.host).host !== r.host) problem(p.name, 'host-mismatch', `tally host ${p.host}, catalogue host ${r.host}`);
    } else {
      bump('encyclopaedia-only');
      if (!encyclopaediaStar(eu, p.name) && !(p.host && encyclopaediaStar(eu, p.host))) problem(p.name, 'no-position', 'neither the catalogue nor the Encyclopaedia places it');
    }
    const tt = p.times, e = ix.find(p.name);
    if (tt && tt.unique > 0) {
      if (!e) problem(p.name, 'times-unreachable', `the tally counts ${tt.unique} times; find_transit_times finds none`);
      else { bump('times'); if (!(e.per > 0)) problem(p.name, 'times-no-period', 'timing entry without a period (an empty session cannot be opened)'); }
    }
    if (e && e.tessProduct) {
      bump('tess-product');
      if (products && !products.find(e.tessProduct)) problem(p.name, 'product-missing', `timing index names ${e.tessProduct}, absent from the products index`);
    }
    if (tables && r && r.planet) {
      const host = r.host;
      if (!known.has(host)) known.set(host, knownTransits(tables, { host }));
    }
  }
  // every timing entry is reachable from its own name, and tally-less ones are noted
  for (const e of ix.planets()) {
    if (!T.timesOf(e.name) && e.unique > 0 && !e.candidate) problem(e.name, 'timing-not-tallied', `${e.unique} times, no tally row`);
    if (e.tessProduct && products && !products.find(e.tessProduct)) problem(e.name, 'product-missing', `timing index names ${e.tessProduct}`);
  }
  if (tables) {
    let hosts = 0, transiting = 0;
    for (const [host, k] of known) {
      hosts++;
      const tr = catalog.hosts[resolveName(catalog, host).hostIndex].planets.filter((n) => { const x = resolveName(catalog, n); return x && catalog.planets.find((q) => q.name === n)?.transit; });
      if (!tr.length) continue;
      transiting++;
      if (k.known.some((x) => x.kind === 'planet')) continue;
      // a transiting planet the snapshot gives no mid-transit time (circumbinary, SWEEPS): no ephemeris to mask; noted, not a fault
      const C = tables.nea.columns.map((c) => c[0]), at = (r, n) => { const v = r[C.indexOf(n)]; return Array.isArray(v) ? v[0] : typeof v === 'string' ? Number(v.split(',')[0]) : v; };
      const dated = tables.nea.rows.some((r) => r[C.indexOf('hostname')] === host && at(r, 'tran_flag') && (at(r, 'pl_tranmid') > 2e6 || at(r, 'eph_tmid') > 2e6));
      if (dated) problem(host, 'known-transits-empty', `${tr.length} transiting planet(s) with a mid-transit time, none from knownTransits`); else bump('transiting-undated');
    }
    out.counts['hosts-checked'] = hosts; out.counts['transiting-hosts'] = transiting;
  }
  out.byKind = out.problems.reduce((a, p) => ((a[p.kind] = (a[p.kind] || 0) + 1), a), {});
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = await loadIndex(async (n) => json(resolve(PUB, 'catalog', n)));
  const pIx = arg('--products') || resolve(ROOT, 'data-src/tess/products/index.json');
  const products = existsSync(pIx) ? readTessIndex(json(pIx)) : null;
  const tables = { nea: json(resolve(PUB, 'catalog-table/nea.json')), toi: json(resolve(PUB, 'catalog-table/toi.json')) };
  const r = await sweep({ tally: json(resolve(PUB, 'archive/tally.json')), catalog, timing: json(resolve(PUB, 'timing/index.json')), eu: json(resolve(PUB, 'catalog-eu/planets.json')), products, tables });
  console.log(`${r.planets} tallied planets; ${JSON.stringify(r.counts)}${products ? '' : ' (no products index: product check skipped)'}`);
  console.log('problems by kind:', JSON.stringify(r.byKind));
  for (const [k] of Object.entries(r.byKind)) console.log(`  ${k}: ` + r.problems.filter((p) => p.kind === k).slice(0, 8).map((p) => `${p.planet} (${p.detail})`).join('; '));
  if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify(r, null, 1));
  process.exitCode = r.problems.length ? 1 : 0;
}
