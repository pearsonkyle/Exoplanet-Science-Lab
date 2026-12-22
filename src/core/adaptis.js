// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Adaptive importance sampling: a posterior and its evidence from a few thousand likelihood calls, for problems whose
// posterior is one peak (or a few known ones) and whose likelihood is expensive (an N-body fit).
//
// The method is the mixture population Monte Carlo of Cappé, Douc, Guillin, Marin & Robert (2008, Statistics and
// Computing 18, 447): a proposal q (a mixture of multivariate Student-t distributions) is fitted to the posterior by
// drawing from it, weighting each draw by posterior / proposal, and resetting each component's weight, mean and
// scale matrix to the weighted moments of the draws it is responsible for. That update lowers the Kullback-Leibler
// divergence from the posterior to q: it is a variational fit made with importance weights, without gradients
// (the N-body likelihood has none to give). Once q has stopped changing it is frozen and a final batch is drawn:
// plain importance sampling, whose weights give the posterior, the evidence Z = mean weight and their errors.
//
// What it is not: a search. It refines peaks it is started on (opts.starts) and cannot find one it was not shown,
// so a posterior with several separate peaks comes out as the ones given. The nested sampler (nested.js) explores
// the whole prior and stays the reference; test/adaptis.test.mjs compares the two.
//
// The work is done in z = probit(u), u the unit cube of the priors: there the prior is a standard normal, the space
// has no edges, and Z is the same evidence the nested sampler reports. No DOM; runs in Node.
import { diagnose } from './nested.js';

const SQ2 = Math.SQRT2, LN2PI = Math.log(2 * Math.PI), now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
function erfc(x) {   // Numerical Recipes erfc (Chebyshev), relative error under 1.2e-7 everywhere
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const Phi = (z) => 0.5 * erfc(-z / SQ2);
function probit(p) {   // Acklam's rational approximation, then one Halley step
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239], b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  let x;
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  else if (p > 1 - 0.02425) { const q = Math.sqrt(-2 * Math.log(1 - p)); x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  else { const q = p - 0.5, r = q * q; x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1); }
  const e = Phi(x) - p, u = e * Math.sqrt(2 * Math.PI) * Math.exp(0.5 * x * x);
  return x - u / (1 + 0.5 * x * u);
}
function lgamma(x) { const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5]; let y = x, t = x + 5.5, s = 1.000000000190015; t -= (x + 0.5) * Math.log(t); for (const c of g) s += c / ++y; return -t + Math.log((2.5066282746310005 * s) / x); }
function mulberry(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** Cholesky factor (lower, row-major) of a symmetric matrix; a small ridge is added until it is positive definite. */
function chol(S, d) {
  for (let ridge = 0, tries = 0; tries < 12; tries++, ridge = ridge ? ridge * 10 : 1e-12) {
    const L = new Float64Array(d * d); let ok = true;
    for (let i = 0; i < d && ok; i++) for (let j = 0; j <= i; j++) {
      let s = S[i * d + j] + (i === j ? ridge * (S[i * d + i] || 1) : 0); for (let k = 0; k < j; k++) s -= L[i * d + k] * L[j * d + k];
      if (i === j) { if (!(s > 0)) { ok = false; break; } L[i * d + i] = Math.sqrt(s); } else L[i * d + j] = s / L[j * d + j];
    }
    if (ok) return L;
  }
  throw new Error('the proposal covariance is not positive definite');
}

/**
 * Shape k of a generalised Pareto distribution fitted to the largest importance weights (Zhang & Stephens 2009, as
 * used by Vehtari et al. 2024, "Pareto smoothed importance sampling"): the check that the proposal's tails cover
 * the posterior's. Under 0.5 the weights have a finite variance; above 0.7 the estimate is not to be trusted.
 * lw: ln weights. Returns NaN with fewer than 25 tail weights.
 */
export function paretoK(lw) {
  const n = lw.length, M = Math.floor(Math.min(n / 5, 3 * Math.sqrt(n))); if (M < 25) return NaN;
  let mx = -Infinity; for (const v of lw) if (v > mx) mx = v;
  const w = Array.from(lw, (v) => Math.exp(v - mx)).sort((a, b) => a - b), cut = w[n - M - 1], x = w.slice(n - M).map((v) => v - cut).filter((v) => v > 0), m = x.length; if (m < 25) return NaN;
  const J = 30 + Math.floor(Math.sqrt(m)), q25 = x[Math.floor(m / 4 + 0.5) - 1], th = [], l = [];
  for (let j = 1; j <= J; j++) { const t = 1 / x[m - 1] + (1 - Math.sqrt(J / (j - 0.5))) / (3 * q25); let k = 0; for (const v of x) k += Math.log1p(-t * v); k /= m; th.push(t); l.push(m * (Math.log(-t / k) - k - 1)); }
  let tb = 0; for (let j = 0; j < J; j++) { let s = 0; for (let i = 0; i < J; i++) s += Math.exp(l[i] - l[j]); tb += th[j] / s; }
  let k = 0; for (const v of x) k += Math.log1p(-tb * v); k /= m;
  return (k * m + 5) / (m + 10);   // weakly pulled toward 0.5, as PSIS does
}

export class AdaptiveIS {
  /**
   * opts.ndim, opts.loglike(theta) -> number, opts.transform(u, theta): as MiniNest's.
   * opts.start: theta of the peak to refine (default: the prior median); opts.starts: further peaks (theta arrays),
   *   one mixture component each.
   * opts.nper (max(200, 40 ndim)): draws per adaptation round and component; opts.rounds (12): most rounds;
   * opts.nfinal (max(1200, 150 ndim)): draws of the final batch; opts.df (5): degrees of freedom of the Student-t;
   * opts.seed (42), opts.maxCalls (1e6), opts.maxSeconds, opts.names, opts.labels.
   * Use: while (!s.done) s.step(); s.result()  (the interface of MiniNest, so fitRunner drives either).
   */
  constructor(opts) {
    const d = (this.d = opts.ndim); this.loglike = opts.loglike; this.transform = opts.transform; this.names = opts.names; this.labels = opts.labels;
    this.rand = mulberry(opts.seed ?? 42); this.df = opts.df ?? 5; this.nper = opts.nper ?? Math.max(200, 40 * d); this.maxRounds = opts.rounds ?? 12; this.nfinal = opts.nfinal ?? Math.max(1200, 150 * d);
    this.maxCalls = opts.maxCalls ?? 1e6; this.maxSeconds = opts.maxSeconds ?? Infinity; this.t0 = now(); this.ncalls = 0; this.round = 0; this.done = false; this.stopReason = null; this.history = [];
    this.theta = new Float64Array(d); this.u = new Float64Array(d); this.best = { lp: -Infinity, z: new Float64Array(d), logl: -Infinity };
    this.final = { z: [], lw: [], logl: [] }; this.phase = 'start'; this.stable = 0;
    this.starts = [opts.start, ...(opts.starts || [])].filter((s) => s && s.length === d).map((s) => this._zOf(s)); if (!this.starts.length) this.starts = [new Float64Array(d)];
    this.comps = null;
  }
  // theta -> z, one dimension at a time by bisection on the prior transform (each theta[i] depends on u[i] alone)
  _zOf(theta) {
    const d = this.d, lo = new Float64Array(d).fill(1e-12), hi = new Float64Array(d).fill(1 - 1e-12), u = new Float64Array(d), th = new Float64Array(d);
    this.transform(lo, th); const tLo = Float64Array.from(th); this.transform(hi, th); const inc = Array.from(th, (v, i) => v >= tLo[i]);
    for (let it = 0; it < 60; it++) { for (let i = 0; i < d; i++) u[i] = 0.5 * (lo[i] + hi[i]); this.transform(u, th); for (let i = 0; i < d; i++) { if ((th[i] < theta[i]) === inc[i]) lo[i] = u[i]; else hi[i] = u[i]; } }
    return Float64Array.from(u, (v, i) => probit(Math.min(1 - 1e-12, Math.max(1e-12, 0.5 * (lo[i] + hi[i])))));
  }
  /** ln of the unnormalised posterior density in z, and the likelihood: ln L(theta(z)) + ln N(z; 0, 1). */
  _lp(z) {
    const d = this.d; let pr = 0;
    for (let i = 0; i < d; i++) { this.u[i] = Math.min(1 - 1e-15, Math.max(1e-15, Phi(z[i]))); pr -= 0.5 * (z[i] * z[i] + LN2PI); }
    this.transform(this.u, this.theta); const l = this.loglike(this.theta); this.ncalls++;
    const logl = Number.isFinite(l) ? l : -Infinity, lp = logl + pr;
    if (lp > this.best.lp) { this.best = { lp, z: Float64Array.from(z), logl }; }
    return { lp, logl };
  }
  // the start of a component: climb along each axis in turn, then the width along each axis where ln p has dropped by a half
  _locate(z0) {
    const d = this.d, z = Float64Array.from(z0), sig = new Float64Array(d).fill(0.3); let f = this._lp(z).lp;
    if (!Number.isFinite(f)) { for (let tries = 0; tries < 200 && !Number.isFinite(f); tries++) { for (let i = 0; i < d; i++) z[i] = z0[i] + 0.5 * this._gauss(); f = this._lp(z).lp; } if (!Number.isFinite(f)) throw new Error('the likelihood is not finite at or near the starting values'); }
    for (let pass = 0; pass < 3; pass++) {
      let moved = 0;
      for (let i = 0; i < d; i++) {
        let h = sig[i];
        for (let it = 0; it < 14; it++) {
          const zi = z[i]; z[i] = zi + h; const a = this._lp(z).lp; z[i] = zi - h; const b = this._lp(z).lp; z[i] = zi;
          // a parabola through the three points: its vertex and its curvature
          const curv = a + b - 2 * f;
          if (a > f || b > f) { const step = curv < 0 ? Math.max(-2 * h, Math.min(2 * h, (-0.5 * h * (a - b)) / curv)) : (a > b ? h : -h); z[i] = zi + step; const g = this._lp(z).lp; if (g > f && g >= Math.max(a, b)) { f = g; } else if (a > b) { z[i] = zi + h; f = a; } else { z[i] = zi - h; f = b; } moved += Math.abs(z[i] - zi) / h; continue; }
          const drop = f - 0.5 * (a + b);   // both sides are lower: the width where the drop is one half
          if (drop > 2) { h *= 0.4; continue; } if (drop < 0.125 && h < 4) { h *= 2; continue; }
          sig[i] = Math.min(3, h * Math.sqrt(0.5 / Math.max(drop, 1e-3))); break;
        }
      }
      if (moved < 0.5) break;
    }
    return { z, sig };
  }
  _gauss() { let u = 0; while (u === 0) u = this.rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rand()); }
  _draw(c, out) { const d = this.d, g = new Float64Array(d); let chi = 0; for (let k = 0; k < this.df; k++) chi += this._gauss() ** 2; const s = Math.sqrt(this.df / chi); for (let i = 0; i < d; i++) g[i] = this._gauss(); for (let i = 0; i < d; i++) { let v = 0; for (let j = 0; j <= i; j++) v += c.L[i * d + j] * g[j]; out[i] = c.m[i] + s * v; } }
  _lq1(c, z) { const d = this.d, y = new Float64Array(d); let q = 0; for (let i = 0; i < d; i++) { let s = z[i] - c.m[i]; for (let j = 0; j < i; j++) s -= c.L[i * d + j] * y[j]; y[i] = s / c.L[i * d + i]; q += y[i] * y[i]; } return c.norm - 0.5 * (this.df + d) * Math.log1p(q / this.df); }
  _setComp(c) { const d = this.d; c.L = chol(c.S, d); let ld = 0; for (let i = 0; i < d; i++) ld += Math.log(c.L[i * d + i]); c.norm = lgamma(0.5 * (this.df + d)) - lgamma(0.5 * this.df) - 0.5 * d * Math.log(this.df * Math.PI) - ld; return c; }
  _lq(z, lqk = null) { let m = -Infinity; const v = this.comps.map((c) => Math.log(c.a) + this._lq1(c, z)); for (const x of v) if (x > m) m = x; let s = 0; for (const x of v) s += Math.exp(x - m); if (lqk) for (let k = 0; k < v.length; k++) lqk[k] = v[k]; return m + Math.log(s); }
  _batch(n) {   // n draws from the mixture: z, ln weight, ln L, and each component's share of the proposal density at the draw
    const d = this.d, K = this.comps.length, Z = [], lw = new Float64Array(n), ll = new Float64Array(n), resp = []; const lqk = new Float64Array(K);
    let cum = 0; const edges = this.comps.map((c) => (cum += c.a));
    for (let i = 0; i < n; i++) {
      const r = this.rand() * cum; let k = 0; while (k < K - 1 && r > edges[k]) k++;
      const z = new Float64Array(d); this._draw(this.comps[k], z); const lq = this._lq(z, lqk), p = this._lp(z);
      Z.push(z); lw[i] = p.lp - lq; ll[i] = p.logl; resp.push(Float64Array.from(lqk, (v) => Math.exp(v - lq)));
      if (this.ncalls >= this.maxCalls || (now() - this.t0) / 1000 > this.maxSeconds) { return { Z, lw: lw.subarray(0, i + 1), ll: ll.subarray(0, i + 1), resp, cut: true }; }
    }
    return { Z, lw, ll, resp, cut: false };
  }
  static _ess(lw, beta = 1) { let m = -Infinity; for (const v of lw) if (v > m) m = v; if (!Number.isFinite(m)) return 0; let s = 0, s2 = 0; for (const v of lw) { const w = Math.exp(beta * (v - m)); s += w; s2 += w * w; } return (s * s) / s2; }
  /** One stage: the start, an adaptation round, or the final batch. */
  step() {
    if (this.done) return;
    const d = this.d;
    try {
      if (this.phase === 'start') {
        this.comps = this.starts.map((z0) => { const { z, sig } = this._locate(z0), S = new Float64Array(d * d); for (let i = 0; i < d; i++) S[i * d + i] = (2 * sig[i]) ** 2; return this._setComp({ a: 1 / this.starts.length, m: z, S }); });
        this.phase = 'adapt'; return;
      }
      if (this.phase === 'adapt') {
        const n = this.nper * this.comps.length, B = this._batch(n), m = B.lw.length; this.round++;
        if (B.cut) return this._stop(this.ncalls >= this.maxCalls ? 'max calls reached' : 'time limit reached');
        const ess1 = AdaptiveIS._ess(B.lw), want = Math.max(4 * (d + 2), 0.15 * m);
        // weights tempered so that enough draws carry the update (a proposal still far from the posterior would otherwise collapse onto one draw)
        let beta = 1; if (ess1 < want) { let lo = 0, hi = 1; for (let it = 0; it < 40; it++) { beta = 0.5 * (lo + hi); if (AdaptiveIS._ess(B.lw, beta) < want) hi = beta; else lo = beta; } beta = lo; }
        let mx = -Infinity; for (const v of B.lw) if (v > mx) mx = v; const w = Float64Array.from(B.lw, (v) => Math.exp(beta * (v - mx))); let sw = 0; for (const v of w) sw += v;
        const next = [];
        this.comps.forEach((c, k) => {
          let a = 0; const mean = new Float64Array(d), S = new Float64Array(d * d);
          for (let i = 0; i < m; i++) { const r = w[i] * B.resp[i][k] * c.a; a += r; for (let j = 0; j < d; j++) mean[j] += r * B.Z[i][j]; }
          if (!(a / sw > 2e-3)) return;   // a component the posterior gives nothing to is dropped
          for (let j = 0; j < d; j++) mean[j] /= a;
          for (let i = 0; i < m; i++) { const r = (w[i] * B.resp[i][k] * c.a) / a; if (!r) continue; for (let j = 0; j < d; j++) { const dj = B.Z[i][j] - mean[j]; for (let l = 0; l <= j; l++) S[j * d + l] += r * dj * (B.Z[i][l] - mean[l]); } }
          // tempered weights are wider than the posterior by 1/beta in variance: taken back, and never narrower than a tenth of the old width in one round
          for (let j = 0; j < d; j++) for (let l = 0; l <= j; l++) { S[j * d + l] *= Math.max(beta, 0.25); S[l * d + j] = S[j * d + l]; }
          for (let j = 0; j < d; j++) { const floor = 0.01 * c.S[j * d + j]; if (S[j * d + j] < floor) S[j * d + j] = floor; }
          next.push({ a: a / sw, m: mean, S });
        });
        if (!next.length) return this._stop('the proposal lost the posterior');
        const sa = next.reduce((s, c) => s + c.a, 0); for (const c of next) c.a /= sa;
        this.comps = next.map((c) => this._setComp(c));
        this.history.push({ round: this.round, ess: ess1 / m, beta, components: this.comps.length, calls: this.ncalls });
        this.stable = beta === 1 && ess1 / m > 0.3 ? this.stable + 1 : 0;
        if (this.stable >= 2 || this.round >= this.maxRounds) this.phase = 'final';
        return;
      }
      // the final batch from the frozen proposal, in parts so that progress shows
      const B = this._batch(Math.min(250, this.nfinal - this.final.z.length));
      for (let i = 0; i < B.lw.length; i++) { this.final.z.push(B.Z[i]); this.final.lw.push(B.lw[i]); this.final.logl.push(B.ll[i]); }
      if (B.cut) return this._stop(this.ncalls >= this.maxCalls ? 'max calls reached' : 'time limit reached');
      if (this.final.z.length >= this.nfinal) this._stop('converged');
    } catch (err) { this._stop(err.message || String(err)); }
  }
  _stop(reason) { this.stopReason = this.stopReason || reason; this.done = true; this.seconds = (now() - this.t0) / 1000; }
  _evidence() { const lw = this.final.lw, n = lw.length; if (!n) return { logZ: NaN, err: NaN, ess: 0, maxW: 1 }; let m = -Infinity; for (const v of lw) if (v > m) m = v; let s = 0, s2 = 0, mw = 0; for (const v of lw) { const w = Math.exp(v - m); s += w; s2 += w * w; if (w > mw) mw = w; } const mean = s / n, varr = Math.max(0, s2 / n - mean * mean); return { logZ: m + Math.log(mean), err: Math.sqrt(varr / n) / mean, ess: (s * s) / s2, maxW: mw / s }; }
  progress() {
    const d = this.d, e = this._evidence(), frac = this.phase === 'final' ? this.final.z.length / this.nfinal : 0;
    for (let i = 0; i < d; i++) this.u[i] = Phi(this.best.z[i]); const th = new Float64Array(d); if (Number.isFinite(this.best.lp)) this.transform(this.u, th);
    return { it: this.final.z.length, ncalls: this.ncalls, logZ: e.logZ, remFrac: 1 - frac, eff: e.ess / Math.max(1, this.ncalls), mode: this.phase === 'final' ? 'importance' : 'adapting', bestL: this.best.logl, best: Array.from(th), live: new Float64Array(0),
      budget: { calls: Math.min(1, this.ncalls / this.maxCalls), seconds: Number.isFinite(this.maxSeconds) ? Math.min(1, (now() - this.t0) / 1000 / this.maxSeconds) : null } };
  }
  /** The result, with the fields of MiniNest.result() (samples, weights, logZ, ess, warnings, ...) and `importance`:
   * { rounds, history: [{ round, ess (fraction), beta, components, calls }], components, ess_fraction, max_weight,
   * pareto_k }. converged: the final batch ran, its effective sample is a quarter of the draws or more, no weight is over
   * 5% and Pareto k is under 0.7. */
  result() {
    const d = this.d, n = this.final.z.length, e = this._evidence(), samples = new Float64Array(n * d), usamples = new Float64Array(n * d), weights = new Float64Array(n), logl = Float64Array.from(this.final.logl), th = new Float64Array(d);
    let m = -Infinity; for (const v of this.final.lw) if (v > m) m = v; let sw = 0, imax = 0, H = 0;
    for (let i = 0; i < n; i++) { weights[i] = Math.exp(this.final.lw[i] - m); sw += weights[i]; if (logl[i] > logl[imax]) imax = i; }
    for (let i = 0; i < n; i++) { weights[i] /= sw || 1; for (let j = 0; j < d; j++) this.u[j] = Math.min(1 - 1e-15, Math.max(1e-15, Phi(this.final.z[i][j]))); this.transform(this.u, th); samples.set(th, i * d); usamples.set(this.u, i * d); if (weights[i] > 0 && Number.isFinite(logl[i])) H += weights[i] * (logl[i] - e.logZ); }
    const kHat = paretoK(this.final.lw), covered = e.ess >= 0.25 * n && e.maxW < 0.05 && !(kHat > 0.7), converged = this.stopReason === 'converged' && covered, reached = this.stopReason === 'max calls reached' ? 'calls' : this.stopReason === 'time limit reached' ? 'time' : null;
    for (let j = 0; j < d; j++) this.u[j] = Phi(this.best.z[j]); const bestTheta = new Float64Array(d); if (Number.isFinite(this.best.lp)) this.transform(this.u, bestTheta);
    const res = { ndim: d, n, samples, weights, logl, logZ: e.logZ, logZerr: e.err, logZerrInfo: e.err, logZsim: e.logZ, H, ess: e.ess, niter: n, ncalls: this.ncalls, nlive: 0,
      maxLogL: n ? Math.max(logl[imax], this.best.logl) : this.best.logl, maxPoint: n && logl[imax] >= this.best.logl ? Array.from(samples.subarray(imax * d, imax * d + d)) : Array.from(bestTheta),
      insertionP: null, mode: 'importance', stopReason: this.stopReason === 'converged' && !covered ? 'the proposal does not cover the posterior' : this.stopReason, nplateau: 0, converged, remFrac: converged ? 0 : 1, liveFrac: 0, logZrange: null,
      budget: { maxCalls: this.maxCalls, calls: this.ncalls, maxSeconds: Number.isFinite(this.maxSeconds) ? this.maxSeconds : null, seconds: this.seconds ?? (now() - this.t0) / 1000, reached },
      efficiency: e.ess / Math.max(1, this.ncalls), nclusters: this.comps ? this.comps.length : 0, maxClusters: this.starts.length, sampling: { method: 'importance' },
      importance: { rounds: this.round, history: this.history, components: this.comps ? this.comps.length : 0, ess_fraction: n ? e.ess / n : 0, max_weight: e.maxW, pareto_k: kHat } };
    res.liveRange = Array.from({ length: d }, (_, k) => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < n; i++) if (weights[i] > 1e-6 / Math.max(1, n)) { const v = samples[i * d + k]; if (v < lo) lo = v; if (v > hi) hi = v; } return [lo, hi]; });
    let diag = { warnings: [], correlations: [], edges: [], modes: [] }; if (n > d + 2) { try { diag = diagnose(res, usamples, { names: this.names, labels: this.labels }); } catch { /* the diagnosis is optional */ } }
    res.warnings = diag.warnings || []; res.correlations = diag.correlations; res.edges = diag.edges; res.modes = diag.modes;
    if (!converged) res.warnings.unshift(this.stopReason !== 'converged' ? `Importance sampling stopped early (${this.stopReason}): the result is not a posterior. Use the nested sampler.`
      : `The proposal does not cover the posterior well (effective sample ${e.ess.toFixed(0)} of ${n} draws, largest weight ${(100 * e.maxW).toFixed(0)}%${Number.isFinite(kHat) ? `, Pareto k ${kHat.toFixed(2)}` : ''}; wanted: a quarter of the draws, under 5%, k under 0.7): the posterior is not a single peak of this shape, or the start was off. Use the nested sampler.`);
    else res.warnings.push('Importance sampling refines the peak it was started on and does not search the prior for others: a separate solution elsewhere is not in this result. The nested sampler explores the whole prior.');
    return res;
  }
}

/** Run to the end (Node, tests): { ...result }. */
export function adaptiveImportance(opts) { const s = new AdaptiveIS(opts); while (!s.done) s.step(); return s.result(); }
