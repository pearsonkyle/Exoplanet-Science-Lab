// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// One worker of tools/tess/search_pool.mjs: holds a light curve, computes boxSpectrum over a frequency range.
import { parentPort } from 'node:worker_threads';
import { boxSpectrum, betaFrom } from '../../src/core/transitsearch.js';
let L = null;
parentPort.on('message', (m) => {
  try {
    if (m.load) { const x = m.load; L = { t: x.t, f: x.f, sigma: x.sigma, base: x.base, span: x.span, noise: { beta: betaFrom(x.betas), betas: x.betas, white: x.white } }; parentPort.postMessage({ id: m.id, part: null }); return; }
    parentPort.postMessage({ id: m.id, part: boxSpectrum(L, m.run) });
  } catch (err) { parentPort.postMessage({ id: m.id, error: err.stack || err.message }); }
});
