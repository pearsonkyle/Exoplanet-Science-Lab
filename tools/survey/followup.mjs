// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Follow-up of every star whose planet the timing stage flagged (excess scatter, a periodic term, a period change):
// tools/survey/residual.mjs (the known transits subtracted at their measured times, the rest searched step by step)
// and tools/survey/dynamics.mjs (do the catalogue's planets explain the timing; could a planet at each dip stay), one
// star after another. Resumable: a star with data-src/survey/residual/<tic>.json is skipped unless --redo.
//
//   node tools/survey/followup.mjs [--planets-only] [--tois-only] [--limit N] [--redo] [--no-dynamics]
//                                  [--all] [--threads N] [--drop-lc]
//
// --all: every host with a timing product, not only the flagged ones, so that every system page can show the
// periodogram with its known planets subtracted beside the one as observed: the flagged stars first, then the stars
// the search stage has done, then the rest; the dynamics run for the flagged stars only. --threads N stars at a time.
// --drop-lc deletes the light curves a star's run downloaded (those already in data-src/tess/lc stay): the raw
// photometry stays at MAST.
//
// What it writes are candidates to look at, not detections (see residual.mjs).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shapeSetAside } from '../../src/core/survey.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const out = join(REPO, 'data-src/survey'), flagged = new Map(), every = new Map();
// timing.csv: planet, host, tic, candidate_of_tess, ..., flags (last column)
for (const l of readFileSync(join(out, 'timing.csv'), 'utf8').split('\n').slice(1)) {
  const m = l.match(/^"([^"]*)","([^"]*)",(\d+),(\d),.*,"([^"]*)"$/); if (!m) continue;
  if ((has('--planets-only') && m[4] === '1') || (has('--tois-only') && m[4] === '0')) continue;
  if (!every.has(m[3])) every.set(m[3], { host: m[2], planets: [] }); every.get(m[3]).planets.push(m[5] ? `${m[1]} (${m[5]})` : m[1]);
  if (!m[5]) continue;
  if (!flagged.has(m[3])) flagged.set(m[3], { host: m[2], planets: [] }); flagged.get(m[3]).planets.push(`${m[1]} (${m[5]})`);
}
const searched = (tic) => existsSync(join(out, 'search', `${tic}.json`));
const order = has('--all') ? [...flagged.keys(), ...[...every.keys()].filter((t) => !flagged.has(t) && searched(t)), ...[...every.keys()].filter((t) => !flagged.has(t) && !searched(t))] : [...flagged.keys()];
const tics = order.slice(0, +arg('--limit', 1e9)), threads = Math.max(1, +arg('--threads', 1)); let done = 0, failed = 0, next = 0;
console.log(has('--all') ? `${tics.length} stars (${flagged.size} with a flagged planet first), ${threads} at a time` : `${tics.length} stars with a flagged planet`);
const run = (tool, tic, extra = []) => new Promise((res) => {
  const c = spawn(process.execPath, [join(REPO, 'tools/survey', tool), '--tic', tic, ...extra], { cwd: REPO, stdio: ['ignore', 'ignore', 'pipe'] }); let err = '';
  const kill = setTimeout(() => c.kill(), 3600e3); c.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  c.on('close', (status) => { clearTimeout(kill); res({ status, stderr: err }); }); c.on('error', (e) => { clearTimeout(kill); res({ status: 1, stderr: String(e) }); });
});
async function one(k, tic) {
  const s = every.get(tic), f = join(out, 'residual', `${tic}.json`), lcDir = join(REPO, 'data-src/tess/lc', tic), hadLc = existsSync(lcDir);
  if (existsSync(f) && !has('--redo')) { console.log(`${k + 1}/${tics.length} ${s.host}: done before`); return; }
  const t0 = Date.now(), r = await run('residual.mjs', tic);
  if (has('--drop-lc') && !hadLc) rmSync(lcDir, { recursive: true, force: true });
  if (r.status !== 0) { failed++; console.log(`${k + 1}/${tics.length} ${s.host} (TIC ${tic}): residual failed: ${(r.stderr || '').toString().split('\n').filter(Boolean).slice(-1)[0] || 'no message'}`); return; }
  let dyn = 'skipped';
  if (!has('--no-dynamics') && flagged.has(tic)) { const d = await run('dynamics.mjs', tic); dyn = d.status === 0 ? 'ok' : `failed: ${(d.stderr || '').split('\n').filter(Boolean).slice(-1)[0] || 'no message'}`; }
  const R = JSON.parse(readFileSync(f, 'utf8')), dips = R.peaks.filter((p) => !shapeSetAside(p, R)), c = dips.filter((p) => p.flag === 'candidate'), th = dips.filter((p) => p.flag === 'threshold');
  done++; console.log(`${k + 1}/${tics.length} ${s.host} (TIC ${tic}; ${s.planets.join('; ')}): ${th.length} above the threshold${th.length ? ` (${th.map((p) => `${p.per.toFixed(3)} d SNR ${p.snr.toFixed(1)}`).join(', ')})` : ''}, ${c.length} flagged; floor SNR ${R.floor_snr.toFixed(1)}; dynamics ${dyn}; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
await Promise.all(Array.from({ length: threads }, async () => { while (next < tics.length) { const k = next++; try { await one(k, tics[k]); } catch (e) { failed++; console.log(`${k + 1}/${tics.length} TIC ${tics[k]}: ${e.message}`); } } }));
console.log(`${done} followed up, ${failed} failed`);
