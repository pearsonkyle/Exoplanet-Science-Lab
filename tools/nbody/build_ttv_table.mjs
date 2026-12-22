// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The TTV look-up table (src/core/ttvtable.js): an inner planet with an outer companion on a grid of period ratio and
// companion mass ratio, the inner planet's O - C reduced to two sinusoids in every cell. Writes
// public/nbody/ttv_table.eslt and prints what the grid covers of the known transiting planets.
//
//   node tools/nbody/build_ttv_table.mjs [--threads 4] [--ratio 1.2,2.5,651/2.5,4.2,426] [--qout 5e-7,7.2e-3,51]
//                                        [--qin 3e-6,3e-5,3e-4,3e-3] [--orbits 400] [--out public/nbody/ttv_table.eslt]
//
// Ranges. The simulations are in mass ratios and in units of the inner period, so the star's mass and the period
// only set which cells a system reads. The companion's mass ratio runs from 0.25 Earth masses around the heaviest
// hosts of short-period transiting planets to 1.5 Jupiter masses around the lightest (the 2nd and 98th percentiles
// of the hosts' masses in the NASA archive snapshot, printed below); the period ratio from 1.2 to 2.5.
// The inner planet's mass ratio takes four values across the sample's 2nd to 98th percentiles.
// About 45 ms a cell: the default 66,504 cells take a quarter of an hour on four threads.
//
// --inner: the table of INNER companions, public/nbody/ttv_table_inner.eslt (header companion: 'inner'). The planet
// whose transits are timed is the outer body; ratio = P_companion / P_transiting < 1, the companion's mass ratio on
// the same 51 values, the transiting planet's on the same four. Times stay in units of the transiting planet's
// period and --orbits (400) counts ITS orbits, so every cell holds 401 of its transits; the step is a 20th of the
// companion's (shorter) period.
//   node tools/nbody/build_ttv_table.mjs --inner --threads 8
// The grid (TTV_INNER_GRID): 0.238 to 0.834, the outer table's 1.2 to 4.2 inverted; steps of 0.0005 from 0.44 to
// 0.70 and of 0.001 outside: 857 ratios, 174,828 cells. Why: a step of 0.0005 at 1:2 is the outer table's 0.002 at
// 2:1 (d(1/r) = dr / r²), and the same fine step runs through 3:5 (0.6) and 2:3 (0.667), where the first-order
// terms are as narrow; below 0.44 (1:3, 2:5, 1:4) and above 0.70 (3:4, 4:5, where heavy pairs do not stay) the
// variations change more slowly with the ratio or the cells are empty. Cost, measured before choosing: 40 to 60 ms
// a cell on a free core whatever the ratio (the companion's shorter period costs steps, its transits cost little),
// which left room for the fine step everywhere it matters. The build of 2026-12-09: 1144 s on 8 threads (other jobs
// running), 150,724 cells with a result, 24,104 where the pair does not stay, none failed; 2.63 MB.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { buildTtvTable, ttvAxes, encodeTtvTable, readTtvTable, stackTtvTables, ttvSubTable } from '../../src/core/ttvtable.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const nums = (k, d) => (arg(k) ? arg(k).split(',').map(Number) : d), segs = (k) => (arg(k) ? arg(k).split('/').map((x) => x.split(',').map(Number)) : undefined);
const INNER = process.argv.includes('--inner');
const spec = { ...(INNER ? { companion: 'inner' } : {}), ratio: segs('--ratio'), qOut: nums('--qout', undefined), qIn: nums('--qin', undefined), orbits: +arg('--orbits', 400), eOut: +arg('--ecc', 0), omegaOut: +arg('--omega', 90) };

// --stack a.eslt,b.eslt,... [--circular public/nbody/ttv_table.eslt]: tables of single eccentricities (--ecc) joined along an eccentricity axis, the circular
// table thinned to their grid as the layer e = 0
if (arg('--stack')) {
  const rd = (f) => readTtvTable(new Uint8Array(readFileSync(resolve(REPO, f)))), parts = arg('--stack').split(',').map(rd).sort((a, b) => a.omegaOut - b.omegaOut || a.eOut - b.eOut), base = arg('--circular') ? { ...ttvSubTable(rd(arg('--circular')), parts[0].axes), eOut: 0, omegaOut: parts[0].omegaOut } : null;
  const T = stackTtvTables(base ? [base, ...parts] : parts), out = resolve(REPO, arg('--out', 'public/nbody/ttv_table_ecc.eslt')), oms = T.axes.omegaOut || [null], n = T.status.length / (T.axes.eOut.length * oms.length);
  oms.forEach((o, j) => T.axes.eOut.forEach((e, i) => { const k = j * T.axes.eOut.length + i, s = T.status.subarray(k * n, (k + 1) * n); console.log(`${o === null ? '' : `ω = ${o}°, `}e = ${e}: ${n} cells, ${s.reduce((a, v) => a + (v === 0), 0)} with a result, ${s.reduce((a, v) => a + (v === 1), 0)} where the pair does not stay, ${s.reduce((a, v) => a + (v > 1), 0)} failed`); }));
  const bytes = encodeTtvTable(T, { built: new Date().toISOString().slice(0, 10), units: 'times in units of the inner planet\'s period, masses as fractions of the star\'s; periods of the terms in transits (epochs); eOut: the companion\'s eccentricity' });
  writeFileSync(out, bytes); console.log(`wrote ${out} (${(bytes.length / 1e6).toFixed(2)} MB)`); process.exit(0);
}

// a worker: rows [from, to) of the ratio axis, written as JSON to the file --part (a pipe would be cut at 64 KB when the process exits)
if (arg('--rows')) {
  const [from, to] = arg('--rows').split(',').map(Number), T = buildTtvTable(spec, { from, to });
  writeFileSync(arg('--part'), JSON.stringify({ status: Array.from(T.status), data: Object.fromEntries(T.fields.map((f) => [f, Array.from(T.data[f], (v) => (Number.isFinite(v) ? v : null))])) }));
  process.exit(0);
}

// ---- the sample the ranges are chosen for: transiting planets with periods under 30 d ------------------------------------
const cat = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), col = (n) => cat.columns.findIndex((c) => c[0] === n), val = (r, n) => { const v = r[col(n)]; return Array.isArray(v) ? v[0] : v; };
const rows = cat.rows.filter((r) => val(r, 'tran_flag') === 1 && val(r, 'pl_orbper') > 0 && val(r, 'pl_orbper') < 30 && val(r, 'st_mass') > 0);
const pct = (v, p) => { const s = v.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const ms = rows.map((r) => val(r, 'st_mass')), ps = rows.map((r) => val(r, 'pl_orbper')), mp = rows.map((r) => val(r, 'pl_bmassj')).filter((v) => v > 0), qi = rows.filter((r) => val(r, 'pl_bmassj') > 0).map((r) => val(r, 'pl_bmassj') / (val(r, 'st_mass') * 1047.5655));
const MJ = 1047.5655, ME = MJ * 317.828, sample = { planets: rows.length, mstar: [2, 50, 98].map((p) => pct(ms, p)), period: [2, 50, 98].map((p) => pct(ps, p)), q_in: [2, 50, 98].map((p) => +pct(qi, p).toPrecision(3)), with_mass: mp.length };
console.log(`${rows.length} transiting planets with P < 30 d (NASA archive snapshot ${cat.date}): M★ ${sample.mstar.join(' / ')} M☉, P ${sample.period.map((v) => v.toFixed(2)).join(' / ')} d, m/M★ ${sample.q_in.join(' / ')} (2nd / 50th / 98th percentiles; ${mp.length} with a mass)`);
const ax = ttvAxes(spec), need = [0.25 / ME / sample.mstar[2], 1.5 / MJ / sample.mstar[0]];
console.log(`companion mass ratio needed for 0.25 M⊕ around ${sample.mstar[2]} M☉ to 1.5 MJ around ${sample.mstar[0]} M☉: ${need[0].toExponential(2)} to ${need[1].toExponential(2)}; the grid: ${ax.qOut[0].toExponential(2)} to ${ax.qOut.at(-1).toExponential(2)} in ${ax.qOut.length} steps (factor ${(ax.qOut[1] / ax.qOut[0]).toFixed(3)}), ratio ${ax.ratio[0]} to ${ax.ratio.at(-1)} in ${ax.ratio.length} steps (${(ax.ratio[1] - ax.ratio[0]).toFixed(4)} at the start, ${(ax.ratio.at(-1) - ax.ratio.at(-2)).toFixed(4)} at the end), q_in ${ax.qIn.join(', ')}: ${ax.ratio.length * ax.qOut.length * ax.qIn.length} cells`);

// ---- the grid, in worker processes ---------------------------------------------------------------------------------------
const threads = +arg('--threads', 4), nR = ax.ratio.length, t0 = Date.now(), pass = process.argv.slice(2).filter((a, i, all) => !['--threads', '--out'].includes(a) && !['--threads', '--out'].includes(all[i - 1]));
const parts = await Promise.all(Array.from({ length: threads }, (_, k) => new Promise((ok, no) => {
  const from = Math.floor((k * nR) / threads), to = Math.floor(((k + 1) * nR) / threads), part = join(tmpdir(), `esl_ttv_${process.pid}_${k}.json`), p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...pass, '--rows', `${from},${to}`, '--part', part], { stdio: ['ignore', 'inherit', 'inherit'] });
  p.on('close', (c) => { if (c !== 0) return no(new Error(`worker ${k} ended with ${c}`)); const J = JSON.parse(readFileSync(part, 'utf8')); rmSync(part); ok({ from, to, ...J }); });
})));
const T = buildTtvTable(spec, { from: 0, to: 0 }), nQ = ax.qOut.length, nI = ax.qIn.length;
for (const P of parts) for (let i = 0; i < nI; i++) for (let r = P.from; r < P.to; r++) for (let q = 0; q < nQ; q++) { const k = (i * nR + r) * nQ + q; T.status[k] = P.status[k]; for (const f of T.fields) T.data[f][k] = P.data[f][k] ?? NaN; }
const count = (s) => T.status.reduce((a, v) => a + (v === s), 0), secs = (Date.now() - t0) / 1000;
console.log(`${T.status.length} cells in ${secs.toFixed(0)} s on ${threads} threads: ${count(0)} with a result, ${count(1)} where the pair does not stay (close encounter or lost transits), ${count(2)} failed`);
const out = resolve(REPO, arg('--out', INNER ? 'public/nbody/ttv_table_inner.eslt' : 'public/nbody/ttv_table.eslt')); mkdirSync(dirname(out), { recursive: true });
const bytes = encodeTtvTable(T, { built: new Date().toISOString().slice(0, 10), sample, units: INNER ? 'an inner companion: ratio = P_companion / P_transiting (< 1), qOut = the companion\'s mass / the star\'s, qIn = the transiting (outer) planet\'s; times in units of the transiting planet\'s period; periods of the terms in its transits (epochs)' : 'times in units of the inner planet\'s period, masses as fractions of the star\'s; periods of the terms in transits (epochs)' });
writeFileSync(out, bytes); console.log(`wrote ${out} (${(bytes.length / 1e6).toFixed(2)} MB)`);
