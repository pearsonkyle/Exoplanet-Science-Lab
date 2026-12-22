// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The SED fit of the six benchmark stars (test/sed_benchmarks.json) with and without Gaia DR4's variability as an
// extra error on the magnitudes of other epochs (rotation.js variabilityErrors, from the stars' DR4 epoch photometry in
// test/fixtures/gaia-dr4/). The same priors as test/sed.test.mjs; three sampler seeds per set-up, so that the change
// can be told from the sampler's own scatter. Writes tools/rotation/sed_variability.json (docs/guide/validation.md
// "Stellar rotation" quotes it).
//   node tools/rotation/sed_variability.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { parseStellar } from '../../src/core/stellarspec.js';
import { fitSed, magnitudeToFlux } from '../../src/core/sed.js';
import { cleanEpochs, rotationPeriod, variability, variabilityErrors } from '../../src/core/rotation.js';

const root = new URL('../../', import.meta.url), read = (p) => readFileSync(new URL(p, root));
const gb = read('public/stellar/phoenix.esls'), grid = parseStellar(gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength));
const bench = JSON.parse(read('test/sed_benchmarks.json')), fx = JSON.parse(read('test/fixtures/gaia-dr4/stars.json')).stars;
const SEEDS = [42, 7, 1234], out = {};
const stat = (rs, k) => { const v = rs.map((r) => r.parameters[k]?.median).filter(Number.isFinite); const m = v.reduce((a, b) => a + b, 0) / v.length; return { mean: m, spread: Math.max(...v) - Math.min(...v), err: rs.map((r) => 0.5 * (r.parameters[k].hi - r.parameters[k].lo)).reduce((a, b) => a + b, 0) / rs.length }; };
for (const [name, s] of Object.entries(bench.stars)) {
  const ep = JSON.parse(read(`test/fixtures/gaia-dr4/${fx[name].file}`)), L = cleanEpochs(ep.rows), P = rotationPeriod(L).period, vari = variability(L, P);
  const obs = s.obs.filter((o) => o.use !== false), withVar = variabilityErrors(obs, vari, (b) => magnitudeToFlux(b, 0).pivot);
  const priors = { plx: s.plx, logg: s.logg ? [s.logg, 0.1] : null, feh: s.feh != null ? [Math.max(-0.5, Math.min(0.5, s.feh)), 0.1] : null, avMax: s.avMax };
  const t0 = Date.now(), runs = { without: SEEDS.map((seed) => fitSed(grid, obs, { priors, seed })), with: SEEDS.map((seed) => fitSed(grid, withVar, { priors, seed })) };
  const row = { rms_mmag: Object.fromEntries(['G', 'BP', 'RP'].map((B) => [B, +(1e3 * vari[B].rms).toFixed(2)])), added: Object.fromEntries(withVar.filter((o) => o.var > 0).map((o) => [o.band, +o.var.toFixed(4)])), measured: s.measured };
  for (const k of ['without', 'with']) row[k] = { teff: stat(runs[k], 'teff'), theta_mas: stat(runs[k], 'theta_mas'), rstar: stat(runs[k], 'rstar'), scatter_mag: stat(runs[k], 'scatter_mag'), chi2: runs[k].reduce((a, r) => a + r.chi2, 0) / SEEDS.length, logZ: runs[k].reduce((a, r) => a + r.logZ, 0) / SEEDS.length };
  out[name] = row;
  const d = (k, f = 1, dg = 0) => `${(f * (row.with[k].mean - row.without[k].mean)).toFixed(dg)} (seeds ±${(f * Math.max(row.with[k].spread, row.without[k].spread) / 2).toFixed(dg)}, error ${(f * row.without[k].err).toFixed(dg)})`;
  console.log(`${name.padEnd(10)} rms G ${row.rms_mmag.G} mmag | ΔTeff ${d('teff')} K | ΔR★ ${d('rstar', 1000, 1)} mR☉ | Δθ ${d('theta_mas', 1e4, 1)} 1e-4 mas | scatter ${(1e3 * row.without.scatter_mag.mean).toFixed(1)} -> ${(1e3 * row.with.scatter_mag.mean).toFixed(1)} mmag | Δln Z ${(row.with.logZ - row.without.logZ).toFixed(2)} | ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
}
writeFileSync(new URL('tools/rotation/sed_variability.json', root), JSON.stringify({ built: new Date().toISOString().slice(0, 10), seeds: SEEDS, note: 'magnitudes only (no XP), the priors of test/sed.test.mjs; with: rotation.js variabilityErrors from the star\'s Gaia DR4 rms beyond errors', stars: out }, null, 1));
