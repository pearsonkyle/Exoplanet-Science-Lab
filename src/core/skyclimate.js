// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The climate of an observing site: how cloudy its nights are, week by week through the year, from hourly records
// of past years (tools/weather/fetch_climate.mjs: ERA5 through Open-Meteo, NASA POWER's CERES cloud amount). No DOM;
// test/skyclimate.test.mjs. Method (docs/guide/weather.md):
//   1. The nights: the dark intervals of each year at the site, Sun below SUN_LIMIT (−12°, nautical night, so that
//      sites far north keep their summer nights), from observability.js darkIntervals.
//   2. A night's cloud: the mean of the hourly cloud cover (at sites at or above SUMMIT m, the cover of ERA5's mid
//      and high layers, midHigh: its low layer, up to about 2 km over its smoothed ground, is mostly under them) (percent of the sky) at the hours inside its dark interval;
//      its humidity the highest hourly value, its rain the sum. A night with fewer than MIN_HOURS hours has no value.
//   3. Folding: each night is dated by its evening (the local mean noon before it, whose UTC date is the local date
//      for any longitude) and put in its week of the year
//      (1 to 7 January is week 1; the last week takes the one or two days left), every year together.
//   4. Per week and per month: the number of nights, the mean, quartiles of the nightly cloud, the fraction of clear
//      nights (mean cloud under CLEAR %), of usable nights (under USABLE %), of nights with rain, the median humidity.
// The climatological chance that a night of that week is clear is the fraction of clear nights: the "historical
// prediction" shown beside the forecast. It says what is usual, not what tonight will be.
import { darkIntervals, noonBefore } from './observability.js';

export const SUN_LIMIT = -12, CLEAR = 20, USABLE = 50, MIN_HOURS = 2, RAIN_MM = 0.2, SUMMIT = 2000;
const fin = Number.isFinite;

/** The cover of two layers that overlap at random, mid and high (percent): the cloud above a summit when ERA5's mid and high covers are at hand. */
export function midHigh(M, H) { return fin(M) && fin(H) ? 100 * (1 - (1 - M / 100) * (1 - H / 100)) : null; }


/** Day of the year (1 to 366) and year of a UTC Julian date's calendar date. */
export function calendarDay(jd) {
  const d = new Date((jd - 2440587.5) * 86400000), y = d.getUTCFullYear();
  return { year: y, doy: Math.floor((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(y, 0, 1)) / 86400000) + 1, month: d.getUTCMonth() + 1 };
}
/** Week of the year (1 to 52) of a day of the year. */
export const weekOf = (doy) => Math.min(52, Math.floor((doy - 1) / 7) + 1);

/**
 * The nights of an hourly record: rec { t0 (unix s of the first value), cloud: [%], rh: [%] | null, rain: [mm] |
 * null }, one value an hour. Returns [{ evening (JD of the local mean noon before the night), start, end, cloud, rh,
 * rain, hours }] for each dark interval the record covers.
 */
export function nightsOf(rec, site, { sunLimit = SUN_LIMIT } = {}) {
  const n = rec.cloud.length, jd0 = rec.t0 / 86400 + 2440587.5, jd1 = jd0 + (n - 1) / 24;
  const out = [];
  for (const [s, e] of darkIntervals(jd0, jd1, site, sunLimit)) {
    const i0 = Math.ceil((s - jd0) * 24 - 1e-9), i1 = Math.floor((e - jd0) * 24 + 1e-9);
    const c = [], h = [], r = [];
    for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i++) {
      if (fin(rec.cloud[i])) c.push(rec.cloud[i]);
      if (rec.rh && fin(rec.rh[i])) h.push(rec.rh[i]);
      if (rec.rain && fin(rec.rain[i])) r.push(rec.rain[i]);
    }
    if (s <= jd0 + 1e-9 || e >= jd1 - 1e-9) continue;                         // cut by the record's ends
    out.push({ evening: noonBefore(s, site.lon), start: s, end: e, hours: c.length,
      cloud: c.length >= MIN_HOURS ? c.reduce((a, b) => a + b, 0) / c.length : null,
      rh: h.length ? Math.max(...h) : null, rain: rec.rain ? (r.length ? r.reduce((a, b) => a + b, 0) : null) : null });
  }
  return out;
}

const quantile = (sorted, q) => { if (!sorted.length) return null; const x = (sorted.length - 1) * q, i = Math.floor(x); return i + 1 < sorted.length ? sorted[i] + (x - i) * (sorted[i + 1] - sorted[i]) : sorted[i]; };
/** Statistics of a set of nights: { n, mean, q25, median, q75, clear, usable, rainy, rh } (fractions 0 to 1; null without nights). */
export function stats(nights) {
  const c = nights.map((x) => x.cloud).filter(fin).sort((a, b) => a - b);
  if (!c.length) return { n: 0, mean: null, q25: null, median: null, q75: null, clear: null, usable: null, rainy: null, rh: null };
  const rain = nights.filter((x) => fin(x.cloud) && fin(x.rain)), rh = nights.map((x) => x.rh).filter(fin).sort((a, b) => a - b);
  return { n: c.length, mean: c.reduce((a, b) => a + b, 0) / c.length, q25: quantile(c, 0.25), median: quantile(c, 0.5), q75: quantile(c, 0.75),
    clear: c.filter((x) => x < CLEAR).length / c.length, usable: c.filter((x) => x < USABLE).length / c.length,
    rainy: rain.length ? rain.filter((x) => x.rain >= RAIN_MM).length / rain.length : null, rh: rh.length ? quantile(rh, 0.5) : null };
}

/** The nights folded on the year: { weeks: [52 × stats], months: [12 × stats] } (index 0 = week 1, January). */
export function fold(nights) {
  const W = Array.from({ length: 52 }, () => []), M = Array.from({ length: 12 }, () => []);
  for (const x of nights) { const d = calendarDay(x.evening); W[weekOf(d.doy) - 1].push(x); M[d.month - 1].push(x); }
  return { weeks: W.map(stats), months: M.map(stats) };
}

/** Pearson's correlation and the mean difference (a − b) of two series, over the entries both have. */
export function agreement(a, b) {
  const p = a.map((x, i) => [x, b[i]]).filter(([x, y]) => fin(x) && fin(y));
  if (p.length < 3) return { n: p.length, r: null, bias: null };
  const mx = p.reduce((s, [x]) => s + x, 0) / p.length, my = p.reduce((s, [, y]) => s + y, 0) / p.length;
  let sxy = 0, sxx = 0, syy = 0; for (const [x, y] of p) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  return { n: p.length, r: sxy / Math.sqrt(sxx * syy), bias: mx - my };
}

/** Join yearly records of one site into one (hours missing between them filled with null), so that the night across New Year is whole. */
export function joinRecords(recs) {
  const R = [...recs].sort((a, b) => a.t0 - b.t0);
  if (!R.length) return null;
  const t0 = R[0].t0, out = { t0, cloud: [], rh: R.every((r) => r.rh) ? [] : null, rain: R.every((r) => r.rain) ? [] : null };
  for (const r of R) {
    const k = Math.round((r.t0 - t0) / 3600);
    while (out.cloud.length < k) { out.cloud.push(null); if (out.rh) out.rh.push(null); if (out.rain) out.rain.push(null); }
    out.cloud.length = k; if (out.rh) out.rh.length = k; if (out.rain) out.rain.length = k;
    out.cloud.push(...r.cloud); if (out.rh) out.rh.push(...r.rh); if (out.rain) out.rain.push(...r.rain);
  }
  return out;
}

/** Every night's cloud as one integer a day (null: no value), from the evening of firstDay (JD of a local noon) for `days` days. */
export function dailyCloud(nights, firstDay, days) {
  const out = new Array(days).fill(null);
  for (const x of nights) { const k = Math.round(x.evening - firstDay); if (k >= 0 && k < days && fin(x.cloud)) out[k] = Math.round(x.cloud); }
  return out;
}

/** The climatology of the week of a date (JD): the week's stats from a fold, and its week number. */
export function weekStats(F, jd, lon) {
  const w = weekOf(calendarDay(noonBefore(jd, lon)).doy);
  return { week: w, ...F.weeks[w - 1] };
}
