// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The host's rotation from its TESS light curve and from ZTF (src/core/rotation.js tessRotation, ztfRotation): a stage of
// tools/survey/system.mjs, and a pass over hosts already packed.
//   node tools/survey/rotation.mjs --dir data-src/systems/AU_Mic [--no-ztf] [--offline]
//   node tools/survey/rotation.mjs --all [--root data-src/systems] [--redo] [--no-ztf] [--offline] [--ztf-cache DIR] [--shard k/n]
// Reads <dir>/system.json (which TESS files were which author; the planets' ephemerides and shapes for the transit
// mask) and <dir>/tess/lightcurve.csv.gz (each part over its median, before any flattening); ZTF by the star's position
// in the archive's table (public/catalog-table/nea.json), cached in <dir>/ztf/ (or --ztf-cache DIR/<host folder>; never
// published). Writes <dir>/rotation.json (every segment), <dir>/ztf_nights.csv.gz (ZTF binned per night, transits
// masked: what the periods were measured on, small enough for pages to read; the raw tables stay at IRSA) and adds `rotation` (rotationSummary) to <dir>/system.json. What can be trusted and what not:
// docs/guide/validation.md "Rotation from TESS and ground surveys". A period is a measurement only where `reliable`.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { tessRotation, ztfRotation, parseZtfCsv, rotationSummary } from '../../src/core/rotation.js';
import { planetsForMask } from '../../src/photometry/prep.js';
import { transitMask } from '../../src/core/lcprep.js';
import { fetchRetry } from '../../src/core/retry.js';
import { makeRng } from '../../src/core/stats.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const nea = read(join(REPO, 'public/catalog-table/nea.json')), C = nea ? nea.columns.map((c) => c[0]) : [], cell = (x) => (Array.isArray(x) ? x[0] : x), col = (r, k) => cell(r[C.indexOf(k)]);

/** The planets of a host record for the mask: each mission's ephemeris and shape (else the archive's row). */
export function maskPlanets(S) {
  const list = [];
  for (const P of S.planets || []) {
    const m = (P.missions || []).find((x) => x.ephemeris && x.ephemeris.per > 0), eph = P.baseline && P.baseline.per > 0 ? P.baseline : P.timing && P.timing.per > 0 ? P.timing : m ? m.ephemeris : null;
    const row = nea ? nea.rows.find((r) => col(r, 'pl_name') === P.planet) : null;
    const per = eph ? eph.per : row ? col(row, 'pl_orbper') : null, tmid = eph ? eph.t0 : row ? col(row, 'pl_tranmid') : null, sh = m && m.shape ? m.shape : {};
    list.push({ name: P.planet, per, tmid, t14: row && col(row, 'pl_trandur') > 0 ? col(row, 'pl_trandur') / 24 : NaN, rprs: sh.rprs ?? (row ? col(row, 'pl_ratror') : null), ars: sh.ars ?? (row ? col(row, 'pl_ratdor') : null), inc: sh.inc ?? (row ? col(row, 'pl_orbincl') : null) });
  }
  return planetsForMask(list);
}

/** TESS parts from the packed light curve, each with its author from system.json. */
export function tessParts(S, csvText) {
  const D = (S.data || []).find((d) => d.mission === 'TESS'); if (!D) return [];
  const author = new Map(D.files.map((f) => [`S${f.part}`, f.author])), by = new Map();
  const lines = csvText.split('\n'); for (let i = 1; i < lines.length; i++) { const c = lines[i].split(','); if (c.length < 4) continue; const k = c[3]; if (!by.has(k)) by.set(k, { t: [], f: [] }); const b = by.get(k); b.t.push(+c[0]); b.f.push(+c[1]); }
  return [...by.entries()].map(([k, v]) => ({ name: k, sector: +k.slice(1), author: author.get(k) || null, t: v.t, f: v.f }));
}

async function one(dir, { ztf = true, offline = false, cache = null, prev = null } = {}) {
  const S = read(join(dir, 'system.json')); if (!S) return { why: 'no system.json' };
  const planets = maskPlanets(S), maskOf = (t) => transitMask(t, planets, 1.5);
  const row = nea ? nea.rows.find((r) => col(r, 'hostname') === S.host) : null, ra = row ? col(row, 'ra') : null, dec = row ? col(row, 'dec') : null, vmag = row ? col(row, 'sy_vmag') : null;
  let T = null, Z = null, kept = null; const missed = [];   // missed: ZTF bands IRSA did not deliver (not the same as a star ZTF has nothing on)
  const lcf = join(dir, 'tess', 'lightcurve.csv.gz');
  if (existsSync(lcf)) { const parts = tessParts(S, gunzipSync(readFileSync(lcf)).toString()).map((p) => ({ ...p, mask: maskOf(p.t) })); if (parts.length) T = tessRotation(parts, { vmag }); }
  // ZTF: the northern sky only (its fields reach −31°); stars brighter than V ≈ 12 saturate and come back empty
  if (ztf && Number.isFinite(ra) && Number.isFinite(dec) && dec > -31) {
    const zd = cache ? join(cache, basename(dir)) : join(dir, 'ztf'); mkdirSync(zd, { recursive: true }); let text = '';
    for (const band of ['g', 'r']) { const f = join(zd, `ztf_${band}.csv`);
      if (!existsSync(f) && !offline) { try { const r = await fetchRetry(`https://irsa.ipac.caltech.edu/cgi-bin/ZTF/nph_light_curves?POS=CIRCLE%20${ra}%20${dec}%200.0006&BANDNAME=${band}&FORMAT=csv`, {}, { what: 'IRSA (ZTF)', timeout: 180e3 }); if (r.ok) writeFileSync(f, await r.text()); else console.log(`  ${S.host}: ZTF ${band}: HTTP ${r.status}`); } catch (e) { console.log(`  ${S.host}: ZTF ${band}: ${e.message}`); } }
      if (!existsSync(f)) missed.push(band);
      if (existsSync(f)) { const t = readFileSync(f, 'utf8'); text += text ? t.split('\n').slice(1).join('\n') : t; } }
    const rows = parseZtfCsv(text); if (rows.length) Z = ztfRotation(rows, maskOf, { shuffles: 20, rng: makeRng(20261218) });
  }
  // a failed download never erases an earlier measurement: this folder's own record, else the packed one (--prev)
  const nf = join(dir, 'ztf_nights.csv.gz'), nl = [];
  if (missed.length) for (const d of [dir, prev].filter(Boolean)) { const old = read(join(d, 'rotation.json')); if (old?.ztf && existsSync(join(d, 'ztf_nights.csv.gz'))) { const { nights_file, ...bands } = old.ztf; kept = bands; Z = null; if (d !== dir) writeFileSync(nf, readFileSync(join(d, 'ztf_nights.csv.gz'))); break; } }
  const summary = rotationSummary(T, kept || Z); if (missed.length) summary.ztf_missed = missed;
  const slim = (R) => { if (!R) return R; const { nights, ...rest } = R; return { ...rest, segments: R.segments.map((s) => ({ ...s })) }; };
  // the nights as CSV (both bands; flux over each field and season's median); none written when ZTF has nothing
  for (const b of ['g', 'r']) for (const g of Z?.[b]?.nights || []) { const m = g.name.match(/^ZTF \w+ (\S+) season (\d+)$/); for (let i = 0; i < g.t.length; i++) nl.push(`${b},${m ? m[1] : ''},${m ? m[2] : ''},${g.t[i].toFixed(5)},${g.f[i].toFixed(6)}`); }
  if (nl.length) writeFileSync(nf, gzipSync(`# ${S.host}: ZTF photometry binned per night (IRSA light curves, catflags < 32768, the planets' transits masked), flux over each field and season's median; Exoplanet Science Lab survey (${S.version || SURVEY_VERSION})\n# Based on observations obtained with the Samuel Oschin Telescope 48-inch and the 60-inch Telescope at the Palomar Observatory as part of the Zwicky Transient Facility project (NSF, ZTF partners); data from IRSA (NASA/IPAC)\nband,field,season,hjd,flux_rel\n` + nl.join('\n') + '\n'));
  else if (!kept && existsSync(nf)) rmSync(nf);
  writeFileSync(join(dir, 'rotation.json'), JSON.stringify({ format: 'esl-survey-rotation', version: S.version || SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: S.host, tic: S.tic, vmag, planets_masked: planets.map((p) => p.name), tess: slim(T), ...(missed.length ? { ztf_missed: missed } : {}), ztf: kept ? { ...kept, nights_file: 'ztf_nights.csv.gz' } : Z ? { g: slim(Z.g), r: slim(Z.r), nights_file: nl.length ? 'ztf_nights.csv.gz' : null } : null, summary }, null, 1));
  // read again before patching: another run may have packed this host while ZTF was being read
  const now = read(join(dir, 'system.json')) || S; now.rotation = summary; writeFileSync(join(dir, 'system.json'), JSON.stringify(now, null, 1));
  return { summary };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = { ztf: !has('--no-ztf'), offline: has('--offline'), cache: arg('--ztf-cache'), prev: arg('--prev') }, fmt = (s) => [s.tess ? `TESS ${s.tess.period ?? '-'} d (${s.tess.detected}/${s.tess.sectors}${s.tess.reliable ? ', reliable' : ''}${s.tess.caution ? ', caution' : ''})` : 'TESS -', ...Object.entries(s.ztf || {}).map(([b, v]) => `ZTF ${b} ${v.period ?? '-'} d (${v.detected}/${v.seasons}${v.reliable ? ', reliable' : ''})`), `best ${s.best ? `${s.best.period} d (${s.best.source})` : '-'}`].join('  ');
  if (arg('--dir')) { const r = await one(arg('--dir'), opts); console.log(r.summary ? fmt(r.summary) : r.why); }
  else if (has('--all')) {
    const root = arg('--root', join(REPO, 'data-src/systems')), [k, n] = (arg('--shard', '0/1')).split('/').map(Number);
    const hosts = readdirSync(root).filter((h) => existsSync(join(root, h, 'system.json'))).sort().filter((_, i) => i % n === k);
    // done: rotation.json and `rotation` in system.json (a host packed again since has lost it)
    let done = 0; for (const h of hosts) { if (!has('--redo') && existsSync(join(root, h, 'rotation.json')) && read(join(root, h, 'system.json'))?.rotation) continue; try { const r = await one(join(root, h), opts); console.log(`${h}: ${r.summary ? fmt(r.summary) : r.why}`); } catch (e) { console.log(`${h}: FAILED ${e.message}`); } done++; }
    console.log(`${done} hosts`);
  } else { console.error('--dir <host folder> or --all'); process.exit(2); }
}
