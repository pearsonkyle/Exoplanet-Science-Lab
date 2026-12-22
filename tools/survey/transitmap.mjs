// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Every transit of a packed host, for its page on the site (survey/?system=<host>).
//
//   node tools/survey/transitmap.mjs --dir data-src/systems/Kepler-9
//   node tools/survey/transitmap.mjs --all [--store data-src/systems] [--redo] [--version "esl-survey 0.3"]
//   node tools/survey/transitmap.mjs --known    the known planets of the stars whose pages the site carries (public/survey/known.json)
//
// Writes <dir>/transits.json.gz: per planet, every transit of every mission in bins (transitMap, src/core/alltransits.js,
// from the packed products), each mission's folded light curve with its fit (the CSV of the report's figures) and what
// was done with it; and the star's known planets that do not transit, from the NASA archive's table. Nothing is fitted.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { planetFile } from '../../src/core/tessproducts.js';
import { transitMap } from '../../src/core/alltransits.js';
import { reportFold } from './hostpage.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, gz = (f) => { try { return JSON.parse(gunzipSync(readFileSync(f))); } catch { return null; } }, KEY = { TESS: 'tess', Kepler: 'kepler', K2: 'k2' };

let NEA = null;
const cell = (x) => (Array.isArray(x) ? x[0] : x);
/** The known planets of a star in the NASA archive's table: { name, transits, per, t0, ecc, omega, inc, rprs, ars, mass_mjup, radius_rjup }. */
function knownPlanets(tic) {
  if (!NEA) { const j = read(join(REPO, 'public/catalog-table/nea.json')); NEA = { by: new Map(), ix: {} }; if (j) { j.columns.forEach((c, i) => { NEA.ix[c[0]] = i; }); for (const r of j.rows) { const t = (String(cell(r[NEA.ix.tic_id]) || '').match(/\d+/) || [])[0]; if (t) NEA.by.set(t, [...(NEA.by.get(t) || []), r]); } } }
  const v = (r, k) => { const x = cell(r[NEA.ix[k]]); return typeof x === 'number' && Number.isFinite(x) ? x : null; };
  return (NEA.by.get(String(tic)) || []).map((r) => ({ name: cell(r[NEA.ix.pl_name]), transits: !!cell(r[NEA.ix.tran_flag]), per: v(r, 'eph_per') ?? v(r, 'pl_orbper'), t0: v(r, 'eph_tmid'), ecc: v(r, 'pl_orbeccen'), omega: v(r, 'pl_orblper'), inc: v(r, 'pl_orbincl'), rprs: v(r, 'pl_ratror'), ars: v(r, 'pl_ratdor'), mass_mjup: v(r, 'pl_bmassj'), radius_rjup: v(r, 'pl_radj'), t14_h: v(r, 'pl_trandur') }));
}

/** Build <dir>/transits.json.gz. Returns { ok, bytes, planets, transits } or { ok: false, why }. */
export function buildTransitMap(dir) {
  const S = read(join(dir, 'system.json')); if (!S) return { ok: false, why: 'no system.json' };
  const known = knownPlanets(S.tic), planets = []; let nT = 0;
  for (const P of S.planets || []) {
    const file = planetFile(P.planet), joint = read(join(dir, 'timing', file)), parts = [], folds = {}, missions = [], cat = known.find((x) => x.name === P.planet) || {};
    // the duration and depth: a fit's, whichever mission has one (the one of most windows), before the catalogue's and a product's starting shape
    const best = (P.missions || []).map((m) => m.fit).filter((f) => f && f.status === 'ok' && f.t14_h && f.t14_h.value > 0.1).sort((a, b) => +!!b.converged - +!!a.converged || (b.windows || 0) - (a.windows || 0))[0] || null;
    let t14 = best ? best.t14_h.value : cat.t14_h > 0 ? cat.t14_h : null;
    for (const m of P.missions || []) {
      const k = KEY[m.mission]; if (!k) continue; const md = join(dir, k), own = gz(join(md, 'products', `${file}.gz`)), stacked = m.shallow && m.shallow.mode !== 'none' ? gz(join(md, 'shallow', 'products', `${file}.gz`)) : null, prod = own && own.windows && own.windows.length ? own : stacked;
      const fit = m.fit && m.fit.status === 'ok' ? m.fit : null, F = fit ? reportFold(join(dir, 'figures', file.replace(/\.json$/, `_${k}_fold.csv`)), fit) : null;
      if (F) folds[m.mission] = { hours: F.hours, flux: F.flux, err: F.err, model: F.binned_model, windows: fit.windows ?? null, converged: !!fit.converged, rms_ppm: F.rms_ppm };
      missions.push({ mission: m.mission, transits: m.transits ?? null, timed: m.timed || 0, windows: prod ? prod.windows.length : 0, mode: m.shallow ? m.shallow.mode : null, fit: m.fit ? m.fit.status : null, converged: !!(m.fit && m.fit.converged) });
      if (!prod) continue;
      // the line the rows are laid on: all missions' times when they share one, else this mission's, the shallow fold's, the fit's or the product's
      const mt = read(join(md, 'timing', file)), e = joint && joint.status === 'ok' ? joint.ephemeris : mt && mt.status === 'ok' ? mt.ephemeris : null, sh = m.shallow && m.shallow.ephemeris, q = prod.ephemeris;
      const line = e ? { t0: e.t0, per: e.per } : sh ? { t0: sh.t0, per: sh.per } : fit && fit.per && fit.t0 ? { t0: fit.t0.value, per: fit.per.value } : { t0: q.tmid ?? q.t0, per: q.per };
      const shape = prod.shape || {}, dp = best && best.depth_ppm && best.depth_ppm.value > 0 ? best.depth_ppm.value : shape.rprs > 0 ? 1e6 * shape.rprs ** 2 : null;
      if (t14 == null && shape.rprs > 0) { const ars = shape.ars || (m.shape && m.shape.ars), b = ars * Math.cos((shape.inc * Math.PI) / 180), x = (1 + shape.rprs) ** 2 - b * b; if (ars > 0 && x > 0) t14 = (24 * line.per / Math.PI) * Math.asin(Math.min(1, Math.sqrt(x) / ars / Math.sin((shape.inc * Math.PI) / 180))); }
      const shifts = stacked && stacked.shifts && stacked.shifts.length ? new Map(stacked.shifts) : null;
      parts.push({ mission: m.mission, line, windows: (shifts ? stacked : prod).windows, times: shifts ? [] : prod.times, shifts, expect: q ? { t0: q.tmid ?? q.t0, per: q.per } : null, depth_ppm: dp });
    }
    const map = parts.length ? transitMap(parts, { t14_h: t14 || 3 }) : null; if (map) nT += Object.values(map.transits).reduce((a, b) => a + b, 0);
    planets.push({ name: P.planet, t14_h: t14 ? +t14.toFixed(3) : null, missions, ...(Object.keys(folds).length ? { folds } : {}), ...(map ? { map } : {}) });
  }
  const mine = new Set(planets.map((p) => p.name)), out = { format: 'esl-survey-transits', version: S.version, built: S.built, host: S.host, tic: S.tic, planets, catalogue: known, others: known.filter((p) => !mine.has(p.name)).map((p) => p.name) };
  const z = gzipSync(Buffer.from(JSON.stringify(out)), { level: 9 }); writeFileSync(join(dir, 'transits.json.gz'), z);
  return { ok: true, bytes: z.length, planets: planets.length, transits: nT, others: out.others.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (arg('--dir')) { const r = buildTransitMap(arg('--dir')); console.log(r.ok ? `transits.json.gz: ${(r.bytes / 1e3).toFixed(1)} kB, ${r.planets} planets, ${r.transits} transits, ${r.others} known planets without a result` : `none: ${r.why}`); process.exit(r.ok ? 0 : 1); }
  if (has('--known')) { const f = join(REPO, 'public/survey'), I = read(join(f, 'index.json')); writeFileSync(join(f, 'known.json'), JSON.stringify(Object.fromEntries(I.systems.map((x) => [x.tic, knownPlanets(x.tic)]))) + '\n'); console.log(`known.json: ${I.systems.length} stars of the site`); process.exit(0); }
  if (!has('--all')) { console.error('--dir <host folder>, --all or --known'); process.exit(2); }
  const STORE = arg('--store', join(REPO, 'data-src/systems')), V = arg('--version'); let n = 0, bytes = 0, tr = 0, bad = 0;
  for (const d of readdirSync(STORE).sort()) { const dir = join(STORE, d); if (d.startsWith('_') || !existsSync(join(dir, 'system.json')) || (!has('--redo') && existsSync(join(dir, 'transits.json.gz')))) continue;
    if (V && (read(join(dir, 'system.json')) || {}).version !== V) continue;
    try { const r = buildTransitMap(dir); if (r.ok) { n++; bytes += r.bytes; tr += r.transits; } else { bad++; console.log(`${d}: ${r.why}`); } } catch (e) { bad++; console.log(`${d}: ${e.message}`); } }
  console.log(`${n} hosts, ${tr} transits, ${(bytes / 1e6).toFixed(1)} MB; ${bad} without`);
}
