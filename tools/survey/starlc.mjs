// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A star's TESS light curves and known transiting planets for the survey's follow-up tools (residual.mjs,
// nullcheck.mjs): the light curves from data-src/tess/lc/<tic>/ (fetched from MAST and kept there when missing), the
// planets and TOIs of the catalogue tables with the mid-transit times the timing survey measured
// (data-src/tess/out/<planet>.json), which is what residualSearch subtracts them at.
import { K2_SURVEY_QUALITY, transitMask } from '../../src/core/lcprep.js';
import { k2RollCorrect } from '../../src/core/k2.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { hostLightCurves, downloadLightCurve } from '../tess/mast.mjs';
import { partFromLcFits } from '../../src/photometry/prep.js';
import { knownTransits } from '../../src/core/searchapi.js';
import { planetFile } from '../../src/core/tessproducts.js';
import { expandLDTable, gridFromTable, interpLDGrid } from '../../src/core/ldest.js';
import { LD_TABLE_COMPACT } from '../../src/data/ld_table.js';
let LDG = null;

export const REPO = fileURLToPath(new URL('../../', import.meta.url));
let tables = null, starCat = null;
const readTables = () => (tables = tables || { nea: JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), toi: JSON.parse(readFileSync(join(REPO, 'public/catalog-table/toi.json'), 'utf8')) });
const cell = (x) => (Array.isArray(x) ? x[0] : x), errOf = (x) => (Array.isArray(x) && x[1] > 0 ? 0.5 * (Math.abs(x[1]) + Math.abs(x[2] ?? x[1])) : null), pos = (v) => (typeof v === 'number' && v > 0 ? v : null);

/** The star's mass and radius for a fit of its planets (fit.mjs, shallow.mjs): { star: { mstar: [M☉, σ], rstar: [R☉, σ] },
 * how } or null. The archive's default set by TIC, else the TOI table (mass from log g and R); the radius from the
 * survey's SED fit (<survey>/stars/<tic>.json) only when the star is not a blend (a neighbour in the 2MASS and WISE
 * beams, a poor astrometric fit), not saturated, and the models fit; then `ld` is the quadratic limb
 * darkening of that star in `band` (a band of src/data/ld_table.js) ({ u, teff, logg, feh, from }; null otherwise: the timing product's prior stands). */
/** The star for a fit: mass from the catalogue, radius (and the limb-darkening prior) from the survey's SED fit when it
 * is clean, read from <survey>/stars or the environment's ESL_STARS_DIR (a host's own folder, tools/survey/system.mjs). */
export function starFor(tic, survey = join(REPO, 'data-src/survey'), band = 'TESS (approx.)') {
  if (!starCat) { starCat = new Map(); const T = readTables();
    { const C = T.nea.columns.map((c) => c[0]), g = (r, k) => r[C.indexOf(k)];
      for (const r of T.nea.rows) { const id = (String(cell(g(r, 'tic_id')) || '').match(/\d+/) || [])[0]; if (!id || starCat.has(id)) continue; const M = pos(cell(g(r, 'st_mass'))), R = pos(cell(g(r, 'st_rad'))); starCat.set(id, { M, sM: M ? errOf(g(r, 'st_mass')) || 0.1 * M : null, R, sR: R ? errOf(g(r, 'st_rad')) || 0.05 * R : null, how: 'archive' }); } }
    { const C = T.toi.columns.map((c) => c[0]), g = (r, k) => r[C.indexOf(k)];
      for (const r of T.toi.rows) { const id = String(cell(g(r, 'tid'))); if (starCat.has(id) && starCat.get(id).M) continue; const R = pos(cell(g(r, 'st_rad'))), lg = pos(cell(g(r, 'st_logg'))), M = R && lg ? 10 ** (lg - 4.438) * R * R : null; if (R && M) starCat.set(id, { M, sM: 0.15 * M, R, sR: errOf(g(r, 'st_rad')) || 0.05 * R, how: 'TOI table (mass from log g and R)' }); } } }
  const c = starCat.get(String(tic)); if (!c || !c.M) return null; let R = c.R, sR = c.sR, how = c.how, ld = null;
  try { const s = JSON.parse(readFileSync(join(process.env.ESL_STARS_DIR || join(survey, 'stars'), `${tic}.json`), 'utf8')), r = s.parameters && s.parameters.rstar; if (s.status === 'ok' && s.check.ok !== false && r && s.parameters.scatter_mag.median < 0.05 && !(s.notes || []).some((n) => /within 6"|RUWE|saturation/.test(n))) { R = r.median; sR = Math.hypot(0.5 * (r.hi - r.lo), 0.03 * R); how = `radius from the survey's SED fit, mass: ${c.how}`;
      // limb darkening for the same star: the SED's temperature, log g from the mass and this radius, the metallicity the SED fit was given
      const te = s.parameters.teff && s.parameters.teff.median, lg = 4.438 + Math.log10(c.M / (R * R)), fe = s.priors && s.priors.feh ? s.priors.feh[0] : 0;
      if (te > 0 && Number.isFinite(lg)) { LDG = LDG || gridFromTable(expandLDTable(LD_TABLE_COMPACT), 'quadratic'); const u = interpLDGrid(LDG, te, lg, fe, band).coeffs.slice(0, 2); if (u.every(Number.isFinite)) ld = { u: u.map((x) => +x.toFixed(6)), teff: Math.round(te), logg: +lg.toFixed(3), feh: fe, band, from: 'the survey\'s SED temperature, log g from M★ and R★' }; } } } catch { /* no SED fit */ }
  return R ? { star: { mstar: [+c.M.toPrecision(5), +c.sM.toPrecision(3)], rstar: [+R.toPrecision(5), +sR.toPrecision(3)] }, how, ld } : null;
}

/** { K (knownTransits), rho (solar; 1 where the catalogue has none: rhoKnown false), rhoKnown, parts (one per sector, with `sector`), known ([{ ...planet, times }]), skipped (messages) }.
 * `fetch` false: only what is on disk (a star without a file list is read from its FITS files). `lc` (or the
 * environment's ESL_LC_DIR): another folder of light curves. `survey`: the survey's folder (data-src/survey), for the
 * planets timed sector by sector or folded at one period (its shallow/; `skipShallow`: a planet's name whose file there
 * is not read). Times the timing survey left out (`bad`) are not passed on: a transit too faint to time has a
 * time that is noise, and the search then subtracts it at the ephemeris and fits the time itself.
 * `mission` ('tess' | 'kepler' | 'k2') and `products` (the folder of that mission's timing products): the same for the
 * star's Kepler or K2 light curves, which must be on disk (the timing tool's --keep-raw). */
export async function loadStar(tic, { fetch = true, lc = process.env.ESL_LC_DIR || null, survey = null, skipShallow = null, mission = 'tess', products = null } = {}) {
  const tag = { tess: 'S', kepler: 'Q', k2: 'C' }[mission] || 'S', root = lc || join(REPO, 'data-src', mission, 'lc');
  const K = knownTransits(readTables(), { tic }), rho = K.rho || 1, dir = join(root, String(tic)), listF = join(dir, 'list.json'), parts = [], skipped = [];
  let lcs;
  // a packed host (system.mjs --from-pack): the light curve as used, <lc>/lightcurve.csv.gz (each part over its median,
  // K2's roll already taken out), read instead of MAST's files: the stages after the timing run again without a download
  const csvF = join(root, 'lightcurve.csv.gz');
  if (!existsSync(listF) && !existsSync(join(root, `${tic}.json`)) && existsSync(csvF)) { const by = new Map();
    for (const line of gunzipSync(readFileSync(csvF)).toString('utf8').split('\n').slice(1)) { if (!line) continue; const [t, f, e, part] = line.split(','); if (!by.has(part)) by.set(part, { t: [], f: [], e: [] }); const b = by.get(part); b.t.push(+t); b.f.push(+f); b.e.push(e === '' ? NaN : +e); }
    for (const [name, b] of by) parts.push({ name, sector: +(name.match(/\d+/) || [NaN])[0], t: Float64Array.from(b.t), f: Float64Array.from(b.f), e: Float64Array.from(b.e), fromCsv: true });
    lcs = []; }
  else if (existsSync(listF)) lcs = JSON.parse(readFileSync(listF, 'utf8'));
  else if (existsSync(join(root, `${tic}.json`))) lcs = JSON.parse(readFileSync(join(root, `${tic}.json`), 'utf8'));   // the timing tool's list (tess_times.mjs --keep-raw)
  else if (mission !== 'tess') throw new Error(`no ${mission} light curves of TIC ${tic} in ${root}: run tools/tess/tess_times.mjs --mission ${mission} --keep-raw first`);
  else if (fetch) { mkdirSync(dir, { recursive: true }); lcs = await hostLightCurves(tic); writeFileSync(listF, JSON.stringify(lcs)); }
  else lcs = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.fits')).map((name) => ({ name, sector: +(name.match(/-s0*(\d+)/) || [])[1], author: 'SPOC' })) : [];
  for (const p of lcs) {
    const f = join(dir, p.name); if (!existsSync(f) && !fetch) continue;
    const buf = existsSync(f) ? readFileSync(f) : await downloadLightCurve(p); if (!existsSync(f)) writeFileSync(f, buf);
    try { const part = await partFromLcFits(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), `${tag}${p.sector} ${p.author}`, tag === 'C' ? { quality: K2_SURVEY_QUALITY, flux: 'sap' } : { quality: 'default' }); part.sector = p.sector;
      // K2: the roll correction the timing tool applies (src/core/k2.js), the catalogue's transits left out of the relation
      if (tag === 'C' && part.fluxColumn === 'SAP_FLUX') { const C = k2RollCorrect(part.t, part.f, part.e, part.x, part.y, { mask: transitMask(part.t, K.known.map((k) => ({ per: k.period, tmid: k.t0, t14: (k.duration_hours || 4) / 24 })), 2), maxDepth: Math.max(0.002, 1.5 * Math.max(...K.known.map((k) => (k.rprs > 0 ? k.rprs * k.rprs : 0.027)))) }); if (C) { part.t = C.t; part.f = C.f; part.e = C.e || part.e; part.x = part.y = null; } }
      parts.push(part); } catch (e) { skipped.push(`sector ${p.sector} left out: ${e.message}`); }
  }
  const dirP = products || join(REPO, 'data-src', mission, 'out');
  // a planet timed sector by sector (tools/survey/shallow.mjs: too shallow to time transit by transit, and not keeping one
  // period): every transit at its sector's local time, which is where the search subtracts it
  const dirS = join(survey || join(REPO, 'data-src/survey'), 'shallow');
  const known = K.known.map((k) => { const file = planetFile(k.name), fs = join(dirS, file);
    if (k.name !== skipShallow && existsSync(fs)) { try { const sh = JSON.parse(readFileSync(fs, 'utf8')); if (sh.transits && sh.transits.length) return { ...k, times: sh.transits, times_from: sh.mode === 'folded' ? 'fold' : 'sectors', ...(sh.ephemeris ? { period: sh.ephemeris.per, t0: sh.ephemeris.t0 } : {}) }; } catch { /* the product's times */ } }
    const f = join(dirP, file), prod = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; return { ...k, times: prod ? prod.times.filter((x) => !(x.bad && x.bad.length)).map((x) => x.bjd_tdb) : [] }; });
  return { K, rho, rhoKnown: K.rho > 0, parts, known, skipped };
}
