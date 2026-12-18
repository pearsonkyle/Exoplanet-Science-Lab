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
const state = (h) => { const S = existsSync(join(STORE, slug(h), 'system.json')) ? read(join(STORE, slug(h), 'system.json')) : null; return S ? (S.version === SURVEY_VERSION ? 'done' : `old (${S.version || 'no version'})`) : state0(h); };
// a host whose times stage failed (MAST did not answer: system.mjs says "times stage failed") is "to do" again: it was never measured
const state0 = (h) => { if (!existsSync(join(LOG, slug(h) + '.json'))) return 'to do'; const L = read(join(LOG, slug(h) + '.json')) || {}; return L.status === 'failed' && /times stage failed/.test(L.tail || '') ? 'to do' : L.status || 'failed'; };

if (has('--list') && (has('--toi') || has('--toi-known'))) { const T = toiHosts(); for (const h of has('--toi') ? T.fresh : T.known) console.log([h, state(h)].join('\t')); console.error(`${T.candidates} open candidates: ${T.fresh.length} stars without a confirmed transiting planet, ${T.known.length} hosts of the archive`); process.exit(0); }
if (has('--list')) { const n = {}; for (const h of transitHosts()) { const st = state(h.host); n[st] = (n[st] || 0) + 1; console.log([h.host, h.planets, h.tmag ?? '', st].join('\t')); } console.error(`${SURVEY_VERSION}: ${Object.entries(n).map(([k, v]) => `${v} ${k}`).join(', ')}`); process.exit(0); }

if (has('--index')) {
  const rows = [];
  for (const d of existsSync(STORE) ? readdirSync(STORE).sort() : []) { const S = read(join(STORE, d, 'system.json')); if (!S) continue;
    rows.push({ host: S.host, folder: d, tic: S.tic ?? null, built: S.built, missions: (S.data || []).map((m) => m.mission), planets: (S.planets || []).map((p) => ({ name: p.planet, timed: p.missions.reduce((a, r) => a + (r.timed || 0), 0), transits: p.missions.reduce((a, r) => a + (r.transits || 0), 0), flags: (p.timing && p.timing.flags) || [] })),
      listed: (S.residual || []).reduce((a, r) => a + ((r.listed || []).length), 0) }); }
  writeFileSync(join(STORE, 'index.json'), JSON.stringify({ format: 'esl-systems-index', built: new Date().toISOString().slice(0, 10), systems: rows }));
  console.log(`${rows.length} systems in ${join(STORE, 'index.json')}`); process.exit(0);
}

if (!has('--all') && !arg('--hosts') && !has('--toi') && !has('--toi-known')) { console.error('--all, --hosts "A,B", --list or --index'); process.exit(2); }
// --toi: the stars with open TESS candidates and no confirmed transiting planet (--toi-known: the archive's hosts that carry one, to run again with --redo)
let hosts = has('--toi') ? toiHosts().fresh : has('--toi-known') ? toiHosts().known : transitHosts().map((h) => h.host);
if (arg('--hosts')) { const want = arg('--hosts').split(',').map((s) => s.trim()); hosts = want; }
if (has('--stale')) hosts = hosts.filter((h) => state(h).startsWith('old'));
else if (!has('--redo')) hosts = hosts.filter((h) => state(h) === 'to do');
if (arg('--shard')) { const [k, n] = arg('--shard').split('/').map(Number); hosts = hosts.filter((_, i) => i % n === k - 1); }
if (arg('--limit')) hosts = hosts.slice(0, +arg('--limit'));
mkdirSync(LOG, { recursive: true }); mkdirSync(WORK, { recursive: true });
const nT = Math.max(1, +arg('--threads', 6)), t0 = Date.now(), count = { done: 0, 'no data': 0, failed: 0 }; let next = 0;
console.log(`${hosts.length} hosts, ${nT} at a time; store ${STORE}, work ${WORK}`);
const one = (host) => new Promise((res) => {
  const t = Date.now(), args = [join(REPO, 'tools/survey/system.mjs'), '--host', host, '--out', WORK, '--pack', STORE, '--max-seconds', arg('--max-seconds', '900'), ...(has('--no-null') ? ['--no-null'] : []), ...(has('--toi') || has('--toi-known') ? ['--toi'] : [])];
  const c = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.on('close', (code) => {
    const ok = code === 0 && existsSync(join(STORE, slug(host), 'system.json')), none = /no mission has a light curve/.test(out), status = ok ? 'done' : none ? 'no data' : 'failed';
    writeFileSync(join(LOG, slug(host) + '.log'), out); if (!ok) writeFileSync(join(LOG, slug(host) + '.json'), JSON.stringify({ host, status, code, seconds: Math.round((Date.now() - t) / 1000), built: new Date().toISOString().slice(0, 10), tail: out.trim().split('\n').slice(-3).join(' | ').slice(0, 400) })); else rmSync(join(LOG, slug(host) + '.json'), { force: true });
    if (!has('--keep-work')) rmSync(join(WORK, slug(host)), { recursive: true, force: true });
    count[status]++; const n = count.done + count['no data'] + count.failed;
    console.log(`${n}/${hosts.length} ${host}: ${status} in ${((Date.now() - t) / 60000).toFixed(1)} min (${count.done} done, ${count['no data']} without data, ${count.failed} failed; ${((Date.now() - t0) / 3600000).toFixed(2)} h)`); res(); });
});
await Promise.all(Array.from({ length: nT }, async () => { while (next < hosts.length) await one(hosts[next++]); }));
console.log(`finished: ${count.done} done, ${count['no data']} without data, ${count.failed} failed in ${((Date.now() - t0) / 3600000).toFixed(2)} h`);
