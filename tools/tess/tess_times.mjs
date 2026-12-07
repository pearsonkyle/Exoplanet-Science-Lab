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
import { mastInvoke, tessFileClass } from './mast.mjs';
import { toiCandidates, addCandidates, TOI_URL } from './toi.mjs';
import { partFromLcFits, prepareParts } from '../../src/photometry/prep.js';
import { lightCurveFromFits } from '../../src/core/lcfits.js';
import { measureTimes, fillGeometry, ephemerisOffset, overlapping } from '../../src/core/tesstimes.js';
import { flatten } from '../../src/core/lcprep.js';
import { expandLDTable, gridFromTable, interpLDGrid } from '../../src/core/ldest.js';
import { LD_TABLE_COMPACT } from '../../src/data/ld_table.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src/tess'), OUT = join(SRC, 'out'), LC = join(SRC, 'lc');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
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
  if (!byHost.has(host)) byHost.set(host, { host, tic: String(col(r, 'tic_id') || '').replace(/^TIC\s*/i, ''), teff: col(r, 'st_teff'), logg: col(r, 'st_logg'), feh: col(r, 'st_met'), mass: col(r, 'st_mass'), rad: col(r, 'st_rad'), planets: [] });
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
const outFile = (name) => join(OUT, `${name.replace(/[^\w.-]+/g, '_')}.json`);
const hosts = [...byHost.values()].filter((h) => (ALL && timeable.has(h.host)) || (TOI && !WANT_HOST && !WANT_PL && toiHosts.has(h.host)) || (WANT_HOST && WANT_HOST.includes(h.host)) || (WANT_PL && h.planets.some((p) => WANT_PL.includes(p.name))))
  .filter((h) => REDO || h.planets.some((p) => !existsSync(outFile(p.name))));
if (SHARD) hosts.splice(0, hosts.length, ...hosts.filter((h, i) => i % SHARD[1] === SHARD[0]));
if (!hosts.length && !CSV_ONLY) { console.error('no host found (--planets "WASP-12 b" or --hosts WASP-12)'); process.exit(1); }

// limb darkening: quadratic, TESS band, from the bundled PHOENIX table (prior centre; sigma 0.1 in the fit)
const LDG = gridFromTable(expandLDTable(LD_TABLE_COMPACT), 'quadratic');
const ldOf = (h) => interpLDGrid(LDG, h.teff || 5800, h.logg || 4.4, h.feh || 0, 'TESS (approx.)').coeffs.slice(0, 2);

// ---- MAST: the host's light curves, one per sector ----
const RANK = (p) => (p.author === 'SPOC' && p.cadence === 120 ? 0 : p.author === 'SPOC' ? 1 : p.author === 'TESS-SPOC' ? 2 : 3);
async function lightCurves(tic) {
  const listFile = join(LC, `${tic}.json`);
  if (OFFLINE) return JSON.parse(readFileSync(listFile, 'utf8'));
  const obs = await mastInvoke('Mast.Caom.Filtered', { columns: 'obsid,obs_id,provenance_name,sequence_number', filters: [
    { paramName: 'target_name', values: [String(tic)] }, { paramName: 'obs_collection', values: ['TESS', 'HLSP'] }, { paramName: 'provenance_name', values: ['SPOC', 'TESS-SPOC', 'QLP'] }, { paramName: 'dataproduct_type', values: ['timeseries'] }] });
  const single = obs.filter((o) => !/-s\d{4}-s\d{4}-/.test(o.obs_id));
  const prods = single.length ? await mastInvoke('Mast.Caom.Products', { obsid: single.map((o) => o.obsid).join(',') }) : [];
  const by = new Map();
  for (const d of prods) { const k = tessFileClass(d.productFilename); if (!k || k.kind !== 'lc') continue; const p = { ...k, name: d.productFilename, uri: d.dataURI, bytes: Number(d.size) }; const cur = by.get(k.sector); if (!cur || RANK(p) < RANK(cur)) by.set(k.sector, p); }
  const out = [...by.values()].sort((a, b) => a.sector - b.sector);
  put(listFile, JSON.stringify(out)); return out;
}
async function download(tic, p) {
  const dir = join(LC, String(tic)), f = join(dir, p.name); mkdirSync(dir, { recursive: true });
  if (existsSync(f)) return readFileSync(f);
  if (OFFLINE) throw new Error(`${f} missing`);
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(`https://mast.stsci.edu/api/v0.1/Download/file?uri=${encodeURIComponent(p.uri)}`, { headers: UA, signal: AbortSignal.timeout(300e3) });
      if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length === p.bytes || !p.bytes) { writeFileSync(f, b); return b; } }
    } catch { /* retry */ }
    await new Promise((res) => setTimeout(res, 3000 * (k + 1)));
  }
  throw new Error(`could not download ${p.name}`);
}

const r7 = (x) => Number(x.toFixed(7)), s6 = (x) => Number(x.toPrecision(6));
const csvFile = join(SRC, 'esl_tess_times.csv'), csvRows = new Map();
if (existsSync(csvFile)) for (const line of readFileSync(csvFile, 'utf8').split('\n').slice(1)) if (line.trim()) { const name = line.split(',')[0].replace(/"/g, ''); if (!csvRows.has(name)) csvRows.set(name, []); csvRows.get(name).push(line); }

if (!CSV_ONLY) for (const h of hosts) { try { await oneHost(h); } catch (err) { console.log(`${h.host}: FAILED ${err.message}`); if (process.env.ESL_DEBUG) console.log(err.stack); } }
async function oneHost(h) {
  const t0 = performance.now();
  if (!/^\d+$/.test(h.tic)) { console.log(`${h.host}: no TIC id, skipped`); return; }
  const lcs = await lightCurves(h.tic);
  console.log(`${h.host} (TIC ${h.tic}): ${lcs.length} sectors with a light curve: ${lcs.map((p) => `${p.sector} ${p.author}${p.author === 'SPOC' ? '' : ` ${p.cadence / 60} min`}`).join(', ')}`);
  if (!lcs.length) return;
  let parts = [], files = [];
  for (const p of lcs) {
    // a light curve that cannot be used (a QLP sector with no flux, a time system other than BJD_TDB) is left out with
    // its reason; the host's other sectors go on
    try {
      const buf = await download(h.tic, p), ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      const meta = (await lightCurveFromFits(ab, { quality: 'none' })).meta;
      if (meta.timeSystem !== 'BJD_TDB') throw new Error(`time system ${meta.timeSystem}, expected BJD_TDB`);
      const part = await partFromLcFits(ab, `S${p.sector} ${p.author}`, { quality: 'default' });
      part.exptime = part.exptime || p.cadence; part.sector = p.sector; part.authorLabel = p.author; part.rank = RANK(p);
      parts.push(part); files.push({ sector: p.sector, author: p.author, cadence: p.cadence, name: p.name, bytes: p.bytes, flux: part.fluxColumn, kept: part.kept, dropped: part.dropped });
    } catch (err) { console.log(`  sector ${p.sector} ${p.author} left out: ${err.message}`); files.push({ sector: p.sector, author: p.author, cadence: p.cadence, name: p.name, bytes: p.bytes, skipped: err.message }); }
  }
  // light curves covering the same days (TESS-SPOC's files numbered outside the sectors, "s1751", overlap regular ones):
  // the better-ranked one is kept
  const span = (q) => { let a = Infinity, b = -Infinity; for (const x of q.t) if (Number.isFinite(x)) { a = Math.min(a, x); b = Math.max(b, x); } return { start: a, end: b }; };
  const dropIx = new Set(overlapping(parts.map((q) => ({ ...span(q), rank: q.rank }))));
  for (const i of dropIx) { const q = parts[i]; console.log(`  sector ${q.sector} ${q.authorLabel} left out: it covers the days of a better-ranked light curve`); const fr = files.find((x) => x.sector === q.sector && x.author === q.authorLabel && !x.skipped); if (fr) fr.skipped = 'overlaps a better-ranked light curve'; }
  parts = parts.filter((q, i) => !dropIx.has(i));
  if (!parts.length) { console.log('  no usable light curve'); return; }
  const planets = h.planets.filter((p) => p.per > 0 && Number.isFinite(p.tmid) && p.t14 > 0).map((p) => ({ ...p }));
  if (!planets.length) { console.log('  no planet with a period, mid-time and duration'); return; }
  const t14max = Math.max(...planets.map((p) => p.t14));
  // where the transits really are: a box slid around each prediction in flux flattened without a mask (an old
  // ephemeris can be hours off, and the mask and the windows would then miss the transit)
  {
    const flat = parts.map((q) => { const med = [...q.f].filter(Number.isFinite).sort((a, b) => a - b), m = med[med.length >> 1] || 1; const tt = Float64Array.from(q.t), fl = flatten(tt, Float64Array.from(q.f, (v) => v / m), { window: Math.max(0.5, 3 * t14max) }).flat; return { t: tt, f: fl, e: Float64Array.from(q.e, (v) => (v > 0 ? v / m : 1e-3)) }; });
    const cat = (k) => Float64Array.from(flat.flatMap((q) => Array.from(q[k]))), S = { t: cat('t'), f: cat('f'), e: cat('e') };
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
  const R = prepareParts(parts, planets, { window: Math.max(0.5, 3 * t14max), durations: 3, divideOthers: true });
  const ld = ldOf(h);
  for (const p of planets) {
    if ((WANT_PL && !ALL && !WANT_PL.includes(p.name)) || (!REDO && existsSync(outFile(p.name)))) continue;
    try { onePlanet(p); } catch (err) { console.log(`  ${p.name}: FAILED ${err.message}`); if (process.env.ESL_DEBUG) console.log(err.stack); }
  }
  function onePlanet(p) {
    const wins = R.windows.filter((w) => w.planet === p.name).map((w) => {
      const seg = R.segment[w.idx[0]], part = parts[seg];
      return { t: Float64Array.from(w.idx, (i) => R.t[i]), f: Float64Array.from(w.idx, (i) => R.f[i]), e: Float64Array.from(w.idx, (i) => R.e[i]), tc: w.tc, epoch: w.epoch,
        exptime: part.exptime / 86400, coverage: w.coverage, before: w.before, after: w.after, overlaps: w.overlaps, sector: part.sector, author: part.authorLabel };
    });
    if (!wins.length) { console.log(`  ${p.name}: no transit in the data`); return; }
    const M = measureTimes(wins, { ...p, ld });
    const good = M.rows.filter((r) => !r.bad.length), med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const product = {
      format: 'esl-tess-times', version: VERSION, built: new Date().toISOString().slice(0, 10), planet: p.name, host: h.host, tic: Number(h.tic),
      ...(p.candidate ? { candidate: true, disposition: p.disposition } : {}),
      ephemeris: { per: p.per, tmid: p.tmid, shift_min: s6((p.shift || 0) * 1440), source: (p.candidate ? 'ExoFOP TOI table (Epoch (BJD), Period (days)), data-src/tess/toi/toi.csv' : 'NASA Exoplanet Archive snapshot (eph_* else pl_*), public/catalog-table/nea.json') + '; tmid moved by shift_min when the transits were found elsewhere (ephemerisOffset)' },
      geometry_derived: p.derived || [],
      method: 'src/core/tesstimes.js measureTimes; preparation src/photometry/prep.js prepareParts (quality default, biweight 3 T14, windows ±3 T14)',
      ld_prior: { law: 'quadratic', u: ld.map(s6), sigma: 0.1, table: 'src/data/ld_table.js TESS (approx.)' },
      shape: Object.fromEntries(Object.entries(M.shape).map(([k, v]) => [k, s6(v)])), files,
      times: M.rows.map((r) => ({ epoch: r.epoch, bjd_tdb: r7(r.tc), err: s6(r.e), err_white: s6(r.eWhite), beta: s6(r.beta), chi2r: s6(r.chi2r), n: r.n, dchi2: s6(r.dchi2), coverage: s6(r.coverage), sector: r.sector, author: r.author, exptime_s: Math.round(r.exptime * 86400), oc_min: s6((r.oc || 0) * 1440), flags: r.flags, bad: r.bad })),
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
