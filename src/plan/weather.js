// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Weather for an observing site, from free services a browser may call directly (checked 2026-12-08; each answers
// with Access-Control-Allow-Origin: * or is shown as an image, which needs none):
//   satellite   the latest infrared image (clouds by day and by night) centred on the site, from the geostationary
//               satellite that sees it best: GOES-West, GOES-East and Himawari through NASA GIBS (the GOES imagery
//               the NHC satellite page shows, as a WMS for any area), Meteosat (MTG 0°, MSG Indian Ocean) through
//               EUMETSAT's EUMETView WMS (fees and access constraints "none" in its capabilities). Coastlines from GIBS.
//               The page loops the last frames itself (satelliteLoop); longer loops link to NOAA's GOES viewer or
//               CIRA's RAMMB SLIDER (Meteosat, Himawari), easier than EUMETView.
//   forecast    Open-Meteo's hourly forecast (cloud cover low, mid, high and total, humidity, dew point, wind, chance of
//               rain), free for non-commercial use under CC BY 4.0, under 10,000 calls a day per address.
//   seeing      7Timer!'s ASTRO chart (cloud, seeing, transparency, 3 days), as its own PNG.
//   charts      the Clear Sky Chart of the site (North America: public/observatories/csc.json, matched within 15 km
//               by tools/weather/build_csc.mjs), shown as its own snippet gives it (image linked to its page), the
//               only way cleardarksky.com allows on non-commercial pages.
//   links       Clear Sky Charts near any point (its finder), the NWS point forecast (USA), the satellite viewers.
// No DOM here (src/plan/weatherpanel.js draws it); test/weather.test.mjs. Times are UTC Julian dates, as in
// src/core/observability.js. A site typed by hand is rounded to 0.01° (1 km) before it is sent anywhere.

import { SUMMIT, midHigh } from '../core/skyclimate.js';

const fin = Number.isFinite;
const r2 = (x) => Math.round(x * 100) / 100;

/** Which satellite sees longitude lon best: { id, name, credit, wms, layer, lag (minutes the services need to publish an image), viewer }. */
export function satelliteFor(lon) {
  const L = ((lon + 540) % 360) - 180;
  const gibs = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi', eum = 'https://view.eumetsat.int/geoserver/wms';
  if (L < -105 && L >= -170) return { id: 'goes-west', name: 'GOES-West (GOES-18), ABI band 13, 10.3 µm', credit: 'NOAA GOES-West via NASA GIBS', wms: gibs, lag: 60, layer: 'GOES-West_ABI_Band13_Clean_Infrared', viewer: 'https://www.star.nesdis.noaa.gov/GOES/index.php' };
  if (L >= -105 && L < -30) return { id: 'goes-east', name: 'GOES-East (GOES-19), ABI band 13, 10.3 µm', credit: 'NOAA GOES-East via NASA GIBS', wms: gibs, lag: 60, layer: 'GOES-East_ABI_Band13_Clean_Infrared', viewer: 'https://www.star.nesdis.noaa.gov/GOES/index.php' };
  if (L >= -30 && L < 45) return { id: 'mtg', name: 'Meteosat Third Generation (0°), FCI 10.5 µm', credit: '© EUMETSAT (EUMETView)', wms: eum, lag: 30, layer: 'mtg_fd:ir105_hrfi', viewer: 'https://slider.cira.colostate.edu/?sat=meteosat-0deg&sec=full_disk' };
  if (L >= 45 && L < 95) return { id: 'msg-iodc', name: 'Meteosat (Indian Ocean, 45.5° E), SEVIRI 10.8 µm', credit: '© EUMETSAT (EUMETView)', wms: eum, lag: 30, layer: 'msg_iodc:ir108', viewer: 'https://slider.cira.colostate.edu/?sat=meteosat-9&sec=full_disk' };
  return { id: 'himawari', name: 'Himawari-9, AHI band 13, 10.4 µm', credit: 'JMA Himawari via NASA GIBS', wms: gibs, lag: 60, layer: 'Himawari_AHI_Band13_Clean_Infrared', viewer: 'https://slider.cira.colostate.edu/?sat=himawari&sec=full_disk' };
}

/** The box of an image `half` degrees of latitude either side of the site, as wide on the ground as it is tall: [south, west, north, east]. */
export function boxAround(site, half = 6) {
  const dLon = Math.min(60, half / Math.max(0.2, Math.cos(site.lat * Math.PI / 180)));
  return [Math.max(-89, site.lat - half), site.lon - dLon, Math.min(89, site.lat + half), site.lon + dLon];
}

const getMap = (wms, layer, box, size, transparent, time) => `${wms}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=${encodeURIComponent(layer)}&STYLES=&CRS=EPSG:4326&BBOX=${box.map((x) => x.toFixed(3)).join(',')}&WIDTH=${size}&HEIGHT=${size}&FORMAT=image/png${transparent ? '&TRANSPARENT=TRUE' : ''}${time ? `&TIME=${time}` : ''}`;

/**
 * The time of the image to ask for, as ISO text: `lag` minutes before nowJd, on the 10-minute grid both services use.
 * Asking for a time, not the service's default, names the image's time and avoids GIBS's newest time, which is
 * sometimes listed before its picture exists (a blank image, seen for Himawari on 2026-12-08). Himawari skips the
 * slots at 02:40 and 14:40 UTC (its housekeeping): the one before is used.
 */
export function imageTime(nowJd, sat) {
  let m = Math.floor(((nowJd - 2440587.5) * 1440 - sat.lag) / 10) * 10;
  const d = new Date(m * 60000);
  if (sat.id === 'himawari' && d.getUTCMinutes() === 40 && (d.getUTCHours() === 2 || d.getUTCHours() === 14)) m -= 10;
  return new Date(m * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
}

/** A recent satellite image around a site: { sat, time, image, coast, box } (URLs of the image and of a transparent coastline layer, both size × size px). */
export function satelliteImage(site, { size = 480, half = 6, now = Date.now() / 86400000 + 2440587.5 } = {}) {
  const sat = satelliteFor(site.lon), box = boxAround(site, half), time = imageTime(now, sat);
  return { sat, box, time, image: getMap(sat.wms, sat.layer, box, size, false, time), coast: getMap('https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi', 'Coastlines_15m', box, size, true) };
}

/** A loop of `frames` images `step` minutes apart, oldest first, ending at the latest: [{ time, image }] (same box and size as satelliteImage). */
export function satelliteLoop(site, { frames = 8, step = 20, size = 480, half = 6, now = Date.now() / 86400000 + 2440587.5 } = {}) {
  const sat = satelliteFor(site.lon), box = boxAround(site, half), out = [];
  for (let k = frames - 1; k >= 0; k--) { const time = imageTime(now - k * step / 1440, sat); if (!out.some((f) => f.time === time)) out.push({ time, image: getMap(sat.wms, sat.layer, box, size, false, time) }); }
  return out;
}

/** Open-Meteo's hourly forecast for a site, 8 days, UTC. */
export const FORECAST_FIELDS = ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'relative_humidity_2m', 'dew_point_2m', 'temperature_2m', 'wind_speed_10m', 'wind_gusts_10m', 'precipitation_probability'];
/** The conditions now (Open-Meteo's `current`, its model's latest 15-minute values). */
export const CURRENT_FIELDS = ['temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'cloud_cover', 'cloud_cover_mid', 'cloud_cover_high', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'surface_pressure', 'precipitation'];
/** past: days before today included (for the recent nights beside the climate), 0 to 92. */
export function forecastUrl(site, { past = 0 } = {}) {
  return `https://api.open-meteo.com/v1/forecast?latitude=${r2(site.lat)}&longitude=${r2(site.lon)}${fin(site.elev) ? `&elevation=${Math.round(site.elev)}` : ''}&current=${CURRENT_FIELDS.join(',')}&hourly=${FORECAST_FIELDS.join(',')}${past > 0 ? `&past_days=${Math.min(92, Math.round(past))}` : ''}&forecast_days=8&timezone=GMT&timeformat=unixtime&wind_speed_unit=ms`;
}

/** The forecast as series on UTC Julian dates: { t: [jd], cloud, low, mid, high, rh, dew, temp, wind, gust, pop, elevation, model } (null where missing). */
export function readForecast(json) {
  const h = json && json.hourly;
  if (!h || !Array.isArray(h.time)) throw new Error('the forecast has no hourly series');
  const col = (k) => h[k] || h.time.map(() => null);
  return { t: h.time.map((s) => s / 86400 + 2440587.5), cloud: col('cloud_cover'), low: col('cloud_cover_low'), mid: col('cloud_cover_mid'), high: col('cloud_cover_high'),
    rh: col('relative_humidity_2m'), dew: col('dew_point_2m'), temp: col('temperature_2m'), wind: col('wind_speed_10m'), gust: col('wind_gusts_10m'), pop: col('precipitation_probability'),
    elevation: json.elevation, units: json.hourly_units || {}, current: readCurrent(json.current) };
}
/** The current conditions: { t (JD), temp, rh, dew, cloud, wind, gust, dir, pressure, rain } or null. */
function readCurrent(c) {
  if (!c || !fin(c.time)) return null;
  const v = (k) => (fin(c[k]) ? c[k] : null);
  return { t: c.time / 86400 + 2440587.5, temp: v('temperature_2m'), rh: v('relative_humidity_2m'), dew: v('dew_point_2m'), cloud: v('cloud_cover'), mid: v('cloud_cover_mid'), high: v('cloud_cover_high'), wind: v('wind_speed_10m'), gust: v('wind_gusts_10m'), dir: v('wind_direction_10m'), pressure: v('surface_pressure'), rain: v('precipitation') };
}

/**
 * The forecast as a summit sees it: at a site at or above SUMMIT m (src/core/skyclimate.js) the cloud is that of the
 * mid and high layers (midHigh), since the low layer, the sea of clouds, lies mostly below the telescope; the total
 * is kept as `total`. The same rule as the site's climate, so that the two compare. Other sites: F unchanged.
 */
export function summitView(F, site) {
  if (!F || !site || !(site.elev >= SUMMIT)) return F;
  const cur = F.current ? { ...F.current, total: F.current.cloud, cloud: midHigh(F.current.mid, F.current.high) ?? F.current.cloud } : null;
  return { ...F, total: F.cloud, cloud: F.mid.map((m, i) => midHigh(m, F.high[i])), current: cur, summit: true };
}

/** A series' value at time jd, linearly between the hours; null outside the forecast or next to a missing hour. */
export function valueAt(F, key, jd) {
  const t = F.t, y = F[key];
  if (!t.length || jd < t[0] || jd > t[t.length - 1]) return null;
  let i = Math.min(t.length - 2, Math.max(0, Math.floor((jd - t[0]) / (t[1] - t[0] || 1 / 24))));
  while (i > 0 && t[i] > jd) i--;
  while (i < t.length - 2 && t[i + 1] < jd) i++;
  const a = y[i], b = y[i + 1];
  if (!fin(a) || !fin(b)) return null;
  const f = (jd - t[i]) / (t[i + 1] - t[i]);
  return a + f * (b - a);
}

/** The mean (or max) of a series over [t0, t1], sampled every 10 min; null when any part is outside the forecast. */
export function over(F, key, t0, t1, how = 'mean') {
  if (!(t1 > t0)) { const v = valueAt(F, key, t0); return v; }
  const n = Math.max(2, Math.ceil((t1 - t0) * 144) + 1), v = [];
  for (let k = 0; k < n; k++) { const x = valueAt(F, key, t0 + (t1 - t0) * k / (n - 1)); if (x === null) return null; v.push(x); }
  return how === 'max' ? Math.max(...v) : how === 'min' ? Math.min(...v) : v.reduce((a, b) => a + b, 0) / v.length;
}

/**
 * The forecast for each dark interval (dark: [[start, end]] from observability.js darkIntervals): [{ start, end,
 * cloud (mean total %), low, mid, high (mean %), rh (max %), wind, gust (max m/s), pop (max %), hours: [{ t, cloud }],
 * covered (fraction of the night inside the forecast) }], nights the forecast does not reach left out.
 */
export function nights(F, dark) {
  const out = [], f0 = F.t[0], f1 = F.t[F.t.length - 1];
  for (const [s, e] of dark) {
    const a = Math.max(s, f0), b = Math.min(e, f1);
    if (!(b > a)) continue;
    const hours = [];
    for (let t = Math.ceil(a * 24) / 24; t <= b + 1e-9; t += 1 / 24) hours.push({ t, cloud: valueAt(F, 'cloud', t) });
    out.push({ start: s, end: e, covered: (b - a) / (e - s), cloud: over(F, 'cloud', a, b), low: over(F, 'low', a, b), mid: over(F, 'mid', a, b), high: over(F, 'high', a, b),
      rh: over(F, 'rh', a, b, 'max'), wind: over(F, 'wind', a, b, 'max'), gust: over(F, 'gust', a, b, 'max'), pop: over(F, 'pop', a, b, 'max'), hours });
  }
  return out;
}

/** How clear: a word for a cloud cover in percent. */
export const skyWord = (c) => (c === null || !fin(c) ? '' : c < 10 ? 'clear' : c < 30 ? 'mostly clear' : c < 60 ? 'partly cloudy' : c < 85 ? 'mostly cloudy' : 'overcast');

/** Links for a site: [{ label, url, note }]. */
export function weatherLinks(site) {
  const lat = r2(site.lat), lon = r2(site.lon), out = [];
  const dm = (x) => { const a = Math.abs(x), d = Math.floor(a), m = Math.round((a - d) * 60); return [Math.sign(x) * (m === 60 ? d + 1 : d), m === 60 ? 0 : m]; };
  if (lat > 14 && lat < 72 && lon > -170 && lon < -50) {
    const [ad, am] = dm(lat), [od, om] = dm(lon);
    out.push({ label: 'Clear Sky Charts near this site', url: `https://www.cleardarksky.com/cgi-bin/find_chart.py?type=llmap&Mn=astronomy&olat=${lat}&olong=${lon}&olatd=${ad}&olatm=${am}&olongd=${od}&olongm=${om}&unit=0`, note: 'cloud, transparency and seeing from the Canadian Meteorological Centre, North America' });
  }
  if (lat > 17 && lat < 72 && lon > -180 && lon < -64) out.push({ label: 'NWS point forecast', url: `https://forecast.weather.gov/MapClick.php?lat=${lat}&lon=${lon}`, note: 'USA only' });
  out.push({ label: '7Timer! ASTRO', url: `https://www.7timer.info/bin/astro.php?lon=${lon}&lat=${lat}&lang=en&ac=0&unit=metric&output=internal&tzshift=0`, note: 'seeing and transparency, 3 days' });
  const sat = satelliteFor(site.lon);
  out.push({ label: sat.id.startsWith('goes') ? 'NOAA GOES image viewer' : `RAMMB SLIDER (${sat.id === 'himawari' ? 'Himawari' : 'Meteosat'})`, url: sat.viewer, note: 'longer loops and other bands' });
  if (sat.id.startsWith('goes')) out.push({ label: 'NHC satellite imagery', url: 'https://www.nhc.noaa.gov/satellite.php', note: 'GOES sectors of the tropics' });
  return out;
}

/** The image of 7Timer!'s ASTRO forecast for a site (580 × 230 px PNG). */
export const sevenTimerImage = (site) => `https://www.7timer.info/bin/astro.php?lon=${r2(site.lon)}&lat=${r2(site.lat)}&lang=en&ac=0&unit=metric&output=internal&tzshift=0`;
