// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL survey as one table: a row per planet from every host's record.
//
//   node tools/survey/catalogue.mjs [--store data-src/systems]
//
// Reads <store>/<host>/system.json (tools/survey/system.mjs, packed by systems.mjs) and writes <store>/catalogue.csv,
// <store>/catalogue.json (the same rows with the columns' units and meanings) and <store>/CATALOGUE.md (the columns).
// Rows and columns: src/core/surveycatalogue.js. Nothing is fitted here. A flag is a candidate, never a detection.
import { attributionMarkdown } from './attribution.mjs';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGUE_COLUMNS, catalogueRows, catalogueCsv, catalogueReadme } from '../../src/core/surveycatalogue.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const STORE = arg('--store', join(REPO, 'data-src/systems')), rows = [], versions = {}; let hosts = 0;
for (const d of existsSync(STORE) ? readdirSync(STORE).sort() : []) {
  let S; try { S = JSON.parse(readFileSync(join(STORE, d, 'system.json'), 'utf8')); } catch { continue; }
  hosts++; versions[S.version || '?'] = (versions[S.version || '?'] || 0) + 1;
  for (const r of catalogueRows(S)) rows.push(r);
}
const built = new Date().toISOString().slice(0, 10), n = (f) => rows.filter(f).length;
const counts = { hosts, planets: rows.length, candidates: n((r) => r.candidate), with_ephemeris: n((r) => r.period !== null), from_times: n((r) => r.ephemeris_from && /times/.test(r.ephemeris_from)), with_fit: n((r) => r.rprs !== null), with_star: n((r) => r.star_radius !== null),
  velocities_fitted: n((r) => r.rv_status === 'ok'), mass_measured: n((r) => r.mass !== null), mass_upper_limit: n((r) => r.rv_status === 'ok' && r.mass === null), with_baseline: n((r) => r.dpdt !== null), timing_flagged: n((r) => r.timing_flags), baseline_flagged: n((r) => r.baseline_flags) };
writeFileSync(join(STORE, 'catalogue.csv'), catalogueCsv(rows));
writeFileSync(join(STORE, 'catalogue.json'), JSON.stringify({ format: 'esl-survey-catalogue', built, versions, counts, columns: CATALOGUE_COLUMNS.map(([key, unit, meaning]) => ({ key, unit, meaning })), rows: rows.map((r) => CATALOGUE_COLUMNS.map(([k]) => r[k] ?? null)) }));
writeFileSync(join(STORE, 'CATALOGUE.md'), `# ESL survey catalogue\n\nBuilt ${built} by \`tools/survey/catalogue.mjs\`: ${rows.length} planets and candidates of ${hosts} hosts, one row each in \`catalogue.csv\` (\`catalogue.json\`: the same rows with these columns). Every number is copied from the host's own record, \`<host>/system.json\`, where the fit's warnings and the full results are. Intervals are the 16th and 84th percentiles. A flag is a candidate to look at, never a detection; a row with \`candidate\` 1 is a TESS Object of Interest, not a confirmed planet. Hosts built by different versions of the tools: ${Object.entries(versions).map(([k, v]) => `${k} ${v}`).join(', ')}.\n\n${catalogueReadme()}\n\n${attributionMarkdown()}`);
console.log(`${rows.length} rows of ${hosts} hosts in ${join(STORE, 'catalogue.csv')}`); console.log(counts, versions);
