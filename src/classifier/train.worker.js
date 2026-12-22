// SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// A training worker of the Classifier page: its own copy of the net and its own examples (src/core/nntrain.js,
// src/core/mlsets.js). Messages: init { spec, seed, carriers?, opts }, step { weights, n }, score { weights, n }; each
// answer carries the message's id. validate { weights, n } scores examples from init's `validation` { carriers?, opts }.
import { trainingWorker } from '../core/nntrain.js';
import { exampleMaker } from '../core/vettrain.js';

let W = null, V = null;
self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    W = trainingWorker(m.spec, exampleMaker(m.seed, m.carriers, m.opts));
    // the validation set: light curves the training never sees (other stars; or new simulated noise), its own random
    // numbers, and a wider range of SNR
    V = trainingWorker(m.spec, exampleMaker(m.seed + 7919, m.validation.carriers, m.validation.opts)); self.postMessage({ id: m.id, ready: true });
  } else if (m.type === 'validate') { const r = V.score(m.weights, m.n); self.postMessage({ id: m.id, ...r }); }
  else if (m.type === 'step') { const r = W.step(m.weights, m.n); self.postMessage({ id: m.id, ...r }, [r.g.buffer]); }
  else if (m.type === 'score') { const r = W.score(m.weights, m.n); self.postMessage({ id: m.id, ...r }); }
};
