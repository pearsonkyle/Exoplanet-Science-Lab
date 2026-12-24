// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Networks (src/core/nn.js) applied to the transit search: the decision between a period and its aliases, and the
// score of each transit of a signal. The host reads the model file (.eslm) and passes its bytes: no network here.
//
//   loadVetModel(bytes)         a model with its task ('alias' | 'event') checked
//   aliasProbabilities(net, L, sig)   the alias network's classes for a signal { per, t0, dur } in a prepared light curve
//   aliasResolver(net, opts)    a function with resolveAlias's signature for transitSearch's option resolveAlias
//   scoreTransits(net, L, sig)  the event network's score of every transit of a signal
import { decodeModel, forward, softmax } from './nn.js';
import { ALIAS, EVENT, aliasViews, eventWindow } from './mlsets.js';
import { refine, resolveAlias } from './transitsearch.js';

/** The model of an .eslm file's bytes; task: what it must be for ('alias', 'event'), checked against its meta. */
export function loadVetModel(bytes, task = null) {
  const net = decodeModel(bytes);
  if (task && net.meta.task !== task) throw new Error(`this model is for '${net.meta.task}', not '${task}'`);
  return net;
}

const kept = (L, keep) => {
  if (!keep) return L;
  const idx = []; for (let i = 0; i < L.t.length; i++) if (keep[i]) idx.push(i);
  return { t: Float64Array.from(idx, (i) => L.t[i]), f: Float64Array.from(idx, (i) => L.f[i]), sigma: Float64Array.from(idx, (i) => L.sigma[i]), noise: L.noise };
};

/** The alias network's answer for a signal { per, t0, dur } in the prepared light curve L (prepareSearch):
 * { p: probabilities of ALIAS.classes (the true period in units of this one), best (index) }. */
export function aliasProbabilities(net, L, sig, keep = null) {
  const K = kept(L, keep), V = aliasViews(K.t, K.f, K.sigma, sig.per, sig.t0, sig.dur, { beta: L.noise.beta(sig.dur) }), p = softmax(forward(net, V));
  let best = 0; for (let c = 1; c < p.length; c++) if (p[c] > p[best]) best = c;
  return { p, best };
}

/**
 * The alias decision by a network, for transitSearch({ resolveAlias }). The network proposes a period (the true one
 * in units of the present: 1/2, 1/3, 2, 3); the proposal is taken when its probability is at least minP and the
 * template fitted there (refine; for a longer period at each possible first transit) has a higher SNR than the
 * present one, which every true alias does (the same dips against fewer empty epochs, or more dips). Up to three
 * steps. rules: 'first' applies the search's rules (resolveAlias) and then the network to their result; 'none' the
 * network alone.
 */
export function aliasResolver(net, { minP = 0.5, rules = 'first' } = {}) {
  return (L, fit, opts = {}) => {
    let cur = fit, alias = 'none';
    if (rules === 'first') ({ fit: cur, alias } = resolveAlias(L, fit, opts));
    for (let round = 0; round < 3; round++) {
      const { p, best } = aliasProbabilities(net, L, cur, opts.keep);
      if (!best || p[best] < minP) break;
      const ratio = ALIAS.ratios[best], per = cur.per * ratio; if (per < (opts.pmin || 0.2)) break;
      let x = null;
      for (let j = 0; j < (ratio > 1 ? Math.round(ratio) : 1); j++) { const y = refine(L, per, cur.t0 + j * cur.per, cur.dur, opts); if (y && (!x || y.snr > x.snr)) x = y; }
      if (!x || !(x.snr > cur.snr)) break;
      cur = x; alias = `${alias === 'none' ? '' : alias + ', then '}${ALIAS.classes[best]} of ${alias === 'none' ? 'the strongest peak' : 'that'} (network, p ${p[best].toFixed(2)})`;
    }
    return { fit: cur, alias };
  };
}

/** The event network's score (probability of a transit) of every transit of a signal with data:
 * [{ epoch, tc, score, coverage }]. */
export function scoreTransits(net, L, sig, keep = null) {
  const K = kept(L, keep), out = [], beta = L.noise.beta(sig.dur);
  for (let e = Math.ceil((K.t[0] - sig.t0) / sig.per); sig.t0 + e * sig.per <= K.t[K.t.length - 1]; e++) {
    const tc = sig.t0 + e * sig.per, W = eventWindow(K.t, K.f, K.sigma, tc, sig.dur, { beta });
    if (W.s[2] < 0.2) continue;
    out.push({ epoch: e, tc, score: softmax(forward(net, W))[1], coverage: W.s[2] });
  }
  return out;
}

/** The event network the Classifier page trains and the search loads (chosen by tools/ml/experiments.mjs). */
export const EVENT_SPEC = { input: { channels: 2, length: 64, scalars: 3 }, layers: [
  { type: 'conv', out: 16, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 24, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 },
  { type: 'conv', out: 32, k: 3 }, { type: 'relu' }, { type: 'flatten' }, { type: 'scalars' }, { type: 'dense', out: 32 }, { type: 'relu' }, { type: 'dense', out: 2 }] };

/** The alias network the search loads (public/ml/alias.eslm; 'alias-flat' of tools/ml/alias.mjs) and the Classifier
 * page trains: nine folds of 2 channels × 64 bins, position kept. */
export const ALIAS_SPEC = { input: { channels: ALIAS.channels, length: EVENT.bins, scalars: 3 }, layers: [
  { type: 'conv', out: 32, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 48, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 },
  { type: 'conv', out: 48, k: 3 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'flatten' }, { type: 'scalars' }, { type: 'dense', out: 64 }, { type: 'relu' }, { type: 'dense', out: 5 }] };

/** The Wilson score interval of k successes in n trials (z = 1.96: 95%): [lo, hi]; [NaN, NaN] for n = 0. */
export function wilson(k, n, z = 1.96) {
  if (!(n > 0)) return [NaN, NaN];
  const p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, w = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - w), Math.min(1, c + w)];
}

/** What a scored set recovers: p (n × 2 probabilities), y, snr → { threshold (the score 1% of the negatives exceed),
 * false_alarms, negatives, positives, bins: [{ label, lo_snr, hi_snr, snr (the median of the bin's transits), recall,
 * lo, hi (its 95% Wilson interval), n }] by the transits' SNR }. */
export function recoveryBySnr(p, y, snr, fpr = 0.01, edges = [2, 4, 6, 8, 12, 1e9]) {
  const neg = []; for (let i = 0; i < y.length; i++) if (!y[i]) neg.push(p[2 * i + 1]); neg.sort((a, b) => a - b);
  const threshold = neg.length ? neg[Math.min(neg.length - 1, Math.floor((1 - fpr) * neg.length))] : 0.5, bins = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    let hit = 0; const in_ = [];
    for (let i = 0; i < y.length; i++) if (y[i] && snr[i] >= edges[k] && snr[i] < edges[k + 1]) { in_.push(snr[i]); if (p[2 * i + 1] > threshold) hit++; }
    const n = in_.length, [lo, hi] = wilson(hit, n); in_.sort((a, b) => a - b);
    bins.push({ label: edges[k + 1] > 1e8 ? `${edges[k]}+` : `${edges[k]}–${edges[k + 1]}`, lo_snr: edges[k], hi_snr: edges[k + 1] > 1e8 ? null : edges[k + 1], snr: n ? in_[n >> 1] : NaN, recall: n ? hit / n : NaN, lo, hi, n });
  }
  return { threshold, false_alarms: neg.filter((v) => v > threshold).length / Math.max(1, neg.length), negatives: neg.length, positives: y.length - neg.length, bins };
}
