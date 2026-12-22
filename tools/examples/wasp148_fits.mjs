// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The WASP-148 example's fits (public/examples/wasp148/session.json): the same N-body model of b and c sampled on
//   timing   the 22 mid-transit times of b alone
//   rv       the 116 SOPHIE velocities alone
//   joint    both
// to see what each data set says about the two masses and whether one outweighs the other.
//   node tools/examples/wasp148_fits.mjs joint|timing|rv [--max-calls N]     (1 to 3 hours each; run them side by side)
//   node tools/examples/wasp148_fits.mjs compare
// Each run writes data-src/examples/wasp148_<mode>.json (the session with its result and samples); `joint` also writes
// public/examples/results/wasp148.json, the stored result of the example. `compare` reads the three and writes
// public/examples/wasp148/comparison.json, which test/wasp148.test.mjs and the docs quote.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { runSession } from '../../src/core/session.js';

const R = (f) => new URL('../../' + f, import.meta.url), mode = process.argv[2], arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const MODES = { joint: {}, timing: { rv: false }, rv: { timing: false } };
mkdirSync(R('data-src/examples/'), { recursive: true });
if (mode === 'compare') {
  const out = { built: new Date().toISOString().slice(0, 10), fits: {} };
  for (const m of Object.keys(MODES)) {
    const f = R(`data-src/examples/wasp148_${m}.json`); if (!existsSync(f)) continue;
    const r = JSON.parse(readFileSync(f, 'utf8')).result, par = Object.fromEntries(r.parameters.map((p) => [p.key, { median: p.median, plus: p.plus, minus: p.minus, best: p.best }]));
    out.fits[m] = { converged: r.converged, stop_reason: r.stop_reason, ncalls: r.ncalls, seconds: Math.round(r.seconds), logZ: r.logZ, n_data: r.n_data, chi2: r.chi2, chi2_parts: r.chi2_parts, parameters: par,
      derived: Object.fromEntries(['ecc', 'ecc@c', 'omega', 'omega@c', 'K', 'K@c'].filter((k) => r.derived[k]).map((k) => [k, r.derived[k]])), rv_zero_points: r.rv_zero_points, warnings: r.warnings };
    const s = (k) => (par[k] ? `${par[k].median.toFixed(3)} +${par[k].plus.toFixed(3)} −${par[k].minus.toFixed(3)}` : '—');
    console.log(`${m.padEnd(7)} Mb ${s('mplanet')}  Mc ${s('mplanet@c')}  Pc ${s('per@c')}  χ² ${r.chi2.toFixed(1)} (timing ${(r.chi2_parts.timing ?? 0).toFixed(1)}, velocities ${(r.chi2_parts.radial_velocity ?? 0).toFixed(1)}) for ${r.n_data}; ${r.ncalls} calls, ${r.converged ? 'converged' : r.stop_reason}`);
  }
  writeFileSync(R('public/examples/wasp148/comparison.json'), JSON.stringify(out, null, 1) + '\n');
} else {
  if (!MODES[mode]) { console.error('joint | timing | rv | compare'); process.exit(2); }
  const s = JSON.parse(readFileSync(R('public/examples/wasp148/session.json'), 'utf8'));
  s.fit.use = { ...s.fit.use, ...MODES[mode] };
  if (mode === 'timing') s.fit.free = s.fit.free.filter((f) => f.key !== 'jit@rv1');
  if (arg('--max-calls')) s.fit.sampler.maxCalls = +arg('--max-calls');
  let last = 0;
  const out = await runSession(s, { keepSamples: true, onProgress: (p) => { if (Date.now() - last > 60000) { last = Date.now(); console.log(mode, JSON.stringify({ ncalls: p.ncalls, logZ: p.logZ && +p.logZ.toFixed(2), frac: p.fracRemain ?? p.remaining ?? null })); } } });
  writeFileSync(R(`data-src/examples/wasp148_${mode}.json`), JSON.stringify(out.session));
  if (mode === 'joint') writeFileSync(R('public/examples/results/wasp148.json'), JSON.stringify(out.session));
  const r = out.session.result; console.log(mode, 'done', r.converged, r.stop_reason, r.ncalls, 'calls', Math.round(r.seconds), 's; chi2', r.chi2.toFixed(1), JSON.stringify(r.parameters.map((p) => [p.key, +p.median.toPrecision(5), +p.plus.toPrecision(2), +p.minus.toPrecision(2)])));
}
