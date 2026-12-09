// A known planet too shallow to time transit by transit, whose transits do not keep one period (src/core/shallow.js):
// each TESS sector searched on its own for the planet's local period and phase, the sectors' mid-times as its O − C,
// and the transits stacked at their local times and fitted like any other planet.
//
//   node tools/survey/shallow.mjs --tic 364186197 --planet "TOI-1408 c" [--survey data-src/survey] [--width 0.035]
//        [--duration-hours H] [--period P] [--fit] [--max-seconds 3600]
//
// The star's other known planets are subtracted first at their measured times (loadStar, subtractedLightCurve), the
// planet itself is left in. The neighbour's O − C period, where the timing stage found one (<survey>/timing/), is the
// period of the sinusoid the stitched ephemeris allows. Writes <survey>/shallow/<planet>.json (the rows per sector,
// the control search, the stitched ephemeris, every transit's local time) and, with --fit, <survey>/fit/<planet>.json
// in the fit stage's format (the star's mass and radius as another fit of the same star took them, else the archive's).
// tools/survey/residual.mjs subtracts the planet at these times once the file exists. Light curves: data-src/tess/lc
// (ESL_LC_DIR for another folder). A sector's row is a detection of the known planet in that sector only when it is
// above what the same search gives at periods beside it (`threshold`); nothing here is a new planet.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStar, REPO } from './starlc.mjs';
import { subtractedLightCurve } from '../../src/core/searchapi.js';
import { localEphemerides, stitchEphemeris, localTransits, stackedProduct } from '../../src/core/shallow.js';
import { centralDuration } from '../../src/core/transitsearch.js';
import { globalFit } from '../../src/core/surveyfit.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const tic = arg('--tic'), name = arg('--planet'); if (!tic || !name) { console.error('--tic N --planet "NAME"'); process.exit(2); }
const out = arg('--survey', join(REPO, 'data-src/survey')), read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, fileOf = (n) => n.replace(/[^A-Za-z0-9+-]+/g, '_') + '.json';
const S = await loadStar(tic, { fetch: !has('--offline') }), target = S.known.find((k) => k.name === name);
if (!target) { console.error(`${name} is not a known transiting planet of TIC ${tic}: ${S.known.map((k) => k.name).join(', ')}`); process.exit(1); }
const others = S.known.filter((k) => k !== target && k.kind === 'planet');
const { L } = subtractedLightCurve({ parts: S.parts }, others, { rho: S.rho });
const ranges = S.parts.map((p) => { let a = Infinity, b = -Infinity; for (const x of p.t) if (Number.isFinite(x)) { if (x < a) a = x; if (x > b) b = x; } return { sector: p.sector, a, b }; }).sort((x, y) => x.a - y.a);
const per = +arg('--period', target.period), dur = arg('--duration-hours') ? +arg('--duration-hours') / 24 : target.duration_hours > 0 ? target.duration_hours / 24 : centralDuration(per, S.rho), width = +arg('--width', 0.035);
console.log(`${name} (TIC ${tic}): ${ranges.length} sectors, ${L.t.length} points; ${others.map((k) => k.name).join(', ') || 'no other planet'} subtracted; searched ${(per * (1 - width)).toFixed(4)} to ${(per * (1 + width)).toFixed(4)} d, duration ${(dur * 24).toFixed(2)} h`);
const loc = localEphemerides(L, ranges, { per, width, dur });
for (const r of loc.rows) console.log(`  S${r.sector}: P ${r.per.toFixed(4)} ± ${r.per_err.toFixed(4)} d, tc ${r.tc.toFixed(4)} ± ${(r.tc_err * 1440).toFixed(0)} min, ${(r.depth * 1e6).toFixed(0)} ± ${(r.err * 1e6).toFixed(0)} ppm, SNR ${r.snr.toFixed(1)} (${r.transits} transits; control ${r.control_snr == null ? '-' : r.control_snr.toFixed(1)})${r.detected ? '' : '  not above the control'}`);
console.log(`control (the same search beside the planet's period): median SNR ${loc.control.median.toFixed(1)}, largest ${loc.control.max.toFixed(1)} over ${loc.control.n}; ${loc.detected} of ${loc.rows.length} sectors above it`);
// the neighbour's O − C period (the timing stage's periodic term), for the sinusoid of the stitched ephemeris
let ttvP = arg('--ttv-period') ? +arg('--ttv-period') : null, ttvFrom = ttvP ? 'given' : null;
if (!ttvP) for (const k of others) { const t = read(join(out, 'timing', fileOf(k.name))); if (t && t.periodic && t.periodic.period_days > 0 && (t.flags || []).some((f) => /periodic/.test(f))) { ttvP = t.periodic.period_days; ttvFrom = `${k.name}'s O−C`; break; } }
const eph = stitchEphemeris(loc.rows, { ttv_period: ttvP }) || stitchEphemeris(loc.rows, { ttv_period: ttvP, all: true });
if (eph) {
  console.log(`linear ephemeris through ${eph.n} sectors: P ${eph.per.toFixed(6)} ± ${eph.per_err.toFixed(6)} d, T0 ${eph.t0.toFixed(4)}; scatter ${eph.rms_min.toFixed(0)} min${eph.ttv ? ` about a line and a sinusoid of ${eph.ttv.period_days.toFixed(1)} d (${ttvFrom}), half-amplitude ${eph.ttv.amp_min.toFixed(0)} min` : ''}`);
  console.log(`  O−C by sector (min): ${eph.rows.map((r) => `S${r.sector} ${r.oc_min >= 0 ? '+' : ''}${r.oc_min.toFixed(0)}`).join(', ')}`);
  for (const a of eph.alternatives) console.log(`  another cycle count (${a.cycles_differ >= 0 ? '+' : ''}${a.cycles_differ} orbits over the span): P ${a.per.toFixed(6)} d, scatter ${a.rms_min.toFixed(0)} min`);
  if (eph.ambiguous) console.log('  the cycle count across the gaps is not settled: another fits within 20% of the best');
}
const transits = localTransits(loc.rows, L.t[0], L.t[L.t.length - 1]);
const rec = { format: 'esl-survey-shallow', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: name, host: S.K.host, tic: +tic, subtracted: others.map((k) => k.name),
  catalogue: { per, t0: target.t0, duration_hours: +(dur * 24).toFixed(3) }, searched: { from: +(per * (1 - width)).toFixed(5), to: +(per * (1 + width)).toFixed(5) }, sectors: loc.rows.map((r) => ({ ...r, a: +r.a.toFixed(4), b: +r.b.toFixed(4), per: +r.per.toFixed(5), per_err: +r.per_err.toFixed(5), tc: +r.tc.toFixed(5), tc_err: +r.tc_err.toFixed(5), depth: +r.depth.toPrecision(4), err: +r.err.toPrecision(3), snr: +r.snr.toFixed(2), control_snr: r.control_snr == null ? null : +r.control_snr.toFixed(2) })),
  control: loc.control && { median: +loc.control.median.toFixed(2), max: +loc.control.max.toFixed(2), n: loc.control.n }, threshold: +loc.threshold.toFixed(2), detected: loc.detected,
  ephemeris: eph ? { t0: +eph.t0.toFixed(6), per: +eph.per.toFixed(7), per_err: +eph.per_err.toPrecision(3), rms_min: +eph.rms_min.toFixed(1), n: eph.n, ttv: eph.ttv && { period_days: +eph.ttv.period_days.toFixed(2), amp_min: +eph.ttv.amp_min.toFixed(1), phase: +eph.ttv.phase.toFixed(4), t_ref: +eph.ttv.t_ref.toFixed(5), from: ttvFrom }, ambiguous: eph.ambiguous, alternatives: eph.alternatives.map((a) => ({ per: +a.per.toFixed(7), rms_min: +a.rms_min.toFixed(1), cycles_differ: a.cycles_differ })),
    oc: eph.rows.map((r) => ({ sector: r.sector, epoch: r.epoch, t: +r.tc.toFixed(5), oc_min: +r.oc_min.toFixed(1), err_min: +r.err_min.toFixed(1), model_min: +r.model_min.toFixed(1), local_period: +r.per.toFixed(5), snr: +r.snr.toFixed(2), detected: r.detected })) } : null,
  transits: transits.map((x) => +x.tc.toFixed(5)) };
mkdirSync(join(out, 'shallow'), { recursive: true }); writeFileSync(join(out, 'shallow', fileOf(name)), JSON.stringify(rec)); console.log('wrote', join(out, 'shallow', fileOf(name)), `(${transits.length} transits at local times)`);

if (has('--fit') && eph) {
  // the star as another fit of this star took it (fit.mjs: SED radius where it holds), else the archive's mass and radius
  let star = null, how = null;
  if (existsSync(join(out, 'fit'))) for (const f of readdirSync(join(out, 'fit'))) { const j = read(join(out, 'fit', f)); if (j && String(j.tic) === String(tic) && j.star && j.star.mstar) { star = { mstar: j.star.mstar, rstar: j.star.rstar }; how = j.star.from; break; } }
  if (!star) { const nea = read(join(REPO, 'public/catalog-table/nea.json')), C = nea.columns.map((c) => c[0]), cell = (x) => (Array.isArray(x) ? x[0] : x), r = nea.rows.find((q) => String(cell(q[C.indexOf('tic_id')]) || '').replace(/\D/g, '') === String(tic)); if (r) { const M = cell(r[C.indexOf('st_mass')]), R = cell(r[C.indexOf('st_rad')]); if (M > 0 && R > 0) { star = { mstar: [M, 0.1 * M], rstar: [R, 0.05 * R] }; how = 'archive'; } } }
  if (!star) { console.error('no stellar mass and radius: no fit'); process.exit(1); }
  const own = read(join(REPO, 'data-src/tess/out', fileOf(name))) || {}, sh = own.shape || {};
  const { product, shifts, transits: nW } = stackedProduct(L, loc.rows, eph, { dur, planet: name, host: S.K.host, tic: +tic, shape: { rprs: sh.rprs > 0 ? sh.rprs : Math.sqrt(Math.max(1e-6, loc.rows.reduce((a, r) => a + r.depth, 0) / loc.rows.length)), inc: sh.inc, ecc: 0, omega: 90 }, ld_prior: own.ld_prior || null });
  console.log(`fitting ${nW} windows at their local times (the departures from the line taken out)…`);
  const r = globalFit(product, star, { ephemeris: { t0: eph.t0, per: eph.per, t0_err: Math.max(eph.rms_min / 1440 / Math.sqrt(eph.n), 2 / 1440), per_err: eph.per_err }, shifts, maxSeconds: +arg('--max-seconds', 3600), ecc: 0, omega: 90 });
  const fit = { format: 'esl-survey-fit', version: SURVEY_VERSION, built: rec.built, planet: name, host: S.K.host, tic: +tic, star: { ...star, from: how }, ephemeris_prior: 'sectors\' local ephemerides (shallow.mjs)', timing_flags: [], stacked: { sectors: loc.rows.length, detected: loc.detected, note: 'Each transit is placed at its sector\'s local ephemeris, chosen on the same data: the depth is biased high.' }, ...r };
  if (r.status === 'ok') { for (const v of Object.values(fit.parameters)) for (const k of Object.keys(v)) v[k] = +v[k].toPrecision(12); const p = r.parameters; console.log(`  Rp/R★ ${p.rprs.median.toFixed(5)} (+${(p.rprs.hi - p.rprs.median).toFixed(5)} −${(p.rprs.median - p.rprs.lo).toFixed(5)}), i ${p.inc.median.toFixed(2)}°, b ${p.b.median.toFixed(3)}, depth ${p.depth_ppm.median.toFixed(0)} ppm, T14 ${p.t14_h.median.toFixed(2)} h, ${r.windows} windows, ${r.points} points, ${r.seconds.toFixed(0)} s${r.converged ? '' : ' (not converged)'}`); }
  else console.log('  fit:', r.status);
  // the product the fit read, kept beside it so the page's fold can be rebuilt (compile.mjs: globalFold)
  mkdirSync(join(out, 'fit'), { recursive: true }); writeFileSync(join(out, 'fit', fileOf(name)), JSON.stringify(fit));
  mkdirSync(join(out, 'shallow', 'products'), { recursive: true }); writeFileSync(join(out, 'shallow', 'products', fileOf(name)), JSON.stringify({ ...product, shifts: [...shifts.entries()] }));
  console.log('wrote', join(out, 'fit', fileOf(name)));
}
