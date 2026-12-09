// A star's TESS light curves and known transiting planets for the survey's follow-up tools (residual.mjs,
// nullcheck.mjs): the light curves from data-src/tess/lc/<tic>/ (fetched from MAST and kept there when missing), the
// planets and TOIs of the catalogue tables with the mid-transit times the timing survey measured
// (data-src/tess/out/<planet>.json), which is what residualSearch subtracts them at.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostLightCurves, downloadLightCurve } from '../tess/mast.mjs';
import { partFromLcFits } from '../../src/photometry/prep.js';
import { knownTransits } from '../../src/core/searchapi.js';

export const REPO = fileURLToPath(new URL('../../', import.meta.url));
let tables = null;
/** { K (knownTransits), rho, parts (one per sector, with `sector`), known ([{ ...planet, times }]), skipped (messages) }.
 * `fetch` false: only what is on disk (a star without a file list is read from its FITS files). `lc` (or the
 * environment's ESL_LC_DIR): another folder of light curves. `survey`: the survey's folder (data-src/survey), for the
 * planets timed sector by sector (its shallow/). Times the timing survey left out (`bad`) are not passed on: a transit too faint to time has a
 * time that is noise, and the search then subtracts it at the ephemeris and fits the time itself. */
export async function loadStar(tic, { fetch = true, lc = process.env.ESL_LC_DIR || null, survey = null } = {}) {
  tables = tables || { nea: JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), toi: JSON.parse(readFileSync(join(REPO, 'public/catalog-table/toi.json'), 'utf8')) };
  const K = knownTransits(tables, { tic }), rho = K.rho || 1, dir = join(lc || join(REPO, 'data-src/tess/lc'), String(tic)), listF = join(dir, 'list.json'), parts = [], skipped = [];
  let lcs;
  if (existsSync(listF)) lcs = JSON.parse(readFileSync(listF, 'utf8'));
  else if (fetch) { mkdirSync(dir, { recursive: true }); lcs = await hostLightCurves(tic); writeFileSync(listF, JSON.stringify(lcs)); }
  else lcs = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.fits')).map((name) => ({ name, sector: +(name.match(/-s0*(\d+)/) || [])[1], author: 'SPOC' })) : [];
  for (const p of lcs) {
    const f = join(dir, p.name); if (!existsSync(f) && !fetch) continue;
    const buf = existsSync(f) ? readFileSync(f) : await downloadLightCurve(p); if (!existsSync(f)) writeFileSync(f, buf);
    try { const part = await partFromLcFits(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), `S${p.sector} ${p.author}`, { quality: 'default' }); part.sector = p.sector; parts.push(part); } catch (e) { skipped.push(`sector ${p.sector} left out: ${e.message}`); }
  }
  const dirP = join(REPO, 'data-src/tess/out');
  // a planet timed sector by sector (tools/survey/shallow.mjs: too shallow to time transit by transit, and not keeping one
  // period): every transit at its sector's local time, which is where the search subtracts it
  const dirS = join(survey || join(REPO, 'data-src/survey'), 'shallow');
  const known = K.known.map((k) => { const file = k.name.replace(/[^A-Za-z0-9+-]+/g, '_') + '.json', fs = join(dirS, file);
    if (existsSync(fs)) { try { const sh = JSON.parse(readFileSync(fs, 'utf8')); if (sh.transits && sh.transits.length) return { ...k, times: sh.transits, times_from: 'sectors', ...(sh.ephemeris ? { period: sh.ephemeris.per, t0: sh.ephemeris.t0 } : {}) }; } catch { /* the product's times */ } }
    const f = join(dirP, file), prod = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; return { ...k, times: prod ? prod.times.filter((x) => !(x.bad && x.bad.length)).map((x) => x.bjd_tdb) : [] }; });
  return { K, rho, parts, known, skipped };
}
