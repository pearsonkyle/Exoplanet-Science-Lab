// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The weather of a site (src/plan/weather.js): which satellite sees each of the planner's observatories, the image
// box, the forecast's request (a typed site rounded to 0.01°), and the arithmetic on Open-Meteo's hourly series
// against analytic answers (a linear ramp, a step, gaps). The services themselves answer only online:
// ESL_LIVE=1 also asks each satellite for a site's image and Open-Meteo for a forecast.
import { readFileSync } from 'node:fs';
import * as W from '../src/plan/weather.js';
import * as O from '../src/core/observability.js';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const sites = JSON.parse(readFileSync(new URL('../public/observatories/sites.json', import.meta.url))).sites;

// ---- satellites: every site inside its satellite's useful disk (within 70° of the sub-satellite point)
const SUB = { 'goes-west': -137.2, 'goes-east': -75.2, mtg: 0, 'msg-iodc': 45.5, himawari: 140.7 };
const by = {}, far = [];
for (const s of sites) {
  const sat = W.satelliteFor(s.lon); by[sat.id] = (by[sat.id] || 0) + 1;
  const dl = Math.abs(((s.lon - SUB[sat.id] + 540) % 360) - 180), ang = Math.acos(Math.cos(s.lat * Math.PI / 180) * Math.cos(dl * Math.PI / 180)) * 180 / Math.PI;
  if (ang > 70) far.push(`${s.name} ${ang.toFixed(0)}°`);
}
check('every observatory has a satellite that sees it within 70° of nadir', !far.length, far.join('; ') || Object.entries(by).map(([k, n]) => `${k} ${n}`).join(', '));
check('satellites by longitude: Hawaii GOES-West, Chile GOES-East, La Palma and South Africa MTG, India Meteosat IODC, Japan and Australia Himawari',
  W.satelliteFor(-155.5).id === 'goes-west' && W.satelliteFor(-70.4).id === 'goes-east' && W.satelliteFor(-17.9).id === 'mtg' && W.satelliteFor(20.8).id === 'mtg'
  && W.satelliteFor(78.96).id === 'msg-iodc' && W.satelliteFor(133.5).id === 'himawari' && W.satelliteFor(149.07).id === 'himawari' && W.satelliteFor(-200 + 360).id === 'himawari');
{
  const b = W.boxAround({ lat: 60, lon: 10 }, 6);
  check('image box: 12° of latitude, as wide on the ground (twice the longitude at 60°)', Math.abs(b[2] - b[0] - 12) < 1e-12 && Math.abs((b[3] - b[1]) - 24) < 1e-9, b.map((x) => x.toFixed(2)).join(', '));
  const I = W.satelliteImage({ lat: 19.826, lon: -155.474 });
  check('image request: WMS 1.3.0 GetMap in EPSG:4326 (lat, lon order), with a coastline layer', /VERSION=1\.3\.0/.test(I.image) && /BBOX=13\.826,-161\.852,25\.826,-149\.096/.test(I.image) && /LAYERS=GOES-West_ABI_Band13_Clean_Infrared/.test(I.image) && /Coastlines_15m.*TRANSPARENT=TRUE/.test(I.coast), I.image.split('BBOX=')[1].split('&')[0]);
}
{
  const g = W.satelliteFor(-111.6), h = W.satelliteFor(140), at = (iso) => Date.parse(iso) / 86400000 + 2440587.5;
  check('image time: lag before now on the 10-minute grid; Himawari skips 14:40', W.imageTime(at('2026-12-08T21:17:30Z'), g) === '2026-12-08T20:10:00Z' && W.imageTime(at('2026-12-08T15:45:00Z'), h) === '2026-12-08T14:30:00Z' && W.imageTime(at('2026-12-08T15:55:00Z'), h) === '2026-12-08T14:50:00Z');
}
{
  const at = Date.parse('2026-12-08T21:17:30Z') / 86400000 + 2440587.5, L = W.satelliteLoop({ lat: 31.96, lon: -111.6 }, { now: at, frames: 8, step: 20 });
  check('satellite loop: 8 frames 20 min apart, oldest first, the last the same as the single image', L.length === 8 && L.every((f, i) => !i || Date.parse(f.time) - Date.parse(L[i - 1].time) === 20 * 60000) && L[7].time === W.imageTime(at, W.satelliteFor(-111.6)) && /TIME=2026-12-08T17:50:00Z/.test(L[0].image), `${L[0].time} … ${L[7].time}`);
  check('viewers: NOAA for GOES, RAMMB SLIDER for Meteosat and Himawari (no EUMETView link)', /star\.nesdis/.test(W.satelliteFor(-111).viewer) && /sat=meteosat-0deg/.test(W.satelliteFor(0).viewer) && /sat=meteosat-9/.test(W.satelliteFor(78).viewer) && /sat=himawari/.test(W.satelliteFor(140).viewer) && !sites.some((x) => W.weatherLinks(x).some((l) => /EUMETView/.test(l.label))));
}
check('forecast request: the current conditions; past days only when asked, at most 92', /current=temperature_2m,.*cloud_cover/.test(W.forecastUrl({ lat: 0, lon: 0 })) && !/past_days/.test(W.forecastUrl({ lat: 0, lon: 0 })) && /past_days=31&/.test(W.forecastUrl({ lat: 0, lon: 0 }, { past: 31 })) && /past_days=92&/.test(W.forecastUrl({ lat: 0, lon: 0 }, { past: 400 })));
check('forecast request: position to 0.01°, the elevation, UTC unix times', /latitude=31\.96&longitude=-111\.6&elevation=2120/.test(W.forecastUrl({ lat: 31.963331, lon: -111.599, elev: 2120.4 })) && /timezone=GMT&timeformat=unixtime/.test(W.forecastUrl({ lat: 0, lon: 0 })));

// ---- the arithmetic, on a series with an analytic answer
const t0 = Date.UTC(2026, 11, 8, 0) / 1000, hours = 72;
const json = (f) => ({ elevation: 100, current: { time: t0 + 1800, temperature_2m: 5, relative_humidity_2m: 40, cloud_cover: 12, wind_direction_10m: 270 }, hourly: { time: Array.from({ length: hours }, (_, k) => t0 + 3600 * k), ...Object.fromEntries(W.FORECAST_FIELDS.map((k) => [k, Array.from({ length: hours }, (_, i) => f(i, k))])) } });
const ramp = W.readForecast(json((i) => i));                              // value = hours since t0
const jd0 = t0 / 86400 + 2440587.5;
check('current conditions read: time, values, missing ones null', Math.abs(ramp.current.t - (jd0 + 1 / 48)) < 1e-9 && ramp.current.temp === 5 && ramp.current.cloud === 12 && ramp.current.gust === null && W.readForecast({ hourly: { time: [] } }).current === null);
check('value between the hours: linear', Math.abs(W.valueAt(ramp, 'cloud', jd0 + 5.25 / 24) - 5.25) < 1e-6 && W.valueAt(ramp, 'cloud', jd0 - 0.01) === null && W.valueAt(ramp, 'cloud', jd0 + 72 / 24) === null);
check('mean over an interval of a ramp = its midpoint; max = its end', Math.abs(W.over(ramp, 'cloud', jd0 + 2 / 24, jd0 + 10 / 24) - 6) < 1e-9 && Math.abs(W.over(ramp, 'rh', jd0 + 2 / 24, jd0 + 10 / 24, 'max') - 10) < 1e-9);
{
  const F = W.readForecast(json((i, k) => ({ cloud_cover: 90, cloud_cover_low: 90, cloud_cover_mid: 30, cloud_cover_high: 40 }[k] ?? 50)));
  const S = W.summitView(F, { elev: 2396 }), L = W.summitView(F, { elev: 1500 });
  check('a summit (2000 m or more) sees the mid and high layers: 1 − 0.7 × 0.6 = 58%, the total kept; a lower site unchanged', Math.abs(S.cloud[5] - 58) < 1e-9 && S.total[5] === 90 && S.summit && L === F && L.cloud[5] === 90);
}
const gap = W.readForecast(json((i) => (i === 30 ? null : 50)));
check('an interval over a missing hour has no value; one beside it does', W.over(gap, 'cloud', jd0 + 29.5 / 24, jd0 + 30.5 / 24) === null && W.over(gap, 'cloud', jd0 + 20 / 24, jd0 + 25 / 24) === 50);
{
  const site = { lat: 31.96333, lon: -111.6, elev: 2120 }, dark = O.darkIntervals(jd0 - 1, jd0 + 4, site, -18), N = W.nights(W.readForecast(json((i) => (i < 36 ? 0 : 100))), dark);
  const inside = dark.filter(([s, e]) => e > jd0 && s < jd0 + 71 / 24);
  check('nights: one per dark interval the forecast reaches, clear then overcast', N.length === inside.length && N[0].cloud === 0 && N[N.length - 1].cloud === 100 && N.every((n) => n.hours.length >= 1), N.map((n) => `${n.cloud.toFixed(0)}% over ${((n.end - n.start) * 24).toFixed(1)} h (${n.hours.length} hours)`).join(', '));
  check('sky words', W.skyWord(5) === 'clear' && W.skyWord(45) === 'partly cloudy' && W.skyWord(95) === 'overcast' && W.skyWord(null) === '');
}
// ---- links by region
const names = (s) => W.weatherLinks(s).map((l) => l.label);
check('Clear Sky Charts and the NWS for Kitt Peak; neither for Paranal; 7Timer! everywhere', names({ lat: 31.96, lon: -111.6 }).includes('Clear Sky Charts near this site') && names({ lat: 31.96, lon: -111.6 }).includes('NWS point forecast')
  && !names({ lat: -24.6, lon: -70.4 }).some((n) => /Clear Sky|NWS/.test(n)) && sites.every((s) => names(s).includes('7Timer! ASTRO')));

if (process.env.ESL_LIVE) {
  for (const id of ['keck', 'kpno', 'lapalma', 'iao', 'sso']) {
    const s = sites.find((x) => x.id === id) || sites.find((x) => W.satelliteFor(x.lon).id === { iao: 'msg-iodc' }[id]); if (!s) continue;
    const I = W.satelliteImage(s, { size: 120 }), r = await fetch(I.image), n = (await r.clone().arrayBuffer()).byteLength;
    check(`live: ${I.sat.id} answers for ${s.name}`, r.ok && /image\/png/.test(r.headers.get('content-type') || '') && n > 2000, `${r.status} ${n} bytes at ${I.time} (a blank image is under 1 kB)`);
  }
  const f = W.readForecast(await (await fetch(W.forecastUrl(sites[0]))).json());
  check('live: Open-Meteo answers with 8 days of hours', f.t.length >= 190 && f.cloud.some((x) => Number.isFinite(x)), `${f.t.length} hours`);
}
console.log(ok ? '\nall ok' : '\nFAILURES'); process.exit(ok ? 0 : 1);
