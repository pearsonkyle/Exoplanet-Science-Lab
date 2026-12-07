// The ESL TESS survey's products as the data repository keeps them (tools/tess/pack_products.mjs) and as the site,
// MCP and Python read them (src/core/tessproducts.js). A synthetic product is packed and read back: the checksum, the
// windows of bad transits, the CSV through the analyzer's own light-curve reader, a mirror that fails. With
// ESL_LIVE=1 the published index is fetched from raw.githubusercontent.com as a page would.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readTessIndex, readTessProduct, tessWindows, tessWindowsCsv, tessProductFile, fetchTessProduct, sha256Hex, BTJD, TESS_PRODUCT_BASES } from '../src/core/tessproducts.js';
import { parseLightCurve } from '../src/core/data.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };

// ---- a product of two windows, one of them a bad time ----
const win = (epoch, tc) => { const t = [], f = [], e = []; for (let i = 0; i < 50; i++) { const x = tc - 0.1 + i * 0.004; t.push(x); f.push(Math.abs(x - tc) < 0.04 ? 0.99 : 1); e.push(0.001); } return { epoch, sector: 20, t, f, e }; };
const product = {
  format: 'esl-tess-times', version: 'esl-tess 0.1', built: '2026-12-07', planet: 'Test-1 b', host: 'Test-1', tic: 1,
  ephemeris: { per: 2, tmid: 2458850 }, method: 'synthetic', shape: { rprs: 0.1 },
  files: [{ sector: 20, author: 'SPOC', cadence: 120, name: 'x.fits' }],
  times: [{ epoch: 0, bjd_tdb: 2458850, err: 0.0005, bad: [] }, { epoch: 1, bjd_tdb: 2458852, err: 0.0005, bad: ['low signal'] }],
  windows: [win(0, 1850), win(1, 1852)],
};
const dir = mkdtempSync(join(tmpdir(), 'esl-tess-')), out = join(dir, 'out');
mkdirSync(out);
writeFileSync(join(out, 'Test-1_b.json'), JSON.stringify(product));
execFileSync(process.execPath, ['tools/tess/pack_products.mjs', '--src', dir], { stdio: 'pipe' });
const index = JSON.parse(readFileSync(join(dir, 'products/index.json'), 'utf8')), ix = readTessIndex(index), e = ix.find('test1b');
const gz = readFileSync(join(dir, 'products', e.file));
check('pack: one gzipped file per planet, its SHA-256, times and good times in the index', e && e.file === tessProductFile('Test-1 b') && e.file === 'Test-1_b.json.gz' && e.sha256 === await sha256Hex(gz) && e.times === 2 && e.good === 1 && e.bytes === gz.length, e && `${e.file} ${e.bytes} B`);
const again = execFileSync(process.execPath, ['tools/tess/pack_products.mjs', '--src', dir], { encoding: 'utf8' });
check('pack again: an unchanged product is the same bytes (no change for git)', /0 written/.test(again) && readFileSync(join(dir, 'products', e.file)).equals(gz), again.trim());
check('pack: the product is the JSON of out/, unchanged', gunzipSync(gz).toString() === JSON.stringify(product));

const p = await readTessProduct(gz, e);
let threw = ''; const bent = Buffer.from(gz); bent[bent.length - 9] ^= 0xff; try { await readTessProduct(bent, e); } catch (err) { threw = err.message; }
check('read: the checksum is checked', p.planet === 'Test-1 b' && /checksum/.test(threw), threw);
const good = tessWindows(p), all = tessWindows(p, { good: false });
check('windows: TESS time + 2457000 = BJD_TDB; the window of a bad time is left out unless asked', good.t.length === 50 && all.t.length === 100 && good.left_out === 1 && Math.abs(good.t[0] - (1850 - 0.1 + BTJD)) < 1e-9 && all.t.every((x, i) => !i || x >= all.t[i - 1]));
const csv = tessWindowsCsv(p), lc = parseLightCurve(csv, 'Test-1 b', { time: 'auto', flux: 'auto' });
check('the CSV is read by the analyzer\'s light-curve reader: BJD_TDB times, flux, errors', lc.t.length === 50 && Math.abs(lc.t[0] + (lc.tRef || 0) - good.t[0]) < 1e-6 && Math.abs(lc.e[0] - 0.001) < 1e-12, `${lc.t.length} points, tRef ${lc.tRef}`);

// ---- fetching: the first mirror fails, the second answers; a planet not measured is null ----
const files = { 'b/index.json': index, ['b/' + e.file]: gz };
const get = async (url, as) => { if (url.startsWith('a/')) throw new Error('HTTP 503'); const x = files[url]; if (!x) throw new Error('HTTP 404'); return as === 'json' ? x : x; };
const got = await fetchTessProduct(['Test-1 b'], get, ['a/', 'b/']), none = await fetchTessProduct('Other-9 b', get, ['a/', 'b/']);
let down = ''; try { await fetchTessProduct('Test-1 b', get, ['a/']); } catch (err) { down = err.message; }
check('fetch: the next mirror when one fails; null for a planet the survey has not measured; a clear error when none answers', got && got.url === 'b/' + e.file && got.product.planet === 'Test-1 b' && none === null && /could not be read/.test(down));
rmSync(dir, { recursive: true, force: true });

// ---- the published copy, as a page fetches it ----
if (process.env.ESL_LIVE) {
  const live = async (url, as) => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return as === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer()); };
  try {
    const r = await fetch(TESS_PRODUCT_BASES[0] + 'index.json'), ixl = readTessIndex(await r.json());
    const w12 = await fetchTessProduct('WASP-12 b', live);
    check('live: the data repository serves the index and a product, with CORS for any page, and the checksum holds', r.headers.get('access-control-allow-origin') === '*' && ixl.planets().length > 0 && w12 && w12.product.times.length > 100,
      `${ixl.planets().length} planets in the index of ${ixl.built}; WASP-12 b ${w12 && w12.product.times.length} times`);
  } catch (err) { check('live: the data repository serves the products', false, err.message); }
}
process.exit(ok ? 0 : 1);
