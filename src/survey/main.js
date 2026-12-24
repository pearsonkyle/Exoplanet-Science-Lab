// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's pages: a list of the systems (survey/) and one system (survey/?system=<host or TIC>): the star from
// its magnitudes, each planet's ephemeris, O-C and global fit, and the transit search of the whole light curve.
// Reads what tools/survey/compile.mjs wrote: survey/index.json and survey/systems/<tic>.json. UI only: the numbers
// are made by src/core/survey.js, surveyfit.js, sed.js and the transit search, in batches (tools/survey/).
import { renderPanel, panelScales, fitCanvas, PHOT_THEME, PHOT_PRINT } from '../photometry/plots.js';
import { renderSed } from '../star/plots.js';
import { PRINT_THEME } from '../spectra/plots.js';
import { magnitudeToFlux } from '../core/sed.js';
import { PASSBANDS } from '../core/passbands.js';
import { axisLabel } from '../ui/figstyle.js';
import { siteJson, fetchOr } from '../site/net.js';
import { systemsBases, systemsIndex, systemsFile } from '../site/systems.js';
import { transitMap } from '../core/alltransits.js';
import { renderTransitMap, transitMapCsv, rowAt, mapHeight } from './transitmap.js';
import { choosePage } from '../core/surveycompare.js';
import { fetchTessProduct, TESS_DATA_REPO, gunzipText } from '../core/tessproducts.js';
import { transitModel } from '../core/transit.js';
import { ttvCurveAt } from '../core/ttvtable.js';
import { deriveSystem } from '../core/derive.js';
import { niceTicks } from '../ui/lightcurve.js';
import { surveyEphemeris, planningEntry, surveyHeading, prominentDips, aboveNull, localPeaks, shapeSetAside } from '../core/survey.js';
import { mountOrbitView } from '../viz/orbitcard.js';
import { planetSlug } from '../site/slugs.js';
import { toTransitParams } from '../core/model.js';
import { systemFacts, factsText, systemReport, pm } from '../core/surveyreport.js';
export { pm };
import { checkNumbers } from '../assistant/numcheck.js';
import clock from '../site/clock.js';

const ROOT = document.querySelector('meta[name="esl-root"]').content, $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v === true) el.setAttribute(k, ''); else if (v !== false && v != null) el.setAttribute(k, v); } for (const c of kids.flat()) if (c != null && c !== false) el.append(c); return el; };
const V = window.eslSurvey = { index: null, system: null, draw: [], products: new Map() };
// the mission a system's cards show (a host of systems/<host>/ names it; the pilot's files are TESS) and its word for a stretch of data
const MIS = () => (V.system && V.system.mission) || 'TESS', PART = () => ({ TESS: 'sector', Kepler: 'quarter', K2: 'campaign' })[MIS()] || 'sector';
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
const fin = Number.isFinite;

// ---- numbers as text ------------------------------------------------------------------------------------------------
const num = (v, d = 2) => (fin(v) ? v.toFixed(d) : '—');
const table = (rows, id) => h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id, class: 'kv' }, h('tbody', {}, rows.filter(Boolean).map(([k, v, note]) => h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, k), h('td', {}, v), h('td', { class: 'hint' }, note || '')))))));
// parameter | all transits in one fit | median of the single-transit fits (scatter) | note
const table2 = (heads, rows, id) => h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id, class: 'kv cmp' },
  h('thead', {}, h('tr', {}, heads.map((x, i) => h('th', { scope: 'col', style: `text-align:left;font-weight:500${i ? '' : ';min-width:7em'}` }, x)))),
  h('tbody', {}, rows.filter(Boolean).map(([k, a, b, note]) => h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, k), h('td', {}, a), h('td', {}, b), h('td', { class: 'hint' }, note || '')))))));
const saveFile = (blob, name) => { const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); };
const stem = (s) => String(s).replace(/[^A-Za-z0-9+-]+/g, '_');
/** A figure saved as it should stand alone: white, 1800 px wide, titled with the object; its numbers beside it. */
function figureButtons(name, title, render, csv, hCss = 260) {
  const save = () => { const W = 1800, H = Math.round((W * hCss) / 620), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.save(); g.scale(2, 2); render(g, W / 2, H / 2, true, title); g.restore(); c.toBlob((b) => saveFile(b, `${name}.png`), 'image/png'); saveFile(new Blob([csv()], { type: 'text/csv' }), `${name}.csv`); };
  return h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { class: 'btn', onclick: save }, 'Save figure and numbers'));
}
function figure(id, label, name, title, render, csv, hCss = 260) {
  const cv = h('canvas', { id, style: `width:100%;height:${hCss}px;display:block`, role: 'img', 'aria-label': label });
  V.draw.push(() => { if (!cv.isConnected) return; const g = fitCanvas(cv, hCss); render(g.ctx, g.W, g.H, false, null); });
  return [cv, figureButtons(name, title, render, csv, hCss)];
}

/** One transit-search periodogram with its version without aliases: the Search card's (as observed) and the Follow-up card's (known planets subtracted). q: { periods, snr, clean, label, marks, title, threshold } */
function spectrumPanel(ctx, W, H, th, q) {
  const nar = W < 480;
  renderPanel(ctx, W, H, { x: q.periods, xLog: true, series: [{ y: q.snr, color: th.data, kind: 'line', size: 1, label: nar ? 'raw' : q.label }, ...(q.clean ? [{ y: q.clean, color: th.ok, kind: 'line', size: 1.3, label: nar ? 'no aliases' : 'aliases removed' }] : []),
    ...(q.threshold ? [{ y: q.periods.map(() => q.threshold), color: th.warn, kind: 'line', size: 1, ...(nar ? {} : { label: `threshold: SNR ${q.threshold} with SDE 7` }) }] : [])], marks: q.marks, bands: q.bands, xLabel: axisLabel('Period (d)'), yLabel: 'SNR', title: q.title || '' }, th);
}
/** A dip of the residual search folded on its period (peak.fold.transit of residualSearch): the candidate's figure and what a row of the list shows when pointed at. */
function foldPanel(ctx, W, H, th, p, title) {
  const F = p.fold.transit, nar = W < 520, sec = p.fold.sectors || [], cols = SECTOR_COLOURS.map((c) => th[c]);
  // each part of the light curve in its own colour (how much every sector adds), under the bins of all of them
  const parts = sec.map((q, i) => ({ x: q.hours, y: q.flux, color: cols[i % cols.length], kind: 'dots', size: 2, alpha: 0.85, ...(sec.length <= 6 && !nar ? { label: `S${q.sector}${q.transits > 1 ? ` ×${q.transits}` : ''}` } : {}) }));
  renderPanel(ctx, W, H, { x: F.hours, series: [...parts, { y: F.flux, err: F.err, color: th.data, kind: 'dots', size: 2.4, label: nar ? 'all' : sec.length ? 'all sectors, binned' : 'binned, known planets out' }, { y: F.model, color: th.ok, kind: 'line', size: 1.6, label: nar ? 'template' : 'box-search template' }],
    marks: [{ x: 0, color: th.ok }], xLabel: axisLabel('Time from mid-transit (h)'), yLabel: 'Relative flux', title: title || (nar ? `P = ${p.per.toFixed(3)} d` : `Folded on P = ${p.per.toFixed(4)} d`) }, th);
}
const SECTOR_COLOURS = ['star', 'post', 'model', 'bad', 'warn', 'ok'];
/** The ranges of period a residual search leaves out (spectrum.excluded of residualClean) as shaded bands with legend names. */
const zoneBands = (sp, th, nar) => (sp.excluded || []).map((z) => (z.kind === 'untested' ? { x0: z.lo, x1: z.hi, color: th.bad, label: nar ? 'under two transits' : 'not tested: under two transits' } : { x0: z.lo, x1: z.hi, color: th.text, label: nar ? 'not Hill-stable' : 'not Hill-stable beside a known planet (estimate)' }));
const hasFold = (p) => !!(p.fold && p.fold.transit && p.fold.transit.hours && p.fold.transit.hours.length);

// ---- the star ---------------------------------------------------------------------------------------------------------
/** Rows of the star's rotation (system.json `rotation`, tools/survey/rotation.mjs): the period taken, then TESS and ZTF as measured. */
function rotationRows(R) {
  if (!R) return [];
  const t = R.tess, seg = (v) => (v.period != null ? `${v.period} d` : '—'), why = (v, of, unit) => `${v.agree} of ${of} ${unit} agreeing${v.detected > v.agree ? ` (${v.detected} with a period)` : ''}${v.period != null && !v.reliable ? '; not reliable (needs two agreeing)' : ''}`;
  return [
    ['Rotation period', R.best ? `${R.best.period} d` : 'not measured', R.best ? `from ${R.best.source}` : 'no reliable period from TESS or ZTF'],
    t && ['Rotation, TESS', seg(t), `${why(t, t.sectors, t.sectors === 1 ? 'sector' : 'sectors')}${t.caution ? `; ${t.caution}` : ''}; range ${t.range_ppt} ppt`],
    ...Object.entries(R.ztf || {}).map(([b, v]) => [`Rotation, ZTF ${b}`, seg(v), `${why(v, v.seasons, 'seasons')}; ${v.rms_mmag > 0 ? `rms ${v.rms_mmag} mmag beyond its errors (an upper bound)` : v.rms_mmag === 0 ? 'scatter within its errors' : 'no scatter measured'}`]),
  ].filter(Boolean);
}
const ROT_HOW = 'Rotation: the light curve as delivered (TESS PDCSAP of SPOC and TESS-SPOC; ZTF one point a night), transits masked; a sector or season counts at Lomb-Scargle power 0.4 with the autocorrelation agreeing, a period is reliable when two agree. Over 10 d on a star fainter than V 12, TESS\'s pipeline may have taken part of it out.';
function starCard(S) {
  const rot = rotationRows(S.rotation), rotBlock = rot.length ? [table(rot, 'rotTable'), h('p', { class: 'hint', style: 'margin-top:6px' }, ROT_HOW)] : [];
  const s = S.star; if (!s) return h('div', { class: 'card', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, 'Star'), h('p', { class: 'hint' }, 'The star has not been fitted yet.'), ...rotBlock);
  if (s.status !== 'ok') return h('div', { class: 'card', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, 'Star'), h('p', { class: 'hint' }, `No fit: ${s.status}.`), ...rotBlock);
  const p = s.parameters, c = s.catalogue || {}, fitted = Object.fromEntries(s.bands.map((b) => [b.band, b]));
  const points = s.obs.filter((o) => PASSBANDS[o.band]).map((o) => { const err = Math.max(o.err || 0, 0.01), f = magnitudeToFlux(o.band, o.mag), lf = f.pivot * f.flam, b = fitted[o.band]; return { band: o.band, survey: PASSBANDS[o.band].survey, wl: f.pivot, obs: lf, lo: lf * 10 ** (-0.4 * err), hi: lf * 10 ** (0.4 * err), model: b ? lf * 10 ** (0.4 * (o.mag - b.model)) : NaN, residual: b ? b.residual : 0, err, used: !!b }; });
  const sed = (ctx, W, H, print, title) => renderSed(ctx, W, H, { wl: s.spectrum ? s.spectrum.wl : null, flux: s.spectrum ? s.spectrum.flux : null, points, xp: null, modelMarks: false, title: title || '' }, print ? PRINT_THEME : PHOT_THEME);
  const csv = () => 'band,pivot_micron,magnitude,error,model_magnitude,residual_mag,fitted,why_not\n' + s.obs.map((o) => { const b = fitted[o.band]; return [o.band, b ? b.pivot.toFixed(4) : '', o.mag, o.err, b ? b.model : '', b ? b.residual : '', b ? 1 : 0, `"${o.why || ''}"`].join(','); }).join('\n') + '\n';
  // (the magnitudes against the catalogue's are said only when they differ: the figure shows the rest)
  const differ = s.check && s.check.checks.length && !s.check.ok ? `The magnitudes differ from the catalogue's: ${s.check.checks.map((x) => `${x.band} ${x.diff >= 0 ? '+' : '−'}${Math.abs(x.diff).toFixed(3)}`).join(', ')} mag.` : null;
  const notes = [...(differ ? [differ] : []), ...(s.notes || []), ...(s.warnings || []).filter((x) => !/edge of its prior|not constrained by the data/.test(x))];
  return h('div', { class: 'card', id: 'starCard', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, `Star: ${S.host}`),
    table([
      ['Effective temperature', pm(p.teff, ' K'), fin(c.teff) ? `catalogue ${c.teff} K` : ''],
      p.rstar && ['Radius', pm(p.rstar, ' R☉'), fin(c.rad) ? `catalogue ${c.rad} R☉` : ''],
      p.lum && ['Luminosity', pm(p.lum, ' L☉')],
      ['Angular diameter', pm(p.theta_mas, ' mas')],
      p.dist_pc && ['Distance', pm(p.dist_pc, ' pc'), 'from Gaia\'s parallax'],
      ['Extinction A_V', p.av.hi > 0 ? pm(p.av, ' mag') : '0 (fixed)', ''],
      ['Scatter about the model', `${num(p.scatter_mag.median, 3)} mag`, p.scatter_mag.median > 0.05 ? 'more than photometry should give: the models fit this star less well' : ''],
    ], 'starTable'),
    notes.length ? h('ul', { class: 'hint', style: 'margin:8px 0 0 18px;padding:0' }, notes.map((n) => h('li', {}, n))) : null,
    h('div', { style: 'margin-top:10px' }, figure('cvSed', `Spectral energy distribution of ${S.host}: magnitudes and the fitted model`, `${stem(S.host)}_sed`, `${S.host}: spectral energy distribution (ESL survey)`, sed, csv, 380)),
    h('p', { class: 'hint', id: 'starHow', style: 'margin-top:6px' }, 'Fitted with PHOENIX model atmospheres (the line in the figure: the model spectrum at the grid\'s resolution, reddened) and Gaia\'s parallax; log g and [Fe/H] are priors, not measurements.'), ...rotBlock);
}

// ---- a planet -----------------------------------------------------------------------------------------------------------
/** A value with its interval as the digits the error asks for: { v, up, dn } (strings; up and dn absent without an error). */
export function pmParts(p) {
  if (!p || !fin(p.median)) return null;
  const up = p.hi - p.median, dn = p.median - p.lo, e = Math.min(...[up, dn].filter((x) => x > 0));
  if (!fin(e)) return { v: String(+p.median.toPrecision(6)) };
  const d = Math.max(0, Math.min(10, 1 - Math.floor(Math.log10(e)))), f = (x) => x.toFixed(d);
  return { v: f(p.median), up: f(up), dn: f(dn) };
}
/** What the fit's values imply (deriveSystem): the planet's radius, orbit, temperature and, with the catalogue's mass,
 * its density, gravity and the star's velocity amplitude. Each { median, lo, hi }: the value at the medians, the
 * intervals from each input moved to the ends of its own 68% interval in turn, added in quadrature. */
export function derivedOf(fit, teff, mplanet = 0) {
  const p = fit.parameters, inp = { rprs: p.rprs, ars: p.ars, inc: p.inc, per: p.per, rstar: p.rstar, mstar: p.mstar, ...(teff && fin(teff.median) ? { teff } : {}) };
  const run = (o) => deriveSystem({ rprs: o.rprs, per: o.per, tmid: 0, ars: o.ars, inc: o.inc, ecc: +fit.ecc || 0, omega: fin(+fit.omega) ? +fit.omega : 90 }, { rstar: o.rstar, mstar: o.mstar, teff: o.teff ?? NaN, mplanet: mplanet > 0 ? mplanet : 0 });
  const med = Object.fromEntries(Object.entries(inp).map(([k, q]) => [k, q.median])), D0 = run(med), out = {};
  for (const key of ['rpJup', 'rpEarth', 'aAU', 'teq', 'insol', 'rhoPlanet', 'loggp', 'K', 't23']) {
    if (!fin(D0[key])) continue; let up = 0, dn = 0;
    for (const [k, q] of Object.entries(inp)) { if (!fin(q.lo) || !fin(q.hi)) continue; const d = [q.lo, q.hi].map((v) => run({ ...med, [k]: v })[key] - D0[key]).filter(fin); up = Math.hypot(up, Math.max(0, ...d)); dn = Math.hypot(dn, Math.max(0, ...d.map((v) => -v))); }
    out[key] = { median: D0[key], lo: D0[key] - dn, hi: D0[key] + up };
  }
  return out;
}
/** The planet's parameter table as rows: { group, label, tex (the label in LaTeX), q ({ median, lo, hi }) or text, unit, texUnit, cat (the catalogue's value, as text), note }. */
export function parameterRows(S, P) {
  const f = P.fit && P.fit.status === 'ok' ? P.fit : null, t = P.timing && P.timing.status === 'ok' ? P.timing : null, c = P.catalogue || {}, sh = P.shallow, rows = [];
  const add = (group, label, tex, q, unit = '', texUnit = unit, cat = '', note = '') => { if (q == null || (typeof q === 'object' && !fin(q.median))) { if (cat === '' || cat == null) return; q = null; } else if (typeof q === 'string') q = { text: q }; rows.push({ group, label, tex, q, unit, texUnit, cat: cat == null ? '' : String(cat), note }); };
  const cv = (v, d) => (fin(v) ? (d === undefined ? String(v) : v.toFixed(d)) : '');
  if (f) {
    const p = f.parameters, T0 = p.t0_last && fin(p.t0_last.median) ? p.t0_last : p.t0, D = derivedOf(f, S.star && S.star.status === 'ok' ? S.star.parameters.teff : null, c.mass_mjup);
    add('Transit', 'Period P', '$P$', p.per, ' d', 'd', cv(c.ephemeris_period_days ?? c.period_days));
    add('Transit', 'Mid-transit T0', '$T_0$', T0, ' BJD_TDB', 'BJD$_{\\rm TDB}$', '', T0 === p.t0 ? 'middle of the data' : 'latest transit');
    add('Transit', 'Rp/R★', '$R_p/R_\\star$', p.rprs, '', '', cv(c.rprs));
    add('Transit', 'Depth (Rp/R★)²', '$(R_p/R_\\star)^2$', p.depth_ppm, ' ppm', 'ppm');
    add('Transit', 'Impact parameter b', '$b$', p.b);
    add('Transit', 'Inclination i', '$i$', p.inc, '°', 'deg', cv(c.inc));
    add('Transit', 'a/R★', '$a/R_\\star$', p.ars, '', '', '', 'Kepler\'s law with M★ and R★');
    add('Transit', 'Duration T14', '$T_{14}$', p.t14_h, ' h', 'h', cv(c.duration_hours));
    add('Transit', 'Limb darkening u1', '$u_1$', p.ld0, '', '', '', `prior ${f.priors.ld.u[0].toFixed(2)} ± ${f.priors.ld.sigma}`);
    add('Transit', 'Limb darkening u2', '$u_2$', p.ld1, '', '', '', `prior ${f.priors.ld.u[1].toFixed(2)} ± ${f.priors.ld.sigma}`);
    add('Transit', 'Stellar density ρ★', '$\\rho_\\star$', p.rho_star, ' g cm⁻³', 'g\\,cm$^{-3}$');
    add('Derived', 'Planet radius Rp', '$R_p$', D.rpJup, ' RJ', '$R_{\\rm J}$', cv(c.radius_rjup, 3));
    add('Derived', 'Planet radius Rp', '$R_p$', D.rpEarth, ' R⊕', '$R_\\oplus$');
    add('Derived', 'Semi-major axis a', '$a$', D.aAU, ' AU', 'AU');
    add('Derived', 'Equilibrium temperature Teq', '$T_{\\rm eq}$', D.teq, ' K', 'K', '', 'zero albedo, full redistribution');
    add('Derived', 'Insolation S', '$S$', D.insol, ' S⊕', '$S_\\oplus$');
    if (c.mass_mjup > 0) {
      add('With the catalogue\'s mass', 'Mass Mp', '$M_p$', null, '', '', `${c.mass_mjup >= 0.1 ? `${+c.mass_mjup.toPrecision(3)} MJ` : `${+(c.mass_mjup * 317.83).toPrecision(3)} M⊕`}`, 'not measured here');
      add('With the catalogue\'s mass', 'Density ρp', '$\\rho_p$', D.rhoPlanet, ' g cm⁻³', 'g\\,cm$^{-3}$', '', 'our radius, the catalogue\'s mass (its error not included)');
      add('With the catalogue\'s mass', 'Surface gravity log g', '$\\log g_p$', D.loggp, ' (cgs)', '(cgs)');
      add('With the catalogue\'s mass', 'Velocity amplitude K', '$K$', D.K, ' m/s', 'm\\,s$^{-1}$', '', 'expected, not measured');
    }
  } else if (Object.keys(c).length) {
    add('Catalogue', 'Period P', '$P$', null, '', '', `${cv(c.ephemeris_period_days ?? c.period_days)} d`);
    if (c.rprs) add('Catalogue', 'Rp/R★', '$R_p/R_\\star$', null, '', '', cv(c.rprs));
    if (c.mass_mjup) add('Catalogue', 'Mass Mp', '$M_p$', null, '', '', `${+c.mass_mjup.toPrecision(3)} MJ`);
    if (c.inc) add('Catalogue', 'Inclination i', '$i$', null, '', '', `${cv(c.inc)}°`);
    if (fin(c.ecc)) add('Catalogue', 'Eccentricity e', '$e$', null, '', '', cv(c.ecc));
  }
  // transits with the archives' velocities in one fit (tools/survey/joint.mjs): a K under 3σ is an upper limit
  const j = P.joint && P.joint.status === 'ok' ? P.joint : null;
  if (j) { const G = 'Transits and velocities', p = j.parameters, cj = j.catalogue || {}, det = j.rv.detected, sets = `${j.rv.points} velocities: ${j.used.map((v) => `${v.name} (${v.n})`).join(', ')}${j.left.length ? `; too coarse for this planet: ${j.left.join(', ')}` : ''}${j.converged ? '' : '; the sampler did not converge, the uncertainties are approximate'}${j.rv.variation ? '; they vary far beyond what this planet can cause (another star, or the sets\' own noise): only the limit is kept' : ''}`;
    const eOk = p.ecc && p.ecc.median > 2.45 * 0.5 * (p.ecc.hi - p.ecc.lo), w = p.omega && p.omega.median < 0 ? { median: p.omega.median + 360, lo: p.omega.lo + 360, hi: p.omega.hi + 360 } : p.omega;
    add(G, 'Velocity amplitude K', '$K$', det ? p.k_ms : `< ${num(p.k_ms.upper95, 1)} m/s (95%)`, det ? ' m/s' : '', det ? 'm\\,s$^{-1}$' : '', cv(cj.k_ms), sets);
    add(G, 'Mass Mp', '$M_p$', det ? (p.mplanet.median >= 0.1 ? p.mplanet : p.mplanet_earth) : `< ${p.mplanet.upper95 >= 0.1 ? `${num(p.mplanet.upper95, 3)} MJ` : `${num(p.mplanet_earth.upper95, 1)} M⊕`} (95%)`, det ? (p.mplanet.median >= 0.1 ? ' MJ' : ' M⊕') : '', det ? (p.mplanet.median >= 0.1 ? '$M_{\\rm J}$' : '$M_\\oplus$') : '', cj.mass_mjup > 0 ? `${+cj.mass_mjup.toPrecision(3)} MJ` : '', 'with the inclination of the same fit');
    if (p.ecc) add(G, 'Eccentricity e', '$e$', eOk ? p.ecc : `< ${num(p.ecc.upper95, 3)} (95%)`, '', '', cv(cj.ecc), eOk ? '' : 'consistent with a circular orbit');
    if (eOk && w) add(G, 'Argument of periastron ω', '$\\omega$', w, '°', 'deg', cv(cj.omega));
    if (j.rv.others_left_out) add(G, 'Other planets not in the velocity model', '', String(j.rv.others_left_out), '', '', '', 'too few velocities to place them: their signal is left in the jitter');
    for (const o of j.rv.others || []) add(G, `Amplitude of ${o.name}`, `$K_{\\rm ${o.suffix}}$`, { median: o.k_ms, lo: NaN, hi: NaN }, ' m/s', 'm\\,s$^{-1}$', '', `a velocity signal only (${num(o.k_sigma, 1)}σ), at ${num(o.per, 3)} d`);
    if (j.in_transit_left_out) add(G, 'Velocities during a transit', '', `${j.in_transit_left_out} left out`, '', '', '', 'the Rossiter-McLaughlin effect is not modelled'); }
  // the planet's transits of several missions in one fit (tools/survey/multifit.mjs): one Rp/R★, limb darkening per band
  const mu = P.multi && P.multi.status === 'ok' ? P.multi : null;
  if (mu) { const G = `${mu.missions.join(' and ')} in one fit`, p = mu.parameters, T0 = p.t0_last && fin(p.t0_last.median) ? p.t0_last : p.t0;
    add(G, 'Period P', '$P$', p.per, ' d', 'd', '', `${mu.bands.map((b) => `${b.label}: ${b.windows} transits, ${b.points} points, χ² ${num(b.chi2, 0)}`).join('; ')}${mu.converged ? '' : '; the sampler did not converge, the uncertainties are approximate'}`);
    add(G, 'Mid-transit T0', '$T_0$', T0, ' BJD_TDB', 'BJD$_{\\rm TDB}$', '', T0 === p.t0 ? 'middle of the data' : 'latest transit');
    add(G, 'Rp/R★', '$R_p/R_\\star$', p.rprs, '', '', '', 'one value for all missions: light of another star that differs between their apertures is not modelled');
    for (const x of mu.single) add(G, `Rp/R★, ${x.mission} alone`, `$R_p/R_\\star$ (${x.mission})`, x.rprs, '', '', '', mu.single.length === 2 && x === mu.single[1] && fin(mu.rprs_between_missions_sigma) ? `${num(mu.rprs_between_missions_sigma, 1)}σ from ${mu.single[0].mission}'s` : '');
    add(G, 'Impact parameter b', '$b$', p.b);
    add(G, 'Inclination i', '$i$', p.inc, '°', 'deg');
    add(G, 'a/R★', '$a/R_\\star$', p.ars, '', '', '', 'Kepler\'s law with M★ and R★');
    add(G, 'Duration T14', '$T_{14}$', p.t14_h, ' h', 'h');
    mu.bands.forEach((b, i) => { const s = i ? `_band${i + 1}` : ''; add(G, `Limb darkening u1, ${b.label}`, `$u_1$ (${b.label})`, p[`ld0${s}`]); add(G, `Limb darkening u2, ${b.label}`, `$u_2$ (${b.label})`, p[`ld1${s}`]); }); }
  // every transiting planet of the star in one fit (tools/survey/sysfit.mjs): one stellar density gives every a/R★
  const sf = P.system_fit;
  if (sf) { const G = `All ${sf.planets.length} planets in one fit (${sf.mission})`, p = sf.parameters;
    add(G, 'Rp/R★', '$R_p/R_\\star$', p.rprs, '', '', '', `${sf.windows} windows; with ${sf.planets.filter((n) => n !== P.name).join(', ')}${sf.converged ? '' : '; the sampler did not converge, the uncertainties are approximate'}`);
    add(G, 'Impact parameter b', '$b$', p.b);
    add(G, 'Inclination i', '$i$', p.inc, '°', 'deg');
    add(G, 'a/R★', '$a/R_\\star$', p.ars, '', '', '', 'Kepler\'s law with the star shared by all planets');
    add(G, 'Duration T14', '$T_{14}$', p.t14_h, ' h', 'h');
    add(G, 'Stellar density ρ★', '$\\rho_\\star$', sf.rho_star, ' g/cm³', 'g\\,cm$^{-3}$', '', sf.warnings.length ? sf.warnings.join(' ') : 'one density for every planet'); }
  const one = (v, e) => ({ median: v, lo: v - e, hi: v + e });
  // every mission's times with the literature's (tools/survey/baseline.mjs): a flag is a candidate, never a detection
  const bl = P.baseline;
  if (bl && bl.quadratic) { const G = 'All published times', Q = bl.quadratic, flag = bl.flags && bl.flags.length ? bl.flags.join(', ') : null;
    add(G, 'Period P', '$P$', one(bl.linear.per, bl.linear.per_err), ' d', 'd', '', `${bl.n} times over ${num(bl.span_years, 1)} yr (${Object.entries(bl.groups).map(([k, v]) => `${k} ${v}`).join(', ')})`);
    add(G, 'Change of period dP/dt', '$\\dot P$', one(Q.dPdt_ms_yr, Q.err_ms_yr), ' ms/yr', 'ms\\,yr$^{-1}$', '', `ΔBIC ${num(Q.d_bic, 1)}${flag ? `; ${flag}: a candidate, not a detection (precession, a companion or the star's acceleration give the same curve)` : '; no flag'}`);
    if (bl.tide && bl.tide.q_star) add(G, 'Tidal quality factor Q′★', '$Q\'_\\star$', (() => { const [m, x] = bl.tide.q_star.toExponential(1).split('e'); return `${m} × 10^${+x}`; })(), '', '', '', 'if the change is orbital decay (mass ratio and a/R★ of these fits)'); }
  if (t) {
    const e = t.ephemeris, q = t.quadratic, pr = t.periodic;
    add('Transit times', 'Period P', '$P$', one(e.per, e.per_err), ' d', 'd', '', `${t.n} transits timed one by one, ${t.sectors} sectors`);
    add('Transit times', 'T0', '$T_0$', fin(e.t0_last) ? one(e.t0_last, e.t0_last_err) : one(e.t0, e.t0_err), ' BJD_TDB', 'BJD$_{\\rm TDB}$', '', fin(e.t0_last) ? 'latest transit' : 'weighted mean epoch');
    add('Transit times', 'Scatter of O−C', 'rms(O$-$C)', { median: t.rms_min, lo: NaN, hi: NaN }, ' min', 'min', '', `median error ${num(t.median_err_min, 2)} min; χ²/dof ${num(e.chi2r, 1)}`);
    if (pr) add('Transit times', 'Strongest period in O−C', '$P_{\\rm TTV}$', { median: pr.period_days, lo: NaN, hi: NaN }, ' d', 'd', '', `±${num(pr.amp_min, 1)} min; false-alarm probability ${pr.fap < 1e-3 ? pr.fap.toExponential(0) : num(pr.fap, 3)}${pr.alias_risk ? '; may be an alias of the sectors\' spacing' : ''}`);
    if (q) add('Transit times', 'Change of period dP/dt', '$\\dot P$', one(q.dPdt_ms_yr, q.err_ms_yr), ' ms/yr', 'ms\\,yr$^{-1}$', '', `ΔBIC ${num(q.d_bic, 1)} against a constant period`);
  }
  if (sh && sh.mode === 'sectors' && sh.ephemeris) {
    const e = sh.ephemeris;
    add('Transit times', 'Mean period P', '$\\bar P$', one(e.per, e.per_err), ' d', 'd', cv(c.ephemeris_period_days ?? c.period_days), `${e.n} sectors' mid-times; ${sh.detected} of ${sh.n_sectors} sectors above the control search`);
    add('Transit times', 'Local period, sector by sector', '$P_{\\rm local}$', `${Math.min(...sh.sectors.map((r) => r.per)).toFixed(3)} to ${Math.max(...sh.sectors.map((r) => r.per)).toFixed(3)} d`, '', '', c.period_days ? `${c.period_days} (osculating)` : '', 'the period wanders with the timing variations');
    if (sh.sector_oc && sh.sector_oc.periodic) { const pr = sh.sector_oc.periodic; add('Transit times', 'Strongest period in the sectors\' O−C', '$P_{\\rm TTV}$', { median: pr.period_days, lo: NaN, hi: NaN }, ' d', 'd', '', `±${num(pr.amp_min, 1)} min over ${sh.sector_oc.n} sectors; false-alarm probability ${pr.fap < 1e-3 ? pr.fap.toExponential(0) : num(pr.fap, 3)}${pr.alias_risk ? '; may be an alias of the sampling' : ''}`); }
    if (e.ttv) add('Transit times', 'O−C half-amplitude', '$A_{\\rm TTV}$', { median: e.ttv.amp_min, lo: NaN, hi: NaN }, ' min', 'min', '', `a sinusoid of ${e.ttv.period_days.toFixed(1)} d (${e.ttv.from}); scatter about it ${num(e.rms_min, 0)} min`);
  }
  return rows;
}
const cellText = (r) => (r.q ? r.q.text || (fin(r.q.lo) ? pm(r.q, r.unit) : `${+r.q.median.toPrecision(3)}${r.unit}`) : '—');
/** The table as Markdown and as LaTeX (a tabular; booktabs rules), for pasting into a document. */
export function parametersMarkdown(name, rows) {
  const out = [`**${name}** (ESL survey)`, '', '| Parameter | Value | Catalogue | Note |', '|---|---|---|---|']; let g = null;
  for (const r of rows) { if (r.group !== g) { g = r.group; out.push(`| *${g}* | | | |`); } out.push(`| ${r.label} | ${cellText(r)} | ${r.cat || ''} | ${r.note || ''} |`); }
  return out.join('\n') + '\n';
}
export function parametersLatex(name, rows) {
  const esc = (s) => String(s || '').replace(/([%&#_])/g, '\\$1').replace(/★/g, '$_\\star$').replace(/⊕/g, '$_\\oplus$').replace(/±/g, '$\\pm$').replace(/−/g, '$-$').replace(/χ²/g, '$\\chi^2$').replace(/ρ/g, '$\\rho$').replace(/Δ/g, '$\\Delta$').replace(/°/g, '$^\\circ$').replace(/σ/g, '$\\sigma$').replace(/⁻³/g, '$^{-3}$').replace(/¼|½/g, '');
  const val = (r) => { if (!r.q) return '--'; if (r.q.text) return esc(r.q.text); const q = fin(r.q.lo) ? pmParts(r.q) : { v: String(+r.q.median.toPrecision(3)) }; return (q.up === undefined ? `$${q.v}$` : q.up === q.dn ? `$${q.v} \\pm ${q.up}$` : `$${q.v}^{+${q.up}}_{-${q.dn}}$`) + (r.texUnit ? ` ${r.texUnit}` : ''); };
  const out = ['\\begin{table}', `\\caption{${esc(name)}: parameters from the ESL survey of ${MIS()} transits.}`, '\\begin{tabular}{llll}', '\\toprule', 'Parameter & Value & Catalogue & Note \\\\', '\\midrule']; let g = null;
  for (const r of rows) { if (r.group !== g) { if (g !== null) out.push('\\midrule'); g = r.group; out.push(`\\multicolumn{4}{l}{\\textit{${esc(g)}}} \\\\`); } out.push(`${r.tex} & ${val(r)} & ${esc(r.cat)} & ${esc(r.note)} \\\\`); }
  out.push('\\bottomrule', '\\end{tabular}', '\\end{table}');
  return out.join('\n') + '\n';
}
async function copyText(txt, msg, what) {
  try { await navigator.clipboard.writeText(txt); msg.textContent = `${what} copied.`; }
  catch { const ta = h('textarea', { style: 'position:fixed;left:-9999px' }); ta.value = txt; document.body.append(ta); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { /* shown below */ } ta.remove(); msg.textContent = ok ? `${what} copied.` : 'The browser did not allow copying: use "Save" instead.'; }
}
function parameterTable(S, P, k) {
  const rows = parameterRows(S, P); if (!rows.length) return [];
  const body = []; let g = null;
  for (const r of rows) { if (r.group !== g) { g = r.group; body.push(h('tr', { class: 'grp' }, h('th', { colspan: 4, scope: 'colgroup', style: 'text-align:left;font-weight:600;padding-top:8px' }, g))); }
    body.push(h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, r.label), h('td', { style: 'white-space:nowrap' }, cellText(r)), h('td', { style: 'white-space:nowrap' }, r.cat || ''), h('td', { class: 'hint' }, r.note || ''))); }
  const msg = h('span', { class: 'hint', role: 'status', id: `copyMsg${k}` });
  return [h('div', { class: 'tried', style: 'padding:0;margin-top:10px' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: `parTable${k}`, class: 'kv cmp' },
    h('thead', {}, h('tr', {}, ['Parameter', 'This survey', 'Catalogue', ''].map((x) => h('th', { scope: 'col', style: 'text-align:left;font-weight:500' }, x)))), h('tbody', {}, body)))),
  h('div', { class: 'row', style: 'margin-top:6px;gap:8px;flex-wrap:wrap;align-items:center' },
    h('button', { class: 'btn', type: 'button', id: `copyTex${k}`, onclick: () => copyText(parametersLatex(P.name, rows), msg, 'LaTeX table') }, 'Copy as LaTeX'),
    h('button', { class: 'btn', type: 'button', id: `copyMd${k}`, onclick: () => copyText(parametersMarkdown(P.name, rows), msg, 'Markdown table') }, 'Copy as Markdown'), msg)];
}
/** The global fit as a light curve: every transit laid on the others at its own time (timing variations taken out), binned, with the model; residuals under it. */
function foldFigure(P, k) {
  const F = P.fit.fold, ppm = (v) => (v - 1) * 1e6, y = F.flux.map(ppm), e = F.err.map((v) => v * 1e6), res = F.flux.map((v, i) => (v - F.binned_model[i]) * 1e6);
  const render = (ctx, W, H, print, title) => {
    const th = print ? PHOT_PRINT : PHOT_THEME, H2 = Math.round(H * 0.3), H1 = H - H2;
    renderPanel(ctx, W, H1, { x: F.hours, series: [{ y, err: e, color: th.data, kind: 'dots', size: 2.4, label: `${F.windows} transits, binned` }, { x: F.model.hours, y: F.model.flux.map(ppm), color: th.ok, kind: 'line', size: 1.6, label: 'fit' }], yLabel: axisLabel('Relative flux (ppm)'), title: title || '' }, th);
    ctx.save(); ctx.translate(0, H1); renderPanel(ctx, W, H2, { x: F.hours, series: [{ y: res.map(() => 0), color: th.ok, kind: 'line', size: 1 }, { y: res, err: e, color: th.data, kind: 'dots', size: 2.4 }], xLabel: axisLabel('Time from mid-transit (h)'), yLabel: 'Residual' }, th); ctx.restore();
  };
  return figure(`cvFit${k}`, `The transits of ${P.name} laid on one another with the fitted model, and the residuals`, `${stem(P.name)}_transit`, `${P.name}: ${F.windows} ${MIS()} transits and the fit (ESL survey)`, render, () => 'hours_from_mid_transit,relative_flux,flux_err,points,model\n' + F.hours.map((x, i) => `${x},${F.flux[i]},${F.err[i]},${F.n[i]},${F.binned_model[i]}`).join('\n') + '\n', 320);
}
// the orbit count along the top of a plot against time: ticks at round epochs
const epochTicks = (eA, eB, xOf) => ({ label: 'Orbit number (epoch)', ticks: niceTicks(Math.min(eA, eB), Math.max(eA, eB), 7).map((E) => Math.round(E)).filter((E, i, a) => a.indexOf(E) === i).map((E) => ({ x: xOf(E), text: String(E) })) });

/** How a planet too shallow to time transit by transit was treated (tools/survey/shallow.mjs), in a sentence or two. */
export function shallowText(sh) {
  const F = sh.fold, fold = F ? `folded at one period the transit is ${(F.depth * 1e6).toFixed(0)} ± ${(F.err * 1e6).toFixed(0)} ppm at SNR ${F.snr.toFixed(1)} (the same search at other phases reaches ${F.control_snr.toFixed(1)})` : 'the fold at one period gave nothing';
  if (sh.mode === 'sectors') return `Too shallow to time one transit, and its transits do not keep one period: ${fold}, so each sector was searched for its own period and phase (${sh.detected} of ${sh.n_sectors} above the same search beside the planet's period) and the transits are stacked at those local times. The alignment is chosen on the data, so the depth is biased high.`;
  if (sh.mode === 'folded') return `${F.single_snr >= 5 ? `Its transits were not timed one by one (one alone reaches SNR ${F.single_snr.toFixed(1)}, so they could be)` : 'Too shallow to time one transit'}: ${fold}, and all transits are fitted at that period. Timing variations, if it has any, are not measured and make the fitted transit shallower and longer.`;
  return `Not recovered in the ${MIS()} data: ${fold}, and ${sh.detected} of ${sh.n_sectors} sectors searched on their own are above their control. The catalogue's values stand; nothing of our own is fitted.`;
}

function planetCard(S, P, k) {
  const t = P.timing, f = P.fit && P.fit.status === 'ok' ? P.fit : null, sh = P.shallow || null;
  const kids = [h('h2', { style: 'margin-top:0' }, P.name, P.candidate_of_tess ? h('span', { class: 'hint', style: 'font-weight:400' }, '  (TESS candidate, not a confirmed planet)') : null)];
  if (t && t.flags && t.flags.length) kids.push(h('p', { class: 'note', id: `flags${k}` }, `Timing: ${t.flags.join('; ')} (a flag for follow-up, not a detection).`));
  if (sh) kids.push(h('p', { class: 'hint', id: `shallow${k}` }, shallowText(sh)));
  if (f && f.fold) kids.push(h('div', { style: 'margin-top:6px' }, foldFigure(P, k)));
  if (f && !f.converged) kids.push(h('p', { class: 'hint' }, 'The sampler did not converge: the uncertainties are approximate.'));
  if (f && (f.warnings || []).length) kids.push(h('p', { class: 'hint' }, f.warnings.join(' ')));
  kids.push(h('div', { id: `every${k}` }), ...parameterTable(S, P, k));
  if (t && t.status === 'ok') {
    const e = t.ephemeris, oc = t.oc, x = oc.map((r) => r.t - 2457000), sel = { i: -1 };
    // what the table's companions would do to these times (ttvModeCurve), ranked by χ² against the measured times:
    // every curve has the same free numbers (an offset, a slope, the phases), so χ² ranks them as the evidence would
    const ce = P.companion_estimate, all = ce ? [...(ce.modes || []), ...(ce.inner_modes || []), ...(ce.ecc_modes || [])].filter((m) => m.curve) : [];
    const chi2Of = (m) => oc.reduce((a, r) => a + ((r.oc_min - ttvCurveAt(m.curve, r.epoch)) / r.err_min) ** 2, 0);
    const ranked = all.map((m) => ({ m, chi2: chi2Of(m) })).sort((a, b) => a.chi2 - b.chi2);
    // the three best, and for each known planet the group that holds it or is nearest to it in period ratio
    const cand = [...ranked.slice(0, 3), ...ranked.slice(3).filter((q, i, a) => (q.m.holds || q.m.near) && a.findIndex((x) => (x.m.holds || x.m.near) === (q.m.holds || q.m.near)) === i && !ranked.slice(0, 3).some((x) => (x.m.holds || x.m.near) === (q.m.holds || q.m.near)))];
    const e0 = oc[0].epoch, tc0 = oc[0].t - oc[0].oc_min / 1440, eAll = Array.from({ length: oc[oc.length - 1].epoch - e0 + 1 }, (_, i) => e0 + i), xOf = (E) => tc0 + (E - e0) * e.per - 2457000, xAll = eAll.map(xOf);
    const f3 = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(2));
    P.curves = cand.map(({ m, chi2 }, i) => ({ m, chi2, key: CURVE_COLOURS[i % CURVE_COLOURS.length], on: true, y: eAll.map((E) => ttvCurveAt(m.curve, E)),
      label: `${m.inner ? 'inner' : 'outer'} ${m.curve.period_days} d, ${m.curve.mass_mjup >= 0.1 ? `${m.curve.mass_mjup} MJ` : `${+(m.curve.mass_mjup * 317.83).toPrecision(2)} M⊕`}${m.ecc ? `, e ${m.ecc}` : ''}` }));
    const panel = (th, title) => ({ x, series: [{ y: oc.map(() => 0), color: th.text, kind: 'line', size: 1, label: 'linear ephemeris' }, ...P.curves.filter((c) => c.on).map((c) => ({ x: xAll, y: c.y, color: th[c.key], kind: 'line', size: 1.3, label: c.label })), { y: oc.map((r) => r.oc_min), err: oc.map((r) => r.err_min), color: th.model, kind: 'dots', size: 2.6, label: `${MIS()} transits` },
      ...(sel.i >= 0 && !title ? [{ y: oc.map((r, i) => (i === sel.i ? r.oc_min : NaN)), color: th.star, kind: 'dots', size: 4.5 }] : [])], xLabel: axisLabel('Time (BJD_TDB − 2457000)'), yLabel: axisLabel('O−C (min)'), xTop: epochTicks(e0, oc[oc.length - 1].epoch, xOf), title: title || '' });
    const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, panel(th, title), th); };
    const fig = figure(`cvOc${k}`, `Observed minus calculated transit times of ${P.name} against time and orbit number. Point at a transit, or choose one in the list below, to see its photometry.`, `${stem(P.name)}_oc`, `${P.name}: transit times against the linear ephemeris (ESL survey, ${MIS()})`, render, () => 'epoch,bjd_tdb,oc_min,err_min,sector\n' + oc.map((r) => [r.epoch, r.t, r.oc_min, r.err_min, r.sector].join(',')).join('\n') + '\n'
      + (P.curves.some((c) => c.on) ? `\n# companions of the look-up table (amplitudes and periods from the table, phases fitted to the times above): O-C in minutes\nepoch,bjd_tdb_linear,${P.curves.filter((c) => c.on).map((c) => `"${c.label}"`).join(',')}\n` + eAll.map((E, i) => [E, (xAll[i] + 2457000).toFixed(6), ...P.curves.filter((c) => c.on).map((c) => c.y[i].toFixed(3))].join(',')).join('\n') + '\n' : ''), 300);
    const cv = fig[0], box = h('div', { id: `lc${k}`, style: 'margin-top:8px' });
    const pick = h('select', { id: `pick${k}`, style: 'max-width:100%;min-width:0', 'aria-label': `A transit of ${P.name}, to see its photometry`, onchange: (ev) => choose(+ev.target.value) }, h('option', { value: -1 }, 'Choose a transit…'), oc.map((r, i) => h('option', { value: i }, `epoch ${r.epoch}, ${PART()} ${r.sector}: O−C ${r.oc_min >= 0 ? '+' : '−'}${Math.abs(r.oc_min).toFixed(1)} ± ${r.err_min.toFixed(1)} min`)));
    const choose = (i) => { if (i === sel.i) return; sel.i = i; pick.value = String(i); redraw(); if (i >= 0) showTransit(P, t, oc[i], box, k); else box.replaceChildren(); };
    const nearest = (ev) => { const b = cv.getBoundingClientRect(), Sc = panelScales(b.width, b.height, panel(PHOT_THEME, null)), px = ev.clientX - b.left, py = ev.clientY - b.top; let best = -1, d = 18 * 18; oc.forEach((r, i) => { const q = (Sc.X(x[i]) - px) ** 2 + (Sc.Y(r.oc_min) - py) ** 2; if (q < d) { d = q; best = i; } }); return best; };
    cv.style.cursor = 'crosshair'; cv.style.touchAction = 'manipulation';
    cv.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') { const i = nearest(ev); if (i >= 0) choose(i); } });
    cv.addEventListener('click', (ev) => { const i = nearest(ev); if (i >= 0) choose(i); });
    kids.push(h('h3', {}, 'Transit times'), fig[0], h('div', { class: 'row', style: 'margin-top:6px;gap:8px;flex-wrap:wrap' }, h('label', { style: 'flex:1 1 240px;min-width:0;max-width:100%' }, 'Transit', pick), fig[1]), box);
    if (ce && P.curves.length) {
      const sw = (c) => h('label', { class: 'tog', style: 'display:inline-flex;gap:6px;align-items:center;white-space:nowrap' }, h('input', { type: 'checkbox', checked: c.on, 'aria-label': `Draw the companion at ${c.label} on the O−C figure`, onchange: (ev) => { c.on = ev.target.checked; redraw(); } }), h('span', { 'aria-hidden': 'true', style: `display:inline-block;width:18px;height:3px;border-radius:2px;background:${PHOT_THEME[c.key]}` }));
      const dyn = S.followup && S.followup.dynamics, nb = dyn && (dyn.ttv || []).find((r) => r.planet === P.name && r.status === 'ok' && r.simulated && fin(r.simulated.half_amplitude_in_tess_span_min) && (r.simulated.periods_days || []).length);
      const rng = (a) => (f3(a[0]) === f3(a[1]) ? f3(a[0]) : `${f3(a[0])}–${f3(a[1])}`), chiL = oc.reduce((a, r) => a + (r.oc_min / r.err_min) ** 2, 0);
      // the group's periods in the residual search of this star (companionWindows): the largest dip there against the noise floor, and the size found at SNR 7.1
      const seenCells = (w) => (!w ? [h('td', {}, '—'), h('td', {}, '—')] : [
        h('td', { title: `Highest value of the cleaned periodogram in this range of periods; ${Math.round(100 * w.searched)}% of the range was tested. The noise reaches SNR ${w.noise_snr.toFixed(1)} (${w.noise_from}). A dip above that is a candidate, never a detection.` }, w.peak ? `${w.peak.snr.toFixed(1)} at ${f3(w.peak.per)} d${w.above_noise ? '' : ' (in the noise)'}${w.searched < 0.5 ? `; ${Math.round(100 * w.searched)}% tested` : ''}` : 'not tested'),
        h('td', { title: `A transit of ${w.depth_limit_ppm == null ? '—' : w.depth_limit_ppm} ppm would reach SNR 7.1 at the middle of the range, if the transits repeat on a line: the companion's own timing variation weakens this.${w.b_coplanar ? ` In the transiting planet's plane its impact parameter would be ${w.b_coplanar.join(' to ')}.` : ''}` }, w.radius_limit_rearth == null ? '—' : `${f3(w.radius_limit_rearth)}${w.transits_if_coplanar === 'no' ? ' (at most grazing if coplanar)' : w.transits_if_coplanar === 'part of the range' ? ' (transits in part of the range if coplanar)' : ''}`)]);
      kids.push(h('h3', {}, 'What companion would give this timing?'),
        h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: `compTable${k}` }, h('thead', {}, h('tr', {}, ['Plot', 'Orbit', 'Period ratio', 'Period (d)', 'Mass (M Jup)', 'Mass (M⊕)', 'χ²', ...(P.curves.some((c) => c.m.seen) ? ['Largest dip there (SNR)', 'Found if larger than (R⊕)'] : [])].map((q) => h('th', {}, q)))),
          h('tbody', {}, P.curves.map((c) => h('tr', {}, h('td', {}, sw(c)), h('td', {}, `${c.m.inner ? 'inside' : 'outside'}${c.m.ecc ? `, e = ${c.m.ecc}${c.m.omega !== undefined ? `, ω = ${c.m.omega}°` : ''}` : ', circular'}${c.m.holds ? ` (holds ${c.m.holds})` : c.m.near ? ` (nearest to ${c.m.near})` : ''}`), ...[rng(c.m.ratio), rng(c.m.period_days), rng(c.m.mass_mjup), c.m.mass_mearth ? rng(c.m.mass_mearth) : rng(c.m.mass_mjup.map((v) => v * 317.83))].map((q) => h('td', { style: 'white-space:nowrap' }, q)), h('td', {}, c.chi2.toFixed(0)), ...(P.curves.some((x) => x.m.seen) ? seenCells(c.m.seen) : []))))))),
        h('p', { class: 'hint', id: `comp${k}` }, `The three best of ${(ce.groups || 0) + (ce.inner_groups || 0) + (ce.ecc_modes || []).length || all.length} groups of a table of three-body simulations (companions outside${ce.inner_modes ? ' and inside' : ''} the orbit), by χ² against the ${oc.length} times (a line alone: ${chiL.toFixed(0)})${P.curves.length > 3 ? ', and the group nearest to each known planet' : ''}. Where to start an N-body fit, not a measurement.${P.curves.some((c) => c.m.seen) ? ' The last two columns read the search below at each group\'s periods: a dip there is a candidate, and the size limit holds only for a companion that transits.' : ''}${(ce.known || []).length ? ` Known: ${ce.known.map((o) => `${o.name} at ${f3(o.period_days)} d (ratio ${f3(o.ratio)}${fin(o.circular_amp_min) ? `; on a circular orbit ±${f3(o.circular_amp_min)} min` : ''})`).join(', ')}.` : ''}${nb ? ` The catalogue's orbits integrated (N-body) give ±${nb.simulated.half_amplitude_in_tess_span_min.toFixed(1)} min with a period of ${nb.simulated.periods_days[0].toFixed(0)} d; measured ±${nb.measured.half_amplitude_min.toFixed(1)} min.` : ''}`));
    }
  } else if (sh && sh.mode === 'sectors' && sh.ephemeris) {
    // a planet timed sector by sector: one point per sector, the sinusoid at its neighbour's O − C period
    const e = sh.ephemeris, oc = e.oc, x = oc.map((r) => r.t - 2457000), xs = Array.from({ length: 400 }, (_, i) => x[0] + ((x[x.length - 1] - x[0]) * i) / 399);
    const model = e.ttv ? xs.map((v) => e.ttv.amp_min * Math.sin((2 * Math.PI * (v + 2457000 - e.ttv.t_ref)) / e.ttv.period_days + e.ttv.phase)) : null, xOf = (E) => e.t0 + E * e.per - 2457000;
    const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, { x, series: [{ y: oc.map(() => 0), color: th.text, kind: 'line', size: 1, label: 'linear ephemeris' }, ...(model ? [{ x: xs, y: model, color: th.ok, kind: 'line', size: 1.3, label: `sinusoid, ${e.ttv.period_days.toFixed(1)} d` }] : []), { y: oc.map((r) => r.oc_min), err: oc.map((r) => r.err_min), color: th.model, kind: 'dots', size: 3, label: `one point per ${MIS()} ${PART()}` }], xLabel: axisLabel('Time (BJD_TDB − 2457000)'), yLabel: axisLabel('O−C (min)'), xTop: epochTicks(oc[0].epoch, oc[oc.length - 1].epoch, xOf), title: title || '' }, th); };
    kids.push(h('h3', {}, `Transit times, ${PART()} by ${PART()}`), ...figure(`cvOc${k}`, `Observed minus calculated mid-times of ${P.name}, one per ${MIS()} ${PART()}, against time and orbit number`, `${stem(P.name)}_oc`, `${P.name}: ${PART()} mid-times against the linear ephemeris (ESL survey, ${MIS()})`, render, () => 'sector,epoch,bjd_tdb,oc_min,err_min,sinusoid_min,local_period_days,snr,above_control\n' + oc.map((r) => [r.sector, r.epoch, r.t, r.oc_min, r.err_min, r.model_min, r.local_period, r.snr, r.detected ? 1 : 0].join(',')).join('\n') + '\n', 300),
      e.ambiguous ? h('p', { class: 'note' }, 'The number of orbits across the gaps between seasons is not settled: another count fits nearly as well.') : null);
  } else if (t) kids.push(h('p', { class: 'hint' }, `${t.n} transit time${t.n === 1 ? '' : 's'} kept: too few for an ephemeris of our own.`));
  // every mission's times with the literature's (tools/survey/baseline.mjs), against the line through all of them; the
  // parabola is drawn whether or not it is flagged, and a flag is a candidate, never a detection
  const bl = P.baseline;
  if (bl && bl.oc && bl.oc.length && bl.linear) {
    const oc = bl.oc, Q = bl.quadratic, x = oc.map((r) => r.t - 2457000), kinds = [...new Set(oc.map((r) => r.data))].sort((a, b) => (a === 'literature') - (b === 'literature') || a.localeCompare(b));
    const key = { literature: 'data', TESS: 'model', Kepler: 'ok', K2: 'warn' }, lab = (d) => (d === 'literature' ? 'published times' : `${d} (this survey)`);
    // the parabola is exact through three of its own values (it is a quadratic in the orbit number)
    const withC = oc.filter((r) => fin(r.curve_min)).sort((a, b) => a.epoch - b.epoch), three = withC.length >= 3 && withC[withC.length - 1].epoch > withC[0].epoch ? [withC[0], withC[withC.length >> 1], withC[withC.length - 1]] : null;
    const eA = Math.min(...oc.map((r) => r.epoch)), eB = Math.max(...oc.map((r) => r.epoch)), xOf = (E) => bl.linear.t0 + (E - bl.linear.epoch0) * bl.linear.per - 2457000;
    const es = Array.from({ length: 300 }, (_, i) => eA + ((eB - eA) * i) / 299), lag = three && three[0].epoch < three[1].epoch && three[1].epoch < three[2].epoch ? (E) => three.reduce((a, p, i) => a + p.curve_min * three.reduce((m, q, j) => (j === i ? m : (m * (E - q.epoch)) / (p.epoch - q.epoch)), 1), 0) : null;
    const flag = bl.flags && bl.flags.length ? bl.flags.join(', ') : null;
    const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, { x, series: [{ y: oc.map(() => 0), color: th.text, kind: 'line', size: 1, label: 'linear ephemeris' },
      ...(lag && Q ? [{ x: es.map(xOf), y: es.map(lag), color: th.bad, kind: 'line', size: 1.3, label: `changing period, ${num(Q.dPdt_ms_yr, 1)} ± ${num(Q.err_ms_yr, 1)} ms/yr${flag ? '' : ' (not flagged)'}` }] : []),
      ...kinds.map((d) => ({ y: oc.map((r) => (r.data === d ? r.oc_min : NaN)), err: oc.map((r) => r.err_min), color: th[key[d] || 'post'], kind: 'dots', size: d === 'literature' ? 2.8 : 2.2, label: lab(d) }))], xLabel: axisLabel('Time (BJD_TDB − 2457000)'), yLabel: axisLabel('O−C (min)'), xTop: epochTicks(eA, eB, xOf), title: title || '' }, th); };
    kids.push(h('h3', {}, 'All published times'), ...figure(`cvBase${k}`, `Observed minus calculated transit times of ${P.name} over ${num(bl.span_years, 1)} years: published times and this survey's, with the curve of a changing period`, `${stem(P.name)}_baseline`, `${P.name}: all transit times against one linear ephemeris (ESL survey and the literature)`, render,
      () => 'epoch,bjd_tdb,oc_min,err_min,data,reference,changing_period_min\n' + oc.map((r) => [r.epoch, r.t, r.oc_min, r.err_min, r.data, `"${r.ref || ''}"`, fin(r.curve_min) ? r.curve_min : ''].join(',')).join('\n') + '\n', 280),
      h('p', { class: 'hint', id: `base${k}` }, `${bl.n} times over ${num(bl.span_years, 1)} yr against the line through all of them. ${flag ? `Flagged ${flag}: a candidate, not a detection (precession, a companion or the star's acceleration give the same curve).` : 'The curve is not flagged: the line describes the times.'}`));
  }
  const noTransit = P.catalogue && P.catalogue.transiting === false;
  if (!t && !f && !sh) kids.push(h('p', { class: 'hint' }, noTransit ? 'Not known to transit (the catalogue\'s values, from radial velocities): no result from its light curves.' : 'No result of our own yet: the transits are too shallow to time one by one.'));
  kids.push(useLinks(P, t, noTransit));
  return h('div', { class: 'card', id: `planet${k}`, style: 'padding:12px 14px;margin-top:10px' }, kids);
}
const CURVE_COLOURS = ['star', 'ok', 'post', 'bad', 'data', 'warn'];   // theme keys, so screen and saved figure agree

// ---- where a planet's results go next: the analyzer (timing, N-body, velocities) and the planner ------------------------
function useLinks(P, t, noTransit = false) {
  const q = encodeURIComponent(P.name), ok = t && t.status === 'ok', plan = ok && surveyEphemeris(planningEntry(t));
  return h('div', { class: 'uselinks', style: 'margin-top:10px' },
    h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
      noTransit ? null : h('a', { class: 'btn', href: `${ROOT}analyze/?planet=${q}&tt=find`, title: 'Opens the analyzer on its Timing tab with the published mid-transit times; its Dynamics block integrates the system and searches for a companion that explains the timing' }, 'Timing and N-body in the analyzer'),
      P.candidate_of_tess ? null : h('a', { class: 'btn', href: `${ROOT}analyze/?planet=${q}&rv=find`, title: 'Opens the analyzer and searches the public archives for radial velocities of the star' }, 'Radial velocities in the analyzer'),
      noTransit ? null : h('a', { class: 'btn', href: `${ROOT}plan/?planet=${q}${plan ? '&eph=survey' : ''}`, title: plan ? `The planner with this ephemeris${plan.ttvErr > 0 ? `; ${(plan.ttvErr * 1440).toFixed(0)} min is added to the uncertainty of each predicted time for the timing variations` : ''}` : 'The planner (the survey has no ephemeris that holds a period: the published one is used)' }, plan ? 'Plan transits with this ephemeris' : 'Plan transits'),
      P.candidate_of_tess ? null : h('a', { class: 'btn', href: `${ROOT}planet/${planetSlug(P.name)}/`, title: 'The planet\'s own page: catalogue values with their papers, published transit times, the next transits from any observatory' }, 'Planet page')));
}

// ---- follow-up: the search with the known planets taken out; what the archives hold for a further analysis ---------------
// tools/survey/residual.mjs. A peak here is a candidate for follow-up, never a detection.
function followCard(S) {
  const F = S.followup, R = F && F.residual, D = F && F.dynamics, kids = [h('h2', { style: 'margin-top:0' }, 'Follow-up: is there another planet?')];
  if (R) {
    const rsp = R.spectrum, names = R.masked.map((m) => m.name).join(' and '), ex = rsp.excluded || [], ppm = (x) => (x * 1e6).toFixed(0);
    const out = (per) => ex.some((z) => per >= z.lo && per <= z.hi), base = rsp.snr_clean || rsp.snr;
    // nothing is drawn or looked for where an orbit would not be stable beside a known planet, or the data do not test
    const y = base.map((v, i) => (v == null || out(rsp.periods[i]) ? null : v));
    // a peak is judged against the periodogram around it (localPeaks: the running median and scatter in log period),
    // not against one SNR for all periods: the level rises with period
    const L = localPeaks(rsp.periods, y, { breaks: rsp.trains_above ? [rsp.trains_above] : [] }), dipAt = (per) => { const off = (p) => Math.abs(p.per / per - 1); return R.peaks.filter((p) => off(p) < 0.01).sort((a, b) => off(a) - off(b))[0] || null; }; // the nearest: its shape decides whether the peak counts
    // a peak whose dip has no transit's shape (shapeSetAside: longer than a transit across this star lasts, the star's
    // variability at that period, or a fold that samples few of the transit's phases) is listed with its reason and not counted
    const peaks = L.peaks.slice(0, 8).map((q) => { const dip = dipAt(q.per); return { ...q, dip, shape: dip ? shapeSetAside(dip, R) : null }; }), cands = peaks.filter((p) => !p.shape), shaped = peaks.length - cands.length;
    const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME, nar = W < 480;
      renderPanel(ctx, W, H, { x: rsp.periods, xLog: true, series: [{ y, color: th.data, kind: 'line', size: 1, label: nar ? 'search' : rsp.snr_clean ? 'periodogram, aliases removed' : 'periodogram' }, { y: L.trend, color: th.text, kind: 'line', size: 1, label: nar ? 'median' : 'running median' }, { y: L.level, color: th.warn, kind: 'line', size: 1.2, label: nar ? `+${L.sigma}σ` : `median + ${L.sigma} × scatter` }],
        marks: peaks.map((p) => ({ x: p.per, color: th.warn })), bands: zoneBands(rsp, th, W < 560), xLabel: axisLabel('Period (d)'), yLabel: 'SNR', title: title || '' }, th); };
    const csv = () => 'period_days,snr,snr_without_aliases,searched,running_median,scatter,level\n' + rsp.periods.map((x, i) => [x, rsp.snr[i], rsp.snr_clean ? rsp.snr_clean[i] ?? '' : '', y[i] == null ? 0 : 1, L.trend[i] ?? '', L.scatter[i] ?? '', L.level[i] ?? ''].join(',')).join('\n') + '\n';
    const st = ex.filter((z) => z.kind !== 'untested');
    kids.push(h('p', { class: 'hint', id: 'followHow' }, `${(R.missions || []).length > 1 ? `${R.sectors.length} parts of ${R.missions.map((m) => ({ tess: 'TESS', kepler: 'Kepler', k2: 'K2' })[m] || m).join(' and ')} as one light curve,` : `${R.sectors.length} ${MIS()} ${PART()}s`} with ${names} subtracted at ${R.masked.length > 1 ? 'their' : 'its'} measured transit times, searched from ${R.pmin} to ${rsp.periods.reduce((a, b) => Math.max(a, b), 0).toFixed(0)} d.${st.length ? ` Grey: periods where an orbit beside ${[...new Set(st.map((z) => z.name))].join(' or ')} would not be stable (${st.map((z) => `${z.lo.toFixed(2)}–${z.hi.toFixed(2)} d`).join(', ')}), left out.` : ''}`),
      h('div', { style: 'margin-top:6px' }, figure('cvFollow', `Transit-search periodogram of ${S.host} with the known planets subtracted, the level of the periodogram around each period, and the peaks above it`, `${stem(S.host)}_residual_search`, `${S.host}: periodogram with ${names.length > 40 ? 'the known planets' : names} subtracted (ESL survey)`, render, csv, 270)),
      h('p', { class: cands.length ? 'note' : 'hint', id: 'followSummary' }, (cands.length
        ? `${cands.length === 1 ? 'One peak stands' : `${cands.length} peaks stand`} ${L.sigma} or more scatters above the periodogram around ${cands.length === 1 ? 'it' : 'them'}. ${cands.length === 1 ? 'A candidate' : 'Candidates'} for follow-up, not ${cands.length === 1 ? 'a detection' : 'detections'}.`
        : `No peak with a transit's shape stands ${L.sigma} scatters above the periodogram around it: nothing to follow up in these data.`) + (shaped ? ` ${shaped === 1 ? 'One more peak stands out' : `${shaped} more stand out`}, but ${shaped === 1 ? 'its dip is' : 'their dips are'} not a transit's shape (see the note).` : '')));
    if (peaks.length) {
      const N = R.null, says = (p) => { const d = p.dip; if (!d) return 'not among the stored dips'; return [d.flag === 'alias' ? `alias${d.near_ratio ? ` (${d.near_ratio})` : ''}` : d.flag === 'residue' ? 'what a known planet\'s subtraction left' : d.flag === 'untested' ? 'seen twice for few phases' : null, p.shape === 'duration' ? `a ${(d.dur * 24).toFixed(1)} h box: longer than a transit across this star lasts at ${d.per.toFixed(2)} d (the star's variability)` : p.shape === 'variability' ? 'two harmonics at this period fit as well as the box: the star\'s variability, not a transit' : p.shape === 'undersampled' ? `the fold samples ${Math.round(100 * (d.phase_coverage ?? 0))}% of the transit's phases (the period is locked to the cadence)` : null, N && !aboveNull(d, N) ? 'no stronger than the light curve upside down gives' : null, d.transits < 3 ? `${d.transits} transits only` : null, d.from_pairs ? 'from pairs of single dips' : null].filter(Boolean).join('; ') || 'repeats'; };
      const go = (d, per) => new URL(`analyze/photometry/?tic=${S.tic}&signal=${encodeURIComponent([d.per.toFixed(6), d.t0.toFixed(6), (d.dur * 24).toFixed(3), `${S.host} candidate ${per.toFixed(3)} d`].join(','))}&depth=${Math.round(d.depth * 1e6)}`, new URL(ROOT, location.href)).href;
      kids.push(h('div', { class: 'tried', style: 'padding:0;margin-top:6px' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'followTable', style: 'white-space:nowrap' },
        h('thead', {}, h('tr', {}, ['Period (d)', 'SNR', 'Above its surroundings', 'Depth (ppm)', 'Transits', 'Per season (σ)', 'Note', ''].map((x) => h('th', { style: /Note/.test(x) ? 'text-align:left' : '' }, x)))),
        h('tbody', {}, peaks.map((p, n) => { const d = p.dip; return h('tr', {}, h('td', {}, p.per.toFixed(4)), h('td', {}, p.snr.toFixed(1)), h('td', {}, `${p.excess.toFixed(1)} scatters`), h('td', {}, d ? `${ppm(d.depth)} ± ${ppm(d.err)}` : '—'), h('td', {}, d ? String(d.transits) : '—'), h('td', {}, d ? (d.seasons || []).map((q) => (q.depth / q.err).toFixed(1)).join(', ') : '—'), h('td', { style: 'text-align:left;white-space:normal' }, says(p)),
          h('td', {}, d && fin(d.t0) && !p.shape ? h('a', { id: `followGo${n}`, href: go(d, p.per), title: 'Opens Photometry with this star\'s TESS light curves, its known planets and this candidate; from there "Send to Analyze" gives the ephemeris, a global fit and an N-body analysis' }, 'Follow up') : '')); }))))));
      const first = peaks.find((p) => p.dip && hasFold(p.dip));
      if (first) { const p = first.dip, Fd = p.fold.transit; kids.push(h('div', { style: 'margin-top:10px' }, figure('cvFold0', `The light curve of ${S.host} with the known planets subtracted, folded on ${p.per.toFixed(4)} days`, `${stem(S.host)}_${p.per.toFixed(3)}d_fold`, `${S.host}: folded on ${p.per.toFixed(4)} d, known planets subtracted (ESL survey)`, (ctx, W, H, print, title) => foldPanel(ctx, W, H, print ? PHOT_PRINT : PHOT_THEME, p, title), () => 'hours_from_mid_transit,flux,flux_err,points,model\n' + Fd.hours.map((x, i) => `${x},${Fd.flux[i]},${Fd.err[i]},${Fd.n[i]},${Fd.model[i]}`).join('\n') + '\n', 230))); }
    }
  } else kids.push(h('p', { class: 'hint' }, 'The search with the known planets subtracted has not been run for this star.'));
  // ---- N-body fits of this star (tools/survey/nbody.mjs): our posterior, a published solution beside it, and the analysis itself ----
  for (const [n, N] of ((F && F.nbody) || []).entries()) {
    const q = (x) => (x ? { median: x.median, hi: x.median + x.plus, lo: x.median - x.minus } : null), P = N.parameters, Dv = N.derived || {}, pub = N.published || {};
    const letters = N.model.planets, other = letters.slice(1), mass = (l) => Dv[l === letters[0] ? 'mplanet' : `mplanet@${l}`] || P[l === letters[0] ? 'mplanet' : `mplanet@${l}`];
    const row = (what, ours, theirs) => h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, what), h('td', {}, ours), h('td', {}, theirs ?? '—'));
    const rows = [];
    for (const l of other) {
      const k = (f) => P[`${f}@${l}`] || Dv[`${f}@${l}`], pp = (pub.planets || {})[l] || {};
      rows.push(row(`Period, ${S.host} ${l} (d)`, pm(q(k('per'))), pp.per), row(`Mass, ${S.host} ${l} (M Jup)`, pm(q(mass(l))), pp.mplanet), row(`Eccentricity, ${S.host} ${l}`, k('ecc') ? pm(q(k('ecc'))) : 'held at 0', pp.ecc), row(`Argument of periastron, ${S.host} ${l} (°)`, k('omega') ? pm(q(k('omega'))) : '—', pp.omega));
    }
    if (mass(letters[0])) rows.push(row(`Mass, ${S.host} ${letters[0]} (M Jup)`, pm(q(mass(letters[0]))), ((pub.planets || {})[letters[0]] || {}).mplanet));
    for (const [k, v] of Object.entries(P)) if (/^jit@/.test(k)) rows.push(row(`Jitter, ${v.label.replace(/^.*·\s*/, '')} (m/s)`, pm(q(v)), null));
    const d = N.data, used = [d.times && `${d.times.n} mid-transit times`, ...d.rv.map((r) => `${r.points} velocities (${r.name}${r.reference ? `, ${r.reference}` : ''})`)].filter(Boolean).join(' and ');
    const parts = N.chi2_parts ? Object.entries(N.chi2_parts).filter(([k2, v]) => fin(v) && (k2 !== 'light_curve' || d.light_curve) && (k2 !== 'timing' || d.times) && (k2 !== 'radial_velocity' || d.rv.length)).map(([k2, v]) => `${k2.replace('_', ' ')} ${v.toFixed(1)}`).join(', ') : '';
    kids.push(h('h3', {}, n || /^N-body/i.test(N.label) ? N.label : `N-body fit: ${N.label}`),
      h('p', { class: 'hint', id: `nbodyHow${n}` }, `Fitted to ${used}${d.light_curve ? ' and the light curve' : ''}, the planets' pull on each other integrated (N-body). ${N.converged ? 'Converged' : 'Not converged'}: ln Z = ${N.evidence.lnZ.toFixed(2)} ± ${N.evidence.err.toFixed(2)}, χ² = ${N.chi2.toFixed(1)} for ${N.n_data} points${parts ? ` (${parts})` : ''}. Medians with 68% intervals; ${pub.reference ? `beside them, the solution of ${pub.reference}` : 'no published solution beside them'}.`),
      h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: `nbodyTable${n}`, class: 'kv' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'This fit'), h('th', {}, pub.reference ? 'Published' : ''))), h('tbody', {}, rows)))),
      pub.note ? h('p', { class: 'note', id: `nbodyNote${n}` }, pub.note) : null,
      N.example ? h('p', {}, h('a', { class: 'btn', id: `nbodyOpen${n}`, href: `${ROOT}analyze/?example=${encodeURIComponent(N.example)}`, title: 'Opens this analysis in the analyzer: the same data, priors and posterior; Run on the Fit tab samples it again' }, 'Open this analysis in the analyzer')) : null);
  }
  // ---- what there is to work with: published times per planet, velocities of the star ----
  const withA = S.planets.filter((P) => P.archive && !(P.catalogue && P.catalogue.transiting === false)), rv = D && D.rv && D.rv.sets && D.rv.sets.length ? D.rv.sets : null, a0 = withA[0] && withA[0].archive;
  if (withA.length || rv) {
    const rows = withA.map((P) => { const a = P.archive, parts = [a.transit_times_tess && `${a.transit_times_tess} TESS`, a.transit_times_kepler && `${a.transit_times_kepler} Kepler`, a.transit_times_literature && `${a.transit_times_literature} literature`].filter(Boolean).join(', ');
      return h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, `Mid-transit times, ${P.name}`), h('td', {}, `${a.transit_times}${parts ? ` (${parts})` : ''}${a.transit_times && a.transit_times_span_days ? ` over ${Math.round(a.transit_times_span_days)} d` : ''}`), h('td', {}, a.transit_times ? h('a', { href: `${ROOT}analyze/?planet=${encodeURIComponent(P.name)}&tt=find` }, 'Open in the analyzer') : '')); });
    const nRv = rv ? rv.reduce((s, q) => s + q.unique, 0) : a0 ? a0.rv_points : 0, by = rv ? rv.map((q) => `${q.instrument} ${q.unique}`).join(', ') : a0 ? Object.entries(a0.rv_by || {}).map(([s, n]) => `${s} ${n}`).join(', ') : '';
    const pl = S.planets.find((P) => !P.candidate_of_tess) || S.planets[0];
    rows.push(h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, `Radial velocities, ${S.host}`), h('td', {}, `${nRv}${by ? ` (${by})` : ''}`), h('td', {}, nRv && pl ? h('a', { href: `${ROOT}analyze/?planet=${encodeURIComponent(pl.name)}&rv=find` }, 'Open in the analyzer') : '')));
    kids.push(h('h3', {}, 'Data for a further analysis'), h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'followData', class: 'kv' }, h('tbody', {}, rows)))));
  }
  return h('div', { class: 'card', id: 'followCard', style: 'padding:12px 14px;margin-top:10px' }, kids);
}

// ---- one transit's photometry, under the O-C figure ----------------------------------------------------------------------
// The windows are the timing survey's products in the data repository (tess/products/), fetched once per planet when
// a transit is first pointed at. The model is the product's transit shape at the measured mid-time, with the window's
// own level and slope (as in the measurement); the dashed lines are the measured time and the linear ephemeris'.
const productOf = (name) => { if (!V.products.has(name)) V.products.set(name, fetchTessProduct(name, (url, as) => fetchOr(url, { what: 'the ESL data repository (GitHub)', as: as === 'json' ? 'json' : 'arrayBuffer', timeout: 60000 })).then((g) => (g ? g.product : null))); return V.products.get(name); };
/** What the figure of one transit shows: hours from the measured mid-time, flux, errors, the model. Exported for tests. */
export function transitWindow(product, row) {
  const pe = row.product_epoch ?? row.epoch;   // the product counts epochs from its own reference; the page from the latest transit
  const w = product.windows.find((q) => q.epoch === pe && q.sector === row.sector) || product.windows.find((q) => q.epoch === pe), tr = product.times.find((q) => q.epoch === pe && (!w || q.sector === w.sector));
  if (!w || !tr) return null;
  const n = w.t.length, tc = tr.bjd_tdb - 2457000, sh = product.shape, m = new Float64Array(n);
  transitModel(Float64Array.from(w.t), toTransitParams({ ...sh, tmid: tc }, 'quadratic'), m, tr.exptime_s > 600 ? { exptime: tr.exptime_s / 86400, supersample: 7 } : undefined);
  // the window's level and slope, by least squares of the flux on the model and the model times a ramp
  const mid = 0.5 * (w.t[0] + w.t[n - 1]), half = Math.max(1e-6, 0.5 * (w.t[n - 1] - w.t[0])); let a = 0, b = 0, c = 0, u = 0, v = 0;
  for (let i = 0; i < n; i++) { const x = (w.t[i] - mid) / half, p = m[i], q = m[i] * x; a += p * p; b += p * q; c += q * q; u += p * w.f[i]; v += q * w.f[i]; }
  const det = a * c - b * b, k0 = det > 0 ? (u * c - v * b) / det : 1, k1 = det > 0 ? (a * v - b * u) / det : 0, model = Array.from(m, (p, i) => p * (k0 + k1 * ((w.t[i] - mid) / half)));
  let ss = 0; for (let i = 0; i < n; i++) ss += (w.f[i] - model[i]) ** 2;
  // the same model on a fine grid across the window (one minute or finer), for the line: drawn through the data's own
  // times it would cut straight across gaps and look jagged where points are missing
  const nf = Math.max(2, Math.min(1500, Math.ceil((w.t[n - 1] - w.t[0]) * 1440) + 1)), tf = Float64Array.from({ length: nf }, (_, i) => w.t[0] + (w.t[n - 1] - w.t[0]) * i / (nf - 1)), mf = new Float64Array(nf);
  transitModel(tf, toTransitParams({ ...sh, tmid: tc }, 'quadratic'), mf, tr.exptime_s > 600 ? { exptime: tr.exptime_s / 86400, supersample: 7 } : undefined);
  const modelFine = Array.from(mf, (p, i) => p * (k0 + k1 * ((tf[i] - mid) / half))), hoursFine = Array.from(tf, (x) => 24 * (x - tc));
  return { hours: Array.from(w.t, (x) => 24 * (x - tc)), flux: Array.from(w.f), err: Array.from(w.e), model, hoursFine, modelFine, rms_ppm: 1e6 * Math.sqrt(ss / Math.max(1, n - 2)), row: tr, sector: w.sector, depth_ppm: 1e6 * (1 - Math.min(...m)) };   // of the model (a grazing transit is shallower than (Rp/R★)²)
}
/** One row of "Every transit" as a light curve, with the fitted transit at its measured time. */
function rowFigure(P, q, i, box, k, id = 'Lc') {
  const M = q.map, r = M.rows[i]; if (!r) return;
  const dx = (2 * M.half_hours) / M.columns, x = r.f.map((_, j) => -M.half_hours + (j + 0.5) * dx), y = r.f.map((v) => (v === null ? NaN : v)), F = (q.folds || {})[r.m] || Object.values(q.folds || {})[0], at = M.align === 'line' && r.oc != null ? r.oc / 60 : 0;
  const day = new Date((r.t + 2457000 - 2440587.5) * 864e5).toISOString().slice(0, 10), part = { TESS: 'sector', Kepler: 'quarter', K2: 'campaign' }[r.m];
  const title = `${P.name}, ${r.m} ${part} ${r.s ?? ''}, orbit ${r.e} (${day})${r.n > 1 ? `, mean of ${r.n} transits` : r.oc != null ? `: O−C ${r.oc >= 0 ? '+' : '−'}${Math.abs(r.oc).toFixed(1)} min` : ': no time of its own'}`;
  const render = (ctx, W, H, print, ttl) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, { x, series: [{ y, err: y.map(() => r.noise || 0), color: th.data, kind: 'dots', size: 2.6, label: `${r.m}, ${(dx * 60).toFixed(0)}-min bins` }, ...(F ? [{ x: F.hours.map((v) => v + at), y: F.model.map((v) => (v - 1) * 1e6), color: th.ok, kind: 'line', size: 1.6, label: 'fit of all transits' }] : [])], xLabel: axisLabel(M.align === 'line' ? 'Time from the linear ephemeris (h)' : 'Time from mid-transit (h)'), yLabel: axisLabel('Relative flux (ppm)'), title: ttl || '' }, th); };
  V.draw = V.draw.filter((d) => d.box !== box);
  const fig = figure(`cv${id}${k}`, title, `${stem(P.name)}_${r.m}_orbit${r.e}`, `${title} (ESL survey)`, render, () => 'hours,flux_minus_1_ppm,err_ppm\n' + x.map((v, j) => `${v.toFixed(4)},${r.f[j] ?? ''},${r.noise ?? ''}`).join('\n') + '\n', 220);
  V.draw[V.draw.length - 1].box = box;
  box.replaceChildren(h('p', { id: `${id === 'Lc' ? 'lc' : 'row'}Title${k}`, style: 'margin:0 0 4px;font-weight:600' }, title), ...fig); redraw();
}
/** "Every transit" of a planet's card: all missions, a row per transit; point at a row or move the slider to see it. */
function allTransits(P, q, k) {
  const M = q.map, kids = [], st = { i: -1 }; if (!M) return kids;
  const av = Object.entries(M.per_row).filter(([, n]) => n > 1), hCss = mapHeight(M), t14 = q.t14_h;
  const n = Object.entries(M.transits).map(([m, c]) => `${c} from ${m}`).join(' and '), title = `${P.name}: every transit (ESL survey)`;
  const render = (ctx, W, H, print, ttl) => renderTransitMap(ctx, W, H, M, print ? PHOT_PRINT : PHOT_THEME, { title: ttl || '', selected: print ? -1 : st.i, t14_h: t14 });
  const fig = figure(`cvAll${k}`, `Every transit of ${P.name}, ${n}: a row per transit, earliest at the top, time from mid-transit across, dimming in blue`, `${stem(P.name)}_every_transit`, title, render, () => transitMapCsv(M), hCss), cv = fig[0], box = h('div', { id: `row${k}`, style: 'margin-top:8px' });
  const slide = h('input', { type: 'range', id: `rowPick${k}`, min: 0, max: M.rows.length - 1, step: 1, value: 0, style: 'width:100%', 'aria-label': `Row of the picture: a transit of ${P.name}`, oninput: (e) => pick(+e.target.value) });
  const pick = (i) => { if (i < 0 || i === st.i) return; st.i = i; slide.value = String(i); slide.setAttribute('aria-valuetext', `${M.rows[i].m}, orbit ${M.rows[i].e}`); rowFigure(P, q, i, box, k, 'Row'); };
  cv.style.cursor = 'crosshair'; cv.style.touchAction = 'manipulation';
  const over = (e) => rowAt(M, cv.getBoundingClientRect().height, e.clientY - cv.getBoundingClientRect().top);
  cv.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && st.i >= 0) pick(over(e)); }); cv.addEventListener('click', (e) => pick(over(e)));
  kids.push(h('h3', {}, 'Every transit'), h('p', { class: 'hint', id: `allHow${k}` }, `${n}, a row each, earliest at the top.${av.length ? ` Averaged to be seen above the noise: ${av.map(([m, c]) => `${c} ${m} transits to a row`).join(', ')}.` : ''} ${M.align === 'line' ? 'Timing variations bend the band.' : M.apart ? 'The missions do not share one ephemeris: a mission without a timed transit is laid on its own, so each row is centred where its transit is expected.' : 'Some measured times lie hours from the linear ephemeris (timing variations, or a poorly measured time), so each row is centred on its own time.'} Dashed: the length of the transit. Click a row to see it.`),
    ...fig, h('label', { style: 'display:block;margin-top:6px' }, 'Transit', slide), box);
  // the folded transit of the missions the card does not already show
  const shown = P.fit && P.fit.status === 'ok' && P.fit.fold ? MIS() : null;
  for (const [m, F] of Object.entries(q.folds || {})) { if (m === shown) continue; const ppm = (a) => a.map((v) => (v - 1) * 1e6), y = ppm(F.flux), md = ppm(F.model);
    const draw = (ctx, W, H, print, ttl) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, { x: F.hours, series: [{ y, err: F.err.map((v) => v * 1e6), color: th.data, kind: 'dots', size: 2.4, label: `${m}: ${F.windows ?? ''} transits, binned` }, { y: md, color: th.ok, kind: 'line', size: 1.6, label: 'fit' }], xLabel: axisLabel('Time from mid-transit (h)'), yLabel: axisLabel('Relative flux (ppm)'), title: ttl || '' }, th); };
    kids.push(h('h3', {}, `The transit from ${m}`), F.converged ? null : h('p', { class: 'hint' }, 'The sampler did not converge: the uncertainties are approximate.'), ...figure(`cvFold${m}${k}`, `The ${m} transits of ${P.name} laid on one another with the fitted model`, `${stem(P.name)}_${m}_transit`, `${P.name}: ${m} transits and the fit (ESL survey)`, draw, () => 'hours_from_mid_transit,relative_flux,flux_err,model\n' + F.hours.map((v, i) => `${v},${F.flux[i]},${F.err[i]},${F.model[i]}`).join('\n') + '\n', 230)); }
  return kids.filter(Boolean);
}
/** Every transit of the system's planets: the packed file of the data repository, else made here from the timing survey's products. Reads only; nothing is fitted. */
async function loadTransits(S) {
  const f = await systemsFile(S.host, 'transits.json.gz').catch(() => null); let T = null; if (f) { try { T = JSON.parse(f.text); if (T.format !== 'esl-survey-transits') T = null; } catch { T = null; } }
  // a page of the site's own is of an earlier run: the packed transits are shown where they time as many as that run did
  // (a later run has a fault of the earlier flux mended: TOI-1408 b, sectors 84 to 86), else the products that run used
  if (S.source === 'systems') return T;
  const planets = await Promise.all(S.planets.map(async (P) => { const e = P.timing && P.timing.status === 'ok' && P.timing.ephemeris, fit = P.fit && P.fit.status === 'ok' ? P.fit.parameters : null, packed = (T && T.planets.find((x) => x.name === P.name)) || { name: P.name }; if (!e || (packed.map && packed.map.rows.reduce((a, x) => a + (x.oc != null ? 1 : 0), 0) >= 0.9 * P.timing.n)) return packed;
    const prod = await productOf(P.name).catch(() => null); if (!prod) return packed; const t14 = fit && fit.t14_h ? fit.t14_h.median : null;
    return { name: P.name, t14_h: t14, map: transitMap([{ mission: 'TESS', line: { t0: e.t0, per: e.per }, windows: prod.windows, times: prod.times, expect: prod.ephemeris ? { t0: prod.ephemeris.tmid ?? prod.ephemeris.t0, per: prod.ephemeris.per } : null, depth_ppm: fit && fit.depth_ppm ? fit.depth_ppm.median : 1e6 * prod.shape.rprs ** 2 }], { t14_h: t14 || 3 }) }; }));
  // the star's known planets: with the packed file, or for the site's own systems in survey/known.json (transitmap.mjs --known)
  const cat = T ? T.catalogue : ((await siteJson(`${ROOT}survey/known.json`, 'The known planets of these stars').catch(() => null)) || {})[S.tic] || [];
  return { planets, catalogue: cat, others: cat.map((c) => c.name).filter((n) => !S.planets.some((P) => P.name === n)) };
}
/** Every known planet of the star in one table: what the light curves hold of each and what was done with it. */
function planetsTable(S, T) {
  const med = (q) => (q && fin(q.median) ? q.median : NaN), re = (P) => { const f = P.fit && P.fit.status === 'ok' ? P.fit.parameters : null, v = f && f.rstar ? med(f.rprs) * med(f.rstar) * 109.076 : NaN; return fin(v) ? v.toFixed(v < 10 ? 2 : 1) : P.catalogue && P.catalogue.radius_rjup ? `${(P.catalogue.radius_rjup * 11.209).toFixed(1)} (catalogue)` : '—'; };
  const how = (m) => `${m.mission}: ${m.transits ?? m.windows} transits, ${m.timed ? `${m.timed} timed` : m.mode === 'folded' || m.mode === 'sectors' ? 'too shallow to time one by one' : m.mode === 'none' ? 'not recovered' : 'none timed'}${m.fit === 'ok' ? (m.converged ? ', fitted' : ', fit not converged') : m.fit === 'no posterior' ? ', no fit that held' : ''}`;
  const rows = S.planets.map((P, k) => { const q = T && T.planets.find((x) => x.name === P.name), per = P.fit && P.fit.parameters && P.fit.parameters.per ? P.fit.parameters.per.median : P.timing && P.timing.ephemeris ? P.timing.ephemeris.per : P.catalogue ? P.catalogue.period_days : NaN;
    return [h('a', { href: `#planet${k}` }, P.name), num(per, 4), re(P), q && q.missions && q.missions.length ? q.missions.map(how).join('; ') : P.timing && P.timing.n ? `TESS: ${P.timing.n} timed` : 'no result from its light curves']; });
  for (const n of (T && T.others) || []) { const c = T.catalogue.find((x) => x.name === n) || {}; rows.push([n, num(c.per, 4), c.radius_rjup ? `${(c.radius_rjup * 11.209).toFixed(1)} (catalogue)` : '—', c.transits ? 'transits, but not in these light curves' : 'not known to transit']); }
  return h('div', { class: 'card', id: 'planetsCard', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, rows.length > 1 ? `The ${rows.length} planets` : 'The planet'), h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'planetsTable' },
    h('thead', {}, h('tr', {}, ['Planet', 'Period (d)', 'Radius (R⊕)', 'Transits'].map((x, i) => h('th', { scope: 'col', style: i === 3 || !i ? 'text-align:left' : '' }, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { style: i === 3 || !i ? 'text-align:left' : '' }, c)))))))));
}
async function showTransit(P, t, r, box, k) {
  box.replaceChildren(h('p', { class: 'hint', role: 'status' }, 'Loading this planet\'s transit windows…'));
  // a host read from systems/<host>/: its transits are the rows of "Every transit" (transits.json.gz)
  if (V.system && V.system.source === 'systems') {
    const T = await V.transits, q = T && T.planets.find((x) => x.name === P.name), row = q && q.map ? q.map.rows.findIndex((x) => x.n === 1 && Math.abs(x.t + 2457000 - (r.t - r.oc_min / 1440)) < 0.05) : -1;
    if (row < 0) { box.replaceChildren(h('p', { class: 'hint', id: `lcNote${k}` }, `Epoch ${r.epoch}: O−C ${r.oc_min >= 0 ? '+' : '−'}${Math.abs(r.oc_min).toFixed(1)} ± ${r.err_min.toFixed(1)} min.`)); return; }
    rowFigure(P, q, row, box, k); return;
  }
  let prod; try { prod = await productOf(P.name); } catch (err) { box.replaceChildren(h('p', { class: 'note', role: 'alert' }, String(err.message || err))); return; }
  const W = prod && transitWindow(prod, r);
  if (!W) { box.replaceChildren(h('p', { class: 'hint' }, 'The data repository has no window for this transit.')); return; }
  const tr = W.row, pred = -r.oc_min / 60, title = `${P.name}, epoch ${r.epoch} (sector ${W.sector}, ${tr.exptime_s} s, ${tr.author}): O−C ${r.oc_min >= 0 ? '+' : '−'}${Math.abs(r.oc_min).toFixed(1)} ± ${r.err_min.toFixed(1)} min`;
  const render = (ctx, Wd, H, print, ttl) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, Wd, H, { x: W.hours, series: [{ y: W.flux, err: W.err, color: th.data, kind: 'dots', size: 1.8, label: 'TESS' }, { x: W.hoursFine, y: W.modelFine, color: th.ok, kind: 'line', size: 1.6, label: 'model at the measured time' }], marks: [{ x: 0, color: th.ok }, { x: pred, color: th.warn }], xLabel: axisLabel('Time from the measured mid-transit (h)'), yLabel: 'Relative flux', title: ttl || '' }, th); };
  const big = Math.abs(r.oc_min) / Math.max(r.err_min, 1e-9);
  V.draw = V.draw.filter((d) => d.box !== box);
  const fig = figure(`cvLc${k}`, `Photometry of the transit of ${P.name} at epoch ${r.epoch} with the model`, `${stem(P.name)}_epoch${r.epoch}`, `${title} (ESL survey)`, render, () => 'hours_from_mid_transit,flux,flux_err,model\n' + W.hours.map((x, i) => `${x.toFixed(5)},${W.flux[i]},${W.err[i]},${W.model[i].toFixed(7)}`).join('\n') + '\n', 230);
  V.draw[V.draw.length - 1].box = box;
  box.replaceChildren(h('p', { id: `lcTitle${k}`, style: 'margin:0 0 4px;font-weight:600' }, title), fig[0], h('p', { class: 'hint', id: `lcNote${k}`, style: 'margin:6px 0 0' },
    `${W.hours.length} points; scatter about the model ${W.rms_ppm.toFixed(0)} ppm against a depth of ${W.depth_ppm.toFixed(0)} ppm; χ² per degree of freedom ${num(tr.chi2r, 2)}, red-noise factor β ${num(tr.beta, 2)} (the time's error is widened by both), ${(100 * tr.coverage).toFixed(0)}% of the window covered. ` +
    `Green dashed line: the measured mid-time; amber: where the linear ephemeris puts it (${big >= 3 ? `${big.toFixed(1)}σ away` : 'within 3σ'}). A real shift moves ingress and egress together; a ramp, a gap at ingress or egress, or a flare inside the transit can move the time without the planet.`), fig[1]);
  redraw();
}

// ---- the search ---------------------------------------------------------------------------------------------------------
function searchCard(S) {
  const R = S.search; if (!R) return h('div', { class: 'card', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, 'Search for transits'), h('p', { class: 'hint' }, 'The whole light curve has not been searched yet.'));
  const sp = R.spectrum, unknown = new Set(R.new), clean = sp.snr_clean && sp.clean_method ? sp.snr_clean : null, res = S.followup && S.followup.residual;
  const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; spectrumPanel(ctx, W, H, th, { periods: sp.periods, snr: sp.snr, clean, label: 'as searched', marks: R.found.map((p, i) => ({ x: p.per, color: unknown.has(i) ? th.warn : th.ok })), title }); };
  // a signal no catalogue planet matches, with a period within 12% of one: a planet whose transits do not keep a period
  // can show up like that, so it is named; whether it is that planet is what the search with that planet subtracted says
  const what = (p) => {
    if (p.match) return `${p.match.name}${p.match.ratio && p.match.ratio !== '1' ? ` (${p.match.ratio})` : ''}`;
    const nb = S.planets.map((P) => ({ P, per: (P.fit && P.fit.status === 'ok' && P.fit.parameters.per.median) || (P.shallow && P.shallow.ephemeris && P.shallow.ephemeris.per) || (P.catalogue && P.catalogue.period_days) })).filter((q) => q.per > 0 && Math.abs(p.per / q.per - 1) < 0.12).sort((a, b) => Math.abs(p.per / a.per - 1) - Math.abs(p.per / b.per - 1))[0];
    if (!nb) return 'not in the catalogues';
    const left = res && res.masked.some((m) => m.name === nb.P.name) ? res.peaks.find((q) => Math.abs(q.per / p.per - 1) < 0.005) : null;
    return `not in the catalogues; ${Math.abs(100 * (p.per / nb.per - 1)).toFixed(0)}% from ${nb.P.name}'s period${left ? `, and still there with ${nb.P.name} subtracted at its own transit times (SNR ${left.snr.toFixed(1)}): not that planet's transits` : res ? `, and gone once ${nb.P.name} is subtracted: that planet` : ''}`;
  };
  return h('div', { class: 'card', id: 'searchCard', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, 'Search for transits'),
    h('p', { class: 'hint' }, `${R.sectors.length} TESS sector${R.sectors.length > 1 ? 's' : ''}, ${R.points.toLocaleString()} points over ${num(R.span, 0)} d.${clean ? ' Green: the periodogram without the aliases of the signals found.' : ''} ${R.new.length ? `${R.new.length} signal${R.new.length > 1 ? 's are' : ' is'} not matched to a known planet: unvetted.` : 'Every signal found is a known planet or candidate.'}`, clean ? [' ', h('a', { href: `${ROOT}analyze/classifier/#alias`, title: 'The Classifier page shows the nine folds the alias network reads and lets you try it on simulated planets' }, 'How an alias is recognised')] : null),
    h('div', { style: 'margin-top:6px' }, figure('cvSearch', `Transit-search periodogram of ${S.host}, as observed and without aliases`, `${stem(S.host)}_search`, `${S.host}: transit-search periodogram (ESL survey, ${R.sectors.length} TESS sectors)`, render, () => 'period_days,snr,sde,snr_without_aliases\n' + sp.periods.map((x, i) => `${x},${sp.snr[i]},${sp.sde[i]},${clean ? clean[i] : ''}`).join('\n') + '\n')),
    h('div', { class: 'tried', style: 'padding:0;margin-top:8px' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'searchTable' },
      h('thead', {}, h('tr', {}, ['Period (d)', 'Depth (ppm)', 'Duration (h)', 'SNR', 'Transits', 'Rules say', 'Is'].map((x) => h('th', { style: x === 'Is' ? 'text-align:left' : '' }, x)))),
      h('tbody', {}, R.found.map((p, i) => h('tr', {}, h('td', {}, p.per.toFixed(5)), h('td', {}, `${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)}`), h('td', {}, (p.dur * 24).toFixed(2)), h('td', {}, p.snr.toFixed(1)), h('td', {}, String(p.transits)), h('td', {}, p.verdict), h('td', { style: 'text-align:left;white-space:normal;min-width:16em' }, unknown.has(i) ? h('b', {}, what(p)) : what(p)))))))));
}

// ---- the system as a short paper: a Markdown file of everything on this page, and the assistant's write-up of it -----------
const today = () => new Date(clock.now()).toISOString().slice(0, 10);
const reportOf = (S, extra = {}) => systemReport(S, { date: today(), site: new URL(ROOT, location.href).href, ...extra });
function reportBar(S) {
  const msg = h('span', { class: 'hint', id: 'reportMsg', role: 'status' });
  const save = () => { saveFile(new Blob([reportOf(S)], { type: 'text/markdown' }), `${stem(S.host)}_esl_report.md`); msg.textContent = 'Saved: every number on this page, with methods and how to reproduce it.'; };
  const ask = async () => {
    msg.textContent = 'Opening the assistant…';
    try { const { openAssistant } = await import('../assistant/main.js'), p = openAssistant({ root: new URL(ROOT, location.href) }); await p.ready; msg.textContent = ''; p.send(`Write a short paper about ${S.host} from this page: read the facts with survey_system, write the abstract yourself, then save the report with survey_report.`); }
    catch (err) { msg.textContent = `The assistant could not be opened (${err.message || err}).`; }
  };
  return h('div', { class: 'row', id: 'reportBar', style: 'gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 10px' },
    h('button', { class: 'btn', type: 'button', id: 'reportSave', title: 'Everything on this page as a short paper in Markdown: abstract, data, methods, results, caveats, how to reproduce it', onclick: save }, 'Report (Markdown)'),
    h('button', { class: 'btn', type: 'button', id: 'reportAsk', title: 'The assistant reads this page\'s numbers, writes the abstract and saves the report; its numbers are checked against the page (needs a model server: see the assistant\'s set-up)', onclick: ask }, 'Write-up by the assistant'), msg);
}

// What the site's assistant drives on this page (the contract is at the top of src/assistant/pages.js).
{
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false }), need = () => { if (!V.system) throw new Error('no system is open: survey_systems lists them, survey_open opens one'); return V.system; };
  const tools = [
    { name: 'survey_systems', readOnly: true, core: true, description: 'The systems the ESL survey has results for: host, planets and candidates, number of transit times, timing flags, unmatched search signals. "q" filters by name; "flagged" keeps systems with a timing flag. At most 40 rows.',
      parameters: obj({ q: { type: 'string', description: 'Part of a host or planet name.' }, flagged: { type: 'boolean', description: 'Only systems with a timing flag.' } }),
      run: async ({ q, flagged }) => { await V.ready; const all = (V.index && V.index.systems) || [], w = norm(q || ''), rows = all.filter((x) => (!w || norm(x.host).includes(w) || x.planets.some((p) => norm(p).includes(w))) && (!flagged || x.flags.length)); return { systems: rows.length, of: all.length, rows: rows.slice(0, 40).map((x) => ({ host: x.host, planets: x.planets, transit_times: x.times, global_fits: x.fits, timing_flags: x.flags, unmatched_signals: x.unknown_signals })), note: 'Flags are candidates for follow-up, not detections.' }; } },
    { name: 'survey_open', core: true, description: 'Open a system of the survey on this page by host or planet name ("WASP-148", "TOI-2202 b").', parameters: obj({ name: { type: 'string', description: 'Host star or planet.' } }, ['name']),
      run: async ({ name }) => { await V.ready; const e = ((V.index && V.index.systems) || []).find((x) => norm(x.host) === norm(name) || x.planets.some((p) => norm(p) === norm(name)) || String(x.tic) === String(name).replace(/^TIC\s*/i, '')); if (!e) { const S = (await fromSystems(name)) || (await fromArchive(name)); if (!S) throw new Error(`the survey has no results for "${name}" (survey_systems lists the systems on the site; the data repository has no entry either)`); return { navigate: { page: 'survey', params: { system: S.host || `TIC ${S.tic}` } }, opening: S.host, note: 'from the data repository: compiled by the batch, not looked at by hand' }; } return { navigate: { page: 'survey', params: { system: e.host } }, opening: e.host }; } },
    { name: 'survey_system', readOnly: true, core: true, description: 'Every result this page shows for the open system, as text: the star, each planet (global fit, transit timing, flags, the companions that would give its timing), the transit search and the follow-up. Read it before writing about the system; quote its numbers exactly.', parameters: obj({}),
      run: async () => { const S = need(); return { system: S.host, facts: factsText(S), note: 'Timing flags, dips under the threshold and companions from the look-up table are candidates for follow-up, never detections.' }; } },
    { name: 'survey_follow_up', description: 'Follow up a prominent dip of the open system\'s residual search (the Follow-up card: above the threshold, or a candidate seen in every season that is not an alias): opens the photometry page with the star\'s TESS light curves, its known planets and this candidate, and prepares their transits; then photometry_send_to_analyze, and on the analyze page the ephemeris (fit_ephemeris), a global fit (run_fit) and an N-body analysis. "period" picks the dip (default the strongest). A candidate, never a detection.',
      parameters: obj({ period: { type: 'number', description: 'The dip\'s period (days), as the Follow-up card lists it.' } }),
      run: async ({ period } = {}) => {
        const S = need(), R = S.followup && S.followup.residual, top = R ? prominentDips(R) : [];
        if (!top.length) throw new Error(`${S.host}: no dip of the residual search stands out (none above the threshold, none seen in every season that is not an alias); nothing to follow up`);
        const p = period > 0 ? top.reduce((a, b) => (Math.abs(b.per - period) < Math.abs(a.per - period) ? b : a)) : top[0];
        if (period > 0 && Math.abs(p.per / period - 1) > 0.01) throw new Error(`no prominent dip near ${period} d; the prominent ones: ${top.map((q) => q.per.toFixed(4)).join(', ')} d`);
        return { candidate: { period_days: +p.per.toFixed(6), t0_bjd_tdb: +p.t0.toFixed(6), duration_hours: +(p.dur * 24).toFixed(3), depth_ppm: Math.round(p.depth * 1e6), snr: +p.snr.toFixed(2) },
          navigate: { page: 'photometry', params: { tic: String(S.tic), signal: [p.per.toFixed(6), p.t0.toFixed(6), (p.dur * 24).toFixed(3), `${S.host} candidate ${p.per.toFixed(3)} d`].join(','), depth: Math.round(p.depth * 1e6) } },
          next: 'On the photometry page the light curves load and the transits are prepared; then photometry_send_to_analyze, and fit_ephemeris, run_fit and the N-body tools on the analyze page.', note: 'A candidate for follow-up, not a detection.' };
      } },
    { name: 'survey_report', core: true, description: 'Save the open system as a short paper in Markdown (abstract, data, methods, results tables, caveats, how to reproduce, references) to the files. Give "abstract": 120 to 180 words you wrote from survey_system, using only its numbers, copied exactly; flags and table companions are candidates, not detections. Numbers in the abstract that the page does not show are returned in "unsupported": correct the abstract and call again. Without "abstract" the report gets a plain one assembled from the facts.',
      parameters: obj({ abstract: { type: 'string', description: 'The abstract, one paragraph.' } }),
      run: async ({ abstract }, { files }) => {
        const S = need(), txt = abstract && abstract.trim().length > 40 ? abstract.trim() : null, check = txt ? checkNumbers(txt, [factsText(S), reportOf(S)]) : null, bad = check ? check.unsupported : [];
        if (txt && /\b(discover(y|ed|s)?|detect(ed|ion|s)? (a |an |the )?(new |second |third |additional |outer |inner )?(planet|companion)|confirm(ed|s|ation)?)\b/i.test(txt) && !/\bnot? (a )?(detect|discover|confirm)|\bnot detections?\b|\bno (detection|discovery)/i.test(txt)) throw new Error('the abstract calls something a detection, discovery or confirmation: the survey\'s flags and table companions are candidates for follow-up. Rewrite it and call again.');
        const md = reportOf(S, txt ? { summary: txt, summaryBy: 'the site\'s assistant (a language model)' } : {}) + (bad.length ? `\n*Numbers in the abstract that are not on the page: ${bad.join(', ')}.*\n` : '');
        const w = await files.write(`${stem(S.host)}_esl_report.md`, md, 'text/markdown');
        return { written: w, words_in_abstract: txt ? txt.split(/\s+/).length : 0, ...(bad.length ? { unsupported: bad, next: 'These numbers are not on the page: correct the abstract (copy numbers from survey_system exactly) and call survey_report again.' } : { numbers_checked: txt ? 'every number in the abstract is on the page' : undefined }) };
      } },
  ];
  (window.__esl = window.__esl || {}).survey = { tools, ready: () => !!(V.index || V.system),
    state: () => { const S = V.system; if (!S) return [`Survey page: the list of ${(V.index && V.index.systems.length) || 0} systems; none is open.`]; const F = systemFacts(S); return [`Survey page, system open: ${S.host} (TIC ${S.tic}); planets ${S.planets.map((p) => p.name).join(', ')}.`, ...S.planets.filter((p) => p.timing && (p.timing.flags || []).length).map((p) => `${p.name} timing flags: ${p.timing.flags.join('; ')} (candidates).`), `${F.search.length ? 'Transit search done. ' : ''}${F.followup.length ? 'Follow-up done. ' : ''}survey_system gives every number.`]; } };
}

// ---- pages --------------------------------------------------------------------------------------------------------------
function showSystem(S, open = null) {
  if (!S.host) S = { ...S, host: `TIC ${S.tic}` };
  V.system = S; V.draw = []; V.transits = loadTransits(S).catch(() => null); document.title = `${S.host} · Survey · Exoplanet Science Lab`;
  const head = surveyHeading(S, open), h1 = document.querySelector('#survey h1'); if (h1) h1.textContent = head;
  if (V.orbit) V.orbit.stop();
  $('app').replaceChildren(...[h('p', { class: 'hint', style: 'margin:0 0 10px' }, h('a', { href: `${ROOT}survey/` }, '← All systems'), `  ·  ESL survey  ·  TIC ${S.tic}  ·  built ${S.built} (${S.version})`),
    S.unreviewed ? h('p', { class: 'note', id: 'unreviewed', role: 'status' }, 'Read from the data repository: compiled by the survey batch and not yet looked at by hand. Flags are candidates, not detections.') : null,
    S.source === 'systems' ? h('p', { class: 'hint', id: 'fromSystems' }, `Shown: the ${S.mission} light curves${(S.other_missions || []).length ? `; ${S.other_missions.join(' and ')} also observed this star` : ''}. Every mission's numbers, the report and the files: `, h('a', { href: `https://github.com/${TESS_DATA_REPO}/tree/main/systems/${encodeURIComponent(S.folder)}`, target: '_blank', rel: 'noopener' }, `systems/${S.folder}`), ' in the data repository.') : null,
    S.carried ? h('p', { class: 'hint', id: 'carried' }, `From the earlier analysis of ${S.carried.from}, not repeated since: ${S.carried.what.map((k) => ({ search: 'the search of the whole light curve', dynamics: 'the dynamics' })[k]).join(' and ')}.`) : null,
    reportBar(S), orbitCard(S), h('div', { id: 'planetsSlot' }), starCard(S), ...S.planets.map((P, k) => planetCard(S, P, k)), searchCard(S), followCard(S)].filter(Boolean));
  redraw();
  V.transits.then((T) => { if (V.system !== S || !$('planetsSlot')) return; $('planetsSlot').replaceChildren(planetsTable(S, T));
    S.planets.forEach((P, k) => { const q = T && T.planets.find((x) => x.name === P.name), slot = $(`every${k}`); if (q && slot) slot.replaceChildren(...allTransits(P, q, k)); }); redraw(); });
}
// the latest batch of the full survey (systems/index.json's `latest`, tools/survey/systems.mjs --index --latest): each
// host opens from its packed page; none of them has been looked at by hand
async function latestCard() {
  const X = await systemsIndex().catch(() => null), I = X && X.index; if (!I || !(I.latest || []).length || !$('app')) return;
  const by = new Map((I.systems || []).map((s) => [s.folder, s])), rows = I.latest.map((f) => by.get(f)).filter(Boolean);
  const timed = (s) => s.planets.reduce((a, p) => a + (p.timed || 0), 0);
  $('app').append(h('div', { class: 'card', id: 'latest', style: 'padding:12px 14px;margin-top:12px' }, h('h2', { style: 'margin-top:0' }, 'Latest from the full survey'),
    h('p', { class: 'hint' }, `${rows.length} system${rows.length === 1 ? '' : 's'} of the latest batch (${I.built}, ${I.version || ''}), those with the most light-curve data first; ${(I.systems || []).length} systems packed in all. Computed by the pipeline and not looked at by hand: flags are candidates, not detections.`),
    h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'latestSystems' },
      h('thead', {}, h('tr', {}, ['Star', 'Missions', 'Planets', 'Transits timed', 'Light-curve points'].map((x) => h('th', {}, x)))),
      h('tbody', {}, [...rows].sort((a, b) => (b.points || 0) - (a.points || 0)).map((s) => h('tr', {}, h('td', {}, h('a', { href: `?system=${encodeURIComponent(s.host)}` }, s.host)), h('td', {}, (s.missions || []).join(', ') || '—'),
        h('td', {}, s.planets.map((p) => p.name).join(', ')), h('td', {}, String(timed(s))), h('td', {}, s.points ? s.points.toLocaleString('en-US') : '—')))))))));
}
function showList(I, missing = null) {
  V.draw = []; if (V.orbit) { V.orbit.stop(); V.orbit = null; }
  { const h1 = document.querySelector('#survey h1'); if (h1) h1.textContent = 'Survey'; }
  const rows = I.systems;
  $('app').replaceChildren(h('div', { class: 'card', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, 'Systems'),
    missing ? h('p', { class: 'note', id: 'missing', role: 'status' }, `The survey has no results for "${missing}" yet.`) : null,
    h('form', { id: 'openForm', class: 'row', style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0 10px', onsubmit: (ev) => { ev.preventDefault(); const v = $('openName').value.trim(); if (v) location.search = `?system=${encodeURIComponent(v)}`; } },
      h('label', { for: 'openName', class: 'hint' }, 'Any star or planet with TESS transits'), h('input', { id: 'openName', type: 'search', placeholder: 'TOI-2202 b', autocomplete: 'off', style: 'flex:1 1 12em;min-width:0;font-size:16px' }), h('button', { type: 'submit' }, 'Open')),
    h('p', { class: 'hint' }, `${rows.length} system${rows.length === 1 ? '' : 's'}, built ${I.built} (${I.version}). A first set: the stages run on every TESS product, and the pages are filled as the batches finish.`),
    h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'systems' },
      h('thead', {}, h('tr', {}, ['Star', 'Planets and candidates', 'Transit times', 'Global fits', 'Teff (K)', 'R★ (R☉)', 'Timing flags', 'Unmatched signals'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((s) => h('tr', {}, h('td', {}, h('a', { href: `?system=${encodeURIComponent(s.host || s.tic)}` }, s.host || `TIC ${s.tic}`)), h('td', {}, s.planets.join(', ')), h('td', {}, String(s.times)), h('td', {}, String(s.fits)), h('td', {}, s.star ? String(s.star.teff) : '—'), h('td', {}, s.star && s.star.rstar ? s.star.rstar.toFixed(3) : '—'), h('td', {}, s.flags.join('; ') || '—'), h('td', {}, s.searched ? String(s.unknown_signals) : 'not searched')))))))));
}
const redraw = () => { for (const d of V.draw) d(); };
let resized = 0; addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(redraw, 150); });

// Every star the survey has compiled (tools/survey/compile.mjs with no --tics) is in the data repository's survey/site/;
// the site itself carries the systems that were looked at by hand. A system the site lacks is read from there.
const ARCHIVE = [`https://raw.githubusercontent.com/${TESS_DATA_REPO}/main/survey/site/`, `https://cdn.jsdelivr.net/gh/${TESS_DATA_REPO}@main/survey/site/`];
const entryOf = (I, want) => { const w = String(want).replace(/^TIC\s*/i, ''); return ((I && I.systems) || []).find((s) => String(s.tic) === w || norm(s.host) === norm(want) || s.planets.some((p) => norm(p) === norm(want))) || null; };
// Every host of the all-mission batch (tools/survey/systems.mjs) has a page file, systems/<folder>/page.json.gz
// (tools/survey/hostpage.mjs), listed in systems/index.json. `?systemsbase=/path/` reads another copy on this site (a
// path of this origin only: the dev server's /data-src/systems/ before a batch is published).
const SYSTEMS = systemsBases();
const hostEntry = (I, want) => { const w = String(want).replace(/^TIC\s*/i, ''); return ((I && I.systems) || []).find((s) => String(s.tic) === w || norm(s.host) === norm(want) || (s.planets || []).some((p) => norm(p.name || p) === norm(want))) || null; };
async function fromSystems(want) {
  for (const base of SYSTEMS) {
    try {
      if (!V.systems) { const I = await fetchOr(`${base}index.json`, { what: 'the ESL data repository (GitHub)', as: 'json', fallback: null }); if (I && I.systems) V.systems = { base, index: I }; }
      if (!V.systems) continue;
      const e = hostEntry(V.systems.index, want); if (!e) return null;
      const buf = await fetchOr(`${V.systems.base}${encodeURIComponent(e.folder)}/page.json.gz`, { what: 'the ESL data repository (GitHub)', as: 'arrayBuffer', timeout: 60000, fallback: null });
      if (!buf) return null;
      // a server that sends the file with Content-Encoding: gzip has already opened it
      const u = new Uint8Array(buf), S = JSON.parse(u[0] === 0x1f && u[1] === 0x8b ? await gunzipText(u) : new TextDecoder().decode(u));
      return S && S.planets ? { ...S, unreviewed: true } : null;
    } catch { /* the next address */ }
  }
  return null;
}
async function fromArchive(want) {
  for (const base of ARCHIVE) {
    try {
      if (!V.archive) { const I = await fetchOr(`${base}index.json`, { what: 'the ESL data repository (GitHub)', as: 'json', fallback: null }); if (I && I.systems) V.archive = { base, index: I }; }
      if (!V.archive) continue;
      const e = entryOf(V.archive.index, want); if (!e) return null;
      const S = await fetchOr(`${V.archive.base}systems/${e.tic}.json`, { what: 'the ESL data repository (GitHub)', as: 'json', fallback: null });
      if (S) return { ...S, unreviewed: true };
    } catch { /* the next address */ }
  }
  return null;
}

async function start() {
  // the system named in the address, or the one this page was built for (tools/seo/survey_pages.mjs: survey/<system>/)
  const want = new URLSearchParams(location.search).get('system') || (document.querySelector('meta[name="esl-system"]') || {}).content || null;
  try {
    V.index = await siteJson(`${ROOT}survey/index.json`, 'The survey\'s list of systems');
    if (!V.index || !V.index.systems) throw new Error('no list');
    if (!want) { showList(V.index); latestCard(); return; }
    const e = entryOf(V.index, want);
    if (!e) { const S = (await fromSystems(want)) || (await fromArchive(want)); if (!S) return showList(V.index, want); showSystem(S, want); }
    else {
      // the site's own file, or the batch's page when that is newer and loses nothing (choosePage);
      // the repository gets ten seconds, then the site's file is shown
      const [own, packed] = await Promise.all([siteJson(`${ROOT}survey/systems/${e.tic}.json`, `The survey's results for ${e.host}`), Promise.race([fromSystems(e.host).catch(() => null), new Promise((ok) => { setTimeout(ok, 10000, null); })])]);
      const C = choosePage(own, packed); showSystem(C.carried.length ? { ...C.page, carried: { from: own.built, what: C.carried } } : C.page, want);
    }
    // opened by a planet's name (its own page, survey/<planet>/): go to that planet's card
    const k = V.system.planets.findIndex((p) => norm(p.name) === norm(want)); if (k > 0) { const c = $(`planet${k}`); if (c) c.scrollIntoView({ block: 'start' }); }
  } catch (err) { $('app').replaceChildren(h('p', { class: 'note', role: 'alert' }, `The survey's results could not be loaded (${err.message || err}).`)); }
}
V.ready = start();

/**
 * The system in 3D (src/viz/orbitcard.js, the analyzer's scene): each planet our global fit measured, at its fitted
 * period, a/R★, Rp/R★ and inclination, with e and ω as the fit held them; the star at its SED temperature and the fit's R★.
 */
function orbitCard(S) {
  const med = (q) => (q && Number.isFinite(q.median) ? q.median : NaN), pars = (P) => P.fit.parameters;
  const fitted = S.planets.filter((P) => P.fit && P.fit.parameters && P.fit.parameters.ars), f0 = fitted.length ? pars(fitted[0]) : null;
  const teff = med(S.star && S.star.parameters && S.star.parameters.teff), rstar = f0 ? med(f0.rstar) : med(S.star && S.star.parameters && S.star.parameters.rstar);
  const box = h('div', { class: 'oc-box' }), note = h('p', { class: 'hint', id: 'orbitNote' }), card = h('div', { class: 'card', id: 'orbit', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, S.planets.length > 1 ? 'The system' : 'The orbit'), box, note);
  // the planets without a fit here, and the ones that do not transit, from the catalogue: a/R★ by Kepler's third law from a fitted planet
  Promise.race([V.transits, new Promise((ok) => { setTimeout(ok, 4000, null); })]).then((T) => {
    if (V.system !== S || !card.isConnected) return;
    const cat = (T && T.catalogue) || [], names = [...S.planets.filter((P) => !fitted.includes(P)).map((P) => P.name), ...((T && T.others) || [])], drawn = [], left = [];
    for (const n of names) { const c = cat.find((x) => x.name === n), pc = (S.planets.find((P) => P.name === n) || {}).catalogue || {}, per = c && c.per ? c.per : pc.ephemeris_period_days ?? pc.period_days, ars = f0 && per > 0 ? med(f0.ars) * (per / med(f0.per)) ** (2 / 3) : (c && c.ars) || NaN;
      const transits = c ? c.transits : pc.transiting !== false, inc = (c && c.inc) || pc.inc || null, rr = (c && c.rprs) || pc.rprs || (((c && c.radius_rjup) || pc.radius_rjup) && rstar > 0 ? ((c && c.radius_rjup) || pc.radius_rjup) * 0.10276 / rstar : null);
      if (!(per > 0) || !(ars > 1)) { left.push(n); continue; }
      drawn.push({ note: `${n}${transits ? '' : ' (not known to transit'}${transits ? '' : `${inc ? '' : '; tilt not measured'}${rr ? '' : '; size not measured'})`}`, p: { name: n, per, tmid: (c && c.t0) || pc.ephemeris_t0 || 0, ars, rprs: rr || 0.02, inc: inc || (transits ? 90 : (Math.acos(Math.min(1, 1.5 / ars)) * 180) / Math.PI), ecc: (c && c.ecc) || pc.ecc || 0, omega: (c && c.omega) || pc.omega || 90 } }); }
    const all = [...fitted.map((P) => ({ name: P.name, per: med(pars(P).per), tmid: med(pars(P).t0), ars: med(pars(P).ars), rprs: med(pars(P).rprs), inc: med(pars(P).inc), ecc: +P.fit.ecc || 0, omega: +P.fit.omega || 0 })), ...drawn.map((d) => d.p)];
    if (!all.length) { card.remove(); return; }
    note.textContent = [drawn.length ? `Drawn from the catalogue's values, without a fit here: ${drawn.map((d) => d.note).join(', ')}.` : '', left.length ? `Not drawn, too little is known: ${left.join(', ')}.` : ''].filter(Boolean).join(' '); note.hidden = !note.textContent;
    V.orbit = mountOrbitView(box, { name: S.host, teff, rstar, planets: all });
  });
  return card;
}
