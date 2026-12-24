// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The photometry page's transit search, in the light-curve view (several sectors): the periodogram of the flattened
// light curve, each signal found with its depth, signal-to-noise and the tests of an eclipsing binary (odd and even
// transits fitted apart; a secondary eclipse at any phase), matched to the star's planets and TOIs; and the vetting of
// those planets at their own ephemerides. UI only: the science is src/core/searchapi.js (the same code as the MCP
// tools transit_search / transit_characterize and Python's esl.transit_search), run in the photometry worker.
import { loadVetModel } from '../core/vetnet.js';
import { renderPanel, fitCanvas, PHOT_THEME, PHOT_PRINT } from './plots.js';

const fin = Number.isFinite;
const fmt = (v, d = 1) => (fin(v) ? v.toFixed(d) : '—');
const sig = (v) => (fin(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)}σ` : '—');
const verdictClass = (v) => (v === 'planet candidate' ? 'ok' : v === 'eclipsing binary?' ? 'err' : 'warn');

/** Stellar density (solar) from a/R★ and the period, for the duration grid: ρ = 3π (a/R★)³ / (G P²). */
export const densityFromArs = (ars, perDays) => (ars > 1 && perDays > 0 ? (0.0134165 * ars ** 3) / perDays ** 2 : null);

/**
 * @param ctx { S (the series state: parts, planets, info), h, $, call (worker), download, stem (), render () (redraws the
 *              series view), setStatus }
 * @returns { card () (the card's element), state () (for the assistant and tests), search (opts), vet () }
 */
export function createSearchCard(ctx) {
  const { S, h, $ } = ctx;
  const R = S.search = S.search || { opts: { pmin: 0.5, pmax: null, max_planets: 5, snr_min: 7.1, network: false, hideAliases: true }, res: null, vet: null, busy: false };

  const known = () => S.planets.filter((p) => p.per > 0 && fin(p.tmid)).map((p) => ({ name: p.name, period: p.per, t0: p.tmid, duration_hours: fin(p.t14) && p.t14 > 0 ? 24 * p.t14 : null }));
  const rho = () => { for (const p of S.planets) { const d = densityFromArs(p.ars, p.per); if (d) return d; } return null; };

  // the networks (public/ml/*.eslm, trained by tools/ml/ or on the Classifier page), fetched once when asked for
  let models = null, own = null; // own: { event?, alias? }, each { name, bytes }: model files the user loaded (saved from the Classifier page)
  async function loadOwn(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const task = loadVetModel(bytes).meta.task; if (task !== 'event' && task !== 'alias') throw new Error(`this model is for '${task}': the search uses event and alias models`);
    own = { ...own, [task]: { name: file.name, bytes } }; R.opts.network = true; ctx.render();
  }
  async function classifier() {
    if (!R.opts.network) return undefined;
    if (!models) {
      const root = (document.querySelector('meta[name="esl-root"]') || {}).content || './';
      const get = async (f) => { const r = await fetch(`${root}ml/${f}`); if (!r.ok) throw new Error(`The network's file ${f} is not on this site (HTTP ${r.status}).`); return new Uint8Array(await r.arrayBuffer()); };
      models = { event: await get('event.eslm'), alias: await get('alias.eslm') };
    }
    return own ? { alias: own.alias ? own.alias.bytes : models.alias, event: own.event ? own.event.bytes : models.event } : models;
  }

  function card() {
    const O = R.opts, num = (k, v, int) => { const x = int ? parseInt(v, 10) : parseFloat(v); O[k] = fin(x) ? x : null; };
    const field = (id, label, k, title, step = 'any', int = false) => h('label', { title }, label, h('input', { type: 'number', id, step, min: 0, inputmode: 'decimal', value: O[k] ?? '', placeholder: k === 'pmax' ? 'auto' : '', onchange: (e) => num(k, e.target.value, int) }));
    const el = h('div', { class: 'card', id: 'searchCard', style: 'margin-top:10px;padding:10px 12px' },
      h('h2', {}, 'Search for transits'),
      h('p', { class: 'hint' }, 'Each sector is flattened (a biweight three transit durations long) and searched with a box-shaped transit over periods and durations; what is found is measured again with its transits masked from the trend, then masked, and the search repeats. Each signal gets the tests of an eclipsing binary: odd and even transits fitted apart (a binary at twice the period shows two depths, or eclipses that are not half an orbit apart) and a search for a secondary eclipse at every phase (one deeper than a fifth of the transit is a star). Signals are matched to the planets and TOIs above, which are also vetted at their own ephemerides.'),
      h('div', { class: 'grid2', style: 'margin-top:6px;grid-template-columns:repeat(auto-fit,minmax(140px,1fr))' },
        field('sPmin', 'Shortest period [d]', 'pmin', 'The shortest period searched.'),
        field('sPmax', 'Longest period [d]', 'pmax', 'The longest period searched (auto: half the span, at most 100 d; two transits are needed).'),
        field('sMax', 'Signals at most', 'max_planets', 'The search stops after this many signals, or at the first under the threshold.', 1, true),
        field('sSnr', 'SNR threshold', 'snr_min', 'Signal-to-noise (with the correlated noise) a signal needs (7.1 is the Kepler pipeline\'s).', 0.1)),
      h('label', { class: 'check', style: 'display:block;margin-top:8px', title: 'Two small neural networks (0.5 MB, loaded once; trained on transits injected into TESS light curves, see the Classifier page). One checks the period against its aliases after the rules have; the other scores every transit of a signal between 0 and 1. The verdict stays with the rules.' },
        h('input', { type: 'checkbox', id: 'sNet', checked: !!O.network, onchange: (e) => { O.network = e.target.checked; } }), ' Use the neural network (alias check, and a score for every transit)'),
      h('div', { class: 'row', id: 'sOwn', style: 'margin-top:6px;gap:8px;align-items:center;flex-wrap:wrap' },
        h('input', { type: 'file', id: 'sModelFile', accept: '.eslm', hidden: true, onchange: (e) => { const f = e.target.files[0]; if (f) loadOwn(f).catch((err) => ctx.setStatus('stSearch', `${f.name}: ${err.message || err}`, 'err')); } }),
        h('button', { class: 'btn', id: 'bModel', type: 'button', title: 'Use a model you trained and saved on the Classifier page (.eslm) instead of the site\'s: an event model scores the transits, an alias model checks the period', onclick: () => $('sModelFile').click() }, own ? 'Change model' : 'Use my own model'),
        own ? h('span', { class: 'hint', id: 'sModelName', style: 'margin:0;overflow-wrap:anywhere' }, [own.event && `Scoring with ${own.event.name}`, own.alias && `Checking periods with ${own.alias.name}`].filter(Boolean).join('; ')) : null,
        own ? h('button', { class: 'btn', id: 'bModelClear', type: 'button', onclick: () => { own = null; ctx.render(); } }, 'Use the site\'s') : null),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn primary', id: 'bSearch', disabled: R.busy, onclick: () => search().catch((err) => ctx.setStatus('stSearch', String(err.message || err), 'err')) }, 'Search'),
        h('button', { class: 'btn', id: 'bVet', disabled: R.busy || !known().length, title: known().length ? 'Vet each planet and TOI above at its own ephemeris' : 'No planet above: look them up first', onclick: () => vet().catch((err) => ctx.setStatus('stSearch', String(err.message || err), 'err')) }, 'Vet the planets above'),
        h('span', { class: 'status', id: 'stSearch', role: 'status', 'aria-live': 'polite', style: 'margin:0' })),
      h('div', { id: 'searchRes' }));
    if (R.res || R.vet) queueMicrotask(renderResults);
    return el;
  }

  async function search() {
    if (!S.parts.length) throw new Error('Load light curves first.');
    R.busy = true; $('bSearch').disabled = true; $('bVet').disabled = true;
    ctx.setStatus('stSearch', 'Searching… (the periodogram of every period takes a few seconds per sector)');
    const t0 = performance.now(); let n = 0;
    try {
      R.res = await ctx.call({ type: 'search', parts: S.parts, opts: { ...R.opts, pmax: R.opts.pmax || undefined, rho: rho() || undefined, known: known(), classifier: await classifier() } }, (m) => {
        if (m.found) { n++; ctx.setStatus('stSearch', `Signal ${n}: P ${m.found.per.toFixed(4)} d, ${(m.found.depth * 1e6).toFixed(0)} ppm; searching for more…`); }
        else if (m.stop) ctx.setStatus('stSearch', 'Measuring what was found with its transits masked from the trend…');
      });
      R.vet = null;
      const f = R.res.found;
      ctx.setStatus('stSearch', `${f.length ? `${f.length} signal${f.length > 1 ? 's' : ''}: ${f.map((s) => s.verdict).join(', ')}` : 'Nothing above the threshold'} (${R.res.points.toLocaleString()} points, ${R.res.trial_periods.toLocaleString()} trial periods, ${((performance.now() - t0) / 1000).toFixed(0)} s).`, f.some((s) => s.eclipsing_binary) ? 'err' : 'ok');
      renderResults();
    } finally { R.busy = false; if ($('bSearch')) $('bSearch').disabled = false; if ($('bVet')) $('bVet').disabled = !known().length; }
    return R.res;
  }

  /** Each planet and TOI above at its own ephemeris, the others masked. */
  async function vet() {
    const K = known(); if (!K.length) throw new Error('No planet above to vet: look them up or type one.');
    R.busy = true; $('bSearch').disabled = true; $('bVet').disabled = true; const out = [];
    try {
      for (const [i, k] of K.entries()) {
        ctx.setStatus('stSearch', `Vetting ${k.name} (${i + 1} of ${K.length})…`);
        const others = K.filter((q) => q !== k && Math.abs(q.period / k.period - 1) > 2e-3);
        const r = await ctx.call({ type: 'characterize', parts: S.parts, signal: k, opts: { rho: rho() || undefined, others, classifier: await classifier() } });
        out.push({ name: k.name, ...r });
      }
      R.vet = out;
      const bad = out.filter((v) => v.signal && v.signal.eclipsing_binary).map((v) => v.name);
      ctx.setStatus('stSearch', `${out.length} vetted: ${out.map((v) => `${v.name} ${v.signal ? v.signal.verdict : 'no transit with data'}`).join('; ')}.`, bad.length ? 'err' : 'ok');
      renderResults();
    } finally { R.busy = false; if ($('bSearch')) $('bSearch').disabled = false; if ($('bVet')) $('bVet').disabled = false; }
    return out;
  }

  // ------------------------------------------------------------------------------------------------- results
  function rows() {
    const out = [];
    if (R.res) R.res.found.forEach((s, k) => out.push({ label: `${k + 1}`, match: s.known ? `${s.known.name}${s.known.ratio === '1' ? '' : ` × ${s.known.ratio}`}` : 'new', s, fold: R.res.folds && R.res.folds[k] }));
    if (R.vet) for (const v of R.vet) out.push({ label: v.name, match: 'vetted at its ephemeris', s: v.signal, fold: v.fold, vetted: true });
    return out.filter((x) => x.s);
  }

  function renderResults() {
    const box = $('searchRes'); if (!box) return; box.innerHTML = '';
    const list = rows();
    if (R.res && R.res.spectrum) { const cv = h('canvas', { id: 'searchSpec', style: 'display:block;width:100%', role: 'img', 'aria-label': 'Transit search periodogram: signal-to-noise against period; dashed lines mark the signals found' }); box.append(h('div', { style: 'margin-top:10px' }, cv)); drawSpectrum(cv, PHOT_THEME); }
    if (R.res) box.append(h('p', { class: 'note2' }, `White noise ${fmt(R.res.noise.white_ppm, 0)} ppm per point; correlated noise β ${R.res.noise.beta.map((b) => `${fmt(b.beta, 2)} at ${fmt(b.hours, 1)} h`).join(', ')}. ${R.res.window_days ? `Trend window ${fmt(R.res.window_days, 2)} d.` : ''}`));
    if (R.res && R.res.spectrum && R.res.found.length) {
      const sp = R.res.spectrum, al = sp.aliases || [], un = (sp.peaks || []).filter((q) => q.is === 'unexplained');
      box.append(h('label', { class: 'check', style: 'display:block;margin:4px 0', title: 'A planet raises the periodogram at every simple ratio of its period (half, twice, three halves ...): the same dips counted at another period. Those peaks are taken out here; the full periodogram stays behind, faint.' },
        h('input', { type: 'checkbox', id: 'sClean', checked: !!R.opts.hideAliases, onchange: (e) => { R.opts.hideAliases = e.target.checked; drawSpectrum($('searchSpec'), PHOT_THEME); } }), ` Hide the aliases of the signals found (${al.length} peak${al.length === 1 ? '' : 's'})`));
      if (un.length) box.append(h('p', { class: 'note2', id: 'searchPeaks' }, `Other peaks: ${un.slice(0, 4).map((q) => `${fmt(q.period, 4)} d${q.network ? ` (network: ${q.network.true_period === 'P' ? 'its own period' : `an alias, true period ${fmt(q.network.period, 4)} d`}, p ${fmt(q.network.p, 2)})` : ''}`).join('; ')}.`));
    }
    if (!list.length) { if (R.res) box.append(h('p', { class: 'hint' }, 'No signal above the threshold.')); return; }
    const th = ['', 'P [d]', 'depth [ppm]', 'SNR', 'robust SNR', 'transits', 'odd−even depth', 'odd−even time', 'secondary [ppm]', ...(list.some((x) => x.s.ml) ? ['network'] : []), 'verdict', 'is'];
    const net = list.some((x) => x.s.ml);
    box.append(h('div', { class: 'tried', style: 'margin-top:8px;padding:0' }, h('div', { class: 'scroll xscroll' }, h('table', { id: 'searchTable' },
      h('thead', {}, h('tr', {}, th.map((x) => h('th', {}, x)))),
      h('tbody', {}, list.map(({ label, match, s }) => {
        const oe = s.odd_even || {}, sec = s.secondary;
        return h('tr', {}, h('td', {}, label), h('td', { class: 'mono' }, fmt(s.period, 5)), h('td', {}, `${fmt(s.depth_ppm, 0)} ± ${fmt(s.depth_err_ppm, 0)}`), h('td', {}, fmt(s.snr, 1)), h('td', {}, fmt(s.snr_robust, 1)), h('td', {}, s.transits),
          h('td', { class: Math.abs(oe.depth_sigma) > 3 ? 'bad' : '' }, sig(oe.depth_sigma)), h('td', { class: Math.abs(oe.dt_sigma) > 3 ? 'bad' : '' }, `${sig(oe.dt_sigma)}${fin(oe.dt_min) ? ` (${fmt(oe.dt_min, 1)} min)` : ''}`),
          h('td', { class: sec && sec.ratio > 0.2 && sec.snr > 3 ? 'bad' : '' }, sec ? `${fmt(sec.depth_ppm, 0)} ± ${fmt(sec.err_ppm, 0)} at ${fmt(sec.phase, 2)}` : '—'),
          net ? h('td', { class: s.ml && s.ml.scorable && s.ml.median < 0.5 ? 'bad' : '', title: s.ml && !s.ml.scorable ? `One transit of this signal has SNR ${s.ml.transit_snr}: too shallow for the network to judge singly, so low scores are expected and say nothing against the signal` : 'The network\'s score of a typical transit of this signal (the median; 1: a transit), and how many of its transits score under 0.5' }, s.ml ? `${fmt(s.ml.median, 2)}${!s.ml.scorable ? ' (shallow)' : s.ml.doubtful ? ` (${s.ml.doubtful} of ${s.ml.transits.length} under 0.5)` : ''}` : '—') : null,
          h('td', {}, h('span', { class: 'sverdict ' + verdictClass(s.verdict) }, s.verdict)), h('td', {}, match));
      }))))));
    const flagged = list.filter((x) => (x.s.reasons && x.s.reasons.length) || (x.s.flags && x.s.flags.length));
    if (flagged.length) box.append(h('ul', { class: 'note2 flags' }, flagged.map((x) => h('li', {}, h('b', {}, `${x.label}: `), [...(x.s.reasons || []), ...(x.s.flags || []).filter((f) => !(x.s.reasons || []).includes(f))].join('; ')))));
    // a fold per signal, odd and even transits apart
    const grid = h('div', { class: 'foldgrid' }), draws = [];
    for (const x of list) {
      if (!x.fold) continue;
      const cv = h('canvas', { role: 'img', 'aria-label': `Folded transit of ${x.label === x.match ? x.label : `signal ${x.label}`}: odd and even transits` });
      const add = h('button', { class: 'btn sm', title: 'Add this ephemeris to the planets above (to mask it, or prepare its transits for fitting)', onclick: () => addPlanet(x) }, 'Add to the planets');
      grid.append(h('div', { class: 'foldcell' }, cv, x.vetted || x.s.known ? null : add));
      draws.push(() => drawFold(cv, x, PHOT_THEME));
    }
    box.append(grid,
      h('div', { class: 'out' },
        h('button', { class: 'btn', onclick: saveFigure }, 'Save figure'),
        h('button', { class: 'btn', onclick: () => ctx.download(signalsCsv(), 'text/csv', ctx.stem() + '_transit_search.csv') }, 'Save signals (CSV)'),
        h('button', { class: 'btn', onclick: () => ctx.download(JSON.stringify({ target: S.info, search: R.res, vetted: R.vet }, null, 1), 'application/json', ctx.stem() + '_transit_search.json') }, 'Save everything (JSON)')));
    for (const d of draws) d();   // in the page now: the canvases have their width
  }

  function addPlanet(x) {
    const s = x.s, name = `${S.info.name || 'signal'} candidate ${x.label}`;
    if (S.planets.some((p) => Math.abs(p.per / s.period - 1) < 1e-3)) { ctx.setStatus('stSearch', 'That period is already among the planets above.', 'err'); return; }
    S.planets.push({ name, per: s.period, tmid: s.t0, t14: s.duration_hours / 24, t14Source: 'search', source: 'transit search', use: true });
    ctx.render();
  }

  function drawSpectrum(cv, th, size) {
    const sp = R.res.spectrum, g = size ? size : fitCanvas(cv, 200);
    // without the aliases of the signals found (spectrum.snr_clean): the full spectrum stays behind it, faint
    const clean = R.opts.hideAliases && sp.snr_clean && R.res.found.length;
    renderPanel(g.ctx, g.W, g.H, { x: sp.periods, xLog: true, series: clean ? [{ y: sp.snr, color: th.text, kind: 'line', size: 1, label: 'all' }, { y: sp.snr_clean, color: th.ok, kind: 'line', size: 1.3, label: 'without aliases' }] : [{ y: sp.snr, color: th.data, kind: 'line', size: 1 }], marks: R.res.found.map((s) => ({ x: s.period, color: s.eclipsing_binary ? th.bad : th.model })),
      xLabel: 'Period (d)', yLabel: 'SNR', title: `${S.info.name ? S.info.name + ': ' : ''}transit search` }, th);
  }

  function drawFold(cv, x, th, size) {
    const F = x.fold, T = F.transit, g = size ? size : fitCanvas(cv, 210), hrs = [...T.hours, ...(F.odd ? F.odd.hours : []), ...(F.even ? F.even.hours : [])];
    const n = T.hours.length, no = F.odd ? F.odd.hours.length : 0, pad = (a, before, after) => [...new Array(before).fill(NaN), ...a, ...new Array(after).fill(NaN)];
    const ne = F.even ? F.even.hours.length : 0, s = x.s, oe = s.odd_even || {};
    renderPanel(g.ctx, g.W, g.H, { x: hrs, series: [
      { y: pad(T.model, 0, no + ne), color: th.ok, kind: 'line', label: 'model' },
      { y: pad(F.odd ? F.odd.flux : [], n, ne), err: pad(F.odd ? F.odd.err : [], n, ne), color: th.model, kind: 'dots', size: 2.4, label: 'odd' },
      { y: pad(F.even ? F.even.flux : [], n + no, 0), err: pad(F.even ? F.even.err : [], n + no, 0), color: th.star, kind: 'dots', size: 2.4, label: 'even' }],
    xLabel: 'Time from mid-transit (h)', yLabel: 'Relative flux', title: `${x.vetted ? `${x.label} (vetted)` : `${x.label}. ${x.match}`} · P ${fmt(s.period, 4)} d · odd−even ${sig(oe.depth_sigma)}` }, th);
  }

  /** The figure as saved: white, 1800 px wide, the periodogram over a fold of each signal. */
  function saveFigure() {
    const list = rows().filter((x) => x.fold), W = 1800, scale = 2, cols = Math.min(2, Math.max(1, list.length)), rowsN = Math.ceil(list.length / cols);
    const hSpec = R.res && R.res.spectrum ? 420 : 0, hFold = 440, H = hSpec + rowsN * hFold;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    const th = { ...PHOT_PRINT, font: '11px ui-monospace, "SF Mono", Menlo, Consolas, monospace' };
    const at = (x, y, w, hh, draw) => { g.save(); g.translate(x, y); g.scale(scale, scale); draw({ ctx: g, W: w / scale, H: hh / scale }); g.restore(); };
    if (hSpec) at(0, 0, W, hSpec, (sz) => drawSpectrum(null, th, sz));
    list.forEach((x, k) => at((k % cols) * (W / cols), hSpec + Math.floor(k / cols) * hFold, W / cols, hFold, (sz) => drawFold(null, x, th, sz)));
    c.toBlob((b) => { if (b) ctx.download(b, 'image/png', ctx.stem() + '_transit_search.png'); }, 'image/png');
    ctx.download(signalsCsv(), 'text/csv', ctx.stem() + '_transit_search.csv');
  }

  function signalsCsv() {
    const head = 'signal,period_days,t0_bjd_tdb,duration_hours,depth_ppm,depth_err_ppm,snr,snr_robust,transits,odd_even_depth_sigma,odd_even_time_sigma,odd_even_time_min,secondary_phase,secondary_ppm,secondary_err_ppm,verdict,match';
    const q = (v) => (v == null ? '' : /[",]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
    return `# ${S.info.name || ''} transit search (Exoplanet Science Lab, src/core/searchapi.js)\n${head}\n` + rows().map(({ label, match, s }) => {
      const oe = s.odd_even || {}, sec = s.secondary || {};
      return [label, s.period, s.t0, s.duration_hours, s.depth_ppm, s.depth_err_ppm, s.snr, s.snr_robust, s.transits, oe.depth_sigma, oe.dt_sigma, oe.dt_min, sec.phase, sec.depth_ppm, sec.err_ppm, s.verdict, match].map(q).join(',');
    }).join('\n') + '\n';
  }

  function state() {
    return { options: R.opts, found: R.res ? R.res.found.map((s) => ({ period: s.period, depth_ppm: s.depth_ppm, snr: s.snr, verdict: s.verdict, odd_even: s.odd_even && { depth_sigma: s.odd_even.depth_sigma, dt_sigma: s.odd_even.dt_sigma }, secondary_ppm: s.secondary && s.secondary.depth_ppm, known: s.known })) : null,
      vetted: R.vet ? R.vet.map((v) => ({ name: v.name, verdict: v.signal ? v.signal.verdict : 'no transit with data', odd_even: v.signal && v.signal.odd_even && { depth_sigma: v.signal.odd_even.depth_sigma, dt_sigma: v.signal.odd_even.dt_sigma } })) : null };
  }
  return { card, search, vet, state, R, redraw: renderResults };
}
