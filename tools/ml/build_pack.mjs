// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The real light curves the Classifier page trains on: sectors of the training stars (tools/ml/fetch_lc.mjs) with the
// known transits cut out, as one binary file and an index.
//   node tools/ml/build_pack.mjs [--sectors 24]   → public/ml/carriers.json, public/ml/carriers.bin
// carriers.bin: per sector, n float32 times (days from the sector's first point), then n float32 fluxes (median 1).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rng } from '../../src/core/lcprep.js';
import { REPO, loadStars, isTest, carrierOf } from './lib.mjs';

const i = process.argv.indexOf('--sectors'), N = i > 0 ? Number(process.argv[i + 1]) : 24, rand = rng(3);
const all = loadStars().filter((s) => !isTest(s)).map((s) => ({ s, sec: s.sectors[0] })).filter((x) => x.sec.n > 12000);
for (let k = all.length - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [all[k], all[j]] = [all[j], all[k]]; }
const bufs = [], index = []; let offset = 0;
for (const { s, sec } of all.slice(0, N)) {
  const c = carrierOf(sec, s.planets), n = c.t.length, t = Float32Array.from(c.t, (v) => v - c.t[0]), f = Float32Array.from(c.f);
  index.push({ tic: s.tic, sector: sec.sector, n, t0: c.t[0], white_ppm: Math.round(c.white * 1e6), offset });
  bufs.push(Buffer.from(t.buffer), Buffer.from(f.buffer)); offset += 8 * n;
}
mkdirSync(join(REPO, 'public/ml'), { recursive: true });
writeFileSync(join(REPO, 'public/ml/carriers.bin'), Buffer.concat(bufs));
writeFileSync(join(REPO, 'public/ml/carriers.json'), JSON.stringify({ format: 'esl-carriers', version: 1, about: 'TESS SPOC 2-min PDCSAP light curves (MAST), default quality mask, normalised, the transits of known planets and TOIs cut out (±1 T14): noise to inject transits into. Times in days from t0 (BTJD).', cadence_days: 2 / 1440, sectors: index }));
console.log(`${index.length} sectors, ${(offset / 1e6).toFixed(1)} MB; white noise ${Math.min(...index.map((x) => x.white_ppm))} to ${Math.max(...index.map((x) => x.white_ppm))} ppm`);
