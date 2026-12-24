// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Search one star's TESS light curves for transiting planets (src/core/transitsearch.js) and compare what is found
// with the planets and TOIs already known there.
//
//   node tools/tess/search_tess.mjs --tic 259377017                 # TOI-270
//   node tools/tess/search_tess.mjs --host "L 98-59" --pmax 30
//   options: --pmin 0.5 --pmax <days> (default span/2, at most 100) --max-planets 5 --rho <solar> (default from the
//            catalogue's mass and radius) --sectors 3,4,5 (only these) --keep (keep the light curves in
//            data-src/tess/lc/<tic>/ and use them next time) --out <file.json>
//
// The light curves are MAST's (one per sector: SPOC 2 min > 20 s > TESS-SPOC > QLP), prepared as the timing survey
// prepares them (src/photometry/prep.js: quality mask, post-gap trim, 4σ clip, time-windowed biweight) but with
// nothing masked and a window of three times the longest transit searched for, so that no transit is flattened away.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostLightCurves, downloadLightCurve } from './mast.mjs';
import { partFromLcFits, prepareParts } from '../../src/photometry/prep.js';
import { transitSearchAsync, centralDuration, prepareSearch, refine, vet } from '../../src/core/transitsearch.js';
import { searchPool } from './search_pool.mjs';
import { toiCandidates } from './toi.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src/tess');
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const v = (x) => (Array.isArray(x) ? x[0] : x);

// ---- the star and what is known there ----
const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = nea.columns.map((c) => c[0]), col = (r, k) => v(r[C.indexOf(k)]);
let tic = arg('--tic'), host = arg('--host');
const rows = nea.rows.filter((r) => (host ? col(r, 'hostname') === host : String(col(r, 'tic_id') || '').replace(/^TIC\s*/i, '') === tic));
if (!tic && rows.length) tic = String(col(rows[0], 'tic_id')).replace(/^TIC\s*/i, '');
if (!host && rows.length) host = col(rows[0], 'hostname');
const toiF = join(SRC, 'toi/toi.csv'), tois = existsSync(toiF) ? toiCandidates(readFileSync(toiF, 'utf8')).candidates.filter((k) => k.tic === tic) : [];
if (!tic) { console.error('no TIC id: --tic N or --host "name" of the archive'); process.exit(1); }
host = host || (tois[0] && tois[0].host) || `TIC ${tic}`;
const known = [...rows.map((r) => ({ name: col(r, 'pl_name'), per: col(r, 'pl_orbper'), tmid: col(r, 'pl_tranmid'), dur: col(r, 'pl_trandur') / 24, transiting: !!col(r, 'tran_flag'), kind: 'planet' })),
  ...tois.map((k) => ({ name: k.name, per: k.per, tmid: k.tmid, dur: k.t14, transiting: true, kind: k.disposition || 'TOI' }))];
const mass = rows.length ? col(rows[0], 'st_mass') : tois[0] && tois[0].star.mass, rad = rows.length ? col(rows[0], 'st_rad') : tois[0] && tois[0].star.rad;
const rho = Number(arg('--rho')) || (mass > 0 && rad > 0 ? mass / rad ** 3 : 1), rhoKnown = Number(arg('--rho')) > 0 || (mass > 0 && rad > 0); // 1 when unknown: for the grid, no limit on a duration

// ---- the light curves ----
const only = arg('--sectors') ? new Set(arg('--sectors').split(',').map(Number)) : null, keepRaw = process.argv.includes('--keep'), dir = join(SRC, 'lc', tic);
const t0 = performance.now();
const listF = join(dir, 'list.json');
let lcs = keepRaw && existsSync(listF) ? JSON.parse(readFileSync(listF, 'utf8')) : await hostLightCurves(tic);
if (keepRaw) { mkdirSync(dir, { recursive: true }); writeFileSync(listF, JSON.stringify(lcs)); }
if (only) lcs = lcs.filter((p) => only.has(p.sector));
console.log(`${host} (TIC ${tic}, ρ★ ${rho.toFixed(2)} solar): ${lcs.length} sectors: ${lcs.map((p) => `${p.sector} ${p.author}${p.author === 'SPOC' ? '' : ` ${p.cadence / 60} min`}`).join(', ')}`);
const parts = [];
for (const p of lcs) {
  const f = join(dir, p.name);
  const buf = keepRaw && existsSync(f) ? readFileSync(f) : await downloadLightCurve(p);
  if (keepRaw && !existsSync(f)) writeFileSync(f, buf);
  try { const part = await partFromLcFits(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), `S${p.sector} ${p.author}`, { quality: 'default' }); part.sector = p.sector; parts.push(part); } catch (err) { console.log(`  sector ${p.sector} left out: ${err.message}`); }
}
const tDl = performance.now();
const pmin = Number(arg('--pmin', 0.5)), pmaxArg = Number(arg('--pmax')) || 100;
const window = Math.min(1.5, Math.max(0.5, 3 * centralDuration(Math.min(pmaxArg, 30), rho)));
// no planet is masked (the search has to find them), so only points above the trend are clipped: a two-sided clip
// against the half-hour trend removes the two or three points of a transit in 10- and 30-min light curves
const R = prepareParts(parts, [], { window, durations: 3, clipSide: 'upper' });
const t = R.t, f = R.flatRaw;
const tPrep = performance.now();
const pool = searchPool(Number(arg('--threads')) || undefined);
const pmax = Number(arg('--pmax')) || Math.min(100, (t[t.length - 1] - t[0]) / 2);
const res = await transitSearchAsync(t, f, { spectrum: pool.spectrum, pmin, pmax, rho, rho_known: rhoKnown, max_planets: Number(arg('--max-planets', 5)) });
pool.close();
console.log(`${t.length} points over ${res.span.toFixed(0)} d; white ${(res.noise.white * 1e6).toFixed(0)} ppm, β at 1, 2, 4, 8 h ${res.noise.betas.map((x) => x[1].toFixed(2)).join(' ')}; ` +
  `download ${((tDl - t0) / 1000).toFixed(0)} s, preparation ${((tPrep - tDl) / 1000).toFixed(1)} s (window ${(window * 24).toFixed(1)} h), search ${(res.ms / 1000).toFixed(1)} s on ${pool.n} threads, ${res.spectra.map((s) => s.periods.length).join('+')} trial periods; ${res.spectra[0].mode}`);

// ---- what was found, against what is known ----
const match = (p) => known.map((k) => {
  if (!(k.per > 0)) return null;
  for (const [num, den] of [[1, 1], [1, 2], [2, 1], [1, 3], [3, 1], [2, 3], [3, 2]]) {
    if (Math.abs((p.per * den) / (k.per * num) - 1) < 0.002) {
      const ph = k.tmid ? Math.abs(((((p.t0 - k.tmid) / k.per) % 1) + 1.5) % 1 - 0.5) * k.per : 0;
      if (ph < Math.max(p.dur, 0.1) || num !== 1 || den !== 1) return { k, ratio: num === den ? '' : `${num}/${den} of`, dt: ph };
    }
  }
  return null;
}).find(Boolean);
const found = res.planets.map((p, i) => {
  const m = match(p);
  console.log(`  ${i + 1}. P ${p.per.toFixed(5)} d  T0 ${p.t0.toFixed(4)}  D ${(p.dur * 24).toFixed(2)} h  depth ${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)} ppm  SNR ${p.snr.toFixed(1)} (robust ${p.snr_robust.toFixed(1)}, β ${p.beta.toFixed(2)})  SDE ${p.sde.toFixed(1)}  ${p.transits} transits` +
    `${p.alias !== 'none' ? `  [${p.alias}]` : ''}${p.flags.length ? `  {${p.flags.join('; ')}}` : ''}  → ${m ? `${m.ratio ? m.ratio + ' ' : ''}${m.k.name} (${m.k.kind}, P ${m.k.per.toFixed(5)})` : 'new'}`);
  return { ...p, per_transit: p.per_transit.map((x) => ({ epoch: x.epoch, depth: x.depth, err: x.err, n: x.n })), match: m ? { name: m.k.name, kind: m.k.kind, ratio: m.ratio || '1' } : null };
});
// the known signals at their own ephemerides (refined from there): the SNR this light curve gives them
const L = prepareSearch(t, f), atKnown = known.filter((k) => k.transiting && k.per > 0 && k.tmid > 0).map((k) => {
  const x = refine(L, k.per, k.tmid, k.dur > 0 ? k.dur : centralDuration(k.per, rho)); if (!x) return { name: k.name, snr: null };
  const w = vet(x); console.log(`  at ${k.name}'s ephemeris: P ${x.per.toFixed(5)}  D ${(x.dur * 24).toFixed(2)} h  depth ${(x.depth * 1e6).toFixed(0)} ± ${(x.err * 1e6).toFixed(0)} ppm  SNR ${x.snr.toFixed(1)} (robust ${w.snrRobust.toFixed(1)}, β ${x.beta.toFixed(2)})  ${w.transits} transits${w.flags.length ? `  {${w.flags.join('; ')}}` : ''}`);
  return { name: k.name, per: x.per, dur: x.dur, depth: x.depth, err: x.err, snr: x.snr, snr_robust: w.snrRobust, beta: x.beta, transits: w.transits, flags: w.flags };
});
const missed = known.filter((k) => k.transiting && !found.some((p) => p.match && p.match.name === k.name && !p.match.ratio || (p.match && p.match.name === k.name && p.match.ratio === '1')));
if (missed.length) console.log(`  not found: ${missed.map((k) => `${k.name} (P ${k.per && k.per.toFixed(3)})`).join(', ')}`);
const out = arg('--out');
if (out) writeFileSync(out, JSON.stringify({ host, tic, rho, sectors: lcs.map((p) => p.sector), points: t.length, span: res.span, noise: res.noise, ms: res.ms, found, known, at_known: atKnown, pmax, spectrum: { periods: Array.from(res.spectra[0].periods), snr: Array.from(res.spectra[0].snr), sde: Array.from(res.spectra[0].sde), trains: res.spectra[0].trains || [] },
  // the spectrum of what is left once every signal found is taken out (the search's last pass), for the periodogram without aliases
  spectrum_left: res.spectra.length > res.planets.length ? { periods: Array.from(res.spectra[res.planets.length].periods), snr: Array.from(res.spectra[res.planets.length].snr), trains: res.spectra[res.planets.length].trains || [] } : null }));
