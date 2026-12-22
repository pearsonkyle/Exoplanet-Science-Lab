// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Timing tab: a list of mid-transit times, a linear or quadratic ephemeris fitted to it,
// the O-C diagram, and predicted future transits. The science is in core/ephemeris.js.
//
// buildTimingTab(el, app) rebuilds the pane and returns a function that redraws the plot
// (call it when the tab becomes visible). `app` is what main.js lends this module:
//   { S, h, pushUndo, flash, slug, rebuild(), applyEphemeris(fit) }

import { fitEphemeris, assignEpochs, parseTimings, MS_PER_YEAR } from '../core/ephemeris.js';
import { makeRng } from '../core/stats.js';
import { drawOC } from './ocplot.js';
import { timingPeriodogram } from '../core/periodogram.js';
import { drawPeriodogram } from './periodogramplot.js';
import { saveFile, canvasToPNG, canvasToPDF } from './export.js';
import { readTimingIndex, timingOf, timingRows, timingSourceById } from '../core/timesources.js';
import { fetchTessProduct, tessWindows, tessWindowsCsv, TESS_DATA_REPO, productOddEven } from '../core/tessproducts.js';

/** Digits after the point that show two significant figures of the uncertainty. */
const dgFor = (e) => Math.min(10, Math.max(0, 1 - Math.floor(Math.log10(Math.max(1e-12, e)))));
const pm = (v, e) => { const d = dgFor(e); return `${v.toFixed(d)} ± ${e.toFixed(d)}`; };
const jdToUTC = (jd) => new Date((jd - 2440587.5) * 86400000).toISOString().slice(0, 16).replace('T', ' ');

/** Epochs and both fits for the current list. Returns null with fewer than two times. */
export function solveTiming(rows, per) {
  if (rows.length < 2) return null;
  const sorted = [...rows].sort((a, b) => a.t - b.t), t = sorted.map((r) => r.t), e = sorted.map((r) => r.e);
  const given = sorted.every((r) => r.epoch != null);
  const { epochs, maxFrac } = given ? { epochs: sorted.map((r) => r.epoch), maxFrac: 0 } : assignEpochs(t, per, t[0]);
  const out = { rows: sorted, epochs, t, e, given, maxFrac, lin: null, quad: null, error: null };
  try { out.lin = fitEphemeris(epochs, t, e, 1); } catch (err) { out.error = err.message; return out; }
  if (rows.length >= 4) { try { out.quad = fitEphemeris(epochs, t, e, 2); } catch { /* not enough distinct epochs */ } }
  return out;
}

/** What the plot needs: residuals against the linear ephemeris, and the chosen model's curve and band. */
function plotData(sol, order, label) {
  const { lin, quad, epochs, t, e } = sol, sel = order === 2 && quad ? quad : lin;
  const e0 = Math.min(...epochs), e1 = Math.max(...epochs), ext = Math.max(1, 0.12 * (e1 - e0)), NG = 160;
  const curve = { E: [], y: [], lo: [], hi: [] };
  for (let i = 0; i <= NG; i++) {
    const E = e0 - ext + ((e1 - e0 + 2 * ext) * i) / NG, p = sel.predict(E), y = p.t - lin.model(E);
    curve.E.push(E); curve.y.push(y); curve.lo.push(y - p.sigma); curve.hi.push(y + p.sigma);
  }
  // colour by where each time came from (instrument, network, paper), when the list says
  // (a label "group: detail" is coloured by its group: published times by catalogue and kind, not by paper)
  const grp = (r) => String(r.src || 'unlabelled').split(': ')[0], names = [...new Set(sol.rows.map(grp))], grouped = names.length > 1 && names.length <= 9;
  return { epochs, oc: t.map((v, i) => v - lin.model(epochs[i])), errs: e, curve, label, group: grouped ? sol.rows.map((r) => names.indexOf(grp(r))) : null, groups: grouped ? names : null };
}

/**
 * The O − C figure of a list of mid-transit times as data for renderOC (ocplot.js): what the Timing tab draws and saves,
 * also used for figures made outside the tab. rows: [{ t, e, epoch?, src? }], per: the period that counts the epochs,
 * order: 1 (linear) or 2 (quadratic, when there are enough times). Returns null with fewer than two times.
 */
export function timingFigure(rows, per, order, label) {
  const sol = solveTiming(rows, per); if (!sol || !sol.lin) return null;
  const o = order === 2 && sol.quad ? 2 : 1, sel = o === 2 ? sol.quad : sol.lin;
  return { ...plotData(sol, o, label), info: [`P = ${pm(sel.per, sel.err.per)} d`, ...(o === 2 ? [`dP/dt = ${pm(sel.dPdt * MS_PER_YEAR, sel.dPdtErr * MS_PER_YEAR)} ms/yr`] : [])], order: o, n: sol.t.length };
}

// The periodogram of a timing list is kept between rebuilds of the tab (it is the slow part), keyed by the list itself.
const pgCache = { key: '', value: null };
function periodogramFor(sol, order, bootstrap) {
  const key = [sol.t.length, sol.t[0], sol.t[sol.t.length - 1], sol.e.reduce((a, x) => a + x, 0), sol.epochs[sol.epochs.length - 1], order, bootstrap].join('|');
  if (pgCache.key !== key) { pgCache.key = key; try { pgCache.value = timingPeriodogram(sol.epochs, sol.t, sol.e, { order, bootstrap, seed: 1 }); } catch (err) { pgCache.value = { error: err.message }; } }
  return pgCache.value;
}

export function buildTimingTab(el, app) {
  const { S, h, pushUndo, flash, slug } = app, T0 = S.timing;
  el.innerHTML = '';
  const tRef = S.data.tRef || 0, per = app.per();
  // the list shown and fitted here: mid-transit times of the planet on show. Other planets' times and
  // mid-eclipse times stay in S.timing (the joint fit uses them) and are listed below.
  const mine = (r) => (r.planet || '') === S.pl && (r.kind || 'transit') === 'transit';
  const T = { ...T0, rows: T0.rows.filter(mine) }, others = T0.rows.filter((r) => !mine(r));
  const setRows = (rows, text) => { pushUndo(); S.timing = { ...T0, rows: [...others, ...rows.map((r) => ({ kind: 'transit', planet: S.pl, ...r }))], text: text ?? T0.text }; app.rebuild(); };
  const msg = h('p', { class: 'note', id: 'timingmsg' });
  const fail = (t) => { msg.textContent = t; msg.style.color = 'var(--bad)'; };

  // ---- the list -------------------------------------------------------------
  el.append(h('h3', {}, S.planets.length > 1 ? `Mid-transit times · ${app.label()}` : 'Mid-transit times', T.rows.length ? h('button', { class: 'chip small', title: 'Remove every time from the list', onclick: () => setRows([]) }, 'clear') : null));
  const sol = solveTiming(T.rows, per), order = T.order === 2 && sol && sol.quad ? 2 : 1, sel = sol && (order === 2 ? sol.quad : sol.lin);
  if (!T.rows.length) el.append(h('div', { class: 'empty' }, 'No times yet. Paste a list, open a file, or load the simulated example below.'));
  else {
    const tb = h('tbody');
    const list = sol ? sol.rows : T.rows, withSrc = list.some((r) => r.src);
    list.forEach((r, i) => {
      const oc = sol && sol.lin ? (r.t - sol.lin.model(sol.epochs[i])) * 1440 : null;
      const rm = h('button', { class: 'chip small', title: 'Remove this time', 'aria-label': 'Remove time ' + r.t, onclick: () => setRows(T.rows.filter((x) => x !== r)) }, '✕');
      // the source on screen (catalogue and data; the paper and any note in its title): a tooltip alone is out of reach on
      // a touch screen and for a screen reader
      // (the catalogue on one line; its data kind, "· literature", only where there is room)
      const lab = r.src ? r.src.split(': ')[0] : '—', cut = lab.indexOf(' · ');
      const src = withSrc ? h('td', { class: 'tsrc', title: r.src || '' }, cut > 0 ? [lab.slice(0, cut), h('span', { class: 'tkind' }, lab.slice(cut))] : lab) : null;
      tb.append(h('tr', { title: r.src || '' }, h('td', {}, sol ? String(sol.epochs[i]) : '—'), h('td', {}, r.t.toFixed(5)), h('td', {}, (r.e * 1440).toFixed(2)), h('td', {}, oc === null ? '—' : (oc >= 0 ? '+' : '−') + Math.abs(oc).toFixed(2)), src, h('td', {}, rm)));
    });
    // a long list scrolls in its own box (header kept), so the ephemeris and the O − C plot stay near the top of the tab
    el.append(h('div', { class: list.length > 12 ? 'tablewrap tall' : 'tablewrap', ...(list.length > 12 ? { tabindex: '0', role: 'region', 'aria-label': `${list.length} mid-transit times, scrollable` } : {}) }, h('table', { class: 'res timing' }, h('thead', { html: `<tr><th>Epoch</th><th>T mid</th><th>± min</th><th>O − C min</th>${withSrc ? '<th>Source</th>' : ''}<th></th></tr>` }), tb)));
    if (sol && !sol.given) el.append(h('p', { class: 'note', html: `Epochs are counted from the first time using the System period, P = ${per} d.` + (sol.maxFrac > 0.2 ? ` <span style="color:var(--warn)">One time sits ${sol.maxFrac.toFixed(2)} of a period away from a whole number of orbits, so the orbit count may be wrong: improve the period or give the epochs explicitly.</span>` : '') }));
  }

  // paste or load a file
  const ta = h('textarea', { placeholder: 'time, uncertainty   (or: epoch, time, uncertainty)\n2455867.9734, 0.0007\n2455893.7735, 0.0004', 'aria-label': 'Paste mid-transit times' }); ta.value = T.text || '';
  const take = (text, append, name) => {
    try {
      const p = parseTimings(text), add = p.rows.map((r) => ({ ...r, src: r.src || name }));
      // explicit epochs only survive when every row in the list has one
      const rows = append ? [...T.rows, ...add.filter((r) => !T.rows.some((x) => Math.abs(x.t - r.t) < 1e-7))] : add;
      setRows(rows, text); flash(`${add.length} time${add.length > 1 ? 's' : ''} read` + (p.skipped ? `, ${p.skipped} line${p.skipped > 1 ? 's' : ''} skipped` : ''));
    } catch (err) { fail(err.message); }
  };
  const file = h('input', { type: 'file', accept: '.csv,.txt,.dat,.tsv', hidden: true, 'aria-label': 'Mid-transit times file' });
  file.addEventListener('change', async () => { if (file.files[0]) take(await file.files[0].text(), false, file.files[0].name); file.value = ''; });
  el.append(ta, h('div', { class: 'btnrow' },
    h('button', { class: 'btn', onclick: () => take(ta.value, false, 'pasted') }, 'Load pasted (replace)'),
    h('button', { class: 'btn', onclick: () => take(ta.value, true, 'pasted') }, 'Add pasted'),
    h('button', { class: 'btn', onclick: () => file.click() }, 'Open file…'), file,
    h('button', { class: 'btn', title: 'Make a list of noisy times from the current System period and T mid, to try the tab out', onclick: () => setRows(simulated(S, tRef, per, S.values[app.tmidKey()]), '') }, 'Simulated example')), msg);
  el.append(h('p', { class: 'note' }, 'Times in days in one time system (BJD_TDB is the usual choice) with 1σ uncertainties in days. The list never leaves your computer.'));
  if (app.siteJson) el.append(publishedBlock(app, T, setRows, fail));

  // ---- the ephemeris ----------------------------------------------------------
  let redraw = () => {};
  if (sol && sol.error) el.append(h('p', { class: 'note', style: 'color:var(--bad)' }, sol.error));
  if (sol && sol.lin) {
    const pick = (o, label, dis, title) => h('button', { class: order === o ? 'on' : '', disabled: dis, title, onclick: () => { pushUndo(); S.timing = { ...T0, order: o }; app.rebuild(); } }, label);
    el.append(h('h3', {}, 'Ephemeris', h('div', { class: 'seg small' }, pick(1, 'Linear', false, 'T = T0 + P·E'), pick(2, 'Quadratic', !sol.quad, sol.quad ? 'T = T0 + P·E + ½(dP/dE)·E²: a steadily changing period' : 'Needs at least four times'))));
    const kv = [
      ['T0 at epoch 0', pm(sel.t0, sel.err.t0)], ['Period P (d)', pm(sel.per, sel.err.per)],
      ...(order === 2 ? [['dP/dt (ms/yr)', pm(sel.dPdt * MS_PER_YEAR, sel.dPdtErr * MS_PER_YEAR)], ['dP/dE (d/orbit)', `${sel.dPdE.toExponential(3)} ± ${sel.err.dPdE.toExponential(1)}`]] : []),
      ['χ² / dof', `${sel.chi2.toFixed(1)} / ${sel.dof}`], ['BIC', sel.bic.toFixed(1)],
    ];
    el.append(h('div', { class: 'kv', id: 'timingkv', html: kv.map(([k, v]) => `<div><span>${k}</span><b style="font-size:12px">${v}</b></div>`).join('') }));
    const notes = [];
    if (sol.quad) {
      const d = sol.lin.bic - sol.quad.bic, z = Math.abs(sol.quad.dPdE) / sol.quad.err.dPdE;
      notes.push(`ΔBIC (linear − quadratic) = <b>${d.toFixed(1)}</b>: ${d > 10 ? 'the changing period is strongly preferred' : d > 2 ? 'some preference for a changing period' : d > -2 ? 'the two models are not distinguished' : 'the constant period is preferred'}. The period change is ${z.toFixed(1)}σ from zero.`);
    }
    if (sel.dof > 0 && sel.chi2 / sel.dof > 2) notes.push(`χ²/dof is ${(sel.chi2 / sel.dof).toFixed(1)}: the times scatter more than their error bars allow (underestimated errors, stellar activity, or real timing variations), so the uncertainties above are too small by about ×${Math.sqrt(sel.chi2 / sel.dof).toFixed(1)}.`);
    if (sel.dof === 0) notes.push('As many parameters as times: the fit passes through every point and χ² says nothing about its quality.');
    notes.push('Weighted least squares; uncertainties come from the error bars as given, not rescaled by χ².');
    el.append(...notes.map((t) => h('p', { class: 'note', html: t })));

    const cv = h('canvas', { id: 'occanvas' }); el.append(cv);
    const label = `${app.label()} · O − C against the linear ephemeris`;
    const data = plotData(sol, order, label);
    redraw = () => drawOC(cv, data);
    requestAnimationFrame(redraw);
    const toast = h('span', { class: 'toast' }), base = slug(app.label());
    const save = async (name, make) => { try { const st = await saveFile(name, await make()); toast.textContent = st === 'saved' ? 'Saved ' + name : 'Save cancelled.'; } catch (err) { toast.textContent = 'Could not save: ' + err.message; } };
    const figure = (theme) => { const c = document.createElement('canvas'); drawOC(c, { ...data, info: [`P = ${pm(sel.per, sel.err.per)} d`, ...(order === 2 ? [`dP/dt = ${pm(sel.dPdt * MS_PER_YEAR, sel.dPdtErr * MS_PER_YEAR)} ms/yr`] : [])] }, { theme, width: 900, height: 480, scale: 3, fontScale: 1.35, title: `${app.label()} — transit timing` }); return c; };
    const csv = () => 'epoch,t_mid,sigma,o_minus_c_min,source\n' + sol.rows.map((r, i) => [sol.epochs[i], r.t, r.e, ((r.t - sol.lin.model(sol.epochs[i])) * 1440).toFixed(4), JSON.stringify(r.src || '')].join(',')).join('\n') + '\n';
    const json = () => JSON.stringify({ system: app.label(), model: order === 2 ? 'quadratic' : 'linear', n: sel.n, t0: sel.t0, t0_err: sel.err.t0, period: sel.per, period_err: sel.err.per, ...(order === 2 ? { dPdE: sel.dPdE, dPdE_err: sel.err.dPdE, dPdt_ms_per_yr: sel.dPdt * MS_PER_YEAR, dPdt_err_ms_per_yr: sel.dPdtErr * MS_PER_YEAR } : {}), chi2: sel.chi2, dof: sel.dof, bic: sel.bic, bic_linear: sol.lin.bic, bic_quadratic: sol.quad ? sol.quad.bic : null, epochs_from: sol.given ? 'file' : `counted with P = ${per} d` }, null, 2);
    el.append(h('div', { class: 'btnrow' }, h('span', { class: 'note' }, 'Save:'),
      h('button', { class: 'btn', onclick: () => save(base + '_oc.png', () => canvasToPNG(figure('light'))) }, 'PNG'),
      h('button', { class: 'btn', onclick: () => save(base + '_oc.pdf', () => canvasToPDF(figure('light'))) }, 'PDF'),
      h('button', { class: 'btn', onclick: () => save(base + '_oc_dark.png', () => canvasToPNG(figure('dark'))) }, 'PNG dark'),
      h('button', { class: 'btn', onclick: () => save(base + '_timing.csv', csv) }, 'Table CSV'),
      h('button', { class: 'btn', onclick: () => save(base + '_ephemeris.json', json) }, 'Ephemeris JSON'), toast));
    el.append(h('p', { class: 'note' }, 'Points are the times minus the linear ephemeris. The line and shaded band are the selected model and its 1σ prediction uncertainty, which grows away from the observed epochs.'));
    el.append(h('div', { class: 'btnrow' }, h('button', { class: 'btn', title: 'Set the System period, and T mid to the predicted transit nearest the loaded light curve', onclick: () => app.applyEphemeris(sel) }, 'Use this ephemeris in the model')));

    // ---- periodic signals in the residuals (another planet, a moon, apsidal precession) ----
    if (sol.t.length >= 8) {
      const boot = T0.bootstrap || 0, pg = periodogramFor(sol, order, boot);
      el.append(h('h3', {}, 'Periodic signals in the residuals'));
      if (!pg || pg.error) el.append(h('p', { class: 'note' }, 'The periodogram could not be computed: ' + ((pg && pg.error) || 'unknown error') + '.'));
      else {
        el.append(h('p', { class: 'note callout' }, pg.verdict));
        const pcv = h('canvas', { id: 'pgcanvas' }); el.append(pcv);
        const prev = redraw; redraw = () => { prev(); drawPeriodogram(pcv, { ...pg, label: `${app.label()} · periodogram of the timing residuals` }, { unit: 'days', nPeaks: 2 }); };
        requestAnimationFrame(redraw);
        const fm = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '—'), rowsM = pg.models.filter(Boolean).map((m, i) => `<tr class="${i === pg.recommended ? 'active' : ''}"><td>${m.name}${i === pg.recommended ? ' <small>recommended</small>' : ''}</td><td>${m.k}</td><td>${fm(m.chi2, 1)}</td><td>${fm(m.bic, 1)}</td><td>${m.terms && m.terms.length ? m.terms.map((t) => `${fm(t.periodDays, 2)} d · ${fm(t.amp * 1440, 2)} ± ${fm(t.ampErr * 1440, 2)} min`).join('<br>') : '—'}</td></tr>`).join('');
        el.append(h('div', { class: 'tablewrap' }, h('table', { class: 'res cmp', html: `<thead><tr><th>Model</th><th>k</th><th>χ²</th><th>BIC</th><th>Period · amplitude</th></tr></thead><tbody>${rowsM}</tbody>` })));
        const pk = pg.periodograms[0].peaks.slice(0, 3).map((p) => `${fm(p.periodDays, 2)} d (${fm(p.period, 1)} orbits), false-alarm probability ${p.fap < 1e-4 ? p.fap.toExponential(0) : fm(p.fap, 3)}${p.fapBootstrap !== undefined ? `, bootstrap ${fm(p.fapBootstrap, 3)}` : ''}`);
        el.append(h('p', { class: 'note', html: 'Strongest peaks: ' + pk.join('; ') + '.' }));
        if (pg.notes && pg.notes.length) el.append(...pg.notes.map((t) => h('p', { class: 'note' }, t)));
        const bb = h('button', { class: 'btn', title: 'Shuffle the residuals among the epochs a few hundred times to measure how often noise alone makes a peak this high. Slower, but it does not trust the error bars.', onclick: () => { bb.textContent = 'Working…'; bb.disabled = true; setTimeout(() => { pushUndo(); S.timing = { ...T0, bootstrap: boot ? 0 : 300 }; app.rebuild(); }, 30); } }, boot ? 'Use the analytic false-alarm levels' : 'Check the peaks by bootstrap (300 shuffles)');
        const toast2 = h('span', { class: 'toast' });
        const figP = (theme) => { const c = document.createElement('canvas'); drawPeriodogram(c, { ...pg, label: '' }, { theme, width: 900, height: 420, scale: 3, fontScale: 1.35, unit: 'days', nPeaks: 2, title: `${app.label()} — periodogram of timing residuals` }); return c; };
        el.append(h('div', { class: 'btnrow' }, bb, h('button', { class: 'btn', onclick: async () => { try { const st = await saveFile(slug(app.label()) + '_periodogram.png', await canvasToPNG(figP('light'))); toast2.textContent = st === 'saved' ? 'Saved' : 'Save cancelled.'; } catch (err) { toast2.textContent = 'Could not save: ' + err.message; } } }, 'Save PNG'), toast2));
        el.append(h('p', { class: 'note' }, 'Generalised Lomb–Scargle periodogram of the times minus the ' + (order === 2 ? 'quadratic' : 'linear') + ' ephemeris, searched from the shortest period the epochs can tell apart to twice the span. Dashed lines are false-alarm levels of 10%, 1% and 0.1% (Baluev 2008). A sinusoid is recommended only when its peak is significant and it lowers the BIC: the BIC alone prefers a sinusoid in more than half of signal-free lists. The analytic levels assume the error bars are right; when they are not, use the bootstrap.'));
      }
    }

    // ---- upcoming transits (only when the list looks like Julian dates) --------
    if (sel.t0 > 2400000) {
      const now = Date.now() / 86400000 + 2440587.5, E0 = Math.ceil((now - sel.t0) / sel.per), rows = [];
      for (let i = 0; i < 5; i++) { const p = sel.predict(E0 + i); rows.push(`<tr><td>${E0 + i}</td><td>${p.t.toFixed(dgFor(p.sigma))}</td><td>${(p.sigma * 1440).toFixed(p.sigma * 1440 < 10 ? 2 : 1)}</td><td>${jdToUTC(p.t)}</td></tr>`); }
      el.append(h('h3', {}, 'Next transits'));
      el.append(h('div', { class: 'tablewrap' }, h('table', { class: 'res timing', html: `<thead><tr><th>Epoch</th><th>T mid</th><th>± min</th><th>Calendar (UTC)</th></tr></thead><tbody>${rows.join('')}</tbody>` })));
      el.append(h('p', { class: 'note' }, 'From the selected model with its uncertainty propagated to each epoch. The calendar column converts the listed time directly: if the list is in BJD_TDB, the moment seen from Earth differs by up to about 8 minutes (light travel time) plus 69 s (TDB − UTC).'));
    }
  }
  const ecl = others.filter((r) => (r.planet || '') === S.pl && r.kind === 'eclipse');
  if (ecl.length) {
    el.append(h('h3', {}, 'Mid-eclipse times'));
    const tb = h('tbody'); ecl.forEach((r) => tb.append(h('tr', { title: r.src || '' }, h('td', {}, r.t.toFixed(5)), h('td', {}, (r.e * 1440).toFixed(2)), h('td', {}, r.src || ''), h('td', {}, h('button', { class: 'chip small', 'aria-label': 'Remove eclipse time', onclick: () => { pushUndo(); S.timing = { ...T0, rows: T0.rows.filter((x) => x !== r) }; app.rebuild(); } }, '✕')))));
    el.append(h('div', { class: 'tablewrap' }, h('table', { class: 'res timing' }, h('thead', { html: '<tr><th>E mid</th><th>± min</th><th>Source</th><th></th></tr>' }), tb)));
    el.append(h('p', { class: 'note' }, 'Not part of the ephemeris above. In a joint fit (Fit tab, “Mid-transit and mid-eclipse times”) an eclipse time pins down e cos ω.'));
  }
  if (others.length - ecl.length) el.append(h('p', { class: 'note' }, `${others.length - ecl.length} time${others.length - ecl.length > 1 ? 's' : ''} of other planets are kept: switch planet on the System tab to see them.`));
  return () => redraw();
}

/** A demonstration list: 14 earlier transits over up to ten years from the System ephemeris, 30 to 90 s errors. */
// ---- published times: the site's copy (public/timing/, src/core/timesources.js) --------------------------------
let timingIndex = null;
// what the last load said about this planet (the odd/even test, times left out): the tab is rebuilt when times load,
// so it is kept here and shown again while the same planet is on show
let pubNote = null;
const sg = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}σ`;
/** The odd/even test of the ESL TESS survey's windows in words: a warning when odd and even transits differ. */
function oddEvenNote(h, oe, nOdd, nEven) {
  const bad = Math.abs(oe.depth_sigma) > 3 || Math.abs(oe.dt_sigma) > 3;
  return h('p', { class: 'note callout' + (bad ? ' warn' : ''), role: 'status' }, h('b', {}, 'Odd/even test (ESL TESS survey): '),
    `odd − even depth ${sg(oe.depth_sigma)}, mid-times ${sg(oe.dt_sigma)} (${nOdd} odd, ${nEven} even transits). `,
    bad ? 'Odd and even transits differ by more than 3σ: possibly an eclipsing binary at twice the period, or eclipses that are not half an orbit apart. Check before fitting.' : 'They agree, as a planet\'s do.');
}
function publishedBlock(app, T, setRows, fail) {
  const { h } = app, out = h('div', { class: 'note', id: 'timingpub' }), papers = h('input', { type: 'checkbox', id: 'timingpapers' }), key = app.names().join('|');
  const keep = (make) => { pubNote = { key, make: [...(pubNote && pubNote.key === key ? pubNote.make : []), make] }; out.append(make()); };
  if (pubNote && pubNote.key === key) for (const make of pubNote.make) out.append(make());
  const find = async (append) => {
    out.textContent = 'Reading the published times…';
    try {
      timingIndex ??= app.siteJson('timing/index.json').then((raw) => ({ raw, ix: readTimingIndex(raw) }));
      const { raw, ix } = await timingIndex, e = app.names().map((n) => ix.find(n)).find(Boolean);
      if (!e) { out.textContent = `No published mid-transit times of ${app.names()[0]} in the site's copy (${raw.sources.map((x) => x.short).join(', ')}; counted ${raw.built}).`; return; }
      const all = timingOf(raw, await app.siteJson(`timing/s${e.shard}.json`), e.name), use = papers.checked ? all : all.filter((r) => r.source !== 'nea-ps');
      const rows = timingRows(use), by = {};
      for (const r of use) if (r.unique) { const k = (timingSourceById(r.source) || {}).short || r.source; by[k] = (by[k] || 0) + 1; }
      // only papers' reference epochs: say so and leave the list as it is (replacing it with nothing would lose it)
      if (!rows.length) { out.textContent = all.length ? `${e.name} has no individual mid-transit time in the site's copy, only ${all.length} paper${all.length > 1 ? 's\'' : '\'s'} reference epoch${all.length > 1 ? 's' : ''} (each often a fit to several transits): tick "include papers' reference epochs" to load ${all.length > 1 ? 'them' : 'it'}.` : `No published mid-transit times of ${e.name} in the site's copy.`; return; }
      const flagged = rows.filter((r) => r.flag).length;
      const add = rows.map(({ t, e: err, src, flag }) => ({ t, e: err, epoch: null, src: flag ? `${src} (${flag})` : src }));
      out.textContent = ''; pubNote = null;
      if (e.oddEven) keep(() => oddEvenNote(h, e.oddEven, e.oddEven.odd, e.oddEven.even));   // before the rows: they rebuild the tab
      setRows(append ? [...T.rows, ...add.filter((r) => !T.rows.some((x) => Math.abs(x.t - r.t) < 1e-7))] : add, '');
      app.flash(`${rows.length} ${e.candidate ? 'times' : 'published times'} of ${e.name}${e.candidate ? ', a TESS Object of Interest (a candidate, not a confirmed planet)' : ''} (${Object.entries(by).map(([k, n]) => `${k} ${n}`).join(', ')})` + (all.length > rows.length ? `; ${all.length - rows.length} left out (the same transit in a better-ranked catalogue${papers.checked ? '' : ', or a paper\'s reference epoch'})` : '') + (flagged ? `; ${flagged} with a note on their time system or quality (hover a row)` : ''));
    } catch (err) { fail('Could not read the published times: ' + err.message); out.textContent = ''; }
  };
  // the ESL TESS survey's own windows of this planet (src/core/tessproducts.js): fetched from the data repository and
  // loaded as the light curve, so the transit shape can be fitted on the same photons the TESS times come from
  const tessWindowsLoad = async () => {
    out.textContent = 'Reading the ESL TESS products from the data repository…';
    try {
      // the survey may hold the planet under another of its names (a TOI's: HD 31221 b is TOI-4597.01)
      timingIndex ??= app.siteJson('timing/index.json').then((raw) => ({ raw, ix: readTimingIndex(raw) }));
      const ix = await timingIndex.then((x) => x.ix).catch(() => null), te = ix && app.names().map((n) => ix.find(n)).find(Boolean);
      const got = await fetchTessProduct(te && te.tessProduct ? [te.tessProduct, ...app.names()] : app.names(), (url, as) => app.external(url, as));
      if (!got) { out.textContent = `No ESL TESS product of ${app.names()[0]} yet: the survey measures planets whose single transits reach a signal-to-noise of 7 in TESS (docs/ARCHIVE.md).`; return; }
      const p = got.product, good = tessWindows(p), all = !good.t.length;
      const w = all ? tessWindows(p, { good: false }) : good;
      out.textContent = ''; pubNote = null;
      // why times were left out ('detection under 3σ', low signal, ...), and the odd/even test of the windows
      const why = {}; for (const x of p.times) for (const k of x.bad || []) why[k] = (why[k] || 0) + 1;
      if (Object.keys(why).length) keep(() => h('p', { class: 'note' }, h('b', {}, `${p.times.filter((x) => x.bad && x.bad.length).length} of ${p.times.length} TESS times marked bad: `), Object.entries(why).map(([k, n]) => `${k} ${n}`).join(', ') + '. A transit detected under 3σ (its Δχ² against a flat line, errors scaled to a reduced χ² of one and for correlated noise) is not used.'));
      const oe = productOddEven(p);
      if (oe) keep(() => oddEvenNote(h, oe, oe.odd.n, oe.even.n));
      app.loadLightCurve(tessWindowsCsv(p, { good: !all }), `${p.planet} · TESS windows (ESL)`);   // after the notes: it rebuilds the tab
      app.flash(`${p.planet}: ${w.windows} TESS transit windows (${w.t.length.toLocaleString('en')} points, sectors ${[...new Set(p.files.map((f) => f.sector))].join(', ')}) loaded as the light curve` + (all ? '; every transit was marked bad by the survey (flares, gaps or low signal), so all are shown: look before fitting' : good.left_out ? `; ${good.left_out} with a bad time left out` : '') + `. From ${TESS_DATA_REPO}, product of ${p.built}.`);
    } catch (err) { fail('Could not read the ESL TESS products: ' + err.message); out.textContent = ''; }
  };
  return h('div', { class: 'timingpub' },
    h('h4', {}, 'Published times'),
    h('p', { class: 'note' }, 'Mid-transit times from TESS, Kepler and the literature (Ivshina & Winn 2022, Wang et al. 2024, Holczer et al. 2016, the NASA Exoplanet Archive), in BJD_TDB, each transit once. Cite the papers named in each row.'),
    h('div', { class: 'btnrow' },
      h('button', { class: 'btn', onclick: () => find(false) }, 'Load published times (replace)'),
      h('button', { class: 'btn', onclick: () => find(true) }, 'Add published times'),
      h('label', { class: 'chk', title: 'The NASA archive lists one reference epoch per paper: often a fit to several transits, some of them the same TESS or Kepler data. Left out by default.' }, papers, ' include papers\' reference epochs')),
    h('div', { class: 'btnrow' },
      h('button', { class: 'btn', title: `The flattened TESS windows (±3 transit durations) the ESL TESS survey timed this planet on, from the data repository ${TESS_DATA_REPO}: replaces the light curve`, onclick: tessWindowsLoad }, 'Load our TESS transit windows as the light curve')),
    out);
}

function simulated(S, tRef, per, tmid) {
  const rng = makeRng(11), t0 = tmid + tRef;
  const span = Math.max(13, Math.min(2500, Math.floor(3650 / per))), set = new Set([0, span]);
  while (set.size < Math.min(14, span + 1)) set.add(rng.int(span + 1));
  return [...set].sort((a, b) => a - b).map((E) => { const e = (30 + 60 * rng.next()) / 86400; return { t: t0 + per * (E - span - 1) + e * rng.normal(), e, epoch: null, src: 'simulated from the System ephemeris' }; });
}
