// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The NASA Exoplanet Archive's published radial-velocity curves (about 1,070 tables from papers, contributed by
// J. Wright's group) as a bundle kept with the site: public/rv/nea/. The archive's TAP sends no CORS header, so the
// browser cannot ask it; the copy is the only way the page can use them.
//
//   1. fetch the tables: the URLs of https://exoplanetarchive.ipac.caltech.edu/bulk_data_download/wget_RADIAL.bat into
//      data-src/nea-rv/tbl/ (README.md of this folder), and the host positions (pscomppars: hostname, hd_name,
//      hip_name, ra, dec) into data-src/nea-rv/hosts.csv;
//   2. node tools/rv/build_nea.mjs; python3 -I tools/rv/gaia_pm.py data-src/nea-rv/stars.csv data-src/nea-rv/gaia.csv;
//      node tools/rv/build_nea.mjs again (positions at 2016.0 with proper motions, for bundleCone)
//
// Calibrations, from each table's header (\TIME_REFERENCE_FRAME, \VALUE_UNITS):
//   JD-UTC, FCJD (flux-centred JD), MJD: geocentric UTC -> BJD_TDB with the host's position (src/core/fits.js);
//   HJD, HJD-UTC: heliocentric -> BJD_TDB (src/core/data.js toBjdTdb); BJD-UTC: + TDB − UTC;
//   BJD and plain JD: kept as published (taken as barycentric, as velocity tables almost always are), and said so.
// Each table is one set (one paper, one instrument: one zero point). Its instrument is mapped to a family so that
// exposures also published by an archive (HIRES, HARPS, Lick) are recognised as repeats when searched.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBundle, withGaia } from './bundle.mjs';
import { utcToBjdTdb } from '../../src/core/fits.js';
import { toBjdTdb } from '../../src/core/data.js';
import { tdbMinusUtc } from '../../src/core/timescale.js';
import { parseCSV } from '../../src/core/rvsources.js';

const SRC = fileURLToPath(new URL('../../data-src/nea-rv/', import.meta.url));

/** Instrument names of the archive's tables -> instrument family (the zero point is still per table). */
export function familyOf(inst) {
  const s = String(inst || '').toLowerCase();
  const map = [[/hires/, 'HIRES'], [/ucles/, 'UCLES'], [/hami?lton/, 'Lick'], [/^hrs$|high resolution spectrograph/, 'HET-HRS'], [/harps-n|harps n/, 'HARPS-N'], [/harps/, 'HARPS'],
    [/coralie/, 'CORALIE'], [/marvels/, 'MARVELS'], [/elodie/, 'ELODIE'], [/2dcs|2d coude|tull/, 'McDonald-2dCS'], [/hides/, 'HIDES'], [/sophie/, 'SOPHIE'], [/carmenes/, 'CARMENES-VIS'], [/mike/, 'MIKE'], [/^hds$/, 'Subaru-HDS'],
    [/boes/, 'BOES'], [/feros/, 'FEROS'], [/^ces$/, 'CES'], [/sarg/, 'SARG'], [/uves/, 'UVES'], [/crires/, 'CRIRES'], [/afoe/, 'AFOE'], [/^fies/, 'FIES'], [/^tres$/, 'TRES'], [/foces/, 'FOCES'], [/flames/, 'FLAMES'], [/sandiford/i, 'Sandiford'], [/coravel/, 'CORAVEL'], [/^tls$/, 'TLS'], [/cyclops/, 'UCLES'], [/^hsd$/, 'Subaru-HDS']];
  for (const [re, f] of map) if (re.test(s)) return f;
  return '*';   // not said: checked against every instrument
}

/** One IPAC table -> { meta, columns, rows }. */
export function parseIPAC(text) {
  const meta = {}, head = []; const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('\\')) { const m = line.match(/^\\(\S+)\s*=\s*(["']?)(.*?)\2\s*$/); if (m) meta[m[1]] = m[3].trim(); continue; }
    if (line.startsWith('|')) { head.push(line); continue; }
    if (line.trim()) rows.push(line.trim().split(/\s+/));
  }
  const columns = head.length ? head[0].split('|').slice(1, -1).map((x) => x.trim()) : [];
  return { meta, columns, rows };
}

const norm = (s) => String(s || '').toUpperCase().replace(/[\s_-]+/g, '').replace(/^GLIESE/, 'GJ').replace(/^GL(?=\d)/, 'GJ');
// positions: the archive's host table first (its names are the ones the planet pages use), then the Sesame
// resolutions of every table's star (tools/rv/nea_positions.py) for the stars without a known planet
function hostTable() {
  const { columns, rows } = parseCSV(readFileSync(join(SRC, 'hosts.csv'), 'utf8')), c = (n) => columns.indexOf(n), pos = new Map();
  for (const r of rows) for (const k of [r[c('hostname')], r[c('hd_name')], r[c('hip_name')]]) if (k && !pos.has(norm(k))) pos.set(norm(k), { name: r[c('hostname')], ra: Number(r[c('ra')]), dec: Number(r[c('dec')]) });
  const extra = join(SRC, 'positions.csv');
  if (existsSync(extra)) {
    const p = parseCSV(readFileSync(extra, 'utf8')), d = (n) => p.columns.indexOf(n);
    for (const r of p.rows) { const k = norm(r[d('star_id')]); if (k && !pos.has(k)) pos.set(k, { name: r[d('star_id')], ra: Number(r[d('ra')]), dec: Number(r[d('dec')]) }); }
  }
  return pos;
}
// names in table headers that differ from the archive's own (and that Sesame did not resolve on 2026-12-06)
const ALIAS = { 'OOGLE-TR-113': 'OGLE-TR-113', 'HATS-P-30': 'HATS-30', 'HATS-P-35': 'HATS-35', 'HATS-P-36': 'HATS-36', 'HATS-P-37': 'HATS-37 A', 'Pr 201': 'Pr0201', 'Pr 211': 'Pr0211', 'Tau 1 Gruis': 'HD 216435' };
const starId = (s) => { const n = String(s || '').trim().replace(/^'+|'+$/g, '').trim(); return ALIAS[n] || n; };

const shortRef = (ref) => { const m = String(ref || '').match(/^([^,(]+?)(?: et al\.?)?,?\s*\(?((?:19|20)\d{2})/); return m ? `${m[1].trim()} ${m[2]}` : String(ref || '').slice(0, 30); };

/** The time column of a table, converted to BJD_TDB. Returns { t, note } or throws. */
export function tableTimes(frame, values, ra, dec) {
  const f = String(frame || '').toUpperCase();
  if (f === 'JD-UTC' || f === 'FCJD') return { t: values.map((x) => utcToBjdTdb(x, ra, dec)), note: `times published as ${f} (geocentric UTC), converted to BJD_TDB` };
  if (f === 'MJD') return { t: values.map((x) => utcToBjdTdb(x + 2400000.5, ra, dec)), note: 'times published as MJD (taken as geocentric UTC), converted to BJD_TDB' };
  if (f === 'BJD-TDB') return { t: values, note: 'times published as BJD_TDB' };
  if (f === 'HJD-TDB' || f === 'HJD-TBD') return { t: values.map((x) => toBjdTdb(x - tdbMinusUtc(x), 'hjd_utc', ra, dec)), note: 'times published as HJD on TDB, converted to BJD_TDB' };
  if (f === 'HJD' || f === 'HJD-UTC') return { t: values.map((x) => toBjdTdb(x, 'hjd_utc', ra, dec)), note: `times published as ${f}, converted to BJD_TDB` };
  if (f === 'BJD-UTC') return { t: values.map((x) => x + tdbMinusUtc(x)), note: 'times published as BJD_UTC, converted to BJD_TDB' };
  if (f === 'BJD') return { t: values, note: 'times published as BJD (scale not stated), kept as BJD_TDB' };
  if (f === 'JD') return { t: values, note: 'times published as “JD” with no scale: kept as published (velocity tables are nearly always barycentric; if these are geocentric they are off by up to ±8.3 min)' };
  throw new Error(`time frame ${frame}`);
}

export function build({ quiet = false } = {}) {
  const pos = hostTable(), stars = new Map(), skipped = [];
  for (const f of readdirSync(join(SRC, 'tbl')).filter((x) => x.endsWith('.tbl')).sort()) {
    const { meta, columns, rows } = parseIPAC(readFileSync(join(SRC, 'tbl', f), 'utf8'));
    const host = pos.get(norm(starId(meta.STAR_ID)));
    if (!host) { skipped.push(`${f}: star ${meta.STAR_ID} not among the archive's hosts`); continue; }
    if (!/^m\/s$/i.test(meta.VALUE_UNITS || '')) { skipped.push(`${f}: units ${meta.VALUE_UNITS}`); continue; }
    if (columns.length < 3) { skipped.push(`${f}: ${columns.length} columns`); continue; }
    const t0 = [], v = [], e = []; let bad = 0, fullJd = 0;
    for (const r of rows) {
      const a = Number(r[0]), b = Number(r[1]), c = Number(r[2]);
      if (!Number.isFinite(a) || !Number.isFinite(b) || !(c > 0)) { bad++; continue; }
      // full JDs, or JD − 2400000 / − 2450000 where a table shortened them (MJD tables are converted in tableTimes)
      t0.push(/^MJD$/i.test(meta.TIME_REFERENCE_FRAME) || a > 2.3e6 ? a : a > 3e4 ? a + 2400000 : a + 2450000);
      if (/^MJD$/i.test(meta.TIME_REFERENCE_FRAME) && a > 2.3e6) fullJd++; v.push(b); e.push(c);
    }
    if (!t0.length) { skipped.push(`${f}: no rows with a velocity and a positive error`); continue; }
    let tt, frame = meta.TIME_REFERENCE_FRAME;
    // tables labelled MJD that hold full Julian dates (seen in five): taken as geocentric JD_UTC, said so
    if (fullJd === t0.length) frame = 'JD-UTC';
    try { tt = tableTimes(frame, t0, host.ra, host.dec); if (frame !== meta.TIME_REFERENCE_FRAME) tt.note = 'times labelled MJD but given as full Julian dates: ' + tt.note; } catch (err) { skipped.push(`${f}: ${err.message}`); continue; }
    if (tt.t.some((x) => x < 2.4e6 || x > 2.47e6)) { skipped.push(`${f}: times outside 1858-2050 after conversion (${tt.t[0]})`); continue; }
    const inst = meta.INSTRUMENT && meta.INSTRUMENT !== 'Not given' ? meta.INSTRUMENT : (meta.TELESCOPE || 'unknown instrument');
    const fam = familyOf(meta.INSTRUMENT), notes = [tt.note]; if (bad) notes.push(`${bad} row${bad > 1 ? 's' : ''} without a velocity or positive error left out`);
    if (fam === '*') notes.push('the table does not name a known instrument: its exposures are checked against every archive');
    const set = { name: `${fam === '*' ? inst.slice(0, 24) : fam} · ${shortRef(meta.REFERENCE)}`, instrument: inst, family: fam, reference: meta.REFERENCE, bibcode: meta.BIBCODE, notes, t: tt.t, v, e };
    if (!stars.has(host.name)) stars.set(host.name, { name: host.name, ra: host.ra, dec: host.dec, sets: [] });
    const st = stars.get(host.name); let nm = set.name, k = 2; while (st.sets.some((x) => x.name === nm)) nm = `${set.name} (${k++})`; set.name = nm;
    st.sets.push(set);
  }
  const list = [...stars.values()], nPm = withGaia(list, SRC);
  const out = writeBundle('nea', list, { about: { title: 'NASA Exoplanet Archive published radial-velocity curves', url: 'https://exoplanetarchive.ipac.caltech.edu/docs/rv.html', credit: 'NASA Exoplanet Archive (NExScI/Caltech-IPAC); tables contributed by J. Wright’s group; cite each table’s paper', tables: readdirSync(join(SRC, 'tbl')).length, skipped: skipped.length } });
  if (!quiet) { console.log(`nea: ${out.stars} stars (${nPm} with Gaia DR3 proper motions), ${out.sets} sets, ${out.points} velocities, ${out.shards} shards, ${(out.bytes / 1e6).toFixed(2)} MB`); for (const s of skipped) console.log('  skipped ' + s); }
  return { ...out, skipped };
}

if (import.meta.url === `file://${process.argv[1]}`) build();
