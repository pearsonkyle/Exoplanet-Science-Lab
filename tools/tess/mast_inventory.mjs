// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What TESS holds for the catalogue's transiting planets, and how big it is (the ESL TESS timing survey, docs/ARCHIVE.md).
//
//   node tools/tess/mast_inventory.mjs                       # every transiting planet's host in the NASA archive snapshot
//   node tools/tess/mast_inventory.mjs --hosts WASP-12,HAT-P-7,TrES-2,TOI-519
//   node tools/tess/mast_inventory.mjs --offline             # from data-src/tess/ as cached
//
// Per host (TIC id from public/catalog-table/nea.json): MAST's CAOM observations of the SPOC (2 min, 20 s), TESS-SPOC
// and QLP light curves, one per sector, then the product list of each observation with the real file sizes. Nothing is
// downloaded but the lists. Writes data-src/tess/inventory.json (per host: products with sector, author, cadence,
// kind, bytes) and prints totals by product class, plus the volume of the windows of ±3 transit durations the pipeline
// keeps (tools/tess/tess_times.mjs), from each planet's period and duration.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mastInvoke, tessFileClass } from './mast.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src/tess');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const OFFLINE = process.argv.includes('--offline'), ONLY = arg('--hosts') ? arg('--hosts').split(',').map((s) => s.trim().toLowerCase()) : null;
const OUT = join(SRC, ONLY ? 'inventory_sample.json' : 'inventory.json');
mkdirSync(SRC, { recursive: true });
const put = (p, x) => { writeFileSync(p + '.part', JSON.stringify(x)); renameSync(p + '.part', p); };

// ---- the hosts: transiting planets of the archive snapshot, with their TIC ----
const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), c = (n) => nea.columns.findIndex((x) => x[0] === n), v = (x) => (Array.isArray(x) ? x[0] : x);
const hosts = new Map();
for (const r of nea.rows) {
  if (!v(r[c('tran_flag')])) continue;
  const host = r[c('hostname')], tic = String(r[c('tic_id')] || '').replace(/^TIC\s*/i, '');
  if (ONLY && !ONLY.includes(String(host).toLowerCase())) continue;
  if (!hosts.has(host)) hosts.set(host, { host, tic: /^\d+$/.test(tic) ? tic : null, tmag: v(r[c('sy_tmag')]), planets: [] });
  const dep = v(r[c('pl_trandep')]), rr = v(r[c('pl_ratror')]);
  hosts.get(host).planets.push({ name: r[c('pl_name')], per: v(r[c('pl_orbper')]), t14h: v(r[c('pl_trandur')]), depth: dep > 0 ? dep / 100 : rr > 0 ? rr * rr : null });
}
const H = [...hosts.values()], withTic = H.filter((h) => h.tic);
console.log(`${H.length} hosts of transiting planets, ${withTic.length} with a TIC id`);

// ---- 1. observations: one CAOM query per 400 TIC ids ----
const obsFile = join(SRC, ONLY ? 'caom_obs_sample.json' : 'caom_obs.json');
let obs;
if (OFFLINE || existsSync(obsFile)) obs = JSON.parse(readFileSync(obsFile, 'utf8'));
else {
  obs = [];
  for (let i = 0; i < withTic.length; i += 400) {
    const ids = withTic.slice(i, i + 400).map((h) => h.tic);
    const rows = await mastInvoke('Mast.Caom.Filtered', { columns: 'obsid,obs_collection,provenance_name,target_name,sequence_number,t_exptime,obs_id', filters: [
      { paramName: 'target_name', values: ids }, { paramName: 'obs_collection', values: ['TESS', 'HLSP'] }, { paramName: 'provenance_name', values: ['SPOC', 'TESS-SPOC', 'QLP'] }, { paramName: 'dataproduct_type', values: ['timeseries'] }] });
    obs.push(...rows.map((d) => [d.obsid, d.provenance_name, d.target_name, d.sequence_number, d.t_exptime, d.obs_id]));
    console.log(`  observations: ${i + ids.length} / ${withTic.length} hosts, ${obs.length} rows`);
  }
  put(obsFile, obs);
}
// single-sector observations only (the multi-sector ones hold data-validation reports, no light curves)
const single = obs.filter((o) => !/-s\d{4}-s\d{4}-/.test(o[5]));
console.log(`${obs.length} observations, ${single.length} of one sector`);

// ---- 2. products of every observation, with sizes: one request per 300 observations ----
const prodFile = join(SRC, ONLY ? 'caom_products_sample.json' : 'caom_products.json');
let prods = existsSync(prodFile) ? JSON.parse(readFileSync(prodFile, 'utf8')) : {};
if (!OFFLINE) {
  const todo = single.map((o) => String(o[0])).filter((id) => !(id in prods));
  for (let i = 0; i < todo.length; i += 300) {
    const ids = todo.slice(i, i + 300), rows = await mastInvoke('Mast.Caom.Products', { obsid: ids.join(',') });
    for (const id of ids) prods[id] = prods[id] || [];
    for (const d of rows) (prods[String(d.parent_obsid)] = prods[String(d.parent_obsid)] || []).push([d.productFilename, Number(d.size) || 0]);
    if ((i / 300) % 10 === 9 || i + 300 >= todo.length) { put(prodFile, prods); console.log(`  products: ${Math.min(i + 300, todo.length)} / ${todo.length} observations`); }
  }
  put(prodFile, prods);
}

// ---- 3. per host: product classes, sizes; per planet: transits and window volume ----
const byTic = new Map(withTic.map((h) => [h.tic, h]));
for (const h of withTic) { h.products = []; }
const seen = new Set(), measured = [], pending = [];
for (const o of single) {
  const h = byTic.get(String(o[2])); if (!h) continue;
  const list = prods[String(o[0])];
  if (!list) { pending.push([h, o]); continue; }
  for (const [name, bytes] of list) {
    const k = tessFileClass(name); if (!k || seen.has(name)) continue; seen.add(name);
    const p = { ...k, bytes, name }; h.products.push(p); measured.push(p);
  }
}
// observations whose product list has not been fetched (a run stopped early): the files each kind of observation holds
// (SPOC 2 min: light curve, pixels, one-sector validation reports; 20 s: light curve, pixels; TESS-SPOC: both; QLP: the
// light curve), sized by the median of the measured files of that class and sector (or of the class)
const key = (p) => `${p.author}|${p.cadence}|${p.kind}`, med = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const bySec = new Map(), byCls = new Map();
for (const p of measured) { const k = key(p), ks = k + '|' + p.sector; (bySec.get(ks) || bySec.set(ks, []).get(ks)).push(p.bytes); (byCls.get(k) || byCls.set(k, []).get(k)).push(p.bytes); }
const dvPer = (() => { const n = measured.filter((p) => p.kind === 'dv'), lcs = measured.filter((p) => p.author === 'SPOC' && p.cadence === 120 && p.kind === 'lc'); return lcs.length ? n.reduce((a, p) => a + p.bytes, 0) / lcs.length : 0; })();
let estimated = 0;
for (const [h, o] of pending) {
  const id = o[5], sector = Number(o[3]); let kinds;
  if (/a_fast$/.test(id)) kinds = [['SPOC', 20, 'lc'], ['SPOC', 20, 'tp']];
  else if (/^tess\d+-s\d{4}-\d{16}-\d{4}-s$/.test(id)) kinds = [['SPOC', 120, 'lc'], ['SPOC', 120, 'tp'], ['SPOC', 120, 'dv']];
  else if (/^hlsp_tess-spoc/.test(id)) { const c = sector <= 26 ? 1800 : sector <= 55 ? 600 : 200; kinds = [['TESS-SPOC', c, 'lc'], ['TESS-SPOC', c, 'tp']]; }
  else if (/^hlsp_qlp/.test(id)) { const c = sector <= 26 ? 1800 : sector <= 55 ? 600 : 200; kinds = [['QLP', c, 'lc']]; }
  else continue;
  for (const [author, cadence, kind] of kinds) {
    const k = `${author}|${cadence}|${kind}`, b = kind === 'dv' ? dvPer : med(bySec.get(k + '|' + sector) || byCls.get(k) || [0]);
    if (!b) continue;
    h.products.push({ author, cadence, kind, sector, bytes: Math.round(b), name: `${id} (${kind}, estimated)`, estimated: true }); estimated++;
  }
}
console.log(`file sizes: ${measured.length} files measured from ${single.length - pending.length} observations; ${estimated} files of ${pending.length} observations estimated from those`);
const cls = (p) => `${p.author} ${p.cadence < 60 ? p.cadence + ' s' : p.cadence === 200 ? '200 s' : p.cadence / 60 + ' min'} ${p.kind}`;
const totals = {}, add = (k, b, h) => { const t = (totals[k] = totals[k] || { files: 0, bytes: 0, hosts: new Set(), sectors: 0 }); t.files++; t.bytes += b; t.hosts.add(h); };
for (const h of withTic) for (const p of h.products) add(cls(p), p.bytes, h.host);
// the light curve the pipeline reads per sector: SPOC 2 min, else TESS-SPOC, else QLP (20 s is binned to 2 min by SPOC already)
const DAY = 86400, SECTOR_DAYS = 27.4;
let chosenBytes = 0, chosenFiles = 0, sectorsWithData = 0, windowsBytes = 0, transits = 0, cadencesInWindows = 0;
// per-transit signal to noise: noise per 2-min point from Tmag, sigma^2 = (1080 ppm)^2 (F + 0.096 F^2), F = 10^(0.4 (Tmag - 10)),
// calibrated on the pipeline's own windows of WASP-12, HAT-P-7, TrES-2 and TOI-519 (photon noise, then the sky for
// faint stars); SNR = depth / sigma sqrt(0.8 T14 / 2 min). The pipeline marks a transit bad below Delta chi^2 = 30
// (SNR ~ 5.5); SNR 7 and 15 are counted as "timeable" and "well timed".
const sigma2min = (T) => { const F = 10 ** (0.4 * ((Number.isFinite(T) ? T : 12) - 10)); return 1080e-6 * Math.sqrt(F + 0.096 * F * F); };
const snrBins = { lt7: 0, ge7: 0, ge15: 0 }, planetsTimeable = new Set(); let winBytes7 = 0;
const perHost = [];
for (const h of withTic) {
  const bySector = new Map();
  for (const p of h.products) if (p.kind === 'lc') { const cur = bySector.get(p.sector), rank = (q) => (q.author === 'SPOC' && q.cadence === 120 ? 0 : q.author === 'SPOC' ? 1 : q.author === 'TESS-SPOC' ? 2 : 3); if (!cur || rank(p) < rank(cur)) bySector.set(p.sector, p); }
  let hb = 0, ht = 0, h7 = 0;
  for (const p of bySector.values()) {
    chosenBytes += p.bytes; chosenFiles++; hb += p.bytes;
    const cad = p.author === 'SPOC' ? 120 : p.cadence;
    for (const pl of h.planets) {
      if (!(pl.per > 0)) continue;
      const n = SECTOR_DAYS * 0.9 / pl.per, t14 = pl.t14h > 0 ? pl.t14h / 24 : 0.125;   // ~10% of a sector lost to gaps and downlinks
      transits += n; ht += n; const cads = n * 6 * t14 * DAY / cad; cadencesInWindows += cads; windowsBytes += cads * 4 * 8;   // t, f, e, trend as float64
      const snr = pl.depth > 0 ? (pl.depth / sigma2min(h.tmag)) * Math.sqrt((0.8 * t14 * DAY) / 120) : 0;
      if (snr >= 7) { h7 += n; snrBins.ge7 += n; winBytes7 += cads * 4 * 8; planetsTimeable.add(pl.name); if (snr >= 15) snrBins.ge15 += n; } else snrBins.lt7 += n;
    }
  }
  sectorsWithData += bySector.size;
  perHost.push({ host: h.host, tic: h.tic, tmag: h.tmag, planets: h.planets.length, sectors: [...bySector.keys()].sort((a, b) => a - b), lc: Object.fromEntries([...bySector].map(([s, p]) => [s, cls(p)])), bytesChosen: hb, transits: Math.round(ht), timeable: Math.round(h7), bytesAll: h.products.reduce((a, p) => a + p.bytes, 0) });
}
const G = (b) => (b / 1e9).toFixed(b > 1e11 ? 0 : 2) + ' GB';
console.log('\nproduct class                files   hosts   size');
for (const [k, t] of Object.entries(totals).sort((a, b) => b[1].bytes - a[1].bytes)) console.log(`${k.padEnd(28)} ${String(t.files).padStart(6)} ${String(t.hosts.size).padStart(7)}   ${G(t.bytes)}`);
const all = Object.values(totals).reduce((a, t) => a + t.bytes, 0);
console.log(`\nall listed: ${G(all)}; one light curve per host and sector (SPOC 2 min > SPOC 20 s > TESS-SPOC > QLP): ${chosenFiles} files, ${G(chosenBytes)}`);
console.log(`hosts with TESS light curves: ${perHost.filter((h) => h.sectors.length).length} of ${withTic.length}; host-sectors ${sectorsWithData}`);
console.log(`expected transits in those sectors: ${Math.round(transits)}; windows of ±3 T14: ${Math.round(cadencesInWindows / 1e6)} M cadences, ${G(windowsBytes)} as float64 (t, f, e, trend)`);
{ const th = perHost.filter((x) => x.timeable > 0); console.log(`hosts with a planet at SNR ≥ 7: ${th.length}, ${th.reduce((a, x) => a + x.sectors.length, 0)} host-sectors, light curves ${G(th.reduce((a, x) => a + x.bytesChosen, 0))}`); }
console.log(`per-transit SNR (noise from Tmag): ${Math.round(snrBins.ge7)} transits at SNR ≥ 7 on ${planetsTimeable.size} planets (${Math.round(snrBins.ge15)} at ≥ 15), ${Math.round(snrBins.lt7)} below 7; their windows ${G(winBytes7)}`);
put(OUT, { built: new Date().toISOString().slice(0, 10), measured: { files: measured.length, observations: single.length - pending.length, estimatedFiles: estimated, estimatedObservations: pending.length }, snr: { ...Object.fromEntries(Object.entries(snrBins).map(([k, x]) => [k, Math.round(x)])), planets7: planetsTimeable.size, windowsBytes7: Math.round(winBytes7) }, totals: Object.fromEntries(Object.entries(totals).map(([k, t]) => [k, { files: t.files, bytes: t.bytes, hosts: t.hosts.size }])), chosen: { files: chosenFiles, bytes: chosenBytes }, transits: Math.round(transits), windowsBytes: Math.round(windowsBytes), hosts: perHost });
console.log(`wrote ${OUT}`);
