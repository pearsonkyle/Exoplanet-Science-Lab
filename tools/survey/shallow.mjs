// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A known planet too shallow to time transit by transit (src/core/shallow.js). Two treatments, and the data choose:
//   folded    one period through all the data, refined about the catalogue's: the plain case, a planet that keeps its
//             period. Taken when the fold is a detection (SNR 7.1 and above the same search at other phases).
//   sectors   each TESS sector searched on its own for the planet's local period and phase, the sectors' mid-times as
//             its O − C, the transits stacked at their local times: a planet whose timing variations smear the fold
//             (TOI-1408 c). Taken when at least three sectors and a third of them are above the control search and the
//             fold is under 0.7 of their mean depth.
//   none      neither: the planet is not recovered, and nothing is written but the numbers that say so.
//
//   node tools/survey/shallow.mjs --tic 364186197 --planet "TOI-1408 c" [--survey data-src/survey] [--width 0.035]
//        [--duration-hours H] [--period P] [--fit] [--max-seconds 3600] [--offline]
//        [--mission kepler|k2 --lc DIR --products DIR: that mission's light curves and timing products, from disk]
//   node tools/survey/shallow.mjs --list [--min-transits 15]     the planets this is for: products with a tenth or
//                                                                 fewer of their transits timed (tab-separated)
//   node tools/survey/shallow.mjs --all [--fit] [--threads 3] [--drop-lc] [--shard k/n] [--tics a,b] [--limit N stars] [--redo]
//        every planet of that list, star by star (resumable; a log per planet in <survey>/shallow/logs/)
//
// The star's other known planets are subtracted first at their measured times (loadStar, subtractedLightCurve), the
// planet itself is left in. The neighbour's O − C period, where the timing stage found one (<survey>/timing/), is the
// period of the sinusoid the stitched ephemeris allows. Writes <survey>/shallow/<planet>.json (the mode, the fold, the
// rows per sector, the control searches, the ephemeris, every transit's time) and, with --fit, <survey>/fit/<planet>.json
// in the fit stage's format (the star as the fit stage takes it: starFor). tools/survey/residual.mjs subtracts the
// planet at these times once the file exists. Light curves: data-src/tess/lc (ESL_LC_DIR for another folder). A
// sector's row is a detection of the known planet in that sector only when it is above what the same search gives at
// periods beside it (`threshold`); nothing here is a new planet.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadStar, starFor, REPO } from './starlc.mjs';
import { subtractedLightCurve } from '../../src/core/searchapi.js';
import { foldedEphemeris, localEphemerides, shallowMode, stitchEphemeris, linearRows, localTransits, stackedProduct } from '../../src/core/shallow.js';
import { centralDuration } from '../../src/core/transitsearch.js';
import { globalFit } from '../../src/core/surveyfit.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';
import { planetFile } from '../../src/core/tessproducts.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, dirP = join(REPO, 'data-src/tess/out');
// the planets this stage is for: confirmed planets with a product in which a tenth or fewer of the transits were timed
function shallowList(min) {
  const rows = [];
  for (const f of readdirSync(dirP).filter((x) => x.endsWith('.json')).sort()) { const j = read(join(dirP, f)), T = (j && j.times) || []; if (T.length < min || j.candidate) continue;
    const good = T.filter((t) => !(t.bad && t.bad.length)).length; if (good > 0.1 * T.length) continue;
    rows.push({ planet: j.planet, tic: j.tic, transits: T.length, timed: good, sectors: new Set(T.map((t) => t.sector)).size, per: j.shape && j.shape.per, depth_ppm: j.shape && j.shape.rprs ? Math.round(j.shape.rprs ** 2 * 1e6) : null }); }
  return rows;
}
if (has('--list')) {
  console.log('planet\ttic\ttransits\ttimed\tsectors\tperiod_d\tdepth_ppm');
  for (const r of shallowList(+arg('--min-transits', 15))) console.log([r.planet, r.tic, r.transits, r.timed, r.sectors, r.per ? r.per.toFixed(5) : '', r.depth_ppm ?? ''].join('\t'));
  process.exit(0);
}
if (has('--all')) {
  // one star at a time per thread (its light curves are read once from MAST and, with --drop-lc, deleted when its
  // planets are done); a planet with a file in <survey>/shallow/ is skipped unless --redo
  const out = arg('--survey', join(REPO, 'data-src/survey')), lcDir = process.env.ESL_LC_DIR || join(REPO, 'data-src/tess/lc'), logs = join(out, 'shallow', 'logs'); mkdirSync(logs, { recursive: true });
  let list = shallowList(+arg('--min-transits', 15)).filter((r) => has('--redo') || !existsSync(join(out, 'shallow', planetFile(r.planet))));
  if (arg('--tics')) { const want = new Set(arg('--tics').split(',').map(Number)); list = list.filter((r) => want.has(r.tic)); }
  if (arg('--shard')) { const [k, m] = arg('--shard').split('/').map(Number); list = list.filter((r) => r.tic % m === k - 1); }
  const stars = [...new Set(list.map((r) => r.tic))].slice(0, arg('--limit') ? +arg('--limit') : undefined), nT = Math.max(1, +arg('--threads', 3)), t0 = Date.now(), count = { sectors: 0, folded: 0, none: 0, failed: 0 };
  console.log(`${list.length} planets of ${stars.length} stars, ${nT} at a time`);
  const pass = ['--survey', out, ...(has('--fit') ? ['--fit'] : []), ...(has('--offline') ? ['--offline'] : []), ...['--max-seconds', '--width'].flatMap((k) => (arg(k) ? [k, arg(k)] : []))];
  const one = (r, again = false) => new Promise((done) => { const ch = spawn(process.execPath, [fileURLToPath(import.meta.url), '--tic', String(r.tic), '--planet', r.planet, ...pass]); let txt = ''; ch.stdout.on('data', (d) => (txt += d)); ch.stderr.on('data', (d) => (txt += d));
    ch.on('close', (code) => { writeFileSync(join(logs, planetFile(r.planet).replace(/\.json$/, '.log')), txt); const rec = read(join(out, 'shallow', planetFile(r.planet))), mode = code === 0 && rec ? rec.mode : 'failed'; if (again || !list.some((q) => q.tic === r.tic && q !== r)) count[mode]++; console.log(`${r.planet}${again ? ' (second pass)' : ''}: ${mode}${rec && rec.fold ? `, fold SNR ${rec.fold.snr}` : ''}${code ? ` (${txt.trim().split('\n').pop()})` : ''}`); done(); }); });
  let k = 0;
  await Promise.all(Array.from({ length: nT }, async () => { while (k < stars.length) { const tic = stars[k++]; const mine = list.filter((q) => q.tic === tic); for (const r of mine) await one(r);
    // several shallow planets of one star: each is subtracted at its own record when the others are searched, so a
    // second pass, once every one has a record, makes the result independent of the order
    if (mine.length > 1) for (const r of mine) await one(r, true);
    if (has('--drop-lc')) rmSync(join(lcDir, String(tic)), { recursive: true, force: true }); } }));
  console.log(`done in ${((Date.now() - t0) / 60000).toFixed(1)} min: ${count.folded} folded, ${count.sectors} by sectors, ${count.none} not recovered, ${count.failed} failed`);
  process.exit(0);
}
const tic = arg('--tic'), name = arg('--planet'); if (!tic || !name) { console.error('--tic N --planet "NAME"   (or --list)'); process.exit(2); }
const out = arg('--survey', join(REPO, 'data-src/survey')), file = planetFile(name);
// the star without this planet's own earlier result here: the search starts from the catalogue's ephemeris
// another mission's light curves (tools/survey/system.mjs): --mission kepler|k2 --lc DIR --products DIR, always from disk
const MISSION = arg('--mission', 'tess'), dirOwn = arg('--products') || dirP;
const S = await loadStar(tic, { fetch: !has('--offline') && MISSION === 'tess', survey: out, skipShallow: name, mission: MISSION, lc: arg('--lc') || process.env.ESL_LC_DIR || null, products: arg('--products') || null }), target = S.known.find((k) => k.name === name);
if (!target) { console.error(`${name} is not a known transiting planet of TIC ${tic}: ${S.known.map((k) => k.name).join(', ')}`); process.exit(1); }
if (!S.parts.length) { console.error(`no light curves of TIC ${tic}${has('--offline') ? ' on disk' : ''}`); process.exit(1); }
const others = S.known.filter((k) => k !== target && k.kind === 'planet');
// (a neighbour with fewer than three transits cannot be subtracted: its windows are masked, `keep`)
const { L, keep, masked } = subtractedLightCurve({ parts: S.parts }, others, { rho: S.rho }), nMasked = keep.reduce((a, v) => a + (v ? 0 : 1), 0);
const ranges = S.parts.map((p) => { let a = Infinity, b = -Infinity; for (const x of p.t) if (Number.isFinite(x)) { if (x < a) a = x; if (x > b) b = x; } return { sector: p.sector, a, b }; }).sort((x, y) => x.a - y.a);
const per = +arg('--period', target.period), dur = arg('--duration-hours') ? +arg('--duration-hours') / 24 : target.duration_hours > 0 ? target.duration_hours / 24 : centralDuration(per, S.rho), width = +arg('--width', 0.035);
console.log(`${name} (TIC ${tic}): ${ranges.length} sectors, ${L.t.length} points; ${others.map((k) => k.name).join(', ') || 'no other planet'} subtracted${nMasked ? ` (${masked.filter((m) => m.removed === 'masked').map((m) => m.name).join(', ')} masked: ${nMasked} points)` : ''}; duration ${(dur * 24).toFixed(2)} h`);

// one period through all the data
const fold = foldedEphemeris(L, { per, t0: target.t0, dur, keep });
if (fold) console.log(`folded at one period: P ${fold.per.toFixed(6)} ± ${fold.per_err.toFixed(6)} d (catalogue ${per}), T0 ${fold.t0.toFixed(4)} ± ${(fold.t0_err * 1440).toFixed(0)} min, ${(fold.depth * 1e6).toFixed(0)} ± ${(fold.err * 1e6).toFixed(0)} ppm, SNR ${fold.snr.toFixed(1)} over ${fold.transits} transits${fold.set_aside ? ` (${fold.set_aside} that stand out from the others set aside)` : ''} (the same search at other phases: ${fold.control.max.toFixed(1)})${fold.detected ? '' : '  not a detection'}`);
// sector by sector
const loc = localEphemerides(L, ranges, { per, width, dur, keep });
console.log(`sector by sector, ${(per * (1 - width)).toFixed(4)} to ${(per * (1 + width)).toFixed(4)} d:`);
for (const r of loc.rows) console.log(`  S${r.sector}: P ${r.per.toFixed(4)} ± ${r.per_err.toFixed(4)} d, tc ${r.tc.toFixed(4)} ± ${(r.tc_err * 1440).toFixed(0)} min, ${(r.depth * 1e6).toFixed(0)} ± ${(r.err * 1e6).toFixed(0)} ppm, SNR ${r.snr.toFixed(1)} (${r.transits} transits; control ${r.control_snr == null ? '-' : r.control_snr.toFixed(1)})${r.contaminated ? '  something else dips in this sector' : r.detected ? '' : '  not above the control'}`);
if (loc.control) console.log(`control (the same search beside the planet's period): median SNR ${loc.control.median.toFixed(1)}, largest ${loc.control.max.toFixed(1)} over ${loc.control.n}${loc.control.outliers ? ` (${loc.control.outliers} far above the rest left out)` : ''}; ${loc.detected} of ${loc.rows.length} sectors above it`);
const mode = shallowMode(loc, fold);
if (fold && fold.single_snr >= 5) console.log(`  one transit alone reaches SNR ${fold.single_snr.toFixed(1)}: its transits could be timed one by one, which the timing stage did not manage (timing variations larger than its window?)`);
console.log(mode === 'sectors' ? 'treated sector by sector: the fold at one period loses the signal' : mode === 'folded' ? 'treated as one period: the fold is a detection' : 'not recovered: neither the fold nor the sectors are above their controls');

// the ephemeris: stitched through the sectors (with the neighbour's O − C period as a sinusoid), or the fold's
let ttvP = arg('--ttv-period') ? +arg('--ttv-period') : null, ttvFrom = ttvP ? 'given' : null, eph = null, rows = null;
if (mode === 'sectors') {
  if (!ttvP) for (const k of others) { const t = read(join(out, 'timing', planetFile(k.name))); if (t && t.periodic && t.periodic.period_days > 0 && (t.flags || []).some((f) => /periodic/.test(f))) { ttvP = t.periodic.period_days; ttvFrom = `${k.name}'s O−C`; break; } }
  eph = stitchEphemeris(loc.rows, { ttv_period: ttvP }); rows = loc.rows;
  if (eph) {
    console.log(`linear ephemeris through ${eph.n} sectors: P ${eph.per.toFixed(6)} ± ${eph.per_err.toFixed(6)} d, T0 ${eph.t0.toFixed(4)}; scatter ${eph.rms_min.toFixed(0)} min${eph.ttv ? ` about a line and a sinusoid of ${eph.ttv.period_days.toFixed(1)} d (${ttvFrom}), half-amplitude ${eph.ttv.amp_min.toFixed(0)} min` : ''}`);
    console.log(`  O−C by sector (min): ${eph.rows.map((r) => `S${r.sector} ${r.oc_min >= 0 ? '+' : ''}${r.oc_min.toFixed(0)}`).join(', ')}`);
    for (const a of eph.alternatives) console.log(`  another cycle count (${a.cycles_differ >= 0 ? '+' : ''}${a.cycles_differ} orbits over the span): P ${a.per.toFixed(6)} d, scatter ${a.rms_min.toFixed(0)} min`);
    if (eph.ambiguous) console.log('  the cycle count across the gaps is not settled: another fits within 20% of the best');
  }
} else if (mode === 'folded') { eph = { t0: fold.t0, per: fold.per, per_err: fold.per_err, t0_err: fold.t0_err }; rows = linearRows(ranges, eph); }
const transits = eph ? localTransits(rows, L.t[0], L.t[L.t.length - 1]) : [], q = (v, d) => (Number.isFinite(v) ? +v.toFixed(d) : null);
const rec = { format: 'esl-survey-shallow', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: name, host: S.K.host, tic: +tic, mode, subtracted: others.map((k) => k.name),
  catalogue: { per, t0: target.t0, duration_hours: +(dur * 24).toFixed(3) },
  fold: fold && { per: q(fold.per, 7), per_err: +fold.per_err.toPrecision(3), t0: q(fold.t0, 5), t0_err: +fold.t0_err.toPrecision(3), depth: +fold.depth.toPrecision(4), err: +fold.err.toPrecision(3), snr: q(fold.snr, 2), transits: fold.transits, set_aside: fold.set_aside, single_snr: q(fold.single_snr, 2), control_snr: q(fold.control.max, 2), detected: fold.detected },
  searched: { from: +(per * (1 - width)).toFixed(5), to: +(per * (1 + width)).toFixed(5) }, sectors: loc.rows.map((r) => ({ ...r, a: q(r.a, 4), b: q(r.b, 4), per: q(r.per, 5), per_err: q(r.per_err, 5), tc: q(r.tc, 5), tc_err: q(r.tc_err, 5), depth: +r.depth.toPrecision(4), err: +r.err.toPrecision(3), snr: q(r.snr, 2), control_snr: q(r.control_snr, 2) })),
  control: loc.control && { median: q(loc.control.median, 2), max: q(loc.control.max, 2), n: loc.control.n, outliers: loc.control.outliers }, threshold: q(loc.threshold, 2), detected: loc.detected,
  ephemeris: !eph ? null : mode === 'folded' ? { t0: q(eph.t0, 6), per: q(eph.per, 7), per_err: +eph.per_err.toPrecision(3), t0_err: +eph.t0_err.toPrecision(3) }
    : { t0: q(eph.t0, 6), per: q(eph.per, 7), per_err: +eph.per_err.toPrecision(3), rms_min: q(eph.rms_min, 1), n: eph.n, ttv: eph.ttv && { period_days: q(eph.ttv.period_days, 2), amp_min: q(eph.ttv.amp_min, 1), phase: q(eph.ttv.phase, 4), t_ref: q(eph.ttv.t_ref, 5), from: ttvFrom }, ambiguous: eph.ambiguous, alternatives: eph.alternatives.map((a) => ({ per: q(a.per, 7), rms_min: q(a.rms_min, 1), cycles_differ: a.cycles_differ })),
      oc: eph.rows.map((r) => ({ sector: r.sector, epoch: r.epoch, t: q(r.tc, 5), oc_min: q(r.oc_min, 1), err_min: q(r.err_min, 1), model_min: q(r.model_min, 1), local_period: q(r.per, 5), snr: q(r.snr, 2), detected: r.detected })) },
  transits: transits.map((x) => q(x.tc, 5)) };
mkdirSync(join(out, 'shallow', 'products'), { recursive: true }); writeFileSync(join(out, 'shallow', file), JSON.stringify(rec)); console.log('wrote', join(out, 'shallow', file), eph ? `(${transits.length} transits)` : '(no ephemeris)');
// an earlier run's fit of this planet is this stage's only when it says so: a planet no longer recovered loses it
const fitF = join(out, 'fit', file), prodF = join(out, 'shallow', 'products', file), old = read(fitF);
if (!eph && old && old.stacked) { rmSync(fitF); rmSync(prodF, { force: true }); console.log('removed the earlier fit of this planet'); }

if (has('--fit') && eph) {
  const st = starFor(tic, out); if (!st) { console.error('no stellar mass and radius: no fit'); process.exit(1); }
  const own = read(join(dirOwn, file)) || {}, sh = own.shape || {}, depth0 = mode === 'folded' ? fold.depth : loc.rows.reduce((a, r) => a + r.depth, 0) / loc.rows.length;
  const { product, shifts, transits: nW } = stackedProduct(L, rows, eph, { dur, planet: name, host: S.K.host, tic: +tic, shape: { rprs: sh.rprs > 0 ? sh.rprs : Math.sqrt(Math.max(1e-6, depth0)), inc: sh.inc, ecc: 0, omega: 90 }, ld_prior: own.ld_prior || null, keep });
  console.log(`fitting ${nW} windows${mode === 'sectors' ? ' at their local times (the departures from the line taken out)' : ''}…`);
  const r = globalFit(product, st.star, { ephemeris: { t0: eph.t0, per: eph.per, t0_err: mode === 'folded' ? Math.max(eph.t0_err, 2 / 1440) : Math.max(eph.rms_min / 1440 / Math.sqrt(eph.n), 2 / 1440), per_err: eph.per_err }, shifts: mode === 'sectors' ? shifts : null, maxSeconds: +arg('--max-seconds', 3600), ecc: 0, omega: 90 });
  const fit = { format: 'esl-survey-fit', version: SURVEY_VERSION, built: rec.built, planet: name, host: S.K.host, tic: +tic, star: { ...st.star, from: st.how }, ephemeris_prior: mode === 'sectors' ? 'sectors\' local ephemerides (shallow.mjs)' : 'the fold at one period (shallow.mjs)', timing_flags: [],
    stacked: { mode, sectors: loc.rows.length, detected: loc.detected, fold_snr: rec.fold && rec.fold.snr, note: mode === 'sectors' ? 'Each transit is placed at its sector\'s local ephemeris, chosen on the same data: the depth is biased high.' : 'No single transit could be timed: all are fitted at one period, and timing variations, if any, make the transit shallower and longer.' }, ...r };
  if (r.status === 'ok') { for (const v of Object.values(fit.parameters)) for (const k of Object.keys(v)) v[k] = +v[k].toPrecision(12); const p = r.parameters; console.log(`  Rp/R★ ${p.rprs.median.toFixed(5)} (+${(p.rprs.hi - p.rprs.median).toFixed(5)} −${(p.rprs.median - p.rprs.lo).toFixed(5)}), i ${p.inc.median.toFixed(2)}°, b ${p.b.median.toFixed(3)}, depth ${p.depth_ppm.median.toFixed(0)} ppm, T14 ${p.t14_h.median.toFixed(2)} h, ${r.windows} windows, ${r.points} points, ${r.seconds.toFixed(0)} s${r.converged ? '' : ' (not converged)'}`); }
  else console.log('  fit:', r.status);
  // the product the fit read, kept beside it so the page's fold can be rebuilt (compile.mjs: globalFold)
  mkdirSync(join(out, 'fit'), { recursive: true }); writeFileSync(fitF, JSON.stringify(fit));
  writeFileSync(prodF, JSON.stringify({ ...product, shifts: mode === 'sectors' ? [...shifts.entries()] : [] }));
  console.log('wrote', fitF);
}
