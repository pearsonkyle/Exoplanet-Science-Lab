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

/**
 * Variability per band (cleanEpochs's result) and, given a period, the sinusoid's amplitude at it.
 * Returns { G, BP, RP: { n, rms, ptp, ptp_fit, mean_err, median } } (mag; rms = sqrt(max(0, (1.4826 MAD)² - median err²)).
 */
export function variability(lcs, period = null, { window = WINDOW } = {}) {
  const out = {};
  for (const B of BANDS) {
    const L = lcs[B]; if (!L || L.n < 5) { out[B] = null; continue; }
    const s = mad(L.mag), e = median(L.err), rms = Math.sqrt(Math.max(0, s * s - e * e));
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
