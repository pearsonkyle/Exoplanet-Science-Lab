// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Every transiting planet of one star in one fit, per mission (src/core/surveyfit.js systemFit): each planet's windows
// model that planet only, the star is shared, so every planet's a/R★ follows from one stellar density by Kepler's law
// and the limb darkening is one pair. For a host of tools/survey/system.mjs:
//
//   node tools/survey/sysfit.mjs --root /tmp/esl-systems/Kepler-9 [--missions tess,kepler,k2] [--max-seconds 3600] [--redo]
//        [--max-points 20000: shared by the planets] [--nlive 150]. Each planet's Rp/R★, P and T0 are bounded at ±10σ of
//        its own fit (Kepler-9's three planets, 35,000 points and no bounds, did not sample in 30 min)
//
// A planet enters with the windows its own fit used: a fit of its timed windows (<mission>/out/<planet>.json, moved
// by its measured timing variations as in fit.mjs) or the shallow stage's stacked windows (<mission>/survey/shallow/
// products/, at their local times when found sector by sector). Its ephemeris prior is that fit's. Two planets or more
// with such a fit in a mission: writes <root>/system_fit/<mission>.json. Circular orbits; planets that do not transit
// (velocity signals) are not in it.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { systemFit, timingShifts } from '../../src/core/surveyfit.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';
import { starFor } from './starlc.mjs';

const has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const root = arg('--root'); if (!root) { console.error('--root <host folder of system.mjs>'); process.exit(2); }
const NAME = { tess: 'TESS', kepler: 'Kepler', k2: 'K2' }, BAND = { tess: 'TESS (approx.)', kepler: 'Kepler (approx.)', k2: 'Kepler (approx.)' };
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, dirO = join(root, 'system_fit');
const missions = arg('--missions', 'tess,kepler,k2').split(',').filter((m) => existsSync(join(root, m, 'survey', 'fit')));
for (const m of missions) {
  const out = join(dirO, `${m}.json`); if (!has('--redo') && existsSync(out)) { console.log(`${NAME[m]}: done before`); continue; }
  const sv = join(root, m, 'survey'), entries = [];
  for (const file of readdirSync(join(sv, 'fit')).filter((f) => f.endsWith('.json')).sort()) {
    const fit = read(join(sv, 'fit', file)); if (!fit || fit.status !== 'ok') continue;
    let product, shifts = null, eph = null;
    if (fit.stacked) { product = read(join(sv, 'shallow', 'products', file)); if (!product) continue; if (product.shifts && product.shifts.length && fit.stacked.mode === 'sectors') shifts = new Map(product.shifts);
      const sh = read(join(sv, 'shallow', file)); if (sh && sh.ephemeris) eph = { t0: sh.ephemeris.t0, per: sh.ephemeris.per, t0_err: sh.ephemeris.t0_err || 2 / 1440, per_err: sh.ephemeris.per_err }; }
    else { product = read(join(root, m, 'out', file)); if (!product) continue; const t = read(join(sv, 'timing', file));
      if (t && t.ephemeris) eph = { t0: t.ephemeris.t0, per: t.ephemeris.per, t0_err: t.ephemeris.t0_err, per_err: t.ephemeris.per_err };
      if (t && t.candidate && t.oc) shifts = timingShifts(t.oc, product.windows.map((w) => w.epoch)).shifts; }
    const P = fit.parameters, band = (x, n = 10) => { const h = 0.5 * (x.hi - x.lo); return h > 0 ? [x.median - n * h, x.median + n * h] : null; };
    entries.push({ file, product, shifts, ephemeris: eph, stacked: !!fit.stacked, fit, around: { rprs: band(P.rprs), per: band(P.per), t0: band(P.t0) } });
  }
  if (entries.length < 2) { console.log(`${NAME[m]}: ${entries.length} planet with a fit: no system fit`); continue; }
  const tic = entries[0].product.tic, S = starFor(tic, sv, BAND[m]); if (!S) { console.log(`${NAME[m]}: no stellar mass and radius`); continue; }
  // limb darkening of the survey's own star in this band, as fit.mjs takes it (the first planet's prior is the star's)
  if (S.ld) entries[0].product.ld_prior = { ...(entries[0].product.ld_prior || {}), law: 'quadratic', u: S.ld.u, sigma: (entries[0].product.ld_prior && entries[0].product.ld_prior.sigma) || 0.1 };
  const t0 = Date.now(); let r;
  try { r = systemFit(entries.map((x) => ({ product: x.product, shifts: x.shifts, ephemeris: x.ephemeris, around: x.around })), S.star, { maxSeconds: +arg('--max-seconds', 3600), maxPoints: +arg('--max-points', 20000), nlive: +arg('--nlive', 150) }); }
  catch (err) { r = { status: 'failed', warnings: [String(err.message)] }; }
  const p12 = (o) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (typeof v === 'number') o[k] = +v.toPrecision(12); else p12(v); } return o; };
  const rec = p12({ format: 'esl-survey-systemfit', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: entries[0].product.host, tic, mission: NAME[m], star_prior: { ...S.star, from: S.how },
    // each planet's own fit beside it: one stellar density must suit all of them
    single: entries.map((x) => ({ planet: x.product.planet, stacked: x.stacked, rprs: x.fit.parameters.rprs, inc: x.fit.parameters.inc, ars: x.fit.parameters.ars, rho_star: x.fit.parameters.rho_star, converged: !!x.fit.converged })), ...r });
  if (r.status === 'ok') { const rho = rec.single.filter((x) => x.rho_star).map((x) => ({ n: x.planet, v: x.rho_star.median, s: 0.5 * (x.rho_star.hi - x.rho_star.lo) }));
    // planets whose own fits ask for stellar densities far apart: an eccentric orbit, a blend or a wrong host for one of them
    for (let i = 0; i < rho.length; i++) for (let j = i + 1; j < rho.length; j++) { const z = (rho[i].v - rho[j].v) / Math.hypot(rho[i].s, rho[j].s); if (Math.abs(z) > 3) (rec.warnings = rec.warnings || []).push(`${rho[i].n} and ${rho[j].n} alone give stellar densities ${Math.abs(z).toFixed(1)}σ apart (${rho[i].v.toPrecision(3)} and ${rho[j].v.toPrecision(3)} g/cm³): one of them may be eccentric, or not orbit this star.`); } }
  mkdirSync(dirO, { recursive: true }); writeFileSync(out, JSON.stringify(rec));
  console.log(`${NAME[m]}: ${r.status}, ${entries.length} planets${r.status === 'ok' ? `, ρ★ ${r.star.rho_star.median.toPrecision(3)} g/cm³, ${r.converged ? 'converged' : 'not converged'}` : ''}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
