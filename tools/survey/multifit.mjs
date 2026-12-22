// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// One planet's transits of several missions in one fit (TESS with Kepler or K2): one Rp/R★, inclination, period and T0,
// limb darkening of each mission's band under its own prior (src/core/surveyfit.js, globalFit with `also`; the bands
// of buildProblem). For a host of tools/survey/system.mjs:
//
//   node tools/survey/multifit.mjs --root /tmp/esl-systems/Kepler-9 [--missions tess,kepler,k2] [--only "Kepler-9 b"] [--max-seconds 900] [--redo]
//
// A planet enters when two or more missions have a global fit of its own windows (not a planet folded because it is too
// shallow to time). The mission with the narrowest Rp/R★ interval is the first band; the ephemeris prior is the line
// through every mission's times (<root>/timing/), each mission's windows are moved by its own measured timing
// variations as in fit.mjs. Writes <root>/multi/<planet>.json and <root>/multi.csv. One Rp/R★ for all bands: light of
// another star that differs between the missions' apertures is not modelled, and the record says so.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { globalFit, timingShifts } from '../../src/core/surveyfit.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';
import { planetFile } from '../../src/core/tessproducts.js';
import { starFor } from './starlc.mjs';

const has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const root = arg('--root'); if (!root) { console.error('--root <host folder of system.mjs>'); process.exit(2); }
const NAME = { tess: 'TESS', kepler: 'Kepler', k2: 'K2' }, BAND = { tess: 'TESS (approx.)', kepler: 'Kepler (approx.)', k2: 'Kepler (approx.)' };
const missions = arg('--missions', 'tess,kepler,k2').split(',').filter((m) => existsSync(join(root, m, 'out'))), read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const only = arg('--only') ? new Set(arg('--only').split(',').map((s) => planetFile(s.trim()))) : null, dirO = join(root, 'multi'); mkdirSync(dirO, { recursive: true });
const width = (f) => { const r = f.parameters && f.parameters.rprs; return r && r.median > 0 ? (r.hi - r.lo) / r.median : Infinity; };
const files = new Set(missions.flatMap((m) => (existsSync(join(root, m, 'survey', 'fit')) ? readdirSync(join(root, m, 'survey', 'fit')).filter((f) => f.endsWith('.json')) : [])));
let done = 0, skipped = 0;
for (const file of [...files].sort()) {
  if (only && !only.has(file)) continue;
  // the missions with a fit of this planet's own windows
  const parts = missions.map((m) => ({ m, fit: read(join(root, m, 'survey', 'fit', file)) })).filter((x) => x.fit && x.fit.status === 'ok' && !x.fit.stacked && existsSync(join(root, x.m, 'out', file))).sort((a, b) => width(a.fit) - width(b.fit));
  if (parts.length < 2) { skipped++; continue; }
  if (!has('--redo') && existsSync(join(dirO, file))) { done++; continue; }
  const t0 = Date.now(), first = parts[0];
  try {
    const prods = parts.map((x) => { const p = read(join(root, x.m, 'out', file)), s = starFor(p.tic, join(root, x.m, 'survey'), BAND[x.m]);
      // limb darkening of the survey's own star in this mission's band, as fit.mjs takes it
      if (s && s.ld) p.ld_prior = { ...(p.ld_prior || {}), law: 'quadratic', u: s.ld.u, sigma: (p.ld_prior && p.ld_prior.sigma) || 0.1 };
      p.mission = NAME[x.m]; let shifts = null; const t = read(join(root, x.m, 'survey', 'timing', file));
      if (t && t.candidate && t.oc) shifts = timingShifts(t.oc, p.windows.map((w) => w.epoch)).shifts;
      return { m: x.m, p, s, shifts, timing: t }; });
    const S = prods[0].s; if (!S) { console.log(`${first.fit.planet}: no stellar mass and radius`); skipped++; continue; }
    // the line through every mission's times, else the first band's own
    const T = read(join(root, 'timing', file)), e = (T && T.ephemeris) || (prods[0].timing && prods[0].timing.ephemeris) || null, eph = e ? { t0: e.t0, per: e.per, t0_err: e.t0_err, per_err: e.per_err } : null;
    const r = globalFit(prods[0].p, S.star, { ephemeris: eph, shifts: prods[0].shifts, also: prods.slice(1).map((x) => ({ product: x.p, shifts: x.shifts, label: NAME[x.m] })), maxSeconds: +arg('--max-seconds', 900) });
    const rec = { format: 'esl-survey-multifit', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: first.fit.planet, host: first.fit.host, tic: prods[0].p.tic, missions: prods.map((x) => NAME[x.m]), star: { ...S.star, from: S.how }, ephemeris_prior: T && T.ephemeris ? 'all missions\' times' : 'the first mission\'s timing',
      shifted: prods.filter((x) => x.shifts).map((x) => NAME[x.m]),
      // each mission's own fit beside it: Rp/R★ of the bands must agree if no other star's light differs between them
      single: parts.map((x) => ({ mission: NAME[x.m], rprs: x.fit.parameters.rprs, inc: x.fit.parameters.inc, converged: !!x.fit.converged })), ...r };
    if (r.status === 'ok') { for (const v of Object.values(rec.parameters)) for (const k of Object.keys(v)) v[k] = +v[k].toPrecision(12);
      // the single fits against one another, in their joined errors
      const a = rec.single[0].rprs, b = rec.single[1].rprs, sig = Math.hypot(0.5 * (a.hi - a.lo), 0.5 * (b.hi - b.lo)); rec.rprs_between_missions_sigma = sig > 0 ? +((a.median - b.median) / sig).toFixed(2) : null;
      if (Math.abs(rec.rprs_between_missions_sigma) > 3) rec.warnings = [...(rec.warnings || []), `The missions' own fits give Rp/R★ ${Math.abs(rec.rprs_between_missions_sigma)}σ apart (${rec.single[0].mission} ${a.median.toPrecision(4)}, ${rec.single[1].mission} ${b.median.toPrecision(4)}): one Rp/R★ for both is then doubtful (another star's light in one aperture, or spots).`]; }
    writeFileSync(join(dirO, file), JSON.stringify(rec)); done++;
    const p = r.parameters; console.log(`${rec.planet}: ${r.status}${r.status === 'ok' ? `, ${rec.missions.join(' + ')}, Rp/R★ ${p.rprs.median.toFixed(5)} ± ${(0.5 * (p.rprs.hi - p.rprs.lo)).toFixed(5)}, P ${p.per.median.toFixed(8)} ± ${(0.5 * (p.per.hi - p.per.lo)).toExponential(1)} d, ${r.converged ? 'converged' : 'not converged'}` : ''}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  } catch (err) { console.log(`${first.fit.planet}: failed (${err.message})`); writeFileSync(join(dirO, file), JSON.stringify({ format: 'esl-survey-multifit', version: SURVEY_VERSION, planet: first.fit.planet, status: 'failed', warnings: [String(err.message)] })); }
}
// the table
const q = (v, n = 9) => (v == null || !Number.isFinite(v) ? '' : String(+v.toPrecision(n))), rows = ['planet,host,tic,status,missions,windows,points,converged,rprs,rprs_lo,rprs_hi,inc,inc_lo,inc_hi,period_days,period_lo,period_hi,t0_bjd_tdb,t0_lo,t0_hi,rprs_between_missions_sigma'];
for (const f of readdirSync(dirO).filter((x) => x.endsWith('.json')).sort()) { const j = read(join(dirO, f)); if (!j) continue; const p = j.parameters || {}, three = (x, n) => (x ? [q(x.median, n), q(x.lo, n), q(x.hi, n)] : ['', '', '']);
  rows.push([`"${j.planet}"`, `"${j.host || ''}"`, j.tic ?? '', j.status, (j.missions || []).join('+'), j.windows ?? '', j.points ?? '', j.converged ? 1 : 0, ...three(p.rprs, 6), ...three(p.inc, 6), ...three(p.per, 11), ...three(p.t0, 13), j.rprs_between_missions_sigma ?? ''].join(',')); }
writeFileSync(join(root, 'multi.csv'), rows.join('\n') + '\n');
console.log(`${done} fits of several missions in ${dirO}, ${skipped} planets with one mission's fit only`);
