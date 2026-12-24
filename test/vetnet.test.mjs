// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The networks in the transit search (src/core/vetnet.js, src/core/searchapi.js `classifier`): the alias views against
// what a noise-free planet must show in them; the shipped models (public/ml/alias.eslm, event.eslm; trained by
// tools/ml/, numbers on real stars in docs/guide/validation.md "Neural vetting") on simulated light curves: a planet
// presented at a third of its period, which the rules leave there, is brought to its period; the right period is left
// alone; transits score high and an ephemeris on noise low; the search with the networks reports the same planet.
import { readFileSync } from 'node:fs';
import { ALIAS, EVENT, aliasViews, foldWindow, injectTransit, withGeometry, syntheticCarrier } from '../src/core/mlsets.js';
import { prepareSearch, refine, resolveAlias } from '../src/core/transitsearch.js';
import { loadVetModel, aliasResolver, aliasProbabilities, scoreTransits, recoveryBySnr, wilson } from '../src/core/vetnet.js';
import { searchLightCurve } from '../src/core/searchapi.js';
import { rng } from '../src/core/lcprep.js';
import { forward, softmax } from '../src/core/nn.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const bytes = (f) => new Uint8Array(readFileSync(new URL(`../public/ml/${f}`, import.meta.url)));
const P = withGeometry({ per: 3.1, rprs: 0.05, b: 0.2, ars: 9, tmid: 1.3, ecc: 0, omega: 90, ldLaw: 'quadratic', ld: [0.4, 0.2] });

// ---- 1. the alias views of a noise-free planet ----
{
  const t = Float64Array.from({ length: 19000 }, (_, i) => i * (2 / 1440)), f = injectTransit(t, new Float64Array(t.length).fill(1), P);
  const dip = (per, t0, o) => Math.min(...foldWindow(t, f, 1e-3, per, t0, P.t14, o).flux.filter(Number.isFinite));
  const at2P = { half: dip(2 * P.per, P.tmid, { phase: 0.5 }), third: dip(2 * P.per, P.tmid, { phase: 1 / 3 }) }, atHalf = { even: dip(P.per / 2, P.tmid, { mod: 2, rem: 0 }), odd: dip(P.per / 2, P.tmid, { mod: 2, rem: 1 }) };
  const at3rd = [0, 1, 2].map((rem) => dip(P.per / 3, P.tmid, { mod: 3, rem })), V = aliasViews(t, f, 1e-3, P.per, P.tmid, P.t14);
  const full = dip(P.per, P.tmid, {});
  check('alias views of a noise-free planet: shown at 2P the dip is also half an orbit on; at P/2 only every other epoch has it; at P/3 one epoch in three', Math.abs(at2P.half - full) < 2e-5 && at2P.third === 0 && Math.abs(atHalf.even - full) < 2e-5 && atHalf.odd === 0 && Math.abs(at3rd[0] - full) < 2e-5 && at3rd[1] === 0 && at3rd[2] === 0 && V.x.length === ALIAS.channels * EVENT.bins,
    `depth ${(-full * 1e6).toFixed(0)} ppm; at 2P half an orbit on ${(-at2P.half * 1e6).toFixed(0)}, a third on ${(-at2P.third * 1e6).toFixed(0)}; at P/2 even ${(-atHalf.even * 1e6).toFixed(0)}, odd ${(-atHalf.odd * 1e6).toFixed(0)}; at P/3 ${at3rd.map((v) => (-v * 1e6).toFixed(0)).join(', ')}`);
}

// ---- 2. the alias network on simulated planets: from P/3 (which the rules leave), from 2P, and at P ----
const alias = loadVetModel(bytes('alias.eslm'), 'alias'), event = loadVetModel(bytes('event.eslm'), 'event');
{
  const rand = rng(31), res = aliasResolver(alias), tally = { 'P/3': [0, 0, 0], '2P': [0, 0, 0], P: [0, 0, 0] }; let lower = 0;
  for (let k = 0; k < 24; k++) {
    const c = syntheticCarrier(rand, { white: 6e-4 * (1 + rand()) }), per = 1.5 + 4 * rand(), p = withGeometry({ ...P, per, ars: 5 + 2.2 * per, rprs: 0.03 + 0.02 * rand(), tmid: rand() * per }), L = prepareSearch(c.t, injectTransit(c.t, c.f, p, { exptime: c.cadence }));
    for (const [shown, pc] of [['P/3', per / 3], ['2P', 2 * per], ['P', per]]) {
      const start = refine(L, pc, p.tmid, p.t14); if (!start) continue;
      const a = resolveAlias(L, start, { pmin: 0.3 }).fit, b = res(L, start, { pmin: 0.3 }).fit, same = (x) => Math.abs(x.per / per - 1) < 0.01;
      tally[shown][0]++; if (same(a)) tally[shown][1]++; if (same(b)) tally[shown][2]++; if (b.snr < a.snr - 1e-9) lower++;
    }
  }
  check('alias network after the rules, 24 simulated planets (SNR 25 to 110): from P/3 the period is found where the rules leave it; from 2P and at P nothing is lost; the SNR never falls', tally['P/3'][2] >= 22 && tally['P/3'][1] === 0 && tally['2P'][2] >= tally['2P'][1] && tally.P[2] === tally.P[0] && !lower,
    Object.entries(tally).map(([k, [n, a, b]]) => `shown at ${k}: rules ${a}/${n}, with the network ${b}/${n}`).join('; '));
  let threw = false; try { loadVetModel(bytes('alias.eslm'), 'event'); } catch { threw = true; }
  check('a model for another task is refused', threw);
}

// ---- 3. the event network: transits against an ephemeris on noise; and the search with both networks ----
{
  const rand = rng(8), c = syntheticCarrier(rand, { white: 8e-4 }), p = withGeometry({ ...P, rprs: 0.06 }), f = injectTransit(c.t, c.f, p, { exptime: c.cadence }), L = prepareSearch(c.t, f);
  const on = scoreTransits(event, L, { per: p.per, t0: p.tmid, dur: p.t14 }), off = scoreTransits(event, L, { per: p.per, t0: p.tmid + 0.5 * p.per, dur: p.t14 });
  const med = (a) => a.map((x) => x.score).sort((x, y) => x - y)[a.length >> 1], q = aliasProbabilities(alias, L, { per: p.per, t0: p.tmid, dur: p.t14 });
  check('event network: the transits of a planet (SNR about 11 each) score high, the same ephemeris half an orbit on scores low', med(on) > 0.9 && med(off) < 0.2 && on.length >= 7 && q.best === 0, `${on.length} transits, median score ${med(on).toFixed(3)}; half an orbit on ${med(off).toFixed(3)}; alias network: P with probability ${q.p[0].toFixed(3)}`);
  const plain = searchLightCurve({ t: c.t, f }, { flatten: false, pmax: 12, folds: false }), net = searchLightCurve({ t: c.t, f }, { flatten: false, pmax: 12, folds: false, classifier: { alias: bytes('alias.eslm'), event: bytes('event.eslm') } });
  const a = plain.found[0], b = net.found[0];
  check('search with the networks: the same planet at the same period, with a score for every transit', plain.found.length === 1 && net.found.length === 1 && Math.abs(a.period / p.per - 1) < 1e-3 && Math.abs(b.period - a.period) < 1e-6 && !a.ml && b.ml && b.ml.transits.length === b.transits && b.ml.median > 0.9 && b.verdict === a.verdict,
    `P ${b.period.toFixed(4)} d (true ${p.per}), ${b.verdict}; network: median ${b.ml.median}, ${b.ml.doubtful} of ${b.ml.transits.length} under 0.5`);
}
// ---- recovery against SNR: the intervals against scipy, the counting on a set made by hand ----
{
  // scipy.stats.binomtest(k, n).proportion_ci(0.95, 'wilson') (scipy 1.13; z = 1.959964 there, 1.96 here)
  const ref = [[8, 10, 0.4901624715, 0.9433178485], [50, 50, 0.9286524009, 1], [3, 200, 0.0051142378, 0.0431657288]];
  let d = 0; for (const [k, n, lo, hi] of ref) { const w = wilson(k, n); d = Math.max(d, Math.abs(w[0] - lo), Math.abs(w[1] - hi)); }
  // 200 windows without a transit scored 0.000 to 0.995 (so 1% of them exceed 0.99: the threshold); transits at SNR 3 score
  // 0.5 (lost), at SNR 7 half score 0.999, at SNR 20 all do
  const p = [], y = [], snr = [], add = (score, cls, s) => { p.push(1 - score, score); y.push(cls); snr.push(s); };
  for (let i = 0; i < 200; i++) add(i / 200, 0, 0);
  for (let i = 0; i < 40; i++) { add(0.5, 1, 3); add(i % 2 ? 0.999 : 0.2, 1, 7); add(0.999, 1, 20); }
  const R = recoveryBySnr(p, y, snr, 0.01, [2, 4, 6, 8, 12, 1e9]), b = Object.fromEntries(R.bins.map((q) => [q.label, q]));
  check('recovery against SNR: 95% intervals equal scipy\'s Wilson intervals; a set made by hand is counted as made (threshold at 1% of the negatives, recall and number per bin)',
    d < 1e-5 && Math.abs(R.threshold - 0.99) < 1e-9 && R.negatives === 200 && R.positives === 120 && R.false_alarms <= 0.01 && b['2–4'].recall === 0 && b['6–8'].recall === 0.5 && b['12+'].recall === 1 && b['4–6'].n === 0 && Number.isNaN(b['4–6'].recall) && b['6–8'].n === 40 && b['6–8'].snr === 7 && b['6–8'].lo < 0.5 && b['6–8'].hi > 0.5,
    `largest difference from scipy ${d.toExponential(1)}; threshold ${R.threshold}; SNR 6–8: ${b['6–8'].recall} (${b['6–8'].lo.toFixed(3)} to ${b['6–8'].hi.toFixed(3)}, n ${b['6–8'].n})`);
}

// ---- training with validation on one thread (scripts, MCP, Python), and the pieces the Classifier page shares ----
{
  const { trainEventModel, bytesBase64, decodeCarriers, splitCarriers, validationCsv, trainEventModelJson } = await import('../src/core/vettrain.js');
  const { base64Bytes } = await import('../src/core/searchapi.js');
  const r = await trainEventModel({ steps: 250, validate: 3000 }), b = Object.fromEntries(r.validation.bins.map((q) => [q.label, q])), back = loadVetModel(r.bytes, 'event');
  const rt = base64Bytes(bytesBase64(r.bytes)), same = rt.length === r.bytes.length && rt.every((v, i) => v === r.bytes[i]);
  const odd = [0, 1, 2, 3, 4, 5].map((n) => { const u = Uint8Array.from({ length: n }, (_, i) => 250 - i); return bytesBase64(u) === Buffer.from(u).toString('base64'); }).every(Boolean);
  const all = decodeCarriers(JSON.parse(readFileSync(new URL('../public/ml/carriers.json', import.meta.url), 'utf8')), new Uint8Array(readFileSync(new URL('../public/ml/carriers.bin', import.meta.url)))), S = splitCarriers(all);
  const sane = all.every((c) => c.t.length > 10000 && Math.abs((c.t[c.t.length - 1] - c.t[0]) / 27 - 1) < 0.2 && c.white > 1e-4 && c.white < 1e-2) && S.train.length === 18 && S.held.length === 6 && S.held.every((h) => !S.train.includes(h));
  let refused = 0; for (const o of [{ steps: 0 }, { validate: 10 }, { carriers: all.slice(0, 3) }]) { try { await trainEventModel(o); } catch { refused++; } }
  const j = await trainEventModelJson({ steps: 20, validate: 300 });
  check('training on one thread with validation: recovery rises with the SNR of one transit, false alarms at 1%; the model file is read back for the search; base64 round trip; the real light curves split 18 / 6 by star; bad options refused',
    r.examples === 16000 && r.validation.examples === 3000 && r.validation.false_alarms <= 0.012 && b['2–3'].recall < 0.35 && b['6–7'].recall > 0.6 && b['16–24'].recall > 0.95 && back.meta.validation.examples === 3000 && same && odd && sane && refused === 3
      && /snr_from,snr_to/.test(validationCsv(r.validation)) && loadVetModel(base64Bytes(j.model), 'event') && j.validation.bins.length === 11,
    `${r.examples} examples in ${r.seconds.toFixed(0)} s; recovered at SNR 2–3 ${(100 * b['2–3'].recall).toFixed(0)}%, 4–5 ${(100 * b['4–5'].recall).toFixed(0)}%, 6–7 ${(100 * b['6–7'].recall).toFixed(0)}%, 8–10 ${(100 * b['8–10'].recall).toFixed(0)}%, 16–24 ${(100 * b['16–24'].recall).toFixed(0)}%; ${r.bytes.length} bytes`);
}

// ---- the alias network on the Classifier page: its spec, examples, validation counts and the demo's signals ----
{
  const { ALIAS_SPEC } = await import('../src/core/vetnet.js');
  const { aliasExampleMaker, aliasValidationOf, aliasExample, flatCarrier, ALIAS_SHOWN } = await import('../src/core/vettrain.js');
  const shipped = loadVetModel(bytes('alias.eslm'), 'alias');
  check('ALIAS_SPEC is the shipped alias model\'s architecture', JSON.stringify(shipped.spec) === JSON.stringify(ALIAS_SPEC));
  // a confusion matrix written by hand: 2 signals of each class; class c answered c, except one P/2 answered P and one 3P answered 2P
  const y = [], p = [], snr = [];
  for (let c = 0; c < 5; c++) for (let k = 0; k < 2; k++) { const a = (c === 1 && k) ? 0 : (c === 4 && k) ? 3 : c, q = [0.1, 0.1, 0.1, 0.1, 0.1]; q[a] = 0.6; y.push(c); p.push(...q); snr.push(k ? 20 : 8); }
  const V = aliasValidationOf(Float32Array.from(p), Uint8Array.from(y), Float32Array.from(snr));
  check('alias validation counts a known confusion matrix', V.accuracy === 0.8 && V.confusion[1][0] === 1 && V.confusion[4][3] === 1 && V.by_class[1].right === 0.5 && V.by_class[1].shown === '2P' && V.by_snr[0].right === 1 && V.by_snr[2].right === 0.6,
    `accuracy ${V.accuracy}; by SNR ${V.by_snr.map((b) => b.right).join(', ')}`);
  const mk = aliasExampleMaker(11, null), ex = Array.from({ length: 300 }, mk), seen = new Set(ex.map((e) => e.y));
  const P2 = Array.from({ length: 300 }, () => 0), Y2 = new Uint8Array(300), S2 = new Float32Array(300), out = new Float32Array(1500);
  ex.forEach((e, i) => { out.set(softmax(forward(shipped, e)), 5 * i); Y2[i] = e.y; S2[i] = e.snr; });
  const A = aliasValidationOf(out, Y2, S2);
  check('alias examples in simulated noise: every class drawn, the right input size, and the shipped network gets them', seen.size === 5 && ex.every((e) => e.x.length === ALIAS.channels * EVENT.bins && e.snr >= 7 && e.snr <= 40) && A.accuracy > 0.95,
    `${(100 * A.accuracy).toFixed(1)}% of 300 (shown at ${ALIAS_SHOWN.join(', ')}: ${A.by_class.map((r) => (100 * r.right).toFixed(0) + '%').join(', ')})`);
  const c = syntheticCarrier(rng(3), { white: 1e-3 }), F = flatCarrier(c.t, c.f), r = rng(5), demo = [0, 1, 2, 3, 4].map((k) => aliasExample(r, F, { cls: k, snr: 20 }));
  check('the demo\'s signal is shown as asked, at the SNR asked', demo.every((e, k) => e.y === k && Math.abs(e.snr - 20) < 0.01 && Math.abs(e.truth.pc * ALIAS.ratios[k] / e.truth.per - 1) < 0.01),
    demo.map((e) => `${ALIAS_SHOWN[e.y]}: ${e.truth.per.toFixed(3)} d shown at ${e.truth.pc.toFixed(3)} d`).join('; '));
}

// ---- a user's model takes the place of the site's for its own task ----
{
  const c = syntheticCarrier(rng(77), { white: 6e-4 }), p = withGeometry({ ...P, rprs: 0.06 }), lc = { t: c.t, f: injectTransit(c.t, c.f, p) }, o = { pmin: 1, pmax: 8, max_planets: 1 };
  const site = searchLightCurve(lc, { ...o, classifier: { alias: bytes('alias.eslm'), event: bytes('event.eslm') } }).found[0];
  // each slot is empty but for `own`: what comes back is that model's work
  const both = searchLightCurve(lc, { ...o, classifier: { own: [bytes('alias.eslm'), bytes('event.eslm')] } }).found[0], ev = searchLightCurve(lc, { ...o, classifier: { own: bytes('event.eslm') } }).found[0];
  check('a model of the user\'s (`own`) is used for the task it was trained for, alias or event', site.ml.alias && JSON.stringify(both.ml) === JSON.stringify(site.ml) && ev.ml.median === site.ml.median && !ev.ml.alias, `alias read as ${both.ml.alias && both.ml.alias.true_period}, median score ${both.ml.median}`);
}
process.exit(ok ? 0 : 1);
