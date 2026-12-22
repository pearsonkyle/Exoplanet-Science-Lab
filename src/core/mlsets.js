// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Training sets for the transit classifier (src/core/nn.js): what the network sees of a dip, and labelled examples
// made by injecting transits into light curves. Seeded (rng of lcprep.js), so Node and a browser worker make the same
// set from the same seed. No DOM.
//
//   eventWindow     a dip as the network's input: the light curve around a trial mid-time, binned in units of the
//                   trial duration (64 bins over ±3 durations), so every cadence gives the same sequence; a bin
//                   without data is a gap in the mask, not a flux of zero
//   drawTransit / injectTransit   a planet from physically consistent priors (duration from the period and the
//                   stellar density), multiplied into a light curve with the exposure averaged
//   rebin / cutGaps the augmentations: longer exposures, missing stretches
//   syntheticCarrier a light curve of white and correlated noise to inject into, where there are no real ones
//   eventSample     one labelled example from a carrier: the transit injected (or not), the light curve rebinned,
//                   cut and measured as the search measures it, the window taken at a trial time and duration that
//                   are off by as much as a search's are
import { rng, flatten, durationT14 } from './lcprep.js';
import { makeTransit } from './transit.js';
import { aRstar, noiseModel } from './transitsearch.js';

/** The event window's shape: bins over ±half trial durations; SQUASH: flux in units of a bin's error is linear to
 * about ±SQUASH and logarithmic beyond (an eclipse of thousands of σ stays in range). */
export const EVENT = { bins: 64, half: 3, channels: 2, scalars: 3, squash: 4 };

const median = (a) => { const b = Float64Array.from(a).sort(), n = b.length; return n ? (n % 2 ? b[n >> 1] : 0.5 * (b[n / 2 - 1] + b[n / 2])) : NaN; };
const lowerBound = (t, v) => { let a = 0, b = t.length; while (a < b) { const c = (a + b) >> 1; if (t[c] < v) a = c + 1; else b = c; } return a; };
const gaussian = (rand) => () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };

/**
 * The network's view of a dip. t (days, sorted), f (flattened, ≈ 1), sigma (per point: an array, or one number), the
 * trial mid-time tc and duration dur (days). opts: bins, half, beta (the correlated-noise factor at this duration; 1).
 * Returns { x: Float32Array(2 × bins) (channel 0: the bin's mean flux − 1 over `scale`, squashed; channel 1: the
 * bin's points over the median count, at most 2), m (1 where the bin has data), s: [log10 duration (h), log10 of the
 * median points per bin, fraction of bins with data], flux (bin means − 1, NaN when empty), n (points per bin),
 * scale (the error of a typical bin: median σ × β / √(median count)), points }.
 */
export function eventWindow(t, f, sigma, tc, dur, { bins = EVENT.bins, half = EVENT.half, beta = 1 } = {}) {
  const n = new Float64Array(bins), sum = new Float64Array(bins), lo = tc - half * dur, w = (2 * half * dur) / bins, sg = [];
  for (let i = lowerBound(t, lo); i < t.length; i++) {
    const b = Math.floor((t[i] - lo) / w); if (b >= bins) break;
    if (b < 0 || !Number.isFinite(f[i])) continue;
    n[b]++; sum[b] += f[i] - 1; sg.push(typeof sigma === 'number' ? sigma : sigma[i]);
  }
  return finish(n, sum, sg, dur, beta, bins);
}

function finish(n, sum, sg, dur, beta, bins) {
  const x = new Float32Array(2 * bins), m = new Uint8Array(bins), flux = new Float64Array(bins).fill(NaN);
  const nbar = median(n.filter((v) => v > 0)), scale = sg.length ? (median(sg) * beta) / Math.sqrt(nbar) : NaN, Q = EVENT.squash; let cov = 0;
  for (let b = 0; b < bins; b++) if (n[b]) {
    flux[b] = sum[b] / n[b]; m[b] = 1; cov++;
    x[b] = scale > 0 ? Q * Math.asinh(flux[b] / scale / Q) : 0; x[bins + b] = Math.min(2, n[b] / nbar);
  }
  return { x, m, s: Float32Array.of(Math.log10(dur * 24), cov ? Math.log10(nbar) : 0, cov / bins), flux, n, scale, points: sg.length };
}

/**
 * The same view of a periodic signal: the light curve folded on (per, t0) and binned over ±half durations about the
 * phase `phase` (0: the transit; 0.5: half an orbit later), of the epochs e with e mod `mod` = `rem` (mod 2, rem 1: the
 * odd transits). The scale is this fold's own (the error of its typical bin), so a dip reads in its own σ.
 * Returns what eventWindow returns, and epochs (how many have data).
 */
export function foldWindow(t, f, sigma, per, t0, dur, { bins = EVENT.bins, half = EVENT.half, beta = 1, phase = 0, mod = 1, rem = 0 } = {}) {
  const n = new Float64Array(bins), sum = new Float64Array(bins), lo = half * dur, w = (2 * lo) / bins, sg = [], c0 = t0 + phase * per, ep = new Set();
  for (let i = 0; i < t.length; i++) {
    const e = Math.round((t[i] - c0) / per), dt = t[i] - c0 - e * per;
    if (dt < -lo || dt >= lo || !Number.isFinite(f[i])) continue;
    if (mod > 1 && ((e % mod) + mod) % mod !== rem) continue;
    const b = Math.min(bins - 1, Math.floor((dt + lo) / w));
    n[b]++; sum[b] += f[i] - 1; sg.push(typeof sigma === 'number' ? sigma : sigma[i]); ep.add(e);
  }
  return { ...finish(n, sum, sg, dur, beta, bins), epochs: ep.size };
}

/** The alias question: is the period found (Pc) the true one, or is the true period Pc/2, Pc/3, 2 Pc, 3 Pc?
 * classes[i] is the true period in units of Pc (ratios[i]). The network's input is nine folds (views), each a flux and
 * a weight channel: all transits; the even and the odd epochs (one of them empty: the true period is 2 Pc); the fold
 * half an orbit on (a dip there: Pc/2); a third and two thirds on (Pc/3); the epochs 0, 1, 2 mod 3 (3 Pc). */
export const ALIAS = { classes: ['P', 'P/2', 'P/3', '2P', '3P'], ratios: [1, 1 / 2, 1 / 3, 2, 3], channels: 18, scalars: 3,
  views: [{}, { mod: 2, rem: 0 }, { mod: 2, rem: 1 }, { phase: 0.5 }, { phase: 1 / 3 }, { phase: 2 / 3 }, { mod: 3, rem: 0 }, { mod: 3, rem: 1 }, { mod: 3, rem: 2 }] };

/** The alias network's input for a signal (per, t0, dur) in a flattened light curve: { x (18 channels × bins), s:
 * [log10 duration (h), log10 epochs with data, log10 of the median points per bin], epochs }. */
export function aliasViews(t, f, sigma, per, t0, dur, { bins = EVENT.bins, beta = 1 } = {}) {
  const x = new Float32Array(ALIAS.channels * bins); let first = null;
  ALIAS.views.forEach((v, k) => { const W = foldWindow(t, f, sigma, per, t0, dur, { bins, beta, ...v }); if (!k) first = W; x.set(W.x, 2 * k * bins); });
  return { x, s: Float32Array.of(first.s[0], Math.log10(Math.max(1, first.epochs)), first.s[1]), epochs: first.epochs };
}

/**
 * A transiting planet drawn from priors: period log-uniform in pmin ... pmax (days), Rp/R★ log-uniform in kmin ...
 * kmax, a/R★ from Kepler's law at stellar density rho (solar), impact parameter uniform in 0 ... 1, quadratic limb
 * darkening u1 0.2 ... 0.6, u2 0.1 ... 0.35, circular. Returns the transit model's parameters (tmid 0) with b and t14 (days).
 */
export function drawTransit(rand, { rho = 1, pmin = 0.6, pmax = 40, kmin = 0.01, kmax = 0.15 } = {}) {
  const per = pmin * (pmax / pmin) ** rand(), rprs = kmin * (kmax / kmin) ** rand(), b = rand();
  return withGeometry({ per, rprs, b, ars: aRstar(per, rho), tmid: 0, ecc: 0, omega: 90, ldLaw: 'quadratic', ld: [0.2 + 0.4 * rand(), 0.1 + 0.25 * rand()] });
}

/** The inclination and the duration that follow from b, a/R★ and Rp/R★ (after one of them changed). */
export function withGeometry(p) {
  const inc = (Math.acos(Math.min(1, p.b / p.ars)) * 180) / Math.PI;
  return { ...p, inc, t14: durationT14(p.per, p.rprs, p.ars, inc) };
}

/**
 * The light curve with the planet's transits in it: f × model, the model averaged over each exposure (exptime, days;
 * one sample per 2 min of it, at most 15); single: only the transit at p.tmid. Only points within a transit are
 * computed. Returns a new Float64Array.
 */
export function injectTransit(t, f, p, { exptime = 0, single = false } = {}) {
  const model = makeTransit(p), out = Float64Array.from(f), reach = 0.55 * p.t14 + 0.5 * exptime;
  const ns = exptime > 0 ? Math.min(15, Math.max(1, Math.ceil(exptime / (2 / 1440)))) : 1, dt = exptime / ns;
  for (let i = 0; i < t.length; i++) {
    const d = t[i] - p.tmid, ph = single ? d : d - p.per * Math.round(d / p.per);
    if (Math.abs(ph) > reach) continue;
    let s = 0; for (let j = 0; j < ns; j++) s += model(t[i] + (j - (ns - 1) / 2) * dt);
    out[i] *= s / ns;
  }
  return out;
}

/** Means of k consecutive points (a k times longer exposure); a group stops at a gap. Returns { t, f }. */
export function rebin(t, f, k) {
  if (k <= 1) return { t: Float64Array.from(t), f: Float64Array.from(f) };
  const d = []; for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]);
  const cad = median(d), T = [], F = [];
  for (let i = 0; i < t.length;) {
    let j = i, st = 0, sf = 0;
    while (j < t.length && j - i < k && t[j] - t[i] < (k - 0.5) * cad) { st += t[j]; sf += f[j]; j++; }
    if (j - i === k) { T.push(st / k); F.push(sf / k); }
    i = j;
  }
  return { t: Float64Array.from(T), f: Float64Array.from(F) };
}

/** Stretches removed: `count` of them (drawn in count[0] ... count[1]), each of a length log-uniform in days[0] ...
 * days[1], anywhere in the light curve. Returns { t, f }. */
export function cutGaps(t, f, rand, { count = [0, 3], days = [0.02, 1] } = {}) {
  const n = count[0] + Math.floor(rand() * (count[1] - count[0] + 1)), cuts = [], t0 = t[0], span = t[t.length - 1] - t0;
  for (let k = 0; k < n; k++) { const a = t0 + rand() * span; cuts.push([a, a + days[0] * (days[1] / days[0]) ** rand()]); }
  const keep = []; for (let i = 0; i < t.length; i++) if (!cuts.some(([a, b]) => t[i] >= a && t[i] < b)) keep.push(i);
  return { t: Float64Array.from(keep, (i) => t[i]), f: Float64Array.from(keep, (i) => f[i]) };
}

/**
 * A light curve of noise to inject into: `days` long at `cadence` (days), white noise `white` and correlated noise
 * `red` (an AR(1) process of time scale `tau` days), with the gaps [[from, to], ...] (days from the start) missing.
 * Returns { t, f, cadence, white }.
 */
export function syntheticCarrier(rand, { days = 27.4, cadence = 2 / 1440, white = 8e-4, red = 0, tau = 0.1, gaps = [[13, 14.2]] } = {}) {
  const g = gaussian(rand), n = Math.floor(days / cadence), phi = Math.exp(-cadence / tau), T = [], F = []; let r = red * g();
  for (let i = 0; i < n; i++) {
    r = phi * r + Math.sqrt(1 - phi * phi) * red * g();
    const x = i * cadence, v = 1 + white * g() + r;
    if (!gaps.some(([a, b]) => x >= a && x < b)) { T.push(x); F.push(v); }
  }
  return { t: Float64Array.from(T), f: Float64Array.from(F), cadence, white };
}

/**
 * One labelled example from a carrier { t, f, cadence, white (per-point white noise) }: with probability pTransit a
 * transit is injected (class 1) at a signal-to-noise drawn log-uniformly in `snr` (white noise, the points of one
 * transit), else nothing (class 0, with the trial duration of a planet drawn the same way, so that the duration says
 * nothing about the class). The stretch around it is then rebinned by a factor drawn from `rebins`, cut by random gaps
 * (`gaps`: the options of cutGaps, or false), flattened when `window` (days) is given, and its noise measured as the
 * search measures it (noiseModel); the window is taken at the true mid-time ± `jitter` × duration and the true duration
 * × (durRange[0] ... durRange[1]). A transit with under `minCoverage` of its points left is drawn again. `hard`: the
 * fraction of class 0 taken at the deepest dip of the trial duration within the stretch (the noise a search would
 * pick), not at a random time. `thin`: the fraction of examples whose points are thinned at random (each dropped
 * with a probability drawn in 0 ... 0.7: uneven sampling). `window` may be a range [a, b] (drawn log-uniformly, at least three durations).
 * Returns { x, m, s, y, snr (the target × √coverage / β at the transit's duration: what the transit has left; null for
 * class 0), truth: { per, t14, depth, tc, k (the rebinning), coverage, snrWhite (the target), beta } }.
 */
export function eventSample(rand, carrier, opts = {}) {
  const { pTransit = 0.5, snr = [4, 30], rho = 1, rebins = [1, 1, 1, 5, 15], gaps = {}, window = null, jitter = 0.3, durRange = [0.6, 1.6], minCoverage = 0.35, hard = 0, thin = 0 } = opts;
  const { t, f, cadence } = carrier, t0 = t[0], span = t[t.length - 1] - t0;
  for (let attempt = 0; attempt < 50; attempt++) {
    let p = drawTransit(rand, { rho: rho * 0.5 * 4 ** rand() });
    const y = rand() < pTransit ? 1 : 0, k = rebins[Math.floor(rand() * rebins.length)], tc = t0 + 0.2 + rand() * (span - 0.4);
    const S = snr[0] * (snr[1] / snr[0]) ** rand();
    if (y) { // the depth that gives this SNR: depth = S σ / √(points in transit)
      const depth = (S * carrier.white) / Math.sqrt(Math.max(1, p.t14 / cadence));
      p = withGeometry({ ...p, rprs: Math.min(0.3, Math.sqrt(depth)) });
    }
    p.tmid = tc;
    if (!(p.t14 > 0)) continue;
    // the stretch around the event: enough for the window at the longest trial duration and for the noise
    const reach = Math.max(1.5, 2 * EVENT.half * durRange[1] * p.t14), a = lowerBound(t, tc - reach), b = lowerBound(t, tc + reach);
    if (b - a < 50) continue;
    let ts = t.subarray(a, b), fs = f.subarray(a, b);
    if (y) fs = injectTransit(ts, fs, p, { exptime: cadence, single: true }); // one transit: the event model sees one
    ({ t: ts, f: fs } = rebin(ts, fs, k));
    if (gaps) ({ t: ts, f: fs } = cutGaps(ts, fs, rand, gaps));
    if (thin && rand() < thin) { // uneven sampling: each point dropped with a probability drawn in 0 ... 0.7
      const q = 0.7 * rand(), ok = []; for (let i = 0; i < ts.length; i++) if (rand() >= q) ok.push(i);
      ts = Float64Array.from(ok, (i) => ts[i]); fs = Float64Array.from(ok, (i) => fs[i]);
    }
    if (ts.length < 30) continue;
    if (window) { // a number, or a range drawn log-uniformly; never under three durations (the search's rule)
      const w = Math.max(3 * p.t14, typeof window === 'number' ? window : window[0] * (window[1] / window[0]) ** rand());
      const flat = flatten(ts, fs, { window: w, breakTolerance: 0.5 }).flat, ok = []; for (let i = 0; i < flat.length; i++) if (Number.isFinite(flat[i])) ok.push(i);
      ts = Float64Array.from(ok, (i) => ts[i]); fs = Float64Array.from(ok, (i) => flat[i]);
      if (ts.length < 30) continue;
    }
    let inT = 0; for (let i = 0; i < ts.length; i++) if (Math.abs(ts[i] - tc) < 0.5 * p.t14) inT++;
    const coverage = inT / Math.max(1, p.t14 / (cadence * k));
    if (y && coverage < minCoverage) continue;
    const noise = noiseModel(ts, fs), dur = p.t14 * durRange[0] * (durRange[1] / durRange[0]) ** rand();
    // a hard negative: the deepest dip of this duration nearby, which is what a search would hand over
    const tcTrial = !y && rand() < hard ? deepestDip(ts, fs, dur, tc - 0.5 * reach, tc + 0.5 * reach) : tc + jitter * (2 * rand() - 1) * p.t14;
    const W = eventWindow(ts, fs, noise.sigma, tcTrial, dur, { beta: noise.beta(dur) });
    if (W.s[2] < 0.2) continue; // hardly any data at all
    // the SNR the transit really has here: the target, less the points lost to gaps, over the correlated noise
    const snrEff = (S * Math.sqrt(Math.min(1, coverage))) / noise.beta(p.t14);
    return { x: W.x, m: W.m, s: W.s, y, snr: y ? snrEff : null, truth: { per: p.per, t14: p.t14, depth: y ? p.rprs ** 2 : 0, tc, k, coverage, snrWhite: y ? S : null, beta: noise.beta(p.t14) } };
  }
  throw new Error('eventSample: the carrier gives no usable window (too short, or mostly gaps)');
}

/** The mid-time of the box of width dur with the lowest mean flux, among boxes centred in from ... to. */
export function deepestDip(t, f, dur, from, to) {
  let best = Infinity, tc = 0.5 * (from + to), a = lowerBound(t, from - 0.5 * dur), b = a, s = 0;
  for (let i = lowerBound(t, from); i < t.length && t[i] <= to; i++) {
    while (b < t.length && t[b] < t[i] + 0.5 * dur) s += f[b++];
    while (a < b && t[a] < t[i] - 0.5 * dur) s -= f[a++];
    if (b - a >= 3 && s / (b - a) < best) { best = s / (b - a); tc = t[i]; }
  }
  return tc;
}

/**
 * One labelled example of the alias question from a flattened light curve { t, f, sigma (per point), beta (D → factor),
 * cadence }: a planet of period Pt is injected at a total SNR drawn log-uniformly in `snr` (with β), and presented at
 * the period Pc = Pt / ratio of a class drawn with the weights `weights`, with the mid-time, duration and period off as a
 * search's are. Returns { x, s, y (index into ALIAS.classes), snr, truth: { per, pc, t0, dur }, f (with opts.keep: the
 * light curve with the planet) }.
 */
export function aliasSample(rand, carrier, opts = {}) {
  const { snr = [7, 40], weights = [0.4, 0.15, 0.15, 0.15, 0.15], jitter = 0.15, durRange = [0.7, 1.4], pmin = 0.6, pcMin = 0.3, keep = false } = opts;
  const { t, f, sigma, cadence } = carrier, span = t[t.length - 1] - t[0], sig = median(sigma.length > 2000 ? sigma.filter((_, i) => i % 7 === 0) : sigma);
  for (let attempt = 0; attempt < 200; attempt++) {
    let u = rand(), y = 0; while (y < 4 && u >= weights[y]) { u -= weights[y]; y++; }
    const ratio = ALIAS.ratios[y], per = pmin * (span / 3 / pmin) ** rand(), pc0 = per / ratio;
    if (pc0 < pcMin || pc0 > span) continue;
    let p = withGeometry({ ...drawTransit(rand, { rho: 0.5 * 4 ** rand() }), per }); p = withGeometry({ ...p, ars: aRstar(per, 0.5 * 4 ** rand()) });
    if (!(p.t14 > 0)) continue;
    p.tmid = t[0] + rand() * per;
    const eps = new Set(); let nIn = 0;
    for (let i = 0; i < t.length; i++) { const e = Math.round((t[i] - p.tmid) / per); if (Math.abs(t[i] - p.tmid - e * per) < 0.5 * p.t14) { nIn++; eps.add(e); } }
    if (eps.size < 2 || nIn < 6) continue;
    const S = snr[0] * (snr[1] / snr[0]) ** rand(), depth = (S * sig * carrier.beta(p.t14)) / Math.sqrt(nIn);
    if (depth > 0.09) continue;
    const tm = p.tmid; p = withGeometry({ ...p, rprs: Math.sqrt(depth) }); p.tmid = tm;
    const f2 = injectTransit(t, f, p, { exptime: cadence });
    const j = Math.floor(rand() * Math.round(ratio >= 1 ? ratio : 1 / ratio)), dur = p.t14 * durRange[0] * (durRange[1] / durRange[0]) ** rand();
    const t0 = p.tmid + j * (ratio >= 1 ? pc0 : per) + jitter * (2 * rand() - 1) * p.t14, pc = pc0 * (1 + (2 * rand() - 1) * 0.2 * (p.t14 / span));
    const V = aliasViews(t, f2, sigma, pc, t0, dur, { beta: carrier.beta(dur) });
    if (V.epochs < 1) continue;
    return { x: V.x, s: V.s, y, snr: S, truth: { per, pc, t0, dur }, f: keep ? f2 : undefined };
  }
  throw new Error('aliasSample: no usable planet in this light curve');
}

/** A seeded generator, for callers that import only this module. */
export const seeded = (seed) => rng(seed);
