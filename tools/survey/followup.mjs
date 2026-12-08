// Follow-up of every star whose planet the timing stage flagged (excess scatter, a periodic term, a period change):
// tools/survey/residual.mjs (the known transits subtracted at their measured times, the rest searched step by step)
// and tools/survey/dynamics.mjs (do the catalogue's planets explain the timing; could a planet at each dip stay), one
// star after another. Resumable: a star with data-src/survey/residual/<tic>.json is skipped unless --redo.
//
//   node tools/survey/followup.mjs [--planets-only] [--tois-only] [--limit N] [--redo] [--no-dynamics]
//
// What it writes are candidates to look at, not detections (see residual.mjs).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const out = join(REPO, 'data-src/survey'), flagged = new Map();
// timing.csv: planet, host, tic, candidate_of_tess, ..., flags (last column)
for (const l of readFileSync(join(out, 'timing.csv'), 'utf8').split('\n').slice(1)) {
  const m = l.match(/^"([^"]*)","([^"]*)",(\d+),(\d),.*,"([^"]*)"$/); if (!m || !m[5]) continue;
  if ((has('--planets-only') && m[4] === '1') || (has('--tois-only') && m[4] === '0')) continue;
  if (!flagged.has(m[3])) flagged.set(m[3], { host: m[2], planets: [] }); flagged.get(m[3]).planets.push(`${m[1]} (${m[5]})`);
}
const tics = [...flagged.keys()].slice(0, +arg('--limit', 1e9)); let done = 0, failed = 0;
console.log(`${tics.length} stars with a flagged planet`);
for (const [k, tic] of tics.entries()) {
  const s = flagged.get(tic), f = join(out, 'residual', `${tic}.json`);
  if (existsSync(f) && !has('--redo')) { console.log(`${k + 1}/${tics.length} ${s.host}: done before`); continue; }
  const t0 = Date.now(), run = (tool, extra = []) => spawnSync(process.execPath, [join(REPO, 'tools/survey', tool), '--tic', tic, ...extra], { cwd: REPO, encoding: 'utf8', timeout: 3600e3, maxBuffer: 1 << 26 });
  const r = run('residual.mjs');
  if (r.status !== 0) { failed++; console.log(`${k + 1}/${tics.length} ${s.host} (TIC ${tic}): residual failed: ${(r.stderr || r.error || '').toString().split('\n').filter(Boolean).slice(-1)[0] || 'no message'}`); continue; }
  let dyn = 'skipped';
  if (!has('--no-dynamics')) { const d = run('dynamics.mjs'); dyn = d.status === 0 ? 'ok' : `failed: ${(d.stderr || '').split('\n').filter(Boolean).slice(-1)[0] || 'no message'}`; }
  const R = JSON.parse(readFileSync(f, 'utf8')), c = R.peaks.filter((p) => p.flag === 'candidate'), th = R.peaks.filter((p) => p.flag === 'threshold');
  done++; console.log(`${k + 1}/${tics.length} ${s.host} (TIC ${tic}; ${s.planets.join('; ')}): ${th.length} above the threshold${th.length ? ` (${th.map((p) => `${p.per.toFixed(3)} d SNR ${p.snr.toFixed(1)}`).join(', ')})` : ''}, ${c.length} flagged, ${c.filter((p) => p.repeats).length} repeat${c.filter((p) => p.repeats).length ? ` (${c.filter((p) => p.repeats).map((p) => `${p.per.toFixed(3)} d`).join(', ')})` : ''}; floor SNR ${R.floor_snr.toFixed(1)}; dynamics ${dyn}; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
console.log(`${done} followed up, ${failed} failed`);
