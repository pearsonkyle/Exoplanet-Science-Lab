// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A worker of the experiments: makes examples ('gen'), or trains a network on a pack and scores test packs ('train').
import { parentPort, workerData as J } from 'node:worker_threads';
import { createNet, accumulate, zeroGrad, adam, forward, softmax, getVector, paramCount } from '../../src/core/nn.js';
import { rng } from '../../src/core/lcprep.js';
import { generate, sampleOf } from './lib.mjs';

if (J.type === 'gen') {
  const out = generate(J.kind, J.seed, J.n);
  parentPort.postMessage({ samples: out.map((s) => ({ x: s.x, m: s.m, s: s.s, y: s.y, snr: s.snr, k: s.k })) });
} else if (J.type === 'train') {
  const net = createNet(J.spec, { seed: J.seed }), opt = adam(net, { lr: J.lr || 2e-3 }), rand = rng(J.seed + 100), P = J.train, t0 = performance.now(); let loss = 0;
  const get = J.sampleOf ? (await import(J.sampleOf)).sampleOf : sampleOf;
  for (let k = 0; k < J.steps; k++) {
    const batch = []; for (let b = 0; b < 32; b++) batch.push(get(P, Math.floor(rand() * P.n), J.input));
    zeroGrad(net); const r = accumulate(net, batch); opt.step(1 / 32, (J.lr || 2e-3) * (k < 0.6 * J.steps ? 1 : k < 0.85 * J.steps ? 0.3 : 0.1));
    if (k >= J.steps - 200) loss += r.loss / 32 / 200;
  }
  const sec = (performance.now() - t0) / 1000, scores = {};
  for (const [name, T] of Object.entries(J.tests)) {
    const C = net.outputs, sc = new Float32Array(T.n * (C === 2 ? 1 : C));
    for (let i = 0; i < T.n; i++) { const p = softmax(forward(net, get(T, i, J.input))); if (C === 2) sc[i] = p[1]; else sc.set(p, i * C); }
    scores[name] = sc;
  }
  parentPort.postMessage({ name: J.name, loss, sec, rate: (J.steps * 32) / sec, params: paramCount(net), scores, weights: getVector(net) });
}
