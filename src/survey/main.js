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
import { fetchTessProduct } from '../core/tessproducts.js';
import { transitModel } from '../core/transit.js';
import { surveyEphemeris, planningEntry } from '../core/survey.js';
import { toTransitParams } from '../core/model.js';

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
const num = (v, d = 2) => (fin(v) ? v.toFixed(d) : '—');
const table = (rows, id) => h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id }, h('tbody', {}, rows.filter(Boolean).map(([k, v, note]) => h('tr', {}, h('th', { scope: 'row', style: 'text-align:left;font-weight:500' }, k), h('td', {}, v), h('td', { class: 'hint' }, note || '')))))));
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
    kids.push(h('h3', {}, 'All transits in one fit'), h('p', { class: 'hint' }, `${f.windows} transits, ${f.points.toLocaleString()} points${f.shifted ? '; the measured timing variations were taken out of the windows first' : ''}. a/R★ is not fitted: it follows from Kepler's law with the star's mass (${f.star.mstar[0]} ± ${f.star.mstar[1]} M☉) and radius (${f.star.rstar[0]} ± ${f.star.rstar[1]} R☉; ${f.star.from}).${f.converged ? '' : ' The sampler did not converge: the uncertainties are approximate.'}`),
      table([
        ['Rp/R★', pm(p.rprs)], ['Transit depth', pm(p.depth_ppm, ' ppm'), '(Rp/R★)²'], ['Inclination', pm(p.inc, '°')], ['Impact parameter', pm(p.b)], ['a/R★', pm(p.ars), 'from Kepler\'s law'], ['Duration T14', pm(p.t14_h, ' h')],
        ['Period', pm(p.per, ' d')], ['Mid-transit T0', pm(p.t0, ' BJD_TDB')], ['Limb darkening u1, u2', `${pm(p.ld0)}, ${pm(p.ld1)}`, `prior ${f.priors.ld.u.map((x) => x.toFixed(2)).join(', ')} ± ${f.priors.ld.sigma}`], ['Stellar density', pm(p.rho_star, ' g cm⁻³'), 'from the mass and radius, weighed against the duration'],
      ], `fitTable${k}`), (f.warnings || []).length ? h('p', { class: 'hint' }, f.warnings.join(' ')) : null);
  }
  if (t && t.status === 'ok') {
    const e = t.ephemeris, q = t.quadratic, pr = t.periodic, oc = t.oc;
    kids.push(h('h3', {}, 'Transit times'), h('p', { class: 'hint' }, `${t.n} transits in ${t.sectors} sector${t.sectors > 1 ? 's' : ''} over ${num(t.span_days, 0)} d, each timed on its own with the transit's shape held fixed.`),
      table([
        ['Period', `${e.per.toFixed(Math.max(5, Math.min(9, 1 - Math.floor(Math.log10(e.per_err)))))} ± ${e.per_err.toExponential(1)} d`, t.catalogue && fin(t.catalogue.d_per_sigma) ? `${Math.abs(t.catalogue.d_per_sigma).toFixed(1)}σ from the catalogue's` : ''],
        ['T0', `${e.t0.toFixed(5)} ± ${e.t0_err.toFixed(5)} BJD_TDB`, 'at the weighted mean epoch'],
        ['χ² per degree of freedom', num(e.chi2r, 2), e.scaled ? 'above 1: the ephemeris errors are scaled by its square root' : ''],
        ['Scatter of O−C', `${num(t.rms_min, 2)} min`, `median error ${num(t.median_err_min, 2)} min`],
        q && ['Change of period', `${num(q.dPdt_ms_yr, 1)} ± ${num(q.err_ms_yr, 1)} ms/yr`, `ΔBIC ${num(q.d_bic, 1)} against a constant period`],
        pr && ['Strongest period in O−C', `${num(pr.period_days, 1)} d, ${num(pr.amp_min, 2)} ± ${num(pr.amp_err_min, 2)} min`, `false-alarm probability ${pr.fap < 1e-3 ? pr.fap.toExponential(0) : num(pr.fap, 3)}${pr.alias_risk ? '; near the spacing of the sectors: may be an alias' : ''}`],
      ], `timeTable${k}`));
    const x = oc.map((r) => r.t - 2457000), sel = { i: -1 };
    const panel = (th, title) => ({ x, series: [{ y: oc.map(() => 0), color: th.text, kind: 'line', size: 1, label: 'linear ephemeris' }, { y: oc.map((r) => r.oc_min), err: oc.map((r) => r.err_min), color: th.model, kind: 'dots', size: 2.6, label: 'TESS transits' },
      ...(sel.i >= 0 && !title ? [{ y: oc.map((r, i) => (i === sel.i ? r.oc_min : NaN)), color: th.star, kind: 'dots', size: 4.5 }] : [])], xLabel: axisLabel('Time (BJD_TDB − 2457000)'), yLabel: axisLabel('O−C (min)'), title: title || '' });
    const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, panel(th, title), th); };
    const fig = figure(`cvOc${k}`, `Observed minus calculated transit times of ${P.name}. Point at a transit, or choose one in the list below, to see its photometry.`, `${stem(P.name)}_oc`, `${P.name}: transit times against the linear ephemeris (ESL survey, TESS)`, render, () => 'epoch,bjd_tdb,oc_min,err_min,sector\n' + oc.map((r) => [r.epoch, r.t, r.oc_min, r.err_min, r.sector].join(',')).join('\n') + '\n');
    const cv = fig[0], box = h('div', { id: `lc${k}`, style: 'margin-top:8px' });
    const pick = h('select', { id: `pick${k}`, 'aria-label': `A transit of ${P.name}, to see its photometry`, onchange: (ev) => choose(+ev.target.value) }, h('option', { value: -1 }, 'Choose a transit…'), oc.map((r, i) => h('option', { value: i }, `epoch ${r.epoch}, sector ${r.sector}: O−C ${r.oc_min >= 0 ? '+' : '−'}${Math.abs(r.oc_min).toFixed(1)} ± ${r.err_min.toFixed(1)} min`)));
    const choose = (i) => { if (i === sel.i) return; sel.i = i; pick.value = String(i); redraw(); if (i >= 0) showTransit(P, t, oc[i], box, k); else box.replaceChildren(); };
    const nearest = (ev) => { const b = cv.getBoundingClientRect(), S = panelScales(b.width, b.height, panel(PHOT_THEME, null)), px = ev.clientX - b.left, py = ev.clientY - b.top; let best = -1, d = 18 * 18; oc.forEach((r, i) => { const q = (S.X(x[i]) - px) ** 2 + (S.Y(r.oc_min) - py) ** 2; if (q < d) { d = q; best = i; } }); return best; };
    cv.style.cursor = 'crosshair'; cv.style.touchAction = 'manipulation';
    cv.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') { const i = nearest(ev); if (i >= 0) choose(i); } });
    cv.addEventListener('click', (ev) => { const i = nearest(ev); if (i >= 0) choose(i); });
    kids.push(h('div', { style: 'margin-top:10px' }, h('p', { class: 'hint', style: 'margin:0 0 4px' }, 'Point at a transit (or tap it, or choose it in the list) to see the photometry its time was measured from.'), fig[0], h('div', { class: 'row', style: 'margin-top:6px;gap:8px;flex-wrap:wrap' }, h('label', { style: 'min-width:min(100%,280px)' }, 'Transit', pick), fig[1]), box));
  } else if (t) kids.push(h('p', { class: 'hint' }, `${t.n} transit time${t.n === 1 ? '' : 's'} kept: too few for an ephemeris of our own.`));
  if (!t && !f) kids.push(h('p', { class: 'hint' }, 'No results yet.'));
  kids.push(useLinks(P, t));
  return h('div', { class: 'card', id: `planet${k}`, style: 'padding:12px 14px;margin-top:10px' }, kids);
}

// ---- where a planet's results go next: the analyzer (timing, N-body, velocities) and the planner ------------------------
function useLinks(P, t) {
  const q = encodeURIComponent(P.name), ok = t && t.status === 'ok', plan = ok && surveyEphemeris(planningEntry(t));
  return h('div', { class: 'row uselinks', style: 'margin-top:10px;gap:8px;flex-wrap:wrap' },
    ok ? h('a', { class: 'btn', href: `${ROOT}analyze/?planet=${q}&tt=find`, title: 'Opens the analyzer on its Timing tab with the published mid-transit times, these TESS times among them; its Dynamics block integrates the system and searches for a companion that explains the timing' }, 'Timing and N-body in the analyzer') : null,
    P.candidate_of_tess ? null : h('a', { class: 'btn', href: `${ROOT}analyze/?planet=${q}&rv=find`, title: 'Opens the analyzer and searches the public archives for radial velocities of the star' }, 'Search for radial velocities'),
    h('a', { class: 'btn', href: `${ROOT}plan/?planet=${q}${plan ? '&eph=survey' : ''}`, title: plan ? `The planner with this ephemeris${plan.ttvErr > 0 ? `; ${(plan.ttvErr * 1440).toFixed(0)} min is added to the uncertainty of each predicted time for the timing variations` : ''}` : 'The planner (the survey has no ephemeris that holds a period: the published one is used)' }, plan ? 'Plan transits with this ephemeris' : 'Plan transits'));
}

// ---- follow-up: the search with the known planets taken out, the dynamics, the velocities in the archives -----------------
// tools/survey/residual.mjs and dynamics.mjs. Everything here is below the level of a detection unless it says otherwise.
function followCard(S) {
  const F = S.followup; if (!F) return null;
  const R = F.residual, D = F.dynamics, kids = [h('h2', { style: 'margin-top:0' }, 'Follow-up: is there another planet?')];
  const stab = new Map(((D && D.stability && D.stability.candidates) || []).map((c) => [c.per.toFixed(4), c]));
  if (R) {
    const thr = 7.1, above = R.peaks.filter((p) => p.snr >= thr && p.sde >= 7), sp = R.spectrum;
    kids.push(h('h3', {}, 'Search with the known transits removed'),
      h('p', { class: above.length ? 'note' : 'hint', id: 'followSummary' }, `${R.masked.map((m) => `${m.name} was cut out at its ${m.measured_times} measured transit times (they depart up to ${m.largest_departure_min.toFixed(0)} min from the catalogue's ephemeris, so a mask at a constant period would leave pieces of its transits)`).join('; ')}. The remaining ${R.points.toLocaleString()} points of ${R.sectors.length} TESS sectors were searched from ${R.pmin} to ${R.pmax} d. ` +
        (above.length ? `${above.length} signal${above.length > 1 ? 's reach' : ' reaches'} the search's threshold (SNR ${thr} and SDE 7): candidates to vet, not planets.` : `No signal reaches the search's threshold (SNR ${thr} and SDE 7). The strongest dips are listed so that they can be checked against new data, not as candidates: at this level a light curve of this length gives several by chance.`)),
      h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'followTable', style: 'white-space:nowrap' },
        h('thead', {}, h('tr', {}, ['Period (d)', 'Depth (ppm)', 'Duration (h)', 'SNR', 'SDE', 'Transits', 'Per season (σ)', 'Radius (R⊕)', 'Could it stay?', 'K (m/s)'].map((x) => h('th', {}, x)))),
        h('tbody', {}, R.peaks.map((p) => { const c = stab.get(p.per.toFixed(4)); return h('tr', {}, h('td', {}, p.per.toFixed(4)), h('td', {}, `${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)}`), h('td', {}, (p.dur * 24).toFixed(2)), h('td', {}, p.snr.toFixed(1)), h('td', {}, p.sde.toFixed(1)), h('td', {}, String(p.transits)),
          h('td', {}, (p.seasons || []).map((q) => (q.depth / q.err).toFixed(1)).join(', ')), h('td', {}, c ? c.radius_earth.toFixed(1) : '—'),
          h('td', {}, c ? `${c.stable === true ? 'yes' : c.stable === false ? 'no' : 'not excluded'}${c.min_delta_hill != null ? ` (${c.min_delta_hill} Hill radii${c.integration_ok === false ? ', close encounter' : c.megno != null ? `, MEGNO ${c.megno.toFixed(1)}` : ''})` : ''}` : '—'), h('td', {}, c ? c.k_ms.toFixed(1) : '—')); }))))),
      h('p', { class: 'hint', style: 'margin-top:6px' }, `“Could it stay?”: the catalogue's planets with a planet added at that period on a circular orbit, its mass from its radius (${D && D.stability ? 'Hill and AMD criteria, then an integration with the chaos indicator MEGNO: about 2 is regular, larger is chaotic' : 'not computed'}). K is the velocity amplitude that mass would give. ` +
        `A transit of this depth would be detected at SNR ${thr} down to ${R.limits.map((l) => `${(l.depth_7_1 * 1e6).toFixed(0)} ppm at ${l.per} d`).join(', ')}.`));
    if (sp) {
      const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, { x: sp.periods, xLog: true, series: [{ y: sp.snr, color: th.data, kind: 'line', size: 1, label: 'known transits removed' }, { y: sp.periods.map(() => thr), color: th.warn, kind: 'line', size: 1, label: `threshold (SNR ${thr})` }], marks: R.masked.map((m) => ({ x: m.period, color: th.ok })), xLabel: axisLabel('Period (d)'), yLabel: 'SNR', title: title || '' }, th); };
      kids.push(h('div', { style: 'margin-top:10px' }, figure('cvFollow', `Transit-search periodogram of ${S.host} with the known planets' transits removed`, `${stem(S.host)}_residual_search`, `${S.host}: periodogram with the known transits removed (ESL survey)`, render, () => 'period_days,snr,sde\n' + sp.periods.map((x, i) => `${x},${sp.snr[i]},${sp.sde[i]}`).join('\n') + '\n', 240)));
    }
  }
  if (D && D.ttv && D.ttv.length) {
    kids.push(h('h3', {}, 'Do the known planets explain the timing?'));
    for (const r of D.ttv.filter((x) => x.status === 'ok')) {
      const others = D.catalogue_planets.filter((p) => p.name !== r.planet), ratio = r.measured.half_amplitude_min / r.simulated.half_amplitude_in_tess_span_min;
      kids.push(h('p', { class: 'hint', id: 'followTtv' }, `An N-body integration of the catalogue's planets (${D.catalogue_planets.map((p) => `${p.letter}: ${p.per.toFixed(3)} d, ${p.mplanet} MJ, e ${p.ecc}${p.transiting ? '' : ', not transiting'}`).join('; ')}) moves the transits of ${r.planet} by ±${r.simulated.half_amplitude_in_tess_span_min.toFixed(0)} min over the span TESS covered, with periods of ${r.simulated.periods_days.slice(0, 2).map((x) => x.toFixed(0)).join(' and ')} d; the ${r.measured.n} measured times span ±${r.measured.half_amplitude_min.toFixed(0)} min. ` +
        (ratio > 0.4 && ratio < 2.5 ? `${others.map((p) => p.name).join(' and ')} therefore account${others.length === 1 ? 's' : ''} for variations of this size: no further planet is needed to explain them.` : 'The sizes differ by more than a factor 2.5: the catalogue\'s planets do not obviously account for them.') +
        ` Amplitudes are compared, not phases (the published elements are years old)${r.measured.period_days ? `; the ${r.measured.period_days.toFixed(0)} d of the periodogram above comes from ${r.measured.n} times in a few seasons and may be an alias of the longer cycle` : ''}.` +
        (r.grid ? ` A companion fitted to the times alone (circular, coplanar, outside; ${r.grid.cells} trial masses and periods) lowers χ² from ${r.grid.chi2_linear.toFixed(0)} to ${r.grid.best.chi2.toFixed(0)} at ${r.grid.best.period_days} d and ${r.grid.best.mass_mjup} MJ, not at ${r.grid.catalogue_companions.map((q) => `${q.name} (${q.period.toFixed(1)} d, ${q.mass} MJ)`).join(' or ')}: ${r.measured.n} times in a few seasons do not identify the companion on their own, and velocities or more transits are needed.` : '')));
    }
  }
  if (D && D.stability) kids.push(h('p', { class: 'hint' }, `The catalogued system: ${D.stability.known.findings[0] || (D.stability.known.stable ? 'stable' : 'not shown stable')}`));
  if (D && D.rv) {
    const V = D.rv, ks = ((D.stability && D.stability.candidates) || []).map((c) => c.k_ms).filter(fin), kLo = Math.min(...ks), kHi = Math.max(...ks), errOf = (s) => (s.median_error >= 100 ? (s.median_error / 1000).toFixed(1) + ' km/s' : num(s.median_error, 1) + ' m/s');
    const best = V.sets.length ? Math.min(...V.sets.map((s) => s.median_error)) : NaN, amps = V.published_amplitudes || [];
    kids.push(h('h3', {}, 'Radial velocities in the archives'),
      V.sets.length ? table(V.sets.map((s) => [s.instrument, `${s.unique} velocities over ${num(s.span_days, 0)} d`, `median error ${errOf(s)}`, s.reference ? String(s.reference).split(' (')[0] : '']), 'followRv') : h('p', { class: 'hint' }, 'None of the archives searched holds velocities of this star.'),
      h('p', { class: 'hint', id: 'followRvNote', style: 'margin-top:6px' }, `${V.sources.length} archives searched on ${String(V.retrieved).slice(0, 10)}. ` +
        (amps.length && fin(best) ? (best < 0.5 * Math.min(...amps.map((p) => p.k_ms)) ? `Errors of ${errOf({ median_error: best })} are enough for ${amps.map((p) => `${p.name} (K ${p.k_ms} m/s)`).join(' and ')}: these velocities can go into a fit with the transit times. ` : `The catalogue quotes velocity amplitudes for ${amps.map((p) => `${p.name} (${p.k_ms} m/s)`).join(' and ')}, which the velocities found here are too coarse to show. `) : '') +
        (ks.length ? `A planet at one of the periods above would move the star by ${kLo.toFixed(0)} to ${kHi.toFixed(0)} m/s for the masses assumed${fin(best) ? `, ${best > 2 * kHi ? 'well below' : 'near'} the ${errOf({ median_error: best })} of the best velocities found: ${best > 2 * kHi ? 'they cannot weigh it' : 'they could constrain it'}` : ''}.` : '')));
  }
  kids.push(h('h3', {}, 'What a confirmation needs'), h('ul', { class: 'hint', style: 'margin:0 0 0 18px;padding:0' },
    h('li', {}, 'A period that predicts: transits seen at three or more predicted times in data not used to find it (a new TESS sector, or ground-based photometry at the depth above).'),
    h('li', {}, 'A mass: velocities precise enough for the amplitude K above, over several orbits, or timing variations it causes in a neighbour.'),
    h('li', {}, 'An orbit that can last beside the known planets (the column “Could it stay?”).')));
  return h('div', { class: 'card', id: 'followCard', style: 'padding:12px 14px;margin-top:10px' }, kids);
}

// ---- one transit's photometry, under the O-C figure ----------------------------------------------------------------------
// The windows are the timing survey's products in the data repository (tess/products/), fetched once per planet when
// a transit is first pointed at. The model is the product's transit shape at the measured mid-time, with the window's
// own level and slope (as in the measurement); the dashed lines are the measured time and the linear ephemeris'.
const productOf = (name) => { if (!V.products.has(name)) V.products.set(name, fetchTessProduct(name, (url, as) => fetchOr(url, { what: 'the ESL data repository (GitHub)', as: as === 'json' ? 'json' : 'arrayBuffer', timeout: 60000 })).then((g) => (g ? g.product : null))); return V.products.get(name); };
/** What the figure of one transit shows: hours from the measured mid-time, flux, errors, the model. Exported for tests. */
export function transitWindow(product, row) {
  const w = product.windows.find((q) => q.epoch === row.epoch && q.sector === row.sector) || product.windows.find((q) => q.epoch === row.epoch), tr = product.times.find((q) => q.epoch === row.epoch && (!w || q.sector === w.sector));
  if (!w || !tr) return null;
  const n = w.t.length, tc = tr.bjd_tdb - 2457000, sh = product.shape, m = new Float64Array(n);
  transitModel(Float64Array.from(w.t), toTransitParams({ ...sh, tmid: tc }, 'quadratic'), m, tr.exptime_s > 600 ? { exptime: tr.exptime_s / 86400, supersample: 7 } : undefined);
  // the window's level and slope, by least squares of the flux on the model and the model times a ramp
  const mid = 0.5 * (w.t[0] + w.t[n - 1]), half = Math.max(1e-6, 0.5 * (w.t[n - 1] - w.t[0])); let a = 0, b = 0, c = 0, u = 0, v = 0;
  for (let i = 0; i < n; i++) { const x = (w.t[i] - mid) / half, p = m[i], q = m[i] * x; a += p * p; b += p * q; c += q * q; u += p * w.f[i]; v += q * w.f[i]; }
  const det = a * c - b * b, k0 = det > 0 ? (u * c - v * b) / det : 1, k1 = det > 0 ? (a * v - b * u) / det : 0, model = Array.from(m, (p, i) => p * (k0 + k1 * ((w.t[i] - mid) / half)));
  let ss = 0; for (let i = 0; i < n; i++) ss += (w.f[i] - model[i]) ** 2;
  return { hours: Array.from(w.t, (x) => 24 * (x - tc)), flux: Array.from(w.f), err: Array.from(w.e), model, rms_ppm: 1e6 * Math.sqrt(ss / Math.max(1, n - 2)), row: tr, sector: w.sector, depth_ppm: 1e6 * (1 - Math.min(...m)) };   // of the model (a grazing transit is shallower than (Rp/R★)²)
}
async function showTransit(P, t, r, box, k) {
  box.replaceChildren(h('p', { class: 'hint', role: 'status' }, 'Loading this planet\'s transit windows…'));
  let prod; try { prod = await productOf(P.name); } catch (err) { box.replaceChildren(h('p', { class: 'note', role: 'alert' }, String(err.message || err))); return; }
  const W = prod && transitWindow(prod, r);
  if (!W) { box.replaceChildren(h('p', { class: 'hint' }, 'The data repository has no window for this transit.')); return; }
  const tr = W.row, pred = -r.oc_min / 60, title = `${P.name}, epoch ${r.epoch} (sector ${W.sector}, ${tr.exptime_s} s, ${tr.author}): O−C ${r.oc_min >= 0 ? '+' : '−'}${Math.abs(r.oc_min).toFixed(1)} ± ${r.err_min.toFixed(1)} min`;
  const render = (ctx, Wd, H, print, ttl) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, Wd, H, { x: W.hours, series: [{ y: W.flux, err: W.err, color: th.data, kind: 'dots', size: 1.8, label: 'TESS' }, { y: W.model, color: th.ok, kind: 'line', size: 1.6, label: 'model at the measured time' }], marks: [{ x: 0, color: th.ok }, { x: pred, color: th.warn }], xLabel: axisLabel('Time from the measured mid-transit (h)'), yLabel: 'Relative flux', title: ttl || '' }, th); };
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
  const render = (ctx, W, H, print, title) => { const th = print ? PHOT_PRINT : PHOT_THEME; renderPanel(ctx, W, H, { x: sp.periods, xLog: true, series: [{ y: sp.snr, color: th.data, kind: 'line', size: 1, label: 'as searched' }, ...(clean ? [{ y: clean, color: th.ok, kind: 'line', size: 1.3, label: 'aliases of the signals found removed' }] : [])], marks: R.found.map((p, i) => ({ x: p.per, color: unknown.has(i) ? th.warn : th.ok })), xLabel: axisLabel('Period (d)'), yLabel: 'SNR', title: title || '' }, th); };
  const what = (p, i) => (p.match ? `${p.match.name}${p.match.ratio && p.match.ratio !== '1' ? ` (${p.match.ratio})` : ''}` : 'not in the catalogues');
  return h('div', { class: 'card', id: 'searchCard', style: 'padding:12px 14px;margin-top:10px' }, h('h2', { style: 'margin-top:0' }, 'Search for other signals'),
    h('p', { class: 'hint' }, `${R.sectors.length} TESS sector${R.sectors.length > 1 ? 's' : ''}, ${R.points.toLocaleString()} points over ${num(R.span, 0)} d, searched for periodic transits with every signal found taken out before the next. The figure shows the periodogram as searched and, in green, the same without the aliases of the signals found${clean ? (sp.clean_method === 'residual' ? ' (the spectrum of the light curve once their transits are taken out)' : ' (their harmonics replaced by the level beside them)') : ': not stored for this star'}; dashed lines mark the signals. ${R.new.length ? `${R.new.length} signal${R.new.length > 1 ? 's are' : ' is'} not matched to a known planet or candidate: unvetted, and often the residue of a known planet whose transits do not keep a period.` : 'Every signal found is a known planet or candidate.'}`),
    h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'searchTable' },
      h('thead', {}, h('tr', {}, ['Period (d)', 'Depth (ppm)', 'Duration (h)', 'SNR', 'Transits', 'Rules say', 'Is'].map((x) => h('th', {}, x)))),
      h('tbody', {}, R.found.map((p, i) => h('tr', {}, h('td', {}, p.per.toFixed(5)), h('td', {}, `${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)}`), h('td', {}, (p.dur * 24).toFixed(2)), h('td', {}, p.snr.toFixed(1)), h('td', {}, String(p.transits)), h('td', {}, p.verdict), h('td', {}, unknown.has(i) ? h('b', {}, what(p, i)) : what(p, i)))))))),
    h('div', { style: 'margin-top:10px' }, figure('cvSearch', `Transit-search periodogram of ${S.host}`, `${stem(S.host)}_search`, `${S.host}: transit-search periodogram (ESL survey, ${R.sectors.length} TESS sectors)`, render, () => 'period_days,snr,sde,snr_without_aliases\n' + sp.periods.map((x, i) => `${x},${sp.snr[i]},${sp.sde[i]},${clean ? clean[i] : ''}`).join('\n') + '\n', 260)));
}

// ---- pages --------------------------------------------------------------------------------------------------------------
function showSystem(S) {
  V.system = S; V.draw = []; document.title = `${S.host} · Survey · Exoplanet Science Lab`;
  $('app').replaceChildren(h('p', { class: 'hint', style: 'margin:0 0 10px' }, h('a', { href: './' }, '← All systems'), `  ·  TIC ${S.tic}  ·  built ${S.built} (${S.version})`),
    starCard(S), ...S.planets.map((P, k) => planetCard(S, P, k)), searchCard(S), followCard(S));
  redraw();
}
function showList(I, missing = null) {
  V.draw = [];
  const rows = I.systems;
  $('app').replaceChildren(h('div', { class: 'card', style: 'padding:12px 14px' }, h('h2', { style: 'margin-top:0' }, 'Systems'),
    missing ? h('p', { class: 'note', id: 'missing', role: 'status' }, `The survey has no results for "${missing}" yet.`) : null,
    h('p', { class: 'hint' }, `${rows.length} system${rows.length === 1 ? '' : 's'}, built ${I.built} (${I.version}). A first set: the stages run on every TESS product, and the pages are filled as the batches finish.`),
    h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'systems' },
      h('thead', {}, h('tr', {}, ['Star', 'Planets and candidates', 'Transit times', 'Global fits', 'Teff (K)', 'R★ (R☉)', 'Timing flags', 'Unmatched signals'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((s) => h('tr', {}, h('td', {}, h('a', { href: `?system=${encodeURIComponent(s.host || s.tic)}` }, s.host || `TIC ${s.tic}`)), h('td', {}, s.planets.join(', ')), h('td', {}, String(s.times)), h('td', {}, String(s.fits)), h('td', {}, s.star ? String(s.star.teff) : '—'), h('td', {}, s.star && s.star.rstar ? s.star.rstar.toFixed(3) : '—'), h('td', {}, s.flags.join('; ') || '—'), h('td', {}, s.searched ? String(s.unknown_signals) : 'not searched')))))))));
}
const redraw = () => { for (const d of V.draw) d(); };
let resized = 0; addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(redraw, 150); });

async function start() {
  const want = new URLSearchParams(location.search).get('system');
  try {
    V.index = await siteJson(`${ROOT}survey/index.json`, 'The survey\'s list of systems');
    if (!V.index || !V.index.systems) throw new Error('no list');
    if (!want) return showList(V.index);
    const e = V.index.systems.find((s) => String(s.tic) === want.replace(/^TIC\s*/i, '') || norm(s.host) === norm(want) || s.planets.some((p) => norm(p) === norm(want)));
    if (!e) return showList(V.index, want);
    showSystem(await siteJson(`${ROOT}survey/systems/${e.tic}.json`, `The survey's results for ${e.host}`));
  } catch (err) { $('app').replaceChildren(h('p', { class: 'note', role: 'alert' }, `The survey's results could not be loaded (${err.message || err}).`)); }
}
V.ready = start();
