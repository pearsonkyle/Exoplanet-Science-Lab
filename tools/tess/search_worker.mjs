// SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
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
