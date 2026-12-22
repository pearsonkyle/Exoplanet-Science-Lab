// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Synthetic light curves for test/transitsearch.test.mjs and its astropy reference (test/make_transitsearch_reference.py).
// `node test/transitsearch_data.mjs > lc.csv` writes the reference case as CSV (t, f), the same numbers the test makes.
import { rng } from '../src/core/lcprep.js';
import { template } from '../src/core/transitsearch.js';

/** A TESS-like sector: 2-min cadence, a 1-day gap in the middle, white noise sigma, AR(1) red noise (amplitude red,
 * time scale tau days), transits [{ per, t0, depth, dur, shape: 'box' | 'ld' }], extra dips [{ t, depth, dur }]. */
export function synth({ seed = 1, sectors = [[0, 27]], cad = 2 / 1440, sigma = 1e-3, red = 0, tau = 0.1, planets = [], dips = [] } = {}) {
  const R = rng(seed), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R()), t = [], f = [];
  let r = 0; const a = Math.exp(-cad / tau), b = Math.sqrt(1 - a * a);
  for (const [t0, t1] of sectors) for (let x = t0; x < t1; x += cad) {
    r = a * r + red * b * g();
    if (Math.abs(x - (t0 + t1) / 2) < 0.5) continue;
    let y = 1 + sigma * g() + r;
    for (const p of planets) { const ph = ((((x - p.t0) / p.per) % 1) + 1) % 1, dt = (ph > 0.5 ? ph - 1 : ph) * p.per; y -= p.shape === 'box' ? (Math.abs(dt) < p.dur / 2 ? p.depth : 0) : p.depth * template((2 * dt) / p.dur); }
    for (const d of dips) if (Math.abs(x - d.t) < d.dur / 2) y -= d.depth;
    t.push(x); f.push(y);
  }
  return { t: Float64Array.from(t), f: Float64Array.from(f) };
}

/** The case compared with astropy's BoxLeastSquares: one sector, white noise, a box transit. */
export const BOX_CASE = { seed: 11, sigma: 1e-3, planets: [{ per: 3.7, t0: 1.3, depth: 1e-3, dur: 2.5 / 24, shape: 'box' }] };

if (import.meta.url === `file://${process.argv[1]}`) {
  const { t, f } = synth(BOX_CASE);
  process.stdout.write('t,f\n' + Array.from(t, (x, i) => `${x.toFixed(9)},${f[i].toFixed(9)}`).join('\n') + '\n');
}
