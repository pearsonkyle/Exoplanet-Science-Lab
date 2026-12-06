// The monthly refresh of the archive copies: fetch what is new from each archive (within a time budget), rebuild the
// calibrated bundles in public/rv/, test them, and write data-src/MANIFEST.json (what is in the copy, from when).
// Run by .github/workflows/archives.yml with data-src/ checked out from the data repository (Git LFS); runs the same
// way on a laptop:
//
//   node tools/rv/refresh.mjs [--hours 5.2] [--dace-hours 3.5] [--python python3] [--skip dace,gaia]
//
// Order: NASA archive and CARMENES (minutes), Gaia DR4 epochs (only stars not yet asked; static release), DACE
// (tools/dace/clone_dace.py update: a new index, targets with new public frames, then the oldest, until its budget),
// then every builder with Gaia DR3 proper motions for new stars, then test/rvbundle.test.mjs. A step that fails is
// reported and the others still run; the exit code is 1 if any failed, so the workflow does not publish a bad copy.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const hours = Number(arg('--hours', 5.2)), daceHours = Number(arg('--dace-hours', 3.5)), py = arg('--python', 'python3'), skip = new Set(arg('--skip', '').split(',').filter(Boolean));
const t0 = Date.now(), left = () => hours * 60 - (Date.now() - t0) / 60e3, log = [], failed = [];

function run(name, cmd, args, { minutes = 60 } = {}) {
  const t = Date.now(); console.log(`\n== ${name}: ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: REPO, stdio: 'inherit', timeout: Math.max(1, minutes) * 60e3 });
  const ok = r.status === 0, m = ((Date.now() - t) / 60e3).toFixed(1);
  log.push({ step: name, ok, minutes: Number(m), ...(ok ? {} : { status: r.status, signal: r.signal || null }) });
  if (!ok) { failed.push(name); console.log(`!! ${name} failed (${r.signal || 'exit ' + r.status}) after ${m} min`); }
  return ok;
}
const builder = (id, dir) => {   // build, give new stars their Gaia proper motions, build again
  if (!run(`build ${id}`, 'node', [`tools/rv/build_${id}.mjs`], { minutes: 20 })) return;
  if (run(`proper motions ${id}`, py, ['-I', 'tools/rv/gaia_pm.py', `data-src/${dir}/stars.csv`, `data-src/${dir}/gaia.csv`], { minutes: 40 })) run(`build ${id} (with motions)`, 'node', [`tools/rv/build_${id}.mjs`], { minutes: 20 });
};

if (!skip.has('nea') || !skip.has('carmenes')) run('fetch NASA archive and CARMENES', 'node', ['tools/rv/fetch.mjs', 'all', '--max-minutes', '45'], { minutes: 60 });
if (!skip.has('nea')) { run('star positions (Sesame)', py, ['-I', 'tools/rv/nea_positions.py'], { minutes: 30 }); builder('nea', 'nea-rv'); }
if (!skip.has('carmenes')) builder('carmenes', 'carmenes');
if (!skip.has('gaia')) {
  run('fetch Gaia DR4 epochs', 'node', ['tools/rv/build_gaia.mjs', 'fetch', '--max-minutes', String(Math.max(5, Math.min(60, Math.round(left() - daceHours * 60 - 40))))], { minutes: 70 });
  if (existsSync(join(SRC, 'gaia-rv', 'ids.csv'))) run('build gaia', 'node', ['tools/rv/build_gaia.mjs'], { minutes: 20 });
}
if (!skip.has('dace')) {
  const h = Math.max(0.1, Math.min(daceHours, left() / 60 - 0.6));
  if (run('DACE update', py, ['-I', 'tools/dace/clone_dace.py', 'update', '--max-hours', h.toFixed(2)], { minutes: h * 60 + 40 })) builder('dace', 'dace');
}
run('test the bundles', 'node', ['test/rvbundle.test.mjs'], { minutes: 30 });

// what the copy holds: per archive the number of raw files, and per bundle what index.json says
const count = (d) => (existsSync(d) ? readdirSync(d).length : 0), bundles = {};
for (const id of existsSync(join(REPO, 'public/rv')) ? readdirSync(join(REPO, 'public/rv')) : []) {
  const f = join(REPO, 'public/rv', id, 'index.json'); if (!existsSync(f)) continue;
  const j = JSON.parse(readFileSync(f, 'utf8')), shards = readdirSync(join(REPO, 'public/rv', id)).filter((x) => /^s\d+\.json$/.test(x));
  bundles[id] = { built: j.built, stars: j.stars.length, points: j.stars.reduce((a, s) => a + s[4], 0), bytes: shards.reduce((a, x) => a + statSync(join(REPO, 'public/rv', id, x)).size, 0) };
}
const manifest = { refreshed: new Date().toISOString(), steps: log, failed, raw: { nea_tables: count(join(SRC, 'nea-rv/tbl')), carmenes_files: count(join(SRC, 'carmenes/csv')), gaia_epoch_files: count(join(SRC, 'gaia-rv/epoch')), dace_targets: count(join(SRC, 'dace/targets')) }, bundles };
if (existsSync(SRC)) writeFileSync(join(SRC, 'MANIFEST.json'), JSON.stringify(manifest, null, 1) + '\n');
console.log('\n' + JSON.stringify(manifest, null, 1));
process.exit(failed.length ? 1 : 0);
