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

const $ = (id) => document.getElementById(id);
const data = $('esl-site');
makeSortable(document);
if (data) start(JSON.parse(data.textContent)).catch((err) => { $('obs-live').innerHTML = `<p class="note" role="alert">Could not compute the transits: ${esc(err.message || err)}</p>`; });

const PAST = 31;                                                                  // days of this year's weather beside the climate
let forecast = null;
async function start({ site, csc, cam, climate }) {
  const root = siteRoot();
  const now0 = O.jdFromDate(clock.now()), F = E.clockIn(site.tz || 'UTC');
  const clim = climate ? await siteJson(new URL(`climate/${site.id}.json`, root), 'The site\'s climate').catch(() => null) : null;
  const week = clim ? (jd) => weekStats({ weeks: clim.sources[clim.primary].weeks }, jd, site.lon) : null;
  // the weather: the site is a public observatory, so it loads with the page; the transit table gets its cloud column when the forecast arrives
  const wx = drawWeather($('wx'), site, { name: site.name, dark: O.darkIntervals(now0 - 0.5, now0 + 8.5, site, E.PLAN_DEFAULTS.sun).filter(([, e]) => e > now0), fmt: F, csc, cam, clim: week, past: clim ? PAST : 0 });
  if (clim) drawClimate(site, clim, null, F);
  $('obs-live').innerHTML = '<p class="note">Loading the planner\'s targets…</p>';
  const T = await siteJson(new URL('observatory/targets.json', root), 'The planner\'s targets');
  const targets = T.targets.map(E.unpackTarget);
  targets.forEach((t, i) => { t.slug = T.slugs[i]; });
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

let order = null;                                                                 // the reader's sort, kept across redraws
function render(site, targets, catalogue, root) {
  const now = O.jdFromDate(clock.now()), { jd0, events } = E.nightsAhead(targets, site, now);
  const F = E.clockIn(site.tz || 'UTC');
  // tonight: the night that is under way or next, from local noon to local noon
  const n0 = O.noonBefore(now, site.lon), d0 = O.darkIntervals(n0, n0 + 1, site, E.PLAN_DEFAULTS.sun);
  const night = d0.length && now < d0[d0.length - 1][1] ? n0 : n0 + 1;           // after the morning, tonight is the coming night
  const tonight = events.filter((e) => e.egress > now && O.noonBefore(e.mid, site.lon) === night);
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
