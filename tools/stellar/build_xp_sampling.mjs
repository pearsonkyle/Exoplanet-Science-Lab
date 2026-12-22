// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR3 XP sampling: the matrices that turn BP and RP continuous coefficients into the default sampled spectrum
// (343 wavelengths, 336-1020 nm in 2 nm steps) and the weights that merge BP and RP (Gaia DR3 xp_sampling and xp_merge;
// VizieR I/355/xpsamp and I/355/xpmerge, saved in data-src/xp/). Writes public/stellar/xp_dr3_sampling.json, read by
// src/core/xp.js (the covariance of a sampled spectrum). Coefficients to flux: photons s^-1 m^-2 nm^-1.
//
//   curl 'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=I/355/xpsamp&-out.all&-out.max=unlimited' > data-src/xp/xpsamp.tsv
//   curl 'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=I/355/xpmerge&-out.all&-out.max=unlimited' > data-src/xp/xpmerge.tsv
//   node tools/stellar/build_xp_sampling.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const src = (f) => readFileSync(fileURLToPath(new URL(`../../data-src/xp/${f}`, import.meta.url)), 'utf8').split('\n').filter((l) => /^\s*\d/.test(l)).map((l) => l.split('\t').map((x) => x.trim()));
const samp = src('xpsamp.tsv'), merge = src('xpmerge.tsv');
const wl = [...new Set(merge.map((r) => Number(r[2])))].sort((a, b) => a - b), n = wl.length, idx = new Map(wl.map((w, i) => [w, i]));
const nf = 1 + Math.max(...samp.map((r) => Number(r[4]))), out = { source: 'Gaia DR3 xp_sampling, xp_merge (VizieR I/355/xpsamp, I/355/xpmerge)', solution_id: samp[0][1], wl_nm: wl, nBasis: nf, units: 'photons s^-1 m^-2 nm^-1 per coefficient', weightBP: [], weightRP: [], BP: new Array(n * nf).fill(0), RP: new Array(n * nf).fill(0) };
for (const r of merge) { const i = idx.get(Number(r[2])); out.weightBP[i] = Number(r[3]); out.weightRP[i] = Number(r[4]); }
for (const [, , band, lam, k, v] of samp) out[band][idx.get(Number(lam)) * nf + Number(k)] = Number(v);
const txt = JSON.stringify(out, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(9)) : v));
writeFileSync(fileURLToPath(new URL('../../public/stellar/xp_dr3_sampling.json', import.meta.url)), txt);
console.log(`xp sampling: ${n} wavelengths, ${nf} basis functions per band, ${(txt.length / 1e3).toFixed(0)} kB`);
