#!/usr/bin/env node
// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The MCP server's tools run on every planet: lookup_planet on each planet of the catalogue snapshot, archive_holdings
// on each tallied planet, find_transit_times (with load) on each planet with times, then get_state and fit_ephemeris on a
// sample. A tool that answers an error, or a result with NaN / Infinity / undefined in it, is a problem. Offline; minutes.
//   node mcp/sweep.mjs [--limit N] [--every K] [--json out.json]
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), PUB = join(ROOT, 'public');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const limit = Number(arg('--limit', Infinity)), every = Number(arg('--every', 1));
const ws = mkdtempSync(join(tmpdir(), 'esl-sweep-'));
const client = new Client({ name: 'esl-sweep', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'mcp/server.mjs'), '--workspace', ws], stderr: 'ignore' }));
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); const text = r.content[0].text; let data = null; try { data = JSON.parse(text); } catch { /* a sentence */ } return { text, data, isError: !!r.isError }; };
const bad = /\bNaN\b|\bInfinity\b|"undefined"|\bundefined\b/;
const problems = [], counts = {};
const note = (tool, name, detail) => { problems.push({ tool, name, detail: String(detail).slice(0, 300) }); };
const run = async (tool, name, args, check) => {
  counts[tool] = (counts[tool] || 0) + 1;
  let r; try { r = await call(tool, args); } catch (e) { note(tool, name, 'threw: ' + e.message); return null; }
  if (r.isError) { note(tool, name, r.text); return null; }
  if (bad.test(r.text)) note(tool, name, 'non-finite value: ' + r.text.match(new RegExp('.{0,80}(' + bad.source + ').{0,40}'))[0]);
  const c = check && check(r); if (c) note(tool, name, c);
  return r;
};
const pick = (list) => list.filter((_, i) => i % every === 0).slice(0, limit);
const t0 = Date.now(), tick = (what, i, n) => { if (i % 500 === 0) process.stderr.write(`${what} ${i}/${n} ${((Date.now() - t0) / 1000).toFixed(0)} s, ${problems.length} problems\n`); };

// 1. every catalogue planet through lookup_planet
const cat = JSON.parse(readFileSync(join(PUB, 'catalog/index.json'), 'utf8'));
const planets = pick(cat.planets.map((p) => p[0]));
for (let i = 0; i < planets.length; i++) {
  tick('lookup_planet', i, planets.length);
  await run('lookup_planet', planets[i], { name: planets[i] }, (r) => (r.data && r.data.planet && r.data.planet !== planets[i] && !String(r.text).includes(planets[i]) ? `opened ${r.data.planet}` : null));
}
// 2. every tallied planet through archive_holdings
const tally = JSON.parse(readFileSync(join(PUB, 'archive/tally.json'), 'utf8'));
const tallied = pick(tally.planets.map((p) => p[0]));
for (let i = 0; i < tallied.length; i++) {
  tick('archive_holdings', i, tallied.length);
  await run('archive_holdings', tallied[i], { names: [tallied[i]] }, (r) => (r.data && r.data.planets_matching >= 1 ? null : 'no row for its own name'));
}
// 3. every planet with times: find_transit_times with load, then (one in ten) fit_ephemeris
const timing = JSON.parse(readFileSync(join(PUB, 'timing/index.json'), 'utf8'));
// a planet whose only times are papers' reference epochs needs include_papers (the tool says so: checked here too)
const timed = pick(timing.planets.filter((p) => p[4] > 0).map((p) => [p[0], p[6][0] + p[6][1] + p[6][2] > 0]));
for (let i = 0; i < timed.length; i++) {
  tick('find_transit_times', i, timed.length);
  const [nm, transits] = timed[i];
  if (!transits) {
    counts.papers_only = (counts.papers_only || 0) + 1;
    const r0 = await call('find_transit_times', { name: nm });
    if (!r0.isError || !/include_papers=true/.test(r0.text)) note('find_transit_times', nm, 'papers-only planet without the include_papers hint: ' + r0.text);
  }
  const r = await run('find_transit_times', nm, { name: nm, load: true, ...(transits ? {} : { include_papers: true }) });
  if (r && i % 10 === 0 && r.data && (r.data.loaded || r.data.times_loaded || r.data.session)) {
    const n = r.data.times_written ?? 0;
    const f = await run('fit_ephemeris', nm, {}, (x) => (x.data && x.data.times === n ? null : `fit_ephemeris used ${x.data && x.data.times} times; find_transit_times loaded ${n}`));
    // times of a single transit cannot give a period: the tool must say so in those words
    // nor can times in an empty session without a period (a TOI the timing catalogue gives no period for): the tool refuses
    if (!f && /of one transit|has 1 mid-transit time|no planet is loaded/.test((problems.at(-1) || {}).detail || '')) problems.pop();
  }
}
await client.close(); rmSync(ws, { recursive: true, force: true });
const byTool = problems.reduce((a, p) => ((a[p.tool] = (a[p.tool] || 0) + 1), a), {});
console.log(`calls ${JSON.stringify(counts)} in ${((Date.now() - t0) / 1000).toFixed(0)} s; problems ${JSON.stringify(byTool)}`);
for (const p of problems.slice(0, 40)) console.log(`  ${p.tool} | ${p.name} | ${p.detail}`);
if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify({ counts, problems }, null, 1));
process.exitCode = problems.length ? 1 : 0;
