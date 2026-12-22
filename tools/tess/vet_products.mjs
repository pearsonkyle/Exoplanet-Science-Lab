// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Quality control of the ESL TESS survey's products, after a run of tools/tess/tess_times.mjs (no refitting):
//
//   node tools/tess/vet_products.mjs [--src data-src/tess] [--dry]
//
//  1. every time not yet marked bad whose transit is detected under 3σ (tessproducts.transitSnr: √Δχ² with the
//     window's errors scaled to a reduced χ² of one and by β) gets 'detection under 3σ' and leaves the timing source;
//     products made since flagTimes applies the cut itself are unchanged. Only changed products are rewritten.
//  2. the odd/even test of every product (tessproducts.productOddEven: depths and O − C of odd and even epochs) goes
//     to data-src/tess/vetting.json, which tools/timing/build_timing.mjs puts in the timing index for the Timing tab,
//     the MCP tool find_transit_times and Python's esl.find_transit_times.
// Then: node tools/tess/tess_times.mjs --csv; node tools/tess/pack_products.mjs; node tools/timing/build_timing.mjs.
import { readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transitSnr, productOddEven } from '../../src/core/tessproducts.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const a = process.argv.indexOf('--src'), SRC = a > 0 ? process.argv[a + 1] : join(REPO, 'data-src/tess'), OUT = join(SRC, 'out'), DRY = process.argv.includes('--dry');
const put = (p, txt) => { const q = `${p}.${process.pid}.part`; writeFileSync(q, txt); renameSync(q, p); };
const CUT = 'detection under 3σ';

const planets = {}, n = { products: 0, rewritten: 0, cut: 0, cutCand: 0, good: 0, tested: 0, depth: 0, time: 0, either: 0, cand: 0, candTested: 0, candEither: 0 };
for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json')).sort()) {
  const p = JSON.parse(readFileSync(join(OUT, f), 'utf8')); n.products++;
  let changed = false;
  for (const r of p.times) {
    if (r.bad.length) continue;
    if (transitSnr(r) < 3) { r.bad.push(CUT); changed = true; n.cut++; if (p.candidate) n.cutCand++; } else n.good++;
  }
  if (changed && !DRY) { put(join(OUT, f), JSON.stringify(p)); n.rewritten++; }
  const v = productOddEven(p);
  if (p.candidate) n.cand++;
  if (!v) continue;
  n.tested++; if (p.candidate) n.candTested++;
  const d = Math.abs(v.depth_sigma) > 3, t = Math.abs(v.dt_sigma) > 3;
  if (d) n.depth++; if (t) n.time++; if (d || t) { n.either++; if (p.candidate) n.candEither++; }
  const r3 = (x) => Math.round(x * 1000) / 1000;
  planets[p.planet] = [r3(v.depth_sigma), r3(v.dt_sigma), v.odd.n, v.even.n, r3(v.odd.scale), r3(v.even.scale), r3(v.dt_min)];
}
const conf = { tested: n.tested - n.candTested, either: n.either - n.candEither };
const doc = {
  format: 'esl-tess-vetting', version: 1, built: new Date().toISOString().slice(0, 10),
  about: 'The odd/even test of each product of the ESL TESS survey (src/core/tessproducts.js productOddEven): planets: { name: [depth_sigma (odd − even depth factors over their error), dt_sigma (odd − even mean O − C over its error, scaled by the scatter of the times), odd windows, even windows, odd depth factor, even depth factor, odd − even minutes] }. Over 3 in either: an eclipsing binary at twice the period is possible. Written by tools/tess/vet_products.mjs.',
  counts: { products: n.products, tested: n.tested, flagged: n.either, flagged_depth: n.depth, flagged_time: n.time, confirmed_tested: conf.tested, confirmed_flagged: conf.either, candidates_tested: n.candTested, candidates_flagged: n.candEither },
  planets,
};
if (!DRY) put(join(SRC, 'vetting.json'), JSON.stringify(doc));
const pc = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
console.log(`${n.products} products; ${n.cut} good times detected under 3σ now bad (${n.cutCand} of candidates), ${n.good} good remain; ${n.rewritten} products rewritten${DRY ? ' (dry run: none)' : ''}`);
console.log(`odd/even: ${n.tested} tested, ${n.either} over 3σ (${pc(n.either, n.tested)}; depth ${n.depth}, time ${n.time}); confirmed planets ${conf.either} of ${conf.tested} (${pc(conf.either, conf.tested)}), TOI candidates ${n.candEither} of ${n.candTested} (${pc(n.candEither, n.candTested)})`);
