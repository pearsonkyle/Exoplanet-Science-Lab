// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's static figures (tools/survey/system.mjs): SVG on white, titled with the object, axes as "Quantity (unit)",
// a legend, 1800 px wide (docs/guide/style.md). The numbers behind each are written beside it as CSV by the caller
// (times.csv, <planet>_<mission>_fold.csv) or are in the stage's JSON (the periodogram: <mission>/survey/residual/).
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), fin = Number.isFinite;
const COL = { TESS: '#b3261e', Kepler: '#1f5fa8', K2: '#2e7d32' }, W = 900, H = 420, m = { l: 74, r: 20, t: 64, b: 58 };
const frame = (title, xl, yl, inner, legend = []) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="1800" height="${(1800 * H) / W}" font-family="Helvetica, Arial, sans-serif" font-size="14"><rect width="${W}" height="${H}" fill="#fff"/>`
  + `<text x="${m.l}" y="24" font-size="17" font-weight="600">${esc(title)}</text><rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="none" stroke="#333"/><clipPath id="plot"><rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}"/></clipPath>${inner}`
  + `<text x="${(m.l + W - m.r) / 2}" y="${H - 12}" text-anchor="middle">${esc(xl)}</text><text transform="translate(18 ${(m.t + H - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(yl)}</text>`
  + legendRow(legend) + '</svg>';
// the legend is a row between the title and the frame, so it never covers the data
const swatch = (g) => g.box ? `<rect x="0" y="-11" width="18" height="12" fill="${g.color}" fill-opacity="${g.opacity ?? 1}" stroke="#999" stroke-width="0.5"/>` : g.line ? `<line x1="0" x2="18" y1="-4" y2="-4" stroke="${g.color}" stroke-width="2"${g.dash ? ` stroke-dasharray="${g.dash}"` : ''}/>` : `<circle cx="9" cy="-4" r="4" fill="${g.color}"/>`;
const legendRow = (legend) => { let x = m.l, out = ''; for (const g of legend) { out += `<g transform="translate(${x} 50)">${swatch(g)}<text x="24" y="0">${esc(g.label)}</text></g>`; x += 24 + 7.4 * g.label.length + 22; } return out; };
const nice = (lo, hi, n = 6) => { const span = hi - lo || 1, raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), st = [1, 2, 5, 10].map((k) => k * p).find((v) => v >= raw), out = []; for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-9 * span; v += st) out.push(+v.toPrecision(12)); return out; };
const logTicks = (lo, hi) => { const out = []; for (let d = Math.floor(lo); d <= Math.ceil(hi); d++) for (const k of [1, 2, 5]) { const v = Math.log10(k) + d; if (v >= lo && v <= hi) out.push({ v, label: String(+(k * 10 ** d).toPrecision(1)) }); } return out; };
const axes = (x0, x1, y0, y1, fx = (v) => v, fy = (v) => v, xt = null) => { const X = (v) => m.l + ((v - x0) / (x1 - x0)) * (W - m.l - m.r), Y = (v) => H - m.b - ((v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const t = (xt || nice(x0, x1).map((v) => ({ v, label: fx(v) }))).map(({ v, label }) => `<line x1="${X(v)}" x2="${X(v)}" y1="${H - m.b}" y2="${H - m.b + 5}" stroke="#333"/><text x="${X(v)}" y="${H - m.b + 20}" text-anchor="middle">${label}</text>`).join('') + nice(y0, y1).map((v) => `<line x1="${m.l - 5}" x2="${m.l}" y1="${Y(v)}" y2="${Y(v)}" stroke="#333"/><text x="${m.l - 9}" y="${Y(v) + 5}" text-anchor="end">${fy(v)}</text>`).join('');
  return { X, Y, t }; };

/** O − C of one planet, every mission: rows [{ t (BJD), oc (min), err (min), mission }]; T: timingAnalysis's result (its periodic term is named in the title). */
export function ocFigure(planet, rows, T) {
  const yr = (t) => 2000 + (t - 2451544.5) / 365.25, xs = rows.map((r) => yr(r.t)), lo = Math.min(...rows.map((r) => r.oc - r.err)), hi = Math.max(...rows.map((r) => r.oc + r.err)), pad = 0.08 * (hi - lo || 1), px = 0.03 * (Math.max(...xs) - Math.min(...xs) || 1);
  const A = axes(Math.min(...xs) - px, Math.max(...xs) + px, lo - pad, hi + pad, (v) => String(+v.toFixed(2)));
  const pts = rows.map((r) => { const x = A.X(yr(r.t)).toFixed(1), c = COL[r.mission] || '#555'; return `<line x1="${x}" x2="${x}" y1="${A.Y(r.oc - r.err).toFixed(1)}" y2="${A.Y(r.oc + r.err).toFixed(1)}" stroke="${c}" stroke-opacity="0.55"/><circle cx="${x}" cy="${A.Y(r.oc).toFixed(1)}" r="2.6" fill="${c}"/>`; }).join('');
  const zero = `<line x1="${m.l}" x2="${W - m.r}" y1="${A.Y(0)}" y2="${A.Y(0)}" stroke="#888" stroke-dasharray="4 3"/>`, ms = [...new Set(rows.map((r) => r.mission))];
  return frame(`${planet}: mid-transit times less the line through them (${rows.length} transits)`, 'Year', 'O − C (min)', A.t + zero + `<g clip-path="url(#plot)">${pts}</g>`, ms.map((k) => ({ label: k, color: COL[k] || '#555' })));
}

/** Every mission's times with the literature's against the line through all of them, with the parabola of a changing
 * period: B is baselineAnalysis's record (its oc rows and quadratic). The curve is drawn whether or not it is flagged. */
export function baselineFigure(planet, B) {
  const rows = B.oc, yr = (t) => 2000 + (t - 2451544.5) / 365.25, xs = rows.map((r) => yr(r.t)), lo = Math.min(...rows.map((r) => r.oc_min - r.err_min)), hi = Math.max(...rows.map((r) => r.oc_min + r.err_min)), pad = 0.08 * (hi - lo || 1), px = 0.03 * (Math.max(...xs) - Math.min(...xs) || 1);
  const A = axes(Math.min(...xs) - px, Math.max(...xs) + px, lo - pad, hi + pad, (v) => String(+v.toFixed(2))), col = (d) => COL[d] || '#555';
  const pts = rows.map((r) => { const x = A.X(yr(r.t)).toFixed(1), c = col(r.data); return `<line x1="${x}" x2="${x}" y1="${A.Y(r.oc_min - r.err_min).toFixed(1)}" y2="${A.Y(r.oc_min + r.err_min).toFixed(1)}" stroke="${c}" stroke-opacity="0.55"/><circle cx="${x}" cy="${A.Y(r.oc_min).toFixed(1)}" r="2.6" fill="${c}"/>`; }).join('');
  const zero = `<line x1="${m.l}" x2="${W - m.r}" y1="${A.Y(0)}" y2="${A.Y(0)}" stroke="#888" stroke-dasharray="4 3"/>`, kinds = [...new Set(rows.map((r) => r.data))];
  // the parabola is a quadratic in the orbit number: exact through three of its own values
  const c = rows.filter((r) => fin(r.curve_min)).sort((a, b) => a.epoch - b.epoch), three = c.length >= 3 ? [c[0], c[c.length >> 1], c[c.length - 1]] : null, ok = three && three[0].epoch < three[1].epoch && three[1].epoch < three[2].epoch;
  const at = (E) => three.reduce((s, p, i) => s + p.curve_min * three.reduce((q, o, j) => (j === i ? q : (q * (E - o.epoch)) / (p.epoch - o.epoch)), 1), 0), tOf = (E) => B.linear.t0 + (E - B.linear.epoch0) * B.linear.per;
  const curve = ok ? `<polyline fill="none" stroke="#111" stroke-width="1.6" points="${Array.from({ length: 200 }, (_, i) => { const E = c[0].epoch + ((c[c.length - 1].epoch - c[0].epoch) * i) / 199; return `${A.X(yr(tOf(E))).toFixed(1)},${A.Y(at(E)).toFixed(1)}`; }).join(' ')}"/>` : '';
  const Q = B.quadratic, flagged = B.flags && B.flags.length;
  return frame(`${planet}: all transit times less one line (${rows.length} times over ${B.span_years.toFixed(1)} yr)`, 'Year', 'O − C (min)', A.t + zero + `<g clip-path="url(#plot)">${curve}${pts}</g>`,
    [...kinds.map((k) => ({ label: k === 'literature' ? 'published times' : `${k} (this survey)`, color: col(k) })), ...(ok && Q ? [{ label: `changing period, ${Q.dPdt_ms_yr.toFixed(1)} ± ${Q.err_ms_yr.toFixed(1)} ms/yr${flagged ? '' : ' (not flagged)'}`, color: '#111', line: true }] : [])]);
}

/** One planet's windows folded and binned with the fit's model (surveyfit.js globalFold). */
export function foldFigure(title, F) {
  const ppm = (v) => (v - 1) * 1e6, nMed = F.n ? [...F.n].sort((a, b) => a - b)[F.n.length >> 1] : 0, keep = F.hours.map((_, i) => !F.n || F.n[i] >= 0.2 * nMed), ys = F.flux.map(ppm), shown = ys.filter((_, i) => keep[i]), lo = Math.min(...shown, ...F.model.flux.map(ppm)), hi = Math.max(...shown), pad = 0.12 * (hi - lo || 1), A = axes(-F.half_hours, F.half_hours, lo - pad, hi + pad);
  const pts = F.hours.map((h, i) => { if (!keep[i]) return ''; const x = A.X(h).toFixed(1), e = F.err[i] * 1e6; return `<line x1="${x}" x2="${x}" y1="${A.Y(ys[i] - e).toFixed(1)}" y2="${A.Y(ys[i] + e).toFixed(1)}" stroke="#444" stroke-opacity="0.5"/><circle cx="${x}" cy="${A.Y(ys[i]).toFixed(1)}" r="2.6" fill="#222"/>`; }).join('');
  const mod = `<path d="${F.model.hours.map((h, i) => `${i ? 'L' : 'M'}${A.X(h).toFixed(1)} ${A.Y(ppm(F.model.flux[i])).toFixed(1)}`).join('')}" fill="none" stroke="#b3261e" stroke-width="2"/>`;
  return frame(`${title}: ${F.windows} transits folded, binned (residual scatter ${F.rms_ppm} ppm)`, 'Time from mid-transit (h)', 'Flux − 1 (ppm)', A.t + `<g clip-path="url(#plot)">${mod}${pts}</g>`, [{ label: 'binned data', color: '#222' }, { label: 'global fit', color: '#b3261e', line: true }]);
}

/** The residual search's periodogram (residual.mjs's record): as searched, and without aliases; excluded ranges shaded. */
export function periodogramFigure(title, R) {
  const sp = R.spectrum, P = sp.periods, lo = Math.log10(Math.min(P[0], P[P.length - 1])), hi = Math.log10(Math.max(P[0], P[P.length - 1])), top = Math.max(9, ...sp.snr.filter(fin)) * 1.06, A = axes(lo, hi, 0, top, null, (v) => v, logTicks(lo, hi));
  const step = Math.max(1, Math.floor(P.length / 1400)), path = (y) => { let d = '', pen = false; for (let i = 0; i < P.length; i += step) { let v = -Infinity; for (let j = i; j < Math.min(P.length, i + step); j++) if (fin(y[j]) && y[j] > v) v = y[j]; if (!fin(v)) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${A.X(Math.log10(P[i])).toFixed(1)} ${A.Y(Math.min(v, top)).toFixed(1)}`; pen = true; } return d; };
  const ex = (sp.excluded || []).filter((e) => e.lo > 0 && e.hi > e.lo).map((e) => `<rect x="${A.X(Math.max(lo, Math.log10(e.lo))).toFixed(1)}" y="${m.t}" width="${Math.max(0.5, A.X(Math.min(hi, Math.log10(e.hi))) - A.X(Math.max(lo, Math.log10(e.lo)))).toFixed(1)}" height="${H - m.t - m.b}" fill="${e.kind === 'untested' ? '#999' : '#d9a441'}" fill-opacity="0.22"/>`).join('');
  const known = (R.masked || []).map((k) => k.period).filter((p) => Math.log10(p) >= lo && Math.log10(p) <= hi).map((p) => `<line x1="${A.X(Math.log10(p)).toFixed(1)}" x2="${A.X(Math.log10(p)).toFixed(1)}" y1="${m.t}" y2="${H - m.b}" stroke="#1f5fa8" stroke-dasharray="2 4"/>`).join('');
  const thr = `<line x1="${m.l}" x2="${W - m.r}" y1="${A.Y(7.1)}" y2="${A.Y(7.1)}" stroke="#b3261e" stroke-dasharray="6 4"/>`;
  return frame(title, 'Period (d)', 'SNR of the best box', A.t + ex + known + thr + `<path d="${path(sp.snr)}" fill="none" stroke="#9a9a9a"/>` + (sp.snr_clean ? `<path d="${path(sp.snr_clean)}" fill="none" stroke="#2e7d32" stroke-width="1.6"/>` : ''),
    [{ label: 'as searched', color: '#9a9a9a', line: true }, ...(sp.snr_clean ? [{ label: 'without aliases', color: '#2e7d32', line: true }] : []), { label: 'threshold 7.1', color: '#b3261e', line: true, dash: '6 4' }, ...(known ? [{ label: 'known planets', color: '#1f5fa8', line: true, dash: '2 4' }] : []),
      ...((sp.excluded || []).some((e) => e.kind !== 'untested') ? [{ label: 'not stable beside a known planet', color: '#d9a441', box: true, opacity: 0.22 }] : []), ...((sp.excluded || []).some((e) => e.kind === 'untested') ? [{ label: 'not seen twice', color: '#999', box: true, opacity: 0.22 }] : [])]);
}
