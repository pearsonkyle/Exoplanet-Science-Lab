// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Published mid-transit times: the catalogues read, how their rows become BJD_TDB times, and which rows are the same
// measurement in two catalogues. The builder (tools/timing/build_timing.mjs) uses this to write the site's copy
// (public/timing/), which the Timing tab, the MCP server and Python read through timingOf() below.
//
// Pure: no DOM, no network.
import { toBjdTdb } from './data.js';
import { tdbMinusUtc } from './fits.js';
import { tcbToTdb } from './timescale.js';
import { parseASU, parseCSV } from './rvsources.js';

export const TIMING_FORMAT = 'esl-timing';
export const TIMING_VERSION = 1;
/** What a time was measured on (shard rows hold the index). */
export const TIMING_DATA = ['TESS', 'Kepler', 'literature'];

/**
 * The catalogues, best-ranked first. `data`: what the times were measured on, which decides when two catalogues hold
 * the same measurement (timeTags). A time that a better-ranked catalogue also holds, from the same data, counts once.
 */
export const TIMING_SOURCES = [
  // our own reduction ranks first: on a transit it measured, the catalogues' TESS times of the same photons are not counted
  { id: 'esl-tess', short: 'ESL TESS', label: 'Exoplanet Science Lab TESS survey: our own mid-transit time of every TESS transit (SPOC, TESS-SPOC, QLP light curves; tools/tess/tess_times.mjs)',
    kind: 'esl', file: 'tess/esl_tess_times.csv', bibcode: null, reference: 'Exoplanet Science Lab TESS timing survey (src/core/tesstimes.js, version esl-tess 0.1)', data: 'TESS' },
  { id: 'ivshina2022', short: 'Ivshina 2022', label: 'Ivshina & Winn 2022: TESS mid-transit times of 382 hot Jupiters, with the published times they compiled',
    vizier: 'J/ApJS/259/62/table4', columns: 'Sys,Orbit,TTmid,e_TTmid,n_TTmid,Ntr,Ref', bibcode: '2022ApJS..259...62I', reference: 'Ivshina, E. S., & Winn, J. N. 2022, ApJS, 259, 62', data: 'TESS and literature' },
  { id: 'wang2024', short: 'Wang 2024', label: 'Wang et al. 2024: TESS mid-transit times of 326 hot Jupiters',
    vizier: 'J/ApJS/270/14/table1', columns: 'Name,Epoch,Tc,e_Tc', bibcode: '2024ApJS..270...14W', reference: 'Wang, W., Zhang, Z., Chen, Z., et al. 2024, ApJS, 270, 14', data: 'TESS' },
  { id: 'holczer2016', short: 'Holczer 2016', label: 'Holczer et al. 2016: Kepler mid-transit times of 2,599 KOIs (long cadence)',
    vizier: 'J/ApJS/225/9/table3', columns: 'KOI,N,tn,O-C,e_O-C,Out,Over', bibcode: '2016ApJS..225....9H', reference: 'Holczer, T., Mazeh, T., Nachmani, G., et al. 2016, ApJS, 225, 9', data: 'Kepler' },
  { id: 'nea-ps', short: 'NASA archive', label: 'NASA Exoplanet Archive, Planetary Systems table: the mid-transit time each paper gives (its reference epoch, often a fit to several transits)',
    kind: 'tap', epochs: true, bibcode: null, reference: 'NASA Exoplanet Archive, Planetary Systems (ps) table, pl_tranmid of every reference', data: 'papers, Kepler and TESS pipelines',
    query: 'select pl_name,pl_tranmid,pl_tranmiderr1,pl_tranmiderr2,pl_tsystemref,pl_refname,pl_pubdate from ps where pl_tranmid is not null' },
];
export const timingSourceById = (id) => TIMING_SOURCES.find((s) => s.id === id) || null;

/** Planet names compared without case, spacing, dashes, dots or zero padding ("CoRoT-01" = "corot1"). */
export const timingKey = (s) => String(s || '').toLowerCase().replace(/(^|[^0-9])0+(?=\d)/g, '$1').replace(/[\s\-_.']/g, '');

/**
 * A catalogue's time system -> BJD_TDB. BJD_TDB as is; BJD_TT as is (TDB - TT stays under 2 ms); HJD_TDB through UTC
 * and the heliocentric light time (needs the position); "BJD" with no scale is kept as given and flagged (if it was
 * BJD_UTC it is 65 to 69 s early); JD (geocentric) cannot be placed without knowing the scale and is refused (null).
 */
export function timeToBjdTdb(t, scale, ra, dec) {
  // the NASA archive writes BJD-TDB, BJD/TDB, UTC-BJD, and a typo or two (BJD-TBD)
  const s = String(scale ?? '').toUpperCase().trim().replace(/[-/ ]/g, '_').replace(/^UTC_BJD$/, 'BJD_UTC').replace(/^BJD_TBD$/, 'BJD_TDB');
  const placed = Number.isFinite(ra) && Number.isFinite(dec);
  if (s === 'BJD_TDB' || s === 'BJD_TT') return { t, flag: '' };
  if (s === 'BJD_TCB') return { t: tcbToTdb(t), flag: 'from BJD_TCB' };
  if (s === 'BJD_UTC') return { t: toBjdTdb(t, 'bjd_utc'), flag: 'from BJD_UTC' };
  if (s === 'BJD') return { t, flag: 'BJD, scale not stated' };
  if (s === 'HJD_TDB' || s === 'HJD_TT') { if (!placed) return null; return { t: toBjdTdb(t - tdbMinusUtc(t), 'hjd_utc', ra, dec), flag: 'from ' + s }; }
  if (s === 'HJD_UTC' || s === 'HJD') { if (!placed) return null; return { t: toBjdTdb(t, 'hjd_utc', ra, dec), flag: s === 'HJD' ? 'from HJD, taken as UTC' : 'from HJD_UTC' }; }
  if (s === 'JD' || s === 'JD_UTC' || s === '') return { t, flag: `${s || 'time system'} not stated as barycentric (up to 8 min off if geocentric)` };
  return null;
}

const num = (v) => { const x = Number(String(v ?? '').trim()); return String(v ?? '').trim() !== '' && Number.isFinite(x) ? x : NaN; };

/**
 * The rows of one catalogue's VizieR table (ASU TSV text): [{ name, t (BJD_TDB), e (days), epoch, ref, data, flag }].
 * name: the catalogue's own (a system for Ivshina & Winn, "KOI-1.01" for Holczer). position(name) -> { ra, dec } |
 * null is asked only for times that need it. Rows that cannot be used are counted in `dropped` with the reason.
 */
export function parseTimingTable(text, src, { position = () => null } = {}) {
  const r = parseASU(text); if (r.status === 'error') throw new Error(`${src.short}: ${r.message}`);
  const tb = r.tables.find((x) => x.rows.length) || { columns: [], rows: [] }, c = (n) => tb.columns.indexOf(n), out = [], dropped = {};
  const drop = (why) => { dropped[why] = (dropped[why] || 0) + 1; };
  for (const row of tb.rows) {
    let o = null;
    if (src.id === 'ivshina2022') {
      const ref = row[c('Ref')] || '', own = /^this work$/i.test(ref), name = row[c('Sys')], scale = row[c('n_TTmid')];
      const tt = num(row[c('TTmid')]), e = num(row[c('e_TTmid')]);
      const pos = /^HJD/i.test(scale) ? position(name) : null, conv = Number.isFinite(tt) ? timeToBjdTdb(tt, scale, pos && pos.ra, pos && pos.dec) : null;
      if (!conv) { drop(Number.isFinite(tt) ? `time system ${scale || 'not given'}` : 'no time'); continue; }
      o = { name, t: conv.t, e, epoch: num(row[c('Orbit')]), ref: own ? src.bibcode : ref.replace(/\s+/g, ''), data: own ? 'TESS' : 'literature', flag: [conv.flag, row[c('Ntr')] === '>1' ? 'several transits combined' : ''].filter(Boolean).join('; ') };
    } else if (src.id === 'wang2024') {
      o = { name: row[c('Name')], t: num(row[c('Tc')]), e: num(row[c('e_Tc')]), epoch: num(row[c('Epoch')]), ref: src.bibcode, data: 'TESS', flag: '' };
    } else if (src.id === 'holczer2016') {
      const koi = num(row[c('KOI')]), tn = num(row[c('tn')]), oc = num(row[c('O-C')]), e = num(row[c('e_O-C')]);
      const out1 = num(row[c('Out')]), over = num(row[c('Over')]);
      o = { name: Number.isFinite(koi) ? `KOI-${koi.toFixed(2)}` : '', t: 2454900 + tn + oc / 1440, e: e / 1440, epoch: num(row[c('N')]), ref: src.bibcode, data: 'Kepler',
        flag: [out1 > 0 ? 'outlier in Holczer et al.' : '', over > 0 ? 'overlaps another planet\'s transit' : ''].filter(Boolean).join('; ') };
    } else throw new Error(`no reader for ${src.id}`);
    if (!o.name) { drop('no name'); continue; }
    if (!Number.isFinite(o.t)) { drop('no time'); continue; }
    if (!(o.e > 0) || o.e > 0.5) { drop('no usable uncertainty'); continue; }
    if (!Number.isFinite(o.epoch)) o.epoch = null;
    out.push(o);
  }
  return { rows: out, dropped };
}

/**
 * The ESL TESS survey's times (tools/tess/tess_times.mjs writes data-src/tess/esl_tess_times.csv: planet, epoch, bjd_tdb,
 * err_days, sector, author, exptime_s, flags, bad) as rows of parseTimingTable. Times the pipeline marked bad (low
 * signal, an outlier, a posterior at its grid's edge) are dropped, so the catalogues' time of that transit stays counted;
 * partial transits and overlaps keep their flag.
 */
export function parseEslTess(text) {
  const { columns, rows } = parseCSV(text), c = (n) => columns.indexOf(n), out = [], dropped = {};
  const drop = (why) => { dropped[why] = (dropped[why] || 0) + 1; };
  for (const r of rows) {
    const t = num(r[c('bjd_tdb')]), e = num(r[c('err_days')]), bad = String(r[c('bad')] || '').trim();
    if (bad) { drop(`marked bad by the pipeline: ${bad.split(';')[0].trim()}`); continue; }
    if (!Number.isFinite(t)) { drop('no time'); continue; }
    if (!(e > 0) || e > 0.5) { drop('no usable uncertainty'); continue; }
    const sector = r[c('sector')], author = r[c('author')], exp = num(r[c('exptime_s')]);
    out.push({ name: r[c('planet')], t, e, epoch: num(r[c('epoch')]), ref: 'esl-tess', data: 'TESS', sector: Number(sector), author, flag: [String(r[c('flags')] || '').trim(), author && author !== 'SPOC' ? `${author} ${exp >= 60 ? exp / 60 + ' min' : exp + ' s'} light curve` : ''].filter(Boolean).join('; ') });
  }
  return { rows: out, dropped };
}

/** What a time was measured on, as a set of tags: 'TESS' or 'Kepler' for the missions' photometry, and the bibcodes of the papers it comes from. */
export function timeTags(row) {
  const t = new Set(String(row.ref || '').split(/[,;\s]+/).filter(Boolean));
  if (row.data === 'TESS' || row.data === 'Kepler') t.add(row.data);
  return t;
}

// Papers of the NASA archive's table whose epochs are fits to the Kepler or TESS photometry (the pipelines and the
// Kepler-wide reanalyses): their times are the same photons as the per-transit catalogues
const PS_DATA = [[/KOI Table|Morton et al\. 2016|Holczer et al\. 2016|Gajdo.{0,8} et al\. 2019|Rowe et al\. 201[45]|Thompson et al\. 2018|Burke et al\. 2014|Mazeh et al\. 2013/i, 'Kepler'], [/ExoFOP|TESS Project Candidates|Guerrero et al\. 2021/i, 'TESS']];
// the text of an HTML fragment (the archive's paper names): a scan drops everything from '<' to '>' and every angle
// bracket, then entities other than &amp; go and &amp; is decoded last
const unHtml = (x) => {
  let out = '', inTag = false;
  for (const ch of String(x || '')) { if (ch === '<') inTag = true; else if (ch === '>') inTag = false; else if (!inTag) out += ch; }
  return out.replace(/&(?!amp;)[a-z]+;/g, '').replace(/&amp;/g, '&').trim();
};

/**
 * The NASA archive's mid-transit times (CSV of TIMING_SOURCES' nea-ps query): one per paper and planet, as rows of
 * parseTimingTable. The error is the mean of the two sides. A value two papers both give is kept once (the earlier).
 */
export function parseNeaTranmid(text, { position = () => null } = {}) {
  const { columns, rows } = parseCSV(text), c = (n) => columns.indexOf(n), out = [], dropped = {}, seen = new Set();
  const drop = (why) => { dropped[why] = (dropped[why] || 0) + 1; };
  const sorted = [...rows].sort((a, b) => String(a[c('pl_pubdate')]).localeCompare(String(b[c('pl_pubdate')])));
  for (const r of sorted) {
    const name = r[c('pl_name')], t0 = num(r[c('pl_tranmid')]), e1 = num(r[c('pl_tranmiderr1')]), e2 = num(r[c('pl_tranmiderr2')]);
    const refHtml = r[c('pl_refname')] || '', paper = unHtml(refHtml), bib = (refHtml.match(/abs\/([^/"'\s>]+)/) || [])[1] || '';
    if (!Number.isFinite(t0)) { drop('no time'); continue; }
    const e = Number.isFinite(e1) && Number.isFinite(e2) ? (Math.abs(e1) + Math.abs(e2)) / 2 : Number.isFinite(e1) ? Math.abs(e1) : NaN;
    if (!(e > 0) || e > 0.5) { drop('no usable uncertainty'); continue; }
    const scale = r[c('pl_tsystemref')], pos = /HJD/i.test(scale) ? position(name) : null, conv = timeToBjdTdb(t0, scale, pos && pos.ra, pos && pos.dec);
    if (!conv) { drop(`time system ${scale || 'not given'}${/HJD/i.test(scale) ? ' without a position' : ''}`); continue; }
    const k = `${timingKey(name)}|${t0.toFixed(6)}`; if (seen.has(k)) { drop('the same value as an earlier paper'); continue; } seen.add(k);
    const data = (PS_DATA.find(([re]) => re.test(paper)) || [null, 'literature'])[1];
    out.push({ name, t: conv.t, e, epoch: null, ref: bib || paper, paper, data, flag: ['reference epoch of a paper', conv.flag].filter(Boolean).join('; ') });
  }
  return { rows: out, dropped };
}

/**
 * One planet's times from several catalogues, each kept once. sets: [{ source, rows }] best-ranked first; per: the
 * period (days). A row is marked unique:false when a better-ranked catalogue holds a time of the same transit (nearest
 * whole orbit, within a tenth of a period) measured on the same data (a tag in common: both TESS, both Kepler, or the
 * same paper). Two papers on one transit are both kept: they are separate observations, or separate analyses the
 * catalogue chose to list. A paper's reference epoch (a source with `epochs`, the NASA archive's table) is a fit, often to
 * the same photons: on a transit that already has a time it is not unique, whatever its tags. Returns the rows of
 * every set, in time order, with `source` and `unique` added.
 */
export function uniqueTimes(sets, per) {
  const kept = [], out = [];
  for (const { source, rows } of sets) {
    const mine = [], epochs = !!(timingSourceById(source) || {}).epochs;
    for (const r of rows) {
      const tags = timeTags(r);
      const dup = per > 0 && kept.some((k) => Math.abs(k.t - r.t) < 0.1 * per && (epochs || [...tags].some((x) => k.tags.has(x))));
      const o = { ...r, source, unique: !dup }; out.push(o); if (!dup) mine.push({ t: r.t, tags });
    }
    kept.push(...mine);
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * How many transits have a time, from uniqueTimes' rows: { transits (individual mid-transit times, each transit once:
 * TESS + Kepler + literature), tess, kepler, literature (ground and other telescopes, as the papers give them),
 * papers (reference epochs of papers on transits with no other time; not individual measurements) }. Our own TESS
 * reductions will replace the catalogues' `tess` count, so it is kept apart.
 */
export function timesCount(rows) {
  const c = { transits: 0, tess: 0, kepler: 0, literature: 0, papers: 0 };
  for (const r of rows) {
    if (!r.unique) continue;
    if ((timingSourceById(r.source) || {}).epochs) { c.papers++; continue; }
    c.transits++; c[r.data === 'TESS' ? 'tess' : r.data === 'Kepler' ? 'kepler' : 'literature']++;
  }
  return c;
}

// ---- the site's copy ------------------------------------------------------------------------------------------

/**
 * Read the index of the site's copy (public/timing/index.json): { built, sources, find(name) -> entry | null, planets() }.
 * An entry: { name, host, shard, n, unique, candidate (a TESS Object of Interest, not a confirmed planet), oddEven (the
 * odd/even test of the ESL TESS survey's product, tessproducts.productOddEven: { depth_sigma, dt_sigma, odd, even
 * (windows), flagged (either over 3σ: an eclipsing binary at twice the period?) } or null), per (the catalogue's
 * period, days, or null), tessProduct (the name of the ESL TESS survey's product of the planet, which may be another
 * of its names, as a TOI's; or null), sources: { id: n },
 * count: timesCount of its rows }.
 */
export function readTimingIndex(j) {
  if (!j || j.format !== TIMING_FORMAT) throw new Error('not a mid-transit time index');
  const byKey = new Map(), list = [];
  for (const [name, host, shard, n, unique, srcs, cnt, cand, vt, per, tp] of j.planets) {
    const e = { name, host, shard, n, unique, candidate: !!cand, per: Number.isFinite(per) ? per : null, tessProduct: tp ? (tp === 1 ? name : tp) : null, oddEven: vt ? { depth_sigma: vt[0], dt_sigma: vt[1], odd: vt[2], even: vt[3], flagged: Math.abs(vt[0]) > 3 || Math.abs(vt[1]) > 3 } : null, sources: Object.fromEntries(srcs.map(([k, m]) => [j.sources[k].id, m])),
      count: cnt ? { transits: cnt[0] + cnt[1] + cnt[2], tess: cnt[0], kepler: cnt[1], literature: cnt[2], papers: cnt[3] } : null };
    list.push(e); byKey.set(timingKey(name), e);
  }
  return { built: j.built, sources: j.sources, find: (name) => byKey.get(timingKey(name)) || null, planets: () => list };
}

/**
 * One planet's times from its shard (the JSON of public/timing/s<k>.json): [{ t, e, epoch, source, ref, data, flag,
 * unique }], t in BJD_TDB. Shard rows: [sourceIndex, t - 2450000, e, epoch, refIndex, TIMING_DATA index, flag index or -1, unique]; refs "bibcode|paper".
 */
export function timingOf(index, shard, name) {
  const p = shard.planets[name] || shard.planets[Object.keys(shard.planets).find((k) => timingKey(k) === timingKey(name))];
  if (!p) return [];
  return p.map(([s, t, e, epoch, ref, data, flag, u]) => { const [bib, paper] = String(shard.refs[ref] || '').split('|'); return { t: t + 2450000, e, epoch, source: index.sources[s].id, ref: bib, paper: paper || '', data: TIMING_DATA[data] || 'literature', flag: flag >= 0 ? shard.flags[flag] : '', unique: !!u }; });
}

/**
 * A timing file (what the Timing tab, set_timings and esl.read_timings read): "bjd_tdb, err_days, source" rows with
 * the catalogues and papers to cite as # lines.
 */
export function timingCsv(name, times, opts = {}) {
  const rows = timingRows(times, opts), used = new Set(times.filter((r) => (opts.whole || r.unique) && (opts.flagged !== false || !r.flag)).map((r) => r.source));
  const papers = [...new Set(times.filter((r) => r.data === 'literature' && (opts.whole || r.unique)).map((r) => r.ref).filter(Boolean))].sort();
  const head = [`# Mid-transit times of ${name}, BJD_TDB (days), 1-sigma errors (days): Exoplanet Science Lab's copy (src/core/timesources.js)`,
    ...[...used].map((id) => { const s = timingSourceById(id); return `# Catalogue: ${s ? `${s.label}. ${s.reference}` : id}`; }),
    ...(papers.length ? [`# Papers of the literature times: ${papers.join(', ')}`] : []),
    '# bjd_tdb,err_days,source'];
  return head.join('\n') + '\n' + rows.map((r) => `${r.t.toFixed(6)},${r.e.toPrecision(3)},"${(r.flag ? `${r.src} (${r.flag})` : r.src).replace(/"/g, "'")}"`).join('\n') + '\n';
}

/** Rows for the Timing tab (or a timing CSV): unique times only unless whole, labelled by catalogue and paper. */
export function timingRows(times, { whole = false, flagged = true } = {}) {
  return times.filter((r) => (whole || r.unique) && (flagged || !r.flag)).map((r) => {
    const src = timingSourceById(r.source), paper = r.data === 'literature' || r.source === 'nea-ps' ? `: ${r.paper || r.ref.split(',')[0]}` : '';
    return { t: r.t, e: r.e, epoch: null, src: `${src ? src.short : r.source} · ${r.data}${paper}`, flag: r.flag };
  });
}
