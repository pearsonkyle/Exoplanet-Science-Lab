// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// DACE (Data & Analysis Center for Exoplanets, University of Geneva) public radial velocities as a bundle kept with
// the site: public/rv/dace/. Built from the clone made by tools/dace/clone_dace.py (data-src/dace/targets/*.json.gz,
// the API's answers unchanged; README there). DACE is the distributor: the observers and the papers are credited set
// by set, and DACE's acknowledgement goes with every use.
//
//   .venv-dace/bin/python -I tools/dace/clone_dace.py all; node tools/rv/build_dace.mjs;
//   python3 -I tools/rv/gaia_pm.py data-src/dace/stars.csv data-src/dace/gaia.csv; node tools/rv/build_dace.mjs
//
// What is kept, and the calibrations (columns: tools/dace/README.md; checks: test/rvbundle.test.mjs):
//   pipeline rows: the standard velocity (source_product_file_ext POSTDRS_A; not the telluric-corrected or
//     sky-subtracted copies of the same spectrum), of the newest pipeline version of each instrument era; an exposure
//     only an older version reduced is kept in a set of that version. One set per instrument era (DACE's
//     instrument_name: HARPS03/HARPS15 at the 2015 fibre change, CORALIE98/07/14/24, ESPRESSO18/19), pipeline version
//     and mode: each has its own zero point. drs_qc false, a non-positive error, or a robust outlier (as for ESO's
//     catalogue) is left out and its time kept as rejected.
//   time: rjd + 2400000. The 3.3 pipelines give BJD_TDB (checked against BJD_TDB from the frames' start + texp/2 to
//     0-2 s); the older ones (CORALIE 0.3.x, measured; the others assumed) BJD_UTC: + TDB − UTC.
//   publication rows (DRS-0.0.0-PUB): one set per instrument, paper and mode, ranked after every archive's own
//     reduction (repeats of an archive's exposures are then dropped when searched). Times as the paper gave them,
//     except the California Planet Search papers (BJD_UTC) and Butler et al. 2017 (see rvsources.js TIME_FIX).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBundle, withGaia } from './bundle.mjs';
import { robustKeep, cpsBjdUtc, TIME_FIX } from '../../src/core/rvsources.js';
import { tdbMinusUtc } from '../../src/core/timescale.js';

const SRC = fileURLToPath(new URL('../../data-src/dace/', import.meta.url));
export const ACK = 'This publication makes use of The Data & Analysis Center for Exoplanets (DACE), which is a facility based at the University of Geneva (CH) dedicated to extrasolar planets data visualisation, exchange and analysis. DACE is a platform of the Swiss National Centre of Competence in Research (NCCR) PlanetS, federating the Swiss expertise in Exoplanet research. The DACE platform is available at https://dace.unige.ch.';
export const PIPELINE_RANK = 2, PAPER_RANK = 7;

/** DACE's instrument names -> instrument family (the same exposures in other archives share it). */
export function daceFamily(name) {
  const s = String(name || '').toUpperCase();
  const map = [[/^HARPS-?N|^HARPN/, 'HARPS-N'], [/^HARPS/, 'HARPS'], [/^ESPRESSO/, 'ESPRESSO'], [/^CORALIE/, 'CORALIE'], [/^NIRPS/, 'NIRPS'], [/^SOPHIE/, 'SOPHIE'], [/^CARMENES/, 'CARMENES-VIS'],
    [/^HAMILTON|^LICK/, 'Lick'], [/^HIRES/, 'HIRES'], [/^APF/, 'APF'], [/^ELODIE/, 'ELODIE'], [/^UCLES/, 'UCLES'], [/^CORAVEL/, 'CORAVEL'], [/^FEROS/, 'FEROS'], [/^UVES/, 'UVES'], [/^HDS/, 'Subaru-HDS'], [/^HRS/, 'HET-HRS']];
  for (const [re, f] of map) if (re.test(s)) return f;
  return s || '*';
}

/** The API's parameter list -> { column: values } (run-length `occurrences` expanded, as dace-query does). */
export function daceColumns(resp) {
  const out = {};
  for (const p of resp.parameters || []) {
    let vals = p.doubleValues ?? p.floatValues ?? p.intValues ?? p.stringValues ?? p.boolValues ?? [];
    if (p.occurrences) vals = vals.flatMap((v, i) => Array(p.occurrences[i]).fill(v));
    out[p.variableName] = vals;
  }
  return out;
}

// time fixes of publication rows, by bibcode (the rest: as published, said so)
const PUB_TIME = { '2014ApJS..210....5F': 'cps-bjd-utc', '2021ApJS..255....8R': 'cps-bjd-utc', '2017arXiv1702.03571': 'butler-2017', '2017AJ....153..208B': 'butler-2017' };

/** One target's columns -> sets ({ name, instrument, family, rank, reference, bibcode, notes, t, v, e, rejectedT }). */
export function daceSets(c, { ra, dec } = {}) {
  const n = (c.rjd || []).length, ver = (i) => `${c.version_major[i]}.${c.version_minor[i]}.${c.version_patch[i]}`;
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const pub = c.source_product_file_ext[i] === 'PUB' || c.rv_extraction_method[i] === 'PUB';
    if (!pub && c.source_product_file_ext[i] !== 'POSTDRS_A') continue;            // telluric-corrected, sky-subtracted, SBART, LBL: copies
    const mode = c.ins_mode[i] || '', inst = c.instrument_name[i];
    const k = pub ? `P|${inst}|${c.pub_bibcode[i] || c.pub_reference[i]}|${mode}` : `D|${inst}|${ver(i)}|${c.rv_extraction_method[i]}|${mode}`;
    if (!groups.has(k)) groups.set(k, { pub, inst, mode, ver: pub ? null : ver(i), method: c.rv_extraction_method[i], bibcode: c.pub_bibcode[i] || null, reference: c.pub_reference[i] || null, rows: [] });
    groups.get(k).rows.push(i);
  }
  // pipeline sets of one era: newest version first; an exposure already in a newer version is not taken again
  const vnum = (v) => v.split('.').reduce((a, x) => a * 1000 + Number(x), 0);
  const list = [...groups.values()].sort((a, b) => (a.pub - b.pub) || (a.inst < b.inst ? -1 : a.inst > b.inst ? 1 : 0) || (a.pub ? 0 : vnum(b.ver) - vnum(a.ver)));
  const seen = new Set(), sets = [];
  for (const g of list) {
    const tdb = !g.pub && vnum(g.ver) >= vnum('3.3.0');
    const fix = g.pub ? PUB_TIME[g.bibcode] : null;
    const tt = (x) => (g.pub ? (fix === 'cps-bjd-utc' ? cpsBjdUtc(x) : fix ? TIME_FIX[fix](x, ra, dec) : x) : tdb ? x : x + tdbMinusUtc(x));
    const t = [], v = [], e = [], rejectedT = [];
    for (const i of g.rows) {
      const sid = !g.pub && c.spectrum_id ? c.spectrum_id[i] : null;
      if (sid != null && seen.has(sid)) continue;
      const x = tt(c.rjd[i] + 2400000), rv = c.rv[i], er = c.rv_err[i];
      if ((!g.pub && c.drs_qc && c.drs_qc[i] === false) || !Number.isFinite(rv) || !(er > 0)) { rejectedT.push(x); continue; }
      t.push(x); v.push(rv); e.push(er);
    }
    if (!g.pub) for (const i of g.rows) if (c.spectrum_id && c.spectrum_id[i] != null) seen.add(c.spectrum_id[i]);
    if (!t.length && !rejectedT.length) continue;
    const keep = t.length >= 5 ? robustKeep(v, e) : t.map((_, i) => i), out = new Set(keep);
    for (let i = 0; i < t.length; i++) if (!out.has(i)) rejectedT.push(t[i]);
    const notes = [];
    if (g.pub) notes.push(fix ? `times converted to BJD_TDB (${fix === 'cps-bjd-utc' ? 'the California Planet Search gives BJD_UTC' : 'Butler et al. 2017: BJD_UTC, and geocentric JD_UTC from 2008 December'})` : 'times as the paper published them (BJD in most; the scale is not stated in DACE)');
    else notes.push(tdb ? `${g.inst} pipeline ${g.ver}: times BJD_TDB` : `${g.inst} pipeline ${g.ver}: times BJD_UTC converted to BJD_TDB`);
    if (rejectedT.length) notes.push(`${rejectedT.length} point${rejectedT.length > 1 ? 's' : ''} left out (${g.pub ? 'no velocity or error' : 'failed the pipeline’s quality check, or no error, or a robust outlier'})`);
    const short = g.pub ? (String(g.reference || g.bibcode || '').replace(/\s*\((\d{4})\)/, ' $1').replace(/ et al\.?/, '')) : `DRS ${g.ver}`;
    sets.push({ name: `${g.inst}${g.mode && !['HARPS', 'HR'].includes(g.mode) ? ' ' + g.mode : ''} · ${short}`.slice(0, 60), instrument: g.inst, family: daceFamily(g.inst), rank: g.pub ? PAPER_RANK : PIPELINE_RANK,
      ...(g.pub ? { reference: g.reference, bibcode: g.bibcode && /^\d{4}[A-Za-z&.]/.test(g.bibcode) ? g.bibcode : undefined } : {}), notes,
      t: keep.map((i) => t[i]), v: keep.map((i) => v[i]), e: keep.map((i) => e[i]), rejectedT });
  }
  return sets.filter((s) => s.t.length);
}

export function readTarget(path) {
  const d = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'));   // path: a string or file URL
  return { meta: d.meta, columns: daceColumns(d.response) };
}

export function build({ quiet = false } = {}) {
  const dir = join(SRC, 'targets'), stars = new Map(), skipped = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json.gz')).sort()) {
    let d; try { d = readTarget(join(dir, f)); } catch (err) { skipped.push(`${f}: ${err.message}`); continue; }
    const m = d.meta, ra = Number(m.ra_deg), dec = Number(m.dec_deg);
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) { skipped.push(`${f}: no position`); continue; }
    const id = (m.target_ids && m.target_ids.length ? m.target_ids.join(',') : null) || m.dace_name || m.target;
    if ([...stars.values()].some((s) => s.id === id)) { skipped.push(`${f}: the same DACE target as another file`); continue; }
    const sets = daceSets(d.columns, { ra, dec });
    if (!sets.length) { skipped.push(`${f}: no usable velocity`); continue; }
    const name = String(m.dace_name || m.target).replace(/^\*+\s*/, '').trim();
    stars.set(name + '|' + id, { name: stars.has(name) ? `${name} (${m.target})` : name, id, ra, dec, sets });
  }
  const list = [...stars.values()], names = new Set();
  for (const s of list) { let nm = s.name, k = 2; while (names.has(nm)) nm = `${s.name} (${k++})`; s.name = nm; names.add(nm); }
  const nPm = withGaia(list, SRC);
  const out = writeBundle('dace', list, { about: { title: 'DACE public radial velocities (University of Geneva)', url: 'https://dace.unige.ch', credit: ACK, targets: readdirSync(dir).length, skipped: skipped.length } });
  if (!quiet) { console.log(`dace: ${out.stars} stars (${nPm} with Gaia DR3 proper motions), ${out.sets} sets, ${out.points} velocities, ${out.shards} shards, ${(out.bytes / 1e6).toFixed(2)} MB`); for (const s of skipped.slice(0, 30)) console.log('  skipped ' + s); }
  return { ...out, skipped };
}

if (import.meta.url === `file://${process.argv[1]}`) build();
