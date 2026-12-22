// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The cloud climate of an observatory, drawn (public/climate/<id>.json from tools/weather/build_climate.mjs, method in
// src/core/skyclimate.js and docs/guide/weather.md): every past night's cloud folded on the day of the year (faint
// dots), the weekly median and quartiles of the primary source (band and line), the other source's median (dashed),
// this year's last nights and the forecast's next nights over them, and today. climateSvg is a pure function of its
// data and a theme, so the screen and a saved figure share it; the page adds a tooltip per week.
import { calendarDay, weekOf } from '../core/skyclimate.js';
import { esc } from '../search/format.js';

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MDAY = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
export const THEME = { line: 'var(--model)', band: 'var(--model)', other: 'var(--star)', dots: 'var(--faint)', recent: 'var(--text)', forecast: 'var(--post)', today: 'var(--dim)', grid: 'var(--line)', axis: 'var(--lab, var(--dim))', surface: 'var(--panel)' };
// drawn at the width of its box (w, 340 to 1200 px) so that its text keeps its size on a phone; the tooltips read w back
const clampW = (w) => Math.round(Math.max(340, Math.min(1200, w || 900)));
const geom = (w) => {
  const G = { w: clampW(w), h: w < 600 ? 240 : 300, l: 58, r: 12, t: 14, b: 34 };
  return { G, X: (doy) => G.l + (doy - 1) / 365 * (G.w - G.l - G.r), Y: (c) => G.t + (1 - c / 100) * (G.h - G.t - G.b),
    month: (i) => ((G.w - G.l - G.r) / 12 < 30 ? MONTH[i][0] : MONTH[i]) };
};
const weekMid = (i) => i * 7 + 4;                                                  // day of the year at the middle of week i+1
const path = (pts) => pts.map(([x, y], i) => `${i && pts[i - 1] ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');

/** The past nights as [doy, cloud] from a source's daily series. */
export function foldedNights(src) {
  const out = [];
  src.daily.forEach((c, k) => { if (c !== null) out.push([calendarDay(src.firstJd + k).doy, c]); });
  return out;
}

/**
 * The chart as SVG text. clim: the site's climate file; recent, forecast: [{ jd (evening), cloud }]; today: JD.
 * T: the colours (THEME: CSS tokens on screen, plain colours for a saved figure); w: the width in px.
 */
export function climateSvg(clim, { recent = [], forecast = [], today = null, T = THEME, w = 900 } = {}) {
  const { G, X, Y, month } = geom(w);
  const P = clim.sources[clim.primary], other = Object.keys(clim.sources).find((k) => k !== clim.primary), Q = other ? clim.sources[other] : null;
  const out = [`<svg viewBox="0 0 ${G.w} ${G.h}" class="clim-svg" role="img" aria-labelledby="clim-title clim-desc" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif" font-size="12">`,
    `<title id="clim-title">Night cloud cover through the year at ${esc(clim.name)}</title><desc id="clim-desc">Each past night's mean cloud cover (${esc(P.short)}, ${P.years[0]} to ${P.years[1]}) by day of the year, with the weekly median and the middle half of nights; the clearest months are ${clim.clearest.map((i) => MONTH[i]).join(', ')}.</desc>`];
  for (const c of [0, 20, 50, 80, 100]) out.push(`<line x1="${G.l}" x2="${G.w - G.r}" y1="${Y(c)}" y2="${Y(c)}" stroke="${T.grid}" stroke-width="1"${c === 20 ? ' stroke-dasharray="2 3"' : ''}/><text x="${G.l - 6}" y="${Y(c) + 4}" text-anchor="end" fill="${T.axis}">${c}%</text>`);
  MDAY.forEach((d, i) => out.push(`<line x1="${X(d + 1)}" x2="${X(d + 1)}" y1="${G.t}" y2="${G.h - G.b}" stroke="${T.grid}" stroke-width="1"/><text x="${X(d + 16)}" y="${G.h - G.b + 16}" text-anchor="middle" fill="${T.axis}">${month(i)}</text>`));
  out.push(`<text x="${G.l + 4}" y="${Y(20) - 4}" fill="${T.axis}" font-size="11">clear below 20%</text>`);
  out.push(`<text transform="translate(12 ${(G.t + G.h - G.b) / 2}) rotate(-90)" text-anchor="middle" fill="${T.axis}">Night cloud cover (%)</text>`);
  out.push(`<g fill="${T.dots}" fill-opacity="0.35">${foldedNights(P).map(([d, c]) => `<circle cx="${X(d).toFixed(1)}" cy="${Y(c).toFixed(1)}" r="1.4"/>`).join('')}</g>`);
  const wk = P.weeks.map((w, i) => (w.n ? [X(weekMid(i)), w] : null));
  const top = wk.filter(Boolean).map(([x, w]) => [x, Y(w.q75)]), bot = wk.filter(Boolean).map(([x, w]) => [x, Y(w.q25)]).reverse();
  out.push(`<path d="${path(top)}${path(bot).replace(/^M/, 'L')}Z" fill="${T.band}" fill-opacity="0.16" stroke="none"/>`);
  out.push(`<path d="${path(wk.filter(Boolean).map(([x, w]) => [x, Y(w.median)]))}" fill="none" stroke="${T.line}" stroke-width="2" stroke-linejoin="round"/>`);
  if (Q) out.push(`<path d="${path(Q.weeks.map((w, i) => (w.n ? [X(weekMid(i)), Y(w.median)] : null)).filter(Boolean))}" fill="none" stroke="${T.other}" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round"/>`);
  if (today) out.push(`<line x1="${X(calendarDay(today).doy)}" x2="${X(calendarDay(today).doy)}" y1="${G.t}" y2="${G.h - G.b}" stroke="${T.today}" stroke-width="1.5"/><text x="${X(calendarDay(today).doy) + (X(calendarDay(today).doy) > G.w - G.r - 40 ? -4 : 4)}" y="${G.t + 10}"${X(calendarDay(today).doy) > G.w - G.r - 40 ? ' text-anchor="end"' : ''} fill="${T.axis}" font-size="11">today</text>`);
  const ring = `stroke="${T.surface}" stroke-width="2"`;
  out.push(`<g fill="${T.recent}" ${ring}>${recent.filter((n) => Number.isFinite(n.cloud)).map((n) => `<circle cx="${X(calendarDay(n.jd).doy).toFixed(1)}" cy="${Y(n.cloud).toFixed(1)}" r="4.5"><title>${esc(n.label || '')}: ${Math.round(n.cloud)}%</title></circle>`).join('')}</g>`);
  out.push(`<g fill="${T.forecast}" ${ring}>${forecast.filter((n) => Number.isFinite(n.cloud)).map((n) => { const x = X(calendarDay(n.jd).doy), y = Y(n.cloud); return `<path d="M${x.toFixed(1)},${(y - 6).toFixed(1)}l6,6l-6,6l-6,-6Z"><title>${esc(n.label || '')}: ${Math.round(n.cloud)}% forecast</title></path>`; }).join('')}</g>`);
  out.push('</svg>');
  return out.join('');
}

const pct = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : `${Math.round(x)}%`);
/** The legend (HTML, text in text tokens, a mark beside each name). */
export function legendHtml(clim, { recent, forecast }) {
  const P = clim.sources[clim.primary], other = Object.keys(clim.sources).find((k) => k !== clim.primary), Q = other ? clim.sources[other] : null;
  const item = (mark, label) => `<span class="clim-key">${mark}${label}</span>`;
  return `<div class="clim-legend">${[
    item('<i class="k-line"></i>', `${esc(P.short)}: median of the week, ${P.years[0]}–${P.years[1]}`),
    item('<i class="k-band"></i>', 'middle half of nights'),
    item('<i class="k-dot"></i>', 'each past night'),
    Q ? item('<i class="k-dash"></i>', `${esc(Q.short)}: median`) : '',
    recent ? item('<i class="k-recent"></i>', 'this year, the last nights') : '',
    forecast ? item('<i class="k-fc"></i>', 'forecast, the next nights') : '',
  ].join('')}</div>`;
}

/** Wire a tooltip on the chart: the week under the pointer, its numbers from each source. */
export function wireTooltip(box, clim) {
  const svg = box.querySelector('svg'), tip = box.querySelector('.clim-tip');
  if (!svg || !tip) return;
  const keys = [clim.primary, ...Object.keys(clim.sources).filter((k) => k !== clim.primary)], { G } = geom(svg.viewBox.baseVal.width);
  const show = (ev) => {
    const r = svg.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * G.w;
    if (x < G.l || x > G.w - G.r) { tip.hidden = true; return; }
    const doy = Math.max(1, Math.min(365, Math.round((x - G.l) / (G.w - G.l - G.r) * 365 + 1))), w = weekOf(doy) - 1;
    const d0 = new Date(Date.UTC(2025, 0, 1 + w * 7)), d1 = new Date(Date.UTC(2025, 0, w === 51 ? 365 : 7 + w * 7));
    const f = (d) => `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
    tip.innerHTML = `<b>Week ${w + 1}, ${f(d0)}–${f(d1)}</b>${keys.map((k) => { const s = clim.sources[k].weeks[w]; return `<div>${esc(clim.sources[k].short)}: ${pct(s.clear * 100)} clear, ${pct(s.usable * 100)} under 50%, median ${pct(s.median)} <span class="hint inline">(${s.n} nights)</span></div>`; }).join('')}`;
    tip.hidden = false;
    const px = ev.clientX - box.getBoundingClientRect().left;
    tip.style.left = `${Math.min(Math.max(0, px + 12), box.clientWidth - tip.offsetWidth)}px`;
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => { tip.hidden = true; });
}

/** This week's climatology in words: the historical prediction beside the forecast. */
export function weekText(clim, jd) {
  const w = weekOf(calendarDay(jd).doy) - 1, P = clim.sources[clim.primary], s = P.weeks[w];
  return `In this week of the year, ${pct(s.clear * 100)} of nights were clear (mean cloud under ${clim.clearBelow}% over the dark hours) and ${pct(s.usable * 100)} under ${clim.usableBelow}%, median ${pct(s.median)}, from ${s.n} nights of ${P.years[0]}–${P.years[1]} (${esc(P.short)}).`;
}

// ---- every night of the record as a calendar: a row per year, a cell per night, its colour the night's cloud
const CAL = (w) => ({ w: clampW(w), l: 46, r: 14, t: 16, row: 15 });
/** The nights of the primary source by year: { years: [y], cells: [{ year, doy, jd, cloud }] }. */
export function calendarCells(clim) {
  const P = clim.sources[clim.primary], cells = [];
  P.daily.forEach((c, k) => { const jd = P.firstJd + k, d = calendarDay(jd); if (d.year >= P.years[0] && d.year <= P.years[1]) cells.push({ year: d.year, doy: d.doy, jd, cloud: c }); });
  const years = [...new Set(cells.map((x) => x.year))].sort();
  return { years, cells };
}
/** SVG text of the calendar. colour(cloud) → a fill (cloudColour of weatherpanel.js on screen); w: the width in px. */
export function calendarSvg(clim, colour, w = 900) {
  const C = CAL(w), { month } = geom(w), { years, cells } = calendarCells(clim), W = C.w - C.l - C.r, cw = W / 366, H = C.t + years.length * C.row + 4;
  const out = [`<svg viewBox="0 0 ${C.w} ${H}" class="cal-svg" role="img" aria-label="Every night's cloud at ${esc(clim.name)}, ${years[0]} to ${years[years.length - 1]}, a row per year" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif" font-size="11"${cw >= 1.5 ? ' shape-rendering="crispEdges"' : ''}>`];
  MDAY.forEach((d, i) => out.push(`<text x="${(C.l + d * cw + 2).toFixed(1)}" y="11" fill="var(--lab, var(--dim))">${month(i)}</text>`));
  years.forEach((y, j) => out.push(`<text x="${C.l - 5}" y="${C.t + j * C.row + C.row - 4}" text-anchor="end" fill="var(--lab, var(--dim))">${y}</text>`));
  for (const x of cells) out.push(`<rect x="${(C.l + (x.doy - 1) * cw).toFixed(2)}" y="${C.t + years.indexOf(x.year) * C.row}" width="${(cw + 0.25).toFixed(2)}" height="${C.row - 2}" fill="${colour(x.cloud)}"/>`);
  out.push('</svg>');
  return out.join('');
}
/** Its tooltip: the night under the pointer. */
export function wireCalendar(box, clim) {
  const svg = box.querySelector('svg'), tip = box.querySelector('.cal-tip'); if (!svg || !tip) return;
  const C = CAL(svg.viewBox.baseVal.width), { years, cells } = calendarCells(clim), by = new Map(cells.map((x) => [`${x.year}-${x.doy}`, x])), W = C.w - C.l - C.r;
  const show = (ev) => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * C.w, py = (ev.clientY - r.top) / r.height * (C.t + years.length * C.row + 4);
    const doy = Math.floor((px - C.l) / W * 366) + 1, j = Math.floor((py - C.t) / C.row), x = by.get(`${years[j]}-${doy}`);
    if (!x) { tip.hidden = true; return; }
    const d = new Date((x.jd - 2440587.5) * 864e5);
    tip.innerHTML = `<b>Night of ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]} ${x.year}</b><div>${x.cloud === null ? 'no value' : `cloud ${x.cloud}% over the dark hours`}</div>`;
    tip.hidden = false;
    const bx = ev.clientX - box.getBoundingClientRect().left;
    tip.style.left = `${Math.max(0, Math.min(box.clientWidth - tip.offsetWidth, bx + 12))}px`;
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => { tip.hidden = true; });
}
