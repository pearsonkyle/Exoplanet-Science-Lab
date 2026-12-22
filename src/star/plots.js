// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The Star page's figure: a pure render function (ctx, W, H, data, theme), so screen and export draw the same thing.
import { SPEC_THEME } from '../spectra/plots.js';
import { drawPow10, axisLabel } from '../ui/figstyle.js';

export const SURVEY_COLOURS = { gaia: '#5fd18b', '2mass': '#ff7a59', wise: '#e06c9f', tycho: '#4aa3ff', galex: '#c58cff', sdss: '#f2c14e', ps1: '#d9d05a', johnson: '#7fd6d0', apass: '#9aa7b8', tess: '#ffb454', roman: '#b6e36b' };

/**
 * The spectral energy distribution, lambda F_lambda against wavelength (both logarithmic), and the residuals in
 * magnitudes underneath.
 * d = { wl: [], flux: [] (model spectrum at the observer, W m^-2 micron^-1), title,
 *       points: [{ band, survey, wl (pivot), obs, lo, hi (observed lambda F_lambda and its error bar), model, residual (mag), err (mag), used }],
 *       modelMarks: false leaves out the squares of the model's band magnitudes (the spectrum's line stands for the model),
 *       xp: null | { wl (micron), obs, err, model (lambda F_lambda, the model smoothed to XP's resolution; null before a fit), used } }
 */
export function renderSed(ctx, W, H, d, th = SPEC_THEME) {
  ctx.fillStyle = th.bg; ctx.fillRect(0, 0, W, H); ctx.font = th.font;
  // the key: the surveys in their colours, then the symbols; it wraps under the title on a narrow canvas (a phone)
  const mL = 62, mR = 14, pw0 = W - mL - mR, LH = 15;
  const keys = [...[...new Set(d.points.map((p) => p.survey))].map((s) => ({ t: s, c: SURVEY_COLOURS[s] || th.strong })),
    ...['● measured', ...(d.modelMarks === false ? (d.wl ? ['— model spectrum'] : []) : ['□ model']), ...(d.xp ? ['· XP spectrum'] : []), ...(d.points.some((q) => !q.used) ? ['faint: not fitted'] : [])].map((t) => ({ t, c: th.text }))];
  const rows = [[]]; { let room = pw0 - (d.title ? ctx.measureText(d.title).width + 16 : 0);
    for (const k of keys) { const w = ctx.measureText(k.t).width + 10; if (w > room && rows[rows.length - 1].length) { rows.push([]); room = pw0; } rows[rows.length - 1].push(k); room -= w; } }
  const mT = 24 + LH * (rows.length - 1), mB = 34, gap = 10, hRes = Math.max(60, Math.round(0.24 * (H - mT - mB))), ph = H - mT - mB - hRes - gap, pw = W - mL - mR;
  const xs = d.points.map((p) => p.wl), x0 = Math.min(0.2, ...xs.map((v) => v * 0.7)), x1 = Math.max(6, ...xs.map((v) => v * 1.4));
  const X = (v) => mL + (Math.log(v / x0) / Math.log(x1 / x0)) * pw;
  let yMax = 0; for (const p of d.points) { if (p.obs > yMax) yMax = p.obs; if (p.model > yMax) yMax = p.model; } if (d.wl) for (let i = 0; i < d.wl.length; i++) if (d.wl[i] >= x0 && d.wl[i] <= x1) yMax = Math.max(yMax, d.wl[i] * d.flux[i]);
  if (!(yMax > 0)) yMax = 1; let yMin = Infinity; for (const p of d.points) for (const v of [p.lo, p.used ? p.model : NaN]) if (v > 0 && v < yMin) yMin = v;
  const y1 = yMax * 2.2, y0 = Math.min(y1 * 1e-4, Number.isFinite(yMin) ? yMin * 0.4 : Infinity),   // four decades, more when a far-infrared band needs them
    Y = (v) => mT + (1 - Math.log(Math.max(v, y0 * 1e-3) / y0) / Math.log(y1 / y0)) * ph;
  ctx.strokeStyle = th.grid; ctx.fillStyle = th.text; ctx.lineWidth = 1; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
  for (const v of [0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 10, 20, 30]) { if (v < x0 || v > x1) continue; const x = Math.round(X(v)) + 0.5; ctx.beginPath(); ctx.moveTo(x, mT); ctx.lineTo(x, mT + ph); ctx.moveTo(x, mT + ph + gap); ctx.lineTo(x, mT + ph + gap + hRes); ctx.stroke(); ctx.fillText(String(v), x, H - mB + 5); }
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let e = Math.ceil(Math.log10(y0)); e <= Math.log10(y1); e++) { const y = Math.round(Y(10 ** e)) + 0.5; ctx.beginPath(); ctx.moveTo(mL, y); ctx.lineTo(mL + pw, y); ctx.stroke(); drawPow10(ctx, e, mL - 6, y); }
  ctx.strokeRect(mL + 0.5, mT + 0.5, pw, ph); ctx.strokeRect(mL + 0.5, mT + ph + gap + 0.5, pw, hRes);
  // the model spectrum
  if (d.wl) { ctx.save(); ctx.beginPath(); ctx.rect(mL, mT, pw, ph); ctx.clip(); ctx.strokeStyle = th.model; ctx.lineWidth = 1.2; ctx.beginPath(); let pen = false; for (let i = 0; i < d.wl.length; i++) { if (d.wl[i] < x0 || d.wl[i] > x1) continue; const x = X(d.wl[i]), y = Y(d.wl[i] * d.flux[i]); if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; } } ctx.stroke(); ctx.restore(); }
  // the Gaia XP spectrum: small points (faint where not fitted), the smoothed model through them
  const xc = SURVEY_COLOURS.gaia, x = d.xp;
  if (x) {
    ctx.save(); ctx.beginPath(); ctx.rect(mL, mT, pw, ph); ctx.clip(); ctx.fillStyle = xc;
    for (let i = 0; i < x.wl.length; i++) { if (!(x.obs[i] > 0)) continue; ctx.globalAlpha = x.used[i] ? 0.55 : 0.18; ctx.fillRect(X(x.wl[i]) - 0.8, Y(x.obs[i]) - 0.8, 1.6, 1.6); }
    ctx.globalAlpha = 1;
    if (x.model) { ctx.strokeStyle = th.strong; ctx.lineWidth = 1; ctx.beginPath(); let pen = false; for (let i = 0; i < x.wl.length; i++) { if (!x.used[i]) { pen = false; continue; } const px = X(x.wl[i]), py = Y(x.model[i]); if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; } } ctx.stroke(); }
    ctx.restore();
  }
  // residual panel
  const rMax = Math.max(0.1, ...d.points.filter((p) => p.used).map((p) => Math.abs(p.residual) + p.err)) * 1.15, RY = (v) => mT + ph + gap + (0.5 - v / (2 * rMax)) * hRes;
  ctx.strokeStyle = th.star || th.text; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(mL, Math.round(RY(0)) + 0.5); ctx.lineTo(mL + pw, Math.round(RY(0)) + 0.5); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = th.text; ctx.textAlign = 'right'; for (const v of [-rMax / 1.15, 0, rMax / 1.15]) ctx.fillText((v > 0 ? '+' : '') + v.toFixed(2), mL - 6, RY(v));
  if (x && x.model) {   // XP residuals in magnitudes, -2.5 log10(obs / model), clipped to the panel
    ctx.save(); ctx.beginPath(); ctx.rect(mL, mT + ph + gap, pw, hRes); ctx.clip(); ctx.fillStyle = xc; ctx.globalAlpha = 0.5;
    for (let i = 0; i < x.wl.length; i++) if (x.used[i] && x.obs[i] > 0 && x.model[i] > 0) ctx.fillRect(X(x.wl[i]) - 0.8, RY(-2.5 * Math.log10(x.obs[i] / x.model[i])) - 0.8, 1.6, 1.6);
    ctx.restore(); ctx.globalAlpha = 1;
  }
  for (const p of d.points) {
    const c = SURVEY_COLOURS[p.survey] || th.strong, x = X(p.wl); ctx.globalAlpha = p.used ? 1 : 0.35;
    ctx.save(); ctx.beginPath(); ctx.rect(mL, mT, pw, ph); ctx.clip();   // a point below the flux axis stays out of the residual panel
    ctx.strokeStyle = c; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(x, Y(p.lo)); ctx.lineTo(x, Y(p.hi)); ctx.stroke();
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, Y(p.obs), 3.6, 0, 2 * Math.PI); ctx.fill();
    if (p.used && d.modelMarks !== false) { ctx.strokeStyle = th.strong; ctx.lineWidth = 1.2; ctx.strokeRect(x - 4.5, Y(p.model) - 4.5, 9, 9); }
    ctx.restore();
    if (!p.used) continue;   // a band left out of the fit has no model point and no residual
    ctx.strokeStyle = c; ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(x, RY(p.residual - p.err)); ctx.lineTo(x, RY(p.residual + p.err)); ctx.stroke(); ctx.beginPath(); ctx.arc(x, RY(p.residual), 3, 0, 2 * Math.PI); ctx.fill();
  }
  ctx.globalAlpha = 1; ctx.lineWidth = 1; ctx.fillStyle = th.text; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText('Wavelength (µm)', mL + pw / 2, H - 4);
  ctx.save(); ctx.translate(13, mT + ph / 2); ctx.rotate(-Math.PI / 2); ctx.fillText('λFλ (W m⁻²)', 0, 0); ctx.restore();
  ctx.save(); ctx.translate(13, mT + ph + gap + hRes / 2); ctx.rotate(-Math.PI / 2); ctx.fillText('Obs. − model (mag)', 0, 0); ctx.restore();
  ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = th.strong; if (d.title) ctx.fillText(d.title, mL, 6);
  ctx.textAlign = 'right';
  rows.forEach((row, r) => { let lx = mL + pw; for (const k of [...row].reverse()) { ctx.fillStyle = k.c; ctx.fillText(k.t, lx, 6 + r * LH); lx -= ctx.measureText(k.t).width + 10; } });
}

const BAND_SCREEN = { G: '#5fd18b', BP: '#4aa3ff', RP: '#ff7a59' }, BAND_PRINT = { G: '#16794a', BP: '#1f5fbf', RP: '#c0392b' };
const axisText = (ctx, th, text, x, y, rot = false) => { ctx.save(); ctx.fillStyle = th.text; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.translate(x, y); if (rot) ctx.rotate(-Math.PI / 2); ctx.fillText(axisLabel(text), 0, 0); ctx.restore(); };
const niceStep = (span, n) => { const r = span / n, p = 10 ** Math.floor(Math.log10(r)), m = r / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; };

/**
 * Gaia DR4 light curve of a star in three panels: the epochs in G, BP and RP against time (each band about its median,
 * brighter up); the periodogram (the bands' average) against period, with our period, DR4's and a published one
 * marked; the epochs folded at our period (each window's mean taken out) with the sinusoid fitted per band.
 * d = { title, tRef (BJD_TDB subtracted on the time axis), bands: { G: { t, mag, err }, ... } (cleanEpochs),
 *       folded: { G: { phase, dmag, err }, ... }, curves: { G: { amp, phaseFaint } } (sinusoid: dmag = amp cos 2π(phase − phaseFaint)),
 *       spectrum: { period: [], power: [] }, period, marks: [{ period, label }], stats: { G: { n, rms } } (mag) }
 */
export function renderRotation(ctx, W, H, d, th = SPEC_THEME) {
  const col = th.bg === '#ffffff' ? BAND_PRINT : BAND_SCREEN, bands = ['G', 'BP', 'RP'].filter((B) => d.bands[B] && d.bands[B].t.length);
  ctx.fillStyle = th.bg; ctx.fillRect(0, 0, W, H); ctx.font = th.font; ctx.lineWidth = 1;
  const mL = 62, mR = 14, gap = 44, pw = W - mL - mR;
  // title, then the legend (each band with its number of epochs and rms), on the title's line when it fits
  const leg = bands.map((B) => ({ t: `● ${B}${d.stats?.[B] ? ` (${d.stats[B].n}, rms ${(1e3 * d.stats[B].rms).toFixed(1)} mmag)` : ''}`, c: col[B] }));
  const legW = leg.reduce((w, k) => w + ctx.measureText(k.t).width + 12, 0), oneLine = ctx.measureText(d.title || '').width + 20 + legW <= pw;
  // on a narrow canvas the legend wraps: one row per line, as many as it needs
  const rows = [[]]; { let w = 0; for (const k of leg) { const kw = ctx.measureText(k.t).width + 12; if (w && w + kw > W - 16) { rows.push([]); w = 0; } rows[rows.length - 1].push(k); w += kw; } }
  const top = oneLine ? 26 : 26 + 16 * rows.length;
  const ph = Math.max(60, (H - top - 3 * gap + 8) / 3), panels = [0, 1, 2].map((k) => ({ x: mL, y: top + k * (ph + gap), w: pw, h: ph }));
  const tx = oneLine || ctx.measureText(d.title || '').width <= W - mL - 8 ? mL : 8;
  ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = th.strong; ctx.fillText(d.title || '', tx, 6);
  if (oneLine) { let lx = mL + pw - legW + 12; for (const k of leg) { ctx.fillStyle = k.c; ctx.fillText(k.t, lx, 6); lx += ctx.measureText(k.t).width + 12; } }
  else rows.forEach((row, r) => { let lx = tx; for (const k of row) { ctx.fillStyle = k.c; ctx.fillText(k.t, lx, 22 + 16 * r); lx += ctx.measureText(k.t).width + 12; } });
  const frame = (p) => { ctx.strokeStyle = th.frame || th.grid; ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w, p.h); };
  const yAxis = (p, lo, hi, Y, fmt) => { const st = niceStep(hi - lo, 4); ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.strokeStyle = th.grid; for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-12; v += st) { const y = Math.round(Y(v)) + 0.5; ctx.beginPath(); ctx.moveTo(p.x, y); ctx.lineTo(p.x + p.w, y); ctx.stroke(); ctx.fillStyle = th.text; ctx.fillText(fmt(v), p.x - 5, y); } };
  // the magnitude range shared by panels 1 and 3: robust, about each band's median
  const dm = []; for (const B of bands) { const L = d.bands[B], m = [...L.mag].sort((a, b) => a - b)[L.mag.length >> 1]; for (const v of L.mag) dm.push(v - m); }
  const srt = dm.sort((a, b) => a - b), q = (x) => srt[Math.min(srt.length - 1, Math.max(0, Math.round(x * (srt.length - 1))))], R = Math.max(0.005, 1.25 * Math.max(Math.abs(q(0.01)), Math.abs(q(0.99))));
  // panel 1: time series
  { const p = panels[0]; let t0 = Infinity, t1 = -Infinity; for (const B of bands) for (const t of d.bands[B].t) { t0 = Math.min(t0, t); t1 = Math.max(t1, t); }
    const pad = 0.02 * (t1 - t0 || 1), X = (t) => p.x + ((t - t0 + pad) / (t1 - t0 + 2 * pad)) * p.w, Y = (v) => p.y + ((v + R) / (2 * R)) * p.h;   // brighter (negative) up
    yAxis(p, -R, R, Y, (v) => (1e3 * v).toFixed(0));
    const st = niceStep(t1 - t0, Math.max(2, Math.min(6, Math.floor(p.w / 60)))); ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = th.text; for (let v = Math.ceil((t0 - d.tRef) / st) * st; v + d.tRef <= t1; v += st) ctx.fillText(String(Math.round(v)), X(v + d.tRef), p.y + p.h + 4);
    ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
    for (const B of bands) { const L = d.bands[B], m = [...L.mag].sort((a, b) => a - b)[L.mag.length >> 1]; ctx.strokeStyle = col[B]; ctx.fillStyle = col[B]; ctx.globalAlpha = 0.85;
      for (let i = 0; i < L.t.length; i++) { const x = X(L.t[i]), y = Y(L.mag[i] - m); ctx.beginPath(); ctx.moveTo(x, Y(L.mag[i] - m - L.err[i])); ctx.lineTo(x, Y(L.mag[i] - m + L.err[i])); ctx.stroke(); ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 2 * Math.PI); ctx.fill(); } }
    ctx.restore(); ctx.globalAlpha = 1; frame(p);
    axisText(ctx, th, `Time (BJD_TDB − ${d.tRef})`, p.x + p.w / 2, p.y + p.h + 32); axisText(ctx, th, 'Δ mag (mmag)', 13, p.y + p.h / 2, true); }
  // panel 2: periodogram against period (log)
  { const p = panels[1], S = d.spectrum; if (S && S.period.length) {
      const P0 = Math.min(...S.period), P1 = Math.max(...S.period), X = (P) => p.x + (Math.log(P / P0) / Math.log(P1 / P0)) * p.w; let pm = 0; for (const v of S.power) pm = Math.max(pm, v); pm = pm * 1.1 || 1; const Y = (v) => p.y + p.h - (v / pm) * p.h;
      yAxis(p, 0, pm, Y, (v) => v.toFixed(2));
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = th.text; ctx.strokeStyle = th.grid;
      for (const v of [0.2, 0.5, 1, 2, 5, 10, 20, 50]) if (v >= P0 && v <= P1) { const x = Math.round(X(v)) + 0.5; ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke(); ctx.fillText(String(v), x, p.y + p.h + 4); }
      ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip(); ctx.strokeStyle = th.data || th.strong; ctx.beginPath();
      // many more frequencies than pixels: draw each pixel column's highest value
      const cols = new Map(); for (let i = 0; i < S.period.length; i++) { const x = Math.round(X(S.period[i])); if (!(cols.get(x) >= S.power[i])) cols.set(x, S.power[i]); }
      [...cols.keys()].sort((a, b) => a - b).forEach((x, k) => (k ? ctx.lineTo(x, Y(cols.get(x))) : ctx.moveTo(x, Y(cols.get(x))))); ctx.stroke();
      const mk = [{ period: d.period, label: 'ours', c: th.warn || th.strong, dash: [] }, ...(d.marks || []).map((m, i) => ({ ...m, c: i ? th.post || th.text : th.model, dash: [4, 3] }))];
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      mk.forEach((m, i) => { if (!(m.period >= P0 && m.period <= P1)) return; const x = Math.round(X(m.period)) + 0.5; ctx.strokeStyle = m.c; ctx.fillStyle = m.c; ctx.setLineDash(m.dash); ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke(); ctx.setLineDash([]); ctx.fillText(`${m.label} ${m.period.toFixed(2)} d`, Math.min(x + 3, p.x + p.w - 110), p.y + 3 + 13 * i); });
      ctx.restore(); }
    frame(p); axisText(ctx, th, 'Period (d)', p.x + p.w / 2, p.y + p.h + 32); axisText(ctx, th, 'Power (bands\' mean)', 13, p.y + p.h / 2, true); }
  // panel 3: folded
  { const p = panels[2], X = (ph_) => p.x + ph_ * p.w, Y = (v) => p.y + ((v + R) / (2 * R)) * p.h;
    yAxis(p, -R, R, Y, (v) => (1e3 * v).toFixed(0));
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = th.text; for (const v of [0, 0.25, 0.5, 0.75, 1]) ctx.fillText(String(v), X(v), p.y + p.h + 4);
    ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
    for (const B of bands) { const F = d.folded?.[B]; if (!F) continue; ctx.fillStyle = col[B]; ctx.strokeStyle = col[B]; ctx.globalAlpha = 0.8;
      for (let i = 0; i < F.phase.length; i++) { const x = X(F.phase[i]); ctx.beginPath(); ctx.moveTo(x, Y(F.dmag[i] - F.err[i])); ctx.lineTo(x, Y(F.dmag[i] + F.err[i])); ctx.stroke(); ctx.beginPath(); ctx.arc(x, Y(F.dmag[i]), 2.2, 0, 2 * Math.PI); ctx.fill(); }
      const c = d.curves?.[B]; if (c) { ctx.globalAlpha = 1; ctx.lineWidth = 1.6; ctx.beginPath(); for (let k = 0; k <= 200; k++) { const f = k / 200, y = Y(c.amp * Math.cos(2 * Math.PI * (f - c.phaseFaint))); k ? ctx.lineTo(X(f), y) : ctx.moveTo(X(f), y); } ctx.stroke(); ctx.lineWidth = 1; } }
    ctx.restore(); ctx.globalAlpha = 1; frame(p);
    axisText(ctx, th, d.period ? `Phase at ${d.period.toFixed(3)} d` : 'Phase', p.x + p.w / 2, p.y + p.h + 32); axisText(ctx, th, 'Δ mag (mmag)', 13, p.y + p.h / 2, true);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = th.text; const note = 'each 300-d window\'s mean taken out; lines: sinusoid per band'; if (ctx.measureText(note).width < p.w - 8) ctx.fillText(note, p.x + 4, p.y + 3); }
}

const SECTOR_SCREEN = ['#4aa3ff', '#ffb454', '#5fd18b', '#e06c9f', '#c58cff', '#7fd6d0', '#f2c14e', '#ff7a59'], SECTOR_PRINT = ['#1f5fbf', '#b35c00', '#16794a', '#a0306a', '#6b3fa0', '#1d7d78', '#8a6d00', '#c0392b'];

/**
 * TESS rotation of a star in two panels: each sector's binned light curve (transits masked) side by side, one equal
 * slot per sector, labelled with its sector and period (grey: no detection); the sectors with a detection folded at
 * the star's period (or the candidate's, dashed frame), coloured by sector.
 * Also ZTF's fields and seasons (slots: the first axis's label).
 * d = { title, sub (added to the title where it fits), slots, folded (the fold's note), period (reliable) | null, candidate | null, segments: [{ name, t, f (over the median), detected, period }] }
 */
export function renderTessRotation(ctx, W, H, d, th = SPEC_THEME) {
  const pal = th.bg === '#ffffff' ? SECTOR_PRINT : SECTOR_SCREEN, segs = d.segments || [], colour = (k) => pal[k % pal.length];
  ctx.fillStyle = th.bg; ctx.fillRect(0, 0, W, H); ctx.font = th.font; ctx.lineWidth = 1;
  const mL = 62, mR = 14, top = 30, gap = 46, pw = W - mL - mR, ph = Math.max(60, (H - top - 2 * gap + 8) / 2), panels = [0, 1].map((k) => ({ x: mL, y: top + k * (ph + gap), w: pw, h: ph }));
  ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = th.strong;
  { const full = d.sub ? `${d.title} (${d.sub})` : d.title || '', t = ctx.measureText(full).width <= W - 16 ? full : d.title || ''; ctx.fillText(t, ctx.measureText(t).width <= W - mL - 8 ? mL : 8, 6); }
  const frame = (p) => { ctx.strokeStyle = th.frame || th.grid; ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w, p.h); };
  const yAxis = (p, lo, hi, Y) => { const st = niceStep(hi - lo, 4); ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.strokeStyle = th.grid; for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-12; v += st) { const y = Math.round(Y(v)) + 0.5; ctx.beginPath(); ctx.moveTo(p.x, y); ctx.lineTo(p.x + p.w, y); ctx.stroke(); ctx.fillStyle = th.text; ctx.fillText((1e3 * v).toFixed(st < 1e-3 ? 1 : 0), p.x - 5, y); } };
  // a robust flux range shared by both panels (ppt about 1)
  const all = []; for (const g of segs) for (const v of g.f) all.push(v - 1); all.sort((a, b) => a - b);
  const q = (x) => all[Math.min(all.length - 1, Math.max(0, Math.round(x * (all.length - 1))))], R = all.length ? Math.max(5e-4, 1.2 * Math.max(Math.abs(q(0.005)), Math.abs(q(0.995)))) : 1e-3;
  const dot = (x, y) => { ctx.beginPath(); ctx.arc(x, y, 1.6, 0, 2 * Math.PI); ctx.fill(); };
  // panel 1: sectors side by side
  { const p = panels[0], n = Math.max(1, segs.length), sw = p.w / n, Y = (v) => p.y + p.h / 2 - (v / R) * (p.h / 2);
    yAxis(p, -R, R, Y);
    ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
    segs.forEach((g, k) => { const t0 = g.t[0], t1 = g.t[g.t.length - 1], x0 = p.x + k * sw, X = (t) => x0 + 3 + ((t - t0) / (t1 - t0 || 1)) * (sw - 6);
      ctx.fillStyle = g.detected ? colour(k) : th.text; ctx.globalAlpha = g.detected ? 0.85 : 0.45; for (let i = 0; i < g.t.length; i++) dot(X(g.t[i]), Y(g.f[i] - 1)); ctx.globalAlpha = 1;
      if (k) { ctx.strokeStyle = th.grid; ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, p.y); ctx.lineTo(Math.round(x0) + 0.5, p.y + p.h); ctx.stroke(); } });
    ctx.restore(); frame(p);
    // each slot's label under the axis: the sector, and its period where detected (when there is room)
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    segs.forEach((g, k) => { const x = p.x + (k + 0.5) * sw, lab = g.detected && g.period ? `${g.name} ${g.period.toFixed(1)} d` : g.name; ctx.fillStyle = g.detected ? colour(k) : th.text; ctx.fillText(ctx.measureText(lab).width < sw - 2 ? lab : ctx.measureText(g.name).width < sw - 2 ? g.name : '', x, p.y + p.h + 4); });
    axisText(ctx, th, d.slots || (p.w > 360 ? 'Sector (each over its own span; grey: no period)' : 'Sector (grey: no period)'), p.x + p.w / 2, p.y + p.h + 34); axisText(ctx, th, 'Δ flux (ppt)', 13, p.y + p.h / 2, true); }
  // panel 2: the detections folded
  { const p = panels[1], P = d.period || d.candidate, Y = (v) => p.y + p.h / 2 - (v / R) * (p.h / 2), X = (f) => p.x + f * p.w;
    yAxis(p, -R, R, Y);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = th.text; for (const v of [0, 0.25, 0.5, 0.75, 1]) ctx.fillText(String(v), X(v), p.y + p.h + 4);
    if (P) { const t0 = Math.min(...segs.map((g) => g.t[0]));
      ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
      segs.forEach((g, k) => { if (!g.detected) return; ctx.fillStyle = colour(k); ctx.globalAlpha = 0.75; for (let i = 0; i < g.t.length; i++) dot(X(((((g.t[i] - t0) / P) % 1) + 1) % 1), Y(g.f[i] - 1)); });
      ctx.restore(); ctx.globalAlpha = 1; }
    if (!d.period) ctx.setLineDash([5, 4]); frame(p); ctx.setLineDash([]);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = d.period ? th.text : th.warn || th.text;
    ctx.fillText(d.period ? d.folded || 'sectors with a detection' : P ? 'candidate: fewer than two sectors agree' : 'no period: no sector to fold', p.x + 4, p.y + 3);
    axisText(ctx, th, P ? `Phase at ${P.toFixed(3)} d` : 'Phase', p.x + p.w / 2, p.y + p.h + 32); axisText(ctx, th, 'Δ flux (ppt)', 13, p.y + p.h / 2, true); }
}
