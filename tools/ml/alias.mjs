// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Can a network decide between a period and its aliases better than the search's rules (resolveAlias)? Injected planets
// presented at Pc = P, 2P, 3P, P/2, P/3 in synthetic noise and in real TESS light curves of held-out stars: the
// network's class against the rules' final period. Writes the trained networks to data-src/ml/models/.
//
//   node tools/ml/alias.mjs [--train 60000] [--threads 14]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALIAS } from '../../src/core/mlsets.js';
import { createNet, setVector, encodeModel } from '../../src/core/nn.js';
import { REPO, ALIAS_MODELS, newAliasPack, putAlias, runJobs } from './lib.mjs';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const NT = Number(arg('--train', 60000)), threads = Number(arg('--threads', 14)), t0 = performance.now();
const sets = { 'alias-synth': NT, 'alias-real': NT, 'alias-synth-test': 3000, 'alias-real-test': 6000 }, jobs = [];
for (const [kind, n] of Object.entries(sets)) { const chunk = kind.endsWith('-test') ? 500 : 3000; for (let k = 0, left = n; left > 0; k++, left -= chunk) jobs.push({ type: 'gen', kind, seed: 7000 * (Object.keys(sets).indexOf(kind) + 1) + k, n: Math.min(chunk, left) }); }
const parts = await runJobs(jobs, threads), packs = {};
for (const kind of Object.keys(sets)) { const all = parts.filter((_, k) => jobs[k].kind === kind).flatMap((p) => p.samples), P = newAliasPack(all.length); all.forEach((s, i) => putAlias(P, i, s)); packs[kind] = P; }
console.log(`examples made in ${((performance.now() - t0) / 60000).toFixed(1)} min`);

const tests = { 'alias-synth-test': packs['alias-synth-test'], 'alias-real-test': packs['alias-real-test'] }, runs = [];
const both = newAliasPack(2 * NT); both.X.set(packs['alias-synth'].X); both.X.set(packs['alias-real'].X, both.W * NT); both.S.set(packs['alias-synth'].S); both.S.set(packs['alias-real'].S, 3 * NT); both.Y.set(packs['alias-synth'].Y); both.Y.set(packs['alias-real'].Y, NT);
for (const [name, spec] of Object.entries(ALIAS_MODELS)) for (const [tn, train] of [['synth', packs['alias-synth']], ['real', packs['alias-real']], ['both', both]]) {
  runs.push({ type: 'train', name: `${name} | ${tn}`, spec, train, tests, steps: Math.round((tn === 'both' ? 2 : 1) * NT / 32 * 1.5), seed: 1, lr: 1e-3, sampleOf: new URL('./alias_sample.mjs', import.meta.url).href });
}
const res = await runJobs(runs, threads, (k, m) => console.log(`trained ${m.name} (${m.params} parameters, ${m.rate.toFixed(0)} examples/s, loss ${m.loss.toFixed(3)})`));
mkdirSync(join(REPO, 'data-src/ml/models'), { recursive: true });
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) : '—').padStart(5), table = [];
for (const [name, T] of Object.entries(tests)) {
  const bins = [[7, 10], [10, 15], [15, 40]], rows = [];
  const tally = (ok) => { const c = ALIAS.classes.map(() => [0, 0]), s = bins.map(() => [0, 0]); let a = 0; for (let i = 0; i < T.n; i++) { const h = ok(i) ? 1 : 0; a += h; c[T.Y[i]][0] += h; c[T.Y[i]][1]++; const b = bins.findIndex(([x, y]) => T.snr[i] >= x && T.snr[i] < y); if (b >= 0) { s[b][0] += h; s[b][1]++; } } return { all: a / T.n, byClass: c, bySnr: s }; };
  rows.push({ who: 'rules (resolveAlias)', ...tally((i) => T.k[i] === 1) });
  for (const [k, r] of res.entries()) { const sc = r.scores[name]; rows.push({ who: runs[k].name, ...tally((i) => { let b = 0; for (let c = 1; c < 5; c++) if (sc[5 * i + c] > sc[5 * i + b]) b = c; return b === T.Y[i]; }) }); }
  console.log(`\n${name} (${T.n} signals; % with the true period)\n${'who'.padEnd(24)}  all   | presented at: ${ALIAS.classes.map((c) => ({ P: 'P', 'P/2': '2P', 'P/3': '3P', '2P': 'P/2', '3P': 'P/3' }[c]).padStart(5)).join(' ')} | SNR 7-10 10-15 15-40`);
  for (const r of rows) console.log(`${r.who.padEnd(24)} ${(100 * r.all).toFixed(1).padStart(5)} |               ${r.byClass.map(([a, b]) => pct(a, b)).join(' ')} |    ${r.bySnr.map(([a, b]) => pct(a, b)).join(' ')}`);
  table.push({ test: name, n: T.n, rows: rows.map((r) => ({ who: r.who, all: r.all, by_class: r.byClass.map(([a, b]) => a / b), by_snr: r.bySnr.map(([a, b]) => a / b) })) });
}
for (const [k, r] of res.entries()) { const net = createNet(runs[k].spec); setVector(net, r.weights); writeFileSync(join(REPO, 'data-src/ml/models', runs[k].name.replace(' | ', '_') + '.eslm'), encodeModel(net, { task: 'alias', classes: ALIAS.classes, trained_on: runs[k].name.split(' | ')[1], examples: runs[k].steps * 32 })); }
writeFileSync(join(REPO, 'tools/ml/alias.json'), JSON.stringify({ built: new Date().toISOString().slice(0, 10), train_examples: NT, presented_as: 'class c: the signal is shown at Pc = P / ratio[c]', classes: ALIAS.classes, table }, null, 1));
console.log(`\n${((performance.now() - t0) / 60000).toFixed(1)} min`);
