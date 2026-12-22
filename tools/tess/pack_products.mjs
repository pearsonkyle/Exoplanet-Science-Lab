// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Pack the ESL TESS timing survey's products for the data repository (src/core/tessproducts.js).
//
//   node tools/tess/pack_products.mjs [--src data-src/tess]
//
// Reads <src>/out/<planet>.json (tools/tess/tess_times.mjs) and writes <src>/products/<planet>.json.gz (gzip without a
// time stamp, so an unchanged product packs to the same bytes and git sees no change) and <src>/products/index.json
// (per planet: host, file, bytes, SHA-256, times, good times, sectors). A product whose planet is no longer in out/ is
// removed. The data repository keeps products/ as plain git (not LFS) so the site can fetch it from
// raw.githubusercontent.com; esl_tess_times.csv beside it is what tools/timing/build_timing.mjs reads.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { TESS_PRODUCTS_FORMAT, TESS_PRODUCTS_VERSION, TESS_DATA_REPO, tessProductFile } from '../../src/core/tessproducts.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const a = process.argv.indexOf('--src'), SRC = a > 0 ? process.argv[a + 1] : join(REPO, 'data-src/tess');
const OUT = join(SRC, 'out'), DST = join(SRC, 'products');
if (!existsSync(OUT)) { console.error(`${OUT} is missing: run tools/tess/tess_times.mjs first`); process.exit(1); }
mkdirSync(DST, { recursive: true });
const put = (p, b) => { writeFileSync(p + '.part', b); renameSync(p + '.part', p); };

const planets = [], keep = new Set(['index.json']);
let bytes = 0, raw = 0, written = 0;
for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json')).sort()) {
  const txt = readFileSync(join(OUT, f)), p = JSON.parse(txt);
  if (p.format !== 'esl-tess-times') continue;
  const file = tessProductFile(p.planet), gz = gzipSync(txt, { level: 9 }), sha = createHash('sha256').update(gz).digest('hex');
  const dst = join(DST, file);
  if (!existsSync(dst) || createHash('sha256').update(readFileSync(dst)).digest('hex') !== sha) { put(dst, gz); written++; }
  keep.add(file); bytes += gz.length; raw += txt.length;
  const good = p.times.filter((x) => !(x.bad && x.bad.length)).length, sectors = [...new Set(p.files.map((x) => x.sector))].sort((x, y) => x - y);
  planets.push([p.planet, p.host || null, file, gz.length, sha, p.times.length, good, sectors]);
}
let removed = 0;
for (const f of readdirSync(DST)) if (!keep.has(f)) { rmSync(join(DST, f)); removed++; }
const built = planets.length ? JSON.parse(readFileSync(join(OUT, readdirSync(OUT).filter((x) => x.endsWith('.json')).sort().pop()), 'utf8')).built : null;
const index = {
  format: TESS_PRODUCTS_FORMAT, version: TESS_PRODUCTS_VERSION, built: new Date().toISOString().slice(0, 10), repo: TESS_DATA_REPO,
  about: 'ESL TESS timing survey: per planet, the transit shape, every mid-transit time (BJD_TDB) with its diagnostics and flags, and the flattened flux of each window of ±3 transit durations (tools/tess/tess_times.mjs, src/core/tesstimes.js). planets: [name, host, file, bytes (gzipped), sha256 of the file, times, good times, sectors]. Read with src/core/tessproducts.js.',
  latest_product: built, planets,
};
put(join(DST, 'index.json'), JSON.stringify(index));
console.log(`products: ${planets.length} planets, ${(bytes / 1e6).toFixed(1)} MB gzipped (${(raw / 1e6).toFixed(1)} MB as JSON); ${written} written, ${removed} removed`);
