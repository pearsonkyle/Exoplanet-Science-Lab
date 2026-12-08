// The live part of an observatory's static page (observatory/<slug>/, written by tools/seo/observatories.mjs): the
// planner's list for that site from tonight, PLAN_DEFAULTS.nights nights, computed now (clock.now()) with the planner's
// targets (observatory/targets.json) and its code (src/plan/events.js nightsAhead on src/core/observability.js).
// The list page (observatory/) has no #esl-site and nothing to compute.
import clock from '../site/clock.js';
import { siteRoot } from '../site/nav.js';
import { siteJson } from '../site/net.js';
import * as O from '../core/observability.js';
import * as E from '../plan/events.js';
import { esc, minutes } from '../search/format.js';
import { drawWeather } from '../plan/weatherpanel.js';
import * as W from '../plan/weather.js';

const $ = (id) => document.getElementById(id);
const data = $('esl-site');
if (data) start(JSON.parse(data.textContent).site).catch((err) => { $('obs-live').innerHTML = `<p class="note" role="alert">Could not compute the transits: ${esc(err.message || err)}</p>`; });

let forecast = null;
async function start(site) {
  const root = siteRoot();
  // the weather: the site is a public observatory, so it loads with the page; the transit table gets its cloud column when the forecast arrives
  const now0 = O.jdFromDate(clock.now()), F = E.clockIn(site.tz || 'UTC');
  const wx = drawWeather($('wx'), site, { name: site.name, dark: O.darkIntervals(now0 - 0.5, now0 + 8.5, site, E.PLAN_DEFAULTS.sun).filter(([, e]) => e > now0), fmt: F });
  $('obs-live').innerHTML = '<p class="note">Loading the planner\'s targets…</p>';
  const T = await siteJson(new URL('observatory/targets.json', root), 'The planner\'s targets');
  const targets = T.targets.map(E.unpackTarget);
  targets.forEach((t, i) => { t.slug = T.slugs[i]; });
  const draw = () => render(site, targets, T.catalogue, root);
  draw(); setInterval(draw, 10 * 60 * 1000);
  forecast = await wx; if (forecast) draw();
}

/** The forecast cloud cover from ingress to egress (a cell), when the forecast reaches it. */
function cloudCell(e) {
  if (!forecast) return '';
  const c = W.over(forecast, 'cloud', e.ingress, e.egress);
  return `<td class="n">${c === null ? '—' : `${Math.round(c)}%<span class="hint inline"> ${esc(W.skyWord(c))}</span>`}</td>`;
}

function render(site, targets, catalogue, root) {
  const now = O.jdFromDate(clock.now()), { jd0, jd1, events } = E.nightsAhead(targets, site, now);
  const F = E.clockIn(site.tz || 'UTC');
  const nightKey = (jd) => Math.floor(O.noonBefore(jd, site.lon) - jd0 + 1e-6);
  const upcoming = events.filter((e) => e.egress > now);
  const deg = (x) => `${Math.round(x)}°`;
  const out = [];
  let k = -1;
  for (const e of upcoming) {
    const n = nightKey(e.mid);
    if (n !== k) { k = n; const d = F.day(O.noonBefore(e.mid, site.lon)); out.push(`<tr class="night"><th colspan="${forecast ? 9 : 8}" scope="colgroup">${d === F.day(now) ? 'Tonight, the evening of ' : 'The evening of '}${esc(d)}</th></tr>`); }
    const t = e.target, name = t.slug ? `<a href="${new URL(`planet/${t.slug}/`, root).href}">${esc(t.name)}</a>` : esc(t.name);
    out.push(`<tr><td>${name}${t.candidate ? ' <span class="hint inline">TESS candidate</span>' : ''}</td><td class="n">${F.hm(e.ingress)}</td><td class="n">${F.hm(e.mid)}</td><td class="n">${F.hm(e.egress)}</td>`
      + `<td class="n">${t.hasErr ? `± ${minutes(e.sigma * 1440)}` : '?'}</td><td class="n">${[e.altIngress, e.altMid, e.altEgress].map(deg).join(' → ')}</td>`
      + `<td class="n">${Number.isFinite(t.depth) ? (t.depth * 1000).toFixed(1) : '—'}</td><td class="n">${Math.round(e.score.total)}</td>${cloudCell(e)}</tr>`);
  }
  $('obs-when').textContent = `Computed in your browser at ${F.hm(now)} (${site.tz || 'UTC'}), ${F.day(now)}, with the planner's catalogue of ${catalogue}: ${upcoming.length} transit${upcoming.length === 1 ? '' : 's'} observable in full in ${E.PLAN_DEFAULTS.nights} nights. Times are local (${site.tz || 'UTC'}).`;
  $('obs-live').innerHTML = upcoming.length
    ? `<div class="tbl"><table class="obs"><thead><tr><th scope="col">Planet</th><th scope="col" class="n">Ingress</th><th scope="col" class="n">Mid</th><th scope="col" class="n">Egress</th><th scope="col" class="n">±1σ</th><th scope="col" class="n">Altitude</th><th scope="col" class="n">Depth (ppt)</th><th scope="col" class="n" title="The planner's score, 0 to 100">Score</th>${forecast ? '<th scope="col" class="n" title="Open-Meteo\'s total cloud cover, the mean from ingress to egress">Cloud</th>' : ''}</tr></thead><tbody>${out.join('')}</tbody></table></div>`
      + `<p class="note">The planner's list for the nights starting ${esc(F.day(jd0))} to ${esc(F.day(jd1 - 1))}: <a href="${new URL(`plan/?site=${encodeURIComponent(site.id)}`, root).href}">open it in Plan</a> for the chart of each night, other limits and eclipses.</p>`
    : '<p class="note">No transit can be observed in full from here in these nights with the planner\'s limits.</p>';
}
