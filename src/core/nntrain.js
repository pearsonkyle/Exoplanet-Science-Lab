// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Training a network (src/core/nn.js) over several workers: each holds a copy of the net and makes its own examples;
// every step the weights go out, each worker returns the gradient of its share of the batch, the gradients are added
// and Adam takes one step. The same two halves run in a browser (the worker half inside a Web Worker,
// src/classifier/train.worker.js) and in Node (in process, or worker_threads). No DOM.
import { createNet, setVector, getVector, addVector, zeroGrad, accumulate, adam, forward, softmax } from './nn.js';

/**
 * The worker's half: a copy of the net and a source of examples (`make`: () => { x, m, s, y }).
 * step(weights, n): the gradient of the summed loss of n new examples at those weights: { g (Float32Array), loss, correct, n }.
 * score(weights, n): n new examples scored: { p (n × classes), y, snr } (snr: the example's, or 0).
 */
export function trainingWorker(spec, make) {
  const net = createNet(spec);
  return {
    step(weights, n) {
      setVector(net, weights); zeroGrad(net);
      const r = accumulate(net, Array.from({ length: n }, make));
      return { g: getVector(net, 'g'), loss: r.loss, correct: r.correct, n };
    },
    score(weights, n) {
      setVector(net, weights); const C = net.outputs, p = new Float32Array(n * C), y = new Uint8Array(n), snr = new Float32Array(n);
      for (let i = 0; i < n; i++) { const s = make(); p.set(softmax(forward(net, s)), i * C); y[i] = s.y; snr[i] = s.snr || 0; }
      return { p, y, snr };
    },
  };
}

/** The learning rate at step k of `steps`: full for 60%, then 0.3, then 0.1 of it from 85%. */
export const stepRate = (lr, k, steps) => lr * (k < 0.6 * steps ? 1 : k < 0.85 * steps ? 0.3 : 0.1);

/**
 * Train `net` with `workers` ([{ step(weights, n) → result or a Promise of it }]). opts: steps, batch (examples per
 * step, shared out over the workers; 32), lr (2e-3), decay, onStep ({ step, loss, accuracy } every `every` steps: means
 * since the last call), stop (() => true to end early). Returns { steps, loss, accuracy (of the last `every` steps),
 * examples }.
 */
export async function trainParallel(net, workers, { steps = 1000, batch = 32, lr = 2e-3, decay = 0, every = 50, onStep = null, stop = null } = {}) {
  const opt = adam(net, { lr, decay }), share = workers.map((_, k) => Math.floor(batch / workers.length) + (k < batch % workers.length ? 1 : 0));
  let loss = 0, ok = 0, n = 0, last = null, examples = 0, k = 0;
  for (; k < steps && !(stop && stop()); k++) {
    const w = getVector(net), parts = await Promise.all(workers.map((wk, i) => (share[i] ? wk.step(w, share[i]) : null)));
    zeroGrad(net); let m = 0;
    for (const r of parts) if (r) { addVector(net, r.g); loss += r.loss; ok += r.correct; m += r.n; }
    opt.step(1 / m, stepRate(lr, k, steps)); n += m; examples += m;
    if ((k + 1) % every === 0 || k === steps - 1) { last = { step: k + 1, loss: loss / n, accuracy: ok / n }; if (onStep) onStep(last); loss = ok = n = 0; }
  }
  return { steps: k, ...(last || { loss: NaN, accuracy: NaN }), examples };
}
