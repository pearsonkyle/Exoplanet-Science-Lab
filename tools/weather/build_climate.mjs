// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The climate of each observatory of the planner, from the hourly records of tools/weather/fetch_climate.mjs
// (data-src/climate/<source>/<site>/<year>.json), with src/core/skyclimate.js: each night's cloud (Sun below −12°),
// folded by week and month of the year, per source; the two sources' agreement night by night. Writes
// public/climate/<site id>.json (read by the observatory pages, src/observatory/climate.js, and the planner) and
// public/climate/index.json (one line per site, the clearest and cloudiest months, and the sources' agreement).
// Method and limits: docs/guide/weather.md.
//
//   node tools/weather/build_climate.mjs [--only id,id]
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as C from '../../src/core/skyclimate.js';
import { noonBefore } from '../../src/core/observability.js';

const args = process.argv.slice(2), opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const only = opt('--only') ? new Set(opt('--only').split(',')) : null;
const sites = JSON.parse(readFileSync('public/observatories/sites.json', 'utf8')).sites.filter((s) => !only || only.has(s.id));
const SRC = 'data-src/climate', OUT = 'public/climate';
export const SOURCES = {
  power: { label: 'NASA POWER, CERES SYN1deg cloud amount (satellite observations, 1°)', short: 'CERES (NASA POWER)', credit: 'NASA Langley Research Center POWER Project, CERES SYN1deg; public domain' },
  era5: { label: 'ECMWF ERA5 reanalysis total cloud cover (0.25°, at the site\'s elevation) through Open-Meteo', short: 'ERA5 (Open-Meteo)', credit: 'Copernicus Climate Change Service ERA5 (Hersbach et al. 2020) via Open-Meteo.com, CC BY 4.0' },
};
const r1 = (x) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10), r3 = (x) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const packStats = (S) => ({ n: S.n, mean: r1(S.mean), q25: r1(S.q25), median: r1(S.median), q75: r1(S.q75), clear: r3(S.clear), usable: r3(S.usable), rainy: r3(S.rainy), rh: r1(S.rh) });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function readSource(src, s) {
  const dir = join(SRC, src, s.id);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => /^\d{4}\.json$/.test(f)).sort();
  if (!files.length) return null;
  const recs = files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
  const rec = C.joinRecords(recs);
  let cloudIs = 'total';
  if (src === 'era5' && s.elev >= C.SUMMIT) {                                // a summit: the cloud of the mid and high layers
    const up = join(SRC, 'era5up', s.id), have = recs.every((r) => existsSync(join(up, `${r.year}.json`)));
    if (!have) return { missing: `era5up for ${s.id}` };
    const U = C.joinRecords(recs.map((r) => { const u = JSON.parse(readFileSync(join(up, `${r.year}.json`), 'utf8')); return { t0: u.t0, cloud: u.mid.map((m, i) => C.midHigh(m, u.high[i])), rh: null, rain: null }; }));
    if (U.t0 !== rec.t0 || U.cloud.length !== rec.cloud.length) throw new Error(`era5up and era5 of ${s.id} cover different hours`);
    rec.cloud = U.cloud; cloudIs = 'mid and high layers (the summit is above the low layer)';
  }
  return { years: recs.map((r) => r.year), grid: recs[0].grid, rec, cloudIs };
}

const index = [];
mkdirSync(OUT, { recursive: true });
for (const s of sites) {
  const out = { v: 1, site: s.id, name: s.name, lat: s.lat, lon: s.lon, elev: s.elev, sunLimit: C.SUN_LIMIT, clearBelow: C.CLEAR, usableBelow: C.USABLE, sources: {} };
  const nights = {};
  for (const src of Object.keys(SOURCES)) {
    const R = readSource(src, s); if (!R) continue;
    if (R.missing) { console.log(`${s.name}: no ${R.missing} yet, ${src} left out`); continue; }
    const N = C.nightsOf(R.rec, s), F = C.fold(N);
    nights[src] = N;
    const first = noonBefore(R.rec.t0 / 86400 + 2440587.5, s.lon), days = Math.round(noonBefore(R.rec.t0 / 86400 + 2440587.5 + R.rec.cloud.length / 24, s.lon) - first);
    const d = C.calendarDay(first);
    out.sources[src] = { ...SOURCES[src], cloudIs: R.cloudIs, years: [R.years[0], R.years[R.years.length - 1]], nYears: R.years.length, grid: R.grid, nights: N.filter((x) => Number.isFinite(x.cloud)).length,
      weeks: F.weeks.map(packStats), months: F.months.map(packStats), all: packStats(C.stats(N)),
      first: `${d.year}-${String(d.month).padStart(2, '0')}-${String(new Date((first - 2440587.5) * 864e5).getUTCDate()).padStart(2, '0')}`, firstJd: first, daily: C.dailyCloud(N, first, days) };
  }
  const have = Object.keys(out.sources);
  if (!have.length) continue;
  if (nights.power && nights.era5) {                                         // night by night, the same evenings
    const byE = new Map(nights.era5.map((x) => [Math.round(x.evening), x.cloud]));
    const pairs = nights.power.map((x) => [x.cloud, byE.get(Math.round(x.evening))]);
    const A = C.agreement(pairs.map((p) => p[0]), pairs.map((p) => p[1])), M = C.agreement(out.sources.power.months.map((m) => m.mean), out.sources.era5.months.map((m) => m.mean));
    const both = pairs.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b)), same = both.filter(([a, b]) => (a < C.CLEAR) === (b < C.CLEAR)).length;
    out.agreement = { nights: A.n, r: r3(A.r), bias: r1(A.bias), monthsR: r3(M.r), sameClear: r3(same / both.length), note: 'power − era5: Pearson r and mean difference of the nightly cloud (percent), r of the monthly means, fraction of nights both call clear or both not clear' };
  }
  out.primary = out.sources.era5 ? 'era5' : 'power';                         // ERA5: 0.25° and its layers see a summit; CERES's 1° column does not
  const P = out.sources[out.primary], order = P.months.map((m, i) => [i, m.clear]).filter(([, c]) => c !== null).sort((a, b) => b[1] - a[1]);
  out.clearest = order.slice(0, 3).map(([i]) => i); out.cloudiest = order.slice(-3).reverse().map(([i]) => i);
  writeFileSync(join(OUT, `${s.id}.json`), JSON.stringify(out));
  index.push({ id: s.id, name: s.name, primary: out.primary, clear: P.all.clear, mean: P.all.mean, clearest: out.clearest, cloudiest: out.cloudiest, agreement: out.agreement || null, sources: have.map((k) => [k, out.sources[k].nYears]) });
  console.log(`${s.name}: ${have.map((k) => `${k} ${out.sources[k].nYears} y, ${out.sources[k].nights} nights, clear ${(100 * out.sources[k].all.clear).toFixed(0)}%`).join('; ')}${out.agreement ? `; r ${out.agreement.r}, bias ${out.agreement.bias}, months r ${out.agreement.monthsR}, same ${(100 * out.agreement.sameClear).toFixed(0)}%` : ''}; clearest ${out.clearest.map((i) => MONTHS[i].slice(0, 3)).join(' ')}, cloudiest ${out.cloudiest.map((i) => MONTHS[i].slice(0, 3)).join(' ')}`);
}
writeFileSync(join(OUT, 'index.json'), JSON.stringify({ v: 1, date: new Date().toISOString().slice(0, 10), about: 'The cloud climate of the planner\'s observatories (tools/weather/build_climate.mjs, src/core/skyclimate.js): per site the fraction of clear nights, the clearest and cloudiest months (0 = January) and the agreement of the two sources.', sources: SOURCES, sites: index }));
console.log(`climate: ${index.length} sites in ${OUT}/`);
