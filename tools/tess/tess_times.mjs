// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL TESS timing survey: every TESS transit of a catalogue planet measured by us (src/core/tesstimes.js).
//
//   node tools/tess/tess_times.mjs --planets "WASP-12 b,HAT-P-7 b,TrES-2 b,TOI-519 b"
//   node tools/tess/tess_times.mjs --hosts WASP-12            # every transiting planet of the host
//   node tools/tess/tess_times.mjs --all                      # every host with a planet at per-transit SNR >= 7
//                                                             # (data-src/tess/inventory.json, tools/tess/mast_inventory.mjs)
//   node tools/tess/tess_times.mjs --every                    # every host with a TESS light curve: the planets too faint
//                                                             # to time one transit get their windows and shape, times flagged
//   node tools/tess/tess_times.mjs --toi                      # the open TESS Objects of Interest (tools/tess/toi.mjs; ExoFOP's
//                                                             # table cached in data-src/tess/toi/toi.csv), on their hosts
//   options: --keep-raw (keep the downloaded light curves in data-src/tess/lc/), --offline (use them; no MAST),
//            --redo (measure planets that already have data-src/tess/out/<planet>.json again; by default they are skipped),
//            --shard k/n (this process takes every n-th host from the k-th, k = 0 ... n-1: run n of them side by side),
//            --csv (only rebuild esl_tess_times.csv from data-src/tess/out/)
//   --mission kepler | k2: the same on the Kepler or K2 light curves of the host (MAST's PDCSAP files, the star found by
//            position; short cadence where a quarter or campaign has it); everything goes to data-src/kepler or data-src/k2,
//            `sector` in the product is then the quarter or the campaign. --all, --every and --toi are for TESS.
//   ESL_TESS_DIR: another folder than data-src/<mission> for everything this writes and reads (out/, lc/, the CSV, toi/): a trial run
// The times CSV is rebuilt from the products in data-src/tess/out/ when a run ends (so shards never overwrite each
// other's rows); a single run also writes it after each host.
//
// Per host (TIC id and planets from the archive snapshot public/catalog-table/nea.json):
//   1. MAST's list of the host's TESS light curves; one per sector: SPOC 2 min, else SPOC 20 s, else TESS-SPOC, else QLP
//      (tools/tess/mast.mjs). Downloaded to data-src/tess/lc/<tic>/ and, unless --keep-raw, deleted after step 2:
//      MAST stays the source of the raw photometry.
//   2. The photometry page's preparation (src/photometry/prep.js prepareParts): lightkurve's 'default' quality mask, the
//      post-gap trim, a 4σ clip with transits protected, a time-windowed biweight of 3 T14 with every planet's transits
//      masked, then windows of ±3 T14 around each predicted transit (another planet's transit divided out).
//   3. src/core/tesstimes.js measureTimes: joint shape, then each transit's mid-time with the shape fixed, flags.
// Writes data-src/tess/out/<planet>.json (the reduced product: shape, times, and the windows' flattened flux) and
// data-src/tess/esl_tess_times.csv (all planets measured so far; tools/timing/build_timing.mjs reads it as `esl-tess`).
// Times: the files' TIME + BJDREFI + BJDREFF, which SPOC, TESS-SPOC and QLP give as BJD_TDB (TIMESYS = TDB,
// TIMEREF = SOLARSYSTEM; checked on every file).
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { hostLightCurves, missionLightCurves, downloadLightCurve, lcRank, ticPosition } from './mast.mjs';
import { planetFile, transitSnr } from '../../src/core/tessproducts.js';
import { toiCandidates, addCandidates, TOI_URL } from './toi.mjs';
import { partFromLcFits, prepareParts } from '../../src/photometry/prep.js';
import { lightCurveFromFits } from '../../src/core/lcfits.js';
import { measureTimes, fillGeometry, ephemerisOffset, overlapping, ocTable, seasonEphemeris } from '../../src/core/tesstimes.js';
import { flatten, transitMask, K2_SURVEY_QUALITY } from '../../src/core/lcprep.js';
import { k2RollCorrect } from '../../src/core/k2.js';
import { expandLDTable, gridFromTable, interpLDGrid } from '../../src/core/ldest.js';
import { LD_TABLE_COMPACT } from '../../src/data/ld_table.js';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
// the mission: TESS (the default), or Kepler or K2 with the same measurement on the archive's PDCSAP light curves
const MISSION = (arg('--mission') || 'tess').toLowerCase(), MS = { tess: { name: 'TESS', part: 'S', band: 'TESS (approx.)' }, kepler: { name: 'Kepler', part: 'Q', band: 'Kepler (approx.)' }, k2: { name: 'K2', part: 'C', band: 'Kepler (approx.)' } }[MISSION];
if (!MS) { console.error('--mission tess | kepler | k2'); process.exit(1); }
const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = process.env.ESL_TESS_DIR || join(REPO, 'data-src', MISSION), OUT = join(SRC, 'out'), LC = join(SRC, 'lc');
const OFFLINE = process.argv.includes('--offline'), KEEP = process.argv.includes('--keep-raw') || OFFLINE, EVERY = process.argv.includes('--every'), TOI = process.argv.includes('--toi'), ALL = process.argv.includes('--all') || EVERY, REDO = process.argv.includes('--redo') || !(ALL || TOI);
const list = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : null);
const WANT_PL = list(arg('--planets')), WANT_HOST = list(arg('--hosts'));
const SHARD = arg('--shard') ? arg('--shard').split('/').map(Number) : null, CSV_ONLY = process.argv.includes('--csv');
if (SHARD && !(SHARD[1] > 0 && SHARD[0] >= 0 && SHARD[0] < SHARD[1])) { console.error('--shard k/n with 0 <= k < n'); process.exit(1); }
for (const d of [SRC, OUT, LC]) mkdirSync(d, { recursive: true });
const put = (p, txt) => { const q = `${p}.${process.pid}.part`; writeFileSync(q, txt); renameSync(q, p); }; // one temp per process: shards share lc/ and the CSV
const UA = { 'User-Agent': 'esl-tess (Exoplanet Science Lab)' };
export const VERSION = 'esl-tess 0.1';

// ---- the planets ----
const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = nea.columns.map((c) => c[0]), col = (r, k) => { const x = r[C.indexOf(k)]; return Array.isArray(x) ? x[0] : x; };
const byHost = new Map();
for (const r of nea.rows) {
  if (!col(r, 'tran_flag')) continue;
  const host = col(r, 'hostname'), name = col(r, 'pl_name');
  if (!byHost.has(host)) byHost.set(host, { host, tic: String(col(r, 'tic_id') || '').replace(/^TIC\s*/i, ''), ra: col(r, 'ra'), dec: col(r, 'dec'), teff: col(r, 'st_teff'), logg: col(r, 'st_logg'), feh: col(r, 'st_met'), mass: col(r, 'st_mass'), rad: col(r, 'st_rad'), planets: [] });
  const per = col(r, 'eph_per') || col(r, 'pl_orbper'), tmid = col(r, 'eph_per') ? col(r, 'eph_tmid') : col(r, 'pl_tranmid');
  // the catalogue's 1-sigma errors of P and Tc (larger of the two sides), for how far its prediction can be off
  const err = (k) => { const x = r[C.indexOf(k)]; return Array.isArray(x) ? Math.max(Math.abs(x[1] || 0), Math.abs(x[2] || 0)) : 0; };
  const ephErr = col(r, 'eph_per') ? { per: err('eph_per'), tmid: err('eph_tmid') } : { per: err('pl_orbper'), tmid: err('pl_tranmid') };
  const ecc = col(r, 'pl_orbeccen'), w = col(r, 'pl_orblper'), b = col(r, 'pl_imppar');
  // the geometry the archive gives, completed where it is empty (src/core/tesstimes.js fillGeometry)
  const H = byHost.get(host), dep = col(r, 'pl_trandep');
  const g = fillGeometry({ per, t14: col(r, 'pl_trandur') / 24, rprs: col(r, 'pl_ratror'), ars: col(r, 'pl_ratdor'), inc: col(r, 'pl_orbincl'), b, depth: dep > 0 ? dep / 100 : null, ecc: ecc > 0 && Number.isFinite(w) ? ecc : 0, omega: Number.isFinite(w) ? w : 90 }, { mass: H.mass, rad: H.rad });
  H.planets.push({ name, per, tmid, ephErr, t14: g.t14, rprs: g.rprs, ars: g.ars, inc: g.inc, derived: g.derived, ecc: ecc > 0 && Number.isFinite(w) ? ecc : 0, omega: ecc > 0 && Number.isFinite(w) ? w : 90 });
}
// the TESS Objects of Interest: open candidates joined to their hosts (tools/tess/toi.mjs)
let toiHosts = null;
if (TOI) {
  const f = join(SRC, 'toi/toi.csv'); mkdirSync(join(SRC, 'toi'), { recursive: true });
  if (!existsSync(f) || process.argv.includes('--toi-refresh')) { const r = await fetch(TOI_URL, { headers: UA }); if (!r.ok) throw new Error(`ExoFOP: HTTP ${r.status}`); put(f, await r.text()); }
  const confirmed = new Map(); for (const h of byHost.values()) if (h.tic) confirmed.set(h.tic, h.planets.map((p) => p.per));
  const { candidates, left } = toiCandidates(readFileSync(f, 'utf8'), confirmed);
  toiHosts = addCandidates(byHost, candidates);
  console.log(`TOIs: ${candidates.length} open candidates on ${toiHosts.size} hosts; left out ${Object.entries(left).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ')}`);
}
const timeable = ALL ? new Set(JSON.parse(readFileSync(join(SRC, 'inventory.json'), 'utf8')).hosts.filter((h) => (EVERY ? h.lc && Object.keys(h.lc).length : h.timeable > 0)).map((h) => h.host)) : null;
const outFile = (name) => join(OUT, planetFile(name));
const hosts = [...byHost.values()].filter((h) => (ALL && timeable.has(h.host)) || (TOI && !WANT_HOST && !WANT_PL && toiHosts.has(h.host)) || (WANT_HOST && WANT_HOST.includes(h.host)) || (WANT_PL && h.planets.some((p) => WANT_PL.includes(p.name))))
  .filter((h) => REDO || h.planets.some((p) => !existsSync(outFile(p.name))));
if (SHARD) hosts.splice(0, hosts.length, ...hosts.filter((h, i) => i % SHARD[1] === SHARD[0]));
if (!hosts.length && !CSV_ONLY) { console.error('no host found (--planets "WASP-12 b" or --hosts WASP-12)'); process.exit(1); }

// limb darkening: quadratic, TESS band, from the bundled PHOENIX table (prior centre; sigma 0.1 in the fit)
const LDG = gridFromTable(expandLDTable(LD_TABLE_COMPACT), 'quadratic');
const ldOf = (h) => interpLDGrid(LDG, h.teff || 5800, h.logg || 4.4, h.feh || 0, MS.band).coeffs.slice(0, 2);

// ---- MAST: the host's light curves, one per sector ----
async function lightCurves(h) {
  const listFile = join(LC, `${h.tic}.json`);
  if (OFFLINE) return JSON.parse(readFileSync(listFile, 'utf8'));
  // Kepler and K2 files carry positions of about 2000, the catalogue Gaia's of 2016: a star moving 0.4"/yr is outside
  // the search's 6" (Kepler-42, Kepler-444 were found with no Kepler data). The TIC's position is for epoch 2000, and
  // its KIC number picks the Kepler target itself.
  const at2000 = MISSION === 'tess' ? null : await ticPosition(h.tic).catch(() => null);
  const out = MISSION === 'tess' ? await hostLightCurves(h.tic) : await missionLightCurves(MISSION, { ra: at2000 ? at2000.ra : h.ra, dec: at2000 ? at2000.dec : h.dec, kic: MISSION === 'kepler' && at2000 ? at2000.kic : null }); put(listFile, JSON.stringify(out)); return out;
}
async function download(tic, p) {
  const dir = join(LC, String(tic)), f = join(dir, p.name); mkdirSync(dir, { recursive: true });
  if (existsSync(f)) return readFileSync(f);
  if (OFFLINE) throw new Error(`${f} missing`);
  const b = await downloadLightCurve(p, { headers: UA }); writeFileSync(f, b); return b;
}

const r7 = (x) => Number(x.toFixed(7)), s6 = (x) => Number(x.toPrecision(6));
const csvFile = join(SRC, `esl_${MISSION}_times.csv`), csvRows = new Map();
if (existsSync(csvFile)) for (const line of readFileSync(csvFile, 'utf8').split('\n').slice(1)) if (line.trim()) { const name = line.split(',')[0].replace(/"/g, ''); if (!csvRows.has(name)) csvRows.set(name, []); csvRows.get(name).push(line); }

// a host that failed (MAST did not answer, a file did not download) ends the tool with code 3, so a caller never reads
// its missing product as "no light curve" (system.mjs once filed 18 Kepler hosts as without data that way)
if (!CSV_ONLY) for (const h of hosts) { try { await oneHost(h); } catch (err) { console.log(`${h.host}: FAILED ${err.message}`); if (process.env.ESL_DEBUG) console.log(err.stack); process.exitCode = 3; } }
async function oneHost(h) {
  const t0 = performance.now();
  if (!/^\d+$/.test(h.tic)) { console.log(`${h.host}: no TIC id, skipped`); return; }
  const lcs = await lightCurves(h);
  console.log(`${h.host} (TIC ${h.tic}${lcs[0] && lcs[0].target ? ', ' + lcs[0].target : ''}): ${lcs.length} ${MS.name} light curves: ${lcs.map((p) => `${p.sector} ${p.author}${p.author === 'SPOC' ? '' : ` ${Math.round(p.cadence / 60)} min`}`).join(', ')}`);
  if (!lcs.length) return;
  const lcsTarget = lcs[0].target || null;
  let parts = [], files = [], notLoaded = 0;
  for (const p of lcs) {
    // a light curve that cannot be used (a QLP sector with no flux, a time system other than BJD_TDB) is left out with
    // its reason; the host's other sectors go on
    try {
      const buf = await download(h.tic, p), ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      const meta = (await lightCurveFromFits(ab, { quality: 'none' })).meta;
      if (meta.timeSystem !== 'BJD_TDB') throw new Error(`time system ${meta.timeSystem}, expected BJD_TDB`);
      const part = await partFromLcFits(ab, `${MS.part}${p.sector} ${p.author}`, MISSION === 'k2' ? { quality: K2_SURVEY_QUALITY, flux: 'sap' } : { quality: 'default' });
      part.exptime = part.exptime || p.cadence; part.sector = p.sector; part.authorLabel = p.author; part.rank = MISSION === 'tess' ? lcRank(p) : p.cadence;
      parts.push(part); files.push({ sector: p.sector, author: p.author, cadence: p.cadence, name: p.name, bytes: p.bytes, flux: part.fluxColumn, kept: part.kept, dropped: part.dropped });
    } catch (err) { if (/^could not download/.test(err.message)) notLoaded++; console.log(`  sector ${p.sector} ${p.author} left out: ${err.message}`); files.push({ sector: p.sector, author: p.author, cadence: p.cadence, name: p.name, bytes: p.bytes, skipped: err.message }); }
  }
  // light curves covering the same days (TESS-SPOC's files numbered outside the sectors, "s1751", overlap regular ones):
  // the better-ranked one is kept
  const span = (q) => { let a = Infinity, b = -Infinity; for (const x of q.t) if (Number.isFinite(x)) { a = Math.min(a, x); b = Math.max(b, x); } return { start: a, end: b }; };
  const dropIx = new Set(overlapping(parts.map((q) => ({ ...span(q), rank: q.rank }))));
  for (const i of dropIx) { const q = parts[i]; console.log(`  sector ${q.sector} ${q.authorLabel} left out: it covers the days of a better-ranked light curve`); const fr = files.find((x) => x.sector === q.sector && x.author === q.authorLabel && !x.skipped); if (fr) fr.skipped = 'overlaps a better-ranked light curve'; }
  parts = parts.filter((q, i) => !dropIx.has(i));
  // a file MAST did not deliver is a failure, not an unusable light curve: the host is measured again on its next run
  if (notLoaded) throw new Error(`${notLoaded} of ${lcs.length} light curves not downloaded`);
  if (!parts.length) { console.log('  no usable light curve'); return; }
  const planets = h.planets.filter((p) => p.per > 0 && Number.isFinite(p.tmid) && p.t14 > 0).map((p) => ({ ...p }));
  if (!planets.length) { console.log('  no planet with a period, mid-time and duration'); return; }
  // K2: the roll taken out of the SAP flux against the centroid, the known transits left out of the relation (src/core/k2.js)
  if (MISSION === 'k2') for (const q of parts) { const C = q.fluxColumn === 'SAP_FLUX' ? k2RollCorrect(q.t, q.f, q.e, q.x, q.y, { mask: transitMask(q.t, planets, 2), maxDepth: Math.max(0.002, 1.5 * Math.max(...planets.map((p) => (p.rprs > 0 ? p.rprs * p.rprs : 0)))) }) : null;
    if (C) { console.log(`  campaign ${q.sector}: roll correction in windows of ${C.windowDays} d, scatter ${(C.rmsBefore * 1e6).toFixed(0)} to ${(C.rmsAfter * 1e6).toFixed(0)} ppm, ${C.dropped} spikes dropped`); q.t = C.t; q.f = C.f; q.e = C.e || q.e; q.x = q.y = null; q.roll = { windowDays: C.windowDays, before_ppm: +(C.rmsBefore * 1e6).toFixed(0), after_ppm: +(C.rmsAfter * 1e6).toFixed(0), dropped: C.dropped }; const fr = files.find((x) => x.sector === q.sector && !x.skipped); if (fr) fr.roll = q.roll; }
    else console.log(`  campaign ${q.sector}: no roll correction (${q.fluxColumn}, ${q.x ? 'too few points' : 'no centroid'})`); }
  const t14max = Math.max(...planets.map((p) => p.t14));
  // where the transits really are: a box slid around each prediction in flux flattened without a mask (an old
  // ephemeris can be hours off, and the mask and the windows would then miss the transit)
  let S;
  {
    const flat = parts.map((q) => { const med = [...q.f].filter(Number.isFinite).sort((a, b) => a - b), m = med[med.length >> 1] || 1; const tt = Float64Array.from(q.t), fl = flatten(tt, Float64Array.from(q.f, (v) => v / m), { window: Math.max(0.5, 3 * t14max) }).flat; return { t: tt, f: fl, e: Float64Array.from(q.e, (v) => (v > 0 ? v / m : 1e-3)) }; });
    const order = flat.map((q, i) => i).sort((x, y) => flat[x].t[0] - flat[y].t[0]), cat = (k) => Float64Array.from(order.flatMap((i) => Array.from(flat[i][k]))); S = { t: cat('t'), f: cat('f'), e: cat('e') };
    for (const p of planets) {
      // the prediction's own uncertainty at the data's middle epoch (P and Tc errors carried forward)
      const tm = (S.t[0] + S.t[S.t.length - 1]) / 2, En = Math.round((tm - p.tmid) / p.per), sigma = p.ephErr && (p.ephErr.per > 0 || p.ephErr.tmid > 0) ? Math.hypot(p.ephErr.tmid, En * p.ephErr.per) : null;
      const o = ephemerisOffset(S.t, S.f, S.e, { ...p, sigma }, { others: planets.filter((q) => q !== p) });
      p.shift = o.moved ? o.shift : 0;
      if (o.moved) { console.log(`  ${p.name}: transits ${(o.shift * 1440).toFixed(0)} min from the catalogue's prediction (box SNR ${o.snr.toFixed(1)} there, ${o.snr0.toFixed(1)} at the prediction, noise scale ${o.scale.toFixed(1)}, catalogue's ±${sigma ? (sigma * 1440).toFixed(0) : '?'} min, deeper by 1σ in ${Math.round(o.agree * o.transits)} of ${o.transits} transits); ephemeris moved`); p.tmid += o.shift; }
      else if (Math.abs(o.best) > p.t14 / 4 && o.snr >= 5 && o.snr >= o.snr0 + 3) console.log(`  ${p.name}: a deeper box ${(o.best * 1440).toFixed(0)} min from the prediction (SNR ${o.snr.toFixed(1)}, deeper by 1σ in ${Math.round(o.agree * o.transits)} of ${o.transits} transits, catalogue's ±${sigma ? (sigma * 1440).toFixed(0) : '?'} min) not taken; ephemeris kept`);
      if (process.env.ESL_DEBUG) console.log(`  ${p.name}: ephemerisOffset ${JSON.stringify(o)}`);
    }
  }
  let R; const ld = ldOf(h), todo = planets.filter((p) => !((WANT_PL && !ALL && !WANT_PL.includes(p.name)) || (!REDO && existsSync(outFile(p.name))))), measured = new Map();
  const nGood = (M) => M.rows.filter((r) => !r.bad.length).length;
  // times that may move windows or the ephemeris: single transits detected at 7σ in the median (a planet too shallow to
  // time has a few 'good' times at 3σ that are noise: WASP-47 e in K2 got a period of 0.7477 d from thirteen of them)
  const strong = (M) => { const v = M.rows.filter((r) => !r.bad.length && r.chi2r !== undefined).map(transitSnr).sort((x, y) => x - y); return v.length > 0 && v[v.length >> 1] >= 7; };
  const timeAll = () => {
  R = prepareParts(parts, planets, { window: Math.max(0.5, 3 * t14max), durations: 3, divideOthers: true });
  for (const p of todo) { try { measured.set(p.name, measure(p)); } catch (err) { console.log(`  ${p.name}: FAILED ${err.message}`); if (process.env.ESL_DEBUG) console.log(err.stack); } }
  // transits that wander by more than a window (TOI-216: days): the windows are placed again by the departures
  // measured so far (ocTable), which reaches the neighbours of the transits already found; repeated while it gains times
  // a season with none of its transits timed (the departures change by more than a window across the gap before it):
  // the transits are looked for along a line of their own in that season's light curve (seasonEphemeris)
  const seasons = []; { const sp = parts.map((q) => [q.t.find(Number.isFinite), q.t.findLast(Number.isFinite)]).sort((x, y) => x[0] - y[0]); for (const [a, b] of sp) { const L = seasons[seasons.length - 1]; if (L && a - L.b < 40) L.b = Math.max(L.b, b); else seasons.push({ a, b }); } }
  for (const p of [...todo].sort((x, y) => (y.rprs || 0) - (x.rprs || 0))) { const X = measured.get(p.name); if (!X || !X.M) continue; p.found = [];
    const good = X.M.rows.filter((r) => !r.bad.length); if (good.length === X.M.rows.length) continue;
    const base = { ...p, oc: ocTable(X.M.rows, p, { reach: 0 }) };
    // a long season in pieces of four orbits (60 days at least): the departures are not a line over a year
    const pieces = seasons.flatMap((se) => { const n = Math.max(1, Math.ceil((se.b - se.a) / Math.max(4 * p.per, 60))), w = (se.b - se.a) / n; return Array.from({ length: n }, (_, i) => ({ a: se.a + i * w, b: se.a + (i + 1) * w })); });
    for (const se of pieces) { const here = X.M.rows.filter((r) => r.tc > se.a && r.tc < se.b); if (!here.length || here.some((r) => !r.bad.length)) continue;
      const o = seasonEphemeris(S.t, S.f, S.e, base, { a: se.a, b: se.b, others: planets.filter((q) => q !== p).map((q) => ({ ...q, oc: ocTable(((measured.get(q.name) || {}).M || { rows: [] }).rows, q, { reach: 0, extra: q.found }) })) });
      if (process.env.ESL_DEBUG) console.log(`  ${p.name}: season ${se.a.toFixed(0)} to ${se.b.toFixed(0)}: ${JSON.stringify({ ...o, epochs: o.epochs.length })}`);
      if (o.found) { p.found.push(...o.epochs); console.log(`  ${p.name}: ${o.transits} transit${o.transits > 1 ? 's' : ''} of BJD ${se.a.toFixed(0)} to ${se.b.toFixed(0)} found ${(o.shift * 1440).toFixed(0)} min from the prediction${o.drift ? `, drifting ${(o.drift * 1440).toFixed(1)} min per orbit` : ''} (joined SNR ${o.snr.toFixed(1)}, ${o.z.toFixed(1)} above the grid's scatter)`); } }
  }
  for (let pass = 1; pass <= 6; pass++) {
    const again = todo.filter((p) => { const X = measured.get(p.name); if (!X || !X.M || X.settled) return false; if (!strong(X.M)) { X.settled = true; return false; } const tab = ocTable(X.M.rows, p, { reach: 2.4 * p.t14, extra: p.found }); if (!tab) { X.settled = true; return false; } p.oc = tab; return true; });
    if (!again.length) break;
    R = prepareParts(parts, planets, { window: Math.max(0.5, 3 * t14max), durations: 3, divideOthers: true });
    for (const p of again) { const before = measured.get(p.name);
      try { const X = measure(p); X.passes = pass; if (nGood(X.M) > nGood(before.M)) { console.log(`  ${p.name}: windows placed by ${p.oc.length} measured times (pass ${pass}): ${nGood(X.M)} good times, ${nGood(before.M)} before`); measured.set(p.name, X); } else { before.settled = true; } }
      catch (err) { before.settled = true; console.log(`  ${p.name}: pass ${pass} failed (${err.message}); the earlier times kept`); } }
  }
  };
  timeAll();
  // a period too far off for the epochs to be counted (the transits found run more than a fifth of an orbit from the
  // ephemeris): a line through the times found, counted from one to the next with the spacing of neighbouring
  // transits, becomes the ephemeris, and the planet is measured again from the start (once)
  let again = false;
  for (const p of todo) { const X = measured.get(p.name), ok = X && X.M ? X.M.rows.filter((r) => !r.bad.length).sort((x, y) => x.tc - y.tc) : []; if (ok.length < 4 || !strong(X.M)) continue;
    if (!ok.some((r) => Math.abs(r.tc - (p.tmid + r.epoch * p.per)) > 0.2 * p.per)) continue;
    const gaps = ok.slice(1).map((r, i) => r.tc - ok[i].tc).filter((g) => g > 0.5 * p.per && g < 1.5 * p.per).sort((x, y) => x - y); if (gaps.length < 3) continue;
    const pl = gaps[gaps.length >> 1], E = [0]; for (let i = 1; i < ok.length; i++) E.push(E[i - 1] + Math.round((ok[i].tc - ok[i - 1].tc) / pl));
    let sx = 0, sy = 0, sxx = 0, sxy = 0; ok.forEach((r, i) => { sx += E[i]; sy += r.tc; sxx += E[i] * E[i]; sxy += E[i] * r.tc; }); const n = ok.length, per = (n * sxy - sx * sy) / (n * sxx - sx * sx), t0 = (sy - per * sx) / n;
    console.log(`  ${p.name}: the transits found run up to ${(Math.max(...ok.map((r) => Math.abs(r.tc - (p.tmid + r.epoch * p.per)))) / p.per).toFixed(2)} orbits from the ephemeris; a line through the ${n} times: P ${per.toFixed(6)} d (catalogue ${p.per}); measured again with it`);
    p.catalogue = { per: p.per, tmid: p.tmid }; p.per = per; p.tmid = t0 + Math.round((p.tmid - t0) / per) * per; p.oc = null; p.found = []; p.refit = true; again = true; }
  if (again) { measured.clear(); timeAll(); }
  for (const p of todo) { const X = measured.get(p.name); if (X && X.M) write(p, X); }
  function measure(p) {
    const wins = R.windows.filter((w) => w.planet === p.name).map((w) => {
      const seg = R.segment[w.idx[0]], part = parts[seg];
      return { t: Float64Array.from(w.idx, (i) => R.t[i]), f: Float64Array.from(w.f), e: Float64Array.from(w.idx, (i) => R.e[i]), tc: w.tc, epoch: w.epoch,
        exptime: part.exptime / 86400, coverage: w.coverage, before: w.before, after: w.after, overlaps: w.overlaps, sector: part.sector, author: part.authorLabel, oc: w.oc || 0 };
    });
    if (!wins.length) { console.log(`  ${p.name}: no transit in the data`); return { M: null, settled: true }; }
    return { M: measureTimes(wins, { ...p, ld }), wins };
  }
  function write(p, { M, wins, passes = 0 }) {
    const good = M.rows.filter((r) => !r.bad.length), med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const product = {
      format: 'esl-tess-times', version: VERSION, built: new Date().toISOString().slice(0, 10), planet: p.name, host: h.host, tic: Number(h.tic), mission: MS.name, ...(lcsTarget ? { target: lcsTarget } : {}),
      ...(p.candidate ? { candidate: true, disposition: p.disposition } : {}),
      ephemeris: { per: p.per, tmid: p.tmid, shift_min: s6((p.shift || 0) * 1440), ...(p.refit ? { refit: true, catalogue: p.catalogue } : {}), source: (p.candidate ? 'ExoFOP TOI table (Epoch (BJD), Period (days)), data-src/tess/toi/toi.csv' : 'NASA Exoplanet Archive snapshot (eph_* else pl_*), public/catalog-table/nea.json') + '; tmid moved by shift_min when the transits were found elsewhere (ephemerisOffset)' + (p.refit ? '; then replaced by a line through the times found (the catalogue\'s period ran the transits more than a fifth of an orbit off)' : '') },
      geometry_derived: p.derived || [], ...(passes ? { placed_passes: passes } : {}),
      method: 'src/core/tesstimes.js measureTimes; preparation src/photometry/prep.js prepareParts (quality default, biweight 3 T14, windows ±3 T14)',
      ld_prior: { law: 'quadratic', u: ld.map(s6), sigma: 0.1, table: `src/data/ld_table.js ${MS.band}` },
      shape: Object.fromEntries(Object.entries(M.shape).map(([k, v]) => [k, s6(v)])), files,
      times: M.rows.map((r) => ({ epoch: r.epoch, bjd_tdb: r7(r.tc), err: s6(r.e), err_white: s6(r.eWhite), beta: s6(r.beta), chi2r: s6(r.chi2r), n: r.n, dchi2: s6(r.dchi2), ...(r.wide ? { wide: true } : {}), ...(r.placed ? { placed_min: s6(r.placed * 1440) } : {}), coverage: s6(r.coverage), sector: r.sector, author: r.author, exptime_s: Math.round(r.exptime * 86400), oc_min: s6((r.oc || 0) * 1440), flags: r.flags, bad: r.bad })),
      windows: wins.map((w) => ({ epoch: w.epoch, sector: w.sector, t: Array.from(w.t, (x) => r7(x - 2457000)), f: Array.from(w.f, s6), e: Array.from(w.e, (x) => Number(x.toPrecision(3))) })),
    };
    const json = JSON.stringify(product), file = outFile(p.name);
    put(file, json); const gz = gzipSync(json).length;
    csvRows.set(p.name, M.rows.map((r) => `"${p.name}",${r.epoch},${r.tc.toFixed(7)},${r.e.toPrecision(4)},${r.sector},${r.author},${Math.round(r.exptime * 86400)},"${r.flags.join('; ')}","${r.bad.join('; ')}"`));
    const errs = good.length ? `median error ${(med(good.map((r) => r.e)) * 1440).toFixed(2)} min (white ${(med(good.map((r) => r.eWhite)) * 1440).toFixed(2)}, beta ${med(good.map((r) => r.beta)).toFixed(2)})` : 'no good time';
    console.log(`  ${p.name}: ${M.rows.length} transits, ${good.length} good; ${errs}; `
      + `shape Rp/R★ ${M.shape.rprs.toFixed(4)} a/R★ ${M.shape.ars.toFixed(3)} i ${M.shape.inc.toFixed(2)} u ${M.shape.ld0.toFixed(2)},${M.shape.ld1.toFixed(2)}; product ${(json.length / 1e6).toFixed(2)} MB (${(gz / 1e6).toFixed(2)} MB gzipped)`);
    const bad = M.rows.filter((r) => r.bad.length); if (bad.length) console.log(`    left out: ${bad.map((r) => `E${r.epoch} (${r.bad.join(', ')})`).join('; ')}`);
  }
  if (!KEEP) rmSync(join(LC, String(h.tic)), { recursive: true, force: true });
  console.log(`  ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  if (!SHARD) writeCsv();
}
function writeCsv() {
  const all = [...csvRows.keys()].sort().flatMap((k) => csvRows.get(k));
  put(csvFile, 'planet,epoch,bjd_tdb,err_days,sector,author,exptime_s,flags,bad\n' + all.join('\n') + '\n');
  return all.length;
}
// the CSV from every product in data-src/tess/out/ (the source of truth: shards each wrote their own planets)
for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json'))) {
  try { const P = JSON.parse(readFileSync(join(OUT, f), 'utf8')); csvRows.set(P.planet, P.times.map((r) => `"${P.planet}",${r.epoch},${r.bjd_tdb.toFixed(7)},${Number(r.err).toPrecision(4)},${r.sector},${r.author},${r.exptime_s},"${r.flags.join('; ')}","${r.bad.join('; ')}"`)); }
  catch (err) { console.log(`${f}: not read (${err.message})`); }
}
console.log(`wrote ${csvFile} (${writeCsv()} times)`);
