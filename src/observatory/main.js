// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The live part of an observatory's static page (observatory/<slug>/, written by tools/seo/observatories.mjs): the
// weather (src/plan/weatherpanel.js: now, the satellite loop, the nights' forecast, the Clear Sky Chart and all-sky
// camera where they may be shown), the climate chart (src/observatory/climate.js) with this year's last nights and the
// forecast over it, and tonight's observable transits: the planner's list for that site, computed now (clock.now())
// with its targets (observatory/targets.json) and its code (src/plan/events.js nightsAhead), sortable by column.
// The list page (observatory/) has no #esl-site and nothing to compute.
import clock from '../site/clock.js';
import { siteRoot } from '../site/nav.js';
import { siteJson } from '../site/net.js';
import * as O from '../core/observability.js';
import * as E from '../plan/events.js';
import { esc, minutes } from '../search/format.js';
import { drawWeather } from '../plan/weatherpanel.js';
import * as W from '../plan/weather.js';
import { weekStats, SUN_LIMIT } from '../core/skyclimate.js';
import { climateSvg, legendHtml, wireTooltip, weekText, calendarSvg, wireCalendar } from './climate.js';
import { meteogramSvg, wireMeteogram } from './meteogram.js';
import { cloudColour } from '../plan/weatherpanel.js';
import { makeSortable, sortTable } from '../site/sortable.js';
import { siteSlug } from '../site/slugs.js';

const $ = (id) => document.getElementById(id);
const data = $('esl-site');
makeSortable(document);
// what the assistant reads (window.__esl.observatory below): filled in as the page loads
const A = { site: null, clim: null, wx: null, targets: null, catalogue: '', root: siteRoot(), started: !data };
if (data) start(JSON.parse(data.textContent)).catch((err) => { A.started = true; $('obs-live').innerHTML = `<p class="note" role="alert">Could not compute the transits: ${esc(err.message || err)}</p>`; });

const PAST = 31;                                                                  // days of this year's weather beside the climate
let forecast = null;
async function start({ site, csc, cam, climate }) {
  const root = siteRoot();
  A.site = site;
  const now0 = O.jdFromDate(clock.now()), F = E.clockIn(site.tz || 'UTC');
  const clim = climate ? await siteJson(new URL(`climate/${site.id}.json`, root), 'The site\'s climate').catch(() => null) : null;
  A.clim = clim;
  const week = clim ? (jd) => weekStats({ weeks: clim.sources[clim.primary].weeks }, jd, site.lon) : null;
  // the weather: the site is a public observatory, so it loads with the page; the transit table gets its cloud column when the forecast arrives
  const wx = drawWeather($('wx'), site, { name: site.name, dark: O.darkIntervals(now0 - 0.5, now0 + 8.5, site, E.PLAN_DEFAULTS.sun).filter(([, e]) => e > now0), fmt: F, csc, cam, clim: week, past: clim ? PAST : 0 });
  A.wx = wx;
  if (clim) drawClimate(site, clim, null, F);
  $('obs-live').innerHTML = '<p class="note">Loading the planner\'s targets…</p>';
  const T = await siteJson(new URL('observatory/targets.json', root), 'The planner\'s targets');
  const targets = T.targets.map(E.unpackTarget);
  targets.forEach((t, i) => { t.slug = T.slugs[i]; });
  A.targets = targets; A.catalogue = T.catalogue; A.started = true;
  const draw = () => render(site, targets, T.catalogue, root);
  draw(); setInterval(draw, 10 * 60 * 1000);
  forecast = await wx;
  if (forecast) { draw(); drawMeteogram(site, forecast, F); if (clim) drawClimate(site, clim, forecast, F); }
  // the charts are drawn at their box's width: draw them again when it changes (a phone turned, a window resized)
  let wide = chartWidth($('clim-chart')), timer = 0;
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => {
    const w = chartWidth($('clim-chart')); if (w === wide) return; wide = w;
    if (forecast) drawMeteogram(site, forecast, F);
    if (clim) drawClimate(site, clim, forecast, F);
  }, 200); });
}

/** The width to draw a chart at: its box's, 340 to 900 px. */
function chartWidth(el) { return Math.round(Math.max(340, Math.min(1200, (el && el.clientWidth) || 900))); }

/** The climate chart, with this year's last nights and the forecast's next nights (Open-Meteo, the same night definition as the climate: Sun below −12°). */
function drawClimate(site, clim, Fc, fmt) {
  const box = $('clim-chart'); if (!box) return;
  const now = O.jdFromDate(clock.now());
  let recent = [], next = [];
  if (Fc) {
    const N = W.nights(Fc, O.darkIntervals(now - PAST - 1, now + 8.5, site, SUN_LIMIT)).filter((n) => n.covered > 0.9);
    const lab = (n) => `Night of ${fmt.day(n.start)}`;
    recent = N.filter((n) => n.end < now).map((n) => ({ jd: O.noonBefore(n.start, site.lon), cloud: n.cloud, label: lab(n) }));
    next = N.filter((n) => n.end >= now).map((n) => ({ jd: O.noonBefore(n.start, site.lon), cloud: n.cloud, label: lab(n) }));
  }
  box.innerHTML = legendHtml(clim, { recent: recent.length, forecast: next.length }) + `<div class="clim-plot">${climateSvg(clim, { recent, forecast: next, today: O.noonBefore(now, site.lon), w: chartWidth(box) })}<div class="clim-tip" hidden></div></div>`;
  wireTooltip(box.querySelector('.clim-plot'), clim);
  const cal = $('clim-cal');
  if (cal && cal.dataset.w !== String(chartWidth(cal))) {
    cal.dataset.w = String(chartWidth(cal));
    cal.innerHTML = `<h3>Every night since ${clim.sources[clim.primary].years[0]}</h3><div class="cal-key">clear<span class="cal-ramp"></span>overcast · a row per year, a cell per night (${esc(clim.sources[clim.primary].short)})</div>${calendarSvg(clim, cloudColour, chartWidth(cal))}<div class="cal-tip" hidden></div>`;
    wireCalendar(cal, clim);
  }
  $('clim-week').textContent = weekText(clim, O.noonBefore(now, site.lon)) + (Fc ? ` The dots are this year's last ${PAST} nights and the diamonds the forecast (Open-Meteo, the same model family as ERA5).` : '');
}

/** The hour-by-hour forecast under the weather (the meteogram), from now on. */
function drawMeteogram(site, Fc, fmt) {
  const box = $('wx-mg'); if (!box) return;
  const now = O.jdFromDate(clock.now()), i0 = Math.max(0, Fc.t.findIndex((t) => t >= now - 2 / 24));
  const cut = (a) => (Array.isArray(a) ? a.slice(i0) : a), G = Object.fromEntries(Object.entries(Fc).map(([k, v]) => [k, cut(v)]));
  const dark = O.darkIntervals(G.t[0] - 0.5, G.t[G.t.length - 1] + 0.5, site, E.PLAN_DEFAULTS.sun);
  box.innerHTML = `<h3>Hour by hour, the next ${Math.round(G.t[G.t.length - 1] - G.t[0])} days</h3><div class="mg-key"><span><i style="height:2px;background:var(--model)"></i>${G.summit ? 'cloud above the summit' : 'total cloud'}</span><span><i class="cal-ramp" style="width:40px;margin:0 6px 0 0"></i>layers: clear to overcast</span><span><i style="height:2px;background:var(--post)"></i>humidity</span><span><i style="height:2px;background:var(--star)"></i>wind</span><span><i style="height:0;border-top:2px dashed var(--star)"></i>gusts</span><span><i style="background:var(--panel2);border:1px solid var(--line2)"></i>dark hours</span></div>`
    + `${meteogramSvg(G, { dark, now, fmt, w: chartWidth(box) })}<div class="mg-tip" hidden></div>`;
  wireMeteogram(box, G, fmt);
}

/** The forecast cloud cover from ingress to egress (a cell), when the forecast reaches it. */
function cloudCell(e) {
  if (!forecast) return '';
  const c = W.over(forecast, 'cloud', e.ingress, e.egress);
  return `<td class="n" data-sort="${c === null ? '' : c.toFixed(1)}">${c === null ? '—' : `${Math.round(c)}%<span class="hint inline"> ${esc(W.skyWord(c))}</span>`}</td>`;
}

/** Tonight's observable transits, as the planner finds them: { now, jd0, night, tonight, F }. */
function tonightAt(site, targets) {
  const now = O.jdFromDate(clock.now()), { jd0, events } = E.nightsAhead(targets, site, now);
  const F = E.clockIn(site.tz || 'UTC');
  // tonight: the night that is under way or next, from local noon to local noon
  const n0 = O.noonBefore(now, site.lon), d0 = O.darkIntervals(n0, n0 + 1, site, E.PLAN_DEFAULTS.sun);
  const night = d0.length && now < d0[d0.length - 1][1] ? n0 : n0 + 1;           // after the morning, tonight is the coming night
  return { now, jd0, night, F, tonight: events.filter((e) => e.egress > now && O.noonBefore(e.mid, site.lon) === night) };
}

let order = null;                                                                 // the reader's sort, kept across redraws
function render(site, targets, catalogue, root) {
  const { now, jd0, night, tonight, F } = tonightAt(site, targets);
  const deg = (x) => `${Math.round(x)}°`;
  const rows = tonight.map((e) => {
    const t = e.target, name = t.slug ? `<a href="${new URL(`planet/${t.slug}/`, root).href}">${esc(t.name)}</a>` : esc(t.name);
    return `<tr><td data-sort="${esc(t.name)}">${name}${t.candidate ? ' <span class="hint inline">TESS candidate</span>' : ''}</td><td class="n" data-sort="${e.ingress}">${F.hm(e.ingress)}</td><td class="n" data-sort="${e.mid}">${F.hm(e.mid)}</td><td class="n" data-sort="${e.egress}">${F.hm(e.egress)}</td>`
      + `<td class="n" data-sort="${t.hasErr ? e.sigma : ''}">${t.hasErr ? `± ${minutes(e.sigma * 1440)}` : '?'}</td><td class="n" data-sort="${e.altMid}">${[e.altIngress, e.altMid, e.altEgress].map(deg).join(' → ')}</td>`
      + `<td class="n">${Number.isFinite(t.depth) ? (t.depth * 1000).toFixed(1) : '—'}</td><td class="n">${Number.isFinite(t.mag) ? t.mag.toFixed(1) : '—'}</td><td class="n">${Math.round(e.score.total)}</td>${cloudCell(e)}</tr>`;
  });
  const old = document.querySelector('#obs-live table');
  if (old && old.dataset.sortCol !== undefined) order = [+old.dataset.sortCol, +old.dataset.sortDir];
  $('obs-when').textContent = `Computed in your browser at ${F.hm(now)} (${site.tz || 'UTC'}), ${F.day(now)}, with the planner's catalogue of ${catalogue}: ${tonight.length} transit${tonight.length === 1 ? '' : 's'} observable in full the night of ${F.day(night)}. Times are local (${site.tz || 'UTC'}); click a column's title to sort.`;
  const plan = new URL(`plan/?site=${encodeURIComponent(site.id)}`, root).href;
  $('obs-live').innerHTML = tonight.length
    ? `<div class="tbl"><table class="obs sortable"><thead><tr><th scope="col">Planet</th><th scope="col" class="n">Ingress</th><th scope="col" class="n">Mid</th><th scope="col" class="n">Egress</th><th scope="col" class="n">±1σ</th><th scope="col" class="n">Altitude</th><th scope="col" class="n">Depth (ppt)</th><th scope="col" class="n">Mag</th><th scope="col" class="n" title="The planner's score, 0 to 100">Score</th>${forecast ? '<th scope="col" class="n" title="Open-Meteo\'s total cloud cover, the mean from ingress to egress">Cloud</th>' : ''}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
      + `<p class="note">The planner's list for tonight. <a href="${plan}">Open Plan with this site</a> for the coming ${E.PLAN_DEFAULTS.nights} nights (from ${esc(F.day(jd0))}), the chart of each night, other limits and eclipses.</p>`
    : `<p class="note">No transit can be observed in full from here tonight with the planner's limits. <a href="${plan}">Open Plan with this site</a> for the coming nights.</p>`;
  makeSortable($('obs-live'));
  const tbl = document.querySelector('#obs-live table');
  if (tbl && order) sortTable(tbl, Math.min(order[0], tbl.tHead.rows[0].cells.length - 1), order[1]);
}

// ---- window.__esl.observatory: what the site's assistant drives (the contract is at the top of src/assistant/pages.js).
// The page's own numbers, read only: the site, the weather now and the forecast of its dark hours (Open-Meteo, as the
// page shows them), its climate, tonight's transits; and observatory_find, on the list page too, to reach another site.
{
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const fin = Number.isFinite, r = (x, d = 0) => (fin(x) ? +x.toFixed(d) : null);
  const iso = (jd) => new Date(Math.round((jd - 2440587.5) * 1440) * 60000).toISOString().slice(0, 16) + 'Z';
  const key = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
  const need = () => { if (!A.site) throw new Error('this is the list of observatories: call observatory_find with a name, then navigate to its page'); return A.site; };
  const siteRow = (s) => ({ name: s.name, ...(s.listed ? { also_called: s.listed } : {}), id: s.id, page: siteSlug(s), latitude: r(s.lat, 4), longitude: r(s.lon, 4), elevation_m: r(s.elev), time_zone: s.tz || 'UTC' });
  let sites = null;
  const allSites = async () => (sites = sites || (await siteJson(new URL('observatories/sites.json', A.root), 'The list of observatories')).sites);
  async function weatherNow() {
    const site = need(); const Fc = A.wx ? await A.wx : null;
    if (!Fc) throw new Error(`Open-Meteo did not answer for ${site.name}. The page's links still work: ${W.weatherLinks(site).map((l) => `${l.label} ${l.url}`).join('; ')}`);
    return Fc;
  }
  const tools = [
    { name: 'observatory_find', core: true, readOnly: true, description: 'Find observatories of the site\'s list (97) by name or part of it ("Kitt Peak", "La Silla", "Mauna Kea"): name, id, the page address to navigate to ({"page": "observatory", "params": {"site": page}}), coordinates and time zone.',
      parameters: obj({ name: { type: 'string', description: 'Name or part of the name.' } }, ['name']),
      async run({ name }) {
        const k = key(name), all = await allSites();
        const hits = all.filter((s) => key(s.name).includes(k) || (s.listed && key(s.listed).includes(k)) || key(s.id) === k);
        return { matches: hits.slice(0, 12).map(siteRow), more: hits.length > 12 ? hits.length - 12 : undefined, note: hits.length ? undefined : `No observatory of the ${all.length} listed matches "${name}". The planner (navigate to plan) also takes coordinates.` };
      } },
    { name: 'observatory_site', core: true, readOnly: true, description: 'This observatory: name, coordinates, elevation, time zone, and the weather and seeing services for it (links).',
      parameters: obj({}),
      run() { const s = need(); return { ...siteRow(s), weather_links: W.weatherLinks(s).map((l) => ({ label: l.label, url: l.url, note: l.note })), plan_page: new URL(`plan/?site=${encodeURIComponent(s.id)}`, A.root).href }; } },
    { name: 'observatory_weather', core: true, readOnly: true, description: 'The weather at this observatory from the forecast the page shows (Open-Meteo, hourly, 8 days): the conditions now, and for each coming night its dark hours with cloud cover (total and by layer), highest humidity, wind, gusts and chance of rain, and how often that week of the year was clear in the ten-year climate. Optionally the hour-by-hour values. Quote these as returned, with the source.',
      parameters: obj({ nights: { type: 'integer', description: 'How many nights from tonight (default 3).', minimum: 1, maximum: 8 }, hourly: { type: 'integer', description: 'Also give this many hours, hour by hour from now (default 0).', minimum: 0, maximum: 72 } }),
      async run({ nights = 3, hourly = 0 }) {
        const site = need(), Fc = await weatherNow(), now = O.jdFromDate(clock.now()), F = E.clockIn(site.tz || 'UTC');
        const dark = O.darkIntervals(now - 0.5, now + 8.5, site, E.PLAN_DEFAULTS.sun).filter(([, e]) => e > now);
        const usual = (jd) => { if (!A.clim) return undefined; const w = weekStats({ weeks: A.clim.sources[A.clim.primary].weeks }, jd, site.lon); return fin(w.clear) ? `${Math.round(w.clear * 100)}% of nights clear` : undefined; };
        const N = W.nights(Fc, dark).slice(0, nights).map((n) => ({ night_of: F.day(O.noonBefore(n.start, site.lon)), dark_from: `${F.hm(n.start)} (${iso(n.start)})`, dark_until: `${F.hm(n.end)} (${iso(n.end)})`, forecast_covers_pct: Math.round(n.covered * 100),
          cloud_pct: r(n.cloud), sky: W.skyWord(n.cloud), low_mid_high_pct: [r(n.low), r(n.mid), r(n.high)], humidity_max_pct: r(n.rh), wind_max_m_s: r(n.wind, 1), gust_max_m_s: r(n.gust, 1), rain_chance_max_pct: r(n.pop), usually_this_week: usual(n.start) }));
        const c = Fc.current;
        const hours = [];
        for (let i = 0; i < Fc.t.length && hours.length < hourly; i++) if (Fc.t[i] >= now - 1 / 48) hours.push({ time: F.hm(Fc.t[i]), utc: iso(Fc.t[i]), cloud_pct: r(Fc.cloud[i]), humidity_pct: r(Fc.rh[i]), temperature_c: r(Fc.temp[i], 1), wind_m_s: r(Fc.wind[i], 1), rain_chance_pct: r(Fc.pop[i]) });
        return { site: site.name, time_zone: site.tz || 'UTC', now: c ? { at: F.hm(c.t), temperature_c: r(c.temp, 1), humidity_pct: r(c.rh), dew_point_c: r(c.dew, 1), cloud_pct: r(c.cloud), sky: W.skyWord(c.cloud), wind_m_s: r(c.wind, 1), gust_m_s: r(c.gust, 1), wind_from_deg: r(c.dir), pressure_hpa: r(c.pressure), rain_mm: r(c.rain, 1) } : undefined,
          nights: N, hours: hourly ? hours : undefined, dark_means: `Sun below ${E.PLAN_DEFAULTS.sun}°`,
          cloud_means: Fc.summit ? 'the mid and high layers only: the site stands above the low layer (the sea of clouds)' : 'total cloud cover, the mean over the dark hours',
          source: `Open-Meteo hourly forecast at ${r(Fc.elevation)} m (open-meteo.com, CC BY 4.0). Models can be wrong at summits: the page's satellite loop shows the clouds as they are.`,
          seeing: 'Open-Meteo gives no seeing: 7Timer! ASTRO (observatory_site links) gives seeing and transparency for three days.' };
      } },
    { name: 'observatory_climate', core: true, readOnly: true, description: 'This observatory\'s cloud climate over about ten years of nights (ERA5 reanalysis): for this week of the year or a month, the share of clear and usable nights and the median cloud; the clearest and cloudiest months.',
      parameters: obj({ month: { type: 'integer', description: 'A month, 1 to 12 (default: this week of the year).', minimum: 1, maximum: 12 } }),
      run({ month }) {
        const site = need(), C = A.clim; if (!C) throw new Error(`${site.name} has no climate on this page`);
        const P = C.sources[C.primary], M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const row = (s) => ({ nights: s.n, clear_pct: r(s.clear * 100), usable_pct: r(s.usable * 100), median_cloud_pct: r(s.median), mean_cloud_pct: r(s.mean), rainy_pct: r(s.rainy * 100) });
        const w = weekStats({ weeks: P.weeks }, O.jdFromDate(clock.now()), site.lon);
        return { site: site.name, years: `${P.years[0]}–${P.years[1]}`, source: `${P.label}; ${P.credit}`, clear_means: `mean cloud under ${C.clearBelow}% over the dark hours (Sun below ${C.sunLimit}°)`, usable_means: `under ${C.usableBelow}%`,
          ...(month ? { month: M[month - 1], stats: row(P.months[month - 1]) } : { this_week_of_year: w.week, stats: row(w) }), whole_year: row(P.all),
          clearest_months: (C.clearest || []).map((m) => M[m - 1]), cloudiest_months: (C.cloudiest || []).map((m) => M[m - 1]) };
      } },
    { name: 'observatory_transits_tonight', core: true, readOnly: true, description: 'Tonight\'s transits observable in full from this observatory, as the page lists them (the planner\'s targets and limits, computed now): times local and UTC, timing uncertainty, altitude, depth, magnitude, score, and the forecast cloud over each transit when the forecast reaches it. For other nights or limits, navigate to plan with {"site": id}.',
      parameters: obj({ limit: { type: 'integer', description: 'How many (default 15), best score first.', minimum: 1, maximum: 60 } }),
      async run({ limit = 15 }) {
        const site = need(); if (!A.targets) throw new Error('the planner\'s targets are still loading: try again in a moment');
        const Fc = A.wx ? await A.wx : null, { night, tonight, F } = tonightAt(site, A.targets);
        const list = [...tonight].sort((a, b) => b.score.total - a.score.total).slice(0, limit).map((e) => ({ planet: e.target.name, ...(e.target.candidate ? { tess_candidate: 'not a confirmed planet' } : {}), ingress: F.hm(e.ingress), mid: F.hm(e.mid), egress: F.hm(e.egress), mid_utc: iso(e.mid),
          timing_1sigma: e.target.hasErr ? `± ${minutes(e.sigma * 1440)}` : 'unknown', altitude: `${Math.round(e.altIngress)}° → ${Math.round(e.altMid)}° → ${Math.round(e.altEgress)}°`, depth_ppt: fin(e.target.depth) ? r(e.target.depth * 1000, 1) : null, magnitude: fin(e.target.mag) ? r(e.target.mag, 1) : null, score: Math.round(e.score.total),
          cloud_pct: Fc ? r(W.over(Fc, 'cloud', e.ingress, e.egress)) : undefined, page: e.target.slug ? new URL(`planet/${e.target.slug}/`, A.root).href : undefined }));
        return { site: site.name, night_of: F.day(night), time_zone: site.tz || 'UTC', count: tonight.length, catalogue: A.catalogue, transits: list, more: tonight.length > limit ? tonight.length - limit : undefined, note: tonight.length ? undefined : 'No transit can be observed in full from here tonight with the planner\'s limits.' };
      } },
    { name: 'observatory_open_plan', core: true, description: 'Open the planner for this observatory (other nights, limits, eclipses, the chart of each night).',
      parameters: obj({}), run() { const s = need(); return { site: s.name, navigate: { page: 'plan', params: { site: s.id } } }; } },
  ];
  (window.__esl = window.__esl || {}).observatory = { tools: data ? tools : tools.filter((t) => t.name === 'observatory_find'), ready: () => A.started,
    state: () => A.site ? [`Observatory page: ${A.site.name} (${A.site.lat.toFixed(3)}°, ${A.site.lon.toFixed(3)}°, ${Math.round(A.site.elev || 0)} m, ${A.site.tz || 'UTC'}).`, `Forecast: ${forecast ? 'loaded (observatory_weather)' : A.wx ? 'loading' : 'not loaded'}; climate: ${A.clim ? 'yes (observatory_climate)' : 'none'}; tonight's transits: ${A.targets ? 'computed (observatory_transits_tonight)' : 'loading'}.`]
      : 'The list of observatories: observatory_find gives a site\'s page to navigate to.' };
}
