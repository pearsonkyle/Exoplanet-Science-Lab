// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The forecast of a site hour by hour over its 8 days (Open-Meteo, src/plan/weather.js readForecast): three panels
// on one time axis, each with its own scale (never two scales on one panel): cloud (the total as a line over the low,
// mid and high layers as strips), humidity (with the dew point's distance from the temperature, where dew forms), and
// wind with its gusts. Nights shaded (the dark intervals given), now marked. A pure function of its data and the
// colours (CSS tokens), so a saved figure can share it; the page adds the crosshair (wireMeteogram).
import { esc } from '../search/format.js';
import { cloudColour } from '../plan/weatherpanel.js';

const BASE = { w: 900, l: 46, r: 14, t: 22, panel: [110, 70, 70], gap: 32, strip: 12 };
// drawn at the width of its box (w, 340 to 1200 px), so its text keeps its size on a phone; the tooltip reads w back
const geom = (w) => ({ ...BASE, w: Math.round(Math.max(340, Math.min(1200, w || 900))) });
const fin = Number.isFinite;

/** SVG text. F: the forecast series; dark: [[start, end]]; now: JD; fmt: { hm, day } in the site's zone; w: the width in px. */
export function meteogramSvg(F, { dark = [], now = null, fmt, w = 900 }) {
  const G = geom(w);
  const t0 = F.t[0], t1 = F.t[F.t.length - 1], W = G.w - G.l - G.r;
  const X = (t) => G.l + (t - t0) / (t1 - t0) * W;
  const tops = []; let y = G.t; for (const h of G.panel) { tops.push(y); y += h + G.gap; }
  const H = y - G.gap + 22;
  const out = [`<svg viewBox="0 0 ${G.w} ${H}" class="mg-svg" role="img" aria-label="Hourly forecast for 8 days: cloud cover by layer, humidity, wind" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif" font-size="11">`];
  // nights, across all panels
  for (const [s, e] of dark) { const a = Math.max(s, t0), b = Math.min(e, t1); if (b > a) out.push(`<rect x="${X(a).toFixed(1)}" y="${G.t}" width="${(X(b) - X(a)).toFixed(1)}" height="${(y - G.gap - G.t).toFixed(1)}" fill="var(--panel2)"/>`); }
  // day ticks at local midnight (from fmt), labelled with the day
  const days = []; for (let t = Math.ceil(t0 * 24) / 24; t <= t1; t += 1 / 24) if (fmt.hm(t) === '00:00') days.push(t);
  const perDay = (t1 - t0) > 0 ? (G.w - G.l - G.r) / (t1 - t0) : 999, short = perDay < 80, every = perDay < 50 ? 2 : 1;   // narrow: "Wed 9", every other day
  days.forEach((t, k) => out.push(`<line x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="${G.t}" y2="${y - G.gap}" stroke="var(--line2)" stroke-width="1"/>${k % every ? '' : `<text x="${(X(t) + 4).toFixed(1)}" y="${(y - G.gap + 14).toFixed(1)}" fill="var(--lab, var(--dim))">${esc(short ? fmt.day(t).replace(/^(\w+),? (\d+).*/, '$1 $2') : fmt.day(t).replace(/ \d{4}$/, ''))}</text>`}`));
  const line = (key, top, h, max, colour, width = 2, dash = '') => {
    let d = '', on = false;
    F.t.forEach((t, i) => { const v = F[key][i]; if (fin(v)) { d += `${on ? 'L' : 'M'}${X(t).toFixed(1)},${(top + h - Math.max(0, Math.min(max, v)) / max * h).toFixed(1)}`; on = true; } else on = false; });
    return `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  };
  const axis = (top, h, ticks, unit, title) => ticks.map(([v, max]) => `<line x1="${G.l}" x2="${G.w - G.r}" y1="${(top + h - v / max * h).toFixed(1)}" y2="${(top + h - v / max * h).toFixed(1)}" stroke="var(--line)" stroke-width="1"/><text x="${G.l - 5}" y="${(top + h - v / max * h + 4).toFixed(1)}" text-anchor="end" fill="var(--lab, var(--dim))">${v}${unit}</text>`).join('')
    + `<text x="${G.l}" y="${top - 8}" fill="var(--text)" font-weight="600">${esc(title)}</text>`;
  // 1. cloud: three strips (low, mid, high) along the bottom, the total as a line
  {
    const top = tops[0], h = G.panel[0], sh = G.strip, ch = h - 3 * sh - 4;
    out.push(axis(top, ch, [[0, 100], [50, 100], [100, 100]], '%', F.summit ? 'Cloud above the summit (mid and high layers)' : 'Cloud cover'));
    ['high', 'mid', 'low'].forEach((k, j) => {
      const yy = top + ch + 4 + j * sh;
      out.push(`<text x="${G.l - 5}" y="${yy + sh - 2}" text-anchor="end" fill="var(--lab, var(--dim))" font-size="11">${k}</text>`);
      F.t.forEach((t, i) => { if (i < F.t.length - 1) out.push(`<rect x="${X(t).toFixed(1)}" y="${yy}" width="${(X(F.t[i + 1]) - X(t) + 0.3).toFixed(1)}" height="${sh - 1}" fill="${cloudColour(F[k][i])}"/>`); });
    });
    out.push(line('cloud', top, ch, 100, 'var(--model)'));
  }
  // 2. humidity
  { const top = tops[1], h = G.panel[1]; out.push(axis(top, h, [[0, 100], [50, 100], [100, 100]], '%', 'Humidity')); out.push(line('rh', top, h, 100, 'var(--post)')); }
  // 3. wind and gusts (m/s), the scale from the forecast's highest gust
  { const top = tops[2], h = G.panel[2], max = Math.max(10, Math.ceil(Math.max(...F.gust.filter(fin), ...F.wind.filter(fin)) / 5) * 5);
    out.push(axis(top, h, [[0, max], [max / 2, max], [max, max]], '', 'Wind and gusts (m/s)')); out.push(line('gust', top, h, max, 'var(--star)', 1.5, '4 3')); out.push(line('wind', top, h, max, 'var(--star)')); }
  if (now && now > t0 && now < t1) out.push(`<line x1="${X(now).toFixed(1)}" x2="${X(now).toFixed(1)}" y1="${G.t}" y2="${y - G.gap}" stroke="var(--text)" stroke-width="1.5"/><text x="${(X(now) + 4).toFixed(1)}" y="${G.t + 10}" fill="var(--text)" font-size="11">now</text>`);
  out.push(`<line class="mg-x" x1="0" x2="0" y1="${G.t}" y2="${y - G.gap}" stroke="var(--text)" stroke-width="1" visibility="hidden"/>`);
  out.push('</svg>');
  return out.join('');
}

/** The crosshair and its tooltip: the hour under the pointer and every value at it. */
export function wireMeteogram(box, F, fmt) {
  const svg = box.querySelector('svg'), tip = box.querySelector('.mg-tip'), cross = svg && svg.querySelector('.mg-x');
  if (!svg || !tip) return;
  const G = geom(svg.viewBox.baseVal.width);
  const t0 = F.t[0], t1 = F.t[F.t.length - 1], W = G.w - G.l - G.r, v = (x, d = 0, u = '') => (fin(x) ? `${x.toFixed(d)}${u}` : '—');
  const show = (ev) => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * G.w;
    if (px < G.l || px > G.w - G.r) { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); return; }
    const i = Math.max(0, Math.min(F.t.length - 1, Math.round((t0 + (px - G.l) / W * (t1 - t0) - t0) * 24))), t = F.t[i];
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${esc(fmt.day(t))} ${esc(fmt.hm(t))}</b><div>Cloud ${v(F.cloud[i], 0, '%')}${F.summit ? ` (with the low layer ${v(F.total[i], 0, '%')})` : ''}: low ${v(F.low[i], 0, '%')}, mid ${v(F.mid[i], 0, '%')}, high ${v(F.high[i], 0, '%')}</div><div>Humidity ${v(F.rh[i], 0, '%')}, ${v(F.temp[i], 1, ' °C')}, dew point ${v(F.dew[i], 1, ' °C')}</div><div>Wind ${v(F.wind[i], 1)} m/s, gusts ${v(F.gust[i], 1)}; rain chance ${v(F.pop[i], 0, '%')}</div>`;
    tip.hidden = false;
    const bx = ev.clientX - box.getBoundingClientRect().left;
    tip.style.left = `${Math.max(0, Math.min(box.clientWidth - tip.offsetWidth, bx + (bx > box.clientWidth / 2 ? -tip.offsetWidth - 12 : 12)))}px`;
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
}
