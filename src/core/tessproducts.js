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

/** The product file of a planet: its name with every run of other characters than letters, digits, + and - as "_". */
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
