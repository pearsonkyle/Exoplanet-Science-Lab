// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL TESS timing survey's reduced products (tools/tess/tess_times.mjs), as kept in the data repository and read
// by the site, the MCP server and the Python package.
//
// Each measured planet has one product: its transit shape, every mid-transit time with its diagnostics, and the
// flattened flux of each window of ±3 transit durations (data-src/tess/out/<planet>.json). tools/tess/pack_products.mjs
// gzips them into data-src/tess/products/ with an index; the data repository (pearsonkyle/Exoplanet-Science-Lab-data)
// keeps that folder as plain git, not Git LFS, so that raw.githubusercontent.com (and jsDelivr, its fallback) serve the
// files to a page on another site: both answer with Access-Control-Allow-Origin: *, while a Git LFS file comes back
// as its pointer and a release asset cannot be fetched by a page at all (tested 2026-12-07).
//
// No DOM: runs in Node 18+ and the browser (DecompressionStream, crypto.subtle).
import { transitModel } from './transit.js';

export const TESS_PRODUCTS_FORMAT = 'esl-tess-products';
export const TESS_PRODUCTS_VERSION = 1;
export const TESS_DATA_REPO = 'pearsonkyle/Exoplanet-Science-Lab-data';
/** Where the products folder is served, in the order tried. */
export const TESS_PRODUCT_BASES = [
  `https://raw.githubusercontent.com/${TESS_DATA_REPO}/main/tess/products/`,
  `https://cdn.jsdelivr.net/gh/${TESS_DATA_REPO}@main/tess/products/`,
];
/** TESS times (TIME, BTJD) are BJD_TDB − 2457000. */
export const BTJD = 2457000;

/** The file of a planet where the tools keep it (data-src/tess/out and the survey's timing/, fit/, shallow/): its name
 * with every run of characters other than letters, digits, "_", "." and "-" as "_" ("TOI-216.01.json"). */
export const planetFile = (planet) => String(planet).trim().replace(/[^\w.-]+/g, '_') + '.json';

/** The published product file of a planet (the data repository's tess/products/): there the dot goes too ("TOI-216_01.json.gz"). */
export const tessProductFile = (planet) => String(planet).trim().replace(/[^A-Za-z0-9+-]+/g, '_') + '.json.gz';

/** Planet names compared without case, spacing, dashes or dots ("WASP-12 b" = "wasp12b"). */
const key = (s) => String(s || '').toLowerCase().replace(/[\s\-_.']/g, '');

/**
 * The products index (tess/products/index.json): { built, planets: [[name, host, file, bytes, sha256, times, good,
 * sectors]] }. Returns { built, about, planets(), find(name) -> { name, host, file, bytes, sha256, times, good, sectors } }.
 */
export function readTessIndex(j) {
  if (!j || j.format !== TESS_PRODUCTS_FORMAT) throw new Error('not an index of ESL TESS products');
  const list = j.planets.map(([name, host, file, bytes, sha256, times, good, sectors]) => ({ name, host, file, bytes, sha256, times, good, sectors }));
  const by = new Map(); for (const e of list) { by.set(key(e.name), e); }
  return { built: j.built, about: j.about, planets: () => list, find: (name) => by.get(key(name)) || null };
}

/** SHA-256 of bytes, hex. */
export async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Gunzip bytes (ArrayBuffer or Uint8Array) to text. */
export async function gunzipText(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(s).text();
}

/**
 * Read one product from its gzipped bytes, checked against the index entry's SHA-256 when given. Returns the product
 * object ({ format: 'esl-tess-times', planet, host, tic, shape, files, times, windows, ... }).
 */
export async function readTessProduct(bytes, entry = null) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (entry && entry.sha256) {
    const h = await sha256Hex(u8);
    if (h !== entry.sha256) throw new Error(`the product of ${entry.name} does not match its checksum (${h.slice(0, 12)}… against ${entry.sha256.slice(0, 12)}…)`);
  }
  const p = JSON.parse(await gunzipText(u8));
  if (!p || p.format !== 'esl-tess-times' || !Array.isArray(p.windows)) throw new Error('not an ESL TESS product');
  return p;
}

/**
 * The windows of a product as a light curve: { t (BJD_TDB), f, e, epoch, sector } arrays in time order. good: only the
 * windows of transits whose time was not marked bad (default true).
 */
export function tessWindows(p, { good = true } = {}) {
  const bad = new Set(good ? p.times.filter((x) => x.bad && x.bad.length).map((x) => x.epoch) : []);
  const rows = [];
  for (const w of p.windows) {
    if (bad.has(w.epoch)) continue;
    for (let i = 0; i < w.t.length; i++) rows.push([w.t[i] + BTJD, w.f[i], w.e[i], w.epoch, w.sector]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  return { t: rows.map((r) => r[0]), f: rows.map((r) => r[1]), e: rows.map((r) => r[2]), epoch: rows.map((r) => r[3]), sector: rows.map((r) => r[4]),
    windows: p.windows.length - bad.size, left_out: bad.size };
}

/** The windows as CSV (time_bjd_tdb, flux, flux_err), with what they are as # lines: what the analyzer's loader reads. */
export function tessWindowsCsv(p, opts = {}) {
  const w = tessWindows(p, opts), sectors = [...new Set(p.files.map((f) => `${f.sector} (${f.author}, ${f.cadence} s)`))];
  const head = [
    `# ${p.planet}: TESS transit windows (±3 transit durations), flattened, from the ESL TESS timing survey (${p.version || 'esl-tess'}, built ${p.built})`,
    `# sectors ${sectors.join(', ')}; ${w.windows} windows${w.left_out ? `, ${w.left_out} with a bad time left out` : ''}; method: ${p.method}`,
    `# TESS data from MAST (light curves named in the product's files list). Data: ${TESS_DATA_REPO}, tess/products/${tessProductFile(p.planet)}`,
    'time_bjd_tdb,flux,flux_err',
  ];
  const rows = w.t.map((t, i) => `${t.toFixed(7)},${w.f[i]},${w.e[i]}`);
  return head.join('\n') + '\n' + rows.join('\n') + '\n';
}

/**
 * Fetch a planet's product (index then file) through `get(url) -> Promise<ArrayBuffer|Uint8Array|string(json)>`, trying
 * each base in turn. Returns { entry, product, url }; null when the planet has no product. Throws when no base answers.
 */
export async function fetchTessProduct(name, get, bases = TESS_PRODUCT_BASES) {
  let last = null;
  for (const base of bases) {
    try {
      const ixRaw = await get(base + 'index.json', 'json'), ix = readTessIndex(typeof ixRaw === 'string' ? JSON.parse(ixRaw) : ixRaw);
      const entry = [].concat(name).map((n) => ix.find(n)).find(Boolean);
      if (!entry) return null;
      const bytes = await get(base + entry.file, 'bytes');
      return { entry, product: await readTessProduct(bytes, entry), url: base + entry.file, built: ix.built };
    } catch (e) { last = e; }
  }
  throw new Error(`the ESL TESS products could not be read (${last && last.message})`);
}

// ---- quality of the survey's times and candidates -------------------------------------------------------------------

/**
 * A transit's detection significance in the survey: √Δχ² of the transit against a straight line through its window,
 * with the window's errors scaled to a reduced χ² of one and by its red-noise β (the scalings of its time's error).
 * A time is used only when this reaches 3 (tesstimes.flagTimes, minSnr).
 */
export const transitSnr = (r) => Math.sqrt(Math.max(0, r.dchi2)) / (Math.sqrt(Math.max(1, r.chi2r || 1)) * (r.beta > 0 ? r.beta : 1));

/**
 * The odd/even test of a product: the transit shape of the survey's joint fit, scaled in depth by a factor s fitted to
 * each good window at its own measured mid-time (with its own level and slope; errors scaled as its time's were), the
 * factors of odd and of even epochs averaged apart; and the mean O − C of odd and of even epochs. An eclipsing binary
 * of twice the period shows two depths or, eccentric, two times. Both errors are scaled by the windows' excess
 * scatter about their set's mean (depths vary between sectors with TESS's crowding correction and with spots; times
 * with TTVs); at least `minEach` (2) good windows of each parity. Returns { odd: { n, scale, err, oc_min, oc_err },
 * even, depth_sigma, dt_min, dt_sigma, flags } or null when one set has no good window.
 */
export function productOddEven(p, { limit = 3, minEach = 2 } = {}) {
  const sh = p.shape || {}, byE = new Map(p.times.map((x) => [x.epoch, x])), sets = { odd: [], even: [] };
  const base = { rprs: sh.rprs, per: sh.per, ars: sh.ars, inc: sh.inc, ecc: sh.ecc || 0, omega: sh.omega ?? 90, ldLaw: 'quadratic', ld: [sh.ld0 ?? 0.3, sh.ld1 ?? 0.2] };
  if (!(base.rprs > 0 && base.ars > 0 && base.per > 0)) return null;
  for (const w of p.windows) {
    const r = byE.get(w.epoch); if (!r || (r.bad && r.bad.length) || w.t.length < 10) continue;
    const tc = r.bjd_tdb - BTJD, exptime = (r.exptime_s || 120) / 86400, ss = Math.max(1, Math.min(15, Math.ceil(exptime / (2 / 1440)) | 1));
    const m = transitModel(w.t, { ...base, tmid: tc }, null, { exptime, supersample: ss }), k = Math.sqrt(Math.max(1, r.chi2r || 1)) * (r.beta > 0 ? r.beta : 1);
    // weighted least squares of f = a + b (t − tc) − s (1 − m): normal equations, 3 × 3
    const A = [0, 0, 0, 0, 0, 0], B = [0, 0, 0];
    for (let i = 0; i < w.t.length; i++) {
      const wt = 1 / (w.e[i] * k) ** 2, x = [1, w.t[i] - tc, -(1 - m[i])], y = w.f[i];
      A[0] += wt * x[0] * x[0]; A[1] += wt * x[0] * x[1]; A[2] += wt * x[0] * x[2]; A[3] += wt * x[1] * x[1]; A[4] += wt * x[1] * x[2]; A[5] += wt * x[2] * x[2];
      B[0] += wt * x[0] * y; B[1] += wt * x[1] * y; B[2] += wt * x[2] * y;
    }
    const [a, b, c, d, e, f] = A, det = a * (d * f - e * e) - b * (b * f - e * c) + c * (b * e - d * c);
    if (!(det > 0)) continue;
    const c22 = (a * d - b * b) / det; // the (s, s) element of the inverse: var(s)
    const s = (B[0] * (b * e - d * c) - B[1] * (a * e - b * c) + B[2] * (a * d - b * b)) / det;
    if (!(c22 > 0) || !Number.isFinite(s)) continue;
    (Math.abs(w.epoch) % 2 ? sets.odd : sets.even).push({ epoch: w.epoch, s, es: Math.sqrt(c22), oc: r.oc_min, eoc: r.err * 1440 });
  }
  // two windows of each parity at least: one window cannot show how much the depth and the time scatter
  if (sets.odd.length < minEach || sets.even.length < minEach) return null;
  // errors scaled by the scatter of the windows about their set's mean when it is larger than they say: depths vary
  // from sector to sector (TESS's crowding correction, spots) and times with TTVs and red noise
  const wm = (xs, v, ev) => { let s1 = 0, s0 = 0; for (const x of xs) { s1 += x[v] / x[ev] ** 2; s0 += 1 / x[ev] ** 2; } return { m: s1 / s0, e: 1 / Math.sqrt(s0) }; };
  const so = wm(sets.odd, 's', 'es'), se = wm(sets.even, 's', 'es'), to = wm(sets.odd, 'oc', 'eoc'), te = wm(sets.even, 'oc', 'eoc');
  const excess = (v, ev, mo, me) => { const z = [...sets.odd.map((x) => (x[v] - mo) / x[ev]), ...sets.even.map((x) => (x[v] - me) / x[ev])], dof = z.length - 2; return dof > 0 ? Math.sqrt(Math.max(1, z.reduce((q, y) => q + y * y, 0) / dof)) : 1; };
  const kd = excess('s', 'es', so.m, se.m), scale = excess('oc', 'eoc', to.m, te.m);
  const depthSigma = (so.m - se.m) / (Math.hypot(so.e, se.e) * kd), dt = to.m - te.m, dtSigma = dt / (Math.hypot(to.e, te.e) * scale), flags = [];
  if (Math.abs(depthSigma) > limit) flags.push(`odd/even depths differ by ${Math.abs(depthSigma).toFixed(1)}σ (odd ${so.m.toFixed(3)}, even ${se.m.toFixed(3)} of the fitted depth): an eclipsing binary at twice the period?`);
  if (Math.abs(dtSigma) > limit) flags.push(`odd/even times offset by ${dt.toFixed(1)} min (${Math.abs(dtSigma).toFixed(1)}σ): an eccentric eclipsing binary at twice the period?`);
  return { odd: { n: sets.odd.length, scale: so.m, err: so.e * kd, oc_min: to.m, oc_err: to.e * scale }, even: { n: sets.even.length, scale: se.m, err: se.e * kd, oc_min: te.m, oc_err: te.e * scale }, depth_sigma: depthSigma, dt_min: dt, dt_sigma: dtSigma, flags };
}
