// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The site's copy of published mid-transit times (src/core/timesources.js).
//
//   node tools/timing/build_timing.mjs             # download the catalogues into data-src/timing/, then build
//   node tools/timing/build_timing.mjs --offline   # build from data-src/timing/ as it is
//
// Writes public/timing/index.json and its shards s<k>.json. Our own TESS times (`esl-tess`, data-src/tess/esl_tess_times.csv
// from tools/tess/tess_times.mjs) rank first when that file exists. For every catalogue of TIMING_SOURCES: its VizieR table
// (whole), each row's time to BJD_TDB, its name put on a catalogue planet (the NASA archive's composite table, then
// exoplanet.eu; Kepler KOIs through the archive's KOI table), and every time a better-ranked catalogue holds from the
// same data marked as not unique. Names that match no planet are listed in index.json (`unmatched`).
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VIZIER_MIRRORS, asuURL, parseASU, parseCSV } from '../../src/core/rvsources.js';
import { toiCandidates } from '../tess/toi.mjs';
import { TIMING_FORMAT, TIMING_VERSION, TIMING_SOURCES, parseNeaTranmid, parseTimingTable, parseEslTess, timingKey, uniqueTimes, timesCount, TIMING_DATA } from '../../src/core/timesources.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src/timing'), PUB = join(REPO, 'public'), OUT = join(PUB, 'timing');
const OFFLINE = process.argv.includes('--offline');
const UA = { 'User-Agent': 'esl-timing (Exoplanet Science Lab)' };
const NEA_TAP = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (p, txt) => { writeFileSync(p + '.part', txt); renameSync(p + '.part', p); };

async function get(urls, ok) {
  let last;
  for (let k = 0; k < 4; k++) for (const url of [].concat(urls)) {
    try { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(900e3) }); const t = await r.text(); if (r.ok && ok(t)) return t; last = new Error(`HTTP ${r.status}`); }
    catch (e) { last = e; }
    await sleep(3000 * (k + 1));
  }
  throw new Error(`${[].concat(urls)[0]}: ${last && last.message}`);
}
async function cached(file, urls, ok) {
  const p = join(SRC, file);
  if (OFFLINE) { if (!existsSync(p)) throw new Error(`${p} is missing (run without --offline)`); return readFileSync(p, 'utf8'); }
  const t = await get(urls, ok); put(p, t); console.log(`  ${file}: ${(t.length / 1e6).toFixed(2)} MB`); return t;
}

// ---- the catalogue planets: name, host, position, period ----
function catalogue() {
  const out = new Map(), add = (p) => { const k = timingKey(p.name); if (!out.has(k)) out.set(k, p); };
  const nea = JSON.parse(readFileSync(join(PUB, 'catalog-table/nea.json'), 'utf8')), c = (n) => nea.columns.findIndex((x) => x[0] === n);
  const [iN, iH, iR, iD, iP] = ['pl_name', 'hostname', 'ra', 'dec', 'pl_orbper'].map(c), v = (x) => (Array.isArray(x) ? x[0] : x);
  for (const r of nea.rows) add({ name: r[iN], host: r[iH], ra: v(r[iR]), dec: v(r[iD]), per: v(r[iP]), from: 'nea' });
  const eu = JSON.parse(readFileSync(join(PUB, 'catalog-eu/planets.json'), 'utf8')), e = (n) => eu.columns.findIndex((x) => x[0] === n);
  const [jN, jS, jR, jD, jP, jA] = ['name', 'star_name', 'ra', 'dec', 'orbital_period', 'alternate_names'].map(e);
  // an exoplanet.eu planet that the archive has under one of its other names (TrES-2 Ab = TrES-2 b) is the archive's
  // entry: all its names point there. Otherwise it is a planet of its own, under all its names.
  for (const r of eu.rows) {
    const names = [r[jN], ...String(r[jA] || '').split(',')].map((x) => x.trim()).filter(Boolean);
    // and the same names without the star's component letter (TrES-2 Ab -> TrES-2 b)
    const hit = [...names, ...names.map((x) => x.replace(/\s*A\s*([b-i])$/, ' $1'))].map((x) => out.get(timingKey(x))).find((p) => p && p.from === 'nea')
      || { name: r[jN], host: r[jS], ra: Number(r[jR]), dec: Number(r[jD]), per: Number(v(r[jP])), from: 'eu' };
    for (const x of names) if (!out.has(timingKey(x))) out.set(timingKey(x), hit);
  }
  // the open TESS Objects of Interest (tools/tess/toi.mjs, ExoFOP's table as cached by tools/tess/tess_times.mjs --toi):
  // candidates, flagged so in the index and counted apart from the planets
  const toiFile = join(REPO, 'data-src/tess/toi/toi.csv');
  if (existsSync(toiFile)) for (const k of toiCandidates(readFileSync(toiFile, 'utf8')).candidates) add({ name: k.name, host: k.host, per: k.per, from: 'toi', candidate: true, disposition: k.disposition });
  return out;
}

mkdirSync(SRC, { recursive: true });
const cat = catalogue();
console.log(`catalogue: ${cat.size} planets`);
// KOI -> planet name (the archive's keplernames table: KOI-1.01 is TrES-2 b)
const koiCsv = await cached('nea_keplernames.csv', `${NEA_TAP}?query=${encodeURIComponent('select koi_name,kepler_name,pl_name from keplernames')}&format=csv`, (t) => /^koi_name/.test(t));
const kc = parseCSV(koiCsv), kN = kc.columns.indexOf('koi_name'), kP = kc.columns.indexOf('pl_name'), kK = kc.columns.indexOf('kepler_name');
const koi = new Map(kc.rows.filter((r) => r[kN]).map((r) => [`KOI-${Number(String(r[kN]).replace(/^K0*/, '')).toFixed(2)}`, [r[kP], r[kK]]]));
const planetOf = (name) => {
  if (/^KOI-/.test(name)) { const k = koi.get(name); return k ? k.map((x) => cat.get(timingKey(x))).find(Boolean) || null : null; }
  // a system name (Ivshina & Winn) is its planet b; a binary's planet is listed under its star (WASP-77 A b, XO-2 N b)
  const k = timingKey(name).replace(/b$/, ''), sys = timingKey(name);
  return cat.get(sys) || cat.get(k + 'b') || cat.get(k + 'ab') || cat.get(k + 'nb') || cat.get(k + 'bb') || null;
};

const per = new Map(), sources = [], unmatched = {}, dropped = {};
for (const src of TIMING_SOURCES) {
  // our own TESS survey (tools/tess/tess_times.mjs): read from data-src/ when it has been run, never downloaded
  if (src.kind === 'esl' && !existsSync(join(REPO, 'data-src', src.file))) { console.log(`  ${src.id}: data-src/${src.file} not there (node tools/tess/tess_times.mjs), left out`); sources.push({ id: src.id, short: src.short, label: src.label, reference: src.reference, bibcode: src.bibcode, data: src.data, rows: 0, times: 0, planets: 0, unmatched: 0 }); continue; }
  const { rows, dropped: d } = src.kind === 'esl' ? parseEslTess(readFileSync(join(REPO, 'data-src', src.file), 'utf8'))
    : src.kind === 'tap'
    ? parseNeaTranmid(await cached('nea_ps_tranmid.csv', `${NEA_TAP}?query=${encodeURIComponent(src.query)}&format=csv`, (t) => /^pl_name/.test(t)), { position: (n) => planetOf(n) })
    : parseTimingTable(await cached(`${src.vizier.replace(/\//g, '_')}.tsv`, VIZIER_MIRRORS.map((b) => asuURL(b, [['-source', src.vizier], ['-out', src.columns], ['-out.max', 'unlimited']])), (t) => parseASU(t).status === 'ok'), src, { position: (n) => planetOf(n) });
  let used = 0; const planets = new Set();
  for (const r of rows) {
    const p = planetOf(r.name);
    if (!p) { unmatched[src.id] = unmatched[src.id] || new Set(); unmatched[src.id].add(r.name); continue; }
    if (!per.has(p.name)) per.set(p.name, { p, sets: new Map() });
    const s = per.get(p.name).sets; if (!s.has(src.id)) s.set(src.id, []); s.get(src.id).push(r); used++; planets.add(p.name);
  }
  dropped[src.id] = d;
  sources.push({ id: src.id, short: src.short, label: src.label, reference: src.reference, bibcode: src.bibcode, vizier: src.vizier, data: src.data, rows: rows.length, times: used, planets: planets.size, unmatched: unmatched[src.id] ? unmatched[src.id].size : 0 });
  console.log(`  ${src.id}: ${rows.length} times read, ${used} on ${planets.size} catalogue planets; ${unmatched[src.id] ? unmatched[src.id].size : 0} names unmatched; dropped ${JSON.stringify(d)}`);
}

// ---- each planet's times, once; shards of about 3000 times ----
const flags = [], flagIx = new Map(), flagOf = (f) => { if (!flagIx.has(f)) { flagIx.set(f, flags.length); flags.push(f); } return flagIx.get(f); };
const refs = [], refIx = new Map(), refOf = (r) => { if (!refIx.has(r)) { refIx.set(r, refs.length); refs.push(r); } return refIx.get(r); };
const srcIx = Object.fromEntries(TIMING_SOURCES.map((s, i) => [s.id, i]));
const names = [...per.keys()].sort((a, b) => a.localeCompare(b)), shards = [], index = [];
// the odd/even test of the ESL TESS survey's products (tools/tess/vet_products.mjs), by planet
const vetFile = join(REPO, 'data-src/tess/vetting.json'), vetting = new Map();
if (existsSync(vetFile)) { const V = JSON.parse(readFileSync(vetFile, 'utf8')); for (const [k, v] of Object.entries(V.planets)) vetting.set(timingKey(k), v); }
let cur = null, total = 0, totalU = 0; const count = { transits: 0, tess: 0, kepler: 0, literature: 0, papers: 0 }, countC = { candidates: 0, transits: 0, tess: 0, kepler: 0, literature: 0, papers: 0 };
const r6 = (x) => Number(x.toFixed(6)), sig = (x) => Number(x.toPrecision(3));
for (const name of names) {
  const { p, sets } = per.get(name);
  const all = uniqueTimes(TIMING_SOURCES.filter((s) => sets.has(s.id)).map((s) => ({ source: s.id, rows: sets.get(s.id) })), p.per);
  if (!cur || cur.n > 3000) { cur = { n: 0, planets: {}, refs: [], flags: [] }; shards.push(cur); refs.length = 0; refIx.clear(); flags.length = 0; flagIx.clear(); }
  cur.planets[name] = all.map((r) => [srcIx[r.source], r6(r.t - 2450000), sig(r.e), r.epoch, refOf(r.paper && r.paper !== r.ref ? `${r.ref}|${r.paper}` : r.ref), TIMING_DATA.indexOf(r.data), r.flag ? flagOf(r.flag) : -1, r.unique ? 1 : 0]);
  cur.refs = [...refs]; cur.flags = [...flags]; cur.n += all.length;
  const u = all.filter((r) => r.unique).length, bySrc = {};
  for (const r of all) bySrc[r.source] = (bySrc[r.source] || 0) + 1;
  const c = timesCount(all);
  // the ESL TESS survey's product of this planet: under the planet's name, or under another of its names (a TOI's,
  // TOI-4597.01 for HD 31221 b), which tess_windows and the Timing tab then ask for
  const esl = sets.get('esl-tess'), tessName = !esl ? null : esl.some((r) => timingKey(r.name) === timingKey(name)) ? name : esl[0].name;
  const vt = vetting.get(timingKey(name)) || (tessName ? vetting.get(timingKey(tessName)) : null);
  index.push([name, p.host || null, shards.length - 1, all.length, u, Object.entries(bySrc).map(([k, n]) => [srcIx[k], n]), [c.tess, c.kepler, c.literature, c.papers], p.candidate ? 1 : 0, vt ? vt.slice(0, 4) : 0,
    Number.isFinite(p.per) ? Number(p.per.toPrecision(10)) : null, tessName && tessName !== name ? tessName : tessName ? 1 : 0]);
  total += all.length; totalU += u;
  if (p.candidate) { countC.candidates++; for (const k in c) countC[k] += c[k]; } else for (const k in c) count[k] += c[k];
}
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
let bytes = 0;
shards.forEach((s, i) => { const t = JSON.stringify({ planets: s.planets, refs: s.refs, flags: s.flags }); bytes += t.length; put(join(OUT, `s${i}.json`), t); });
const idx = {
  format: TIMING_FORMAT, version: TIMING_VERSION, built: new Date().toISOString().slice(0, 10),
  about: 'Published mid-transit times (BJD_TDB, days) of catalogue planets, from the catalogues of src/core/timesources.js. A time is unique unless a better-ranked catalogue holds the same transit from the same data (a paper’s reference epoch: any time of that transit). planets: [name, host, shard, times, unique, [[source, n]], [TESS, Kepler, literature, papers’ epochs] unique, 1 for a TESS Object of Interest (a candidate, not a confirmed planet), the odd/even test of the ESL TESS survey\'s product ([depth σ, time σ, odd windows, even windows]; 0 when none), the catalogue\'s period (days, or null), the ESL TESS survey\'s product (0 none, 1 under this name, or the name it is under)]; count is of the confirmed planets, count_candidates of the TOIs. Built by tools/timing/build_timing.mjs.',
  count, count_candidates: countC, sources: sources.map((s) => ({ ...s, times_unique: 0 })), planets: index,
  dropped, unmatched: Object.fromEntries(Object.entries(unmatched).map(([k, v]) => [k, [...v].sort()])),
};
for (const s of shards) for (const rows of Object.values(s.planets)) for (const r of rows) if (r[7]) idx.sources[r[0]].times_unique++;
put(join(OUT, 'index.json'), JSON.stringify(idx));
console.log(`timing: ${index.length} planets, ${total} times (${totalU} unique: ${count.transits} transits with a time, TESS ${count.tess}, Kepler ${count.kepler}, literature ${count.literature}; ${count.papers} papers' epochs; ${countC.candidates} TOI candidates with ${countC.transits} transits) in ${shards.length} shards, ${(bytes / 1e6).toFixed(1)} MB`);
