// The weather of a site, drawn: the latest satellite image around it, the forecast for each night's dark hours,
// 7Timer!'s seeing chart and the links (src/plan/weather.js has the sources and the arithmetic). Shared by the Plan
// page (its "Weather and satellite" box, opened on demand) and the observatory pages (src/observatory/main.js).
// The forecast goes through fetchOr (src/site/net.js): a failure is a notice, not an error.
import { fetchOr } from '../site/net.js';
import * as W from './weather.js';
import { esc } from '../search/format.js';
import clock from '../site/clock.js';

const cache = new Map();
/** Open-Meteo's forecast for a site, read once per page and site: readForecast's series, or null when it did not answer. */
export function loadForecast(site) {
  const url = W.forecastUrl(site);
  if (!cache.has(url)) cache.set(url, fetchOr(url, { what: 'The weather forecast (Open-Meteo)', as: 'json', fallback: null, timeout: 20000 }).then((j) => (j ? W.readForecast(j) : null)).catch(() => null));
  return cache.get(url);
}

const pct = (x) => (x === null || !Number.isFinite(x) ? '—' : `${Math.round(x)}%`);
const num = (x, d = 0) => (x === null || !Number.isFinite(x) ? '—' : x.toFixed(d));
/** The colour of a cloud cover: the site's accent when clear, its dim grey when overcast (tokens only, every theme). */
export const cloudColour = (c) => (c === null || !Number.isFinite(c) ? 'var(--line)' : `color-mix(in srgb, var(--dim) ${Math.round(c)}%, var(--model))`);

/** The satellite figure (an image and a coastline layer over it, the site at the centre). */
export function satelliteHtml(site, name, fmt) {
  const now = clock.now() / 86400000 + 2440587.5, S = W.satelliteImage(site, { now }), sat = S.sat, t = Date.parse(S.time) / 86400000 + 2440587.5;
  return `<figure class="wx-sat"><div class="wx-img"><img src="${esc(S.image)}" alt="Latest infrared satellite image around ${esc(name)}: clouds are bright" width="480" height="480" loading="lazy" onerror="this.closest('figure').classList.add('wx-failed')">`
    + `<img class="wx-coast" src="${esc(S.coast)}" alt="" width="480" height="480" loading="lazy" onerror="this.remove()"><span class="wx-mark" aria-hidden="true"></span></div>`
    + `<figcaption>Infrared image of ${fmt ? `${esc(fmt.hm(t))} ${esc(fmt.day(t))} (${S.time.slice(11, 16)} UTC)` : `${S.time.slice(11, 16)} UTC`}, ${(S.box[2] - S.box[0]).toFixed(0)}° of latitude around the site (marked), bright where cloud tops are cold: clouds by day and night. ${esc(sat.name)}; ${esc(sat.credit)}. <a href="${esc(sat.viewer)}" target="_blank" rel="noopener noreferrer">Loops and other bands</a>.<span class="wx-fail-note"> The satellite service did not answer.</span></figcaption></figure>`;
}

/** The nights' forecast as a table, with an hourly strip of the cloud cover over the dark hours. fmt: { hm(jd), day(jd) } in the site's zone. */
export function nightsHtml(N, fmt) {
  if (!N.length) return '<p class="note">The forecast does not reach the dark hours of these nights.</p>';
  const rows = N.map((n) => `<tr><th scope="row">${esc(fmt.day(n.start))}</th><td class="n">${fmt.hm(n.start)}–${fmt.hm(n.end)}${n.covered < 0.99 ? '<span class="hint">part forecast</span>' : ''}</td>`
    + `<td><span class="wx-strip" role="img" aria-label="Cloud cover by hour: ${n.hours.map((h) => pct(h.cloud)).join(', ')}">${n.hours.map((h) => `<i style="background:${cloudColour(h.cloud)}" title="${fmt.hm(h.t)}: ${pct(h.cloud)}"></i>`).join('')}</span></td>`
    + `<td class="n"><b>${pct(n.cloud)}</b><span class="hint">${esc(W.skyWord(n.cloud))}</span></td><td class="n">${pct(n.low)} / ${pct(n.mid)} / ${pct(n.high)}</td><td class="n">${pct(n.rh)}</td><td class="n">${num(n.wind)} / ${num(n.gust)}</td><td class="n">${pct(n.pop)}</td></tr>`).join('');
  return `<div class="tbl"><table class="wx-nights"><thead><tr><th scope="col">Night of</th><th scope="col" class="n">Dark</th><th scope="col">Cloud by hour</th><th scope="col" class="n">Cloud</th><th scope="col" class="n">Low / mid / high</th><th scope="col" class="n">Humidity (max)</th><th scope="col" class="n">Wind / gust (m/s)</th><th scope="col" class="n">Rain chance</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/**
 * Fill el with the weather of a site. opts: { name, dark ([[start, end]] dark intervals, observability.js), fmt
 * ({ hm, day } in the site's zone), forecast (true: fetch Open-Meteo) }. Resolves to the forecast series (or null).
 */
export async function drawWeather(el, site, { name = 'the site', dark = [], fmt, forecast = true } = {}) {
  const links = W.weatherLinks(site);
  el.innerHTML = `<div class="wx-grid">${satelliteHtml(site, name, fmt)}<div class="wx-side"><h3>Forecast for the dark hours</h3><div class="wx-fc"><p class="note">Loading the forecast…</p></div>`
    + `<h3>Seeing and transparency (7Timer!)</h3><a href="${esc(W.sevenTimerImage(site))}" target="_blank" rel="noopener noreferrer"><img class="wx-7t" src="${esc(W.sevenTimerImage(site))}" alt="7Timer! ASTRO forecast for ${esc(name)}: cloud cover, seeing, transparency, humidity and wind for three days" width="580" height="230" loading="lazy" onerror="this.closest('a').replaceWith('7Timer! did not answer.')"></a>`
    + `<p class="note">7Timer!'s ASTRO product (NOAA GFS), times in UTC from the run named on the chart.</p>`
    + `<h3>More</h3><ul class="plain">${links.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a> <span class="hint inline">${esc(l.note)}</span></li>`).join('')}</ul></div></div>`;
  const box = el.querySelector('.wx-fc');
  if (!forecast) { box.innerHTML = ''; return null; }
  const F = await loadForecast(site);
  if (!F) { box.innerHTML = '<p class="note">Open-Meteo did not answer; the satellite image and the links still work.</p>'; return null; }
  box.innerHTML = nightsHtml(W.nights(F, dark), fmt)
    + `<p class="note">Open-Meteo's hourly forecast (weather data by <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo.com</a>, CC BY 4.0) at ${num(F.elevation)} m; cloud as the mean over the dark hours (Sun below the planner's limit), humidity, wind and rain chance as their highest. A forecast, not a promise: look at the satellite image before you go.</p>`;
  return F;
}
