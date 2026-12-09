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
import { fetchTessProduct, TESS_DATA_REPO } from '../core/tessproducts.js';
import { transitModel } from '../core/transit.js';
import { ttvCurveAt } from '../core/ttvtable.js';
import { surveyEphemeris, planningEntry, surveyHeading, isProminent, prominentDips, listedDips, aboveNull, ISOLATED_EXCESS, NULL_EXCESS } from '../core/survey.js';
import { mountOrbitView } from '../viz/orbitcard.js';
import { planetSlug } from '../site/slugs.js';
import { toTransitParams } from '../core/model.js';
import { systemFacts, factsText, systemReport } from '../core/surveyreport.js';
import { checkNumbers } from '../assistant/numcheck.js';
import clock from '../site/clock.js';

const ROOT = document.querySelector('meta[name="esl-root"]').content, $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v === true) el.setAttribute(k, ''); else if (v !== false && v != null) el.setAttribute(k, v); } for (const c of kids.flat()) if (c != null && c !== false) el.append(c); return el; };
const V = window.eslSurvey = { index: null, system: null, draw: [], products: new Map() };
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
const fin = Number.isFinite;

// ---- numbers as text ------------------------------------------------------------------------------------------------
/** median +hi -lo with the digits the error asks for (two significant figures of the smaller error). */
export function pm(p, unit = '') {
  if (!p || !fin(p.median)) return '—';
  const up = p.hi - p.median, dn = p.median - p.lo, e = Math.min(...[up, dn].filter((x) => x > 0));
  if (!fin(e)) return `${+p.median.toPrecision(6)}${unit}`;
  const d = Math.max(0, Math.min(10, 1 - Math.floor(Math.log10(e)))), f = (x) => x.toFixed(d);
  return `${f(p.median)} ${f(up) === f(dn) ? `± ${f(up)}` : `+${f(up)} −${f(dn)}`}${unit}`;
}
/** median (scatter): the scatter's digits as pm's. */
export function msc(p, unit = '') {
  if (!p || !fin(p.median)) return '—';
  if (!(p.scatter > 0)) return `${+p.median.toPrecision(6)}${unit}`;
  const d = Math.max(0, Math.min(10, 1 - Math.floor(Math.log10(p.scatter))));
  return `${p.median.toFixed(d)} (${p.scatter.toFixed(d)})${unit}`;
}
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
/** Which sectors a folded dip's points come from, in words (for a figure with more sectors than its legend names). */
const sectorNote = (p) => { const s = (p.fold && p.fold.sectors) || []; return s.length ? `${s.reduce((a, q) => a + q.transits, 0)} transits in ${s.length} sector${s.length > 1 ? 's' : ''}: ${s.map((q) => `S${q.sector}${q.transits > 1 ? ` ×${q.transits}` : ''}`).join(', ')}` : ''; };
/** What a periodogram shows beyond the grid of a search over seasons years apart (spectrum.trains_above; longTrains), or ''. */
const trainsNote = (sp) => (sp.trains_above ? ` Beyond ${sp.trains_above.toFixed(0)} d, half the longest unbroken stretch of data, each point is the best row of boxes through a pair of single dips: at least two transits, at most a few.` : '');
/** The ranges of period a residual search leaves out (spectrum.excluded of residualClean) as shaded bands with legend names. */
const zoneBands = (sp, th, nar) => (sp.excluded || []).map((z) => (z.kind === 'untested' ? { x0: z.lo, x1: z.hi, color: th.bad, label: nar ? 'under two transits' : 'not tested: under two transits' } : { x0: z.lo, x1: z.hi, color: th.text, label: nar ? 'not Hill-stable' : 'not Hill-stable beside a known planet (estimate)' }));
/** The same in words, for the hint under the heading. */
function zoneNote(sp) {
  const ex = sp.excluded || [], st = ex.filter((z) => z.kind !== 'untested'), un = ex.filter((z) => z.kind === 'untested'), rng = (z) => `${z.lo.toFixed(2)} to ${z.hi.toFixed(2)} d`;
  return (st.length ? ` Shaded grey, not searched: ${st.map((z) => `${rng(z)} beside ${z.name || 'a known planet'}${z.hill ? ` (its Hill sphere ${z.hill[0].toFixed(2)} to ${z.hill[1].toFixed(2)} d)` : ''}`).join('; ')}, where an orbit is closer than Hill stability allows (2√3 Hill radii, Gladman 1993; the planet's mass from the catalogue, else from its transit depth) and what is left is the residue of the subtraction.` : '')
    + (un.length ? ` Shaded red, not tested: ${un.length > 3 ? `${un.length} ranges between ${un[un.length - 1].lo.toFixed(1)} and ${un[0].hi.toFixed(1)} d` : un.map(rng).join('; ')}, where the data would show two transits for fewer than half of the possible mid-transit times.` : '')
    + (sp.coverage ? ` The search ends at ${sp.periods[0].toFixed(0)} d, the longest period the data would show twice.` : '');
}
const hasFold = (p) => !!(p.fold && p.fold.transit && p.fold.transit.hours && p.fold.transit.hours.length);

// ---- the star ---------------------------------------------------------------------------------------------------------
function starCard(S) {
  const s = S.star; if (!s) return h('div', { class: 'card', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, 'Star'), h('p', { class: 'hint' }, 'The star has not been fitted yet.'));
  if (s.status !== 'ok') return h('div', { class: 'card', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, 'Star'), h('p', { class: 'hint' }, `No fit: ${s.status}.`));
  const p = s.parameters, c = s.catalogue || {}, fitted = Object.fromEntries(s.bands.map((b) => [b.band, b]));
  const points = s.obs.filter((o) => PASSBANDS[o.band]).map((o) => { const err = Math.max(o.err || 0, 0.01), f = magnitudeToFlux(o.band, o.mag), lf = f.pivot * f.flam, b = fitted[o.band]; return { band: o.band, survey: PASSBANDS[o.band].survey, wl: f.pivot, obs: lf, lo: lf * 10 ** (-0.4 * err), hi: lf * 10 ** (0.4 * err), model: b ? lf * 10 ** (0.4 * (o.mag - b.model)) : NaN, residual: b ? b.residual : 0, err, used: !!b }; });
  const sed = (ctx, W, H, print, title) => renderSed(ctx, W, H, { wl: s.spectrum ? s.spectrum.wl : null, flux: s.spectrum ? s.spectrum.flux : null, points, xp: null, modelMarks: false, title: title || '' }, print ? PRINT_THEME : PHOT_THEME);
  const csv = () => 'band,pivot_micron,magnitude,error,model_magnitude,residual_mag,fitted,why_not\n' + s.obs.map((o) => { const b = fitted[o.band]; return [o.band, b ? b.pivot.toFixed(4) : '', o.mag, o.err, b ? b.model : '', b ? b.residual : '', b ? 1 : 0, `"${o.why || ''}"`].join(','); }).join('\n') + '\n';
  const chk = s.check && s.check.checks.length ? `${s.check.ok ? 'They are the star\'s' : 'They differ from the catalogue\'s'}: ${s.check.checks.map((x) => `${x.band} ${x.diff >= 0 ? '+' : '−'}${Math.abs(x.diff).toFixed(3)}`).join(', ')} mag against the NASA archive's.` : 'The catalogue has no magnitudes to compare them with.';
  const notes = [...(s.notes || []), ...(s.warnings || []).filter((x) => !/edge of its prior|not constrained by the data/.test(x))];
  return h('div', { class: 'card', id: 'starCard', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, `Star: ${S.host}`),
    h('p', { class: 'hint' }, `${s.bands.length} magnitudes (Gaia DR3, 2MASS, AllWISE, Tycho-2), matched by ${s.matched_by}. ${chk} Fitted with PHOENIX model atmospheres (the line in the figure: the model spectrum at the grid's resolution, reddened) and Gaia's parallax; log g and [Fe/H] are priors, not measurements.`),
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
    h('div', { style: 'margin-top:10px' }, figure('cvSed', `Spectral energy distribution of ${S.host}: magnitudes and the fitted model`, `${stem(S.host)}_sed`, `${S.host}: spectral energy distribution (ESL survey)`, sed, csv, 380)));
}

// ---- a planet -----------------------------------------------------------------------------------------------------------
function planetCard(S, P, k) {
  const t = P.timing, f = P.fit && P.fit.status === 'ok' ? P.fit : null, kids = [h('h2', { style: 'margin-top:0' }, P.name, P.candidate_of_tess ? h('span', { class: 'hint', style: 'font-weight:400' }, '  (TESS candidate, not a confirmed planet)') : null)];
  if (t && t.flags && t.flags.length) kids.push(h('p', { class: 'note', id: `flags${k}` }, `Timing: ${t.flags.join('; ')}. A candidate for follow-up, not a detection of a companion: no dynamical model has been fitted.`));
  if (f) {
    const p = f.parameters;
    const I = f.individual && f.individual.status === 'ok' && f.individual.n >= 2 ? f.individual.parameters : null;
    // a parameter one transit hardly constrains: each fit's own error well above the scatter of the fits (they return their prior)
    const e1 = (key) => { const q = I && I[key]; if (!q) return NaN; if (fin(q.single_err)) return q.single_err; const v = (f.individual.windows || []).map((w) => w.errors && w.errors[key]).filter(fin).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : NaN; };
    const prior = (key) => e1(key) > 2.5 * (I[key].scatter || 0), iv = (key, unit = '') => (I ? (prior(key) ? h('span', { title: `each single fit's own error is ±${+e1(key).toPrecision(2)}: one transit hardly constrains it` }, msc(I[key], unit), ' †') : msc(I[key], unit)) : '—');
    const anyPrior = I && ['rprs', 'depth_ppm', 'inc', 'b', 'ars', 't14_h', 'ld0', 'ld1', 'rho_star'].some((k) => I[k] && prior(k));
    const T0 = p.t0_last && fin(p.t0_last.median) ? p.t0_last : p.t0;
    kids.push(h('h3', {}, 'Transit fits'), h('p', { class: 'hint' }, `${f.windows} transits, ${f.points.toLocaleString()} points${f.shifted ? ', timing variations taken out first' : ''}. `
      + `a/R★ from Kepler's law with M★ ${f.star.mstar[0]} ± ${f.star.mstar[1]} M☉ and R★ ${f.star.rstar[0]} ± ${f.star.rstar[1]} R☉.`
      + (I ? ` The second column: each transit fitted on its own (${f.individual.n}), the median and, in brackets, the scatter.` : '')
      + (f.converged ? '' : ' The sampler did not converge: the uncertainties are approximate.')),
      table2(['', 'All transits in one fit', I ? 'Median of single fits (scatter)' : '', ''], [
        ['Rp/R★', pm(p.rprs), iv('rprs')], ['Transit depth', pm(p.depth_ppm, ' ppm'), iv('depth_ppm', ' ppm'), '(Rp/R★)²'], ['Inclination', pm(p.inc, '°'), iv('inc', '°')], ['Impact parameter', pm(p.b), iv('b')],
        ['a/R★', pm(p.ars), iv('ars'), 'Kepler\'s law'], ['Duration T14', pm(p.t14_h, ' h'), iv('t14_h', ' h')],
        ['Limb darkening u1', pm(p.ld0), iv('ld0'), `prior ${f.priors.ld.u[0].toFixed(2)} ± ${f.priors.ld.sigma}`], ['Limb darkening u2', pm(p.ld1), iv('ld1'), `prior ${f.priors.ld.u[1].toFixed(2)} ± ${f.priors.ld.sigma}`],
        ['Stellar density', pm(p.rho_star, ' g cm⁻³'), iv('rho_star', ' g cm⁻³')],
        ['Period', pm(p.per, ' d'), I ? 'held' : '—'],
        ['Mid-transit T0', pm(T0, ' BJD_TDB'), I ? 'see O−C' : '—', T0 === p.t0 ? 'middle of the data' : 'latest transit (epoch 0)'],
      ], `fitTable${k}`), anyPrior ? h('p', { class: 'hint', style: 'margin-top:4px' }, '† One transit hardly constrains it: each single fit\'s own error is well above their scatter, so the median of the fits largely returns the prior.') : null, (f.warnings || []).length ? h('p', { class: 'hint' }, f.warnings.join(' ')) : null);
  }
  if (t && t.status === 'ok') {
    const e = t.ephemeris, q = t.quadratic, pr = t.periodic, oc = t.oc;
    kids.push(h('h3', {}, 'Transit times'), h('p', { class: 'hint' }, `${t.n} transits in ${t.sectors} sector${t.sectors > 1 ? 's' : ''} over ${num(t.span_days, 0)} d, each timed on its own with the transit's shape held fixed.`),
      table([
        ['Period', `${e.per.toFixed(Math.max(5, Math.min(9, 1 - Math.floor(Math.log10(e.per_err)))))} ± ${e.per_err.toExponential(1)} d`, t.catalogue && fin(t.catalogue.d_per_sigma) ? `${Math.abs(t.catalogue.d_per_sigma).toFixed(1)}σ from the catalogue's` : ''],
        fin(e.t0_last) ? ['T0', `${e.t0_last.toFixed(5)} ± ${e.t0_last_err.toFixed(5)} BJD_TDB`, 'latest transit (epoch 0)'] : ['T0', `${e.t0.toFixed(5)} ± ${e.t0_err.toFixed(5)} BJD_TDB`, 'at the weighted mean epoch'],
        ['χ² per degree of freedom', num(e.chi2r, 2), e.scaled ? 'above 1: the ephemeris errors are scaled by its square root' : ''],
        ['Scatter of O−C', `${num(t.rms_min, 2)} min`, `median error ${num(t.median_err_min, 2)} min`],
        q && ['Change of period', Math.abs(q.err_ms_yr) >= 1000 ? `${num(q.dPdt_ms_yr / 1000, 1)} ± ${num(q.err_ms_yr / 1000, 1)} s/yr` : `${num(q.dPdt_ms_yr, 1)} ± ${num(q.err_ms_yr, 1)} ms/yr`, `ΔBIC ${num(q.d_bic, 1)} against a constant period`],
        pr && ['Strongest period in O−C', `${num(pr.period_days, 1)} d, ${num(pr.amp_min, 2)} ± ${num(pr.amp_err_min, 2)} min`, `false-alarm probability ${pr.fap < 1e-3 ? pr.fap.toExponential(0) : num(pr.fap, 3)}${pr.alias_risk ? '; near the spacing of the sectors: may be an alias' : ''}`],
      ], `timeTable${k}`));
    const x = oc.map((r) => r.t - 2457000), sel = { i: -1 };
    // what the table's companions would do to these times (companion_estimate's curves: ttvModeCurve), one value per
    // transit between the first and the last; the rows of the table below choose which are drawn
    const ce = P.companion_estimate, cand = ce ? [...(ce.modes || []), ...(ce.ecc_modes || []).filter((m) => m.holds)].filter((m) => m.curve) : [];
    const e0 = oc[0].epoch, tc0 = oc[0].t - oc[0].oc_min / 1440, eAll = Array.from({ length: oc[oc.length - 1].epoch - e0 + 1 }, (_, i) => e0 + i), xAll = eAll.map((E) => tc0 + (E - e0) * e.per - 2457000);
    const best = cand.map((_, i) => i).sort((p, q) => cand[p].curve.rms_min - cand[q].curve.rms_min).slice(0, 2);
    P.curves = cand.map((m, i) => ({ m, key: CURVE_COLOURS[i % CURVE_COLOURS.length], on: best.includes(i), y: eAll.map((E) => ttvCurveAt(m.curve, E)),
      label: `${m.curve.period_days} d, ${m.curve.mass_mjup >= 0.1 ? `${m.curve.mass_mjup} MJ` : `${+(m.curve.mass_mjup * 317.83).toPrecision(2)} M⊕`}${m.ecc ? `, e ${m.ecc}` : ''}` }));
    P.redrawCurves = () => redraw();
    const panel = (th, title) => ({ x, series: [{ y: oc.map(() => 0), color: th.text, kind: 'line', size: 1, label: 'linear ephemeris' }, ...P.curves.filter((c) => c.on).map((c) => ({ x: xAll, y: c.y, color: th[c.key], kind: 'line', size: 1.3, label: c.label })), { y: oc.map((r) => r.oc_min), err: oc.map((r) => r.err_min), color: th.model, kind: 'dots', size: 2.6, label: 'TESS transits' },
      ...(sel.i >= 0 && !title ? [{ y: oc.map((r, i) => (i === sel.i ? r.oc_min : NaN)), color: th.star, kind: 'dots', size: 4.5 }] : [])], xLabel: axisLabel('Time (BJD_TDB − 2457000)'), yLabel: axisLabel('O−C (min)'), title: title || '' });
    const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, panel(th, title), th); };
    const fig = figure(`cvOc${k}`, `Observed minus calculated transit times of ${P.name}. Point at a transit, or choose one in the list below, to see its photometry.`, `${stem(P.name)}_oc`, `${P.name}: transit times against the linear ephemeris (ESL survey, TESS)`, render, () => 'epoch,bjd_tdb,oc_min,err_min,sector\n' + oc.map((r) => [r.epoch, r.t, r.oc_min, r.err_min, r.sector].join(',')).join('\n') + '\n'
      + (P.curves.some((c) => c.on) ? `\n# companions of the look-up table (amplitudes and periods from the table, phases fitted to the times above): O-C in minutes\nepoch,bjd_tdb_linear,${P.curves.filter((c) => c.on).map((c) => `"${c.label}"`).join(',')}\n` + eAll.map((E, i) => [E, (xAll[i] + 2457000).toFixed(6), ...P.curves.filter((c) => c.on).map((c) => c.y[i].toFixed(3))].join(',')).join('\n') + '\n' : ''));
    const cv = fig[0], box = h('div', { id: `lc${k}`, style: 'margin-top:8px' });
    const pick = h('select', { id: `pick${k}`, 'aria-label': `A transit of ${P.name}, to see its photometry`, onchange: (ev) => choose(+ev.target.value) }, h('option', { value: -1 }, 'Choose a transit…'), oc.map((r, i) => h('option', { value: i }, `epoch ${r.epoch}, sector ${r.sector}: O−C ${r.oc_min >= 0 ? '+' : '−'}${Math.abs(r.oc_min).toFixed(1)} ± ${r.err_min.toFixed(1)} min`)));
    const choose = (i) => { if (i === sel.i) return; sel.i = i; pick.value = String(i); redraw(); if (i >= 0) showTransit(P, t, oc[i], box, k); else box.replaceChildren(); };
    const nearest = (ev) => { const b = cv.getBoundingClientRect(), S = panelScales(b.width, b.height, panel(PHOT_THEME, null)), px = ev.clientX - b.left, py = ev.clientY - b.top; let best = -1, d = 18 * 18; oc.forEach((r, i) => { const q = (S.X(x[i]) - px) ** 2 + (S.Y(r.oc_min) - py) ** 2; if (q < d) { d = q; best = i; } }); return best; };
    cv.style.cursor = 'crosshair'; cv.style.touchAction = 'manipulation';
    cv.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') { const i = nearest(ev); if (i >= 0) choose(i); } });
    cv.addEventListener('click', (ev) => { const i = nearest(ev); if (i >= 0) choose(i); });
    kids.push(h('div', { style: 'margin-top:10px' }, h('p', { class: 'hint', style: 'margin:0 0 4px' }, 'Point at a transit (or tap it, or choose it in the list) to see the photometry its time was measured from.'), fig[0], h('div', { class: 'row', style: 'margin-top:6px;gap:8px;flex-wrap:wrap' }, h('label', { style: 'min-width:min(100%,280px)' }, 'Transit', pick), fig[1]), box));
  } else if (t) kids.push(h('p', { class: 'hint' }, `${t.n} transit time${t.n === 1 ? '' : 's'} kept: too few for an ephemeris of our own.`));
  if (P.companion_estimate) kids.push(...companionBlock(P, k));
  if (!t && !f) kids.push(h('p', { class: 'hint' }, 'No results yet.'));
  kids.push(useLinks(P, t));
  return h('div', { class: 'card', id: `planet${k}`, style: 'padding:12px 14px;margin-top:10px' }, kids);
}

// ---- a flagged planet: which outer companion would give its O−C (the table of three-body simulations) ------------------------
const CURVE_COLOURS = ['star', 'ok', 'post', 'bad', 'data', 'warn'];   // theme keys, so screen and saved figure agree
function companionBlock(P, k) {
  const c = P.companion_estimate, f3 = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(2)), rng = (a) => (f3(a[0]) === f3(a[1]) ? f3(a[0]) : `${f3(a[0])}–${f3(a[1])}`), t1 = c.terms[0];
  const curves = P.curves || [], toggle = (m) => { const q = curves.find((z) => z.m === m); if (!q) return ''; return h('label', { class: 'tog', style: 'display:inline-flex;gap:6px;align-items:center;white-space:nowrap' }, h('input', { type: 'checkbox', checked: q.on, 'aria-label': `Draw the companion at ${q.label} on the O−C figure`, onchange: (ev) => { q.on = ev.target.checked; P.redrawCurves(); } }), h('span', { 'aria-hidden': 'true', style: `display:inline-block;width:18px;height:3px;border-radius:2px;background:${PHOT_THEME[q.key]}` })); };
  const out = [h('h3', {}, 'What companion would give this timing?'),
    h('p', { class: 'hint', id: `comp${k}` }, `${t1 ? `The O−C is fitted by ±${f3(t1.amp_min)} min every ${f3(t1.period_days)} d${c.terms[1] ? ` and ±${f3(c.terms[1].amp_min)} min every ${f3(c.terms[1].period_days)} d` : ''} (scatter ${f3(c.rms_line_min)} → ${f3(c.rms_fit_min)} min). ` : ''}`
      + (c.cells ? `In a table of 219,504 three-body simulations, these outer companions on circular orbits give that amplitude and period${c.groups > c.modes.length ? ` (the ${c.modes.length} largest of ${c.groups} groups)` : ''}:` : `No outer companion on a circular orbit at period ratios ${c.covers.ratio[0]} to ${c.covers.ratio[1]} gives that amplitude and period.`))];
  if (c.cells) out.push(h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: `compTable${k}` }, h('thead', {}, h('tr', {}, [...(curves.length ? ['On the O−C plot'] : []), 'Period ratio', 'Period (d)', 'Mass (M Jup)', 'Mass (M⊕)', ...(curves.length ? ['Scatter left (min)'] : [])].map((x) => h('th', {}, x)))),
    h('tbody', {}, c.modes.map((m) => h('tr', {}, [...(curves.length ? [h('td', {}, toggle(m))] : []), ...[rng(m.ratio), rng(m.period_days), rng(m.mass_mjup), rng(m.mass_mearth)].map((x) => h('td', { style: 'white-space:nowrap' }, x)), ...(curves.length ? [h('td', {}, m.curve ? f3(m.curve.rms_min) : '—')] : [])])))))),
    curves.length ? h('p', { class: 'hint', id: `compCurves${k}` }, `Tick a group to draw its companion on the O−C figure: the table's amplitudes and periods at the middle of the group, the phases fitted to the times. Scatter left: of the times about that curve (${f3(c.rms_line_min)} min about the line). `, ...curves.filter((q) => q.m.ecc).flatMap((q) => [toggle(q.m), ' ', `${q.m.holds}'s group (e ${q.m.ecc}${q.m.omega !== undefined ? `, ω ${q.m.omega}°` : ''}; scatter left ${f3(q.m.curve.rms_min)} min) `])) : null,
    c.ecc_modes && c.ecc_modes.length ? h('p', { class: 'hint', id: `compEcc${k}` }, 'On an eccentric orbit: ' + c.ecc_modes.map((m) => `e = ${m.ecc}${m.omega !== undefined ? `, ω = ${m.omega}°` : ''}, ${rng(m.period_days)} d, ${rng(m.mass_mjup)} M Jup${m.holds ? ` (holds ${m.holds})` : ''}`).join('; ') + ' (the largest groups and any that holds a known planet; ' + (c.ecc_modes.some((m) => m.omega !== undefined) ? 'ω: where the companion\'s periastron points, 90° toward the observer' : 'one orientation of the orbit, matched within a factor 3') + ').') : null,
    c.known && c.known.length ? h('p', { class: 'hint', id: `compKnown${k}` }, knownText(c)) : null,
    h('p', { class: 'hint' }, 'Where to start an N-body fit, not a measurement: with few transits the O−C period can be an alias, an eccentric companion needs less mass, and matching cells do not show that a companion exists.'));
  return out;
}

/** The system's other known planets against the estimate: would each, on a circular orbit, give the timing measured? */
function knownText(c) {
  const f3 = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(2));
  return 'Known planets of this system: ' + c.known.map((o) => `${o.name} (${f3(o.period_days)} d, period ratio ${f3(o.ratio)})` + (o.inner ? ', an inner planet: not in the table'
    : o.circular_amp_min !== undefined ? `, which on a circular orbit would give ±${f3(o.circular_amp_min)} min${c.half_amplitude_min ? (o.circular_amp_min > c.half_amplitude_min / 2 && o.circular_amp_min < c.half_amplitude_min * 2 ? ': about what is measured' : o.circular_amp_min < c.half_amplitude_min ? `: less than the ±${f3(c.half_amplitude_min)} min measured${o.eccentric_amp_min !== undefined ? '' : o.ecc > 0.05 ? ` (its orbit is eccentric, e = ${o.ecc}, beyond the table's 0.4)` : ''}` : ': more than is measured') : ''}`
      + (o.eccentric_amp_min !== undefined ? `; with its eccentricity (e = ${o.ecc}${o.omega !== undefined ? `, ω = ${o.omega}°` : ''}) ±${f3(o.eccentric_amp_min)} min${o.eccentric_amp_range_min ? ` (${f3(o.eccentric_amp_range_min[0])} to ${f3(o.eccentric_amp_range_min[1])} min over the orientations of the table)` : ''}${c.half_amplitude_min && o.eccentric_amp_min > c.half_amplitude_min / 3 && o.eccentric_amp_min < c.half_amplitude_min * 3 ? ', which is of the size measured' : ''}` : '')
      : o.outside_table ? ', outside the table' : ', mass not known')).join('; ') + '. A known planet is the first explanation to test; the ranges above assume an unseen one.';
}

// ---- where a planet's results go next: the analyzer (timing, N-body, velocities) and the planner ------------------------
function useLinks(P, t) {
  const q = encodeURIComponent(P.name), ok = t && t.status === 'ok', plan = ok && surveyEphemeris(planningEntry(t));
  return h('div', { class: 'row uselinks', style: 'margin-top:10px;gap:8px;flex-wrap:wrap' },
    ok ? h('a', { class: 'btn', href: `${ROOT}analyze/?planet=${q}&tt=find`, title: 'Opens the analyzer on its Timing tab with the published mid-transit times, these TESS times among them; its Dynamics block integrates the system and searches for a companion that explains the timing' }, 'Timing and N-body in the analyzer') : null,
    h('a', { class: 'btn', href: `${ROOT}planet/${planetSlug(P.name)}/`, title: 'The planet\'s own page: catalogue values with their papers, published transit times, the next transits from any observatory' }, 'Planet page'),
    P.candidate_of_tess ? null : h('a', { class: 'btn', href: `${ROOT}analyze/?planet=${q}&rv=find`, title: 'Opens the analyzer and searches the public archives for radial velocities of the star' }, 'Search for radial velocities'),
    h('a', { class: 'btn', href: `${ROOT}plan/?planet=${q}${plan ? '&eph=survey' : ''}`, title: plan ? `The planner with this ephemeris${plan.ttvErr > 0 ? `; ${(plan.ttvErr * 1440).toFixed(0)} min is added to the uncertainty of each predicted time for the timing variations` : ''}` : 'The planner (the survey has no ephemeris that holds a period: the published one is used)' }, plan ? 'Plan transits with this ephemeris' : 'Plan transits'));
}

// ---- follow-up: the search with the known planets taken out, the dynamics, the velocities in the archives -----------------
// tools/survey/residual.mjs and dynamics.mjs. Everything here is below the level of a detection unless it says otherwise.
function followCard(S) {
  const F = S.followup; if (!F) return null;
  const R = F.residual, D = F.dynamics, kids = [h('h2', { style: 'margin-top:0' }, 'Follow-up: is there another planet?')], more = [];
  const stab = new Map(((D && D.stability && D.stability.candidates) || []).map((c) => [c.per.toFixed(4), c]));
  if (R) {
    const thr = 7.1, flagSnr = (R.threshold && R.threshold.flag_snr) || 4, ppm = (x) => (x * 1e6).toFixed(0);
    const flagOf = (p) => p.flag !== undefined ? p.flag : p.snr >= thr && p.sde >= 7 ? 'threshold' : p.snr >= flagSnr && p.transits >= 2 ? 'candidate' : null;
    const net = R.peaks.some((p) => p.ml), prom = R.peaks.filter((p) => isProminent(p, R.floor_snr)), top = prom.filter((p) => aboveNull(p, R.null)).slice(0, 2), nulled = prom.length - prom.filter((p) => aboveNull(p, R.null)).length; // (a dip no stronger than the null test's is noise: the same rule as the table's, listedDips)
    // the periodogram of what is left, with its version without aliases (residualClean; the Search card has the one as observed)
    const names = R.masked.map((m) => m.name).join(', '), rsp = R.spectrum;
    // nothing is drawn where nothing is searched for (residualClean's `excluded`: the cleaned spectrum is empty there)
    const shown = (rsp.excluded || []).length && rsp.snr_clean ? rsp.snr.map((v, i) => (rsp.snr_clean[i] == null ? null : v)) : rsp.snr;
    const render = (ctx, W, H, print, title) => spectrumPanel(ctx, W, H, print ? PHOT_PRINT : PHOT_THEME, { periods: rsp.periods, snr: shown, clean: rsp.snr_clean || null, label: 'periodogram', bands: zoneBands(rsp, print ? PHOT_PRINT : PHOT_THEME, W < 560), marks: top.map((p) => ({ x: p.per, color: (print ? PHOT_PRINT : PHOT_THEME).warn })), title: title || (names.length > 30 ? 'Known planets subtracted' : `${names} subtracted`), threshold: thr });
    const csv = () => 'period_days,snr,sde,snr_without_aliases\n' + rsp.periods.map((x, i) => `${x},${rsp.snr[i]},${rsp.sde ? rsp.sde[i] : ''},${rsp.snr_clean ? rsp.snr_clean[i] : ''}`).join('\n') + '\n';
    const fl = R.floor_snr;
    kids.push(h('p', { class: 'hint', id: 'followHow' }, `${R.sectors.length} TESS sectors searched from ${R.pmin} to ${+(+R.pmax).toFixed(1)} d after ${names} ${R.masked.length > 1 ? 'were' : 'was'} subtracted at ${R.masked.length > 1 ? 'their' : 'its'} measured transit times. Green: without aliases.${zoneNote(rsp)}${trainsNote(rsp) || (rsp.periods[0] < 0.9 * R.pmax ? ` The periodogram ends at ${rsp.periods[0].toFixed(0)} d, as far as one unbroken stretch of data holds two transits; longer periods are searched from pairs of single dips.` : '')}`),
      h('div', { style: 'margin-top:6px' }, figure('cvFollow', `Transit-search periodogram of ${S.host} with the known planets subtracted, and the same without aliases`, `${stem(S.host)}_residual_search`, `${S.host}: periodogram with the known planets subtracted (ESL survey)`, render, csv, 250)),
      h('p', { class: top.length ? 'note' : 'hint', id: 'followSummary' }, top.length
        ? `${top.length === 1 ? 'One dip stands out' : `${top.length} dips stand out`} in what is left: ${top.map((p) => `P = ${p.per.toFixed(4)} d, ${ppm(p.depth)} ± ${ppm(p.err)} ppm, SNR ${p.snr.toFixed(1)}`).join('; ')}. A candidate, not a detection${fin(top[0].floor_snr) ? ` (noise alone reaches SNR ${top[0].floor_snr.toFixed(1)} near that period)` : fin(fl) ? ` (noise alone reaches SNR ${fl.toFixed(1)} here)` : ''}.`
        : `${R.peaks.some((p) => p.flag === 'unstable' && p.level === 'threshold' && p.snr > (fin(p.floor_snr) ? p.floor_snr : fl)) ? 'No dip is offered for follow-up' : 'Nothing stands out in what is left'}: ${(() => { const res = R.peaks.filter((p) => p.flag === 'residue'), one = R.peaks.filter((p) => p.flag === 'threshold' && p.snr_robust < thr).length, low = R.peaks.filter((p) => p.flag === 'threshold' && !(p.snr_robust < thr) && p.snr <= (fin(p.floor_snr) ? p.floor_snr : fl)).length, two = R.peaks.filter((p) => (p.flag === 'threshold' || (p.flag === 'candidate' && p.repeats)) && p.transits < 3).length, prs = R.peaks.filter((p) => (p.flag === 'threshold' || (p.flag === 'candidate' && p.repeats)) && !(p.transits < 3) && p.from_pairs && p.snr_robust < 7.1).length;
          const who = [...new Set(res.map((p) => ((p.near_ratio || '').match(/(?:^1\/1 of |^inside the Hill sphere of |fall on )(.+?)(?:'s|,|$)/) || [])[1]).filter(Boolean))].join(', ') || 'a known planet';
          const uns = R.peaks.filter((p) => p.flag === 'unstable').length, unt = R.peaks.filter((p) => p.flag === 'untested').length;
          const strong = R.peaks.filter((p) => p.flag === 'unstable' && p.level === 'threshold' && p.snr > (fin(p.floor_snr) ? p.floor_snr : fl));
          const why = [uns && `${uns} ${uns === 1 ? 'is' : 'are'} closer to a known planet than a stable orbit can be${strong.length ? ` (${strong.map((p) => `P = ${p.per.toFixed(4)} d, ${ppm(p.depth)} ± ${ppm(p.err)} ppm, SNR ${p.snr.toFixed(1)}`).join('; ')}: above the noise here, in the table below, and not a detection)` : ''}`, unt && `${unt} ${unt === 1 ? 'is' : 'are'} at a period the data do not show twice`, nulled && `${nulled} ${nulled === 1 ? 'is' : 'are'} no stronger than what the light curve upside down gives (the null test)`, res.length && `${res.length} ${res.length === 1 ? 'is' : 'are'} what the subtraction of ${who} left (inside its Hill sphere, or on its transits)`, one && `${one} ${one === 1 ? 'comes' : 'come'} from a single transit`, low && `${low} ${low === 1 ? 'is' : 'are'} inside the noise at ${low === 1 ? 'its' : 'their'} period`, two && `${two} ${two === 1 ? 'has' : 'have'} two transits only`, prs && `${prs} at long periods ${prs === 1 ? 'is' : 'are'} the best of many pairs of single dips and under the threshold without ${prs === 1 ? 'its' : 'their'} strongest transit`].filter(Boolean);
          return why.length ? `of the strongest dips, ${why.join('; ')}` : `no dip above SNR ${thr}`; })()}, and none of the dips from SNR ${flagSnr} repeats in every season without being an alias${fin(fl) ? ` (noise alone reaches SNR ${fl.toFixed(1)} here)` : ''}.`));
    // ---- a prominent dip: its fold, and the way to follow it up ----
    top.forEach((p, n) => {
      const c = stab.get(p.per.toFixed(4)), name = `${S.host} candidate ${p.per.toFixed(3)} d`;
      const facts = [`${p.transits} transits`, `duration ${(p.dur * 24).toFixed(2)} h`, `SNR without the strongest transit ${fin(p.snr_robust) ? p.snr_robust.toFixed(1) : '—'}`, `per season ${(p.seasons || []).map((q) => (q.depth / q.err).toFixed(1) + 'σ').join(', ')}`,
        fin(p.odd_even_sigma) ? `odd/even ${p.odd_even_sigma.toFixed(1)}σ` : null, c && fin(c.radius_earth) ? `${c.radius_earth.toFixed(1)} R⊕` : null, c ? `orbit ${c.stable === true ? 'stable' : c.stable === false ? 'unstable' : 'not excluded'} beside the known planets` : null].filter(Boolean);
      const go = new URL(`analyze/photometry/?tic=${S.tic}&signal=${encodeURIComponent([p.per.toFixed(6), p.t0.toFixed(6), (p.dur * 24).toFixed(3), name].join(','))}&depth=${Math.round(p.depth * 1e6)}`, new URL(ROOT, location.href)).href;
      const box = h('div', { class: 'tried', id: `followCand${n}`, style: 'padding:10px 12px;margin-top:8px' }, h('h3', { style: 'margin:0 0 4px' }, `Candidate at ${p.per.toFixed(4)} d`), h('p', { class: 'hint', style: 'margin:0 0 6px' }, facts.join(' · ') + '.'));
      if (hasFold(p)) {
        const Fd = p.fold.transit;
        box.append(...figure(`cvFold${n}`, `The light curve of ${S.host} with the known planets subtracted, folded on the candidate's period of ${p.per.toFixed(4)} days`, `${stem(name)}_fold`, `${S.host}: folded on ${p.per.toFixed(4)} d, known planets subtracted (ESL survey)`, (ctx, W, H, print, title) => foldPanel(ctx, W, H, print ? PHOT_PRINT : PHOT_THEME, p, title), () => 'hours_from_mid_transit,flux,flux_err,points,model\n' + Fd.hours.map((x, i) => `${x},${Fd.flux[i]},${Fd.err[i]},${Fd.n[i]},${Fd.model[i]}`).join('\n') + '\n', 230));
      } else box.append(h('p', { class: 'hint' }, 'The fold of this dip is made when the follow-up stage is run again (tools/survey/residual.mjs).'));
      box.append(h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px' },
        h('a', { class: 'btn primary', id: `followGo${n}`, href: go, title: 'Opens Photometry with this star\'s TESS light curves, its known planets and this candidate, and prepares their transits; from there "Send to Analyze" gives the ephemeris (Timing), a global fit and an N-body analysis (Dynamics)' }, 'Follow up this candidate'),
        h('span', { class: 'hint' }, 'TESS light curves → transit windows → Analyze: ephemeris, global fit, N-body.')));
      kids.push(box);
    });
    // ---- the rest, folded away ----
    // a row of the list pointed at (or focused, or tapped) shows that dip's fold beside it
    const peekNote = h('p', { class: 'hint', style: 'margin:0 2px 4px;font-size:11px' }), peekCv = h('canvas', { style: 'width:100%;height:190px;display:block' }), peek = h('div', { class: 'tried', id: 'followPeek', hidden: true, role: 'img', style: 'position:fixed;z-index:40;width:min(360px,calc(100vw - 16px));padding:6px;pointer-events:none;background:var(--panel);box-shadow:0 8px 30px var(--shadow2, #000a)' }, peekNote, peekCv);
    let peeked = null, peekedRow = null;
    const hidePeek = () => { peek.hidden = true; peeked = null; peekedRow = null; };
    const showPeek = (p, tr) => {
      if (!hasFold(p)) return; const fresh = peeked !== p; peeked = p; peekedRow = tr; peek.hidden = false; peek.setAttribute('aria-label', `The light curve folded on ${p.per.toFixed(4)} days, known planets subtracted`);
      const b = tr.getBoundingClientRect(), w = peek.offsetWidth, hh = peek.offsetHeight || 224, below = b.bottom + 6 + hh <= window.innerHeight;
      peek.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, b.left + 24))}px`; peek.style.top = `${below ? b.bottom + 6 : Math.max(8, b.top - hh - 6)}px`;
      if (!fresh) return;   // moved with the page: the figure is drawn already
      const g = fitCanvas(peekCv, 190); foldPanel(g.ctx, g.W, g.H, PHOT_THEME, p, `P = ${p.per.toFixed(3)} d`); peekNote.textContent = sectorNote(p);
    };
    const peekRow = (p) => (hasFold(p) ? { tabindex: 0, style: 'cursor:help', onpointerenter: (ev) => { if (ev.pointerType === 'mouse') showPeek(p, ev.currentTarget); }, onpointerleave: (ev) => { if (ev.pointerType === 'mouse') hidePeek(); },
      onfocus: (ev) => showPeek(p, ev.currentTarget), onblur: hidePeek, onclick: (ev) => { if (peeked === p && ev.detail) hidePeek(); else showPeek(p, ev.currentTarget); } } : {});
    window.addEventListener('scroll', () => { if (!peeked) return; const b = peekedRow.getBoundingClientRect(); if (!peekedRow.isConnected || b.bottom < 0 || b.top > window.innerHeight) hidePeek(); else showPeek(peeked, peekedRow); }, { passive: true });   // the figure stays with its row
    more.push(peek);
    // which dips are listed is the core's rule (listedDips): the values of the anti-aliased analysis, above the null test
    const { listed, matched, residues, strongest: best } = listedDips(R), N = R.null, nulTop = N ? (N.dips || []).slice().sort((x, y) => y.snr - x.snr)[0] : null, snrOf = (p) => (p.clean ? p.clean.snr : p.snr);
    more.push(h('h3', {}, 'Isolated dips of the residual search'), h('p', { class: 'hint', id: 'followListed' }, `${listed.length ? `${listed.length} of the ${R.peaks.length} strongest dips` : `None of the ${R.peaks.length} strongest dips`} ${listed.length === 1 ? 'stands' : 'stand'} ${ISOLATED_EXCESS} or more in SNR above the periodogram around ${listed.length === 1 ? 'it' : 'them'}${N ? ` and ${NULL_EXCESS} or more above the null test` : ''}${listed.length || matched.length ? '' : best ? ` (the most isolated: ${best.per.toFixed(3)} d, ${best.isolation.toFixed(1)} above)` : ''}. The numbers are those of the anti-aliased analysis: each dip on the light curve with the strongest one subtracted, so the same transits counted at another period are not listed twice. A flat periodogram holds many peaks a little above the threshold, which are not listed either.${residues.length ? ` ${residues.length === 1 ? 'One isolated dip is' : `${residues.length} isolated dips are`} what the subtraction left of ${[...new Set(residues.map((p) => ((p.near_ratio || '').match(/of (.+)$|fall on (.+?)'s/) || []).slice(1).find(Boolean)).filter(Boolean))].join(' and ') || 'a known planet'} (at ${residues.slice(0, 6).map((p) => p.per.toFixed(2)).join(', ')}${residues.length > 6 ? ', …' : ''} d) and not listed: folded, they all show that planet's transit.` : ''}${listed.length ? ' Point at a row for its transit, each sector in its own colour.' : ''}`),
      ...(N ? [h('p', { class: 'hint', id: 'followNull' }, `Null test: the same search on the light curve upside down, where a transit would be a brightening and no planet can show. Its strongest dip${nulTop ? ` has SNR ${nulTop.snr.toFixed(1)} at ${nulTop.per.toFixed(2)} d${nulTop.from_pairs ? ' (two single events)' : ''}${fin(nulTop.score) ? `, and the event network scores it ${nulTop.score.toFixed(2)}` : ''}` : ` has SNR ${num(Math.max(N.grid || 0, N.pairs || 0), 1)}`}: that is what this star's noise gives. ` +
        (matched.length ? `${matched.length === 1 ? 'One isolated dip is' : `${matched.length} isolated dips are`} no more than ${NULL_EXCESS} above it and not listed: ${matched.map((p) => `${p.per.toFixed(2)} d (SNR ${snrOf(p).toFixed(1)}, ${p.transits} transits${p.same_events && p.same_events.length ? `; the same transits also fit ${p.same_events.slice().sort((x, y) => y - x).slice(0, 4).map((x) => x.toFixed(2)).join(', ')} d` : ''})`).join('; ')}. Noise explains ${matched.length === 1 ? 'it' : 'them'} as well as a planet does.` : 'No isolated dip was set aside by it.'))] : []),
      ...(listed.length ? [h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'followTable', style: 'white-space:nowrap' },
        h('thead', {}, h('tr', {}, [['Period (d)'], ['Depth (ppm)'], ['Duration (h)'], ['SNR on the light curve with the strongest dip subtracted (the anti-aliased analysis)', 'SNR'], ['SNR above the periodogram near this period', 'Above its surroundings'], ...(N ? [['SNR above the strongest dip of the inverted light curve (the null test)', 'Above the null']] : []), ['SNR without its strongest transit', 'SNR −1'], ['SDE'], ['Transits'], ['Depth over its error in each TESS season', 'Per season (σ)'], ['Flag'], ...(net ? [['The alias network\'s reading of the period (true period in units of this one) and its probability; then the median score of the single transits from the event network', 'Network']] : []), ['Radius (R⊕)'], ['Could it stay?'], ['K (m/s)']].map(([t, x]) => h('th', { ...(x ? { title: t } : {}), ...(/^(Flag|Could|The alias)/.test(t) ? { style: 'text-align:left' } : {}) }, x || t)))),
        h('tbody', {}, listed.map((p) => { const c = stab.get(p.per.toFixed(4)), fl = flagOf(p); return h('tr', peekRow(p), h('td', {}, p.per.toFixed(4)), h('td', {}, `${ppm(p.depth)} ± ${ppm(p.err)}`), h('td', {}, (p.dur * 24).toFixed(2)), h('td', {}, snrOf(p).toFixed(1)), h('td', {}, fin(p.isolation) ? p.isolation.toFixed(1) : '—'), ...(N ? [h('td', {}, fin(p.null_excess) ? p.null_excess.toFixed(1) : '—')] : []), h('td', {}, fin(p.snr_robust) ? p.snr_robust.toFixed(1) : '—'), h('td', {}, p.sde.toFixed(1)), h('td', {}, String(p.transits)),
          h('td', {}, (p.seasons || []).map((q) => (q.depth / q.err).toFixed(1)).join(', ')), h('td', { style: 'text-align:left' }, fl === 'threshold' ? 'above threshold' : fl === 'candidate' ? `candidate${p.repeats ? ', repeats' : ''}${p.same_events && p.same_events.length ? `; also fits ${p.same_events.slice().sort((x, y) => y - x).slice(0, 4).map((x) => x.toFixed(2)).join(', ')} d` : ''}` : fl === 'alias' ? `alias${p.near_ratio ? ` (${p.near_ratio})` : ''}` : fl === 'unstable' ? `not stable (${(p.near_ratio || '').replace('not Hill-stable ', '')})` : fl === 'untested' ? `not tested (two transits for ${Math.round(100 * (p.coverage || 0))}% of phases)` : fl === 'residue' ? (/^1\/1 of |^inside the Hill/.test(p.near_ratio || '') ? `residue (${p.near_ratio})` : `residue (on ${((p.near_ratio || '').match(/fall on (.+?)'s/) || [])[1] || 'a known planet'}'s transits)`) : p.asked ? `looked at on request${p.near_ratio ? ` (${p.near_ratio})` : ''}: no dip stands out here` : '—'), ...(net ? [h('td', { style: 'text-align:left' }, p.ml ? `${p.ml.alias ? `${p.ml.alias.true_period} (${p.ml.alias.p.toFixed(2)})` : '—'}, score ${p.ml.median_score != null ? p.ml.median_score.toFixed(2) : '—'}` : '—')] : []), h('td', {}, c && fin(c.radius_earth) ? c.radius_earth.toFixed(1) : '—'),
          h('td', c ? { style: 'text-align:left', title: `${c.min_delta_hill != null ? `nearest planet ${c.min_delta_hill} Hill radii away` : ''}${c.integration_ok === false ? '; close encounter in the integration' : c.megno != null ? `; MEGNO ${c.megno.toFixed(1)}` : ''}` } : {}, c ? `${c.stable === true ? 'yes' : c.stable === false ? 'no' : 'not excluded'}${c.integration_ok === false ? ' (close encounter)' : c.megno != null ? ` (MEGNO ${c.megno.toFixed(1)})` : ''}` : '—'), h('td', {}, c ? c.k_ms.toFixed(1) : '—')); })))))] : []),
      h('p', { class: 'hint', style: 'margin-top:6px' }, `“SNR −1” is the SNR without the dip's strongest transit. ${net ? '“Network”: the period as the alias network reads it (P: this period; 2P, 3P, P/2, P/3: the true period in units of this one) with its probability, and the event network\'s median score of the single transits (0 to 1; at these depths one transit is inside the noise, so low scores are expected and say little; for a dip made of two single events a high score says little too: pairs of events in inverted light curves, which are noise, score as high). ' : ''}“Could it stay?”: the catalogue's planets with a planet added at that period on a circular orbit, its mass from its radius (${D && D.stability ? 'Hill and AMD criteria, then an integration with the chaos indicator MEGNO: about 2 is regular, larger is chaotic' : 'not computed'}). K is the velocity amplitude that mass would give.`),
      h('p', { class: 'hint', id: 'followLimits', style: 'margin-top:6px' }, `Depth a transit needs at SNR ${thr}${R.limits[0] && R.limits[0].depth_flag ? ` (at the flag level, SNR ${flagSnr})` : ''}: ${R.limits.map((l) => `${ppm(l.depth_7_1)}${l.depth_flag ? ` (${ppm(l.depth_flag)})` : ''} ppm at ${l.per} d`).join(', ')}.`));
  }
  if (D && D.ttv && D.ttv.length) {
    more.push(h('h3', {}, 'Do the known planets explain the timing?'));
    for (const r of D.ttv.filter((x) => x.status === 'ok')) {
      const others = D.catalogue_planets.filter((p) => p.name !== r.planet), ratio = r.measured.half_amplitude_min / r.simulated.half_amplitude_in_tess_span_min;
      more.push(h('p', { class: 'hint', id: 'followTtv' }, `An N-body integration of the catalogue's planets (${D.catalogue_planets.map((p) => `${p.letter}: ${p.per.toFixed(3)} d, ${p.mplanet} MJ, e ${p.ecc}${p.transiting ? '' : ', not transiting'}`).join('; ')}) moves the transits of ${r.planet} by ±${r.simulated.half_amplitude_in_tess_span_min.toFixed(0)} min over the span TESS covered, with periods of ${r.simulated.periods_days.slice(0, 2).map((x) => x.toFixed(0)).join(' and ')} d; the ${r.measured.n} measured times span ±${r.measured.half_amplitude_min.toFixed(0)} min. ` +
        (ratio > 0.4 && ratio < 2.5 ? `${others.map((p) => p.name).join(' and ')} therefore account${others.length === 1 ? 's' : ''} for variations of this size: no further planet is needed to explain them.` : 'The sizes differ by more than a factor 2.5: the catalogue\'s planets do not obviously account for them.') +
        ` Amplitudes are compared, not phases (the published elements are years old)${r.measured.period_days ? `; the ${r.measured.period_days.toFixed(0)} d of the periodogram above comes from ${r.measured.n} times in a few seasons and may be an alias of the longer cycle` : ''}.` +
        (r.grid ? ` A companion fitted to the times alone (circular, coplanar, outside; ${r.grid.cells} trial masses and periods) lowers χ² from ${r.grid.chi2_linear.toFixed(0)} to ${r.grid.best.chi2.toFixed(0)} at ${r.grid.best.period_days} d and ${r.grid.best.mass_mjup} MJ, not at ${r.grid.catalogue_companions.map((q) => `${q.name} (${q.period.toFixed(1)} d, ${q.mass} MJ)`).join(' or ')}: ${r.measured.n} times in a few seasons do not identify the companion on their own, and velocities or more transits are needed.` : '')));
    }
  }
  if (D && D.stability) more.push(h('p', { class: 'hint' }, `The catalogued system: ${D.stability.known.findings[0] || (D.stability.known.stable ? 'stable' : 'not shown stable')}`));
  if (D && D.rv) {
    const V = D.rv, ks = ((D.stability && D.stability.candidates) || []).map((c) => c.k_ms).filter(fin), kLo = Math.min(...ks), kHi = Math.max(...ks), errOf = (s) => (s.median_error >= 100 ? (s.median_error / 1000).toFixed(1) + ' km/s' : num(s.median_error, 1) + ' m/s');
    const best = V.sets.length ? Math.min(...V.sets.map((s) => s.median_error)) : NaN, amps = V.published_amplitudes || [];
    more.push(h('h3', {}, 'Radial velocities in the archives'),
      V.sets.length ? table(V.sets.map((s) => [s.instrument, `${s.unique} velocities over ${num(s.span_days, 0)} d`, `median error ${errOf(s)}`, s.reference ? String(s.reference).split(' (')[0] : '']), 'followRv') : h('p', { class: 'hint' }, 'None of the archives searched holds velocities of this star.'),
      h('p', { class: 'hint', id: 'followRvNote', style: 'margin-top:6px' }, `${V.sources.length} archives searched on ${String(V.retrieved).slice(0, 10)}. ` +
        (amps.length && fin(best) ? (best < 0.5 * Math.min(...amps.map((p) => p.k_ms)) ? `Errors of ${errOf({ median_error: best })} are enough for ${amps.map((p) => `${p.name} (K ${p.k_ms} m/s)`).join(' and ')}: these velocities can go into a fit with the transit times. ` : `The catalogue quotes velocity amplitudes for ${amps.map((p) => `${p.name} (${p.k_ms} m/s)`).join(' and ')}, which the velocities found here are too coarse to show. `) : '') +
        (ks.length ? `A planet at one of the periods above would move the star by ${kLo.toFixed(0)} to ${kHi.toFixed(0)} m/s for the masses assumed${fin(best) ? `, ${best > 2 * kHi ? 'well below' : 'near'} the ${errOf({ median_error: best })} of the best velocities found: ${best > 2 * kHi ? 'they cannot weigh it' : 'they could constrain it'}` : ''}.` : '')));
  }
  more.push(h('h3', {}, 'What a confirmation needs'), h('ul', { class: 'hint', style: 'margin:0 0 0 18px;padding:0' },
    h('li', {}, 'A period that predicts: transits seen at three or more predicted times in data not used to find it (a new TESS sector, or ground-based photometry at the depth above).'),
    h('li', {}, 'A mass: velocities precise enough for the amplitude K above, over several orbits, or timing variations it causes in a neighbour.'),
    h('li', {}, 'An orbit that can last beside the known planets (the column “Could it stay?”).')));
  if (more.length) kids.push(h('details', { id: 'followMore', style: 'margin-top:10px' }, h('summary', {}, 'Details: every dip, the dynamics, archive velocities, what a confirmation needs'), more));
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
async function showTransit(P, t, r, box, k) {
  box.replaceChildren(h('p', { class: 'hint', role: 'status' }, 'Loading this planet\'s transit windows…'));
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
  const R = S.search; if (!R) return h('div', { class: 'card', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, 'Search for other signals'), h('p', { class: 'hint' }, 'The whole light curve has not been searched yet.'));
  const sp = R.spectrum, unknown = new Set(R.new);
  const clean = sp.snr_clean && sp.clean_method ? sp.snr_clean : null;
  const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; spectrumPanel(ctx, W, H, th, { periods: sp.periods, snr: sp.snr, clean, label: 'as searched', marks: R.found.map((p, i) => ({ x: p.per, color: unknown.has(i) ? th.warn : th.ok })), title }); };
  const resNote = S.followup && S.followup.residual ? ' The periodogram with the known planets subtracted is under Follow-up.' : '';
  const what = (p, i) => (p.match ? `${p.match.name}${p.match.ratio && p.match.ratio !== '1' ? ` (${p.match.ratio})` : ''}` : 'not in the catalogues');
  return h('div', { class: 'card', id: 'searchCard', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, 'Search for other signals'),
    h('p', { class: 'hint' }, `${R.sectors.length} TESS sector${R.sectors.length > 1 ? 's' : ''}, ${R.points.toLocaleString()} points over ${num(R.span, 0)} d, searched for periodic transits with every signal found taken out before the next. The figure shows the periodogram as searched and, in green, the same without the aliases of the signals found${clean ? (sp.clean_method === 'residual' ? ' (the spectrum of the light curve once their transits are taken out)' : ' (their harmonics replaced by the level beside them)') : ': not stored for this star'}; dashed lines mark the signals. ${R.new.length ? `${R.new.length} signal${R.new.length > 1 ? 's are' : ' is'} not matched to a known planet or candidate: unvetted, and often the residue of a known planet whose transits do not keep a period.` : 'Every signal found is a known planet or candidate.'}${trainsNote(sp)}${resNote}`),
    h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'searchTable' },
      h('thead', {}, h('tr', {}, ['Period (d)', 'Depth (ppm)', 'Duration (h)', 'SNR', 'Transits', 'Rules say', 'Is'].map((x) => h('th', {}, x)))),
      h('tbody', {}, R.found.map((p, i) => h('tr', {}, h('td', {}, p.per.toFixed(5)), h('td', {}, `${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)}`), h('td', {}, (p.dur * 24).toFixed(2)), h('td', {}, p.snr.toFixed(1)), h('td', {}, String(p.transits)), h('td', {}, p.verdict), h('td', {}, unknown.has(i) ? h('b', {}, what(p, i)) : what(p, i)))))))),
    h('div', { style: 'margin-top:10px' }, figure('cvSearch', `Transit-search periodogram of ${S.host}, as observed`, `${stem(S.host)}_search`, `${S.host}: transit-search periodogram (ESL survey, ${R.sectors.length} TESS sectors)`, render, () => 'period_days,snr,sde,snr_without_aliases\n' + sp.periods.map((x, i) => `${x},${sp.snr[i]},${sp.sde[i]},${clean ? clean[i] : ''}`).join('\n') + '\n')));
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
      run: async ({ name }) => { await V.ready; const e = ((V.index && V.index.systems) || []).find((x) => norm(x.host) === norm(name) || x.planets.some((p) => norm(p) === norm(name)) || String(x.tic) === String(name).replace(/^TIC\s*/i, '')); if (!e) { const S = await fromArchive(name); if (!S) throw new Error(`the survey has no results for "${name}" (survey_systems lists the systems on the site; the data repository has no entry either)`); return { navigate: { page: 'survey', params: { system: S.host || `TIC ${S.tic}` } }, opening: S.host, note: 'from the data repository: compiled by the batch, not looked at by hand' }; } return { navigate: { page: 'survey', params: { system: e.host } }, opening: e.host }; } },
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
  V.system = S; V.draw = []; document.title = `${S.host} · Survey · Exoplanet Science Lab`;
  const head = surveyHeading(S, open), h1 = document.querySelector('#survey h1'); if (h1) h1.textContent = head;
  if (V.orbit) V.orbit.stop();
  $('app').replaceChildren(...[h('p', { class: 'hint', style: 'margin:0 0 10px' }, h('a', { href: `${ROOT}survey/` }, '← All systems'), `  ·  ESL survey  ·  TIC ${S.tic}  ·  built ${S.built} (${S.version})`),
    S.unreviewed ? h('p', { class: 'note', id: 'unreviewed', role: 'status' }, 'Read from the data repository: compiled by the survey batch and not yet looked at by hand. Flags are candidates, not detections.') : null,
    orbitCard(S), reportBar(S), starCard(S), ...S.planets.map((P, k) => planetCard(S, P, k)), searchCard(S), followCard(S)].filter(Boolean));
  redraw();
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
    if (!want) return showList(V.index);
    const e = entryOf(V.index, want);
    if (!e) { const S = await fromArchive(want); if (!S) return showList(V.index, want); showSystem(S, want); }
    else showSystem(await siteJson(`${ROOT}survey/systems/${e.tic}.json`, `The survey's results for ${e.host}`), want);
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
  const med = (q) => (q && Number.isFinite(q.median) ? q.median : NaN);
  const fitted = S.planets.filter((P) => P.fit && P.fit.parameters && P.fit.parameters.ars), left = S.planets.filter((P) => !fitted.includes(P));
  if (!fitted.length) return null;
  const pars = (P) => P.fit.parameters, f0 = pars(fitted[0]);
  const teff = med(S.star && S.star.parameters && S.star.parameters.teff), rstar = med(f0.rstar);
  const box = h('div', { class: 'oc-box' });
  const card = h('div', { class: 'card', id: 'orbit', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, fitted.length > 1 ? 'The system' : 'The orbit'), box,
    h('p', { class: 'hint' }, `To scale from our fit of the TESS transits: ${fitted.map((P) => `${P.name} (P = ${med(pars(P).per).toFixed(4)} d, a/R★ = ${med(pars(P).ars).toFixed(2)}, Rp/R★ = ${med(pars(P).rprs).toFixed(4)}, i = ${med(pars(P).inc).toFixed(2)}°)`).join('; ')}`
      + `${Number.isFinite(teff) ? `; the star at ${Math.round(teff)} K from its magnitudes` : ''}.${fitted.some((P) => P.fit.ecc > 0) ? ` Eccentricity and ω as the fit held them (${fitted.map((P) => `e = ${(+P.fit.ecc || 0).toFixed(3)}, ω = ${Math.round(+P.fit.omega || 0)}°`).join('; ')}).` : ' Circular orbits, as fitted.'}${left.length ? ` Not drawn, without a fit of their own: ${left.map((P) => P.name).join(', ')}.` : ''} Drag to turn, scroll or pinch to zoom; "From Earth" is the view along our line of sight.`));
  requestAnimationFrame(() => { V.orbit = mountOrbitView(box, { name: S.host, teff, rstar, planets: fitted.map((P) => ({ name: P.name, per: med(pars(P).per), tmid: med(pars(P).t0), ars: med(pars(P).ars), rprs: med(pars(P).rprs), inc: med(pars(P).inc), ecc: +P.fit.ecc || 0, omega: +P.fit.omega || 0 })) }); });
  return card;
}
