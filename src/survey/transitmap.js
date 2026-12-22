// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The picture of every transit of a planet (transitMap, src/core/alltransits.js): a row per transit, earliest at the
// top, hours from mid-transit across, the flux as colour (blue: dimmer than the star's level, orange: brighter). A pure
// render function taking a theme, for the screen and the saved figure alike.
import { niceTicks } from '../ui/lightcurve.js';

const hex = (c) => { const m = /^#(..)(..)(..)$/.exec(c); return m ? m.slice(1).map((x) => parseInt(x, 16)) : [128, 128, 128]; }, dark = (th) => { const [r, g, b] = hex(th.bg); return 0.3 * r + 0.59 * g + 0.11 * b < 128; };
// diverging: two hues with a neutral middle, chosen for the ground they are drawn on
const POLES = { dark: { mid: [38, 43, 56], dip: [120, 205, 255], up: [255, 160, 80] }, light: { mid: [240, 240, 240], dip: [8, 72, 140], up: [190, 85, 0] } };
/** The colour of a flux (ppm) when the scale ends at ±full. */
export function fluxColour(v, full, isDark) { const P = isDark ? POLES.dark : POLES.light, x = Math.max(-1, Math.min(1, v / full)), to = x < 0 ? P.dip : P.up, a = Math.abs(x); return P.mid.map((m, i) => Math.round(m + (to[i] - m) * a)); }
export const missionColour = (th, m) => th[{ TESS: 'model', Kepler: 'ok', K2: 'warn' }[m] || 'post'];

const PAD = { l: 58, r: 14, t: 30, b: 40 };
/** The row at height y of a map drawn W × H, or -1. */
export const rowAt = (map, H, y, titled = false) => { const t = PAD.t + (titled ? 20 : 0), k = Math.floor(((y - t) / (H - t - PAD.b)) * map.rows.length); return k >= 0 && k < map.rows.length ? k : -1; };
/** A comfortable height for the rows there are. */
export const mapHeight = (map) => Math.round(Math.max(190, Math.min(620, 80 + map.rows.length * 6)));

export function renderTransitMap(ctx, W, H, map, th, { title = '', selected = -1, t14_h = null } = {}) {
  const R = map.rows, n = R.length, isDark = dark(th), top = PAD.t + (title ? 20 : 0), x0 = PAD.l, w = W - x0 - PAD.r, hh = H - top - PAD.b, rh = hh / n;
  const vals = R.flatMap((r) => r.f.filter((v) => v !== null)).map(Math.abs).sort((a, b) => a - b), full = Math.max(map.depth_ppm || 0, 1.5 * (vals[Math.floor(vals.length * 0.5)] || 1));
  ctx.fillStyle = th.bg; ctx.fillRect(0, 0, W, H); ctx.font = th.font; ctx.textBaseline = 'middle';
  if (title) { ctx.fillStyle = th.strong; ctx.textAlign = 'left'; ctx.fillText(title, x0, 14); }
  // the rows as an image, a pixel per bin, scaled up without smoothing; a bin without data keeps the ground's colour
  const g = hex(th.bg), im = document.createElement('canvas'); im.width = map.columns; im.height = n; const c = im.getContext('2d'), D = c.createImageData(map.columns, n);
  R.forEach((r, j) => r.f.forEach((v, i) => { const q = v === null ? g : fluxColour(v, full, isDark), o = 4 * (j * map.columns + i); D.data[o] = q[0]; D.data[o + 1] = q[1]; D.data[o + 2] = q[2]; D.data[o + 3] = 255; }));
  c.putImageData(D, 0, 0); ctx.imageSmoothingEnabled = false; ctx.drawImage(im, x0, top, w, hh);
  // the mission of each row on the left edge; a line across where the data stop for more than 120 days
  R.forEach((r, j) => { ctx.fillStyle = missionColour(th, r.m); ctx.fillRect(x0 - 8, top + j * rh, 5, Math.max(1, rh + 0.5)); if (j && r.t - R[j - 1].t > 120) { ctx.fillStyle = th.text; ctx.fillRect(x0 - 8, top + j * rh - 0.5, w + 8, 1); } });
  // years
  ctx.fillStyle = th.text; ctx.textAlign = 'right'; let last = null, lastY = -99; R.forEach((r, j) => { const yr = new Date((r.t + 2457000 - 2440587.5) * 864e5).getUTCFullYear(), y = top + (j + 0.5) * rh; if (yr !== last && y - lastY > 14) { ctx.fillText(String(yr), x0 - 13, Math.max(top + 5, y)); lastY = y; } last = yr; });
  const X = (v) => x0 + ((v + map.half_hours) / (2 * map.half_hours)) * w;
  ctx.textAlign = 'center'; for (const v of niceTicks(-map.half_hours, map.half_hours, W < 480 ? 5 : 9)) if (Math.abs(v) <= map.half_hours) { ctx.fillStyle = th.frame; ctx.fillRect(X(v), top + hh, 1, 4); ctx.fillStyle = th.text; ctx.fillText(String(+v.toFixed(2)), X(v), top + hh + 12); }
  ctx.fillText(map.align === 'line' ? 'Time from the linear ephemeris (h)' : 'Time from each measured or expected mid-transit (h)', x0 + w / 2, top + hh + 29);
  if (t14_h > 0) { ctx.strokeStyle = th.strong; ctx.globalAlpha = 0.55; ctx.setLineDash([3, 4]); for (const s of [-0.5, 0.5]) if (t14_h / 2 < map.half_hours) { ctx.beginPath(); ctx.moveTo(X(s * t14_h), top); ctx.lineTo(X(s * t14_h), top + hh); ctx.stroke(); } ctx.setLineDash([]); ctx.globalAlpha = 1; }
  ctx.strokeStyle = th.frame; ctx.strokeRect(x0, top, w, hh);
  if (selected >= 0 && selected < n) { const q = Math.max(3, rh); ctx.strokeStyle = th.star; ctx.lineWidth = 1.5; ctx.strokeRect(x0 - 9, top + (selected + 0.5) * rh - q / 2, w + 10, q); ctx.lineWidth = 1; }
  // keys: the missions on the left, the colour scale on the right
  let kx = x0; ctx.textAlign = 'left'; const ky = top - 12; for (const m of Object.keys(map.transits)) { ctx.fillStyle = missionColour(th, m); ctx.fillRect(kx, ky - 4, 8, 8); ctx.fillStyle = th.text; const s = `${m} ${map.transits[m]}`; ctx.fillText(s, kx + 12, ky); kx += 24 + ctx.measureText(s).width; }
  const bw = W < 480 ? 50 : 90, amt = (v) => (v >= 10000 ? `${(v / 1e4).toFixed(1)}%` : `${+v.toPrecision(2)} ppm`), rt = `+${amt(full)}`, lt = `−${amt(full)}`, rx = x0 + w - ctx.measureText(rt).width, bx = rx - bw - 5, lx = bx - 5 - ctx.measureText(lt).width;
  if (lx > kx) { ctx.fillStyle = th.text; ctx.fillText(rt, rx, ky); ctx.fillText(lt, lx, ky); for (let i = 0; i < bw; i++) { const q = fluxColour((2 * i / (bw - 1) - 1) * full, full, isDark); ctx.fillStyle = `rgb(${q.join(',')})`; ctx.fillRect(bx + i, ky - 5, 1.5, 10); } }
}
/** The numbers behind the picture: a line per row, a column per bin. */
export function transitMapCsv(map) {
  const dx = (2 * map.half_hours) / map.columns;
  return `# relative flux minus 1 in ppm, in bins of hours from ${map.align === 'line' ? 'the linear ephemeris' : 'each measured mid-transit'}\nmission,sector,orbit,bjd_tdb_linear,transits_in_row,oc_min,noise_ppm_per_bin,${Array.from({ length: map.columns }, (_, i) => (-map.half_hours + (i + 0.5) * dx).toFixed(3)).join(',')}\n` + map.rows.map((r) => [r.m, r.s ?? '', r.e, (r.t + 2457000).toFixed(5), r.n, r.oc ?? '', r.noise ?? '', ...r.f.map((v) => v ?? '')].join(',')).join('\n') + '\n';
}
