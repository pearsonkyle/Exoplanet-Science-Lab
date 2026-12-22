// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL TESS survey's products as the data repository keeps them (tools/tess/pack_products.mjs) and as the site,
// MCP and Python read them (src/core/tessproducts.js). A synthetic product is packed and read back: the checksum, the
// windows of bad transits, the CSV through the analyzer's own light-curve reader, a mirror that fails. With
// ESL_LIVE=1 the published index is fetched from raw.githubusercontent.com as a page would.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readTessIndex, readTessProduct, tessWindows, tessWindowsCsv, tessProductFile, planetFile, fetchTessProduct, sha256Hex, BTJD, TESS_PRODUCT_BASES, transitSnr, productOddEven } from '../src/core/tessproducts.js';
import { transitModel } from '../src/core/transit.js';
import { flagTimes } from '../src/core/tesstimes.js';
import { rng } from '../src/core/lcprep.js';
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
check('file names: the tools\' own keep the dot of a candidate, the published ones do not; a name is trimmed', planetFile('TOI-216.01') === 'TOI-216.01.json' && planetFile(' WASP-12 b') === 'WASP-12_b.json' && planetFile('TOI-2169 A b') === 'TOI-2169_A_b.json' && tessProductFile('TOI-216.01') === 'TOI-216_01.json.gz', `${planetFile('TOI-216.01')}, ${tessProductFile('TOI-216.01')}`);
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
// ---- quality of the survey's times: the 3σ detection cut ----
{
  // Δχ² 36 is 6σ against the raw errors; with a reduced χ² of 2 and β 1.5 it is 6 / (√2 × 1.5) = 2.8σ
  check('transitSnr: √Δχ² with the errors scaled as the time\'s (√χ²r, β); a reduced χ² under one is not used to sharpen it', Math.abs(transitSnr({ dchi2: 36, chi2r: 2, beta: 1.5 }) - 6 / (Math.SQRT2 * 1.5)) < 1e-12 && transitSnr({ dchi2: 36, chi2r: 0.8, beta: 1 }) === 6,
    `${transitSnr({ dchi2: 36, chi2r: 2, beta: 1.5 }).toFixed(2)}σ`);
  const rows = [36, 36, 36, 36, 36].map((d, i) => ({ epoch: i, tc: 10 + 2 * i, e: 0.001, coverage: 1, before: 100, after: 100, overlaps: [], dchi2: d, chi2r: i === 2 ? 2 : 1, beta: i === 2 ? 1.5 : 1, edge: false, exptime: 120 / 86400 }));
  flagTimes(rows, { t14: 0.1, cadence: 120 / 86400 });
  check('flagTimes: a time whose transit is detected under 3σ once the errors are scaled is left out (\'detection under 3σ\'); the others stay', rows[2].bad.join() === 'detection under 3σ' && rows.filter((r) => !r.bad.length).length === 4, rows.map((r) => r.bad.join() || 'good').join(', '));
}

// ---- the odd/even test of a product ----
{
  // a planet of 1% depth on a 2-d orbit, 40 windows of 2-min data, 1000 ppm noise; the even eclipses scaled by `k`,
  // the odd ones shifted by `shift` days
  const shape = { rprs: 0.1, ars: 8, inc: 89, ecc: 0, omega: 90, per: 2, ld0: 0.4, ld1: 0.2 };
  const make = (seed, k = 1, shift = 0) => {
    const R = rng(seed), g = () => Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(2 * Math.PI * R()), times = [], windows = [];
    for (let E = 0; E < 40; E++) {
      const tc = 1500 + 2 * E + (E % 2 ? shift : 0), t = []; for (let x = tc - 0.25; x < tc + 0.25; x += 2 / 1440) t.push(x);
      const m = transitModel(t, { ...shape, tmid: tc, ldLaw: 'quadratic', ld: [0.4, 0.2] }, null, { exptime: 120 / 86400, supersample: 1 });
      windows.push({ epoch: E, sector: 1, t, f: t.map((_, i) => 1 - (E % 2 ? 1 : k) * (1 - m[i]) + 1e-3 * g()), e: t.map(() => 1e-3) });
      times.push({ epoch: E, bjd_tdb: tc + BTJD + 2e-4 * g(), err: 2e-4, beta: 1, chi2r: 1, exptime_s: 120, oc_min: ((E % 2 ? shift : 0) + 2e-4 * g()) * 1440, bad: [] });
    }
    return { shape, times, windows };
  };
  const eb = productOddEven(make(1, 0.9)), ecc = productOddEven(make(2, 1, 6 / 1440)), pl = [];
  for (let s = 0; s < 60; s++) { const x = productOddEven(make(100 + s)); pl.push(x); }
  const rms = (v) => Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length), dS = pl.map((x) => x.depth_sigma), tS = pl.map((x) => x.dt_sigma);
  check('product odd/even: even eclipses 10% shallower flagged by depth; odd ones 6 min late flagged by time; planets (60) unit scatter, none flagged',
    eb.flags.some((x) => /depths differ/.test(x)) && ecc.flags.some((x) => /times offset/.test(x)) && Math.abs(rms(dS) - 1) < 0.25 && Math.abs(rms(tS) - 1) < 0.25 && pl.every((x) => !x.flags.length),
    `binary: depths ${eb.depth_sigma.toFixed(1)}σ (odd ${eb.odd.scale.toFixed(3)}, even ${eb.even.scale.toFixed(3)}); eccentric: ${ecc.dt_min.toFixed(1)} min ${ecc.dt_sigma.toFixed(1)}σ; planets rms ${rms(dS).toFixed(2)}, ${rms(tS).toFixed(2)}`);
  const one = make(3); one.times.forEach((x) => { if (x.epoch % 2) x.bad = x.epoch === 1 ? [] : ['low signal']; });
  check('product odd/even: not tested with one good window of a parity (the scatter of one cannot be told)', productOddEven(one) === null);
}
process.exit(ok ? 0 : 1);
