// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey on every mission, host by host: tools/survey/system.mjs for each host of a known transiting planet
// (TESS, Kepler and K2 light curves from MAST, every transit timed, the global fits, the joint O−C, the search with
// the known planets subtracted), resumable, several hosts at a time.
//
//   node tools/survey/systems.mjs --all [--threads 6] [--shard k/n] [--limit N] [--hosts "A,B"] [--redo | --stale]
//        [--store data-src/systems] [--work /tmp/esl-systems] [--max-seconds 900] [--no-null] [--keep-work]
//   node tools/survey/systems.mjs --list            the hosts and what is done (tab-separated)
//   node tools/survey/systems.mjs --index           write <store>/index.json from the hosts done
//
// Each host is worked in <work>/<host>/ (MAST's files, the stages' own folders) and what is published is packed into
// <store>/<host>/ (system.mjs --pack: this host's files only, products gzipped, no raw files); the work folder is then
// deleted, so the disk holds one host per thread. A host with no light curve on any mission, or whose run failed, gets
// <store>/_log/<host>.json saying so and is not tried again without --redo. <store>/_log/<host>.log is the run's
// output. Nothing here is a detection: a host's report lists candidates to look at.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toiCandidates } from '../tess/toi.mjs';
import { SURVEY_VERSION } from '../../src/core/survey.js';
const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const STORE = arg('--store', join(REPO, 'data-src/systems')), WORK = arg('--work', '/tmp/esl-systems'), LOG = join(STORE, '_log'), slug = (h) => h.replace(/[^\w.-]+/g, '_');
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/** Hosts of transiting planets in the NASA archive snapshot, with the number of such planets. */
export function transitHosts() {
  const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = nea.columns.map((c) => c[0]), ix = (k) => C.indexOf(k), cell = (v) => (Array.isArray(v) ? v[0] : v), H = new Map();
  for (const r of nea.rows) { if (!cell(r[ix('tran_flag')])) continue; const h = cell(r[ix('hostname')]); if (!h) continue; const o = H.get(h) || { host: h, planets: 0, tmag: cell(r[ix('sy_tmag')]) }; o.planets++; H.set(h, o); }
  return [...H.values()].sort((a, b) => (a.host < b.host ? -1 : 1));
}
/** Stars with open TESS candidates (ExoFOP's table kept in data-src/tess/toi/toi.csv; tools/tess/toi.mjs): { fresh: hosts
 * named after the TOI, no confirmed transiting planet; known: hosts of the archive that carry a candidate too }. */
export function toiHosts() {
  const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = nea.columns.map((c) => c[0]), ix = (k) => C.indexOf(k), cell = (v) => (Array.isArray(v) ? v[0] : v), per = new Map(), name = new Map();
  for (const r of nea.rows) { const tic = (String(cell(r[ix('tic_id')]) || '').match(/\d+/) || [])[0]; if (!tic) continue; name.set(tic, cell(r[ix('hostname')])); const P = cell(r[ix('pl_orbper')]); if (P > 0) per.set(tic, [...(per.get(tic) || []), P]); }
  const { candidates } = toiCandidates(readFileSync(join(REPO, 'data-src/tess/toi/toi.csv'), 'utf8'), per), fresh = new Set(), known = new Set();
  for (const k of candidates) (name.has(k.tic) ? known.add(name.get(k.tic)) : fresh.add(k.host));
  return { fresh: [...fresh].sort(), known: [...known].sort(), candidates: candidates.length };
}
// a host packed by an older version of the survey is "old (<version>)": --stale runs those again
const state = (h) => { const S = existsSync(join(STORE, slug(h), 'system.json')) ? read(join(STORE, slug(h), 'system.json')) : null; return S ? (S.version === SURVEY_VERSION || (/0\.2$/.test(S.version || '') && !refreshPlan(h, true)) ? 'done' : `old (${S.version || 'no version'})`) : state0(h); };
// a host whose times stage failed (MAST did not answer: system.mjs says "times stage failed") is "to do" again: it was never measured
const state0 = (h) => { if (!existsSync(join(LOG, slug(h) + '.json'))) return 'to do'; const L = read(join(LOG, slug(h) + '.json')) || {}; return L.status === 'failed' && /times stage failed/.test(L.tail || '') ? 'to do' : L.status || 'failed'; };

if (has('--list') && (has('--toi') || has('--toi-known'))) { const T = toiHosts(); for (const h of has('--toi') ? T.fresh : T.known) console.log([h, state(h)].join('\t')); console.error(`${T.candidates} open candidates: ${T.fresh.length} stars without a confirmed transiting planet, ${T.known.length} hosts of the archive`); process.exit(0); }
if (has('--list')) { const n = {}; for (const h of transitHosts()) { const st = state(h.host); n[st] = (n[st] || 0) + 1; console.log([h.host, h.planets, h.tmag ?? '', st].join('\t')); } console.error(`${SURVEY_VERSION}: ${Object.entries(n).map(([k, v]) => `${v} ${k}`).join(', ')}`); process.exit(0); }

if (has('--index')) {
  const rows = [];
  for (const d of existsSync(STORE) ? readdirSync(STORE).sort() : []) { const S = read(join(STORE, d, 'system.json')); if (!S) continue;
    rows.push({ host: S.host, folder: d, tic: S.tic ?? null, built: S.built, version: S.version || null, points: (S.data || []).reduce((a, m) => a + ((m.lightcurve && m.lightcurve.points) || m.points || 0), 0), missions: (S.data || []).map((m) => m.mission), planets: (S.planets || []).map((p) => ({ name: p.planet, timed: p.missions.reduce((a, r) => a + (r.timed || 0), 0), transits: p.missions.reduce((a, r) => a + (r.transits || 0), 0), flags: (p.timing && p.timing.flags) || [] })),
      listed: (S.residual || []).reduce((a, r) => a + ((r.listed || []).length), 0) }); }
  // --latest LOG: the hosts a batch packed (its "n/N HOST: done" lines), in the order they finished: the survey page's
  // "Latest from the full survey" (src/survey/main.js)
  const latest = arg('--latest') ? [...readFileSync(arg('--latest'), 'utf8').matchAll(/^\d+\/\d+ (.+?): done in /gm)].map((m) => slug(m[1])).filter((f) => rows.some((r) => r.folder === f && r.version === SURVEY_VERSION)) : ((read(join(STORE, 'index.json')) || {}).latest || []).filter((f) => rows.some((r) => r.folder === f));   // without --latest the last batch stays (publish_systems.mjs rewrites the index)   // a host the batch held back (_held/) keeps its older record: not listed as new
  writeFileSync(join(STORE, 'index.json'), JSON.stringify({ format: 'esl-systems-index', built: new Date().toISOString().slice(0, 10), version: SURVEY_VERSION, ...(latest.length ? { latest } : {}), systems: rows }));
  console.log(`${rows.length} systems in ${join(STORE, 'index.json')}`); process.exit(0);
}

if (!has('--all') && !arg('--hosts') && !has('--toi') && !has('--toi-known') && !has('--refresh') && !has('--queue')) { console.error('--all, --hosts "A,B", --list or --index'); process.exit(2); }
// --toi: the stars with open TESS candidates and no confirmed transiting planet (--toi-known: the archive's hosts that carry one, to run again with --redo)
let QUEUE = null;
let hosts = has('--toi') ? toiHosts().fresh : has('--toi-known') ? toiHosts().known : transitHosts().map((h) => h.host);
if (arg('--hosts')) { const want = arg('--hosts').split(',').map((s) => s.trim()); hosts = want; }
// --refresh: packed hosts whose record lacks what the current stages add, rerun from the packed copy (system.mjs
// --from-pack: no MAST) with every other stage kept as packed; the pack step's comparison keeps the packed record when
// nothing is gained. --refresh-version V: only hosts packed by that version (default: any but older than 0.2, which
// need the full run of --stale). --refresh --plan: what each host would rerun, counted.
// (a declaration, so --list can call it: a host packed by 0.2 with nothing for the current stages to add is current)
function refreshPlan(h, any = false) {
  const dir = join(STORE, slug(h)), S = read(join(dir, 'system.json')); if (!S) return null;
  const V = String(S.version || ''), REST = ['times', 'windows', 'residual', 'combined', 'multi', 'shallow', 'joint', 'system'];
  // a host of the current version: only the stage added since (the search over all its missions as one light curve)
  if (V === SURVEY_VERSION) return any && (S.data || []).filter((d) => d.lightcurve).length >= 2 && !(S.residual || []).some((r) => r.combined && !r.status) && !(read(join(STORE, '_held', slug(h), 'why.json')) || {}).combined_tried ? { run: ['combined'], skip: REST.filter((k) => k !== 'combined') } : null;
  if ((!any && (arg('--refresh-version') ? V !== arg('--refresh-version') : /0\.1$/.test(V)))) return null;
  const cad = Object.fromEntries((S.data || []).map((d) => [d.mission, Math.max(...(d.files || []).map((f) => f.cadence_s || 120))]));
  const run = new Set();
  for (const p of S.planets || []) {
    for (const m of p.missions || []) {
      // a stacked fit without windows, or on data slower than 2 min (its windows were once fitted as 2-min exposures)
      if (m.shallow && m.shallow.mode && m.shallow.mode !== 'none' && (!m.fit || m.fit.status !== 'ok' || (cad[m.mission] || 120) > 150)) run.add('shallow');
      if (m.shallow && m.shallow.mode === 'not run') run.add('shallow');
      // the sectors' own O − C is written with the record: a rerun with every stage kept adds it
      if (m.shallow && m.shallow.mode === 'sectors' && !m.shallow.sector_oc) run.add('record');
    }
    const j = p.joint && p.joint.status.replace(/:.*/, '');
    if (!j || ['no useful velocities', 'not fitted', 'velocity search incomplete', 'no posterior'].includes(j)) run.add('joint');
  }
  if ((S.planets || []).length > 1 && !(S.planets || []).some((p) => p.system_fit)) run.add('system');
  // a residual search that failed (a stage stopped at 0 s when an earlier batch was killed) is run again
  for (const d of S.data || []) if (!(S.residual || []).some((r) => r.mission === d.mission)) run.add('residual');
  // the search over all missions as one light curve (Kepler and TESS together), where the host has two with a light curve
  if ((S.data || []).filter((d) => d.lightcurve).length >= 2 && !(S.residual || []).some((r) => r.combined && !r.status)) run.add('combined');
  if (!run.size) return null;
  // a run already held at this version (it gained nothing over the packed copy) is not repeated: nothing has changed
  const H = !has('--redo') && read(join(STORE, '_held', slug(h), 'why.json')); if (H && H.version === SURVEY_VERSION) return null;
  const skip = ['times', 'windows', 'residual', 'combined', 'multi', 'shallow', 'joint', 'system'].filter((k) => !run.has(k));
  return { run: [...run], skip };
}
if (has('--refresh')) { hosts = (arg('--hosts') ? hosts : readdirSync(STORE).filter((d) => !d.startsWith('_') && existsSync(join(STORE, d, 'system.json'))).map((d) => (read(join(STORE, d, 'system.json')) || {}).host || d)).filter((h) => refreshPlan(h, has('--any')));
  if (has('--plan')) { const n = {}; for (const h of hosts) { const k = refreshPlan(h, has('--any')).run.join('+'); n[k] = (n[k] || 0) + 1; } console.log(`${hosts.length} hosts to refresh:`, n); process.exit(0); } }
// --queue: every host that needs work, each with the run it needs (a host packed by 0.2 refreshed from its pack, a new
// or 0.1 host, or one named in --full FILE, run in full), largest data first: light-curve points packed, else the TESS
// inventory's bytes (about 110 per point). --stop-after N starts N hosts, then waits for them and stops.
else if (has('--queue')) {
  const full = new Set(arg('--full') ? readFileSync(arg('--full'), 'utf8').split(/[,\n]/).map((x) => x.trim()).filter(Boolean) : []);
  const inv = new Map(); try { for (const e of JSON.parse(readFileSync(join(REPO, 'data-src/tess/inventory.json'), 'utf8')).hosts) inv.set(e.host, e); } catch { /* no inventory: packed sizes only */ }
  const Q = [];
  for (const h of hosts) { const st = state(h), S = read(join(STORE, slug(h), 'system.json'));
    // a run of this version that was held (it lost something the packed copy has) is not repeated by the queue; --hosts runs it again
    if (S && (read(join(STORE, '_held', slug(h), 'why.json')) || {}).version === SURVEY_VERSION) continue;
    const pts = S ? (S.data || []).reduce((a, d) => a + ((d.lightcurve && d.lightcurve.points) || d.points || 0), 0) : Math.round(((inv.get(h) || {}).bytesChosen || 0) / 110);
    const kind = full.has(h) || st === 'to do' || /0\.1\)$/.test(st) ? 'full' : refreshPlan(h, true) ? 'refresh' : null;
    if (kind) Q.push({ h, kind, pts }); }
  Q.sort((a, b) => b.pts - a.pts); QUEUE = new Map(Q.map((q) => [q.h, q])); hosts = Q.map((q) => q.h);
  if (has('--plan')) { const n = { full: 0, refresh: 0 }; for (const q of Q) n[q.kind]++; console.log(`${Q.length} hosts queued:`, n); console.log(Q.slice(0, +arg('--stop-after', 20)).map((q, i) => `${i + 1}\t${q.h}\t${q.kind}\t${q.pts}`).join('\n')); process.exit(0); }
  if (arg('--stop-after')) hosts = hosts.slice(0, +arg('--stop-after')); }
else if (has('--stale')) hosts = hosts.filter((h) => state(h).startsWith('old') && (!arg('--older-than') || cmpV(state(h).replace(/^old \(|\)$/g, ''), arg('--older-than')) < 0));
else if (!has('--redo')) hosts = hosts.filter((h) => state(h) === 'to do');
function cmpV(a, b) { const x = String(a).replace(/^[^\d]*/, '').split('.').map(Number), y = String(b).replace(/^[^\d]*/, '').split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; }
// --exclude "A,B": hosts another batch is running (a gap rerun), left alone
if (arg('--exclude')) { const ex = new Set(arg('--exclude').split(',').map((x) => x.trim())); hosts = hosts.filter((h) => !ex.has(h)); }
if (arg('--shard')) { const [k, n] = arg('--shard').split('/').map(Number); hosts = hosts.filter((_, i) => i % n === k - 1); }
if (arg('--limit')) hosts = hosts.slice(0, +arg('--limit'));
mkdirSync(LOG, { recursive: true }); mkdirSync(WORK, { recursive: true });
const nT = Math.max(1, +arg('--threads', 6)), t0 = Date.now(), count = { done: 0, 'no data': 0, failed: 0 }; let next = 0;
console.log(`${hosts.length} hosts, ${nT} at a time; store ${STORE}, work ${WORK}`);
const one = (host) => new Promise((res) => {
  const R = has('--refresh') || (QUEUE && QUEUE.get(host).kind === 'refresh') ? refreshPlan(host, !!QUEUE || has('--any')) : null;
  // planned at the start, current by now (another run packed it): nothing to do, never a full run in its place
  if ((has('--refresh') || (QUEUE && QUEUE.get(host).kind === 'refresh')) && !R) { console.log(`${host}: current, skipped`); res(); return; }
  const t = Date.now(), args = [join(REPO, 'tools/survey/system.mjs'), '--host', host, '--out', WORK, '--pack', STORE, '--max-seconds', arg('--max-seconds', '900'), ...(R ? ['--from-pack', STORE, '--skip', R.skip.join(','), '--joint-missing'] : []), ...(has('--no-null') ? ['--no-null'] : []), ...(has('--toi') || has('--toi-known') ? ['--toi'] : [])];
  const c = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.on('close', (code) => {
    const ok = code === 0 && existsSync(join(STORE, slug(host), 'system.json')), none = /no mission has a light curve/.test(out), status = ok ? 'done' : none ? 'no data' : 'failed';
    writeFileSync(join(LOG, slug(host) + '.log'), out); if (ok) rmSync(join(LOG, slug(host) + '.json'), { force: true }); if (!ok) writeFileSync(join(LOG, slug(host) + '.json'), JSON.stringify({ host, status, code, seconds: Math.round((Date.now() - t) / 1000), built: new Date().toISOString().slice(0, 10), tail: out.trim().split('\n').slice(-3).join(' | ').slice(0, 400) })); else rmSync(join(LOG, slug(host) + '.json'), { force: true });
    if (!has('--keep-work')) rmSync(join(WORK, slug(host)), { recursive: true, force: true });
    count[status]++; const n = count.done + count['no data'] + count.failed;
    console.log(`${n}/${hosts.length} ${host}: ${status} in ${((Date.now() - t) / 60000).toFixed(1)} min (${count.done} done, ${count['no data']} without data, ${count.failed} failed; ${((Date.now() - t0) / 3600000).toFixed(2)} h)`); res(); });
});
await Promise.all(Array.from({ length: nT }, async () => { while (next < hosts.length) await one(hosts[next++]); }));
console.log(`finished: ${count.done} done, ${count['no data']} without data, ${count.failed} failed in ${((Date.now() - t0) / 3600000).toFixed(2)} h`);
