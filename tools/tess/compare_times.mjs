// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Our TESS mid-transit times (esl-tess) against the catalogues' times of the same transits (Ivshina & Winn 2022,
// Wang et al. 2024), as public/timing/ holds them (node tools/timing/build_timing.mjs first). A transit is the same
// when the two times are within 30 min. Prints, per catalogue: matched transits and planets, ours − theirs (median,
// weighted mean), the pull (Δ / √(σ₁² + σ₂²)): robust spread and the share beyond 5, the ratio of the errors, and the
// planets whose pulls are off.
//   node tools/tess/compare_times.mjs [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { TIMING_SOURCES } from '../../src/core/timesources.js';

const DIR0 = fileURLToPath(new URL('../../public/timing/', import.meta.url));
const med = (a) => { const b = [...a].sort((x, y) => x - y), n = b.length; return n ? (n % 2 ? b[n >> 1] : (b[n / 2 - 1] + b[n / 2]) / 2) : NaN; };

/** Ours against each catalogue: { [catalogue id]: { transits, planets, median_dt_min, wmean_dt_min, ... } }. */
export function compareTimes(dir = DIR0, cats = ['ivshina2022', 'wang2024']) {
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')), shards = new Map();
  const shard = (i) => { if (!shards.has(i)) shards.set(i, JSON.parse(readFileSync(join(dir, `s${i}.json`), 'utf8'))); return shards.get(i); };
  const ix = Object.fromEntries(TIMING_SOURCES.map((s, i) => [s.id, i])), out = {};
  for (const cat of cats) {
    const pairs = [], byPlanet = new Map();
    for (const [name, , s] of index.planets) {
      const list = shard(s).planets[name]; if (!list) continue;
      const ours = list.filter((x) => x[0] === ix['esl-tess']), theirs = list.filter((x) => x[0] === ix[cat]);
      if (!ours.length || !theirs.length) continue;
      for (const a of ours) {
        let best = null; for (const b of theirs) if (Math.abs(b[1] - a[1]) < 30 / 1440 && (!best || Math.abs(b[1] - a[1]) < Math.abs(best[1] - a[1]))) best = b;
        if (!best) continue;
        const d = (a[1] - best[1]) * 1440, sg = Math.hypot(a[2], best[2]) * 1440, p = { name, d, pull: d / sg, eo: a[2] * 1440, et: best[2] * 1440 };
        pairs.push(p); if (!byPlanet.has(name)) byPlanet.set(name, []); byPlanet.get(name).push(p);
      }
    }
    if (!pairs.length) { out[cat] = { transits: 0, planets: 0 }; continue; }
    const pulls = pairs.map((p) => p.pull), mad = 1.4826 * med(pulls.map((x) => Math.abs(x - med(pulls))));
    let w = 0, wd = 0; for (const p of pairs) { const x = 1 / (p.eo ** 2 + p.et ** 2); w += x; wd += x * p.d; }
    const off = [...byPlanet].map(([name, ps]) => ({ name, n: ps.length, mean: ps.reduce((a, p) => a + p.pull, 0) / ps.length })).filter((x) => Math.abs(x.mean) * Math.sqrt(x.n) > 5).sort((a, b) => Math.abs(b.mean) * Math.sqrt(b.n) - Math.abs(a.mean) * Math.sqrt(a.n));
    out[cat] = { transits: pairs.length, planets: byPlanet.size, median_dt_min: med(pairs.map((p) => p.d)), wmean_dt_min: wd / w, wmean_err_min: 1 / Math.sqrt(w),
      median_abs_dt_min: med(pairs.map((p) => Math.abs(p.d))), pull_robust_sd: mad, pull_beyond5: pulls.filter((x) => Math.abs(x) > 5).length,
      err_ratio_ours_theirs: med(pairs.map((p) => p.eo / p.et)), median_err_ours: med(pairs.map((p) => p.eo)), median_err_theirs: med(pairs.map((p) => p.et)), planets_offset: off };
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = compareTimes();
  for (const [cat, r] of Object.entries(out)) {
    if (!r.transits) { console.log(`${cat}: no transit in common`); continue; }
    console.log(`${cat}: ${r.transits} transits on ${r.planets} planets; ours − theirs median ${r.median_dt_min.toFixed(3)} min, weighted mean ${r.wmean_dt_min.toFixed(3)} ± ${r.wmean_err_min.toFixed(3)}, median |Δ| ${r.median_abs_dt_min.toFixed(2)} min; ` +
      `pull robust sd ${r.pull_robust_sd.toFixed(2)}, ${r.pull_beyond5} beyond 5σ (${(100 * r.pull_beyond5 / r.transits).toFixed(2)}%); errors ours ${r.median_err_ours.toFixed(2)} min, theirs ${r.median_err_theirs.toFixed(2)} (median ratio ${r.err_ratio_ours_theirs.toFixed(2)})`);
    if (r.planets_offset.length) console.log(`  planets offset (|mean pull|·√n > 5): ${r.planets_offset.length}: ${r.planets_offset.slice(0, 10).map((x) => `${x.name} ${x.mean.toFixed(1)}σ×${x.n}`).join(', ')}`);
  }
  const j = process.argv.indexOf('--json'); if (j > 0) writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 1));
}
