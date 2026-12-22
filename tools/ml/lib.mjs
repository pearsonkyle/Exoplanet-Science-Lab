// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Shared by the classifier's experiments (tools/ml/experiments.mjs, alias.mjs): the real light curves fetched by
// fetch_lc.mjs, carriers made of them, packs of examples, network specifications, scores.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { flatten, rng } from '../../src/core/lcprep.js';
import { noiseModel, prepareSearch, refine, resolveAlias } from '../../src/core/transitsearch.js';
import { EVENT, ALIAS, eventWindow, eventSample, aliasSample, syntheticCarrier, drawTransit, deepestDip } from '../../src/core/mlsets.js';

export const REPO = fileURLToPath(new URL('../../', import.meta.url)), LC = join(REPO, 'data-src/ml/lc');
const med = (a) => { const b = Float64Array.from(a).sort(); return b[b.length >> 1]; };

/** The stars of data-src/ml/lc: [{ tic, host, planets, sectors: [{ sector, t, f }] }], in the order of their TIC ids. */
export function loadStars() {
  return readdirSync(LC).filter((x) => x.endsWith('.json')).sort().map((x) => {
    const m = JSON.parse(readFileSync(join(LC, x), 'utf8'));
    for (const s of m.sectors) { const b = readFileSync(join(LC, s.file)), ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); s.t = new Float64Array(ab, 0, s.n); s.f = Float64Array.from(new Float32Array(ab, 8 * s.n, s.n)); }
    return m;
  });
}
/** Stars for training (7 in 10, by TIC id) and for testing: never the same star in both. */
export const isTest = (star) => star.tic % 10 >= 7;
const T14 = (p) => (p.t14 > 0 ? p.t14 : 0.2);
/** Distance (days) of time x from the nearest transit of any known planet or TOI of the star, in units of that planet's T14. */
export const nearest = (x, planets) => Math.min(...planets.map((p) => Math.abs(x - p.tmid - p.per * Math.round((x - p.tmid) / p.per)) / T14(p)), Infinity);
/** A sector with the known transits cut out (±1 T14): a carrier for injections { t, f, cadence, white }. */
export function carrierOf(sec, planets) {
  const keep = []; for (let i = 0; i < sec.t.length; i++) if (nearest(sec.t[i], planets) > 1) keep.push(i);
  const t = Float64Array.from(keep, (i) => sec.t[i]), f = Float64Array.from(keep, (i) => sec.f[i]), d = [];
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] < 3 / 1440) d.push(Math.abs(f[i] - f[i - 1]));
  return { t, f, cadence: 2 / 1440, white: (1.4826 * med(d)) / Math.SQRT2 };
}
/** A sector flattened as a search flattens it (nothing masked), with its noise: { t, f, sigma, beta, cadence }. */
export function flatOf(t, f, window = 1) {
  const flat = flatten(t, f, { window, breakTolerance: 0.5 }).flat, ok = []; for (let i = 0; i < flat.length; i++) if (Number.isFinite(flat[i])) ok.push(i);
  const T = Float64Array.from(ok, (i) => t[i]), F = Float64Array.from(ok, (i) => flat[i]), nz = noiseModel(T, F);
  return { t: T, f: F, sigma: nz.sigma, beta: nz.beta, cadence: 2 / 1440 };
}

// ---- packs of event examples ----
const B = EVENT.bins;
export function newPack(n) { const sab = (bytes) => new SharedArrayBuffer(bytes); return { n, X: new Float32Array(sab(8 * B * n)), M: new Uint8Array(sab(B * n)), S: new Float32Array(sab(12 * n)), Y: new Uint8Array(sab(n)), snr: new Float32Array(sab(4 * n)), k: new Uint8Array(sab(n)) }; }
export function put(P, i, s) { P.X.set(s.x, 2 * B * i); P.M.set(s.m, B * i); P.S.set(s.s, 3 * i); P.Y[i] = s.y; P.snr[i] = s.snr ?? 0; P.k[i] = s.k ?? 1; }
/** Example i of a pack as the network's input. input: 'full' (flux, weight, mask, scalars), 'nomask' (gaps read as
 * zeros), 'interp' (the 2018 input: one channel, the flux interpolated across the gaps, nothing else). */
export function sampleOf(P, i, input = 'full') {
  // copies: typed arrays on shared memory run several times slower in the network's loops
  const x = P.X.slice(2 * B * i, 2 * B * (i + 1)), m = P.M.slice(B * i, B * (i + 1)), y = P.Y[i];
  if (input === 'full') return { x, m, s: P.S.slice(3 * i, 3 * i + 3), y };
  if (input === 'nomask') return { x, s: P.S.slice(3 * i, 3 * i + 3), y };
  const v = new Float32Array(B); let last = -1;
  for (let b = 0; b < B; b++) if (m[b]) { v[b] = x[b]; if (last < 0) for (let q = 0; q < b; q++) v[q] = x[b]; else for (let q = last + 1; q < b; q++) v[q] = x[last] + ((x[b] - x[last]) * (q - last)) / (b - last); last = b; }
  if (last >= 0) for (let q = last + 1; q < B; q++) v[q] = x[last];
  return { x: v, y };
}

/** Examples of one kind (in a worker): 'white' (the 2018 conditions: white noise, 2 min, no gaps, the window centred),
 * 'aug' (white and correlated noise, three cadences, gaps, trial times off, hard negatives), 'real' / 'real-test'
 * (injections into the real light curves of the training / the test stars, flattened after the injection),
 * 'transits' (the real transits of the test stars' confirmed planets, and windows of the same stars away from any). */
export function generate(kind, seed, n) {
  const rand = rng(seed), out = [], thin = kind.endsWith('-thin') ? 0.4 : 0; kind = kind.replace('-thin', '');
  if (kind === 'white' || kind === 'aug' || kind === 'aug-test') {
    const cs = []; for (let k = 0; k < 12; k++) { const white = 3e-4 * 8 ** rand(); cs.push(syntheticCarrier(rand, kind === 'white' ? { white, gaps: [] } : { white, red: k % 2 ? 0.3 * white : 0, tau: 0.08 })); }
    const o = kind === 'white' ? { rebins: [1], gaps: false, jitter: 0, durRange: [1, 1] } : { hard: 0.3, thin };
    for (let i = 0; i < n; i++) { const s = eventSample(rand, cs[Math.floor(rand() * cs.length)], o); s.k = s.truth.k; out.push(s); }
    return out;
  }
  if (kind.startsWith('alias')) return generateAlias(kind, rand, n);
  const stars = loadStars().filter((s) => (kind === 'real' ? !isTest(s) : isTest(s)));
  if (kind === 'real' || kind === 'real-test') {
    const cs = stars.flatMap((s) => s.sectors.map((sec) => carrierOf(sec, s.planets))).filter((c) => c.t.length > 3000 && c.white > 0);
    for (let i = 0; i < n; i++) { let s = null; while (!s) { try { s = eventSample(rand, cs[Math.floor(rand() * cs.length)], { window: [0.5, 1.5], hard: 0.5, thin }); } catch { /* another carrier */ } } s.k = s.truth.k; out.push(s); }
    return out;
  }
  // real transits
  for (const st of stars) for (const sec of st.sectors) {
    const conf = st.planets.filter((p) => !p.candidate && p.rprs > 0 && p.t14 > 0); if (!conf.length) continue;
    const L = flatOf(sec.t, sec.f, Math.min(1.5, Math.max(0.5, 3 * Math.max(...conf.map((p) => p.t14))))), t = L.t, a = t[0], b = t[t.length - 1];
    for (const p of conf) for (let e = Math.ceil((a - p.tmid) / p.per); p.tmid + e * p.per < b; e++) {
      const tc = p.tmid + e * p.per; if (st.planets.some((q) => q !== p && Math.abs(tc - q.tmid - q.per * Math.round((tc - q.tmid) / q.per)) < 1.5 * (T14(q) + p.t14))) continue;
      let nIn = 0; for (let i = 0; i < t.length; i++) if (Math.abs(t[i] - tc) < 0.5 * p.t14) nIn++;
      if (nIn < 0.35 * (p.t14 / L.cadence)) continue;
      const dur = p.t14 * 0.6 * (1.6 / 0.6) ** rand(), W = eventWindow(t, L.f, L.sigma, tc + 0.3 * (2 * rand() - 1) * p.t14, dur, { beta: L.beta(dur) });
      out.push({ x: W.x, m: W.m, s: W.s, y: 1, snr: (p.rprs ** 2 * Math.sqrt(nIn)) / (med(L.sigma.subarray(0, 500)) * L.beta(p.t14)), k: 1 });
    }
    for (let q = 0; q < 12; q++) { // windows away from every known transit (3 T14 at least), half at the deepest dip nearby
      const dur = drawTransit(rand, { rho: 0.5 * 4 ** rand() }).t14 * 0.6 * (1.6 / 0.6) ** rand(); let tc = a + 0.5 + rand() * (b - a - 1);
      if (q % 2) tc = deepestDip(t, L.f, dur, tc - 0.75, tc + 0.75);
      if (nearest(tc, st.planets) < 3 + (0.5 * dur) / 0.05) continue;
      const W = eventWindow(t, L.f, L.sigma, tc, dur, { beta: L.beta(dur) }); if (W.s[2] < 0.2) continue;
      out.push({ x: W.x, m: W.m, s: W.s, y: 0, snr: 0, k: 1 });
    }
  }
  return out;
}

/** What the search's rules make of a signal presented at (pc, t0, dur) in the light curve (t, f): the period after
 * refine and resolveAlias, or NaN. */
export function rulePeriod(t, f, pc, t0, dur) {
  const L = prepareSearch(t, f), x = refine(L, pc, t0, dur); if (!x) return NaN;
  return resolveAlias(L, x, { pmin: 0.3 }).fit.per;
}
/** Alias examples: 'alias-synth' (synthetic noise), 'alias-real' (the training stars' sectors, known transits cut,
 * flattened), and the same with '-test' (other noise / the test stars), where the rules' answer is recorded too. */
function generateAlias(kind, rand, n) {
  const test = kind.endsWith('-test'), out = []; let cs;
  if (kind.startsWith('alias-synth')) {
    cs = Array.from({ length: 8 }, (_, k) => { const white = 3e-4 * 8 ** rand(), c = syntheticCarrier(rand, { white, red: k % 2 ? 0.3 * white : 0, tau: 0.08 }), nz = noiseModel(c.t, c.f); return { ...c, sigma: nz.sigma, beta: nz.beta }; });
  } else {
    const secs = loadStars().filter((s) => isTest(s) === test).flatMap((s) => s.sectors.map((sec) => ({ sec, planets: s.planets }))).filter((x) => x.sec.n > 8000);
    cs = Array.from({ length: Math.min(30, secs.length) }, () => { const x = secs[Math.floor(rand() * secs.length)], c = carrierOf(x.sec, x.planets); return flatOf(c.t, c.f, 1); });
  }
  for (let i = 0; i < n; i++) {
    const c = cs[Math.floor(rand() * cs.length)]; let s = null; try { s = aliasSample(rand, c, { keep: test }); } catch { i--; continue; }
    const o = { x: s.x, s: s.s, y: s.y, snr: s.snr };
    if (test) { const per = rulePeriod(c.t, s.f, s.truth.pc, s.truth.t0, s.truth.dur); o.k = Math.abs(per / s.truth.per - 1) < 0.01 ? 1 : 0; }
    out.push(o);
  }
  return out;
}
export function newAliasPack(n) { const sab = (bytes) => new SharedArrayBuffer(bytes), W = ALIAS.channels * B; return { n, W, X: new Float32Array(sab(4 * W * n)), S: new Float32Array(sab(12 * n)), Y: new Uint8Array(sab(n)), snr: new Float32Array(sab(4 * n)), k: new Uint8Array(sab(n)) }; }
export function putAlias(P, i, s) { P.X.set(s.x, P.W * i); P.S.set(s.s, 3 * i); P.Y[i] = s.y; P.snr[i] = s.snr ?? 0; P.k[i] = s.k ?? 0; }
const afull = { channels: ALIAS.channels, length: B, scalars: 3 };
export const ALIAS_MODELS = {
  'alias-flat': { input: afull, layers: [{ type: 'conv', out: 32, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 48, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 48, k: 3 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'flatten' }, { type: 'scalars' }, { type: 'dense', out: 64 }, { type: 'relu' }, { type: 'dense', out: 5 }] },
  'alias-pool': { input: afull, layers: [{ type: 'conv', out: 32, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 48, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 64, k: 3 }, { type: 'relu' }, { type: 'gpool' }, { type: 'scalars' }, { type: 'dense', out: 64 }, { type: 'relu' }, { type: 'dense', out: 5 }] },
};

/** A pack with each bin with data dropped with probability `frac` (the 2018 paper's feature loss): gaps scattered
 * through the window; the fraction of bins with data (the third scalar) follows. */
export function dropBins(P, frac, seed = 1) {
  const rand = rng(seed), Q = newPack(P.n); Q.X.set(P.X); Q.M.set(P.M); Q.S.set(P.S); Q.Y.set(P.Y); Q.snr.set(P.snr); Q.k.set(P.k);
  for (let i = 0; i < P.n; i++) { let cov = 0; for (let b = 0; b < B; b++) { if (Q.M[B * i + b] && rand() < frac) { Q.M[B * i + b] = 0; Q.X[2 * B * i + b] = 0; Q.X[2 * B * i + B + b] = 0; } cov += Q.M[B * i + b]; } Q.S[3 * i + 2] = cov / B; }
  return Q;
}

// ---- networks ----
const R = { type: 'relu' }, d2018 = [{ type: 'dense', out: 64 }, R, { type: 'dense', out: 32 }, R, { type: 'dense', out: 8 }, R];
const full = { channels: 2, length: B, scalars: 3 }, c = (out, k) => ({ type: 'conv', out, k }), P2 = { type: 'pool', k: 2 }, tail = (h, classes = 2) => [{ type: 'gpool' }, { type: 'scalars' }, { type: 'dense', out: h }, R, { type: 'dense', out: classes }];
export const MODELS = {
  'mlp-2018': { input: 'interp', spec: { input: { channels: 1, length: B }, layers: [{ type: 'flatten' }, ...d2018, { type: 'dense', out: 2 }] } },
  'cnn-2018': { input: 'interp', spec: { input: { channels: 1, length: B }, layers: [c(8, 5), R, P2, c(8, 5), R, P2, { type: 'flatten' }, ...d2018, { type: 'dense', out: 2 }] } },
  'masked-s, mask off': { input: 'nomask', spec: { input: full, layers: [c(16, 5), R, P2, c(24, 5), R, P2, c(32, 3), R, ...tail(32)] } },
  'masked-s': { input: 'full', spec: { input: full, layers: [c(16, 5), R, P2, c(24, 5), R, P2, c(32, 3), R, ...tail(32)] } },
  'masked-m': { input: 'full', spec: { input: full, layers: [c(24, 5), R, P2, c(48, 5), R, P2, c(64, 3), R, ...tail(64)] } },
  'masked-s-flat': { input: 'full', spec: { input: full, layers: [c(16, 5), R, P2, c(24, 5), R, P2, c(32, 3), R, { type: 'flatten' }, { type: 'scalars' }, { type: 'dense', out: 32 }, R, { type: 'dense', out: 2 }] } },
  'masked-m-flat': { input: 'full', spec: { input: full, layers: [c(24, 5), R, P2, c(48, 5), R, P2, c(64, 3), R, P2, { type: 'flatten' }, { type: 'scalars' }, { type: 'dense', out: 64 }, R, { type: 'dense', out: 2 }] } },
  'masked-deep': { input: 'full', spec: { input: full, layers: [c(16, 5), R, c(16, 5), R, P2, c(32, 5), R, c(32, 3), R, P2, c(48, 3), R, ...tail(48)] } },
};

// ---- scores ----
/** Area under the ROC curve of scores (Float32Array) against labels (1 / 0), by ranks. */
export function auc(score, y) {
  const idx = [...score.keys()].sort((a, b) => score[a] - score[b]); let r = 0, pos = 0;
  for (let i = 0; i < idx.length;) { let j = i; while (j < idx.length && score[idx[j]] === score[idx[i]]) j++; for (let q = i; q < j; q++) if (y[idx[q]]) { r += (i + j + 1) / 2; pos++; } i = j; }
  const neg = idx.length - pos; return (r - (pos * (pos + 1)) / 2) / (pos * neg);
}
/** The score that the fraction `fpr` of the negatives exceed. */
export function threshold(score, y, fpr = 0.01) { const neg = []; for (let i = 0; i < y.length; i++) if (!y[i]) neg.push(score[i]); neg.sort((a, b) => a - b); return neg[Math.min(neg.length - 1, Math.floor((1 - fpr) * neg.length))]; }
/** The fraction of the positives passing `sel` that score over thr: [fraction, count]. */
export function recall(score, P, thr, sel = () => true) { let n = 0, h = 0; for (let i = 0; i < P.n; i++) if (P.Y[i] && sel(i)) { n++; if (score[i] > thr) h++; } return [n ? h / n : NaN, n]; }

/** Jobs run in workers (tools/ml/worker.mjs), `threads` at a time; resolves with their results in order. */
export function runJobs(jobs, threads = 14, onDone = () => {}) {
  return new Promise((resolve, reject) => {
    const res = new Array(jobs.length); let next = 0, live = 0, done = 0;
    const go = () => {
      while (live < threads && next < jobs.length) {
        const k = next++; live++;
        const w = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: jobs[k] });
        w.once('message', (m) => { res[k] = m; live--; done++; onDone(k, m); w.terminate(); if (done === jobs.length) resolve(res); else go(); });
        w.once('error', reject);
      }
    };
    go();
  });
}
