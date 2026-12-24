// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The Classifier page's Period aliases card: one simulated planet shown at its period or at one of its aliases, the
// nine folds the alias network reads (src/core/mlsets.js ALIAS.views, aliasViews) drawn as the network sees them,
// and its answer. The network is the shipped one (public/ml/alias.eslm) or the one just trained on the page. A reader
// learns here what "an alias" on the survey page's periodograms means. UI only.
import { ALIAS, EVENT } from '../core/mlsets.js';
import { forward, softmax } from '../core/nn.js';
import { loadVetModel } from '../core/vetnet.js';
import { ALIAS_SHOWN, aliasExample, flatCarrier, splitCarriers } from '../core/vettrain.js';
import { syntheticCarrier } from '../core/mlsets.js';
import { noiseModel } from '../core/transitsearch.js';
import { rng } from '../core/lcprep.js';
import { renderPanel, fitCanvas, PHOT_THEME } from '../photometry/plots.js';

/** The nine folds, in ALIAS.views' order, with what each one is for. */
const VIEWS = [
  ['Every transit', 'the fold at the period shown'],
  ['Even epochs', 'empty here and full in the odd ones: the true period is twice the one shown'],
  ['Odd epochs', ''],
  ['Half an orbit on', 'a dip here: the true period is half the one shown'],
  ['A third of an orbit on', 'dips here and two thirds on: the true period is a third'],
  ['Two thirds on', ''],
  ['Epochs 0 mod 3', 'one of these three holds the dip and two are flat: the true period is three times the one shown'],
  ['Epochs 1 mod 3', ''],
  ['Epochs 2 mod 3', ''],
];
const SHOWN_TEXT = ['its true period P', 'twice its period (2P)', 'three times its period (3P)', 'half its period (P/2)', 'a third of its period (P/3)'];
const ANSWER_TEXT = ['the period shown is the true one', 'the true period is half the one shown', 'the true period is a third of the one shown', 'the true period is twice the one shown', 'the true period is three times the one shown'];
const fmt = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '—');

export function mountAlias(card, { root, h, loadCarriers }) {
  const A = window.eslAlias = { shipped: null, trained: null, which: 'shipped', cls: 3, snr: 15, data: 'synthetic', seed: 1, ex: null, p: null, carriers: { synthetic: null, real: null },
    useTrained(net) { A.trained = net; A.which = 'trained'; draw(); run(); } };
  const $ = (id) => card.querySelector(`#${id}`);

  async function model() {
    if (A.which === 'trained' && A.trained) return A.trained;
    if (!A.shipped) A.shipped = loadVetModel(new Uint8Array(await (await fetch(`${root}ml/alias.eslm`)).arrayBuffer()), 'alias');
    return A.shipped;
  }
  /** Light curves to inject into, flattened as the search flattens them: simulated noise, or the real TESS sectors that
   * the Train card keeps out of the training (splitCarriers' held). */
  async function carriers() {
    if (A.data === 'real') {
      if (!A.carriers.real) { const all = await loadCarriers(); A.carriers.real = all ? splitCarriers(all).held.map((c) => ({ raw: c, flat: null })) : []; }
      if (A.carriers.real.length) return A.carriers.real;
      A.data = 'synthetic'; draw();
    }
    if (!A.carriers.synthetic) {
      const r = rng(4242);
      A.carriers.synthetic = Array.from({ length: 6 }, (_, k) => { const white = 3e-4 * 8 ** r(), c = syntheticCarrier(r, { white, red: k % 2 ? 0.3 * white : 0, tau: 0.08 }), nz = noiseModel(c.t, c.f); return { flat: { ...c, sigma: nz.sigma, beta: nz.beta } }; });
    }
    return A.carriers.synthetic;
  }

  async function run() {
    const st = $('aStatus'); st.textContent = 'Folding…';
    try {
      const [net, C] = await Promise.all([model(), carriers()]), rand = rng(A.seed), c = C[Math.floor(rand() * C.length)];
      if (!c.flat) c.flat = flatCarrier(c.raw.t, c.raw.f, { cadence: c.raw.cadence });
      A.ex = aliasExample(rand, c.flat, { cls: A.cls, snr: A.snr }); A.ex.lc = c.flat;
      A.p = softmax(forward(net, A.ex));
      st.textContent = '';
    } catch (e) { A.ex = null; st.textContent = `No signal: ${e.message || e}`; }
    draw();
  }

  function views() {
    const B = EVENT.bins, x = A.ex.x, out = [];
    for (let k = 0; k < VIEWS.length; k++) {
      const f = new Float64Array(B), w = new Float64Array(B);
      for (let b = 0; b < B; b++) { w[b] = x[(2 * k + 1) * B + b]; f[b] = w[b] > 0 ? x[2 * k * B + b] : NaN; }
      out.push({ f, w });
    }
    return out;
  }

  function drawFolds() {
    const V = views(), B = EVENT.bins, xs = Float64Array.from({ length: B }, (_, b) => -EVENT.half + ((b + 0.5) * 2 * EVENT.half) / B);
    let lo = -3, hi = 3; for (const v of V) for (const y of v.f) if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    V.forEach((v, k) => {
      const cv = $(`aFold${k}`); if (!cv) return;
      const g = fitCanvas(cv, 150), empty = !v.f.some(Number.isFinite);
      renderPanel(g.ctx, g.W, g.H, { x: xs, series: [{ y: new Float64Array(B), color: PHOT_THEME.text, kind: 'line', size: 1 }, { y: v.f, color: k === 0 ? PHOT_THEME.model : PHOT_THEME.data, kind: 'dots', size: 2.5 }],
        yRange: [lo - 0.5, hi + 0.5], xLabel: k >= 6 ? 'Time from the fold (durations)' : null, yLabel: k % 3 === 0 ? 'Flux (σ)' : null, title: empty ? `${VIEWS[k][0]}: no data` : VIEWS[k][0] }, PHOT_THEME);
    });
  }

  function answer() {
    if (!A.ex || !A.p) return null;
    let best = 0; for (let c = 1; c < A.p.length; c++) if (A.p[c] > A.p[best]) best = c;
    const T = A.ex.truth, right = best === A.cls;
    return h('div', {},
      h('div', { style: 'display:grid;grid-template-columns:auto 1fr auto;gap:4px 10px;align-items:center;max-width:560px;margin-top:6px', role: 'table', 'aria-label': "The network's answer" },
        ...ALIAS.classes.flatMap((c, i) => [
          h('span', { role: 'cell', style: `font-family:ui-monospace,monospace;${i === A.cls ? 'font-weight:700' : ''}` }, c),
          h('span', { role: 'cell', style: 'height:12px;background:var(--line, #2b3550);border-radius:3px;overflow:hidden' }, h('span', { style: `display:block;height:100%;width:${(100 * A.p[i]).toFixed(1)}%;background:${i === A.cls ? 'var(--ok, #6fe3a5)' : 'var(--accent, #5fd4ff)'}` })),
          h('span', { role: 'cell', style: 'font-family:ui-monospace,monospace' }, fmt(A.p[i], 2)),
        ])),
      h('p', { class: 'hint', id: 'aVerdict', style: 'margin-top:8px' },
        `A planet with period ${fmt(T.per)} d, depth set for a total SNR of ${fmt(A.ex.snr, 1)}, shown at ${SHOWN_TEXT[A.cls]}: ${fmt(T.pc)} d. `,
        h('b', {}, `The network answers ${ALIAS.classes[best]} (p ${fmt(A.p[best], 2)}): ${ANSWER_TEXT[best]}, ${fmt(T.pc * ALIAS.ratios[best])} d. `),
        right ? 'Right.' : `Wrong: the answer was ${ALIAS.classes[A.cls]}.`, ` (${A.which === 'trained' ? 'Your network' : 'The shipped network'}; ${A.data === 'real' ? 'a TESS light curve the training never saw' : 'simulated noise'}; the bold row is the right answer.)`));
  }

  function draw() {
    const sel = (id, label, value, opts, on, title) => h('label', { title }, label, h('select', { id, onchange: (e) => on(e.target.value) }, opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t))));
    card.replaceChildren(
      h('h2', { style: 'margin-top:0' }, 'Period aliases'),
      h('p', { class: 'hint' }, 'A transit search finds the strongest period, which is not always the planet\'s: the same dips fit at twice the period (every other transit), and a half or a third of it (with empty epochs between). The second network reads nine folds of the light curve at the period found and answers whether the true period is that one (P) or 1/2, 1/3, 2 or 3 times it. The search takes its answer only when the fit at the new period has the higher SNR. Where the survey pages say a periodogram peak is an alias, or draw the periodogram "without aliases", this is the decision behind it.'),
      h('div', { class: 'grid2', style: 'grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-top:6px' },
        sel('aShown', 'Show the planet at', A.cls, ALIAS_SHOWN.map((s, i) => [i, i ? `${s} (an alias)` : 'P (its true period)']), (v) => { A.cls = Number(v); run(); }, 'The period the signal is shown to the network at, in units of its true period P.'),
        h('label', { title: 'The signal-to-noise of all its transits together (7 to 40, as in training).' }, 'SNR', h('input', { id: 'aSnr', type: 'number', min: 5, max: 60, step: 1, inputmode: 'numeric', value: A.snr, onchange: (e) => { const v = Number(e.target.value); if (v >= 5 && v <= 60) { A.snr = v; run(); } else e.target.value = A.snr; } })),
        sel('aData', 'Light curve', A.data, [['synthetic', 'Simulated noise'], ['real', 'Real TESS (held out, 3 MB)']], (v) => { A.data = v; run(); }, 'What the planet is injected into.'),
        sel('aNet', 'Network', A.which, [['shipped', 'Shipped (180,000 examples)'], ...(A.trained ? [['trained', 'Yours, trained above']] : [])], (v) => { A.which = v; run(); }, 'Train a period-alias network in the Train card to compare it with the shipped one.')),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn primary', id: 'aNew', onclick: () => { A.seed++; run(); } }, 'Another planet'),
        h('span', { class: 'status', id: 'aStatus', role: 'status', 'aria-live': 'polite', style: 'margin:0' })),
      h('div', { id: 'aAnswer' }, answer()),
      h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:6px;margin-top:8px' },
        VIEWS.map((v, k) => h('figure', { style: 'margin:0', title: v[1] }, h('canvas', { id: `aFold${k}`, style: 'width:100%;height:150px;display:block', role: 'img', 'aria-label': `${v[0]}: the fold the network reads${v[1] ? `; ${v[1]}` : ''}` })))),
      h('p', { class: 'hint', style: 'margin-top:8px' }, 'What to look for. At the true period the dip is in every fold of the epochs and nowhere off the transit. Shown at twice the period, a second dip sits half an orbit on. At three times, dips a third and two thirds on. Shown at half the period, the even or the odd epochs are flat. At a third, two of the three folds by epoch are flat. Flux is in units of a bin\'s error (σ, compressed beyond ±4σ), as the network reads it; empty bins are left out.'));
    if (A.ex) drawFolds();
  }

  let resized = 0;
  addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(() => { if (A.ex) drawFolds(); }, 150); });
  draw(); run();
  if (location.hash === '#alias') requestAnimationFrame(() => card.scrollIntoView()); // the survey page links here
}
