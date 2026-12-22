// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Stellar rotation and variability from Gaia DR4: the published rotation table, the epoch photometry in G, BP and RP,
// our own period from it, and the variability as an error for photometry taken at other epochs (the SED fit).
// No DOM: Node, the Star page and scripts share it.
//
// Sources.
//   gaiadr4.vari_rotation_modulation (18.2 million stars; TAP): best_rotation_period, its error and FAP, the
//     segments' periods and activity indices in G, BP and RP. gaiadr4.vari_classifier_result: each classifier's best
//     class and the probability of solar-like variability. The archive's TAP sends no CORS header, so pages read the
//     planet hosts' rows from public/rotation/hosts.json (tools/rotation/build_rotation.mjs); Node asks TAP directly
//     (fetchRotationRows).
//   epoch_photometry (one row per field-of-view transit; DataLink, not TAP): read here from the bulk repository, 33,470
//     zstd Parquet files (7.1 TB) split by sky region exactly as the epoch velocities are (tools/rv/gaia_bulk.mjs:
//     base HEALPix pixel in hex, then one base-4 digit per level, from source_id >> 35), each region in sector_NNN
//     folders of numbered files sorted by source_id. A star costs a binary search on the region's file footers (about
//     0.5 MB each), then the source_id column index of the file, then only the pages that hold its rows: 3 to 6 MB.
//     The repository answers range requests with Access-Control-Allow-Origin *, so pages read it too.
//
// The light curve (cleanEpochs). Times: g_obs_time (and bp_, rp_) are BJD in TCB - 2455197.5 (DR4 documentation
// 25.12.1), put on TDB (timescale.js tcbToTdb). G is the field-of-view mean of the AF CCDs (g_mag; g_n_obs = 0 means
// none was kept); BP and RP are one CCD each. A point is kept when its flux and error are finite and positive, BP/RP
// not flagged as unrecoverably truncated (phot_ccd_proc_flags bit 13), and within CLIP robust deviations of the band's
// median. DR4's epoch photometry carries no variability flags (vari_epoch_flags is a separate DataLink product that
// the bulk repository does not hold), so the clipping is ours. Magnitude errors: 2.5/ln 10 · σF/F.
//
// The period (rotationPeriod). The generalised Lomb-Scargle periodogram of periodogram.js (the same numbers as
// astropy's) of each band after each window of WINDOW days has had its own mean taken out (spots come and go over
// months and the star's mean brightness drifts: DR4 works in segments for the same reason), averaged over G, BP and RP,
// on a grid even in frequency from 1/PMAX to 1/PMIN with 10 samples per peak over the time span; FAP by Baluev's bound
// (astropy's default) on G alone. Gaia's scanning law samples a star in groups of transits 6 h and 1.5 h apart, every
// 63 d or so, and a star has 50 to 150 transits in DR4: aliases are strong and the period is often wrong (validation.md
// "Stellar rotation": 3 of 8 hosts with periods from dense light curves; the window and the band average were chosen on
// those eight). The result lists the five highest peaks, and the best one is called a detection only below FAP_DETECT.
//
// The variability (variability). Per band: the scatter of the epochs beyond their errors, sqrt(var - <err²>) with
// the variance from the median absolute deviation (rms, mag); the peak-to-peak of the sinusoid at the period
// (ptp_fit), and the 5th to 95th percentile range of the magnitudes (ptp). The rms is what an epoch taken at random
// departs from the mean: it is what variabilityErrors adds to magnitudes taken at other epochs.
import { lombScargle, falseAlarmProbability } from './periodogram.js';
import { tcbToTdb } from './timescale.js';
import { fetchRetry } from './retry.js';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects, readColumnIndex, readOffsetIndex } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

export const EPOCH_BULK = 'https://gaia-dr4.eu-1.cdn77-storage.com/Gaia/gdr4/Photometry/EpochPhotometry/';
export const GAIA_JD0 = 2455197.5;
export const LICENCE = 'CC BY-NC 3.0 IGO (Gaia DR4 data; https://www.cosmos.esa.int/web/gaia-users/license)';
export const REFERENCE = 'Gaia Collaboration 2026, Gaia Data Release 4 (epoch photometry; vari_rotation_modulation, vari_classifier_result)';
export const CREDIT = 'This work has made use of data from the European Space Agency (ESA) mission Gaia (https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium (DPAC, https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the DPAC has been provided by national institutions, in particular the institutions participating in the Gaia Multilateral Agreement.';
export const BANDS = ['G', 'BP', 'RP'];
export const SED_BAND = { G: 'Gaia G', BP: 'Gaia BP', RP: 'Gaia RP' };
export const CLIP = 6;              // robust deviations (1.4826 MAD, at least 3 median errors) about the band's median
export const WINDOW = 300;          // days: each window's own mean is taken out before the period search
export const PMIN = 0.2, PMAX = 60; // days searched
export const FAP_DETECT = 1e-3;
const LN10 = 2.5 / Math.LN10;

export const ROTATION_COLUMNS = ['source_id', 'best_rotation_period', 'best_rotation_period_error', 'best_rotation_period_fap', 'num_segments', 'num_valid_segments', 'segments_start_time', 'segments_end_time', 'segments_rotation_period', 'segments_rotation_period_error', 'segments_rotation_period_fap', 'segments_g_activity_index', 'segments_bp_activity_index', 'segments_rp_activity_index', 'max_activity_index_g', 'max_activity_index_g_error', 'min_fit_amplitude', 'max_fit_amplitude', 'mean_fit_amplitude', 'g_unspotted', 'bp_unspotted', 'rp_unspotted', 'cycle_period', 'cycle_period_fap'];
export const CLASSIFIER_COLUMNS = ['source_id', 'classifier_name', 'classifier_best_class_name', 'classifier_best_class_prob', 'prob_solarlike', 'prob_ep'];

// ---------------------------------------------------------------- tables (TAP CSV)

/** CSV of the Gaia TAP (and the NASA archive) -> array of objects; quoted cells may hold commas ("(1.2, 3.4)"). */
export function parseTapCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const s = String(text).replace(/\r/g, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const num = (v) => (v === '' || v == null || v === 'NaN' || v === 'null' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
/** A TAP array cell "(1.5, NaN, 2)" -> [1.5, null, 2]. */
export const parseArray = (v) => (v == null || v === '' ? null : String(v).replace(/^[([{]|[)\]}]$/g, '').split(/[,\s]+/).filter(Boolean).map(num));

/** One vari_rotation_modulation row (parseTapCsv's object) in the bundle's form: numbers, arrays for the segments. */
export function rotationRowFrom(r) {
  const o = {};
  for (const c of ROTATION_COLUMNS) { if (c === 'source_id') o[c] = String(r[c]); else if (c.startsWith('segments_')) o[c] = parseArray(r[c]); else o[c] = num(r[c]); }
  return o;
}

/** vari_classifier_result rows -> Map source_id -> [{ classifier, best, prob, solarlike, planet }]. */
export function classifierRowsFrom(rows) {
  const m = new Map();
  for (const r of rows) { const id = String(r.source_id); if (!m.has(id)) m.set(id, []); m.get(id).push({ classifier: r.classifier_name, best: r.classifier_best_class_name, prob: num(r.classifier_best_class_prob), solarlike: num(r.prob_solarlike), planet: num(r.prob_ep) }); }
  return m;
}

/** Node (and anything that can reach the archive): the rotation and classifier rows of DR4 source ids. */
export async function fetchRotationRows(ids, { fetch: f = globalThis.fetch, tap = 'https://gea.esac.esa.int/tap-server/tap/sync' } = {}) {
  const ask = async (query) => {
    const r = await fetchRetry(tap, { method: 'POST', body: new URLSearchParams({ REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'csv', QUERY: query }) }, { fetch: f, timeout: 180e3, what: 'the Gaia archive' });
    const t = await r.text(); if (!r.ok) throw new Error(`Gaia TAP: HTTP ${r.status}: ${t.slice(0, 160)}`); return parseTapCsv(t);
  };
  const list = ids.map(String).filter((x) => /^\d+$/.test(x)); if (!list.length) return { rotation: new Map(), classifiers: new Map() };
  const rotation = new Map((await ask(`SELECT ${ROTATION_COLUMNS.join(', ')} FROM gaiadr4.vari_rotation_modulation WHERE source_id IN (${list.join(',')})`)).map((r) => [String(r.source_id), rotationRowFrom(r)]));
  const classifiers = classifierRowsFrom(await ask(`SELECT ${CLASSIFIER_COLUMNS.join(', ')} FROM gaiadr4.vari_classifier_result WHERE source_id IN (${list.join(',')})`));
  return { rotation, classifiers };
}

/** The hosts bundle (public/rotation/hosts.json) row of a star, by DR3 or DR4 id or host name: { host, dr3, dr4, rotation, classifiers } or null. */
export function hostRow(bundle, { dr3 = null, dr4 = null, host = null } = {}) {
  const r = bundle.rows.find((x) => (dr4 && x[2] === String(dr4)) || (dr3 && x[1] === String(dr3)) || (host && x[0].toLowerCase() === String(host).toLowerCase()));
  return r ? { host: r[0], dr3: r[1], dr4: r[2], rotation: r[3], classifiers: r[4] } : null;
}

// ---------------------------------------------------------------- epoch photometry from the bulk repository

/** A source's region path: base pixel (hex) and 12 base-4 digits of its level-12 nested HEALPix index (source_id >> 35). */
export function regionPath(sourceId) {
  const hp = BigInt(sourceId) >> 35n;
  let s = (hp >> 24n).toString(16).toUpperCase();
  for (let k = 22n; k >= 0n; k -= 2n) s += ((hp >> k) & 3n).toString();
  return s;
}

/**
 * The repository's _data_file_sizes.txt -> { base, regions: { region: [[bytes of file 1, file 2, ...] per sector] } }.
 * The names follow from the counts; the sizes are kept because the repository answers a ranged GET with the CORS
 * header but not a HEAD, so a page cannot ask a file's length.
 */
export function epochFileIndex(text) {
  const regions = {};
  for (const line of String(text).trim().split('\n')) {
    const m = line.match(/region=([0-9A-F]+)\/sector_(\d+)\/EpochPhotometry_[0-9A-F]+_\d+_(\d+)\.parquet\s+(\d+)/); if (!m) continue;
    const s = Number(m[2]) - 1, f = Number(m[3]) - 1, a = (regions[m[1]] ??= []);
    while (a.length <= s) a.push([]); a[s][f] = Number(m[4]);
  }
  return { base: EPOCH_BULK, regions };
}

/** The files of a source's region, in source_id order: [{ path, bytes }]. null when no region holds it. */
export function epochFilesOf(index, sourceId) {
  const p = regionPath(sourceId); let reg = null;
  for (let n = 1; n <= p.length; n++) if (index.regions[p.slice(0, n)]) { reg = p.slice(0, n); break; }
  if (!reg) return null;
  const pad = (x) => String(x).padStart(3, '0'), out = [];
  index.regions[reg].forEach((sizes, s) => sizes.forEach((bytes, f) => out.push({ path: `data/region=${reg}/sector_${pad(s + 1)}/EpochPhotometry_${reg}_${pad(s + 1)}_${pad(f + 1)}.parquet`, bytes })));
  return out;
}

export const EPOCH_COLUMNS = ['transit_id', 'g_n_obs', 'g_obs_time', 'g_flux', 'g_flux_error', 'g_mag', 'bp_obs_time', 'bp_flux', 'bp_flux_error', 'bp_mag', 'rp_obs_time', 'rp_flux', 'rp_flux_error', 'rp_mag', 'phot_ccd_proc_flags'];
const FOOTERS = new Map();   // url -> Promise<{ buf, md }>: a page asks for the same footers again when it looks at a second star

/**
 * A source's epoch photometry from the bulk repository: { source_id, file (its path in the repository), rows:
 * [{ EPOCH_COLUMNS }] } (rows: [] when the file that should hold it does not).
 *   index: epochFileIndex's result (public/rotation/epoch_files.json); fetch: default the global, wrapped in fetchRetry;
 *   stats: { bytes, requests } counted; onProgress(text)
 */
export async function readEpochPhotometry(sourceId, { index, fetch: f0 = globalThis.fetch, stats = {}, onProgress = () => {} } = {}) {
  const sid = BigInt(sourceId), files = epochFilesOf(index, sid);
  if (!files) throw new Error(`no region of the bulk repository holds source ${sourceId}`);
  stats.bytes ??= 0; stats.requests ??= 0;
  const f = async (u, o = {}) => {
    const r = await fetchRetry(u, o, { fetch: f0, tries: 4, timeout: 120e3, what: 'the Gaia bulk repository' }); stats.requests++;
    // counted from the range asked for: a page cannot read Content-Range on a cross-origin answer
    const H = o.headers, rg = H ? (typeof H.get === 'function' ? H.get('Range') : H.Range ?? H.range) : null, m = rg && String(rg).match(/bytes=(\d+)-(\d+)/); if (m) stats.bytes += Number(m[2]) - Number(m[1]) + 1;
    return r;
  };
  const open = (file) => {
    const url = index.base + file.path;
    if (!FOOTERS.has(url)) FOOTERS.set(url, (async () => { const buf = await asyncBufferFromUrl({ url, byteLength: file.bytes, fetch: f }); return { buf, md: await parquetMetadataAsync(buf) }; })().catch((e) => { FOOTERS.delete(url); throw e; }));
    return FOOTERS.get(url);
  };
  const sidCol = (md) => md.row_groups[0].columns.findIndex((c) => c.meta_data.path_in_schema[0] === 'source_id');
  const span = (md) => { const j = sidCol(md), s = md.row_groups.map((g) => g.columns[j].meta_data.statistics); return [BigInt(s[0].min_value), BigInt(s[s.length - 1].max_value)]; };
  let lo = 0, hi = files.length - 1, hit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1; onProgress(`Gaia DR4 epoch photometry: looking for the file (${files.length} in the region)`);
    const x = await open(files[mid]), [a, b] = span(x.md);
    if (sid < a) hi = mid - 1; else if (sid > b) lo = mid + 1; else { hit = { ...x, path: files[mid].path }; break; }
  }
  if (!hit) return { source_id: String(sourceId), file: null, rows: [] };
  const { buf, md } = hit, j = sidCol(md), schema = md.schema.find((s) => s.name === 'source_id');
  const rows = []; let base = 0;
  for (const g of md.row_groups) {
    const c = g.columns[j], st = c.meta_data.statistics, n = Number(g.num_rows);
    if (sid >= BigInt(st.min_value) && sid <= BigInt(st.max_value)) {
      onProgress('Gaia DR4 epoch photometry: reading the rows');
      const read = async (off, len) => { const ab = await buf.slice(Number(off), Number(off) + len); return { view: new DataView(ab), offset: 0 }; };
      const ci = readColumnIndex(await read(c.column_index_offset, c.column_index_length), schema), oi = readOffsetIndex(await read(c.offset_index_offset, c.offset_index_length));
      const pages = ci.min_values.map((mn, i) => (sid >= BigInt(mn) && sid <= BigInt(ci.max_values[i]) ? i : -1)).filter((i) => i >= 0);
      if (pages.length) {
        const r0 = Number(oi.page_locations[pages[0]].first_row_index), last = pages[pages.length - 1], r1 = last + 1 < oi.page_locations.length ? Number(oi.page_locations[last + 1].first_row_index) : n;
        const ids = await parquetReadObjects({ file: buf, metadata: md, columns: ['source_id'], rowStart: base + r0, rowEnd: base + r1, useOffsetIndex: true, compressors });
        let a = -1, b = -1; ids.forEach((r, i) => { if (BigInt(r.source_id) === sid) { if (a < 0) a = i; b = i; } });
        if (a >= 0) for (const r of await parquetReadObjects({ file: buf, metadata: md, columns: EPOCH_COLUMNS, rowStart: base + r0 + a, rowEnd: base + r0 + b + 1, useOffsetIndex: true, compressors })) rows.push(Object.fromEntries(EPOCH_COLUMNS.map((k) => [k, typeof r[k] === 'bigint' ? r[k].toString() : r[k]])));
      }
    }
    base += n;
  }
  return { source_id: String(sourceId), file: hit.path, rows };
}

// ---------------------------------------------------------------- the light curve

const median = (a) => { const s = Float64Array.from(a).sort(); const n = s.length; return n ? (n % 2 ? s[n >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2])) : NaN; };
const quantile = (a, q) => { const s = Float64Array.from(a).sort(); if (!s.length) return NaN; const x = q * (s.length - 1), i = Math.floor(x); return i + 1 < s.length ? s[i] + (x - i) * (s[i + 1] - s[i]) : s[i]; };
const mad = (a, m = median(a)) => 1.4826 * median(Array.from(a, (v) => Math.abs(v - m)));

/**
 * Epoch rows (readEpochPhotometry's) -> { G, BP, RP: { t [BJD_TDB], mag, err, n, rejected } }.
 * opt: { clip = CLIP }
 */
export function cleanEpochs(rows, { clip = CLIP } = {}) {
  const out = {};
  for (const B of BANDS) {
    const b = B.toLowerCase(), t = [], mag = [], err = []; let bad = 0;
    for (const r of rows) {
      const time = r[`${b}_obs_time`], F = r[`${b}_flux`], dF = r[`${b}_flux_error`], m = r[`${b}_mag`];
      const flags = r.phot_ccd_proc_flags, fl = B === 'BP' ? flags?.[10] : B === 'RP' ? flags?.[11] : 0;
      const ok = Number.isFinite(time) && F > 0 && dF > 0 && Number.isFinite(m) && (B !== 'G' || r.g_n_obs > 0) && !((fl ?? 0) & (1 << 13));
      if (!ok) { if (Number.isFinite(time)) bad++; continue; }
      t.push(tcbToTdb(time + GAIA_JD0)); mag.push(m); err.push((LN10 * dF) / F);
    }
    const med = median(mag), s = Math.max(mad(mag, med), 3 * median(err)), keep = mag.map((m) => Math.abs(m - med) <= clip * s);
    const sel = (a) => a.filter((_, i) => keep[i]), order = sel(t).map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
    const T = sel(t), M = sel(mag), E = sel(err);
    out[B] = { t: order.map((i) => T[i]), mag: order.map((i) => M[i]), err: order.map((i) => E[i]), n: order.length, rejected: bad + keep.filter((k) => !k).length };
  }
  return out;
}

/** Each WINDOW-day window's weighted mean taken out (windows from the first epoch): { y, windows: [[t0, t1, mean, n]] }. */
export function detrendWindows(t, y, err, window = WINDOW) {
  const out = new Float64Array(y.length), windows = []; if (!t.length) return { y: out, windows };
  const t0 = t[0]; let i = 0;
  while (i < t.length) {
    const k = Math.floor((t[i] - t0) / window); let j = i, sw = 0, sy = 0;
    while (j < t.length && Math.floor((t[j] - t0) / window) === k) { const w = 1 / (err[j] * err[j]); sw += w; sy += w * y[j]; j++; }
    const m = sy / sw; for (let q = i; q < j; q++) out[q] = y[q] - m;
    windows.push([t0 + k * window, t0 + (k + 1) * window, m, j - i]); i = j;
  }
  return { y: out, windows };
}

/** Frequency grid for the search: even in frequency, 1/pmax to 1/pmin, `oversample` samples per peak over the span. */
export function rotationGrid(t, { pmin = PMIN, pmax = PMAX, oversample = 10 } = {}) {
  const span = t[t.length - 1] - t[0], df = 1 / (oversample * span), f0 = 1 / pmax, f1 = 1 / pmin, n = Math.floor((f1 - f0) / df) + 1, out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = f0 + i * df;
  return out;
}

/** Weighted least-squares sinusoid + mean at period P: { amp (semi-amplitude, mag), mean, tFaint (a time of greatest magnitude, i.e. faintest), chi2 }. */
export function sinusoidAt(t, y, err, P) {
  let S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  for (let i = 0; i < t.length; i++) { const w = 1 / (err[i] * err[i]), a = (2 * Math.PI * t[i]) / P, x = [1, Math.cos(a), Math.sin(a)]; for (let p = 0; p < 3; p++) { b[p] += w * x[p] * y[i]; for (let q = 0; q < 3; q++) S[p][q] += w * x[p] * x[q]; } }
  // 3x3 solve (Cramer)
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(S); if (!(Math.abs(D) > 0)) return { amp: 0, mean: median(y), tmin: t[0], chi2: NaN };
  const sol = [0, 1, 2].map((k) => det(S.map((row, p) => row.map((v, q) => (q === k ? b[p] : v)))) / D);
  const [m, c, s] = sol, amp = Math.hypot(c, s), phi = Math.atan2(s, c);   // y = m + amp cos(a - phi): largest magnitude (faintest) at a = phi
  let chi2 = 0; for (let i = 0; i < t.length; i++) { const a = (2 * Math.PI * t[i]) / P, r = y[i] - (m + c * Math.cos(a) + s * Math.sin(a)); chi2 += (r * r) / (err[i] * err[i]); }
  const tFaint = ((phi / (2 * Math.PI)) * P);
  return { amp, mean: m, tFaint, chi2 };
}

/**
 * Our period from the light curves (cleanEpochs's result, or one band as { t, mag, err }).
 * Each band with at least 20 epochs gets its windows' means taken out and its generalised Lomb-Scargle periodogram
 * (standard normalisation) on the grid of G's times; the three are averaged (the bands see the same spots at nearly the
 * same times, so the average keeps the signal and lowers the noise peaks) and the highest peak is the period.
 * opt: { pmin, pmax, oversample, window = WINDOW, detrend = true, bands = BANDS }
 * Returns { period, power, fap (Baluev, of G's own periodogram at that frequency: the combined power has no analytic
 *   FAP), detected (fap < FAP_DETECT), peaks: [{ period, power, fap }] (the five highest local maxima, at least 2 %
 *   apart in period), freqs, powerSpectrum (the average), perBand: { G: Float64Array, ... }, bands, n, span, window }.
 */
export function rotationPeriod(lcs, { pmin = PMIN, pmax = PMAX, oversample = 10, window = WINDOW, detrend = true, bands = BANDS } = {}) {
  if (Array.isArray(lcs.t)) lcs = { G: lcs };
  const use = bands.filter((B) => lcs[B] && lcs[B].t.length >= 20), G = lcs.G && lcs.G.t.length >= 20 ? lcs.G : lcs[use[0]];
  if (!use.length) throw new Error(`only ${lcs.G ? lcs.G.t.length : 0} epochs in G: too few for a period`);
  const freqs = rotationGrid(G.t, { pmin, pmax, oversample }), pw = new Float64Array(freqs.length), perBand = {};
  for (const B of use) {
    const L = lcs[B], y = detrend ? detrendWindows(L.t, L.mag, L.err, window).y : Float64Array.from(L.mag);
    const p = (perBand[B] = lombScargle(L.t, y, L.err, freqs)); for (let i = 0; i < p.length; i++) pw[i] += p[i] / use.length;
  }
  const g = perBand[use.includes('G') ? 'G' : use[0]], ctx = { t: G.t, dy: G.err, fmax: freqs[freqs.length - 1] };
  const loc = []; for (let i = 1; i < pw.length - 1; i++) if (pw[i] >= pw[i - 1] && pw[i] > pw[i + 1]) loc.push(i);
  loc.sort((a, b) => pw[b] - pw[a]);
  const peaks = [];
  for (const i of loc) { const P = 1 / freqs[i]; if (peaks.some((p) => Math.abs(p.period / P - 1) < 0.02)) continue; peaks.push({ period: P, power: pw[i], fap: falseAlarmProbability(g[i], ctx) }); if (peaks.length >= 5) break; }
  const best = peaks[0] || { period: NaN, power: 0, fap: 1 };
  return { period: best.period, power: best.power, fap: best.fap, detected: best.fap < FAP_DETECT, peaks, freqs, powerSpectrum: pw, perBand, bands: use, n: G.t.length, span: G.t[G.t.length - 1] - G.t[0], window: detrend ? window : null };
}

/** The scatter beyond the errors: sqrt(max(0, (1.4826 MAD)² − median error²)), in the units of mag. */
export function rmsBeyond(mag, err) { const s = mad(mag), e = median(err); return Math.sqrt(Math.max(0, s * s - e * e)); }

/**
 * Variability per band (cleanEpochs's result) and, given a period, the sinusoid's amplitude at it.
 * Returns { G, BP, RP: { n, rms, ptp, ptp_fit, mean_err, median } } (mag; rms = sqrt(max(0, (1.4826 MAD)² - median err²)).
 */
export function variability(lcs, period = null, { window = WINDOW } = {}) {
  const out = {};
  for (const B of BANDS) {
    const L = lcs[B]; if (!L || L.n < 5) { out[B] = null; continue; }
    const e = median(L.err), rms = rmsBeyond(L.mag, L.err);
    let ptp_fit = null; if (period > 0 && L.n >= 10) { const y = detrendWindows(L.t, L.mag, L.err, window).y; ptp_fit = 2 * sinusoidAt(L.t, y, L.err, period).amp; }
    out[B] = { n: L.n, rms, ptp: quantile(L.mag, 0.95) - quantile(L.mag, 0.05), ptp_fit, mean_err: e, median: median(L.mag) };
  }
  return out;
}

/** Phase-folded light curve of a band: { phase [0, 1), mag, err } with phase 0 at time t0 (default: the first epoch). */
export function fold(L, period, t0 = L.t[0]) {
  const phase = L.t.map((t) => { const p = ((t - t0) / period) % 1; return p < 0 ? p + 1 : p; });
  return { phase, mag: L.mag.slice(), err: L.err.slice() };
}

// ---------------------------------------------------------------- the SED fit

/** Pivot wavelengths (micron) of Gaia's three bands, for the interpolation in variabilityErrors (passbands.js gives the same to 1 %). */
export const GAIA_PIVOT = { BP: 0.5110, G: 0.6218, RP: 0.7769 };

/**
 * The variability as an extra error on magnitudes taken at other epochs than Gaia's: obs (fitSed's) with `var` (mag)
 * on every band but Gaia's own (Gaia's mean magnitudes average the same epochs, so their error is not the scatter).
 * Bluer than BP: BP's rms; between BP and RP: interpolated in wavelength; redder than RP: RP's rms (spots lose
 * contrast toward the infrared, so this is an upper bound there).
 *   vari: variability()'s result; pivotOf(band) -> micron (sed.js magnitudeToFlux(band, 0).pivot)
 */
export function variabilityErrors(obs, vari, pivotOf) {
  const pts = ['BP', 'G', 'RP'].filter((B) => vari?.[B] && Number.isFinite(vari[B].rms)).map((B) => [GAIA_PIVOT[B], vari[B].rms]);
  if (!pts.length) return obs.map((o) => ({ ...o }));
  const at = (w) => { if (w <= pts[0][0]) return pts[0][1]; if (w >= pts[pts.length - 1][0]) return pts[pts.length - 1][1]; for (let i = 1; i < pts.length; i++) if (w <= pts[i][0]) { const [a, ya] = pts[i - 1], [b, yb] = pts[i]; return ya + ((w - a) / (b - a)) * (yb - ya); } return pts[pts.length - 1][1]; };
  return obs.map((o) => (/^Gaia (G|BP|RP)$/.test(o.band) ? { ...o, var: 0 } : { ...o, var: at(pivotOf(o.band)) }));
}

// ---------------------------------------------------------------------------------------------- dense light curves
// Rotation from a dense light curve (TESS, Kepler, K2, ground surveys): each segment (a sector, a quarter, a season)
// on its own, since pipelines normalise each separately and spots evolve. Input: the delivered flux, never a flux
// flattened for transits; transits masked by the caller (mask: 1 = drop).

export const DENSE_BIN = 1 / 48;   // days: 30 min

/**
 * Segments for denseRotation: each part { name, t, f, mask? } with finite, unmasked points, divided by its median,
 * binned to `bin` days (mean of the points in a bin), upward outliers (flares) over `clip` robust widths of the
 * point-to-point scatter above the running median over `flareWindow` days dropped. `origin`: where bins start (default
 * the first time; 0 with bin = 1 puts the edges at integer JD, noon UT, so a ground night falls in one bin). Returns [{ name, t, f }] (f relative, about 1), parts with under 48 bins left out.
 */
export function segmentsFrom(parts, { bin = DENSE_BIN, clip = 4, minBins = 48, flareWindow = 0.5, origin = null } = {}) {
  const out = [];
  for (const P of parts) {
    const T = [], F = []; for (let i = 0; i < P.t.length; i++) if (Number.isFinite(P.t[i]) && Number.isFinite(P.f[i]) && !(P.mask && P.mask[i])) { T.push(P.t[i]); F.push(P.f[i]); }
    if (T.length < minBins) continue;
    const m = median(F), t = [], f = []; let k0 = null, st = 0, sf = 0, n = 0;
    const flush = () => { if (n) { t.push(st / n); f.push(sf / n / m); } st = sf = n = 0; };
    const o = origin == null ? T[0] : origin; for (let i = 0; i < T.length; i++) { const k = Math.floor((T[i] - o) / bin); if (k !== k0) { flush(); k0 = k; } st += T[i]; sf += F[i]; n++; } flush();
    // flares stand above the local level (a running median over `flareWindow` days), not above the sector's median:
    // against that, the bright half of a large spot modulation would go too (AU Mic, sector 1: 44 ppt left as 15)
    const d = []; for (let i = 1; i < f.length; i++) d.push(f[i] - f[i - 1]);
    const sig = (1.4826 * median(d.map((x) => Math.abs(x - median(d))))) / Math.SQRT2;
    const local = f.map((_, i) => { const w = []; for (let j = i; j >= 0 && t[i] - t[j] <= flareWindow / 2; j--) w.push(f[j]); for (let j = i + 1; j < f.length && t[j] - t[i] <= flareWindow / 2; j++) w.push(f[j]); return median(w); });
    const keep = f.map((v, i) => !(sig > 0) || v - local[i] <= clip * sig);
    const tt = t.filter((_, i) => keep[i]), ff = f.filter((_, i) => keep[i]);
    if (tt.length >= minBins) out.push({ name: P.name, t: tt, f: ff });
  }
  return out;
}

/**
 * Autocorrelation period of one segment (McQuillan, Aigrain & Mazeh 2013): the series on a regular grid, gaps
 * left out of the sums, the ACF smoothed with a Gaussian of `smooth` days; the period is the first peak's lag, or the
 * second's when that peak is over 1.2 times higher (a star with two spot groups). Returns { period, height } or null.
 */
export function acfPeriod(t, f, { bin = DENSE_BIN, pmin = PMIN, smooth = 0.12 } = {}) {
  const n = Math.round((t[t.length - 1] - t[0]) / bin) + 1, x = new Float64Array(n), v = new Uint8Array(n), mu = f.reduce((a, b) => a + b, 0) / f.length;
  for (let i = 0; i < t.length; i++) { const k = Math.round((t[i] - t[0]) / bin); x[k] = f[i] - mu; v[k] = 1; }
  const K = Math.floor(n / 2), r = new Float64Array(K);
  for (let k = 0; k < K; k++) { let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i + k < n; i++) if (v[i] && v[i + k]) { sxy += x[i] * x[i + k]; sxx += x[i] * x[i]; syy += x[i + k] * x[i + k]; } r[k] = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0; }
  const s = Math.max(1, Math.round(smooth / bin)), g = [], sm = new Float64Array(K); for (let j = -3 * s; j <= 3 * s; j++) g.push(Math.exp(-0.5 * (j / s) ** 2));
  for (let k = 0; k < K; k++) { let a = 0, w = 0; for (let j = -3 * s; j <= 3 * s; j++) { const q = k + j; if (q >= 0 && q < K) { a += g[j + 3 * s] * r[q]; w += g[j + 3 * s]; } } sm[k] = a / w; }
  const peaks = []; for (let k = Math.max(1, Math.ceil(pmin / bin)); k < K - 1; k++) if (sm[k] > sm[k - 1] && sm[k] >= sm[k + 1] && sm[k] > 0) {
    let a = k; while (a > 0 && sm[a - 1] < sm[a]) a--; let b = k; while (b < K - 1 && sm[b + 1] < sm[b]) b++;
    peaks.push({ lag: k * bin, height: sm[k] - 0.5 * (sm[a] + sm[b]), value: sm[k] });
    if (peaks.length === 2) break;
  }
  if (!peaks.length) return null;
  // the second peak only when clearly higher (20 %): for a plain sinusoid the two are about equal, and the noise
  // otherwise picks the double about half the time (injections into HD 209458 and WASP-39, tess_inject.mjs)
  const p = peaks.length === 2 && peaks[1].value > 1.2 * peaks[0].value ? peaks[1] : peaks[0];
  return { period: p.lag, height: p.height };
}

/**
 * Rotation from dense segments (segmentsFrom): per segment the Lomb-Scargle peak from pmin to half the segment's
 * span, the ACF period (acfAgrees: within `tol` of the LS peak, its half or its double) and the 5-95 % range of the
 * flux; each segment's `period` (the LS peak, or the ACF's when that is twice the LS peak) and `detected` (LS power
 * at least `minPower`, ACF agreeing); then `period`, the median of the detected segments' periods (null: none),
 * `detected`, their number, `agree`, how many of them are within `tol` of it, and `reliable` (agree ≥ `minAgree`).
 */
export function denseRotation(segs, { pmin = PMIN, tol = 0.1, bin = DENSE_BIN, minPower = 0.4, minAgree = 2, exclude = [] } = {}) {
  const segments = segs.map((S) => {
    const span = S.t[S.t.length - 1] - S.t[0], pmax = span / 2, R = { name: S.name, n: S.t.length, span, range: quantile(S.f, 0.95) - quantile(S.f, 0.05), ls: null, lsPower: null, acf: null, acfHeight: null };
    if (pmax > pmin) { const freqs = rotationGrid(S.t, { pmin, pmax, oversample: 10 }), pw = lombScargle(S.t, S.f, null, freqs); let j = 0; for (let i = 1; i < pw.length; i++) if (pw[i] > pw[j]) j = i; R.ls = 1 / freqs[j]; R.lsPower = pw[j]; }
    const a = acfPeriod(S.t, S.f, { pmin, bin }); if (a) { R.acf = a.period; R.acfHeight = a.height; }
    return R;
  });
  // a 27-day sector holds two cycles of a 12-day star: its ACF is too short to choose by (HD 189733: 12.25, 1.48,
  // 3.56 d for 11.95), so each segment's period is its Lomb-Scargle peak and the ACF is reported as a check
  // except when the ACF is at twice the LS peak: two spot groups half a turn apart put the LS peak at half the
  // period, which the ACF's choice of its higher second peak sees through (TOI-837, sectors 37 and 90: LS 1.51 and
  // 1.48 d, ACF 3.04 and 2.98 for 3.00); the period is then twice the LS peak, not the ACF's lag, which is a whole number
  // of bins: on ZTF's nightly bins all 491 field seasons so chosen over the survey came out whole days (8.00, 9.00, …)
  for (const s of segments) { s.acfAgrees = s.ls > 0 && s.acf > 0 && [0.5, 1, 2].some((k) => Math.abs(s.acf / (k * s.ls) - 1) <= tol); s.period = s.ls > 0 && s.acf > 0 && Math.abs(s.acf / (2 * s.ls) - 1) <= tol ? 2 * s.ls : s.ls; }
  // a segment counts only with LS power of at least `minPower` and the ACF agreeing: on 30-min TESS bins every sector
  // of the six rotators found had 0.42 to 0.94, the quiet hosts HD 209458 and WASP-39 0.16 to 0.34 (with a 7-day
  // "period" in both sectors of HD 209458), so agreement between sectors alone is no test (chosen on these stars)
  for (const s of segments) s.detected = s.lsPower >= minPower && s.acfAgrees;
  // `exclude`: period ranges [lo, hi] (d) a source makes by itself; a segment whose period falls there is not a detection
  // and carries `excluded: true` (ZTF and the Moon: ZTF_EXCLUDE)
  for (const s of segments) if (s.detected && exclude.some(([lo, hi]) => s.period >= lo && s.period <= hi)) { s.detected = false; s.excluded = true; }
  const each = segments.filter((s) => s.detected).map((s) => s.period), period = each.length ? median(each) : null;
  const agree = period ? each.filter((p) => Math.abs(p / period - 1) <= tol).length : 0;
  // reliable: `minAgree` detected segments agreeing. ZTF seasons shuffled over their nights still pass the rule 0 to
  // 16 % of the time (ground_rotation.mjs), so one season of a star's eight or ten is no evidence
  return { period, detected: each.length, agree, reliable: agree >= minAgree, range: segments.length ? median(segments.map((s) => s.range)) : null, segments };
}

/** Index ranges [start, end) of the seasons of sorted times: split where consecutive times are more than `gap` days apart. */
export function seasonsOf(t, gap = 30) {
  const out = []; let a = 0;
  for (let i = 1; i <= t.length; i++) if (i === t.length || t[i] - t[i - 1] > gap) { if (i > a) out.push([a, i]); a = i; }
  return out;
}

// ---------------------------------------------------------------------------------------------- TESS and ZTF
// The two dense sources docs/guide/validation.md "Rotation from TESS and ground surveys" found worth trusting, as the
// Star page and the survey use them. TESS: the delivered PDCSAP of SPOC and TESS-SPOC (QLP's flux is detrended), each
// sector a segment. ZTF (stars fainter than V ≈ 12, north of −30°): g and r, one point per night, a period only from two
// agreeing seasons. Transits are masked by the caller (mask: 1 = drop), never left in.

export const TESS_ROTATION_AUTHORS = ['SPOC', 'TESS-SPOC'];
/** Over this period (d) a TESS period is suspect for a faint star (PDC takes part of a slow signal out: Kepler-17,
 *  V 14.3, 10.5 d for 11.9); over 13 d one sector cannot show two cycles. */
export const TESS_LONG = 10, TESS_LONG_VMAG = 12;
/** ZTF periods (d) taken for moonlight, not rotation: over all 2,929 survey hosts 303 of 1,687 detected field seasons
 *  (and 70 of 154 periods two seasons agreed on) fell in 28 to 32 d, the synodic month (29.53 d), against about 40 in
 *  each neighbouring bin of the same width in log period. A star that does turn in 26 to 33.5 d is lost to ZTF here. */
export const ZTF_EXCLUDE = [[26, 33.5]];
const NIGHT_SEG = { bin: 1, origin: 0, minBins: 15, clip: Infinity }, NIGHT_ROT = { bin: 1, pmin: 2, exclude: ZTF_EXCLUDE };

/**
 * Rotation from TESS sectors: parts [{ name, sector, author, t, f, mask }] (flux as delivered). Parts by other authors
 * are left out. Returns denseRotation's result with { sectors (used), left_out: [names], caution, segments[i].sector,
 * segments[i].author }. vmag (optional) sets the caution for a long period on a faint star.
 */
export function tessRotation(parts, { vmag = null } = {}) {
  const use = parts.filter((p) => !p.author || TESS_ROTATION_AUTHORS.includes(p.author)), left_out = parts.filter((p) => !use.includes(p)).map((p) => `${p.name} (${p.author})`);
  const R = denseRotation(segmentsFrom(use)), by = new Map(use.map((p) => [p.name, p]));
  for (const s of R.segments) { const p = by.get(s.name); s.sector = p?.sector ?? null; s.author = p?.author ?? null; }
  const caution = R.period > 13 ? 'longer than one sector can show twice'
    : R.period > TESS_LONG && !(vmag != null && vmag < TESS_LONG_VMAG) ? `over ${TESS_LONG} d${vmag != null ? ` on a star of V ${vmag.toFixed(1)}` : ''}: PDC may have taken part of it out` : null;
  return { ...R, sectors: use.length, left_out, caution };
}

/** IRSA's ZTF light-curve CSV (one band or several) as [{ oid, band ('g' | 'r' | 'i'), t (HJD), mag, err }]; catflags
 *  of 32768 and over (bad data) left out, the moon flag (4096) kept. */
export function parseZtfCsv(text) {
  const lines = String(text || '').trim().split('\n'); if (lines.length < 2) return [];
  const h = lines[0].split(','), I = (k) => h.indexOf(k), out = [];
  for (const l of lines.slice(1)) { const c = l.split(','); if (+c[I('catflags')] >= 32768) continue; const t = +c[I('hjd')], m = +c[I('mag')], e = +c[I('magerr')]; if (!Number.isFinite(t) || !Number.isFinite(m)) continue; out.push({ oid: c[I('oid')], band: String(c[I('filtercode')] || '').replace(/^z/, ''), t, mag: m, err: e }); }
  return out;
}

/**
 * Rotation from ZTF rows (parseZtfCsv), per band: each field (oid) and season a segment, one point per night;
 * maskOf(t[]) gives the transit mask. Also the rms beyond the errors (each field and season about its own median, then
 * pooled: the median of the seasons' own values flips between 0 and the signal where the errors are near the scatter; an upper bound:
 * ZTF's errors leave out a calibration floor) and, with shuffles > 0, the null rate: how often a season shuffled over its
 * own nights passes the detection rule (rng: { next() }). Returns { g, r: { n, rms, null_rate, ...denseRotation, nights:
 * [{ name, t, f }] (the binned nights each segment was searched on: transits masked, over the segment's median) } | null }.
 */
export function ztfRotation(rows, maskOf = () => null, { shuffles = 0, rng = null } = {}) {
  const out = {};
  for (const band of ['g', 'r']) {
    const by = new Map(); for (const x of rows) if (x.band === band) { if (!by.has(x.oid)) by.set(x.oid, []); by.get(x.oid).push(x); }
    const parts = [], dm = [], de = [];
    for (const [oid, L] of by) {
      L.sort((a, b) => a.t - b.t); const t = L.map((x) => x.t);
      seasonsOf(t).forEach(([a, b], k) => { const S = L.slice(a, b), tt = S.map((x) => x.t), mask = maskOf(tt);
        parts.push({ name: `ZTF ${band} ${oid} season ${k + 1}`, t: tt, f: S.map((x) => 10 ** (-0.4 * x.mag)), mask });
        const keep = S.filter((_, i) => !(mask && mask[i])); if (keep.length >= 15) { const m0 = median(keep.map((x) => x.mag)); for (const x of keep) { dm.push(x.mag - m0); de.push(x.err); } } });
    }
    const segs = segmentsFrom(parts, NIGHT_SEG); if (!segs.length) { out[band] = null; continue; }
    let null_rate = null;
    if (shuffles > 0 && rng) { let fired = 0, tried = 0; for (let k = 0; k < shuffles; k++) for (const g of segs) { const f = [...g.f]; for (let i = f.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [f[i], f[j]] = [f[j], f[i]]; } tried++; if (denseRotation([{ ...g, f }], NIGHT_ROT).detected) fired++; } null_rate = fired / tried; }
    out[band] = { n: [...by.values()].reduce((a, L) => a + L.length, 0), rms: dm.length ? rmsBeyond(dm, de) : null, null_rate, ...denseRotation(segs, NIGHT_ROT), nights: segs };
  }
  return out;
}

/** The short record of both (system.json's `rotation`): the period, how many segments found it, whether it is reliable. */
export function rotationSummary(T, Z) {
  const r3 = (v) => (v == null ? null : +v.toPrecision(4));
  const tess = T ? { period: r3(T.period), detected: T.detected, sectors: T.sectors, agree: T.agree, reliable: T.reliable, range_ppt: r3(T.range * 1e3), caution: T.caution } : null;
  const ztf = Z ? Object.fromEntries(['g', 'r'].filter((b) => Z[b]).map((b) => [b, { period: r3(Z[b].period), detected: Z[b].detected, seasons: Z[b].segments.length, agree: Z[b].agree, reliable: Z[b].reliable, rms_mmag: r3(Z[b].rms * 1e3), null_rate: r3(Z[b].null_rate) }])) : null;
  // one number for a table: a reliable TESS period without a caution, else a reliable ZTF one (the band with more agreeing seasons)
  const zb = ztf ? Object.entries(ztf).filter(([, v]) => v.reliable).sort((a, b) => b[1].agree - a[1].agree)[0] : null;
  const best = tess && tess.reliable && !tess.caution ? { period: tess.period, source: 'TESS' } : zb ? { period: zb[1].period, source: `ZTF ${zb[0]}` } : null;
  return { tess, ztf, best };
}
