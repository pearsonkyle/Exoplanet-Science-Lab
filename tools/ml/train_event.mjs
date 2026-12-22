// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The event model the site ships (public/ml/event.eslm): the architecture chosen by tools/ml/experiments.mjs
// (EVENT_SPEC of src/core/vetnet.js: masked convolutions, then the sequence kept in order), trained on injections into
// the real light curves of the training stars and into synthetic noise, with gaps, three cadences and thinned (uneven)
// sampling; scored on the held-out stars. The Classifier page trains the same network in the browser.
//
//   node tools/ml/train_event.mjs [--real 240000] [--synth 80000] [--threads 14]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNet, setVector, encodeModel } from '../../src/core/nn.js';
import { EVENT_SPEC, recoveryBySnr } from '../../src/core/vetnet.js';
import { EVENT } from '../../src/core/mlsets.js';
import { REPO, newPack, put, runJobs, dropBins, auc } from './lib.mjs';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const NR = Number(arg('--real', 240000)), NS = Number(arg('--synth', 80000)), threads = Number(arg('--threads', 14)), t0 = performance.now();
const sets = { 'real-thin': NR, 'aug-thin': NS, 'real-test': 16000, transits: 0 }, jobs = [];
for (const [kind, n] of Object.entries(sets)) for (let k = 0, left = n || 1; left > 0; k++, left -= 8000) jobs.push({ type: 'gen', kind, seed: 50000 + 1000 * Object.keys(sets).indexOf(kind) + k, n: n ? Math.min(8000, left) : 0 });
const parts = await runJobs(jobs, threads), all = (kinds) => parts.filter((_, k) => kinds.includes(jobs[k].kind)).flatMap((p) => p.samples), pack = (S) => { const P = newPack(S.length); S.forEach((s, i) => put(P, i, s)); return P; };
const train = pack(all(['real-thin', 'aug-thin'])), tests = { 'injections in held-out stars': pack(all(['real-test'])), 'real transits of held-out stars': pack(all(['transits'])) };
tests['injections, half the bins dropped'] = dropBins(tests['injections in held-out stars'], 0.5);
console.log(`${train.n} training examples in ${((performance.now() - t0) / 60000).toFixed(1)} min`);
const steps = Math.round((1.5 * train.n) / 32);
const [r] = await runJobs([{ type: 'train', name: 'event', spec: EVENT_SPEC, input: 'full', train, tests, steps, seed: 1 }], 1);
const net = createNet(EVENT_SPEC); setVector(net, r.weights);
const scores = {};
for (const [name, T] of Object.entries(tests)) {
  const p = new Float32Array(2 * T.n); for (let i = 0; i < T.n; i++) { p[2 * i + 1] = r.scores[name][i]; p[2 * i] = 1 - p[2 * i + 1]; }
  const rec = recoveryBySnr(p, T.Y, T.snr); scores[name] = { n: T.n, auc: auc(r.scores[name], T.Y), ...rec };
  console.log(`${name} (${T.n}): AUC ${scores[name].auc.toFixed(4)}; at 1% false alarms (threshold ${rec.threshold.toFixed(3)}): ${rec.bins.map((b) => `SNR ${b.label} ${(100 * b.recall).toFixed(1)}% (${b.n})`).join(', ')}`);
}
mkdirSync(join(REPO, 'public/ml'), { recursive: true });
const meta = { task: 'event', name: 'event v1', built: new Date().toISOString().slice(0, 10), classes: ['no transit', 'transit'], input: { bins: EVENT.bins, half: EVENT.half }, trained_on: `${NR} injections into TESS 2-min light curves of the training stars (tools/ml/fetch_lc.mjs) and ${NS} into synthetic noise; gaps, 2, 10 and 30 min, thinned sampling`, examples: steps * 32, threshold_1pct: scores['injections in held-out stars'].threshold, scores };
writeFileSync(join(REPO, 'public/ml/event.eslm'), encodeModel(net, meta));
writeFileSync(join(REPO, 'tools/ml/event.json'), JSON.stringify(meta, null, 1));
console.log(`public/ml/event.eslm (${r.params} parameters); ${((performance.now() - t0) / 60000).toFixed(1)} min`);
