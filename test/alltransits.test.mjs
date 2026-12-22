// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// transitMap (src/core/alltransits.js) on synthetic windows whose answer is known: a box transit on a sloping baseline.
import { transitMap } from '../src/core/alltransits.js';
let ok = true; const check = (n, c, d = '') => { ok = ok && !!c; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${d !== '' ? `  (${d})` : ''}`); };
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
const T0 = 2459000.25, PER = 3.1, T14 = 3 / 24, HALF = 6 / 24;
/** A part of n transits: depth, noise per point, O − C (days) of epoch E, `bad` times, slope of the baseline. */
const part = (mission, e0, n, { depth = 0.01, sigma = 1e-6, oc = () => 0, bad = () => false, slope = 0.004, cut = () => false } = {}) => {
  const windows = [], times = [];
  for (let i = 0; i < n; i++) { const E = e0 + i, tc = T0 - 2457000 + E * PER + oc(E), c = T0 - 2457000 + E * PER, t = [], f = [], e = [];
    for (let x = -HALF; x <= HALF; x += 2 / 1440) { if (cut(E) && x > 0) continue; const s = c + x; t.push(s); f.push((1.02 + slope * x) * (Math.abs(s - tc) < T14 / 2 ? 1 - depth : 1) + sigma * gauss()); e.push(sigma); }
    windows.push({ epoch: i, sector: i + 1, t, f, e }); times.push({ epoch: i, sector: i + 1, bjd_tdb: tc + 2457000, bad: bad(E) ? ['low signal'] : [] }); }
  return { mission, line: { t0: T0, per: PER }, windows, times, shifts: null, depth_ppm: depth * 1e6 };
};
const col = (M, r, h) => r.f[Math.floor((h + M.half_hours) / (2 * M.half_hours / M.columns))];
{ const M = transitMap([part('Kepler', 0, 30), part('TESS', 400, 12)], { t14_h: 3 });
  check('a row per transit, both missions, in order of time', M.rows.length === 42 && M.transits.Kepler === 30 && M.transits.TESS === 12 && M.rows.every((r, i) => !i || r.t > M.rows[i - 1].t) && M.rows[29].m === 'Kepler' && M.rows[30].m === 'TESS');
  check('the depth in the transit and nothing outside it, with level and slope of the baseline out', M.rows.every((r) => Math.abs(col(M, r, 0) + 10000) < 15 && Math.abs(col(M, r, -4)) < 15 && Math.abs(col(M, r, 4)) < 15), `${col(M, M.rows[0], 0)}, ${col(M, M.rows[0], 4)} ppm`);
  check('orbit numbers count from the line', M.rows[0].e === 0 && M.rows[30].e === 400); }
{ const oc = (E) => (40 / 1440) * Math.sin(E / 4), M = transitMap([part('TESS', 0, 30, { oc })], { t14_h: 3 });
  // the middle of the dark band of each row, against the injected O − C: good to the 2 min between points
  const dx = 2 * M.half_hours / M.columns, mid = (r) => { let a = 0, b = 0; r.f.forEach((v, i) => { a += v * (-M.half_hours + (i + 0.5) * dx); b += v; }); return 60 * a / b; };
  const worst = Math.max(...M.rows.map((r) => Math.abs(mid(r) - 1440 * oc(r.e))));
  check('timing variations show as a shift of the band', M.align === 'line' && worst < 2, `largest difference ${worst.toFixed(2)} min of 40`);
  check('the measured O − C is kept', M.rows.every((r) => Math.abs(r.oc - 1440 * oc(r.e)) < 0.01)); }
{ const oc = (E) => (4 / 24) * Math.sin(E / 6), M = transitMap([part('TESS', 0, 30, { oc, bad: (E) => E === 10 })], { t14_h: 3 });
  check('variations as large as the window: rows are centred on their own times, an untimed one between its neighbours', M.align === 'measured' && M.rows.every((r) => col(M, r, 0) < -9900) && M.rows[10].oc === null); }
{ const M = transitMap([part('Kepler', 0, 600, { depth: 1e-4, sigma: 6e-4 })], { t14_h: 3 }), k = M.per_row.Kepler, inn = [], out = [];
  for (const r of M.rows) r.f.forEach((v, i) => { const h = Math.abs(-6 + (i + 0.5) * 0.25); if (h < 1.3) inn.push(v); else if (h > 1.8) out.push(v); });
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, d = mean(out) - mean(inn), sd = Math.sqrt(mean(out.map((v) => v * v)));
  // white noise: 7.5 points of 600 ppm to a bin, k transits to a row
  const want = 600 / Math.sqrt(7.5 * k);
  check('a transit under the noise: neighbours are averaged until the bins are quieter than half the depth', k > 1 && want <= 55, `${k} transits a row, ${want.toFixed(0)} ppm a bin`);
  check('the scatter of the averaged bins is the one white noise gives', Math.abs(sd / want - 1) < 0.1, `${sd.toFixed(1)} against ${want.toFixed(1)} ppm`);
  const er = want * Math.sqrt(1 / inn.length + 1 / out.length);
  check('the mean depth survives, to three of its errors', Math.abs(d - 100) < 3 * er, `${d.toFixed(1)} ± ${er.toFixed(1)}, true 100 ppm`);
  check('every transit is in a row', M.rows.reduce((a, r) => a + r.n, 0) === 600); }
{ const M = transitMap([part('TESS', 0, 5, { cut: (E) => E === 2 })], { t14_h: 3 });
  check('hours without data are empty, not zero', M.rows[2].f.slice(26).every((v) => v === null) && M.rows[1].f.every((v) => v !== null)); }
{ // 30 min an orbit: the untimed transits at the end lie up to 90 min past the last timed one, inside their windows
  const oc = (E) => ((E - 3) * 30) / 1440, M = transitMap([part('Kepler', 0, 12, { oc, bad: (E) => E > 8 })], { t14_h: 3 }), last = M.rows.slice(-3);
  check('untimed transits past the last timed one follow the trend', M.align === 'measured' && !M.apart && last.every((r) => r.oc === null && col(M, r, 1.2) < -9900 && col(M, r, -1.2) < -9900), last.map((r) => `${col(M, r, -1.2)} ${col(M, r, 1.2)}`).join(', ')); }
{ // a second mission with nothing timed, its windows cut on an ephemeris 20 h off the shared line
  const off = 20 / 24, W = part('TESS', 100, 6, { bad: () => true }); W.windows = W.windows.map((w) => ({ ...w, t: w.t.map((x) => x + off) })); W.expect = { t0: W.line.t0 + off, per: W.line.per };
  const M = transitMap([part('Kepler', 0, 12), W], { t14_h: 3 }), t = M.rows.filter((r) => r.m === 'TESS');
  check('a mission without a timed transit is laid on the ephemeris its windows were cut on', M.apart === true && t.length === 6 && t.every((r) => col(M, r, 0) < -9900 && r.f.every((v) => v !== null)), `${t.length} rows`); }
{ const p = part('TESS', 0, 5); p.windows[2].f = p.windows[2].f.map(() => NaN); const M = transitMap([p], { t14_h: 3 });
  check('a transit without any data is no row', M.rows.length === 4); }
check('no data: null', transitMap([], { t14_h: 3 }) === null && transitMap([null], { t14_h: 3 }) === null);
console.log(ok ? '\nall passed' : '\nFAILED'); process.exit(ok ? 0 : 1);
