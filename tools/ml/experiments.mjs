// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Architectures and training sets of the event classifier compared (docs/ML.md): the networks of Pearson, Palafox &
// Griffith (2018) (a flux vector interpolated across gaps; MLP and 1D CNN) against the masked networks of
// src/core/nn.js, each trained on synthetic noise and on injections into real TESS light curves, and scored on
// held-out stars: injections, and the real transits of confirmed planets.
//
//   node tools/ml/experiments.mjs [--train 160000] [--threads 14] [--out tools/ml/experiments.json]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVENT } from '../../src/core/mlsets.js';
import { REPO, MODELS, newPack, put, runJobs, auc, threshold, recall, dropBins } from './lib.mjs';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const NT = Number(arg('--train', 160000)), threads = Number(arg('--threads', 14)), t0 = performance.now();
const sets = { white: NT, aug: NT, real: NT, 'aug-test': 12000, 'real-test': 16000, transits: 0 }, chunk = 8000, jobs = [];
for (const [kind, n] of Object.entries(sets)) for (let k = 0, left = n || 1; left > 0; k++, left -= chunk) jobs.push({ type: 'gen', kind, seed: 1000 * (Object.keys(sets).indexOf(kind) + 1) + k, n: n ? Math.min(chunk, left) : 0 });
const parts = await runJobs(jobs, threads), packs = {};
for (const kind of Object.keys(sets)) {
  const all = parts.filter((_, k) => jobs[k].kind === kind).flatMap((p) => p.samples), P = newPack(all.length);
  all.forEach((s, i) => put(P, i, s)); packs[kind] = P;
  console.log(`${kind}: ${P.n} examples, ${P.Y.reduce((a, b) => a + b, 0)} positive`);
}
console.log(`examples made in ${((performance.now() - t0) / 1000).toFixed(0)} s`);

const tests = { 'aug-test': packs['aug-test'], 'real-test': packs['real-test'], transits: packs.transits, 'real-test, 25% of bins dropped': dropBins(packs['real-test'], 0.25), 'real-test, 50% dropped': dropBins(packs['real-test'], 0.5), 'real-test, 75% dropped': dropBins(packs['real-test'], 0.75), 'transits, 50% dropped': dropBins(packs.transits, 0.5) }, steps = Math.round(NT / 32), runs = [];
for (const train of ['aug', 'real']) for (const [name, m] of Object.entries(MODELS)) runs.push({ type: 'train', name: `${name} | ${train}`, model: name, trainset: train, spec: m.spec, input: m.input, train: packs[train], tests, steps, seed: 1 });
for (const name of ['cnn-2018', 'masked-s']) runs.push({ type: 'train', name: `${name} | white`, model: name, trainset: 'white', spec: MODELS[name].spec, input: MODELS[name].input, train: packs.white, tests, steps, seed: 1 });
const res = await runJobs(runs, threads, (k, m) => console.log(`trained ${m.name} (${m.params} parameters, ${m.rate.toFixed(0)} events/s, loss ${m.loss.toFixed(3)})`));

const B = EVENT.bins, pct = (x) => (Number.isFinite(x) ? (100 * x).toFixed(1) : '—'), table = [];
for (const [k, r] of res.entries()) {
  const row = { model: runs[k].model, trained_on: runs[k].trainset, params: r.params, events_per_s: Math.round(r.rate) };
  for (const [name, T] of Object.entries(tests)) {
    const sc = r.scores[name], thr = threshold(sc, T.Y, 0.01), snr = (a, b) => (i) => T.snr[i] >= a && T.snr[i] < b;
    row[name] = { auc: auc(sc, T.Y), recall: recall(sc, T, thr)[0], snr_4_6: recall(sc, T, thr, snr(4, 6))[0], snr_6_8: recall(sc, T, thr, snr(6, 8))[0], snr_8_12: recall(sc, T, thr, snr(8, 12))[0], snr_12: recall(sc, T, thr, snr(12, 1e9))[0],
      gaps_8: recall(sc, T, thr, (i) => T.snr[i] >= 8 && T.S[3 * i + 2] < 0.8)[0], min30_8: recall(sc, T, thr, (i) => T.snr[i] >= 8 && T.k[i] === 15)[0], n: T.n };
  }
  table.push(row);
}
for (const name of Object.keys(tests)) {
  console.log(`\n${name} (${tests[name].n} examples; recall at 1% false alarms)\n${'model'.padEnd(20)} ${'trained on'.padEnd(6)}  AUC     all   SNR 4-6  6-8  8-12  12+   gaps  30 min`);
  for (const r of table) { const x = r[name]; console.log(`${r.model.padEnd(20)} ${r.trained_on.padEnd(6)}  ${x.auc.toFixed(4)}  ${pct(x.recall).padStart(5)}  ${pct(x.snr_4_6).padStart(5)} ${pct(x.snr_6_8).padStart(5)} ${pct(x.snr_8_12).padStart(5)} ${pct(x.snr_12).padStart(5)}  ${pct(x.gaps_8).padStart(5)} ${pct(x.min30_8).padStart(5)}`); }
}
const out = arg('--out', join(REPO, 'tools/ml/experiments.json'));
writeFileSync(out, JSON.stringify({ built: new Date().toISOString().slice(0, 10), train_events: NT, sets: Object.fromEntries(Object.entries(packs).map(([k, P]) => [k, { n: P.n, positive: P.Y.reduce((a, b) => a + b, 0) }])), bins: B, table }, null, 1));
console.log(`\n${out}; ${((performance.now() - t0) / 60000).toFixed(1)} min`);
