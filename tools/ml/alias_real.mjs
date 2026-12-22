// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The alias decision on real systems (docs/ML.md): the confirmed planets of the held-out stars, in real TESS sectors.
//   A. Each planet presented at its period, at 2P, 3P, P/2 and P/3, as observed and with white noise added down to a
//      total SNR of 12 and of 8: the period after the search's rules, after the network, after both.
//   B. The whole search (transitSearch) of each sector with the rules and with the network deciding: is each known
//      planet found at its period, at an alias, or not at all.
//
//   node tools/ml/alias_real.mjs [--model data-src/ml/models/alias-flat_both.eslm] [--threads 12] [--all]
// --all: every star, not only the held-out ones (the network has seen the others' noise, not their transits).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { prepareSearch, refine, fitAt, resolveAlias, transitSearch } from '../../src/core/transitsearch.js';
import { ALIAS } from '../../src/core/mlsets.js';
import { rng } from '../../src/core/lcprep.js';
import { loadVetModel, aliasResolver } from '../../src/core/vetnet.js';
import { REPO, loadStars, isTest, flatOf } from './lib.mjs';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const RES = ['rules', 'network', 'rules, then network'], same = (a, b) => Math.abs(a / b - 1) < 0.01;

function work({ model, lo, hi, all }) {
  const net = loadVetModel(readFileSync(model), 'alias'), stars = loadStars().filter((s) => all || isTest(s)).slice(lo, hi), rows = { A: [], B: [] };
  const resolvers = [resolveAlias, aliasResolver(net, { rules: 'none' }), aliasResolver(net, { rules: 'first' })];
  for (const st of stars) for (const sec of st.sectors) {
    const conf = st.planets.filter((p) => !p.candidate && p.t14 > 0); if (!conf.length) continue;
    const F = flatOf(sec.t, sec.f, Math.min(1.5, Math.max(0.5, 3 * Math.max(...conf.map((p) => p.t14))))), span = F.t[F.t.length - 1] - F.t[0], rand = rng(st.tic % 100000 + sec.sector), g = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
    // B. the search, with each resolver
    const known = conf.filter((p) => { let n = 0; for (let e = Math.ceil((F.t[0] - p.tmid) / p.per); p.tmid + e * p.per < F.t[F.t.length - 1]; e++) n++; return n >= 3; });
    if (known.length) for (const [k, res] of [resolveAlias, resolvers[2]].entries()) {
      const S = transitSearch(F.t, F.f, { pmax: span / 2, max_planets: 3, resolveAlias: res });
      for (const p of known) {
        const hit = S.planets.find((x) => same(x.per, p.per)), al = S.planets.find((x) => [2, 3, 1 / 2, 1 / 3, 3 / 2, 2 / 3].some((r) => same(x.per, p.per * r)));
        rows.B.push({ who: k ? 'network' : 'rules', planet: p.name, sector: sec.sector, per: p.per, outcome: hit ? 'found' : al ? 'alias' : 'missed', at: hit ? hit.per : al ? al.per : null, snr: hit ? hit.snr : al ? al.snr : null });
      }
    }
    // A. each planet alone (the others' transits cut out), presented at its aliases
    for (const p of conf) {
      const others = st.planets.filter((q) => q !== p), keep = []; for (let i = 0; i < F.t.length; i++) if (!others.some((q) => Math.abs(F.t[i] - q.tmid - q.per * Math.round((F.t[i] - q.tmid) / q.per)) < (q.t14 > 0 ? q.t14 : 0.2))) keep.push(i);
      const t = Float64Array.from(keep, (i) => F.t[i]), f0 = Float64Array.from(keep, (i) => F.f[i]), L0 = prepareSearch(t, f0), x0 = refine(L0, p.per, p.tmid, p.t14);
      if (!x0 || x0.transits.filter((q) => q.n >= 3).length < 4 || x0.snr < 8) continue;
      for (const target of [null, 12, 8]) {
        if (target && x0.snr < target * 1.2) continue;
        const add = target ? L0.noise.white * x0.beta * Math.sqrt((x0.snr / target) ** 2 - 1) : 0, f = add ? f0.map((v) => v + add * g()) : f0, L = add ? prepareSearch(t, f) : L0, here = add ? fitAt(L, x0.per, x0.t0, x0.dur) : x0;
        if (!here) continue;
        for (const [c, ratio] of ALIAS.ratios.entries()) {
          const pc = x0.per / ratio; if (pc < 0.3 || pc > span / 2) continue;
          const start = refine(L, pc, x0.t0, x0.dur); if (!start) continue;
          const row = { planet: p.name, sector: sec.sector, per: x0.per, snr: here.snr, noise: target ? `SNR ${target}` : 'as observed', shown: { P: 'P', 'P/2': '2P', 'P/3': '3P', '2P': 'P/2', '3P': 'P/3' }[ALIAS.classes[c]], ok: [] };
          for (const res of resolvers) row.ok.push(same(res(L, start, { pmin: 0.3 }).fit.per, x0.per) ? 1 : 0);
          rows.A.push(row);
        }
      }
    }
  }
  return rows;
}

if (!isMainThread) parentPort.postMessage(work(workerData));
else {
  const model = arg('--model', join(REPO, 'data-src/ml/models/alias-flat_both.eslm')), threads = Number(arg('--threads', 12)), all = process.argv.includes('--all'), n = loadStars().filter((s) => all || isTest(s)).length, t0 = performance.now();
  const parts = await Promise.all(Array.from({ length: threads }, (_, k) => new Promise((ok, bad) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { model, all, lo: Math.floor((k * n) / threads), hi: Math.floor(((k + 1) * n) / threads) } }); w.once('message', ok); w.once('error', bad); })));
  const A = parts.flatMap((p) => p.A), B = parts.flatMap((p) => p.B), pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}% (${a}/${b})` : '—');
  console.log(`${n} stars${all ? '' : ' (held out)'}; A: ${new Set(A.map((r) => r.planet)).size} planets, ${A.length} presentations`);
  const summary = { A: [], B: [] };
  for (const noise of ['as observed', 'SNR 12', 'SNR 8']) for (const shown of ['all', 'P', '2P', '3P', 'P/2', 'P/3']) {
    const R = A.filter((r) => r.noise === noise && (shown === 'all' || r.shown === shown)); if (!R.length) continue;
    const ok = RES.map((_, k) => R.reduce((a, r) => a + r.ok[k], 0));
    console.log(`A  ${noise.padEnd(12)} shown at ${shown.padEnd(4)} ${RES.map((w, k) => `${w}: ${pct(ok[k], R.length)}`).join('   ')}`);
    summary.A.push({ noise, shown, n: R.length, correct: Object.fromEntries(RES.map((w, k) => [w, ok[k]])) });
  }
  for (const who of ['rules', 'network']) { const R = B.filter((r) => r.who === who), c = (o) => R.filter((r) => r.outcome === o).length; console.log(`B  search with the ${who.padEnd(8)}: found ${pct(c('found'), R.length)}, at an alias ${c('alias')}, missed ${c('missed')}`); summary.B.push({ who, n: R.length, found: c('found'), alias: c('alias'), missed: c('missed'), aliases: R.filter((r) => r.outcome === 'alias').map((r) => ({ planet: r.planet, sector: r.sector, per: r.per, at: r.at })) }); }
  const diff = B.filter((r) => r.who === 'rules').map((r) => [r, B.find((q) => q.who === 'network' && q.planet === r.planet && q.sector === r.sector)]).filter(([a, b]) => a.outcome !== b.outcome);
  for (const [a, b] of diff) console.log(`   ${a.planet} S${a.sector} (P ${a.per.toFixed(4)}): rules ${a.outcome}${a.at ? ` at ${a.at.toFixed(4)}` : ''} → network ${b.outcome}${b.at ? ` at ${b.at.toFixed(4)}` : ''}`);
  writeFileSync(join(REPO, `tools/ml/alias_real${all ? '_all' : ''}.json`), JSON.stringify({ built: new Date().toISOString().slice(0, 10), model: model.split('/').pop(), stars: n, held_out: !all, ...summary }, null, 1));
  console.log(`${((performance.now() - t0) / 60000).toFixed(1)} min`);
}
