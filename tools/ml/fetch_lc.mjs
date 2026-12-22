// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Real TESS light curves for the classifier's experiments (docs/ML.md): SPOC 2-min light curves of hosts of the ESL
// TESS timing survey, kept compact (times and normalised PDCSAP flux after the default quality mask; the FITS files
// are not kept: raw photometry stays at MAST), with the ephemerides of every known planet and TOI of the star, so
// that their transits can be used (real positives, alias tests) or masked (carriers for injections).
//
//   node tools/ml/fetch_lc.mjs --hosts 200 --sectors 2 [--seed 1] [--threads 8]
//
// Writes data-src/ml/lc/<tic>.json ({ tic, host, planets: [{ name, per, tmid (BTJD), t14, rprs, candidate }],
// sectors: [{ sector, n, file }] }) and data-src/ml/lc/<tic>_s<sector>.bin (n float64 times in BTJD, then n float32
// fluxes). Resumable: a star with its .json is skipped.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadLightCurve } from '../tess/mast.mjs';
import { toiCandidates } from '../tess/toi.mjs';
import { partFromLcFits } from '../../src/photometry/prep.js';
import { rng, durationT14, nanMedian } from '../../src/core/lcprep.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), TESS = join(REPO, 'data-src/tess'), OUT = join(REPO, 'data-src/ml/lc');
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const nHosts = Number(arg('--hosts', 200)), nSec = Number(arg('--sectors', 2)), threads = Number(arg('--threads', 8)), rand = rng(Number(arg('--seed', 1)));
mkdirSync(OUT, { recursive: true });

const index = JSON.parse(readFileSync(join(TESS, 'products/index.json'), 'utf8')).planets;
const byHost = new Map(); for (const e of index) { if (!byHost.has(e[1])) byHost.set(e[1], []); byHost.get(e[1]).push(e); }
const isCand = (name) => /\.\d\d$/.test(name);
// hosts with a confirmed planet timed at least three times
const hosts = [...byHost.entries()].filter(([, es]) => es.some((e) => !isCand(e[0]) && e[6] >= 3)).map(([h]) => h).sort();
for (let i = hosts.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [hosts[i], hosts[j]] = [hosts[j], hosts[i]]; }
const toiF = join(TESS, 'toi/toi.csv'), tois = existsSync(toiF) ? toiCandidates(readFileSync(toiF, 'utf8')).candidates : [];
const btjd = (x) => (x > 2.4e6 ? x - 2457000 : x);

async function star(host) {
  const prods = byHost.get(host).map((e) => JSON.parse(gunzipSync(readFileSync(join(TESS, 'products', e[2]))).toString('utf8')));
  const tic = prods[0].tic, mf = join(OUT, `${tic}.json`);
  if (existsSync(mf)) return 'have';
  const planets = prods.map((p) => ({ name: p.planet, per: p.ephemeris.per, tmid: btjd(p.ephemeris.tmid), t14: durationT14(p.shape.per, p.shape.rprs, p.shape.ars, p.shape.inc, p.shape.ecc, p.shape.omega), rprs: p.shape.rprs, candidate: isCand(p.planet) }));
  for (const k of tois) if (String(k.tic) === String(tic) && !planets.some((p) => Math.abs(p.per / k.per - 1) < 0.01)) planets.push({ name: k.name, per: k.per, tmid: btjd(k.tmid), t14: k.t14, rprs: null, candidate: true });
  const files = new Map(); for (const p of prods) for (const f of p.files) if (f.author === 'SPOC' && f.cadence === 120 && !files.has(f.sector)) files.set(f.sector, f);
  const pick = [...files.values()].sort((a, b) => a.sector - b.sector).slice(0, nSec), sectors = [];
  for (const f of pick) {
    const buf = await downloadLightCurve({ name: f.name, uri: `mast:TESS/product/${f.name}`, bytes: f.bytes });
    const part = await partFromLcFits(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), f.name, { quality: 'default' });
    const idx = []; for (let i = 0; i < part.t.length; i++) if (Number.isFinite(part.t[i]) && Number.isFinite(part.f[i]) && part.f[i] > 0) idx.push(i);
    if (idx.length < 2000) continue;
    const med = nanMedian(Float64Array.from(idx, (i) => part.f[i])), t = Float64Array.from(idx, (i) => btjd(part.t[i])), fl = Float32Array.from(idx, (i) => part.f[i] / med);
    const file = `${tic}_s${f.sector}.bin`;
    writeFileSync(join(OUT, file), Buffer.concat([Buffer.from(t.buffer), Buffer.from(fl.buffer)]));
    sectors.push({ sector: f.sector, n: idx.length, file });
  }
  if (!sectors.length) return 'no 2-min light curve';
  writeFileSync(mf, JSON.stringify({ tic, host, planets, sectors }));
  return `${sectors.length} sectors`;
}

const queue = hosts.slice(0, nHosts); let done = 0, fail = 0;
await Promise.all(Array.from({ length: threads }, async () => {
  for (let h; (h = queue.shift());) {
    try { const r = await star(h); done++; if (done % 10 === 0 || r !== 'have') console.log(`${done}/${nHosts} ${h}: ${r}`); } catch (err) { fail++; console.log(`${h}: FAILED ${err.message}`); }
  }
}));
console.log(`done: ${done} stars, ${fail} failed`);
