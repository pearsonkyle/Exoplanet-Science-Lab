// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// One host through the whole survey, on every mission that observed it: its TESS, Kepler and K2 light curves from
// MAST, every transit timed, a global fit of each planet per mission, the times of all missions on one O−C with the
// search for a period in it, and the search for further transits with the known planets subtracted.
//
//   node tools/survey/system.mjs --host "Kepler-9" [--out data-src/systems] [--missions tess,kepler,k2]
//        [--max-seconds 1800: each global fit] [--skip times,star,fit,joint,residual,combined,multi,system,rotation: stages already done; shallow or
//        windows: only that half of fit] [--no-null] [--from-pack STORE: start from STORE/<host>/, no MAST, times kept]
//        [--offline: no request for the star's magnitudes or velocities beyond what is on disk]
//        [--pack DIR: also write DIR/<host>/, the copy for the data repository]
//
// Writes <out>/<host>/ (the layout of the data repository's systems/):
//   stars/<tic>.json, vizier/       the star first: its SED fit (stars.mjs), whose radius and limb darkening the fits take
//   rv/<tic>.csv                    the archives' radial velocities of the star, each exposure once (velocities.mjs)
//   joint/<planet>.json             transits and velocities in one fit: mass, K, e, ω (joint.mjs), on the mission whose
//                                   transit fit holds Rp/R★ best
//   baseline/<planet>.json          all missions' times with the literature's: a constant period against a changing one (baseline.mjs)
//   system.json                     what was done and found, per mission and per planet (the page and the report read it)
//   rotation.json, ztf_nights.csv.gz, ztf/   the star's rotation from its TESS sectors and ZTF (rotation.mjs; `rotation` in system.json)
//   report.md, figures/*.svg        the same for a reader: tables, O−C, folded transits, periodograms
//   times.csv                       every mid-transit time of every planet and mission (BJD_TDB), with its flags
//   timing/<planet>.json            the joint timing analysis (src/core/survey.js mergeProducts, timingAnalysis)
//   <mission>/out/<planet>.json     the timing product: shape, times, the windows' flux (tools/tess/tess_times.mjs)
//   <mission>/survey/timing|fit/    that mission's ephemeris and global fit (timing.mjs, fit.mjs)
//   <mission>/survey/residual/      the search with the known planets subtracted (residual.mjs)
//   <mission>/lightcurve.csv.gz     the light curve as used: BJD_TDB, flux (each part over its median), error, part
//   <mission>/lc/                   MAST's files (not for the data repository: MAST stays their source)
// --pack DIR writes what is published, and only this host's: system.json, report.md, times.csv, timing/, figures/ and
// per mission products/<planet>.json.gz, fit/<planet>.json, timing/<planet>.json, residual.json, lightcurve.csv.gz,
// and stars/, rv/, joint/, baseline/, rotation.json, ztf_nights.csv.gz (the nights measured on; not ztf/: IRSA stays its source).
// Each stage is the survey's own tool, run with this folder as its data folder, so a batch is this command per host.
// A flagged dip is a candidate to look at, never a detection.
import { attributionMarkdown } from './attribution.mjs';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { mergeProducts, timingAnalysis, sectorTiming, listedDips, SURVEY_VERSION } from '../../src/core/survey.js';
import { globalFold } from '../../src/core/surveyfit.js';
import { planetFile, transitSnr } from '../../src/core/tessproducts.js';
import { loadStar } from './starlc.mjs';
import { ocFigure, foldFigure, periodogramFigure, baselineFigure } from './figures.mjs';
import { buildHostPage } from './hostpage.mjs';
import { buildTransitMap } from './transitmap.mjs';
import { compareSystems } from '../../src/core/surveycompare.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const host = arg('--host'); if (!host) { console.error('--host "NAME"'); process.exit(2); }
const slug = host.replace(/[^\w.-]+/g, '_'), root = join(arg('--out', join(REPO, 'data-src/systems')), slug), missions = arg('--missions', 'tess,kepler,k2').split(','), skip = new Set((arg('--skip') || '').split(',').filter(Boolean));
const NAME = { tess: 'TESS', kepler: 'Kepler', k2: 'K2' }, read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// --from-pack STORE: the work folder rebuilt from this host's packed copy (STORE/<host>/), so stages run again without
// MAST: the products, fits, timing, shallow records, residual searches, star, velocities and joint fits are put back
// where the stages read them, and the light curve as used (lightcurve.csv.gz) is what loadStar reads. The times stage
// is skipped (it needs MAST's files); --skip names the other stages kept as packed.
if (arg('--from-pack')) {
  const src = join(arg('--from-pack'), slug), packed = read(join(src, 'system.json')); if (!packed) { console.error(`no packed record in ${src}`); process.exit(2); }
  rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
  for (const d of ['stars', 'vizier', 'rv', 'joint', 'baseline', 'multi', 'system_fit', 'timing', 'combined']) if (existsSync(join(src, d))) cpSync(join(src, d), join(root, d), { recursive: true });
  const gunz = (from, to) => { if (!existsSync(from)) return; mkdirSync(to, { recursive: true }); for (const f of readdirSync(from)) if (f.endsWith('.json.gz')) writeFileSync(join(to, f.replace(/\.gz$/, '')), gunzipSync(readFileSync(join(from, f)))); };
  const kept = [];
  for (const m of ['tess', 'kepler', 'k2']) { const ms = join(src, m); if (!existsSync(join(ms, 'products'))) continue; kept.push(m); const dir = join(root, m), sv = join(dir, 'survey');
    gunz(join(ms, 'products'), join(dir, 'out'));
    for (const d of ['fit', 'timing']) if (existsSync(join(ms, d))) cpSync(join(ms, d), join(sv, d), { recursive: true });
    if (existsSync(join(ms, 'shallow'))) { mkdirSync(join(sv, 'shallow'), { recursive: true }); for (const f of readdirSync(join(ms, 'shallow'))) if (f.endsWith('.json')) cpSync(join(ms, 'shallow', f), join(sv, 'shallow', f)); gunz(join(ms, 'shallow', 'products'), join(sv, 'shallow', 'products')); }
    if (existsSync(join(ms, 'residual.json')) && packed.tic) { mkdirSync(join(sv, 'residual'), { recursive: true }); cpSync(join(ms, 'residual.json'), join(sv, 'residual', `${packed.tic}.json`)); }
    if (existsSync(join(ms, 'lightcurve.csv.gz'))) { mkdirSync(join(dir, 'lc'), { recursive: true }); cpSync(join(ms, 'lightcurve.csv.gz'), join(dir, 'lc', 'lightcurve.csv.gz')); } }
  missions.splice(0, missions.length, ...kept.filter((m) => missions.includes(m))); skip.add('times');
  console.log(`  from the packed copy (${packed.version}, built ${packed.built}): ${missions.join(', ')}; kept as packed: ${[...skip].join(', ')}`);
}
mkdirSync(join(root, 'logs'), { recursive: true });
const run = (label, script, args, env = {}) => { const t0 = Date.now(), r = spawnSync(process.execPath, [join(REPO, script), ...args], { cwd: REPO, env: { ...process.env, ESL_STARS_DIR: join(root, 'stars'), ...env }, encoding: 'utf8', maxBuffer: 1 << 28 });
  writeFileSync(join(root, 'logs', `${label}.log`), (r.stdout || '') + (r.stderr || '')); console.log(`  ${label}: ${r.status === 0 ? 'done' : 'FAILED'} in ${((Date.now() - t0) / 1000).toFixed(0)} s`); return r.status === 0; };
const q = (v, n = 6) => (Number.isFinite(v) ? +v.toPrecision(n) : null), t0all = Date.now();
// one run per host at a time, whatever batch started it (two runs on a host would pack over each other): a lock with
// this process's id; a lock whose process has ended is taken over
{ const LK = join(tmpdir(), 'esl-locks'), lk = join(LK, slug); mkdirSync(LK, { recursive: true });
  const other = (() => { try { const pid = +readFileSync(lk, 'utf8'); if (pid && pid !== process.pid) { process.kill(pid, 0); return pid; } } catch { /* none, or ended */ } return 0; })();
  if (other) { console.error(`busy: another run (process ${other}) holds ${host}; not run`); process.exit(4); }
  writeFileSync(lk, String(process.pid)); process.on('exit', () => { try { if (readFileSync(lk, 'utf8') === String(process.pid)) rmSync(lk); } catch { /* gone */ } }); }
console.log(`${host}: ${root}`);

// ---- per mission: times, that mission's ephemeris, the global fits, the residual search ----
const M = [], timesFailed = [];
for (const m of missions) {
  const dir = join(root, m), out = join(dir, 'out'), sv = join(dir, 'survey');
  // --toi: ExoFOP's open candidates of this star are measured too (TESS only; the kept table is copied in, so a host does not fetch it again)
  const toi = has('--toi') && m === 'tess';
  if (toi && !existsSync(join(dir, 'toi/toi.csv')) && existsSync(join(REPO, 'data-src/tess/toi/toi.csv'))) { mkdirSync(join(dir, 'toi'), { recursive: true }); cpSync(join(REPO, 'data-src/tess/toi/toi.csv'), join(dir, 'toi/toi.csv')); }
  if (!skip.has('times') && !run(`${m}-times`, 'tools/tess/tess_times.mjs', ['--mission', m, '--hosts', host, '--keep-raw', '--redo', ...(toi ? ['--toi'] : [])], { ESL_TESS_DIR: dir })) timesFailed.push(NAME[m]);
  // a failed times stage (MAST did not answer, a file did not download) stops the host before any fit: packed without
  // that mission it would read as done; failed, systems.mjs runs it again
  if (timesFailed.length) { console.error(`times stage failed on ${timesFailed.join(', ')}: host not measured`); process.exit(1); }
  const files = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith('.json')) : [];
  if (!files.length) {
    // the times tool's own reason, so a host in _log says why (no light curve at MAST, or the catalogue lacks a period,
    // mid-time or duration: circumbinary planets, single transits)
    const tl = (() => { try { return readFileSync(join(root, 'logs', `${m}-times.log`), 'utf8'); } catch { return ''; } })();
    const why = /no planet with a period, mid-time and duration/.test(tl) ? 'light curves, but no planet with a catalogue period, mid-time and duration'
      : /\b[1-9]\d* [\w ]*light curves?:/.test(tl) ? 'light curves, but no transit measured in them' : 'no light curve';
    console.log(`  ${NAME[m]}: ${why}`); continue; }
  const prods = files.map((f) => read(join(out, f))).filter((p) => p && p.host === host), tic = prods[0] && prods[0].tic;
  if (!prods.length) continue;
  run(`${m}-timing`, 'tools/survey/timing.mjs', ['--in', out, '--out', sv]);
  // the star before any fit: its SED (radius, temperature), once per host
  if (tic && !skip.has('star') && !has('--offline') && !existsSync(join(root, 'stars', `${tic}.json`))) {
    // the pilot's kept VizieR answer for this star, when there is one, so the four main catalogues are not asked again
    const kept = join(REPO, 'data-src/survey/vizier', `${tic}.json`); if (existsSync(kept) && !existsSync(join(root, 'vizier', `${tic}.json`))) { mkdirSync(join(root, 'vizier'), { recursive: true }); cpSync(kept, join(root, 'vizier', `${tic}.json`)); }
    run('star', 'tools/survey/stars.mjs', ['--tics', String(tic), '--out', root, '--more']);
    // the star stage ends without a record when VizieR does not answer (a service or network pause): asked again
    // twice, a minute and three minutes later, before the fits go on without the star's own radius
    for (const pause of [60, 180]) { if (existsSync(join(root, 'stars', `${tic}.json`))) break; console.log(`  star: no record, asking again in ${pause} s`); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause * 1000); run('star', 'tools/survey/stars.mjs', ['--tics', String(tic), '--out', root, '--more']); }
    // still none: is VizieR down (stars.mjs --ping)? Then the host waits for it, ten minutes at a time for up to
    // twelve hours, since a host run through an outage gets no star and no answer on its archive velocities
    const star = () => existsSync(join(root, 'stars', `${tic}.json`)), ping = () => spawnSync(process.execPath, [join(REPO, 'tools/survey/stars.mjs'), '--ping', '--tics', '1', '--out', root], { cwd: REPO, encoding: 'utf8' }).status === 0;
    for (let k = 0; k < 72 && !star() && !ping(); k++) { if (!k) console.log('  star: VizieR does not answer; waiting for it'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600 * 1000); if (ping()) run('star', 'tools/survey/stars.mjs', ['--tics', String(tic), '--out', root, '--more']); }
    if (!star()) console.log('  star: NO RECORD; the fits use the catalogue\'s star'); }
  // planets too shallow to time transit by transit (under half of the transits timed, or under four fifths with single
  // transits under 7σ in the median; K2-141 b at one-minute cadence is at 5σ with 226 of 278 timed and a clean O − C): the stage for them, one period first and part by part only where the fold is smeared (shallow.mjs), with
  // its own fit; the others get the fit of their timed windows
  const snrMed = (p) => { const v = p.times.filter((r) => !r.bad.length && r.chi2r !== undefined).map(transitSnr).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 0; };
  const shallow = prods.filter((p) => { const g = p.times.filter((r) => !r.bad.length).length; return g < 0.5 * p.times.length || (g < 0.8 * p.times.length && snrMed(p) < 7); }).map((p) => p.planet);
  if (!skip.has('fit') && !skip.has('shallow') && tic) for (const name of shallow) run(`${m}-shallow-${planetFile(name).replace(/\.json$/, '')}`, 'tools/survey/shallow.mjs', ['--tic', String(tic), '--planet', name, '--mission', m, '--lc', join(dir, 'lc'), '--products', out, '--survey', sv, '--fit', '--offline', '--max-seconds', arg('--max-seconds', '1800')]);
  if (!skip.has('fit') && !skip.has('windows') && prods.some((p) => !shallow.includes(p.planet))) run(`${m}-fit`, 'tools/survey/fit.mjs', ['--in', out, '--out', sv, '--only', prods.filter((p) => !shallow.includes(p.planet)).map((p) => p.planet).join(','), '--redo', '--max-seconds', arg('--max-seconds', '1800'), '--no-individual']);
  if (!skip.has('residual') && tic) run(`${m}-residual`, 'tools/survey/residual.mjs', ['--tic', String(tic), '--mission', m, '--lc', join(dir, 'lc'), '--products', out, '--survey', sv, '--out', join(sv, 'residual', `${tic}.json`), ...(has('--no-null') ? ['--no-null'] : [])]);
  // the light curve as used, for the data repository
  let lc = null;
  try { const S = await loadStar(tic, { fetch: false, mission: m, lc: join(dir, 'lc'), products: out, survey: sv }); const rows = ['bjd_tdb,flux,flux_err,part']; let n = 0;
    for (const p of S.parts) { const med = [...p.f].filter(Number.isFinite).sort((a, b) => a - b), md = med[med.length >> 1] || 1; for (let i = 0; i < p.t.length; i++) if (Number.isFinite(p.t[i]) && Number.isFinite(p.f[i])) { rows.push(`${p.t[i].toFixed(6)},${(p.f[i] / md).toFixed(6)},${p.e && p.e[i] > 0 ? (p.e[i] / md).toExponential(3) : ''},${p.name.split(' ')[0]}`); n++; } }
    const gz = gzipSync(rows.join('\n') + '\n'); writeFileSync(join(dir, 'lightcurve.csv.gz'), gz); lc = { parts: S.parts.length, points: n, bytes: gz.length, from: S.parts[0].t.find(Number.isFinite), to: S.parts[S.parts.length - 1].t.findLast(Number.isFinite) };
  } catch (e) { console.log(`  ${NAME[m]}: light curve not written (${e.message})`); }
  M.push({ m, dir, out, sv, tic, prods, lc, shallow });
}
if (!M.length) { console.error('no mission has a light curve with a transit of this host'); process.exit(1); }

// ---- transits with the archives' velocities: each planet once, on the mission whose fit holds Rp/R★ best ----
if (!skip.has('joint')) {
  const best = new Map();
  for (const x of M) for (const p of x.prods) { const f = read(join(x.sv, 'fit', planetFile(p.planet))), r = f && f.status === 'ok' && f.parameters.rprs; if (!r) continue; const w = (r.hi - r.lo) / r.median; if (!best.has(p.planet) || w < best.get(p.planet).w) best.set(p.planet, { w, x }); }
  // --joint-missing: only the planets without a joint fit that used velocities (a refresh: the converged ones are kept)
  const hasJoint = (n) => { const j = read(join(root, 'joint', planetFile(n))); return j && j.status === 'ok' && !j.limit_only; };
  for (const x of M) { const names = [...best].filter(([, b]) => b.x === x).map(([n]) => n).filter((n) => !has('--joint-missing') || !hasJoint(n)); if (!names.length) continue;
    run(`${x.m}-joint`, 'tools/survey/joint.mjs', ['--in', x.out, '--out', x.sv, '--to', root, '--rv', root, '--only', names.join(','), '--redo', '--max-seconds', arg('--max-seconds', '1800'), '--threads', '2', ...(has('--offline') ? ['--offline'] : [])]); }
}

// ---- all missions on one O−C ----
mkdirSync(join(root, 'timing'), { recursive: true }); mkdirSync(join(root, 'figures'), { recursive: true });
const planets = [...new Set(M.flatMap((x) => x.prods.map((p) => p.planet)))].sort(), P = [], csv = ['planet,mission,part,epoch,bjd_tdb,err_days,oc_min,flags,bad'];
for (const name of planets) {
  const file = planetFile(name), mine = M.map((x) => ({ x, p: x.prods.find((p) => p.planet === name) })).filter((y) => y.p),
    // a mission in which the planet is too shallow to time has no place on the O − C: its few 'good' times are noise
    timedIn = mine.filter((y) => !y.x.shallow.includes(name)), merged = timedIn.length ? mergeProducts(timedIn.map((y) => ({ ...y.p, mission: NAME[y.x.m] }))) : null;
  const T = merged ? timingAnalysis(merged) : null, cand = M.flatMap((x) => x.prods).find((q0) => q0.planet === name && q0.candidate), rec = { planet: name, ...(cand ? { candidate: true, disposition: cand.disposition || null } : {}), missions: [] };
  if (merged) { const oc = new Map((T.oc || []).map((r) => [r.t.toFixed(7), r.oc_min]));
    const of = new Map(merged.times.map((r) => [r.bjd_tdb.toFixed(7), r.mission]));
    writeFileSync(join(root, 'timing', file), JSON.stringify({ format: 'esl-survey-timing', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: name, host, tic: M[0].tic, missions: merged.missions, ambiguous: merged.ambiguous, ...T, ...(T.oc ? { oc: T.oc.map((r) => ({ ...r, mission: of.get(r.t.toFixed(7)) || null })) } : {}) }));
    for (const r of merged.times) csv.push([`"${name}"`, r.mission, r.sector, r.epoch, r.bjd_tdb.toFixed(7), Number(r.err).toPrecision(4), oc.has(r.bjd_tdb.toFixed(7)) ? oc.get(r.bjd_tdb.toFixed(7)).toFixed(3) : '', `"${(r.flags || []).join('; ')}"`, `"${(r.bad || []).join('; ')}"`].join(','));
    rec.timing = T && T.status === 'ok' ? { n: T.n, span_days: q(T.span_days, 7), t0: T.ephemeris.t0, t0_err: q(T.ephemeris.t0_err, 3), per: T.ephemeris.per, per_err: q(T.ephemeris.per_err, 3), chi2r: q(T.ephemeris.chi2r, 4), rms_min: q(T.rms_min, 4), median_err_min: q(T.median_err_min, 3), flags: T.flags,
      periodic: T.periodic ? { period_days: q(T.periodic.period_days, 5), amp_min: q(T.periodic.amp_min, 4), amp_err_min: q(T.periodic.amp_err_min, 3), fap: q(T.periodic.fap, 3), d_bic: q(T.periodic.d_bic, 4), alias_risk: !!T.periodic.alias_risk } : null,
      quadratic: T.quadratic ? { dPdt_ms_yr: q(T.quadratic.dPdt_ms_yr, 4), err_ms_yr: q(T.quadratic.err_ms_yr, 3), d_bic: q(T.quadratic.d_bic, 4) } : null, ambiguous: merged.ambiguous } : { status: T ? T.status : 'no times', n: T ? T.n : 0 };
    if (T && T.status === 'ok') { const bySec = new Map(merged.times.map((r) => [r.bjd_tdb.toFixed(7), r.mission])); writeFileSync(join(root, 'figures', file.replace(/\.json$/, '_oc.svg')), ocFigure(name, T.oc.map((r) => ({ t: r.t, oc: r.oc_min, err: r.err_min, mission: bySec.get(r.t.toFixed(7)) })), T)); }
  }
  for (const { x, p } of mine) {
    const isSh = x.shallow.includes(name), f0 = read(join(x.sv, 'fit', file)), good = isSh ? [] : p.times.filter((r) => !r.bad.length), f = isSh && !(f0 && f0.stacked) ? null : f0, tm = read(join(x.sv, 'timing', file)), pr = f && f.parameters, three = (k, n = 5) => (pr && pr[k] ? { value: q(pr[k].median, n + 2), lo: q(pr[k].lo, n + 2), hi: q(pr[k].hi, n + 2) } : null);
    const e = good.map((r) => r.err * 1440).sort((a, b) => a - b), row = { mission: NAME[x.m], transits: p.times.length, timed: good.length, median_err_min: e.length ? q(e[e.length >> 1], 3) : null, parts: [...new Set(p.times.map((r) => r.sector))].length, placed_passes: p.placed_passes || 0, refit_ephemeris: !!(p.ephemeris && p.ephemeris.refit),
      shape: { rprs: q(p.shape.rprs, 4), ars: q(p.shape.ars, 4), inc: q(p.shape.inc, 4) }, ephemeris: tm && tm.ephemeris ? { t0: tm.ephemeris.t0, per: tm.ephemeris.per, t0_err: q(tm.ephemeris.t0_err, 3), per_err: q(tm.ephemeris.per_err, 3), rms_min: q(tm.rms_min, 3), flags: tm.flags } : null,
      fit: f ? { status: f.status, converged: !!f.converged, windows: f.windows, rprs: three('rprs'), inc: three('inc', 4), b: three('b', 3), ars: three('ars', 4), t14_h: three('t14_h', 4), depth_ppm: three('depth_ppm', 4), per: three('per', 9), t0: three('t0', 11), warnings: f.warnings || [] } : null };
    const sh = x.shallow.includes(name) ? read(join(x.sv, 'shallow', file)) : null, sp = f && f.stacked ? read(join(x.sv, 'shallow', 'products', file)) : null;
    // a planet found sector by sector: its sectors' mid-times (those above their control search only) through the same
    // timing analysis as timed transits: a line, the scatter about it, the period search of its O − C
    let secT = null;
    if ((secT = sectorTiming(sh, p.ephemeris))) {
      if (secT.status === 'ok') writeFileSync(join(root, 'figures', file.replace(/\.json$/, `_${x.m}_sectors_oc.svg`)), ocFigure(`${name}, ${NAME[x.m]} sectors`, secT.oc.map((r) => ({ t: r.t, oc: r.oc_min, err: r.err_min, mission: NAME[x.m] })), secT)); }
    if (x.shallow.includes(name)) row.shallow = sh ? { mode: sh.mode, fold_snr: sh.fold ? q(sh.fold.snr, 3) : null, fold_depth_ppm: sh.fold ? q(sh.fold.depth * 1e6, 3) : null, transits: (sh.transits || []).length, ephemeris: sh.ephemeris ? { t0: sh.ephemeris.t0, per: sh.ephemeris.per, t0_err: q(sh.ephemeris.t0_err, 3), per_err: q(sh.ephemeris.per_err, 3) } : null,
      ...(secT ? { sector_oc: secT.status === 'ok' ? { n: secT.n, left_out: secT.left_out, rms_min: q(secT.rms_min, 3), chi2r: q(secT.ephemeris.chi2r, 4), flags: secT.flags, periodic: secT.periodic ? { period_days: q(secT.periodic.period_days, 5), amp_min: q(secT.periodic.amp_min, 4), amp_err_min: q(secT.periodic.amp_err_min, 3), fap: q(secT.periodic.fap, 3), alias_risk: !!secT.periodic.alias_risk } : null } : { status: secT.status, n: secT.n } } : {}) } : { mode: 'not run' };
    if (secT && secT.status === 'ok') rec.sector_oc = true;
    if (f && f.status === 'ok') { try { const shifts = sp ? new Map(sp.shifts || []) : tm && tm.candidate && tm.oc ? new Map(tm.oc.map((r) => [r.product_epoch ?? r.epoch, r.oc_min / 1440])) : null, fold = globalFold(sp || p, null, f, { shifts, bins: sp ? 61 : 121 }); if (fold) { row.fold_rms_ppm = fold.rms_ppm; writeFileSync(join(root, 'figures', file.replace(/\.json$/, `_${x.m}_fold.svg`)), foldFigure(`${name}, ${NAME[x.m]}`, fold)); writeFileSync(join(root, 'figures', file.replace(/\.json$/, `_${x.m}_fold.csv`)), 'hours_from_mid_transit,flux,flux_err,model\n' + fold.hours.map((h, i) => `${h},${fold.flux[i]},${fold.err[i]},${fold.binned_model[i]}`).join('\n') + '\n'); } } catch (err) { row.fold_error = err.message; } }
    rec.missions.push(row);
  }
  P.push(rec);
}
writeFileSync(join(root, 'times.csv'), csv.join('\n') + '\n');

// ---- a planet with fits in two missions or more: all its transits in one fit, limb darkening per band (multifit.mjs) ----
if (!skip.has('multi') && M.filter((x) => existsSync(join(x.sv, 'fit'))).length > 1) run('multi', 'tools/survey/multifit.mjs', ['--root', root, '--missions', M.map((x) => x.m).join(','), '--max-seconds', arg('--max-seconds', '900')]);
// ---- every planet of the star in one fit per mission, one stellar density for all (sysfit.mjs) ----
if (!skip.has('system') && P.length > 1) run('system', 'tools/survey/sysfit.mjs', ['--root', root, '--missions', M.map((x) => x.m).join(','), '--redo', '--max-seconds', String(Math.max(3600, +arg('--max-seconds', '1800')))]);
const SF = M.map((x) => read(join(root, 'system_fit', `${x.m}.json`))).filter((r) => r && r.status === 'ok');
// ---- the long baseline (every mission's times with the literature's) and the joint fits, per planet ----
run('baseline', 'tools/survey/baseline.mjs', ['--timing', join(root, 'timing'), '--fit', join(M[0].sv, 'fit'), '--joint', join(root, 'joint'), '--to', root]);
for (const rec of P) { const file = planetFile(rec.planet), B = read(join(root, 'baseline', file)), J = read(join(root, 'joint', file)), U = read(join(root, 'multi', file));
  // the fit of the whole system: this planet's numbers in the mission where the star's density is best held
  { const best = SF.filter((r) => r.planets.some((x) => x.planet === rec.planet)).sort((a, b) => (a.star.rho_star.hi - a.star.rho_star.lo) / a.star.rho_star.median - (b.star.rho_star.hi - b.star.rho_star.lo) / b.star.rho_star.median)[0];
    if (best) { const x = best.planets.find((y) => y.planet === rec.planet), pr = x.parameters, three = (k, n = 5) => (pr[k] ? { value: q(pr[k].median, n + 2), lo: q(pr[k].lo, n + 2), hi: q(pr[k].hi, n + 2) } : null);
      rec.system_fit = { mission: best.mission, planets: best.planets.length, converged: !!best.converged, windows: x.windows, rprs: three('rprs'), inc: three('inc', 4), b: three('b', 3), ars: three('ars', 4), t14_h: three('t14_h', 4), depth_ppm: three('depth_ppm', 4), per: three('per', 9), t0: three('t0', 11),
        rho_star: { value: q(best.star.rho_star.median, 4), lo: q(best.star.rho_star.lo, 4), hi: q(best.star.rho_star.hi, 4) }, warnings: best.warnings || [] }; } }
  if (U && U.status === 'ok') { const pr = U.parameters, three = (k, n = 5) => (pr[k] ? { value: q(pr[k].median, n + 2), lo: q(pr[k].lo, n + 2), hi: q(pr[k].hi, n + 2) } : null);
    rec.multi = { status: 'ok', missions: U.missions, converged: !!U.converged, windows: U.windows, bands: U.bands, rprs: three('rprs'), inc: three('inc', 4), b: three('b', 3), ars: three('ars', 4), t14_h: three('t14_h', 4), depth_ppm: three('depth_ppm', 4), per: three('per', 9), t0: three('t0', 11),
      single: U.single.map((x) => ({ mission: x.mission, rprs: q(x.rprs.median, 6), rprs_err: q(0.5 * (x.rprs.hi - x.rprs.lo), 3) })), rprs_between_missions_sigma: U.rprs_between_missions_sigma, warnings: U.warnings || [] }; }
  // the figure of the long baseline with its numbers beside it, when there is more than one kind of times
  if (B && B.status === 'ok' && B.quadratic && B.oc && B.oc.length && Object.keys(B.groups).length > 1) { const stemF = join(root, 'figures', file.replace(/\.json$/, '_baseline'));
    writeFileSync(`${stemF}.svg`, baselineFigure(rec.planet, B)); writeFileSync(`${stemF}.csv`, 'epoch,bjd_tdb,oc_min,err_min,data,reference,changing_period_min\n' + B.oc.map((r) => [r.epoch, r.t, r.oc_min.toFixed(4), r.err_min.toFixed(4), r.data, `"${r.ref || ''}"`, Number.isFinite(r.curve_min) ? r.curve_min.toFixed(4) : ''].join(',')).join('\n') + '\n'); rec.baseline_figure = true; }
  if (B && B.status === 'ok') { const Q = B.quadratic; rec.baseline = { n: B.n, span_years: q(B.span_years, 4), groups: B.groups, n_clipped: B.n_clipped, flags: B.flags, notes: B.notes, per: B.linear.per, per_err: q(B.linear.per_err, 3), t0: B.linear.t0, t0_err: q(B.linear.t0_err, 3),
    quadratic: Q ? { dPdt_ms_yr: q(Q.dPdt_ms_yr, 4), err_ms_yr: q(Q.err_ms_yr, 3), d_bic: q(Q.d_bic, 4), sigma_min: q(Q.sigma_min, 3) } : null, q_star: B.tide ? q(B.tide.q_star, 3) : null, q_star_lower95: B.tide ? q(B.tide.q_star_lower95, 3) : null }; }
  // a planet without a fit of its single transits (shallow treatment, or not recovered) has nothing for the velocities to join
  if (!J && !skip.has('joint')) rec.joint = { status: 'not fitted: no fit of single transits to join the velocities to', sets_left: [] };
  if (J) { const pr = J.parameters, three = (k, n = 5) => (pr && pr[k] ? { value: q(pr[k].median, n), lo: q(pr[k].lo, n), hi: q(pr[k].hi, n), ...(pr[k].upper95 != null ? { upper95: q(pr[k].upper95, n) } : {}) } : null);
    rec.joint = J.status !== 'ok' ? { status: J.status, sets_left: ((J.velocities && J.velocities.left) || []).map((v) => v.name) } : { status: 'ok', ...(J.limit_only ? { limit_only: true } : {}), converged: !!J.converged, velocities: J.rv.points, sets: J.rv.sets.map((v) => ({ name: v.name, n: v.n, rms: q(v.rms, 3), jitter: q(v.jitter, 3) })), sets_left: ((J.velocities && J.velocities.left) || []).map((v) => v.name), detected: !!J.rv.detected && !J.limit_only, ...(J.rv.variation ? { variation: true } : {}), ecc_free: !!J.rv.ecc_free,
      k_ms: three('k_ms', 4), mplanet: three('mplanet', 4), mplanet_earth: three('mplanet_earth', 4), ecc: three('ecc', 3), omega: three('omega', 4), rprs: three('rprs'), inc: three('inc', 4), others: J.rv.others || [], catalogue: J.catalogue || null, warnings: J.warnings || [] }; } }

// ---- the residual searches ----
// every mission's light curve as one (Kepler and TESS: a period tested over the whole baseline, each planet subtracted
// at the times all missions measured), where a host has two or more; <root>/combined/residual.json
const MR = M.filter((x) => x.tic && x.lc), combinedF = join(root, 'combined', 'residual.json');
if (MR.length >= 2 && !skip.has('combined')) run('combined-residual', 'tools/survey/residual.mjs', ['--tic', String(MR[0].tic), '--mission', MR.map((x) => x.m).join(','), '--lc', MR.map((x) => join(x.dir, 'lc')).join(','), '--products', MR.map((x) => x.out).join(','), '--survey', MR.map((x) => x.sv).join(','), '--out', combinedF, ...(has('--no-null') ? ['--no-null'] : [])]);
const R = [];
for (const x of [...M, ...(MR.length >= 2 ? [{ m: 'combined', combined: MR.map((y) => NAME[y.m]) }] : [])]) { const r = x.combined ? read(combinedF) : read(join(x.sv, 'residual', `${x.tic}.json`)), label = x.combined ? x.combined.join(' + ') : NAME[x.m];
  if (!r) { R.push({ mission: label, ...(x.combined ? { combined: true } : {}), status: 'not run' }); continue; }
  // (listed: read as a candidate, or above the search's threshold, with two transits or more in the data; a period the
  // data do not show twice, an alias, a period not stable beside a known planet and a single event stay in the table
  // of the strongest dips with what they were read as)
  const L = listedDips(r).listed.filter((p) => (p.flag === 'candidate' || p.flag === 'threshold') && p.transits >= 2), dip = (p) => ({ per: q(p.per, 7), depth_ppm: q(p.depth * 1e6, 4), dur_h: q(p.dur * 24, 3), snr: q(p.snr, 4), transits: p.transits, flag: p.flag || null, note: (p.flags || []).join('; ') || null });
  R.push({ mission: label, ...(x.combined ? { combined: true } : {}), points: r.points, span_days: q(r.span, 6), white_ppm: q(r.white * 1e6, 4), floor_snr: q(r.floor_snr, 3), pmin: r.pmin, pmax: q(r.pmax, 5), trial_periods: r.trial_periods, subtracted: (r.masked || []).map((k) => k.name || `P ${k.period} d`),
    strongest: (r.peaks || []).slice(0, 5).map(dip), listed: L.map(dip), limits: r.limits || null });
  if (r.spectrum && r.spectrum.periods) { writeFileSync(join(root, 'figures', `residual_${x.m}.svg`), periodogramFigure(`${host}, ${label}: periodogram with the known planets subtracted`, r)); } }

const sed = read(join(root, 'stars', `${M[0].tic}.json`)), sedP = sed && sed.status === 'ok' ? sed.parameters : null, sv3 = (v, n = 4) => (v ? { value: q(v.median, n), lo: q(v.lo, n), hi: q(v.hi, n) } : null);
const S = { format: 'esl-system', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host, tic: M[0].tic,
  star: sed ? { status: sed.status, teff: sedP ? sv3(sedP.teff) : null, rstar: sedP ? sv3(sedP.rstar) : null, lum: sedP && sedP.lum ? sv3(sedP.lum) : null, scatter_mag: sedP && sedP.scatter_mag ? q(sedP.scatter_mag.median, 2) : null, notes: sed.notes || [], file: `stars/${M[0].tic}.json` } : null,
  data: M.map((x) => ({ mission: NAME[x.m], target: x.prods[0].target || `TIC ${x.tic}`, files: x.prods[0].files.filter((f) => !f.skipped).map((f) => ({ part: f.sector, author: f.author, cadence_s: f.cadence, name: f.name })), lightcurve: x.lc })),
  planets: P, residual: R, note: 'A dip listed by the residual search is a candidate to look at, never a detection.' };
writeFileSync(join(root, 'system.json'), JSON.stringify(S, null, 1));
// ---- the star's rotation: TESS sectors as delivered (transits masked) and ZTF; tools/survey/rotation.mjs adds `rotation` to system.json ----
if (!skip.has('rotation')) { run('rotation', 'tools/survey/rotation.mjs', ['--dir', root, ...(arg('--pack') ? ['--prev', join(arg('--pack'), slug)] : []), ...(has('--offline') ? ['--offline'] : [])]); const S2 = read(join(root, 'system.json')); if (S2 && S2.rotation) S.rotation = S2.rotation; }

// ---- the report ----
const pmv = (v, d) => (v ? `${v.value.toFixed(d)} +${(v.hi - v.value).toFixed(d)} −${(v.value - v.lo).toFixed(d)}` : '—'), L = [`# ${host}`, '', `Built ${S.built} by \`tools/survey/system.mjs\` (${SURVEY_VERSION}). Times are BJD_TDB.`, '', '## Data', '', '| Mission | Target | Light curves | Cadences | Points | Span (BJD) |', '|---|---|---|---|---|---|'];
for (const d of S.data) L.push(`| ${d.mission} | ${d.target} | ${d.files.length} | ${[...new Set(d.files.map((f) => (f.cadence_s < 100 ? `${f.cadence_s} s` : `${Math.round(f.cadence_s / 60)} min`)))].join(', ')} | ${d.lightcurve ? d.lightcurve.points.toLocaleString('en') : '—'} | ${d.lightcurve ? `${d.lightcurve.from.toFixed(0)} to ${d.lightcurve.to.toFixed(0)}` : '—'} |`);
if (S.rotation) { const r = S.rotation, t = r.tess, z = Object.entries(r.ztf || {});
  L.push('', '## Rotation of the star', '', 'From the light curve as delivered (TESS PDCSAP of SPOC and TESS-SPOC; ZTF one point a night), transits masked; a sector or season counts at Lomb-Scargle power 0.4 with the autocorrelation agreeing, a period is reliable with two agreeing (docs/guide/validation.md, "Rotation from TESS and ground surveys").', '',
    `${t ? `TESS: ${t.period != null ? `${t.period} d in ${t.detected} of ${t.sectors} sectors${t.reliable ? '' : ' (not reliable)'}${t.caution ? `; ${t.caution}` : ''}` : `no period in ${t.sectors} sector${t.sectors === 1 ? '' : 's'}`}; 5-95 % range ${t.range_ppt} ppt.` : 'TESS: no light curve.'} ${z.length ? z.map(([b, v]) => `ZTF ${b}: ${v.period != null ? `${v.period} d in ${v.detected} of ${v.seasons} seasons${v.reliable ? '' : ' (not reliable)'}` : `no period in ${v.seasons} seasons`}, rms beyond its errors ${v.rms_mmag} mmag (an upper bound).`).join(' ') : r.ztf_missed ? 'ZTF: not read (IRSA did not answer).' : 'ZTF: none (south of its sky, or too bright).'}${r.best ? ` Rotation period: **${r.best.period} d** (${r.best.source}).` : ''}`); }
for (const p of P) {
  L.push('', `## ${p.planet}${p.candidate ? ' (TESS candidate, not a confirmed planet)' : ''}`, '', '| Mission | Transits | Timed | Median error (min) | Rp/R★ | i (°) | b | a/R★ | T14 (h) | Depth (ppm) | Fit |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of p.missions) { const flat = r.fit && (r.fit.warnings || []).some((w) => /flat over the whole prior/.test(w)), f = flat ? { status: 'not constrained (the likelihood is flat)', converged: true, windows: r.fit.windows } : r.fit; L.push(`| ${r.mission} | ${r.transits} | ${r.shallow ? (r.shallow.mode === 'folded' ? `folded (SNR ${r.shallow.fold_snr})` : r.shallow.mode === 'sectors' ? 'part by part' : `not recovered${r.shallow.fold_snr ? ` (fold SNR ${r.shallow.fold_snr})` : ''}`) : r.timed} | ${r.median_err_min ?? '—'} | ${f ? pmv(f.rprs, 5) : '—'} | ${f ? pmv(f.inc, 2) : '—'} | ${f ? pmv(f.b, 3) : '—'} | ${f ? pmv(f.ars, 2) : '—'} | ${f ? pmv(f.t14_h, 3) : '—'} | ${f ? pmv(f.depth_ppm, 0) : '—'} | ${f ? `${f.status}${f.status === 'ok' && !f.converged ? ', not converged' : ''}, ${f.windows ?? 0} window${f.windows === 1 ? '' : 's'}` : 'not run'} |`); }
  for (const r of p.missions) if (r.shallow && r.shallow.ephemeris) L.push('', `${r.mission}: too shallow to time transit by transit; ${r.shallow.mode === 'folded' ? `all ${r.shallow.transits} transits folded at one period` : 'each part searched for its local period and phase'}: T0 ${r.shallow.ephemeris.t0.toFixed(5)} ± ${r.shallow.ephemeris.t0_err}, P ${r.shallow.ephemeris.per.toFixed(7)} ± ${r.shallow.ephemeris.per_err} d${r.shallow.fold_depth_ppm ? `, ${r.shallow.fold_depth_ppm} ppm in the fold` : ''}.`); else if (r.shallow) L.push('', `${r.mission}: too shallow to time transit by transit, and not recovered in the fold either${r.shallow.fold_snr ? ` (SNR ${r.shallow.fold_snr}; 7.1 and above the same search at other phases are needed)` : ''}.`);
  for (const r of p.missions) { if (r.refit_ephemeris) L.push('', `${r.mission}: the catalogue's period ran the transits more than a fifth of an orbit off; the times are counted on a line through the transits found.`); if (r.placed_passes) L.push('', `${r.mission}: the transits wander by more than a window; the windows were placed by the times measured so far (${r.placed_passes} pass${r.placed_passes > 1 ? 'es' : ''}).`); for (const w of (r.fit && r.fit.warnings) || []) L.push('', `${r.mission} fit: ${w}`); }
  const t = p.timing;
  if (t && t.per) { L.push('', `**All missions on one line:** ${t.n} times over ${(t.span_days / 365.25).toFixed(1)} yr; T0 ${t.t0.toFixed(6)} ± ${t.t0_err.toFixed(6)}, P ${t.per.toFixed(8)} ± ${t.per_err.toExponential(1)} d; χ²ᵣ ${t.chi2r}, scatter ${t.rms_min} min (median error ${t.median_err_min} min).${t.flags.length ? ` Flags: ${t.flags.join(', ')}.` : ' No flag.'}${t.ambiguous ? ` ${t.ambiguous} times are more than a quarter of the period from the line: their epoch count is not certain.` : ''}`);
    if (t.periodic && !t.flags.includes('periodic candidate')) L.push('', 'No period stands out in the O − C.');
    if (t.periodic && t.flags.includes('periodic candidate')) L.push('', `Strongest period in the O − C: ${t.periodic.period_days} d, half-amplitude ${t.periodic.amp_min} ± ${t.periodic.amp_err_min} min (a sinusoid: the real curve of a resonant pair is not one), false-alarm probability ${t.periodic.fap}${t.periodic.alias_risk ? ' (near the sampling: an alias is possible)' : ''}.`);
    if (t.quadratic && !t.flags.includes('periodic candidate')) L.push('', `${t.flags.includes('period change candidate') ? 'Period change (a candidate, not a detection; a companion\'s pull along the line of sight gives the same curve)' : 'Period change (not significant)'}: ${t.quadratic.dPdt_ms_yr} ± ${t.quadratic.err_ms_yr} ms/yr (ΔBIC ${t.quadratic.d_bic}).`);
    L.push('', `![O − C of ${p.planet}](figures/${planetFile(p.planet).replace(/\.json$/, '_oc.svg')})`); }
  else L.push('', `**Timing:** ${t && t.n ? `${t.n} time${t.n > 1 ? 's' : ''}: too few for a line` : 'no transit could be timed one by one'}.`);
  if (p.multi) { const u = p.multi, pm = (v, d) => `${v.value.toFixed(d)} +${(v.hi - v.value).toFixed(d)} −${(v.value - v.lo).toFixed(d)}`;
    L.push('', `**${u.missions.join(' and ')} in one fit** (${u.bands.map((b) => `${b.label} ${b.windows} transits`).join(', ')}; one Rp/R★, limb darkening per band): Rp/R★ ${pm(u.rprs, 5)}, i ${pm(u.inc, 2)}°, P ${u.per.value} d (+${(u.per.hi - u.per.value).toExponential(1)} −${(u.per.value - u.per.lo).toExponential(1)}), ${u.converged ? 'converged' : 'not converged'}. Each mission alone: ${u.single.map((x) => `${x.mission} ${x.rprs} ± ${x.rprs_err}`).join(', ')} (${Math.abs(u.rprs_between_missions_sigma)}σ apart).${u.warnings.filter((w) => /doubtful/.test(w)).map((w) => ' ' + w).join('')}`); }
  if (p.system_fit) { const u = p.system_fit, pm = (v, d) => `${v.value.toFixed(d)} +${(v.hi - v.value).toFixed(d)} −${(v.value - v.lo).toFixed(d)}`;
    L.push('', `**All ${u.planets} planets of the star in one fit** (${u.mission}; one stellar density, ${pm(u.rho_star, 3)} g/cm³, every a/R★ from it): Rp/R★ ${pm(u.rprs, 5)}, i ${pm(u.inc, 2)}°, b ${pm(u.b, 3)}, a/R★ ${pm(u.ars, 2)}${u.converged ? '' : ' (not converged: the uncertainties are approximate)'}.${u.warnings.length ? ' ' + u.warnings.join(' ') : ''}`); }
  if (p.joint && p.joint.status === 'ok') { const j = p.joint, c = j.catalogue || {}, pm2 = (v, d, u = '') => `${v.value.toFixed(d)} +${(v.hi - v.value).toFixed(d)} −${(v.value - v.lo).toFixed(d)}${u}`;
    L.push('', `**Transits and velocities in one fit** (${j.velocities} velocities: ${j.sets.map((v) => `${v.name}, ${v.n}`).join('; ')}${j.sets_left.length ? `; left out as too coarse for this planet: ${j.sets_left.join(', ')}` : ''}): ${j.detected ? `K ${pm2(j.k_ms, 2, ' m/s')}, mass ${pm2(j.mplanet, 4, ' M Jup')} (${j.mplanet_earth.value.toFixed(1)} M⊕)` : `${j.limit_only ? 'the sets are too coarse for this planet' : 'the amplitude is not measured'}: K < ${j.k_ms.upper95} m/s, mass < ${j.mplanet.upper95} M Jup (95%)${j.variation ? '; the velocities vary far beyond what the planet can cause (another star, or the sets\' own noise)' : ''}`}${j.ecc ? `, e ${pm2(j.ecc, 3)}${j.ecc.value > 2.45 * 0.5 * (j.ecc.hi - j.ecc.lo) ? `, ω ${pm2(j.omega.value < 0 ? { value: j.omega.value + 360, lo: j.omega.lo + 360, hi: j.omega.hi + 360 } : j.omega, 1, '°')}` : ` (consistent with zero: under ${j.ecc.upper95} at 95%)`}` : ', e held'}.${c.k_ms ? ` The catalogue: K ${c.k_ms} m/s${c.mass_mjup ? `, ${c.mass_mjup} M Jup` : ''}${c.ecc != null ? `, e ${c.ecc}` : ''}.` : ''}${j.others.length ? ` Also fitted as velocity signals: ${j.others.map((o) => `${o.name} (K ${o.k_ms.toFixed(1)} m/s)`).join(', ')}.` : ''}${j.converged ? '' : ' The sampler did not converge: the uncertainties are approximate.'}`); }
  else if (p.joint) L.push('', `**Velocities:** ${p.joint.status}.`);
  if (p.baseline && p.baseline.quadratic && (p.baseline.groups.literature || Object.keys(p.baseline.groups).length > 1)) { const b = p.baseline;
    L.push('', `**Long baseline:** ${b.n} times over ${b.span_years} yr (${Object.entries(b.groups).map(([k, v]) => `${k} ${v}`).join(', ')}): dP/dt ${b.quadratic.dPdt_ms_yr} ± ${b.quadratic.err_ms_yr} ms/yr (ΔBIC ${b.quadratic.d_bic}).${b.flags.length ? ` Flag: ${b.flags.join(', ')} (a candidate, not a detection: apsidal precession, a companion's pull and the star's acceleration along the line of sight give the same curve)${b.q_star ? `; as decay, Q′★ ${b.q_star.toExponential(2)}` : ''}.` : ` No flag${b.q_star_lower95 ? `; Q′★ above ${b.q_star_lower95.toExponential(1)} (95%) if the planet raises the tide` : ''}.`}`);
    if (p.baseline_figure) L.push('', `![All published times of ${p.planet}](figures/${planetFile(p.planet).replace(/\.json$/, '_baseline.svg')})`); }
  for (const r of p.missions) if (r.fold_rms_ppm != null) L.push('', `![${p.planet} folded, ${r.mission}](figures/${planetFile(p.planet).replace(/\.json$/, `_${r.mission.toLowerCase()}_fold.svg`)})`);
}
L.push('', '## Search with the known planets subtracted', '', 'A dip listed here is a candidate to look at, never a detection: the search\'s threshold is SNR 7.1, and a dip is listed only when it is isolated and above the same search on the light curve upside down.', '');
for (const r of R) { if (r.status) { L.push(`**${r.mission}:** ${r.status}.`, ''); continue; }
  L.push(`**${r.mission}:** ${r.subtracted.length ? r.subtracted.join(', ') + ' subtracted; ' : ''}${r.points.toLocaleString('en')} points over ${r.span_days} d, white noise ${r.white_ppm} ppm; periods ${r.pmin} to ${r.pmax} d; the periodogram's noise floor is SNR ${r.floor_snr}. ${r.listed.length ? `Listed: ${r.listed.map((d) => `${d.per} d (${d.depth_ppm} ppm, SNR ${d.snr}, ${d.transits} transits)`).join('; ')}.` : 'Nothing is listed.'}`, '');
  if (r.strongest.length) { L.push('| Strongest dips left | Depth (ppm) | Duration (h) | SNR | Transits | Read as |', '|---|---|---|---|---|---|'); for (const d of r.strongest) L.push(`| ${d.per} d | ${d.depth_ppm} | ${d.dur_h} | ${d.snr} | ${d.transits} | ${d.flag || ''}${d.note ? ` (${String(d.note).replace(/\|/g, '/')})` : ''} |`); L.push(''); }
  if (existsSync(join(root, 'figures', `residual_${r.combined ? 'combined' : r.mission.toLowerCase()}.svg`))) L.push(`![Periodogram, ${r.mission}](figures/residual_${r.combined ? 'combined' : r.mission.toLowerCase()}.svg)`, ''); }
L.push(attributionMarkdown());
writeFileSync(join(root, 'report.md'), L.join('\n') + '\n');
console.log(`  wrote system.json, report.md, times.csv (${csv.length - 1} times), ${readdirSync(join(root, 'figures')).length} figure files; ${((Date.now() - t0all) / 60000).toFixed(1)} min`);

// ---- the copy for the data repository: this host's files only, the products gzipped, no raw files and no logs ----
if (arg('--pack')) {
  // the packed copy is what the data repository and the survey page hold: it is replaced only when this run is more
  // extensive (compareSystems: nothing lost, something gained); otherwise this run goes to <pack>/_held/<host>/ with why
  const prev = read(join(arg('--pack'), slug, 'system.json')), cmp = compareSystems(prev, S), held = !cmp.replace;
  const dest = held ? join(arg('--pack'), '_held', slug) : join(arg('--pack'), slug), fileOf = planetFile; rmSync(dest, { recursive: true, force: true }); mkdirSync(dest, { recursive: true });
  if (held) { writeFileSync(join(dest, 'why.json'), JSON.stringify({ host, built: S.built, version: S.version, kept: prev && prev.version, better: cmp.better, worse: cmp.worse }, null, 1)); console.log(`  HELD: the packed record is kept (${cmp.worse.length ? 'this run loses: ' + cmp.worse.join('; ') : 'nothing gained'})${cmp.better.length ? '; it gains: ' + cmp.better.join('; ') : ''}`); }
  else if (prev) { rmSync(join(arg('--pack'), '_held', slug), { recursive: true, force: true }); console.log(`  replaces the packed record: ${cmp.better.join('; ')}`); }
  for (const f of ['system.json', 'report.md', 'times.csv']) cpSync(join(root, f), join(dest, f));
  for (const f of ['rotation.json', 'ztf_nights.csv.gz']) if (existsSync(join(root, f))) cpSync(join(root, f), join(dest, f));
  for (const d of ['timing', 'figures', 'stars', 'rv', 'joint', 'baseline', 'multi', 'system_fit', 'combined']) if (existsSync(join(root, d))) cpSync(join(root, d), join(dest, d), { recursive: true });
  for (const x of M) { const md = join(dest, x.m); for (const d of ['products', 'fit', 'timing']) mkdirSync(join(md, d), { recursive: true });
    for (const p of x.prods) { const f = fileOf(p.planet); if (existsSync(join(x.out, f))) writeFileSync(join(md, 'products', f + '.gz'), gzipSync(readFileSync(join(x.out, f))));
      for (const d of ['fit', 'timing']) if (existsSync(join(x.sv, d, f))) cpSync(join(x.sv, d, f), join(md, d, f)); }
    // a shallow planet's record and its stacked windows (what its fit and fold were made from)
    for (const p of x.prods) { const f = fileOf(p.planet); if (existsSync(join(x.sv, 'shallow', f))) { mkdirSync(join(md, 'shallow'), { recursive: true }); cpSync(join(x.sv, 'shallow', f), join(md, 'shallow', f)); }
      if (existsSync(join(x.sv, 'shallow', 'products', f))) { mkdirSync(join(md, 'shallow', 'products'), { recursive: true }); writeFileSync(join(md, 'shallow', 'products', f + '.gz'), gzipSync(readFileSync(join(x.sv, 'shallow', 'products', f)))); } }
    if (x.tic && existsSync(join(x.sv, 'residual', `${x.tic}.json`))) cpSync(join(x.sv, 'residual', `${x.tic}.json`), join(md, 'residual.json'));
    if (x.lc && existsSync(join(x.dir, 'lightcurve.csv.gz'))) cpSync(join(x.dir, 'lightcurve.csv.gz'), join(md, 'lightcurve.csv.gz')); }
  const size = (d) => readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? size(join(d, e.name)) : statSync(join(d, e.name)).size), 0);
  // the page file of this host (tools/survey/hostpage.mjs): what survey/?system=<host> shows
  if (!skip.has('page')) { const r = buildHostPage(dest); console.log(r.ok ? `  page.json.gz: ${(r.bytes / 1e3).toFixed(1)} kB (${r.mission})` : `  no page file: ${r.why}`); }
  // every transit of the host in bins, for the page's figures (transitmap.mjs)
  if (!skip.has('page')) { try { const r = buildTransitMap(dest); console.log(r.ok ? `  transits.json.gz: ${(r.bytes / 1e3).toFixed(1)} kB (${r.transits} transits)` : `  no transits file: ${r.why}`); } catch (e) { console.log(`  no transits file: ${e.message}`); } }
  console.log(`  packed ${dest}: ${(size(dest) / 1e6).toFixed(1)} MB`);
}
