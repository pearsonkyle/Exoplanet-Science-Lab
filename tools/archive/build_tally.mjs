// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The archive tally: for every catalogue planet, what the public archives hold (src/core/archivetally.js).
//
//   node tools/archive/build_tally.mjs             # download what is new into data-src/tally/, then build
//   node tools/archive/build_tally.mjs --offline   # build from data-src/tally/ as it is
//
// Writes public/archive/tally.json. Inputs:
//   - the catalogue snapshots of the site (public/catalog/ for NASA archive hosts with proper motions, public/catalog-eu/
//     for exoplanet.eu planets the archive lacks): the planets and hosts to count for;
//   - radial velocities: each VizieR catalogue of src/core/rvsources.js (its velocity table's star names and times,
//     its star list's J2000 positions), ESO's HARPS catalogue (grouped by star through TAP), and the indexes of the
//     site's own copies (public/rv/<id>/index.json);
//   - spectra: the NASA Exoplanet Archive's Atmospheric Spectroscopy table (`spectra`).
// A star of an archive is put on the catalogue host nearest its position (moved by the host's proper motion to the
// archive's epoch) within 10 arcseconds, as the Analyze page's search does.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RV_SOURCES, VIZIER_MIRRORS, asuURL, parseASU, parseCSV, tapURL } from '../../src/core/rvsources.js';
import { TALLY_FORMAT, TALLY_VERSION, matchHosts, nameKey } from '../../src/core/archivetally.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(REPO, 'data-src/tally'), PUB = join(REPO, 'public');
const OFFLINE = process.argv.includes('--offline');
const UA = { 'User-Agent': 'esl-archive-tally (Exoplanet Science Lab)' };
const NEA_TAP = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (p, txt) => { writeFileSync(p + '.part', txt); renameSync(p + '.part', p); };

async function get(urls, ok) {
  let last;
  for (let k = 0; k < 4; k++) for (const url of [].concat(urls)) {
    try { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(300e3) }); const t = await r.text(); if (r.ok && ok(t)) return t; last = new Error(`HTTP ${r.status}`); }
    catch (e) { last = e; }
    await sleep(3000 * (k + 1));
  }
  throw new Error(`${[].concat(urls)[0]}: ${last && last.message}`);
}
/** One cached download: data-src/tally/<file>, fetched again unless --offline. */
async function cached(file, urls, ok) {
  const p = join(SRC, file);
  if (OFFLINE) { if (!existsSync(p)) throw new Error(`${p} is missing (run without --offline)`); return readFileSync(p, 'utf8'); }
  const t = await get(urls, ok); put(p, t); console.log(`  ${file}: ${(t.length / 1e6).toFixed(2)} MB`); return t;
}
const asuOk = (t) => parseASU(t).status === 'ok';
const viz = (params) => VIZIER_MIRRORS.map((b) => asuURL(b, [...params, ['-out.max', 'unlimited']]));

// ---- the catalogue: hosts (with proper motions) and planets ----------------------------------------------------
function catalogue() {
  const hosts = [], planets = [], byKey = new Map();
  const dir = join(PUB, 'catalog');
  for (const f of readdirSync(dir).filter((x) => /^shard-\d+\.json$/.test(x)).sort()) {
    for (const h of JSON.parse(readFileSync(join(dir, f), 'utf8')).hosts) {
      const s = h.sy || {}, i = hosts.length;
      hosts.push({ name: h.n, ra: s.ra, dec: s.dec, pmra: s.sy_pmra, pmdec: s.sy_pmdec, epoch: 2016, from: 'nea' }); byKey.set(nameKey(h.n), i);
      for (const p of h.pl || []) planets.push({ name: p, host: h.n });
    }
  }
  const have = new Set(planets.map((p) => nameKey(p.name)));
  const eu = JSON.parse(readFileSync(join(PUB, 'catalog-eu/planets.json'), 'utf8')), c = (n) => eu.columns.findIndex((x) => x[0] === n);
  const [iN, iS, iR, iD, iSA] = ['name', 'star_name', 'ra', 'dec', 'star_alternate_names'].map(c);
  for (const r of eu.rows) {
    const pn = r[iN], sn = r[iS]; if (!pn || have.has(nameKey(pn))) continue;
    // an entry named as an archive host ("Kepler-1751", "Luhman 16 A": the encyclopaedia lists the companion or the
    // brown dwarf under the system's name) is that system, which the archive already lists
    { const k = byKey.get(nameKey(pn)); if (k !== undefined && hosts[k].from === 'nea') continue; }
    // the planet of a companion star the archive names "X B b" where the encyclopaedia writes "X b" (TOI-7394 b)
    { const m = /^(.*\S)\s+([b-z])$/.exec(pn); if (m && have.has(nameKey(`${m[1]} B ${m[2]}`))) continue; }
    // a host the archive has under the same name, or one of the encyclopaedia's alternate names for it
    let hi = byKey.get(nameKey(sn)); if (hi === undefined && r[iSA]) for (const a of String(r[iSA]).split(',')) { hi = byKey.get(nameKey(a)); if (hi !== undefined) break; }
    // the same planet under the encyclopaedia's name for a star the archive names without the component (55 Cnc Ab is
    // the archive's 55 Cnc b; TOI-1203 Ab is TOI-1203 b): the archive's planet, not a second one
    if (hi === undefined) { const k = byKey.get(nameKey(String(sn || '').replace(/\s+A$/, ''))); if (k !== undefined) hi = k; }
    const letter = (String(pn).match(/\s*A?([b-z])$/) || [])[1];
    if (hi !== undefined && letter && have.has(nameKey(`${hosts[hi].name} ${letter}`))) continue;
    if (hi === undefined && sn) { hi = hosts.length; hosts.push({ name: sn, ra: Number(r[iR]), dec: Number(r[iD]), epoch: 2000, from: 'eu' }); byKey.set(nameKey(sn), hi); }
    planets.push({ name: pn, host: hi === undefined ? null : hosts[hi].name, from: 'eu' }); have.add(nameKey(pn));
  }
  return { hosts, planets };
}

// ---- radial velocities ---------------------------------------------------------------------------------------
const absT = (src, t) => { if (!Number.isFinite(t)) return NaN; t += src.timeOffset || 0; return t < 1e5 ? t + 2400000 : t; };

/** A VizieR catalogue: [{ name, ra, dec, epoch: 2000, n, first, last }] per star of its velocity table. */
async function vizierStars(src) {
  const cols = [src.name, src.time];
  const data = parseASU(await cached(`${src.id}.data.tsv`, viz([['-source', src.data], ['-out', cols.join(',')], ...(src.listBox ? [['-out.add', '_RAJ,_DEJ']] : [])]), asuOk)).tables[0];
  const list = parseASU(await cached(`${src.id}.list.tsv`, viz([['-source', src.list], ['-out', src.name], ['-out.add', '_RAJ,_DEJ']]), asuOk)).tables[0];
  const ix = (tb, n) => tb.columns.indexOf(n), per = new Map();
  const iN = ix(data, src.name), iT = ix(data, src.time), iA = ix(data, '_RAJ2000'), iD = ix(data, '_DEJ2000');
  for (const row of data.rows) {
    const n = row[iN]; if (!n) continue; const t = absT(src, Number(row[iT]));
    if (!per.has(n)) per.set(n, { name: n, n: 0, first: Infinity, last: -Infinity, ra: NaN, dec: NaN });
    const s = per.get(n); s.n++; if (t < s.first) s.first = t; if (t > s.last) s.last = t;
    if (iA >= 0 && !Number.isFinite(s.ra)) { s.ra = Number(row[iA]); s.dec = Number(row[iD]); }
  }
  const lN = ix(list, src.name), lA = ix(list, '_RAJ2000'), lD = ix(list, '_DEJ2000');
  for (const row of list.rows) { const s = per.get(row[lN]); if (s && Number.isFinite(Number(row[lA]))) { s.ra = Number(row[lA]); s.dec = Number(row[lD]); } }
  return [...per.values()].map((s) => ({ ...s, epoch: 2000 }));
}

/** ESO's HARPS catalogue, grouped by SIMBAD name (positions J2000). */
async function esoStars(src) {
  const q = `SELECT main_id_simbad AS name, COUNT(*) AS n, MIN(drs_bjd) AS t0, MAX(drs_bjd) AS t1, AVG(ra_simbad) AS ra, AVG(dec_simbad) AS dec FROM ${src.table} GROUP BY main_id_simbad`;
  const t = parseCSV(await cached(`${src.id}.csv`, tapURL(src.tap, q), (x) => /^name,/.test(x)));
  const c = (n) => t.columns.indexOf(n);
  return t.rows.map((r) => ({ name: r[c('name')], n: Number(r[c('n')]), first: Number(r[c('t0')]), last: Number(r[c('t1')]), ra: Number(r[c('ra')]), dec: Number(r[c('dec')]), epoch: 2000 })).filter((s) => s.name && s.name !== 'SIMBAD_NO_NAME');   // targets SIMBAD did not resolve: no one star
}

/** A copy kept with the site: its index (positions at the index's epoch with proper motions; counts per star). */
function bundleStars(src) {
  const p = join(PUB, src.bundle, 'index.json'); if (!existsSync(p)) return null;
  const ix = JSON.parse(readFileSync(p, 'utf8'));
  // a mixed archive (DACE) lists one exposure in several sets (its pipeline's and each paper's): per star, the floor of
  // its distinct velocities is the sum over instrument families of the largest set of each family
  // and every star's first and last velocity (the years the Search page shows), from the shards
  const distinct = new Map(), span = new Map();
  for (let k = 0; existsSync(join(PUB, src.bundle, `s${k}.json`)); k++) {
    for (const [name, sets] of Object.entries(JSON.parse(readFileSync(join(PUB, src.bundle, `s${k}.json`), 'utf8')).stars)) {
      let a = Infinity, b = -Infinity; for (const x of sets) if (x.t.length) { a = Math.min(a, x.t0 + x.t[0]); b = Math.max(b, x.t0 + x.t[x.t.length - 1]); }
      if (b >= a) span.set(name, [a, b]);
      if (src.family !== '*') continue;
      const fam = new Map(); for (const x of sets) fam.set(x.family || x.instrument, Math.max(fam.get(x.family || x.instrument) || 0, x.t.length));
      distinct.set(name, [...fam.values()].reduce((a2, b2) => a2 + b2, 0));
    }
  }
  return ix.stars.map(([name, ra, dec, , n]) => ({ name, ra, dec, epoch: ix.epoch || 2016, n, ...(distinct.has(name) ? { d: distinct.get(name) } : {}), first: span.has(name) ? span.get(name)[0] : NaN, last: span.has(name) ? span.get(name)[1] : NaN }));
}

// ---- spectra -------------------------------------------------------------------------------------------------
async function spectra() {
  const q = 'select pl_name, spec_type, num_datapoints, instrument, facility, bibcode from spectra';
  const t = parseCSV(await cached('nea_spectra.csv', `${NEA_TAP}?query=${encodeURIComponent(q)}&format=csv`, (x) => /^pl_name,/.test(x)));
  const c = (n) => t.columns.indexOf(n), per = new Map();
  for (const r of t.rows) {
    const pl = r[c('pl_name')]; if (!pl) continue;
    if (!per.has(pl)) per.set(pl, { tr: 0, em: 0, other: 0, pts: 0, inst: new Set(), papers: new Set() });
    const s = per.get(pl), ty = String(r[c('spec_type')] || '').toLowerCase();
    if (ty.startsWith('trans')) s.tr++; else if (ty.startsWith('emis') || ty.startsWith('eclipse')) s.em++; else s.other++;
    s.pts += Number(r[c('num_datapoints')]) || 0; if (r[c('instrument')]) s.inst.add(r[c('instrument')]); if (r[c('bibcode')]) s.papers.add(r[c('bibcode')]);
  }
  return { rows: t.rows.length, per };
}

// ---- build -----------------------------------------------------------------------------------------------------
mkdirSync(SRC, { recursive: true });
const { hosts, planets } = catalogue();
console.log(`catalogue: ${hosts.length} hosts, ${planets.length} planets`);
const sources = [], hostRV = new Map();
for (const src of RV_SOURCES) {
  let stars;
  try { stars = src.kind === 'bundle' ? bundleStars(src) : src.kind === 'tap' ? await esoStars(src) : await vizierStars(src); }
  catch (e) { console.log(`  ${src.id}: ${e.message} (left out of this tally)`); continue; }
  if (!stars) { console.log(`  ${src.id}: no copy on this site yet`); continue; }
  const m = matchHosts(hosts, stars), k = sources.length;
  let pts = 0;
  for (const [hi, list] of m) for (const { star } of list) {
    if (!hostRV.has(hi)) hostRV.set(hi, new Map());
    const cur = hostRV.get(hi).get(k) || { n: 0, first: Infinity, last: -Infinity, star: '' };
    cur.n += star.n; if (Number.isFinite(star.d)) cur.d = (cur.d || 0) + star.d; cur.star = cur.star ? `${cur.star} / ${star.name}` : star.name; if (star.first < cur.first) cur.first = star.first; if (star.last > cur.last) cur.last = star.last; hostRV.get(hi).set(k, cur); pts += star.n;
  }
  sources.push({ id: src.id, kind: 'rv', label: src.label, short: src.short || src.id, family: src.family, reference: src.reference || null, bibcode: src.bibcode || null, stars: stars.length, hosts: m.size, points: pts });
  console.log(`  ${src.id}: ${stars.length} stars, ${m.size} catalogue hosts, ${pts} velocities of hosts`);
}
const sp = await spectra();
sources.push({ id: 'nea-spectra', kind: 'spectra', label: 'Atmospheric spectroscopy (NASA Exoplanet Archive)', short: 'NASA archive', reference: 'NASA Exoplanet Archive, Atmospheric Spectroscopy table', url: 'https://exoplanetarchive.ipac.caltech.edu/cgi-bin/atmospheres/nph-firefly?atmospheres', stars: null, hosts: null, points: sp.rows });
console.log(`  nea-spectra: ${sp.rows} spectra of ${sp.per.size} planets`);

// mid-transit times: the site's copy (public/timing/, tools/timing/build_timing.mjs), counted per planet
const timesPer = new Map();
{
  const ix = join(PUB, 'timing/index.json');
  if (existsSync(ix)) {
    const raw = JSON.parse(readFileSync(ix, 'utf8')), base = sources.length, shards = new Map();
    raw.sources.forEach((s) => sources.push({ id: `times:${s.id}`, kind: 'times', label: s.label, short: s.short, reference: s.reference, bibcode: s.bibcode || null, stars: null, hosts: null, points: s.times }));
    // per planet: [transits with an individual time, times listed, [[source, n]], first, last, [TESS, Kepler, literature,
    // papers' epochs]]; first and last of the individual times (of the papers' epochs when there are none)
    const epochs = new Set(raw.sources.map((s, i) => (s.id === 'nea-ps' ? i : -1)));
    for (const [name, , shard, n, , by, c] of raw.planets) {
      if (!shards.has(shard)) shards.set(shard, JSON.parse(readFileSync(join(PUB, `timing/s${shard}.json`), 'utf8')));
      const u = shards.get(shard).planets[name].filter((r) => r[7]), own = u.filter((r) => !epochs.has(r[0])), ts = (own.length ? own : u).map((r) => r[1] + 2450000);
      timesPer.set(nameKey(name), [c[0] + c[1] + c[2], n, by.map(([k, m]) => [base + k, m]), Number(Math.min(...ts).toFixed(4)), Number(Math.max(...ts).toFixed(4)), c]);
    }
    console.log(`  times: ${raw.planets.length} planets with mid-transit times (${raw.built})`);
  } else console.log('  times: public/timing/ not built (node tools/timing/build_timing.mjs)');
}
const r6 = (x) => (Number.isFinite(x) ? Number(x.toFixed(4)) : null);
const outHosts = [...hostRV].map(([hi, m]) => [hosts[hi].name, [...m].map(([k, v]) => (Number.isFinite(v.d) && v.d !== v.n ? [k, v.n, r6(v.first), r6(v.last), v.star, v.d] : [k, v.n, r6(v.first), r6(v.last), v.star]))]).sort((a, b) => a[0].localeCompare(b[0]));
const outPlanets = planets.map((p) => { const s = sp.per.get(p.name), tt = timesPer.get(nameKey(p.name)); return [p.name, p.host, s ? [s.tr, s.em, s.other, s.pts, [...s.inst].sort(), s.papers.size] : null, ...(tt ? [tt] : [])]; });
const unmatched = [...sp.per.keys()].filter((n) => !planets.some((p) => p.name === n));
const tally = {
  format: TALLY_FORMAT, version: TALLY_VERSION, built: new Date().toISOString().slice(0, 10),
  about: 'Counts of what public archives hold for each catalogue planet and its host (tools/archive/build_tally.mjs). Radial velocities per archive, as each lists them: the same exposure is often in several. Spectra: published transmission and emission spectra. Times: published mid-transit times, each transit once (individual times; TESS, Kepler and the literature apart) and as listed; papers’ reference epochs counted apart.',
  catalogues: { nea: JSON.parse(readFileSync(join(PUB, 'catalog/index.json'), 'utf8')).date || null, eu: JSON.parse(readFileSync(join(PUB, 'catalog-eu/planets.json'), 'utf8')).date || null },
  sources, hosts: outHosts, planets: outPlanets,
  ...(unmatched.length ? { spectra_not_in_catalogue: unmatched } : {}),
};
mkdirSync(join(PUB, 'archive'), { recursive: true });
const text = JSON.stringify(tally);
put(join(PUB, 'archive/tally.json'), text);
const withRV = outHosts.length, withSp = outPlanets.filter((p) => p[2]).length, withTT = outPlanets.filter((p) => p[3]).length;
console.log(`tally: ${withRV} hosts with velocities, ${withSp} planets with spectra, ${withTT} with mid-transit times${unmatched.length ? ` (${unmatched.length} spectra planets not in the catalogue: ${unmatched.slice(0, 5).join(', ')}…)` : ''}; ${(text.length / 1e3).toFixed(0)} kB`);
