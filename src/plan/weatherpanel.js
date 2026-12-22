// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The weather of a site, drawn: the conditions now, the satellite images of the last hours as a loop, the forecast
// for each night's dark hours, the site's Clear Sky Chart (North America) and all-sky camera where they may be shown,
// 7Timer!'s seeing chart and the links (src/plan/weather.js has the sources and the arithmetic). Shared by the Plan
// page (its "Weather and satellite" box, opened on demand) and the observatory pages (src/observatory/main.js).
// The forecast goes through fetchOr (src/site/net.js): a failure is a notice, not an error.
import { fetchOr } from '../site/net.js';
import * as W from './weather.js';
import { esc } from '../search/format.js';
import clock from '../site/clock.js';

const cache = new Map();
/** Open-Meteo's forecast for a site, read once per page and site: readForecast's series, or null when it did not answer. opts: { past } days. */
export function loadForecast(site, opts = {}) {
  const url = W.forecastUrl(site, opts);
  if (!cache.has(url)) cache.set(url, fetchOr(url, { what: 'The weather forecast (Open-Meteo)', as: 'json', fallback: null, timeout: 20000 }).then((j) => (j ? W.summitView(W.readForecast(j), site) : null)).catch(() => null));
  return cache.get(url);
}

const pct = (x) => (x === null || !Number.isFinite(x) ? '—' : `${Math.round(x)}%`);
const num = (x, d = 0) => (x === null || !Number.isFinite(x) ? '—' : x.toFixed(d));
/** The colour of a cloud cover: the site's accent when clear, its dim grey when overcast (tokens only, every theme). */
export const cloudColour = (c) => (c === null || !Number.isFinite(c) ? 'var(--line)' : `color-mix(in srgb, var(--dim) ${Math.round(c)}%, var(--model))`);
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (d) => (Number.isFinite(d) ? COMPASS[Math.round(((d % 360) + 360) % 360 / 45) % 8] : '');
const nowJd = () => clock.now() / 86400000 + 2440587.5;
const timeText = (fmt, jd, iso) => (fmt ? `${esc(fmt.hm(jd))} ${esc(fmt.day(jd))} (${iso.slice(11, 16)} UTC)` : `${iso.slice(11, 16)} UTC`);

/** The satellite figure: the frames of the last hours (satelliteLoop) stacked, the newest shown; a coastline layer and the site's mark over them. */
export function satelliteHtml(site, name, fmt) {
  const now = nowJd(), S = W.satelliteImage(site, { now }), L = W.satelliteLoop(site, { now }), sat = S.sat;
  const last = L[L.length - 1], t = Date.parse(last.time) / 86400000 + 2440587.5;
  const frames = L.map((f, i) => `<img class="wx-frame" src="${esc(f.image)}" alt="${i === L.length - 1 ? `Latest infrared satellite image around ${esc(name)}: clouds are bright` : ''}" data-time="${esc(f.time)}" width="480" height="480" ${i === L.length - 1 ? '' : 'hidden '}loading="lazy" onerror="this.dataset.bad=1${i === L.length - 1 ? ";this.closest('figure').classList.add('wx-failed')" : ''}">`).join('');
  return `<figure class="wx-sat" data-frames="${L.length}"><div class="wx-img">${frames}`
    + `<img class="wx-coast" src="${esc(S.coast)}" alt="" width="480" height="480" loading="lazy" onerror="this.remove()"><span class="wx-mark" aria-hidden="true"></span><span class="wx-stamp" aria-live="off"></span></div>`
    + `<div class="wx-play"><button type="button" class="btn sm wx-toggle" aria-pressed="false">Play the last ${Math.round((L.length - 1) * 20 / 60 * 10) / 10} h</button><input type="range" class="wx-pos" min="0" max="${L.length - 1}" value="${L.length - 1}" aria-label="Frame"></div>`
    + `<figcaption>Infrared, the newest of ${timeText(fmt, t, last.time)}; ${(S.box[2] - S.box[0]).toFixed(0)}° of latitude around the site (marked), bright where cloud tops are cold: clouds by day and night. ${esc(sat.name)}; ${esc(sat.credit)}. <a href="${esc(sat.viewer)}" target="_blank" rel="noopener noreferrer">Longer loops and other bands</a>.<span class="wx-fail-note"> The satellite service did not answer.</span></figcaption></figure>`;
}

/** Make a satellite figure's loop play: the button starts and stops it, the slider picks a frame. */
export function wireLoop(fig, fmt) {
  if (!fig) return;
  const frames = [...fig.querySelectorAll('.wx-frame')], btn = fig.querySelector('.wx-toggle'), pos = fig.querySelector('.wx-pos'), stamp = fig.querySelector('.wx-stamp');
  let k = frames.length - 1, timer = null;
  const show = (i) => {
    k = i; frames.forEach((f, j) => { f.hidden = j !== i; if (j === i && f.loading === 'lazy') f.loading = 'eager'; });
    pos.value = i; const iso = frames[i].dataset.time, jd = Date.parse(iso) / 86400000 + 2440587.5;
    stamp.textContent = fmt ? `${fmt.hm(jd)} ${fmt.day(jd)}` : `${iso.slice(11, 16)} UTC`;
  };
  const next = () => { let i = k; for (let n = 0; n < frames.length; n++) { i = (i + 1) % frames.length; if (!frames[i].dataset.bad) break; } show(i); };
  const stop = () => { clearInterval(timer); timer = null; btn.setAttribute('aria-pressed', 'false'); btn.textContent = btn.dataset.label; };
  btn.dataset.label = btn.textContent;
  btn.addEventListener('click', () => {
    if (timer) return stop();
    frames.forEach((f) => { f.loading = 'eager'; });                                 // fetch the older frames only when asked
    btn.setAttribute('aria-pressed', 'true'); btn.textContent = 'Pause'; timer = setInterval(next, 600);
  });
  pos.addEventListener('input', () => { stop(); show(+pos.value); });
  show(k);
}

/** The conditions now (Open-Meteo's current values) as a row of figures. */
export function currentHtml(F, fmt) {
  const c = F && F.current;
  if (!c) return '<p class="note">Open-Meteo gave no current values.</p>';
  const items = [['Cloud', `${pct(c.cloud)}`, F.summit ? `${W.skyWord(c.cloud)}; ${pct(c.total)} with the low layer` : W.skyWord(c.cloud)], ['Temperature', `${num(c.temp, 1)} °C`, `dew point ${num(c.dew, 1)} °C`], ['Humidity', pct(c.rh), ''],
    ['Wind', `${num(c.wind, 1)} m/s`, `${compass(c.dir)}, gusts ${num(c.gust, 1)}`], ['Pressure', `${num(c.pressure)} hPa`, 'at the site'], ['Rain', `${num(c.rain, 1)} mm`, 'last 15 min']];
  return `<dl class="wx-now">${items.map(([k, v, h]) => `<div><dt>${k}</dt><dd>${esc(v)}${h ? `<span class="hint">${esc(h)}</span>` : ''}</dd></div>`).join('')}</dl>`
    + `<p class="note">Modelled at ${num(F.elevation)} m for ${fmt ? esc(`${fmt.hm(c.t)} ${fmt.day(c.t)}`) : 'now'}: a weather model's value, not a station's reading.</p>`;
}

/** The nights' forecast as a table, with an hourly strip of the cloud cover over the dark hours. fmt: { hm(jd), day(jd) } in the site's zone. clim(jd) → the week's climatology or null. */
export function nightsHtml(N, fmt, clim = null) {
  if (!N.length) return '<p class="note">The forecast does not reach the dark hours of these nights.</p>';
  const rows = N.map((n) => { const C = clim && clim(n.start);
    return `<tr><th scope="row">${esc(fmt.day(n.start))}</th><td class="n">${fmt.hm(n.start)}–${fmt.hm(n.end)}${n.covered < 0.99 ? '<span class="hint">part forecast</span>' : ''}</td>`
    + `<td><span class="wx-strip" role="img" aria-label="Cloud cover by hour: ${n.hours.map((h) => pct(h.cloud)).join(', ')}">${n.hours.map((h) => `<i style="background:${cloudColour(h.cloud)}" title="${fmt.hm(h.t)}: ${pct(h.cloud)}"></i>`).join('')}</span></td>`
    + `<td class="n"><b>${pct(n.cloud)}</b><span class="hint">${esc(W.skyWord(n.cloud))}</span></td>${clim ? `<td class="n">${C && C.clear !== null ? pct(100 * C.clear) : '—'}<span class="hint">${C && C.median !== null ? `median ${pct(C.median)}` : ''}</span></td>` : ''}<td class="n">${pct(n.low)} / ${pct(n.mid)} / ${pct(n.high)}</td><td class="n">${pct(n.rh)}</td><td class="n">${num(n.wind)} / ${num(n.gust)}</td><td class="n">${pct(n.pop)}</td></tr>`; }).join('');
  return `<div class="tbl"><table class="wx-nights"><thead><tr><th scope="col">Night of</th><th scope="col" class="n">Dark</th><th scope="col">Cloud by hour</th><th scope="col" class="n">Cloud</th>${clim ? '<th scope="col" class="n" title="The fraction of clear nights (mean cloud under 20%) in this week of past years">Usually clear</th>' : ''}<th scope="col" class="n">Low / mid / high</th><th scope="col" class="n">Humidity (max)</th><th scope="col" class="n">Wind / gust (m/s)</th><th scope="col" class="n">Rain chance</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The Clear Sky Chart of a site (csc.json entry), as its own snippet: the image linked to its page. */
export function cscHtml(c) {
  if (!c) return '';
  return `<h3>Clear Sky Chart</h3><a class="wx-csc" href="${esc(c.page)}" target="_blank" rel="noopener noreferrer"><img src="${esc(c.image)}" alt="Clear Sky Chart for ${esc(c.name)}: cloud cover, transparency, seeing, darkness, wind, humidity and temperature by hour" loading="lazy" onerror="this.closest('a').replaceWith('The Clear Sky Chart did not answer.')"></a>`
    + `<p class="note">Attilla Danko's Clear Sky Chart for ${esc(c.name)}${c.km > 0.5 ? `, ${c.km} km away` : ''}, from the Canadian Meteorological Centre's forecast (cleardarksky.com). Dark blue is clear, white overcast.</p>`;
}

/** An all-sky camera's latest image (resources.json image entry that may be shown). */
export function camHtml(img, name) {
  if (!img) return '';
  const host = new URL(img.url).hostname.replace(/^www\./, '');
  return `<h3>All-sky camera</h3><figure class="wx-cam"><a href="${esc(img.page || img.url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(img.url)}" alt="Latest all-sky camera image of ${esc(name)}" loading="lazy" onerror="this.closest('figure').replaceWith('The all-sky camera did not answer.')"></a><figcaption>Live from ${esc(host)}${img.terms ? `, ${esc(img.terms.licence)}` : ''}; the newest image the camera has put up.</figcaption></figure>`;
}

/**
 * Fill el with the weather of a site. opts: { name, dark ([[start, end]] dark intervals, observability.js), fmt
 * ({ hm, day } in the site's zone), forecast (true: fetch Open-Meteo), csc (csc.json entry), cam (all-sky image entry),
 * clim (jd → the week's climatology, skyclimate.js weekStats), past (days of past weather to fetch) }. Resolves to the forecast series (or null).
 */
export async function drawWeather(el, site, { name = 'the site', dark = [], fmt, forecast = true, csc = null, cam = null, clim = null, past = 0 } = {}) {
  const links = W.weatherLinks(site);
  el.innerHTML = `<div class="wx-grid"><div class="wx-left">${satelliteHtml(site, name, fmt)}${camHtml(cam, name)}</div><div class="wx-side"><h3>Now</h3><div class="wx-cur"><p class="note">Loading…</p></div>`
    + cscHtml(csc)
    + `<h3>Seeing and transparency (7Timer!)</h3><a href="${esc(W.sevenTimerImage(site))}" target="_blank" rel="noopener noreferrer"><img class="wx-7t" src="${esc(W.sevenTimerImage(site))}" alt="7Timer! ASTRO forecast for ${esc(name)}: cloud cover, seeing, transparency, humidity and wind for three days" width="580" height="230" loading="lazy" onerror="this.closest('a').replaceWith('7Timer! did not answer.')"></a>`
    + `<p class="note">7Timer!'s ASTRO product (NOAA GFS), times in UTC from the run named on the chart.</p>`
    + `<h3>More</h3><ul class="wx-links">${links.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer"><span>${esc(l.label)} ↗</span><small>${esc(l.note)}</small></a></li>`).join('')}</ul></div></div>`
    + '<div class="wx-night"><h3>Forecast for the dark hours</h3><div class="wx-fc"><p class="note">Loading the forecast…</p></div></div>';   // the full width: nine columns
  wireLoop(el.querySelector('.wx-sat'), fmt);
  const box = el.querySelector('.wx-fc'), cur = el.querySelector('.wx-cur');
  if (!forecast) { box.innerHTML = ''; cur.innerHTML = ''; return null; }
  const F = await loadForecast(site, { past });
  if (!F) { box.innerHTML = '<p class="note">Open-Meteo did not answer; the satellite image and the charts still work.</p>'; cur.innerHTML = ''; return null; }
  cur.innerHTML = currentHtml(F, fmt);
  box.innerHTML = nightsHtml(W.nights(F, dark), fmt, clim)
    + `<p class="note">Open-Meteo's hourly forecast (weather data by <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo.com</a>, CC BY 4.0) at ${num(F.elevation)} m; cloud as the mean over the dark hours${F.summit ? ' (the mid and high layers only: the site stands above the low layer, the sea of clouds; "Low" is that layer, below the telescope)' : ''} (Sun below the planner's limit), humidity, wind and rain chance as their highest.${clim ? ' "Usually clear": the share of clear nights in the same week of past years (the climate below).' : ''} Models can be wrong at summits above the cloud deck: look at the satellite loop before you go.</p>`;
  return F;
}
