// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Ten years of hourly cloud, humidity and rain at every observatory of the planner, for the climate of each site
// (tools/weather/build_climate.mjs, src/core/skyclimate.js). Two independent records, neither from raw satellite frames:
//   era5    ECMWF's ERA5 reanalysis (0.25°, hourly) through Open-Meteo's historical API, at the site's elevation:
//           total and low cloud cover (low: below about 2 km over the model's ground, under a summit that stands
//           above the cloud deck), relative humidity at 2 m, precipitation. CC BY 4.0 (Copernicus / Open-Meteo).
//   era5up  ERA5's mid and high cloud cover, for sites at or above SUMMIT m (src/core/skyclimate.js) only: the
//           cloud above a summit over the cloud deck, which the low layer would hide when it is overcast.
//   power   NASA POWER's hourly cloud amount (CERES SYN1deg, 1°: geostationary and MODIS imagers, processed by
//           NASA Langley) and humidity. Public domain.
// One file per site, source and year in data-src/climate/<source>/<site id>/<year>.json (resumable: files that
// exist are kept). Requests are paced to stay inside Open-Meteo's free limits (5,000 weighted calls an hour).
// The files go to the data repository as a release asset (tools/data/sources.json, id "climate").
//
//   node tools/weather/fetch_climate.mjs [era5|era5up|power|all] [--years 2016-2025] [--only id,id] [--shard k/n]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fetchRetry } from '../../src/core/retry.js';
import { SUMMIT } from '../../src/core/skyclimate.js';

const args = process.argv.slice(2), which = ['era5', 'era5up', 'power'].includes(args[0]) ? [args[0]] : ['era5', 'era5up', 'power'];
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const [y0, y1] = (opt('--years') || '2016-2025').split('-').map(Number), only = opt('--only') ? new Set(opt('--only').split(',')) : null;
const shard = (opt('--shard') || '0/1').split('/').map(Number);              // k/n: every n-th site from the k-th, for parallel runs
const sites = JSON.parse(readFileSync('public/observatories/sites.json', 'utf8')).sites.filter((s, i) => (!only || only.has(s.id)) && i % shard[1] === shard[0]);
const OUT = 'data-src/climate', sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE = { era5: 8000, era5up: 8000, power: 2500 };

const url = {
  era5: (s, y) => `https://archive-api.open-meteo.com/v1/archive?latitude=${s.lat}&longitude=${s.lon}&elevation=${s.elev}&start_date=${y}-01-01&end_date=${y}-12-31&hourly=cloud_cover,cloud_cover_low,relative_humidity_2m,precipitation&timeformat=unixtime&timezone=GMT`,
  era5up: (s, y) => `https://archive-api.open-meteo.com/v1/archive?latitude=${s.lat}&longitude=${s.lon}&elevation=${s.elev}&start_date=${y}-01-01&end_date=${y}-12-31&hourly=cloud_cover_mid,cloud_cover_high&timeformat=unixtime&timezone=GMT`,
  power: (s, y) => `https://power.larc.nasa.gov/api/temporal/hourly/point?parameters=CLOUD_AMT,RH2M&community=RE&longitude=${s.lon}&latitude=${s.lat}&start=${y}0101&end=${y}1231&format=JSON&time-standard=UTC`,
};
/** The answer as { t0 (unix s of the first hour), cloud: [], rh: [], rain: [] | null, grid: { lat, lon, elev } }, one value an hour. */
const read = {
  era5: (j) => ({ t0: j.hourly.time[0], cloud: j.hourly.cloud_cover, low: j.hourly.cloud_cover_low, rh: j.hourly.relative_humidity_2m, rain: j.hourly.precipitation, grid: { lat: j.latitude, lon: j.longitude, elev: j.elevation } }),
  era5up: (j) => ({ t0: j.hourly.time[0], mid: j.hourly.cloud_cover_mid, high: j.hourly.cloud_cover_high, grid: { lat: j.latitude, lon: j.longitude, elev: j.elevation } }),
  power: (j) => {
    const P = j.properties.parameter, keys = Object.keys(P.CLOUD_AMT).sort(), fill = (j.header && j.header.fill_value) ?? -999;
    const v = (k) => keys.map((h) => (P[k][h] === fill ? null : P[k][h]));
    const h = keys[0];
    return { t0: Date.UTC(+h.slice(0, 4), +h.slice(4, 6) - 1, +h.slice(6, 8), +h.slice(8, 10)) / 1000, cloud: v('CLOUD_AMT'), rh: v('RH2M'), rain: null, grid: { lat: j.geometry.coordinates[1], lon: j.geometry.coordinates[0], elev: j.geometry.coordinates[2] } };
  },
};

async function run(src) {
  let n = 0;
  for (const s of sites.filter((x) => src !== 'era5up' || x.elev >= SUMMIT)) for (let y = y0; y <= y1; y++) {
    const dir = join(OUT, src, s.id), f = join(dir, `${y}.json`);
    if (existsSync(f)) continue;
    await sleep(PACE[src]);
    for (let tries = 0; tries < 12; tries++) {                                 // a rate limit (HTTP 429) waits and asks again; anything else is logged and skipped
      try {
        const r = await fetchRetry(url[src](s, y), { headers: { 'User-Agent': 'ExoplanetScienceLab-Climate/1.0 (+https://exoplanet.science/observatory/)' } });
        if (r.status === 429) throw new Error('HTTP 429');
        if (!r.ok) { console.log(`${src} ${s.id} ${y}: HTTP ${r.status}`); break; }
        const d = read[src](await r.json());
        mkdirSync(dir, { recursive: true }); writeFileSync(f, JSON.stringify({ source: src, site: s.id, year: y, ...d }));
        if (++n % 20 === 0) console.log(`${src}: ${n} files (${s.id} ${y})`);
        break;
      } catch (err) {
        if (/429/.test(err.message)) { console.log(`${src} ${s.id} ${y}: rate limit, waiting 10 min`); await sleep(600000); continue; }
        console.log(`${src} ${s.id} ${y}: ${err.message}`); break;
      }
    }
  }
  console.log(`${src}: done, ${n} new files`);
}
await Promise.all(which.map(run));
