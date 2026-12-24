// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The Classifier page: trains the event network (src/core/nn.js) in Web Workers (src/core/nntrain.js: every step each
// worker returns the gradient of its share of the batch on examples it makes itself, src/core/mlsets.js), shows the
// loss, validates the trained network on light curves it never saw (recovery against the SNR of one transit, at 1%
// false alarms), and saves the model (.eslm). The same card trains the alias network (a period against 2, 3, 1/2 and
// 1/3 of it), validated by a table of its answers; the Period aliases card (alias.js) shows what that network sees.
// UI only.
import { createNet, getVector, encodeModel, paramCount } from '../core/nn.js';
import { trainParallel } from '../core/nntrain.js';
import { EVENT, ALIAS } from '../core/mlsets.js';
import { EVENT_SPEC, ALIAS_SPEC, recoveryBySnr } from '../core/vetnet.js';
import { VALIDATION, ALIAS_VALIDATION, ALIAS_SHOWN, SNR_NOTE, decodeCarriers, splitCarriers, trainingOptions, validationOf, aliasValidationOf, validationCsv as csvOf } from '../core/vettrain.js';
import { mountAlias } from './alias.js';
import { renderPanel, fitCanvas, PHOT_THEME, PHOT_PRINT } from '../photometry/plots.js';

const ROOT = document.querySelector('meta[name="esl-root"]').content, $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v === true) el.setAttribute(k, ''); else if (v !== false && v != null) el.setAttribute(k, v); } for (const c of kids.flat()) if (c != null) el.append(c); return el; };
const T = window.eslClassifier = { busy: false, stop: false, net: null, history: [], recovery: null, validation: null, result: null, carriers: null, opts: { workers: Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)), steps: 3000, batch: 64, data: 'synthetic', task: 'event' } };
// what each network trains with by default: the alias network is six times larger and its examples fold a whole light curve
const TASK = { event: { spec: EVENT_SPEC, steps: 3000, batch: 64, file: 'event-model.eslm' }, alias: { spec: ALIAS_SPEC, steps: 1500, batch: 32, file: 'alias-model.eslm' } };

function makeWorker(task, seed, carriers, held) {
  const w = new Worker(new URL('./train.worker.js', import.meta.url), { type: 'module' }), wait = new Map(); let id = 0;
  w.onmessage = (ev) => { const f = wait.get(ev.data.id); wait.delete(ev.data.id); f(ev.data); };
  const call = (m) => new Promise((ok) => { m.id = ++id; wait.set(m.id, ok); w.postMessage(m); });
  const opts = task === 'alias' ? {} : trainingOptions(!!carriers), snr = task === 'alias' ? ALIAS_VALIDATION.snr : VALIDATION.snr;
  const ready = call({ type: 'init', task, spec: TASK[task].spec, seed, carriers, opts, validation: { carriers: held, opts: { ...opts, snr } } });
  return { ready, step: (weights, n) => call({ type: 'step', weights, n }), score: (weights, n) => call({ type: 'score', weights, n }), validate: (weights, n) => call({ type: 'validate', weights, n }), close: () => w.terminate() };
}

/** The real light curves (public/ml/carriers.*, tools/ml/build_pack.mjs), or null when the site has none. */
async function loadCarriers() {
  if (T.carriers) return T.carriers;
  try {
    const idx = await (await fetch(`${ROOT}ml/carriers.json`)).json(), bin = await (await fetch(`${ROOT}ml/carriers.bin`)).arrayBuffer();
    T.carriers = decodeCarriers(idx, bin);
  } catch { T.carriers = null; }
  return T.carriers;
}

async function train() {
  const O = T.opts, task = T.task = O.task; T.busy = true; T.stop = false; T.history = []; T.recovery = null; T.validation = null; T.result = null;
  render();
  const status = (s) => { $('stTrain').textContent = s; };
  const all = O.data === 'real' ? await loadCarriers() : null;
  // every fourth real light curve (each is another star) is kept out of training, for the validation
  const { train: carriers, held } = all ? splitCarriers(all) : { train: null, held: null };
  if (O.data === 'real' && !carriers) { status('The real light curves are not on this site: training on simulated noise.'); }
  const net = T.net = createNet(TASK[task].spec, { seed: 1 }), workers = Array.from({ length: O.workers }, (_, k) => makeWorker(task, 100 + k, carriers, held));
  if (task === 'alias') status('Preparing the light curves…');
  await Promise.all(workers.map((w) => w.ready));
  const t0 = performance.now();
  const check = async () => {
    const r = await workers[0].validate(getVector(net), task === 'alias' ? 300 : 2000);
    T.recovery = task === 'alias' ? { alias: aliasValidationOf(r.p, r.y, r.snr) } : recoveryBySnr(r.p, r.y, r.snr); drawRecovery();
  };
  const res = await trainParallel(net, workers, { steps: O.steps, batch: O.batch, every: 25, stop: () => T.stop, onStep: (s) => {
    T.history.push(s); drawLoss();
    status(`Step ${s.step} of ${O.steps}: loss ${s.loss.toFixed(3)}, ${(100 * s.accuracy).toFixed(1)}% of the batch right, ${Math.round((s.step * O.batch) / ((performance.now() - t0) / 1000)).toLocaleString()} examples a second on ${O.workers} workers`);
    if (s.step % 500 === 0) check();
  } });
  const sec = (performance.now() - t0) / 1000;
  // the validation: new examples from the held-out light curves, shared over the workers
  const nVal = task === 'alias' ? ALIAS_VALIDATION.n : VALIDATION.n;
  status(`Validating on ${nVal.toLocaleString()} new examples…`);
  const per = Math.ceil(nVal / workers.length), w = getVector(net), parts = await Promise.all(workers.map((x) => x.validate(w, per)));
  const cat = (k, A) => { const out = new A(parts.reduce((a, r) => a + r[k].length, 0)); let o = 0; for (const r of parts) { out.set(r[k], o); o += r[k].length; } return out; };
  const vp = cat('p', Float32Array), vy = cat('y', Uint8Array), vs = cat('snr', Float32Array);
  T.result = { steps: res.steps, examples: res.examples, seconds: sec, loss: res.loss };
  const date = new Date().toISOString().slice(0, 10), on = carriers ? `${carriers.length} TESS sectors with injections` : 'simulated noise with injections';
  if (task === 'alias') {
    T.validation = { alias: aliasValidationOf(vp, vy, vs, { held: held && held.length, train: carriers && carriers.length }) }; T.recovery = T.validation;
    net.metaOut = { task: 'alias', name: `alias, trained in the browser ${date}`, classes: ALIAS.classes, trained_on: on, examples: res.examples, validation: { accuracy: T.validation.alias.accuracy, confusion: T.validation.alias.confusion } };
    window.eslAlias?.useTrained(net); // the Period aliases card can show this network's answers
  } else {
  T.recovery = recoveryBySnr(vp, vy, vs);
  T.validation = validationOf(vp, vy, vs, { held: held && held.length, train: carriers && carriers.length });
  net.metaOut = { task: 'event', name: `event, trained in the browser ${new Date().toISOString().slice(0, 10)}`, classes: ['no transit', 'transit'], input: { bins: EVENT.bins, half: EVENT.half }, trained_on: on, examples: res.examples, recovery: T.recovery, validation: T.validation };
  }
  for (const w of workers) w.close();
  T.busy = false; render(); drawLoss(); drawRecovery(); drawValidation();
  $('stTrain').textContent = `${res.examples.toLocaleString()} examples in ${sec.toFixed(0)} s (${Math.round(res.examples / sec).toLocaleString()} a second); loss ${res.loss.toFixed(3)}.`;
}

function save() { saveFile(new Blob([encodeModel(T.net, T.net.metaOut)], { type: 'application/octet-stream' }), TASK[T.task || 'event'].file); }

function drawLoss() {
  const cv = $('cvLoss'); if (!cv) return;
  cv.style.display = T.history.length ? 'block' : 'none'; if (!T.history.length) return; // no empty frame before training
  const css = getComputedStyle(document.documentElement), ink = css.getPropertyValue('--fg').trim() || '#ddd', acc = css.getPropertyValue('--accent').trim() || '#6cf';
  const W = cv.width = cv.clientWidth * devicePixelRatio, H = cv.height = 180 * devicePixelRatio, g = cv.getContext('2d'), pad = 44 * devicePixelRatio;
  const ys = T.history.map((s) => s.loss), hi = Math.max(0.7, ...ys), x = (k) => pad + ((W - pad - 8) * k) / Math.max(1, T.opts.steps), y = (v) => H - pad * 0.7 - ((H - pad) * v) / hi;
  g.clearRect(0, 0, W, H); g.strokeStyle = ink; g.fillStyle = ink; g.font = `${12 * devicePixelRatio}px system-ui`; g.globalAlpha = 0.6;
  g.beginPath(); g.moveTo(pad, y(0)); g.lineTo(W - 8, y(0)); g.moveTo(pad, y(0)); g.lineTo(pad, y(hi)); g.stroke();
  g.fillText('0', pad - 14 * devicePixelRatio, y(0)); g.fillText(hi.toFixed(1), pad - 26 * devicePixelRatio, y(hi) + 10); g.fillText('Step', W / 2, H - 4); g.fillText(String(T.opts.steps), W - 40 * devicePixelRatio, H - 4);
  g.save(); g.translate(12 * devicePixelRatio, H / 2); g.rotate(-Math.PI / 2); g.fillText('Loss', 0, 0); g.restore();
  g.globalAlpha = 1; g.strokeStyle = acc; g.lineWidth = 2 * devicePixelRatio; g.beginPath(); T.history.forEach((s, i) => (i ? g.lineTo(x(s.step), y(s.loss)) : g.moveTo(x(s.step), y(s.loss)))); g.stroke();
}

function drawRecovery() {
  const el = $('recovery'); if (!el || !T.recovery) return;
  if (T.recovery.alias) { const A = T.recovery.alias; el.replaceChildren(aliasTable(A, 'Answered right'), h('p', { class: 'hint' }, `${A.examples.toLocaleString()} new signals from ${A.on}: ${(100 * A.accuracy).toFixed(1)}% given their true period.`)); return; }
  el.replaceChildren(h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'SNR of the transit'), ...T.recovery.bins.map((b) => h('th', {}, b.label)))),
    h('tbody', {}, h('tr', {}, h('td', {}, 'Recovered at 1% false alarms'), ...T.recovery.bins.map((b) => h('td', {}, b.n ? `${(100 * b.recall).toFixed(0)}% (${b.n})` : '—'))))))),
  h('p', { class: 'hint' }, `${(T.recovery.positives + T.recovery.negatives).toLocaleString()} new examples from light curves kept out of the training; the threshold (${T.recovery.threshold.toFixed(2)}) is the score 1% of the windows without a transit exceed.`));
}


// ---- validation: recovery against the SNR of one transit ----
const SNR_TEXT = SNR_NOTE;
function valPanel(V) {
  const B = V.bins.filter((b) => b.n > 0);
  return { x: B.map((b) => b.snr), series: [
    { y: B.map((b) => 100 * b.lo), color: PHOT_THEME.text, kind: 'line', size: 1, label: '95%' }, { y: B.map((b) => 100 * b.hi), color: PHOT_THEME.text, kind: 'line', size: 1 },
    { y: B.map((b) => 100 * b.recall), color: PHOT_THEME.model, kind: 'line', size: 1.5, label: 'recovered' }, { y: B.map((b) => 100 * b.recall), color: PHOT_THEME.model, kind: 'dots', size: 3 }],
    xLog: true, yRange: [0, 105], xLabel: 'SNR of one transit', yLabel: 'Transits recovered [%]', title: '1% false alarms' };
}
const printed = (P, th) => ({ ...P, series: P.series.map((q) => ({ ...q, color: q.color === PHOT_THEME.text ? th.text : th.model })) });
function drawValidation() {
  const el = $('validation'); if (!el) return;
  const V = T.validation; if (!V) { el.replaceChildren(); return; }
  if (V.alias) return drawAliasValidation(el, V.alias);
  const pct = (v) => (Number.isFinite(v) ? `${(100 * v).toFixed(0)}%` : '—');
  const cv = h('canvas', { id: 'cvVal', style: 'width:100%;height:260px;display:block', role: 'img', 'aria-label': 'Transits recovered at 1% false alarms against the SNR of one transit' });
  el.replaceChildren(h('h2', { style: 'margin-top:0' }, 'Validation'),
    h('p', { class: 'hint' }, `${V.examples.toLocaleString()} new examples (${V.positives.toLocaleString()} with a transit injected, ${V.negatives.toLocaleString()} without) from ${V.on}; trained on ${V.trained_on}. A transit counts as recovered when its score is above ${V.threshold.toFixed(2)}, the score that ${(100 * V.false_alarms).toFixed(1)}% of the windows without a transit exceed.`),
    cv,
    h('div', { class: 'tried', style: 'margin-top:8px;padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'valTable' },
      h('thead', {}, h('tr', {}, h('th', {}, 'SNR of one transit'), h('th', {}, 'transits'), h('th', {}, 'recovered'), h('th', {}, '95% interval'))),
      h('tbody', {}, V.bins.map((b) => h('tr', {}, h('td', {}, b.label), h('td', {}, String(b.n)), h('td', {}, pct(b.recall)), h('td', {}, b.n ? `${(100 * b.lo).toFixed(0)}–${(100 * b.hi).toFixed(0)}%` : '—'))))))),
    h('p', { class: 'hint', id: 'snrNote', style: 'margin-top:8px' }, SNR_TEXT),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'btn', id: 'bValFig', onclick: saveValidationFigure }, 'Save figure'),
      h('button', { class: 'btn', id: 'bValCsv', onclick: () => saveFile(new Blob([validationCsv()], { type: 'text/csv' }), 'classifier_validation.csv') }, 'Save numbers (CSV)')));
  const g = fitCanvas(cv, 260); renderPanel(g.ctx, g.W, g.H, valPanel(V), PHOT_THEME);
}
// ---- the alias network's validation: its answers by how the signal was shown ----
const pctOf = (v) => (Number.isFinite(v) ? `${(100 * v).toFixed(1)}%` : '—');
function aliasTable(A, label) {
  return h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Shown at'), ...A.by_class.map((r) => h('th', {}, r.shown)))),
    h('tbody', {}, h('tr', {}, h('td', {}, label), ...A.by_class.map((r) => h('td', {}, r.n ? `${pctOf(r.right)} (${r.n})` : '—')))))));
}
function drawAliasValidation(el, A) {
  const C = ALIAS.classes;
  el.replaceChildren(h('h2', { style: 'margin-top:0' }, 'Validation'),
    h('p', { class: 'hint' }, `${A.examples.toLocaleString()} new signals from ${A.on}, each shown at its true period P or at 2, 3, 1/2 or 1/3 of it; trained on ${A.trained_on}. ${(100 * A.accuracy).toFixed(1)}% get their true period back. Each row is how a signal was shown, each column what the network answered (the true period in units of the one shown); the diagonal is right. The shipped network gets 98.8% on held-out stars, the search's rules alone 85.0% (they have no case for a signal shown at P/3).`),
    h('div', { class: 'tried', style: 'padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', { id: 'aliasConfusion' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Shown at ↓ · answered →'), ...C.map((c) => h('th', {}, c)), h('th', {}, 'right'), h('th', {}, '95% interval'))),
      h('tbody', {}, A.confusion.map((row, i) => { const n = row.reduce((a, v) => a + v, 0), r = A.by_class[i];
        return h('tr', {}, h('td', {}, ALIAS_SHOWN[i]), ...row.map((v, j) => h('td', { style: j === i ? 'font-weight:600' : v ? 'color:var(--bad, #c0293b)' : '' }, n ? `${((100 * v) / n).toFixed(0)}%` : '—')), h('td', {}, pctOf(r.right)), h('td', {}, n ? `${(100 * r.lo).toFixed(0)}–${(100 * r.hi).toFixed(0)}%` : '—')); }))))),
    h('div', { class: 'tried', style: 'margin-top:8px;padding:0' }, h('div', { class: 'scroll xscroll', style: 'max-height:none' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'SNR of the signal'), h('th', {}, 'signals'), h('th', {}, 'right'), h('th', {}, '95% interval'))),
      h('tbody', {}, A.by_snr.map((b) => h('tr', {}, h('td', {}, b.label), h('td', {}, String(b.n)), h('td', {}, pctOf(b.right)), h('td', {}, b.n ? `${(100 * b.lo).toFixed(0)}–${(100 * b.hi).toFixed(0)}%` : '—'))))))),
    h('p', { class: 'hint', style: 'margin-top:8px' }, 'SNR here is the whole signal\'s: depth × √(points in transit) ÷ (σ × β), over every transit. Try the trained network on single signals in the Period aliases card below.'),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn', id: 'bValCsv', onclick: () => saveFile(new Blob([aliasCsv(A)], { type: 'text/csv' }), 'alias_validation.csv') }, 'Save numbers (CSV)')));
}
function aliasCsv(A) {
  const f = (v) => (Number.isFinite(v) ? v.toFixed(4) : '');
  return `# Alias network validation: ${A.examples} signals from ${A.on}; trained on ${A.trained_on}; accuracy ${f(A.accuracy)}\n# rows: the period a signal was shown at (P is its true period); answered_*: fraction answered each class (the true period in units of the one shown)\nshown_at,n,${ALIAS.classes.map((c) => `answered_${c}`).join(',')},right,right_lo95,right_hi95\n` +
    A.confusion.map((row, i) => { const n = row.reduce((a, v) => a + v, 0), r = A.by_class[i]; return [ALIAS_SHOWN[i], n, ...row.map((v) => f(n ? v / n : NaN)), f(r.right), f(r.lo), f(r.hi)].join(','); }).join('\n') + '\n';
}
function saveFile(blob, name) { const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); }
const validationCsv = () => csvOf(T.validation);
function saveValidationFigure() {
  const W = 1800, H = 900, scale = 2, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.save(); g.scale(scale, scale);
  const V = T.validation, P = printed(valPanel(V), PHOT_PRINT);
  renderPanel(g, W / scale, H / scale, { ...P, title: `Transit classifier, trained on ${V.trained_on}: recovery at 1% false alarms (${V.examples.toLocaleString()} examples from ${V.on})` }, PHOT_PRINT); g.restore();
  c.toBlob((b) => saveFile(b, 'classifier_validation.png'), 'image/png');
}

function render() {
  const O = T.opts, num = (id, label, k, min, max, title) => h('label', { title }, label, h('input', { type: 'number', id, min, max, step: 1, inputmode: 'numeric', value: O[k], disabled: T.busy, onchange: (e) => { const v = parseInt(e.target.value, 10); if (v >= min && v <= max) O[k] = v; else e.target.value = O[k]; } }));
  $('app').replaceChildren(h('div', { class: 'card', style: 'padding:12px 14px' },
    h('h2', { style: 'margin-top:0' }, 'Train'),
    h('p', { class: 'hint' }, O.task === 'alias'
      ? `The alias network (${paramCount(createNet(ALIAS_SPEC)).toLocaleString()} parameters) sees a signal as nine folds of the light curve, each ${EVENT.bins} bins over ±${EVENT.half} durations (the Period aliases card below draws them), and answers whether the true period is the one shown or 1/2, 1/3, 2 or 3 times it. Planets are injected at a period and shown at it or at one of its aliases. Each example folds a whole light curve, so this trains at a few hundred examples a second; the shipped network saw 180,000.`
      : `The network (${paramCount(createNet(EVENT_SPEC)).toLocaleString()} parameters) sees a dip as ${EVENT.bins} bins over ±${EVENT.half} trial durations: flux in units of a bin's error, how many points each bin holds, and which bins are empty. Its convolutions add up only bins with data, so a gap is not read as flux.`),
    h('div', { class: 'grid2', style: 'grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-top:6px' },
      h('label', { title: 'Which network to train.' }, 'Network', h('select', { id: 'tTask', disabled: T.busy, onchange: (e) => { O.task = e.target.value; O.steps = TASK[O.task].steps; O.batch = TASK[O.task].batch; T.show(); } }, h('option', { value: 'event', selected: O.task === 'event' }, 'Transit or noise (one dip)'), h('option', { value: 'alias', selected: O.task === 'alias' }, 'Period aliases (a signal)'))),
      h('label', { title: 'What the transits are injected into.' }, 'Light curves', h('select', { id: 'tData', disabled: T.busy, onchange: (e) => { O.data = e.target.value; } }, h('option', { value: 'synthetic', selected: O.data === 'synthetic' }, 'Simulated noise'), h('option', { value: 'real', selected: O.data === 'real' }, 'Real TESS light curves (3 MB)'))),
      num('tWorkers', 'Workers', 'workers', 1, 32, 'Each worker makes its own examples and returns a gradient every step.'),
      num('tSteps', 'Steps', 'steps', 50, 200000, 'Steps of the optimiser (Adam); each uses one batch.'),
      num('tBatch', 'Examples a step', 'batch', 8, 1024, 'Shared out over the workers.')),
    h('div', { class: 'row', style: 'margin-top:10px' },
      h('button', { class: 'btn primary', id: 'bTrain', disabled: T.busy, onclick: () => train().catch((err) => { T.busy = false; render(); $('stTrain').textContent = String(err.message || err); }) }, 'Train'),
      h('button', { class: 'btn', id: 'bStop', disabled: !T.busy, onclick: () => { T.stop = true; } }, 'Stop'),
      h('button', { class: 'btn', id: 'bSave', disabled: T.busy || !T.result, title: 'The model as a file (.eslm). Photometry\'s transit search takes it under "Use my own model", for either network', onclick: save }, 'Save model'),
      h('span', { class: 'status', id: 'stTrain', role: 'status', 'aria-live': 'polite', style: 'margin:0' })),
    h('canvas', { id: 'cvLoss', style: `width:100%;height:180px;margin-top:10px;display:${T.history.length ? 'block' : 'none'}`, role: 'img', 'aria-label': 'Loss against step' }),
    h('div', { id: 'recovery', style: 'margin-top:8px;overflow-x:auto' })),
    h('div', { class: 'card', id: 'validation', style: `padding:12px 14px;margin-top:10px;display:${T.validation ? 'block' : 'none'}` }),
    aliasCard);
}
const aliasCard = h('div', { class: 'card', id: 'alias', style: 'padding:12px 14px;margin-top:10px' });
T.show = () => { render(); drawLoss(); drawRecovery(); drawValidation(); }; // for tests and the UI audit: the page redrawn from T
let resized = 0; // a phone turned, a window dragged: the canvases are redrawn at their new width, not stretched
addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(() => { drawLoss(); if (T.validation) drawValidation(); }, 150); });
render();
mountAlias(aliasCard, { root: ROOT, h, loadCarriers });
