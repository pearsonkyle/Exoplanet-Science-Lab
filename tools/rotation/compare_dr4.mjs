// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Our period against Gaia DR4's best_rotation_period on the planet hosts where DR4 is most confident (several valid
// segments, lowest FAP): the same epochs, two methods. Reads the epochs from the bulk repository (about 5 s a star) and
// writes tools/rotation/compare_dr4.json, which docs/guide/validation.md "Stellar rotation" quotes.
//   node tools/rotation/compare_dr4.mjs [--n 40]
import { readFileSync, writeFileSync } from 'node:fs';
import { readEpochPhotometry, cleanEpochs, rotationPeriod } from '../../src/core/rotation.js';
const root = new URL('../../', import.meta.url), N = Number(process.argv[process.argv.indexOf('--n') + 1]) || 40;
const index = JSON.parse(readFileSync(new URL('public/rotation/epoch_files.json', root))), hosts = JSON.parse(readFileSync(new URL('public/rotation/hosts.json', root)));
const pick = hosts.rows.filter((r) => r[3] && r[3].best_rotation_period > 0.3 && r[3].best_rotation_period < 50 && r[3].num_valid_segments >= 3).sort((a, b) => a[3].best_rotation_period_fap - b[3].best_rotation_period_fap).slice(0, N);
const out = [];
for (const [host, dr3, dr4, rot] of pick) {
  try {
    const L = cleanEpochs((await readEpochPhotometry(dr4, { index })).rows), r = rotationPeriod(L), P = rot.best_rotation_period;
    const rel = r.period / P, match = Math.abs(rel - 1) < 0.05 ? 'same' : Math.abs(rel - 2) < 0.1 ? 'double' : Math.abs(rel - 0.5) < 0.025 ? 'half' : r.peaks.some((p) => Math.abs(p.period / P - 1) < 0.05) ? 'in top 5' : 'other';
    out.push({ host, dr4, dr4_period: P, dr4_error: rot.best_rotation_period_error, dr4_fap: rot.best_rotation_period_fap, dr4_valid_segments: rot.num_valid_segments, ours: r.period, ours_fap: r.fap, n: r.n, match });
    console.log(host.padEnd(16), P.toFixed(3), r.period.toFixed(3), match);
  } catch (e) { console.log(host, 'failed:', e.message); }
}
const count = (m) => out.filter((o) => o.match === m).length;
writeFileSync(new URL('tools/rotation/compare_dr4.json', root), JSON.stringify({ built: new Date().toISOString().slice(0, 10), rule: 'DR4 rows with 0.3 < P < 50 d and at least 3 valid segments, lowest FAP first', n: out.length, same: count('same'), double: count('double'), half: count('half'), top5: count('in top 5'), other: count('other'), stars: out }, null, 1));
console.log(`same ${count('same')}, double ${count('double')}, half ${count('half')}, in top 5 ${count('in top 5')}, other ${count('other')} of ${out.length}`);
