# Weather and climate at an observatory

Each observatory page (`observatory/<site>/`) and the planner's "Weather and satellite" box show what the sky is
doing now, what it is forecast to do tonight, and what it usually does at this time of year. This page says where each
number comes from and how it is computed. Nothing here is our own weather model: the forecasts are other services'
and the climate is an average of two published records. What we compute is the arithmetic on them: dark hours, night
means, the fold on the year, and the summit rule.

## What is shown

| Part | Source | How it reaches the page |
|---|---|---|
| Conditions now | [Open-Meteo](https://open-meteo.com/) `current` (its best model for the place, 15-minute values) | fetched by the browser, CC BY 4.0 |
| Satellite loop | GOES-East / GOES-West / Himawari band 13 through [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/); Meteosat (MTG 0°, MSG Indian Ocean) through EUMETSAT's EUMETView WMS | 8 frames, 20 min apart, requested by time; longer loops link to NOAA's GOES viewer or CIRA's RAMMB SLIDER |
| Forecast for each night | Open-Meteo hourly, 8 days | fetched by the browser |
| Hour by hour (observatory pages) | the same forecast as a meteogram: cloud as a line over the low, mid and high layers as strips, humidity, wind and gusts, each panel on its own scale, the dark hours shaded | `src/observatory/meteogram.js` |
| Clear Sky Chart | [cleardarksky.com](https://www.cleardarksky.com/) (A. Danko; Canadian Meteorological Centre forecast) | its own snippet: the image linked to its page, for the 30 of 32 North American sites with a chart within 15 km (`public/observatories/csc.json`, `tools/weather/build_csc.mjs`) |
| All-sky camera | the observatory's own camera | shown only where the camera's host publishes open terms and the image answers a cross-site request fresh (Kitt Peak, La Silla); elsewhere linked |
| Seeing and transparency | [7Timer!](https://www.7timer.info/) ASTRO (NOAA GFS) | its PNG |
| Every night since 2016 (observatory pages) | a calendar: a row per year, a cell per night coloured by its cloud | `calendarSvg` in `src/observatory/climate.js` |
| Clear seasons (Plan) | the share of clear nights per month as twelve bars, this week's chance and the clearest and cloudiest months | the planner's site card |
| Clear and cloudy seasons | ERA5 (Copernicus, through Open-Meteo's archive) and CERES SYN1deg (NASA POWER), 2016–2025 | `public/climate/<site>.json`, built by `tools/weather/build_climate.mjs` |

Only Open-Meteo is asked for numbers; the rest are images. A site typed by hand in the planner is rounded to 0.01° before it
is sent anywhere, and the planner sends nothing until its weather box is opened.

## The night

A night is a dark interval at the site: the Sun below −12° (nautical night) for the climate, and below the planner's limit
(−18° by default) for the forecast table, from `darkIntervals` in `src/core/observability.js`. A night is named by its
evening: the local mean noon before it (`noonBefore`), whose UTC date is the local date at any longitude. The climate uses
−12° so that sites far north keep their summer nights (at 60° N there is no nautical night in June; the week has no value).

## A night's cloud

The night's cloud is the mean of the hourly cloud cover (percent of the sky) at the hours inside its dark interval
(`nightsOf` in `src/core/skyclimate.js`); a night with fewer than two hourly values has none. Its humidity is the highest
hourly value, its rain the sum. A night is **clear** when its mean cloud is under 20%, **usable** under 50%.

### The summit rule

A telescope on a mountain often stands above the cloud deck: Maunakea, La Palma, Paranal and Teide look down on a sea of
clouds that a column total counts as overcast. Without a correction, Maunakea's ERA5 total gives 31% clear nights and
CERES 0%. For every site at or above 2000 m (`SUMMIT`) the cloud counted is that of ERA5's **mid and high layers**,
combined as layers that overlap at random:

  cloud = 1 − (1 − mid)(1 − high)

(`midHigh`). ERA5's low layer reaches about 2 km over its smoothed ground, which near a summit lies well below the
telescope. With the rule, Maunakea has 61% clear nights, La Palma 71%, Paranal 80%. The forecast follows the same rule at
the same sites (`summitView` in `src/plan/weather.js`), so that the two compare, and shows the total with the low layer
beside it. The limit of 2000 m is a judgement: Kitt Peak (2120 m) changes by about two points (57% to 59% clear), Sutherland (1798 m, inland)
keeps its low cloud, which is real there. CERES's 1° column cannot be split by layer and is left as it is (see below).

Taking the cover above the low deck from the total and the low cover alone (random overlap) was tried first and dropped:
when the deck is overcast nothing is known of the sky above it, and those are often La Palma's clear nights.

## The fold on the year

Every night of ten years is put in its week of the year (1 to 7 January is week 1; week 52 takes the last one or two days)
and its month (`fold`). For each week and month: the number of nights, the mean, the quartiles and median of the nightly
cloud, the fraction of clear nights, of usable nights, of nights with rain (0.2 mm or more, ERA5 only) and the median of the
nightly highest humidity. The years are joined before the nights are found, so that the night across New Year is whole
(`joinRecords`).

The chart puts every past night as a faint dot at its day of the year, the weekly median as a line and the middle half of
nights (quartiles) as a band, the other source's median dashed. Over it, this year's last 31 nights (Open-Meteo's
`past_days`) and the forecast's next nights, computed the same way. The page's table gives the months; the clearest and
cloudiest three months are named in the page's text for anyone who does not run its script.

**The historical prediction.** The fraction of clear nights in the current week of past years is the climatological chance
that a night of this week is clear (`weekStats`). It is shown beside each night of the forecast as "Usually clear" and in
words under the chart. It says what is usual for the season, not what tonight will be: when a forecast exists, the
forecast is the better guess for the next few days; the climatology is the better guess beyond them.

## The two records

| | ERA5 | CERES SYN1deg (NASA POWER) |
|---|---|---|
| What | ECMWF's reanalysis: a weather model held to the observations, hourly | cloud amount from geostationary and MODIS imagers, processed by NASA Langley, hourly |
| Grid | 0.25° | 1° |
| Variables used | total, low, mid and high cloud cover, humidity at 2 m, precipitation | cloud amount, humidity at 2 m |
| Request | `archive-api.open-meteo.com/v1/archive` (no key) | `power.larc.nasa.gov/api/temporal/hourly/point` (no key) |
| Licence | CC BY 4.0 (Copernicus / Open-Meteo) | public domain |

Neither needs us to process satellite frames. ERA5 is the primary record (the page's line, words and table) because its
layers let a summit be treated as one, and its grid is four times finer. CERES is an independent check: where both see the
same sky, they should agree night by night. The agreement per site (Pearson's r of the nightly cloud, the mean difference,
the fraction of nights both call clear or both not) is in each site's file and in `public/climate/index.json`; the
distribution over the sites is in the [validation notes](./validation.md#weather-and-climate).

Other records looked at: NASA's MERRA-2 (0.5° × 0.625°, a reanalysis like ERA5 but coarser), the ESA Cloud_cci and
NOAA PATMOS-x climate records (daily or twice daily from polar orbiters, too few times a night), and the CM SAF CLAAS
record from Meteosat (15 minutes, but only over Meteosat's disk, as gridded files to download and process). ERA5 and CERES are the
two that give every hour, at any point, without a key.

## Building it

```sh
node tools/weather/fetch_climate.mjs all          # ERA5 (era5, era5up for sites ≥ 2000 m) and NASA POWER (power), 2016–2025
node tools/weather/build_climate.mjs              # public/climate/<site>.json and index.json
node tools/weather/build_csc.mjs                  # public/observatories/csc.json: the nearest Clear Sky Chart within 15 km
```

`fetch_climate.mjs` writes one file per site, source and year in `data-src/climate/` (resumable; `--shard k/n` for parallel
runs, `--only id,id`). Open-Meteo's free tier allows 10,000 weighted calls a day; a year of four hourly variables weighs
about ten, so the 97 sites take about a day. The raw files are kept in the data repository as the release asset
`climate` (`node tools/data/sources.mjs fetch climate`). Tests: `test/skyclimate.test.mjs` (synthetic records with
known answers), `test/weather.test.mjs`, `test/observing_pages.test.mjs`.

## Limits

- A model's cloud is not a camera's. Open-Meteo and ERA5 can call a summit overcast that is clear, or the reverse; the
  satellite loop and, where there is one, the all-sky camera are the check.
- The summit rule is a rule of thumb: on a night when the low deck rises over the summit, ERA5's low cloud is real at the
  telescope and the rule misses it.
- Ten years is a short climate: a week has about 70 nights, so its clear fraction carries a sampling error of about ±6
  points (binomial), more in years like El Niño's.
- Clear here means cloud; it says nothing of seeing, humidity limits, wind closures or dust, which close domes on
  clear nights.
