// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The residual searches of packed hosts run again with the current rules, without MAST and without any other stage:
// for a change of the search itself (the shape checks of 2026-12-22: duration, variability, undersampled phases).
//
//   node tools/survey/recheck.mjs [--threads 3] [--hosts "A,B"] [--limit N] [--plan] [--all-searches]
//        [--store data-src/systems] [--work /tmp/esl-recheck] [--backup data-src/survey/recheck]
//   node tools/survey/recheck.mjs --summary       what the searches run again list, against what they listed before
//
// Which searches: those that list a dip (listedDips) and were made before the checks (no `rho_known` in the file), the
// shortest first; --all-searches takes every one made before them. So the command is resumable: a search done is not
// taken again. The packed light curve, times and shallow records are what system.mjs --from-pack reads.
//
// What is written: <mission>/residual.json, its figure, its entry in system.json, its section of report.md and the page
// file. Fits, times and the record's version stay: a host packed by an older version is still due in the batch's queue.
// The search as it was goes to <backup>/before/. A batch may be running: the host's lock (system.mjs) is held only
// for the write, and a host that is locked, or was packed again since this run read it, is left for the next run.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { availableParallelism, setPriority, tmpdir } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { listedDips } from '../../src/core/survey.js';
import { periodogramFigure } from './figures.mjs';
import { buildHostPage } from './hostpage.mjs';
import { residualRecord, residualReport, unpackHost } from './packed.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const STORE = arg('--store', join(REPO, 'data-src/systems')), WORK = arg('--work', '/tmp/esl-recheck'), BACK = arg('--backup', join(REPO, 'data-src/survey/recheck')), BEFORE = join(BACK, 'before');
const NAME = { tess: 'TESS', kepler: 'Kepler', k2: 'K2' }, MISSIONS = Object.keys(NAME), read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const replace = (f, s) => { writeFileSync(f + '.tmp', s); renameSync(f + '.tmp', f); };

if (has('--summary')) {
  const n = { searches: 0, before: 0, kept: 0, gone: 0, added: 0 }, why = {}, rows = [];
  for (const f of readdirSync(BEFORE).sort()) { const [, folder, m] = f.match(/^(.+)__(\w+)\.json\.gz$/), a = JSON.parse(gunzipSync(readFileSync(join(BEFORE, f)))), b = read(join(STORE, folder, m, 'residual.json')); if (!b || !('rho_known' in b)) continue;
    const A = listedDips(a).listed, B = listedDips(b).listed, near = (p, L) => L.filter((x) => Math.abs(x.per / p.per - 1) < 0.005).sort((x, y) => Math.abs(x.per - p.per) - Math.abs(y.per - p.per))[0];
    n.searches++; n.before += A.length;
    for (const p of A) { if (near(p, B)) { n.kept++; continue; } n.gone++; const now = near(p, b.peaks), k = now ? now.flag || 'below the listing rules' : 'not among the strongest dips now'; why[k] = (why[k] || 0) + 1; rows.push([folder, m, 'gone', p.per.toFixed(5), p.snr.toFixed(1), k]); }
    for (const p of B) if (!near(p, A)) { n.added++; rows.push([folder, m, 'new', p.per.toFixed(5), p.snr.toFixed(1), p.flag || '']); } }
  writeFileSync(join(BACK, 'changes.csv'), ['host,search,change,period_d,snr,read_as', ...rows.map((r) => r.join(','))].join('\n') + '\n');
  console.log(n, '\nno longer listed, read now as:', why, `\n${join(BACK, 'changes.csv')}`); process.exit(0);
}

// ---- what is due: { folder, m, cost (seconds the last run took, else from the light curve's size) } ----
const jobs = [], only = arg('--hosts') ? new Set(arg('--hosts').split(',').map((h) => h.trim().replace(/[^\w.-]+/g, '_'))) : null;
for (const folder of readdirSync(STORE).sort()) { if (folder.startsWith('_') || (only && !only.has(folder)) || !existsSync(join(STORE, folder, 'system.json'))) continue;
  const lf = join(STORE, '_log', folder + '.log'), log = existsSync(lf) ? readFileSync(lf, 'utf8') : '', size = (m) => { const f = join(STORE, folder, m, 'lightcurve.csv.gz'); return existsSync(f) ? statSync(f).size : 0; };
  for (const m of [...MISSIONS, 'combined']) { const r = read(join(STORE, folder, m, 'residual.json')); if (!r || 'rho_known' in r || !(has('--all-searches') || listedDips(r).listed.length)) continue;
    if (m === 'combined' ? MISSIONS.filter(size).length < 2 : !size(m)) { console.log(`${folder} ${m}: no packed light curve, left`); continue; }
    const s = log.match(new RegExp(`${m}-residual: done in (\\d+) s`)); jobs.push({ folder, m, cost: s ? +s[1] : (m === 'combined' ? 3 : 1) * MISSIONS.reduce((a, k) => a + (m === 'combined' || k === m ? size(k) : 0), 0) / 1e4 }); } }
jobs.sort((a, b) => a.cost - b.cost); if (arg('--limit')) jobs.splice(+arg('--limit'));
console.log(`${jobs.length} searches of ${new Set(jobs.map((j) => j.folder)).size} hosts, about ${(jobs.reduce((a, j) => a + j.cost, 0) / 3600).toFixed(1)} h of one processor`);
if (has('--plan')) { for (const j of jobs) console.log(`${j.folder}\t${j.m}\t${Math.round(j.cost)} s`); process.exit(0); }

const count = { done: 0, busy: 0, failed: 0 }, t0 = Date.now(), stamp = (folder) => statSync(join(STORE, folder, 'system.json')).mtimeMs;
mkdirSync(BEFORE, { recursive: true }); setPriority(19);   // behind a running batch; the children inherit it

/** The host's lock while `fn` writes; false when another run holds it. No await inside: the lock lasts milliseconds. */
function locked(folder, fn) {
  const dir = join(tmpdir(), 'esl-locks'), lk = join(dir, folder); mkdirSync(dir, { recursive: true });
  try { const pid = +readFileSync(lk, 'utf8'); if (pid) { process.kill(pid, 0); return false; } } catch { /* none, or its process has ended */ }
  writeFileSync(lk, String(process.pid)); try { fn(); } finally { rmSync(lk, { force: true }); } return true;
}

async function one({ folder, m }) {
  const src = join(STORE, folder), root = join(WORK, `${folder}__${m}`), t1 = Date.now(), at = stamp(folder), S0 = read(join(src, 'system.json'));
  const MS = unpackHost(src, root, S0).filter((k) => existsSync(join(root, k, 'lc', 'lightcurve.csv.gz'))), use = m === 'combined' ? MS : [m], of = (f) => use.map((k) => join(root, k, f)).join(',');
  const outF = join(root, 'new.json'), args = ['--tic', String(S0.tic), '--mission', use.join(','), '--lc', of('lc'), '--products', of('out'), '--survey', of('survey'), '--out', outF];
  let log = ''; const code = await new Promise((res) => { const c = spawn(process.execPath, [join(REPO, 'tools/survey/residual.mjs'), ...args], { cwd: REPO, env: { ...process.env, ESL_STARS_DIR: join(root, 'stars') }, stdio: ['ignore', 'pipe', 'pipe'] }); c.stdout.on('data', (d) => { log += d; }); c.stderr.on('data', (d) => { log += d; }); c.on('close', res); });
  const r = code === 0 ? read(outF) : null; let status = 'done', note = '';
  if (!r) { status = 'failed'; writeFileSync(join(BACK, `${folder}__${m}.log`), log); note = log.trim().split('\n').pop().slice(0, 200); }
  else {
    const wrote = locked(folder, () => {
      if (stamp(folder) !== at && !same(read(join(src, 'system.json')), S0)) { status = 'busy'; note = 'packed again meanwhile'; return; }
      const f = join(src, m, 'residual.json'), old = readFileSync(f), S = read(join(src, 'system.json')), label = m === 'combined' ? null : NAME[m], i = S.residual.findIndex((x) => (m === 'combined' ? x.combined : !x.combined && x.mission === label));
      const rec = residualRecord(r, label || (i >= 0 ? S.residual[i].mission : use.map((k) => NAME[k]).join(' + ')), m === 'combined'); if (i >= 0) S.residual[i] = rec; else S.residual.push(rec);
      const rp = join(src, 'report.md'), text = readFileSync(rp, 'utf8'), a = text.indexOf('\n## Search with the known planets subtracted'); if (a < 0) throw new Error(`${folder}: report.md has no search section`);
      const b = text.indexOf('\n## ', a + 5), had = existsSync(join(src, 'page.json.gz'));
      const bf = join(BEFORE, `${folder}__${m}.json.gz`); if (!existsSync(bf)) writeFileSync(bf, gzipSync(old));
      replace(f, JSON.stringify(r)); if (r.spectrum && r.spectrum.periods) replace(join(src, 'figures', `residual_${m}.svg`), periodogramFigure(`${S.host}, ${rec.mission}: periodogram with the known planets subtracted`, r));
      replace(rp, text.slice(0, a) + residualReport(S.residual, (x) => existsSync(join(src, 'figures', x))).join('\n').replace(/\n*$/, '\n') + (b < 0 ? '' : text.slice(b)));
      replace(join(src, 'system.json'), JSON.stringify(S, null, /^\{\n/.test(readFileSync(join(src, 'system.json'), 'utf8')) ? 1 : undefined));
      if (had) { const p = buildHostPage(src); if (!p.ok) note = `page not rebuilt: ${p.why}`; }
      note = `${listedDips(JSON.parse(old)).listed.length} → ${listedDips(r).listed.length} listed${note ? '; ' + note : ''}`; });
    if (!wrote) { status = 'busy'; note = 'locked by another run'; } }
  rmSync(root, { recursive: true, force: true }); count[status]++;
  console.log(`${count.done + count.busy + count.failed}/${jobs.length} ${folder} ${m}: ${status} in ${((Date.now() - t1) / 1000).toFixed(0)} s (${note}); ${((Date.now() - t0) / 3600000).toFixed(2)} h`);
}
/** The record without its residual searches: another of this host's searches may have been written by this run. */
const same = (a, b) => JSON.stringify({ ...a, residual: 0 }) === JSON.stringify({ ...b, residual: 0 });
let next = 0; const nT = Math.min(Math.max(1, +arg('--threads', 3)), availableParallelism());
await Promise.all(Array.from({ length: nT }, async () => { while (next < jobs.length) { const j = jobs[next++]; try { await one(j); } catch (e) { count.failed++; console.log(`${j.folder} ${j.m}: failed (${e.message})`); } } }));
console.log(`finished: ${count.done} done, ${count.busy} left for the next run, ${count.failed} failed`);
