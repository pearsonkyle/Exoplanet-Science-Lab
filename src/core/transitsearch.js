// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Transit search: a periodogram of periodic transit signals in a flattened light curve, with a signal-to-noise that
// holds up on real data (correlated noise, single events, gaps), and a decision between a period and its aliases.
//
// After the custom transit periodogram of github.com/pearsonkyle/Exoplanet-Transit-Periodogram (a limb-darkened
// transit template fitted by linear least squares over a grid of period, duration and mid-transit time, its S/N the
// statistic), made fast enough for years of TESS data and robust as follows:
//
//  1. Noise. Each continuous segment (gaps over 0.5 d split them) gets its own white noise from the point-to-point
//     scatter (1.4826 MAD of first differences / √2: blind to slow trends and to transits), so a sector of 10-min FFI
//     data and one of 2-min data are weighted by what they really are, whatever the files' error columns say. The
//     correlated noise on the time scale D of a transit is the factor β(D) = σ(binned to D) / (σ_white / √n) measured
//     on the light curve (Pont et al. 2006; Winn et al. 2008), median over segments, at least 1. A depth's error is
//     its white-noise error times β(D): the SNR that a transit of that duration really has in that light curve. β is
//     the MAD of the binned means (not their standard deviation), so the transits being searched for do not raise it.
//  2. Scan (several seasons years apart: see boxSpectrum, searched season by season first). The light curve is binned in time once per level (2, 4, 8, ... min); each trial period folds the coarsest
//     level that still puts three bins across the shortest trial duration, into phase bins of that width, and a box of
//     every trial duration slides over the fold through cumulative sums: O(N) to fold plus O(bins × durations) to scan.
//     Trial durations follow from the period and the stellar density (b = 0 duration × 0.25 ... 1.7: impact parameters
//     to 0.9 and densities within a factor 5 of the given one). The frequency step keeps the phase drift across the whole
//     baseline under a quarter of the shortest duration (Ofir 2014's condition), so no transit train is missed between
//     two trial periods. Only dips count (a box brighter than the rest scores 0).
//  3. Spectrum. SNR(P) is the best box at each period; SDE = (SNR − its median in 200 blocks of log period,
//     interpolated) / (1.4826 MAD), taking out the slow rise of SNR with period that BLS spectra have. Long periods
//     from pairs of single events get theirs against all the pair trains. Peaks are taken in order of SDE.
//  4. Refinement. The strongest peaks (not within 1% of one another) are refitted with the template — the small-planet
//     limb-darkened profile I(μ)/I(1), quadratic law, with ingress and egress ramps — on a finer grid of P, T0 and D,
//     the depth by weighted linear least squares. Per transit: depth, error, and how much of the SNR² each carries.
//  5. Systematics. A signal is flagged when one transit carries over half of the SNR² ('single event'), when the
//     transits' depths disagree (χ²/dof of the depths about their mean, p < 0.001: 'inconsistent depths'), when fewer
//     than min_transits transits have data. Its robust SNR is the SNR with its strongest transit left out: a signal
//     that is noise in one place falls, a planet keeps √((n−1)/n). Eclipsing binaries (oddEvenTest, secondaryEclipse):
//     the odd and the even transits are fitted apart, each with its own depth and mid-time (the time and its error from
//     a parabola through the SNR² profile), and flagged when the depths or the times differ by over 3σ (a binary of
//     twice the period: two eclipse depths, or a secondary away from phase 0.5); a dip at any other phase is a
//     secondary eclipse, a binary when over 20% of the transit's depth (no planet's dayside is that bright). Both
//     statistics are unit normal on simulated planets (test 7). Equal eclipses exactly half an orbit apart escape both.
//  6. Aliases. P/2 and P/3 are taken when the transits they add are there (the depth at the new phases is significant
//     at 3σ and agrees with the old within 3σ) and the SNR rises; 2P when the odd and even transits differ, the
//     weaker set consistent with no transit: a train of every other dip is the true period, an eclipsing binary with a
//     secondary is flagged rather than halved. The chosen period is refined again. Across seasons years apart, the
//     periods a cycle or two over the baseline away (P ± kP²/span) that fit within Δχ² = 9 are reported as alternatives.
//  7. Several planets: the transits found are masked (±1 duration) and the search runs again until the best signal's
//     min(SNR, 1.5 × robust SNR) is below snr_min (7.1, as SPOC's threshold) or, under twice that, its SDE below 7
//     (a strong signal's harmonics fill the spectrum and lower its own SDE), or max_planets.
//
// Times in days (any zero point), flux flattened to 1. No DOM; runs in Node and the browser.

const DAY = 86400, G = 6.674e-11, RHO_SUN = 1408; // kg/m^3

const median = (a) => { const b = Float64Array.from(a).sort(); const n = b.length; return n ? (n % 2 ? b[n >> 1] : 0.5 * (b[n / 2 - 1] + b[n / 2])) : NaN; };
const mad = (a, m = median(a)) => 1.4826 * median(Float64Array.from(a, (x) => Math.abs(x - m)));

/** a/R★ of a period (days) for a stellar density in solar units. */
export const aRstar = (per, rho = 1) => Math.cbrt((G * rho * RHO_SUN * (per * DAY) ** 2) / (3 * Math.PI));
/** The central (b = 0) duration of a small planet's transit, days. */
export const centralDuration = (per, rho = 1) => (per / Math.PI) * Math.asin(Math.min(1, 1 / aRstar(per, rho)));

/** Continuous segments: index ranges split at gaps over `gap` days. */
function segments(t, gap) { const s = []; let a = 0; for (let i = 1; i <= t.length; i++) if (i === t.length || t[i] - t[i - 1] > gap) { s.push([a, i]); a = i; } return s; }

/**
 * The noise of a light curve: per-point white sigma (per segment, from first differences) and β(D), the correlated
 * noise factor on the time scale D (days), measured by binning. keep: points to use (the transits of a signal left
 * out: a deep one with a short period fills a tenth of the bins and raises β). Returns { sigma: Float64Array, beta(D), white }.
 */
export function noiseModel(t, f, { gap = 0.5, durations = [1 / 24, 2 / 24, 4 / 24, 8 / 24], keep = null } = {}) {
  const segs = segments(t, gap), sigma = new Float64Array(t.length), whites = [], ok = (i) => !keep || keep[i];
  for (const [a, b] of segs) {
    const d = []; for (let i = a + 1; i < b; i++) if (ok(i) && ok(i - 1)) d.push(f[i] - f[i - 1]);
    const s = d.length >= 10 ? mad(d) / Math.SQRT2 : NaN; whites.push(s);
    for (let i = a; i < b; i++) sigma[i] = s;
  }
  const good = whites.filter((x) => x > 0), sw = good.length ? median(good) : mad(f);
  for (let i = 0; i < t.length; i++) if (!(sigma[i] > 0)) sigma[i] = sw;
  // β at each duration: per segment, the scatter of the means of consecutive bins of length D against the white
  // expectation; outliers of the bin means clipped at 5 MAD (a transit or a flare in one bin)
  const betas = durations.map((D) => {
    const per = [];
    for (const [a, b] of segs) {
      if (t[b - 1] - t[a] < 6 * D) continue;
      // the MAD of the bin means (transits, flares and bins cut by them are a few per cent of the bins and do not move
      // it), at four offsets of the bin edges (a quarter of D apart), averaged: few bins at long D make one noisy
      const est = [];
      for (let q = 0; q < 4; q++) {
        const means = [], nexp = [];
        let i = a; const start = t[a] + (q * D) / 4; while (i < b && t[i] < start) i++;
        while (i < b) { let j = i, s = 0, w = 0; const t0 = t[i]; while (j < b && t[j] - t0 < D) { if (ok(j)) { s += f[j]; w++; } j++; } if (w >= 3) { means.push(s / w); nexp.push(sigma[i] / Math.sqrt(w)); } i = j; }
        if (means.length >= 6) est.push(mad(means) / median(nexp));
      }
      if (est.length) per.push(est.reduce((x, y) => x + y, 0) / est.length);
    }
    return per.length ? Math.max(1, median(per)) : 1;
  });
  const table = durations.map((D, k) => [D, betas[k]]);
  return { sigma, beta: betaFrom(table), white: sw, betas: table };
}

/** β(D) from its table [[D, β]]: interpolated in log D, constant beyond the ends. */
export function betaFrom(table) {
  return (D) => {
    if (D <= table[0][0]) return table[0][1];
    for (let k = 1; k < table.length; k++) if (D <= table[k][0]) { const x = Math.log(D / table[k - 1][0]) / Math.log(table[k][0] / table[k - 1][0]); return table[k - 1][1] + x * (table[k][1] - table[k - 1][1]); }
    return table[table.length - 1][1];
  };
}

/** Time bins of width dt (days): { t, w = Σ 1/σ², wf = Σ f/σ², n } of the non-empty bins, in time order. */
function binLevel(t, f, sigma, dt, keep, a = 0, b = t.length) {
  const tb = [], wb = [], wfb = [], nb = [];
  let cur = NaN, w = 0, wf = 0, wt = 0, n = 0;
  const flush = () => { if (n) { tb.push(wt / w); wb.push(w); wfb.push(wf); nb.push(n); } w = wf = wt = n = 0; };
  for (let i = a; i < b; i++) {
    if (keep && !keep[i]) continue;
    const k = Math.floor(t[i] / dt);
    if (k !== cur) { flush(); cur = k; }
    const x = 1 / (sigma[i] * sigma[i]); w += x; wf += x * f[i]; wt += x * t[i]; n++;
  }
  flush();
  return { t: Float64Array.from(tb), w: Float64Array.from(wb), wf: Float64Array.from(wfb), n: Float64Array.from(nb) };
}

/** The small-planet limb-darkened transit profile at x = 2(t − tc)/D in [−1, 1]: 1 at the centre, ramps at the edges. */
export function template(x, [u1, u2] = [0.4, 0.2], ramp = 0.12) {
  const ax = Math.abs(x); if (ax >= 1) return 0;
  const mu = Math.sqrt(1 - Math.min(1, ax * ax)), I = 1 - u1 * (1 - mu) - u2 * (1 - mu) ** 2;
  return I * Math.min(1, (1 - ax) / ramp);
}

/**
 * The template fitted at (per, t0, dur): depth (fraction), its error (white × β), SNR, and per transit (epoch, depth,
 * error, share of SNR², points). `keep` excludes points (masked transits of planets already found).
 */
export function fitAt(L, per, t0, dur, { ld = [0.4, 0.2], keep = null } = {}) {
  const { t, f, sigma, base } = L, by = new Map();
  let Sgg = 0, Sgy = 0, n = 0;
  const half = dur / 2;
  // only the points near a transit: walk the epochs
  const e0 = Math.ceil((t[0] - t0 - half) / per), e1 = Math.floor((t[t.length - 1] - t0 + half) / per);
  let i = 0;
  for (let e = e0; e <= e1; e++) {
    const tc = t0 + e * per, lo = tc - half, hi = tc + half;
    // binary search for lo
    let a = i, b = t.length; while (a < b) { const m = (a + b) >> 1; if (t[m] < lo) a = m + 1; else b = m; } i = a;
    let gg = 0, gy = 0, m = 0;
    for (let j = i; j < t.length && t[j] <= hi; j++) {
      if (keep && !keep[j]) continue;
      const g = template((2 * (t[j] - tc)) / dur, ld); if (g <= 0) continue;
      const w = 1 / (sigma[j] * sigma[j]); gg += w * g * g; gy += w * g * (base - f[j]); m++;
    }
    if (m && gg > 0) { by.set(e, { epoch: e, gg, gy, n: m }); Sgg += gg; Sgy += gy; n += m; }
  }
  if (!(Sgg > 0)) return null;
  const beta = L.noise.beta(dur), depth = Sgy / Sgg, err = beta / Math.sqrt(Sgg), snr = depth / err;
  const transits = [...by.values()].map((x) => { const d = x.gy / x.gg, s = beta / Math.sqrt(x.gg); return { epoch: x.epoch, depth: d, err: s, snr: d / s, n: x.n, share: 0 }; });
  const snr2 = transits.reduce((a, x) => a + Math.max(0, x.snr) ** 2, 0) || 1;
  for (const x of transits) x.share = Math.max(0, x.snr) ** 2 / snr2;
  return { per, t0, dur, depth, err, snr, beta, points: n, transits };
}

/**
 * How much of the transit the fold samples: the in-transit stretch (±dur/2) of the light curve folded on the signal,
 * cut into `bins` equal parts, and the share of parts that hold at least one point. Transits land at new phases each
 * orbit unless the period is locked to the cadence (P a near whole number of exposures): then every transit is
 * sampled at the same few phases and the box's depth rests on those, whatever the shape between. 1: sampled across.
 */
export function phaseCoverage(L, fit, { keep = null, bins = 20 } = {}) {
  const { t } = L, { per, t0, dur } = fit, half = dur / 2, hit = new Uint8Array(bins);
  for (let i = 0; i < t.length; i++) {
    if (keep && !keep[i]) continue;
    const x = t[i] - t0 - Math.round((t[i] - t0) / per) * per; if (x < -half || x >= half) continue;
    hit[Math.min(bins - 1, Math.floor(((x + half) / dur) * bins))] = 1;
  }
  let n = 0; for (const h of hit) n += h; return n / bins;
}

/**
 * Is the fold's sampling locked to the cadence? A low phaseCoverage alone does not say so: three transits of 2 h at
 * 30-min cadence are 12 points, which fill under half of 20 parts wherever they fall. So the coverage is compared with
 * what the same transits give at other periods within one cadence of this one (`trials` draws, seeded): there the
 * transits step through the cadence by a fixed, random amount each orbit, as a planet's do. p is the share of draws
 * with a coverage as low as the one seen, `locked` a coverage under `min` with p under `pMax`: at most that share of
 * real planets is called locked, whatever their number of transits. A handful of transits at the same phases happens
 * by chance and is not called locked. Returns { coverage, expected (the
 * draws' mean; null when the coverage is not low and nothing was drawn), p, locked }.
 */
export function phaseLocking(L, fit, { keep = null, bins = 20, min = 0.5, pMax = 0.01, trials = 400, seed = 11 } = {}) {
  const coverage = phaseCoverage(L, fit, { keep, bins }); if (coverage >= min) return { coverage, expected: null, p: null, locked: false };
  const { t } = L, { per, t0, dur } = fit, half = dur / 2, by = new Map();
  for (let i = 0; i < t.length; i++) { if (keep && !keep[i]) continue; const e = Math.round((t[i] - t0) / per), x = t[i] - t0 - e * per; if (Math.abs(x) < 2 * dur) { if (!by.has(e)) by.set(e, []); by.get(e).push(x); } }
  // each transit's own cadence (sectors differ), from the points around it; the points a shift can bring in are kept
  const trs = [...by].map(([e, x]) => { const d = []; for (let i = 1; i < x.length; i++) d.push(x[i] - x[i - 1]); const c = d.length ? median(Float64Array.from(d)) : L.cadence || 0; return { e, c, x: x.filter((v) => Math.abs(v) <= half + c / 2) }; }).filter((q) => q.x.length);
  const rand = rng32(seed), hit = new Uint8Array(bins); let sum = 0, low = 0;
  for (let k = 0; k < trials; k++) {
    hit.fill(0); const step = rand(), from = rand();
    for (const q of trs) { const u = from + q.e * step, s = (u - Math.floor(u) - 0.5) * q.c; for (const v of q.x) { const x = v + s; if (x >= -half && x < half) hit[Math.min(bins - 1, Math.floor(((x + half) / dur) * bins))] = 1; } }
    let n = 0; for (const h of hit) n += h; sum += n / bins; if (n / bins <= coverage + 1e-9) low++;
  }
  const p = (low + 1) / (trials + 1);
  return { coverage, expected: sum / trials, p, locked: p < pMax };
}
/** A small seeded generator (mulberry32). */
function rng32(a) { return () => { a = (a + 0x6d2b79f5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

/**
 * Is the signal a transit or the star's variability at that period? Least squares on the light curve (weights 1/σ²)
 * of three models: a constant; a constant and the transit template at (per, t0, dur); a constant and two harmonics
 * (sin and cos of 2πφ and 4πφ). Returns { box, sine } (each its Δχ² against the constant) and `variability`: true when
 * the harmonics, charged 3 ln N for their three extra parameters (BIC), explain at least as much as the box. A transit
 * is narrow and the low harmonics take only a small part of it; a box spread over a large share of the orbit is a
 * spotted or ellipsoidal star, which the harmonics fit better.
 */
export function variabilityTest(L, fit, { keep = null, ld = [0.4, 0.2] } = {}) {
  const { t, f, sigma } = L, { per, t0, dur } = fit, K = 5, A = new Float64Array(K * K), b = new Float64Array(K);
  let Sw = 0, Sy = 0, Syy = 0, Sg = 0, Sgg = 0, Sgy = 0, n = 0;
  for (let i = 0; i < t.length; i++) {
    if (keep && !keep[i]) continue;
    const w = 1 / (sigma[i] * sigma[i]), y = f[i], ph = (2 * Math.PI * (t[i] - t0)) / per, x = t[i] - t0 - Math.round((t[i] - t0) / per) * per;
    const g = Math.abs(x) < dur / 2 ? template((2 * x) / dur, ld) : 0, v = [1, Math.sin(ph), Math.cos(ph), Math.sin(2 * ph), Math.cos(2 * ph)];
    Sw += w; Sy += w * y; Syy += w * y * y; Sg += w * g; Sgg += w * g * g; Sgy += w * g * y; n++;
    for (let a = 0; a < K; a++) { b[a] += w * v[a] * y; for (let c = 0; c < K; c++) A[a * K + c] += w * v[a] * v[c]; }
  }
  if (!(n > K + 2)) return null;
  const chi0 = Syy - (Sy * Sy) / Sw;
  // the box: two parameters (constant, depth), a 2 × 2 system
  const det = Sw * Sgg - Sg * Sg, box = det > 0 ? chi0 - (Syy - (Sgg * Sy * Sy - 2 * Sg * Sy * Sgy + Sw * Sgy * Sgy) / det) : 0;
  // the harmonics: the 5 × 5 normal equations by Gaussian elimination with partial pivoting
  const M = Array.from({ length: K }, (_, a) => [...A.slice(a * K, a * K + K), b[a]]);
  for (let c = 0; c < K; c++) { let p = c; for (let r = c + 1; r < K; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; if (!(Math.abs(M[c][c]) > 0)) return null; for (let r = 0; r < K; r++) if (r !== c) { const q = M[r][c] / M[c][c]; for (let k = c; k <= K; k++) M[r][k] -= q * M[c][k]; } }
  let fitY = 0; for (let a = 0; a < K; a++) fitY += (M[a][K] / M[a][a]) * b[a];
  const sine = chi0 - (Syy - fitY);
  return { box, sine, variability: sine - 3 * Math.log(n) >= box };
}

/** Odd/even depths, depth consistency, single-event share, the robust SNR (strongest transit left out). */
export function vet(fit, { minTransits = 2 } = {}) {
  const tr = fit.transits.filter((x) => x.n >= 3), flags = [];
  const wmean = (xs) => { let a = 0, b = 0; for (const x of xs) { a += x.depth / x.err ** 2; b += 1 / x.err ** 2; } return b ? { d: a / b, s: 1 / Math.sqrt(b) } : { d: NaN, s: NaN }; };
  const odd = wmean(tr.filter((x) => Math.abs(x.epoch) % 2 === 1)), even = wmean(tr.filter((x) => Math.abs(x.epoch) % 2 === 0));
  const oddEven = Number.isFinite(odd.d) && Number.isFinite(even.d) ? (odd.d - even.d) / Math.hypot(odd.s, even.s) : 0;
  const m = wmean(tr), chi2 = tr.reduce((a, x) => a + ((x.depth - m.d) / x.err) ** 2, 0), dof = tr.length - 1;
  // p-value of chi2 with dof degrees of freedom (Wilson-Hilferty)
  const pChi = dof > 0 ? 0.5 * erfc((Math.cbrt(chi2 / dof) - (1 - 2 / (9 * dof))) / Math.sqrt(2 / (9 * dof)) / Math.SQRT2) : 1;
  const maxShare = tr.length ? Math.max(...tr.map((x) => x.share)) : 1, strongest = tr.reduce((a, x) => (!a || x.snr > a.snr ? x : a), null);
  const rest = wmean(tr.filter((x) => x !== strongest)), robust = tr.length > 1 ? rest.d / rest.s : 0;
  if (tr.length < minTransits) flags.push(`${tr.length} transit${tr.length === 1 ? '' : 's'} with data`);
  if (tr.length >= 2 && maxShare > 0.5) flags.push(`single event: one transit carries ${Math.round(100 * maxShare)}% of the SNR²`);
  // one deviant transit (another planet's transit on top of it, a gap's edge) is named, not held against the signal
  if (dof > 0 && pChi < 1e-3) {
    const dev = tr.reduce((a, x) => (!a || Math.abs(x.depth - m.d) / x.err > Math.abs(a.depth - m.d) / a.err ? x : a), null), rest2 = tr.filter((x) => x !== dev), m2 = wmean(rest2);
    const c2 = rest2.reduce((a, x) => a + ((x.depth - m2.d) / x.err) ** 2, 0), d2 = rest2.length - 1;
    const p2 = d2 > 0 ? 0.5 * erfc((Math.cbrt(c2 / d2) - (1 - 2 / (9 * d2))) / Math.sqrt(2 / (9 * d2)) / Math.SQRT2) : 1;
    flags.push(p2 < 1e-3 ? `inconsistent depths: χ²/dof ${(chi2 / dof).toFixed(1)}` : `one transit deviates (epoch ${dev.epoch}, ${((dev.depth - m.d) / dev.err).toFixed(1)}σ; another planet's transit or a gap's edge?)`);
  }
  if (Math.abs(oddEven) > 3) flags.push(`odd/even depths differ by ${Math.abs(oddEven).toFixed(1)}σ`);
  return { transits: tr.length, oddEven, odd, even, chi2dof: dof > 0 ? chi2 / dof : NaN, pDepths: pChi, maxShare, snrRobust: robust, flags };
}

/**
 * One set of transits (every other one: period 2P) with its own mid-time: the template's centre scanned over ±D/2 in
 * steps of D/40 at duration D. Returns the best { depth, err, snr, dt (days from t0), sdt (1σ of dt), transits } or
 * null. The SNR² is the Δχ² of the depth (β-scaled errors), so the 1σ of the time is where it falls by one.
 */
function fitSet(L, per2, t0, dur, { ld, keep } = {}) {
  const scan = (c, step, M) => {
    const s2 = new Float64Array(2 * M + 1).fill(-Infinity), fits = []; let ib = -1;
    for (let k = -M; k <= M; k++) {
      const x = fitAt(L, per2, c + k * step, dur, { ld, keep }); fits.push(x);
      if (x) { s2[k + M] = Math.sign(x.depth) * x.snr * x.snr; if (ib < 0 || s2[k + M] > s2[ib]) ib = k + M; }
    }
    return { s2, fits, ib, step, M, c };
  };
  // coarse (±D/2 in D/40), then fine (±2 coarse steps in D/800): the time's error at a high SNR is far below D/40
  const A = scan(t0, dur / 40, 20); if (A.ib < 0) return null;
  const B = scan(t0 + (A.ib - A.M) * A.step, dur / 800, 40);
  // the time and its 1σ: a parabola fitted to SNR² (= −χ² + const, β-scaled) over both grids where it lies within 9
  // of the peak, σ = 1/√(curvature). The crossing of peak − 1 alone reads the profile's jaggedness (a few points in
  // each ingress) and gave errors 15% small in simulations
  const top = B.s2[B.ib], xb = B.c + (B.ib - B.M) * B.step, X = [], Y = [];
  for (const G of [A, B]) for (let i = 0; i < G.s2.length; i++) if (G.s2[i] >= top - 9) { X.push(G.c + (i - G.M) * G.step - xb); Y.push(G.s2[i]); }
  let dt = xb - t0, sdt = A.M * A.step;
  if (X.length >= 5) {
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < X.length; i++) { const x = X[i], y = Y[i]; s0++; s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4; y0 += y; y1 += x * y; y2 += x * x * y; }
    // normal equations of y = a + b x + c x², by Cramer's rule
    const det3 = (m) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    const M = [s0, s1, s2, s1, s2, s3, s2, s3, s4], D = det3(M);
    if (D) {
      const b = det3([s0, y0, s2, s1, y1, s3, s2, y2, s4]) / D, c = det3([s0, s1, y0, s1, s2, y1, s2, s3, y2]) / D;
      if (c < 0) { const x0 = -b / (2 * c); if (Math.abs(x0) < 2 * A.step) { dt = xb + x0 - t0; sdt = 1 / Math.sqrt(-c); } }
    }
  }
  const b = B.fits[B.ib];
  return { depth: b.depth, err: b.err, snr: b.snr, dt, sdt: Math.min(sdt, A.M * A.step), transits: b.transits.filter((x) => x.n >= 3).length };
}

/**
 * The odd/even test of an eclipsing binary: the odd-numbered and the even-numbered transits fitted apart, each set
 * with its own depth and its own mid-time (duration held). A binary of twice the period found at P shows two eclipse
 * depths (primary and secondary) or, eccentric, a secondary away from phase 0.5 (odd and even times offset); a planet
 * shows one depth and one period. Returns { odd, even: fitSet results, depth_sigma (odd − even over their combined
 * error), dt_min (odd − even times, minutes), dt_sigma, flags } or null when one set has no transit with data.
 */
export function oddEvenTest(L, fit, { ld, keep = null, limit = 3 } = {}) {
  const P = fit.per, ev = fitSet(L, 2 * P, fit.t0, fit.dur, { ld, keep }), od = fitSet(L, 2 * P, fit.t0 + P, fit.dur, { ld, keep });
  if (!ev || !od || !ev.transits || !od.transits) return null;
  const depthSigma = (od.depth - ev.depth) / Math.hypot(od.err, ev.err), dt = od.dt - ev.dt, sdt = Math.hypot(od.sdt, ev.sdt), flags = [];
  // a set whose dip is not detected (under 3σ) has no time to compare
  const timed = od.snr >= 3 && ev.snr >= 3, dtSigma = timed && sdt > 0 ? dt / sdt : 0;
  if (Math.abs(depthSigma) > limit) flags.push(`odd/even depths differ by ${Math.abs(depthSigma).toFixed(1)}σ (${(od.depth * 1e6).toFixed(0)} and ${(ev.depth * 1e6).toFixed(0)} ppm): an eclipsing binary at ${(2 * P).toFixed(4)} d?`);
  if (Math.abs(dtSigma) > limit) flags.push(`odd/even transits offset by ${(dt * 1440).toFixed(1)} min (${Math.abs(dtSigma).toFixed(1)}σ): an eccentric eclipsing binary at ${(2 * P).toFixed(4)} d?`);
  return { odd: od, even: ev, depth_sigma: depthSigma, dt_min: dt * 1440, dt_sigma: dtSigma, flags };
}

/**
 * A secondary eclipse: the same template (period, duration) scanned over every phase at least 1.5 durations from the
 * transit, in steps of D/3. The best dip's { phase, depth, err, snr, robust (strongest event left out), ratio (its
 * depth over the transit's: the companion's surface brightness over the star's) }, and the dip at phase 0.5. Flagged
 * when min(snr, 1.5 robust) reaches `snr_min` (the search's threshold): with a ratio over `ratio_max` (0.2; KELT-9 b,
 * at 4,600 K on a 10,000 K star, reaches 0.1 in the TESS band) a companion that bright is a star.
 */
export function secondaryEclipse(L, fit, { ld, keep = null, snr_min = 7.1, ratio_max = 0.2 } = {}) {
  const P = fit.per, D = fit.dur, gap = Math.min(0.45, (1.5 * D) / P), step = D / 3 / P, flags = [];
  let best = null, half = null;
  for (let ph = gap; ph <= 1 - gap + 1e-12; ph += step) {
    const x = fitAt(L, P, fit.t0 + ph * P, D, { ld, keep }); if (!x) continue;
    if (!best || x.snr > best.x.snr) best = { x, ph };
  }
  const h = fitAt(L, P, fit.t0 + 0.5 * P, D, { ld, keep });
  if (h) half = { depth: h.depth, err: h.err, snr: h.snr };
  if (!best) return { best: null, half, flags };
  const v = vet(best.x), score = Math.min(best.x.snr, 1.5 * v.snrRobust), ratio = fit.depth > 0 ? best.x.depth / fit.depth : NaN;
  const out = { phase: best.ph, depth: best.x.depth, err: best.x.err, snr: best.x.snr, robust: v.snrRobust, ratio };
  if (score >= snr_min) flags.push(ratio > ratio_max
    ? `secondary eclipse at phase ${best.ph.toFixed(3)}, ${(ratio * 100).toFixed(0)}% of the transit's depth (SNR ${best.x.snr.toFixed(1)}): a companion that bright is a star (eclipsing binary)`
    : `secondary eclipse at phase ${best.ph.toFixed(3)}, ${(best.x.depth * 1e6).toFixed(0)} ppm (SNR ${best.x.snr.toFixed(1)}): the planet's dayside, or an eclipsing binary`);
  return { best: out, half, flags };
}

/**
 * A signal at a given ephemeris (a candidate, a TOI, a known planet) in a light curve: refined from there, then the
 * vetting of the search (single event, depth consistency, robust SNR), the odd/even test and the secondary eclipse.
 * signal: { per, t0, dur? (days; from rho when missing) }. opts: rho, ld, refine (true), others ([{ per, t0, dur }]: other
 * planets' transits, masked). Returns the found-planet
 * record of transitSearch (with odd_even and secondary) or null when no transit has data.
 */
export function characterize(t, f, signal, opts = {}) {
  const L = opts.L || prepareSearch(t, f, opts), ld = opts.ld || [0.4, 0.2];
  const dur = signal.dur > 0 ? signal.dur : centralDuration(signal.per, opts.rho || 1);
  // the transits of other planets of the star are masked: they would be read as this one's secondary eclipse or as
  // a deviant transit
  let keep = null;
  if (opts.others && opts.others.length) { keep = new Uint8Array(L.t.length).fill(1); for (const o of opts.others) maskSignal(L, o, keep); }
  const x = opts.refine === false ? fitAt(L, signal.per, signal.t0, dur, { ld, keep }) : refine(L, signal.per, signal.t0, dur, { ld, keep, rho: knownRho(opts) });
  if (!x) return null;
  return describe(L, x, { ld, keep, snr_min: opts.snr_min ?? DEFAULTS.snr_min, min_transits: opts.min_transits ?? 2 });
}

/** The record of a fitted signal: depth, SNRs, vetting, odd/even, secondary eclipse; flags of all of them. */
function describe(L, fit, { ld, keep = null, snr_min, min_transits, sde = null, alias = 'none', alternatives = [] }) {
  const v = vet(fit, { minTransits: min_transits }), oe = oddEvenTest(L, fit, { ld, keep }), se = secondaryEclipse(L, fit, { ld, keep, snr_min });
  // the full odd/even test replaces the box comparison of vet
  const flags = [...v.flags.filter((x) => !/^odd\/even/.test(x) || !oe), ...(oe ? oe.flags : []), ...se.flags];
  if (alternatives.length) flags.push(`cycle count across the gap uncertain: also ${alternatives.map((x) => `${x.per.toFixed(5)} d (SNR ${x.snr.toFixed(1)})`).join(', ')}`);
  const eb = (oe ? oe.flags.length > 0 : false) || se.flags.some((x) => /eclipsing binary\)/.test(x));
  return { per: fit.per, t0: fit.t0, dur: fit.dur, depth: fit.depth, err: fit.err, snr: fit.snr, snr_robust: v.snrRobust, sde, beta: fit.beta,
    transits: v.transits, odd_even_sigma: oe ? oe.depth_sigma : v.oddEven, depth_chi2dof: v.chi2dof, max_share: v.maxShare,
    odd_even: oe && { depth_odd: oe.odd.depth, err_odd: oe.odd.err, depth_even: oe.even.depth, err_even: oe.even.err, depth_sigma: oe.depth_sigma, dt_min: oe.dt_min, dt_sigma: oe.dt_sigma, transits_odd: oe.odd.transits, transits_even: oe.even.transits },
    secondary: se.best && { ...se.best, depth_half: se.half ? se.half.depth : null, err_half: se.half ? se.half.err : null },
    eb_like: eb, flags, alias, alternatives, per_transit: fit.transits };
}

function erfc(x) { // Numerical Recipes erfcc, |error| < 1.2e-7
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Prepare a light curve for searching: sorted, finite, its noise model and binning levels. */
export function prepareSearch(t, f, opts = {}) {
  const idx = [...t.keys()].filter((i) => Number.isFinite(t[i]) && Number.isFinite(f[i])).sort((a, b) => t[a] - t[b]);
  const T = Float64Array.from(idx, (i) => t[i]), F = Float64Array.from(idx, (i) => f[i]);
  const noise = noiseModel(T, F, opts);
  // the baseline flux: the weighted median of the flattened light curve (≈ 1)
  // the cadence: the median spacing of consecutive points (no transit, however short, lasts less than one exposure)
  const dt = []; for (let i = 1; i < T.length; i++) if (T[i] > T[i - 1]) dt.push(T[i] - T[i - 1]);
  return { t: T, f: F, sigma: noise.sigma, noise, base: median(F), span: T[T.length - 1] - T[0], cadence: dt.length ? median(Float64Array.from(dt)) : 0 };
}

/** Seasons: index ranges of the light curve split at gaps longer than `gap` days (TESS returns to a field after years). */
export function seasons(t, gap = 100) { return segments(t, gap); }

/**
 * Fold binned data B (times relative to a reference) at frequency fr into nb phase bins and slide a box of each
 * duration over it. Returns, per duration, the best dip { snr, depth, phase (box centre, cycles), dur } (snr 0: none).
 */
function foldScan(B, fr, per, nb, durs, beta, S) {
  const { W, WF, C, CF } = S;
  W.fill(0, 0, nb); WF.fill(0, 0, nb);
  const tb = B.t, wb = B.w, wfb = B.wf;
  let Wt = 0, Ft = 0;
  for (let i = 0; i < tb.length; i++) { const x = tb[i] * fr, k = ((x - Math.floor(x)) * nb) | 0; W[k] += wb[i]; WF[k] += wfb[i]; Wt += wb[i]; Ft += wfb[i]; }
  C[0] = 0; CF[0] = 0;
  for (let k = 0; k < 2 * nb; k++) { const j = k < nb ? k : k - nb; C[k + 1] = C[k] + W[j]; CF[k + 1] = CF[k] + WF[j]; }
  const out = [];
  for (const D of durs) {
    const kk = Math.max(1, Math.round(D / (per / nb))), b = beta(D);
    let best = 0, bd = 0, bs = 0;
    for (let s = 0; s < nb; s++) {
      const wi = C[s + kk] - C[s]; if (wi <= 0) continue;
      const wo = Wt - wi; if (wo <= 0) continue;
      const fin = CF[s + kk] - CF[s], dep = (Ft - fin) / wo - fin / wi;
      if (dep <= 0) continue;
      const snr = dep / (b * Math.sqrt(1 / wi + 1 / wo));
      if (snr > best) { best = snr; bd = dep; bs = s; }
    }
    out.push({ snr: best, depth: bd, phase: (bs + kk / 2) / nb, dur: kk * (per / nb) });
  }
  return out;
}

/**
 * Single-event boxes of duration D over the whole light curve: for each start bin (binned at about D/4), the box's
 * centre time, Σw and Σwf of the bins it covers. Used for long periods (few transits each): events and pair periods.
 */
function singleEvents(L, D, keep) {
  let k = 2 / 1440; while (k * 2 <= D / 4) k *= 2;
  const B = binLevel(L.t, L.f, L.sigma, k, keep), n = B.t.length, tc = new Float64Array(n), W = new Float64Array(n), F = new Float64Array(n);
  let j = 0, w = 0, fw = 0;
  for (let i = 0; i < n; i++) {
    if (j < i) { j = i; w = 0; fw = 0; }
    while (j < n && B.t[j] - B.t[i] < D) { w += B.w[j]; fw += B.wf[j]; j++; }
    // a box that runs into a gap (covers under 70% of D in its bins) is not an event
    const cover = j > i ? (B.t[j - 1] - B.t[i] + k) / D : 0;
    tc[i] = 0.5 * (B.t[i] + B.t[Math.max(i, j - 1)]); W[i] = cover > 0.7 ? w : 0; F[i] = fw;
    w -= B.w[i]; fw -= B.wf[i];
  }
  return { D, dt: k, tc, W, F };
}
/** The box SNR of a train of transits (period per, mid-time t0) from single-event boxes E: { snr, depth, transits }. */
function trainScore(E, base, beta, per, t0) {
  const { tc, W, F, dt } = E, n = tc.length; if (!n) return { snr: 0, depth: 0, transits: 0 };
  let w = 0, f = 0, m = 0;
  for (let e = Math.ceil((tc[0] - t0) / per); t0 + e * per <= tc[n - 1]; e++) {
    const x = t0 + e * per; let a = 0, b = n - 1; while (b - a > 1) { const c = (a + b) >> 1; if (tc[c] < x) a = c; else b = c; }
    const i = Math.abs(tc[a] - x) < Math.abs(tc[b] - x) ? a : b;
    if (Math.abs(tc[i] - x) <= dt && W[i] > 0) { w += W[i]; f += F[i]; m++; }
  }
  if (!w) return { snr: 0, depth: 0, transits: 0 };
  const depth = base - f / w; return { snr: (depth * Math.sqrt(w)) / beta, depth, transits: m };
}
/**
 * Long periods (pLo ... pHi) from pairs of single events: events of SNR ≥ evMin (local maxima at least D apart, the
 * strongest `maxEvents`), then for every pair of similar duration each period Δt/n in range, scored by the train of
 * boxes at that period. A planet of total SNR 7 with at most four transits has single events of SNR ≥ 3.5.
 */
function pairSearch(L, { pLo, pHi, rho, keep, durFactors, minTransits, evMin = 3, maxEvents = 150 }) {
  const beta = L.noise.beta, dLo = durFactors[0] * centralDuration(pLo, rho), dHi = durFactors[durFactors.length - 1] * centralDuration(pHi, rho);
  const durs = []; for (let D = dLo; D <= dHi * 1.0001; D *= 1.4) durs.push(D);
  const series = durs.map((D) => singleEvents(L, D, keep)), events = [];
  series.forEach((E, d) => {
    const b = beta(E.D), snr = (i) => (E.W[i] > 0 ? ((L.base - E.F[i] / E.W[i]) * Math.sqrt(E.W[i])) / b : 0);
    for (let i = 0; i < E.tc.length; i++) {
      const s = snr(i); if (s < evMin) continue;
      let peak = true; for (let j = i - 1; j >= 0 && E.tc[i] - E.tc[j] < E.D && peak; j--) if (snr(j) > s) peak = false;
      for (let j = i + 1; j < E.tc.length && E.tc[j] - E.tc[i] < E.D && peak; j++) if (snr(j) >= s) peak = false;
      if (peak) events.push({ t: E.tc[i], snr: s, d });
    }
  });
  events.sort((a, b) => b.snr - a.snr);
  const ev = events.slice(0, maxEvents), out = [];
  for (let a = 0; a < ev.length; a++) for (let c = a + 1; c < ev.length; c++) {
    if (Math.abs(ev[a].d - ev[c].d) > 2) continue;
    const dt = Math.abs(ev[c].t - ev[a].t), d = Math.max(ev[a].d, ev[c].d), E = series[d];
    for (let n = Math.max(1, Math.ceil(dt / pHi)); dt / n >= pLo; n++) {
      const per = dt / n, x = trainScore(E, L.base, beta(E.D), per, ev[a].t);
      if (x.transits >= minTransits && x.depth > 0) out.push({ per, t0: ev[a].t, dur: E.D, snr: x.snr, depth: x.depth, transits: x.transits });
    }
  }
  return { candidates: out, events: events.length };
}

/**
 * The box periodogram (step 2): { periods, snr, depth, t0, dur, sde, peaks, mode }. L from prepareSearch; opts: pmin,
 * pmax (days), rho (stellar density, solar), oversample, keep (mask), minTransits, peaks (how many to refine coherently
 * in the seasonal mode; 40).
 *
 * One season (or a baseline under 1.5 seasons): every trial period folds all the data, the frequency step set by the
 * whole baseline. Several seasons years apart: that grid would hold millions of periods, so periods short enough to
 * transit min_transits times within the longest season are first searched season by season on that season's grid,
 * each season's best box (per duration) combined as the root sum of squares of the SNRs (incoherently: each season
 * free in phase); the strongest peaks are then searched coherently over the whole baseline at the fine step, within
 * one coarse step of each. Longer periods (a few transits each, the fine grid's most numerous periods) come from pairs
 * of single events (pairSearch): the spectrum has no points there, the candidates go straight to the refinement.
 * `trains` lists every train of boxes scored there, [period, SNR] (what a page draws beyond the spectrum's last period).
 */
export function boxSpectrum(L, { pmin = 0.5, pmax = null, rho = 1, oversample = 1, keep = null, durFactors = DUR_FACTORS, minTransits = 2, peaks = 40, seasonGap = 100, fLo = 0, fHi = Infinity, pairs: doPairs = true, finish = true } = {}) {
  const span = L.span; pmax = Math.min(pmax || span / minTransits, span / Math.max(1, minTransits - 1 + 1e-9));
  const beta = L.noise.beta, ref = L.t[0];
  // binning levels per range of points: 2, 4, 8, ... min, times relative to the first point
  const cache = new Map();
  const levelOf = (a, b, dt) => { let k = 2 / 1440; while (k * 2 <= dt) k *= 2; const key = `${a}:${b}:${k}`; if (!cache.has(key)) { const B = binLevel(L.t, L.f, L.sigma, k, keep, a, b); for (let i = 0; i < B.t.length; i++) B.t[i] -= ref; cache.set(key, B); } return cache.get(key); };
  const S = { W: new Float64Array(16), WF: new Float64Array(16), C: new Float64Array(33), CF: new Float64Array(33) };
  const grow = (nb) => { if (S.W.length < nb) { S.W = new Float64Array(nb); S.WF = new Float64Array(nb); S.C = new Float64Array(2 * nb + 1); S.CF = new Float64Array(2 * nb + 1); } };
  const setup = (per) => { const d0 = centralDuration(per, rho), durs = durFactors.map((x) => x * d0), dmin = durs[0]; const nb = Math.max(8, Math.ceil(per / (dmin / 3))); grow(nb); return { durs, dmin, nb }; };
  const coherent = (per) => {
    const { durs, dmin, nb } = setup(per), B = levelOf(0, L.t.length, dmin / 3), r = foldScan(B, 1 / per, per, nb, durs, beta, S);
    const best = r.reduce((a, x) => (x.snr > a.snr ? x : a), r[0]);
    return { per, snr: best.snr, depth: best.depth, t0: ref + best.phase * per, dur: best.dur, dmin };
  };
  const P = [], SNR = [], DEP = [], T0 = [], DUR = [];
  const push = (x) => { P.push(x.per); SNR.push(x.snr); DEP.push(x.depth); T0.push(x.t0); DUR.push(x.dur); };
  const sea = seasons(L.t, seasonGap), sMax = Math.max(...sea.map(([a, b]) => L.t[b - 1] - L.t[a]));
  const seasonal = sea.length > 1 && span > 1.5 * sMax && sMax / minTransits > pmin;
  const pSplit = seasonal ? Math.min(pmax, sMax / minTransits) : pmin;
  // long periods: over the whole baseline on one season, from pairs of single events on several
  let refined = [], pairs = null;
  // (fLo, fHi: this call computes only the trial frequencies in [fLo, fHi), so that several workers can share a search)
  if (!seasonal) for (let fr = 1 / pmax; fr <= 1 / pSplit && fr < fHi; ) { const x = coherent(1 / fr); if (fr >= fLo) push(x); fr += (0.25 * x.dmin) / (x.per * span * oversample); }
  else if (pmax > pSplit && doPairs) {
    pairs = pairSearch(L, { pLo: pSplit, pHi: pmax, rho, keep, durFactors, minTransits });
    // their SDE against all pair trains (most are noise; the look-elsewhere effect of thousands of pairs is in it)
    const all = Float64Array.from(pairs.candidates, (x) => x.snr), m0 = median(all), s0 = mad(all, m0) || 1;
    for (const x of pairs.candidates) x.sde = (x.snr - m0) / s0;
    const c = pairs.candidates.sort((a, b) => b.snr - a.snr), keepC = [];
    for (const x of c) { if (keepC.length >= peaks) break; if (keepC.every((y) => Math.abs(x.per / y.per - 1) > 0.002)) keepC.push(x); }
    refined.push(...keepC.map((x) => ({ ...x, pairs: true })));
  }
  if (seasonal) {
    // incoherent part: pmin ... pSplit, season by season on the longest season's grid
    const coarse = [];
    for (let fr = 1 / pSplit; fr <= 1 / pmin && fr < fHi; ) {
      if (fr < fLo) { const d = durFactors[0] * centralDuration(1 / fr, rho); fr += (0.25 * d) / ((1 / fr) * sMax * oversample); continue; }
      const per = 1 / fr, { durs, dmin, nb } = setup(per), sum2 = new Float64Array(durs.length), dep = new Float64Array(durs.length), w = new Float64Array(durs.length);
      let t0 = NaN, top = 0;
      for (const [a, b] of sea) {
        const r = foldScan(levelOf(a, b, dmin / 3), fr, per, nb, durs, beta, S);
        r.forEach((x, k) => { sum2[k] += x.snr * x.snr; if (x.snr > 0) { dep[k] += x.depth * x.snr * x.snr; w[k] += x.snr * x.snr; } if (x.snr > top) { top = x.snr; t0 = ref + x.phase * per; } });
      }
      let k = 0; for (let j = 1; j < durs.length; j++) if (sum2[j] > sum2[k]) k = j;
      const step = (0.25 * dmin) / (per * sMax * oversample);
      coarse.push({ per, snr: Math.sqrt(sum2[k]), depth: w[k] ? dep[k] / w[k] : 0, t0, dur: durs[k], step });
      fr += step;
    }
    for (const x of coarse) push(x);
    // coherent search around the strongest coarse peaks (at least 1% apart)
    const order = [...coarse.keys()].sort((a, b) => coarse[b].snr - coarse[a].snr), pick = [];
    for (const i of order) { if (pick.length >= peaks) break; if (pick.every((j) => Math.abs(coarse[i].per / coarse[j].per - 1) > 0.01)) pick.push(i); }
    refined.push(...pick.map((i) => {
      // over the coarse peak's width: periods whose drift across the longest season stays within the box's duration
      const c = coarse[i], f0 = 1 / c.per, half = Math.max(c.step, (0.75 * c.dur) / (c.per * sMax)); let best = null;
      for (let fr = f0 - half; fr <= f0 + half; ) { const x = coherent(1 / fr); if (!best || x.snr > best.snr) best = x; fr += (0.25 * x.dmin) / (x.per * span * oversample); }
      return { ...best, coarse: c.snr };
    }));
  }
  const part = { P, SNR, DEP, T0, DUR, refined, seasonal, pSplit, seasons: sea.length, events: pairs ? pairs.events : 0, trains: pairs ? pairs.candidates.map((x) => [x.per, x.snr]) : [], levels: [...new Set([...cache.keys()].map((k) => Math.round(Number(k.split(':')[2]) * 1440)))] };
  return finish ? finishSpectrum([part], { peaks }) : part;
}

/**
 * How much of a period is tested by the data: the fraction of mid-transit phases at which two transits or more fall
 * where there are data (a point within `bin` days of the mid-time; 0.02 d). A periodic search needs two transits: at
 * a period where most phases show one or none, a planet is more likely missed than seen twice, and a dip found there
 * rests on a lucky phase. t: times (days, rising); periods: array. Returns a Float64Array of fractions (0 ... 1).
 * One unbroken stretch of length T gives 1 up to T/2 and (T − P)/P beyond, so 0.5 at T/1.5.
 */
export function twoTransitCoverage(t, periods, { phases = 48, bin = 0.02 } = {}) {
  const out = new Float64Array(periods.length), n = t.length; if (n < 2) return out;
  const t0 = t[0], span = t[n - 1] - t0, occ = new Uint8Array(Math.floor(span / bin) + 2);
  for (let i = 0; i < n; i++) occ[Math.floor((t[i] - t0) / bin)] = 1;
  for (let k = 0; k < periods.length; k++) {
    const P = periods[k]; if (!(P > 0)) continue; let good = 0;
    for (let j = 0; j < phases; j++) { let hits = 0; for (let x = ((j + 0.5) / phases) * P; x <= span && hits < 2; x += P) if (occ[Math.floor(x / bin)]) hits++; if (hits >= 2) good++; }
    out[k] = good / phases;
  }
  return out;
}
/** The longest period the data test (twoTransitCoverage at `min` or more: half the phases by default) on a grid of
 * 160 periods in log from pmin to half the span (at most `cap` days: 100, as far as the search's flattening window, sized
 * for transits of periods up to 30 d, leaves a transit whole enough; beyond it long dips come out distorted); null when none does. */
export function longestTestedPeriod(t, { pmin = 0.5, min = 0.5, cap = 100 } = {}) {
  const span = t.length ? t[t.length - 1] - t[0] : 0, hi = Math.min(cap, span / 2); if (!(hi > pmin)) return null;
  const P = Array.from({ length: 160 }, (_, i) => pmin * (hi / pmin) ** (i / 159)), c = twoTransitCoverage(t, P);
  for (let i = P.length - 1; i >= 0; i--) if (c[i] >= min) return P[i];
  return null;
}

/** The trial frequencies of a search cut into k ranges of about equal numbers of periods: [[fLo, fHi], ...]. */
export function spectrumRanges(L, { pmin = 0.5, pmax = null, rho = 1, oversample = 1, durFactors = DUR_FACTORS, minTransits = 2, seasonGap = 100 } = {}, k = 4) {
  const span = L.span; pmax = Math.min(pmax || span / minTransits, span / Math.max(1, minTransits - 1 + 1e-9));
  const sea = seasons(L.t, seasonGap), sMax = Math.max(...sea.map(([a, b]) => L.t[b - 1] - L.t[a]));
  const seasonal = sea.length > 1 && span > 1.5 * sMax && sMax / minTransits > pmin, pSplit = seasonal ? Math.min(pmax, sMax / minTransits) : pmin;
  const fs = [], step = (fr, base) => (0.25 * durFactors[0] * centralDuration(1 / fr, rho)) / ((1 / fr) * base * oversample);
  if (!seasonal) for (let fr = 1 / pmax; fr <= 1 / pSplit; fr += step(fr, span)) fs.push(fr);
  if (seasonal) for (let fr = 1 / pSplit; fr <= 1 / pmin; fr += step(fr, sMax)) fs.push(fr);
  const out = []; for (let j = 0; j < k; j++) out.push([j ? fs[Math.floor((j * fs.length) / k)] : 0, j < k - 1 ? fs[Math.floor(((j + 1) * fs.length) / k)] : Infinity]);
  return out;
}

/** Parts of a spectrum (boxSpectrum with finish: false, over complementary ranges) into one: SDE, the peaks. */
export function finishSpectrum(parts, { peaks = 40 } = {}) {
  const P = [], SNR = [], DEP = [], T0 = [], DUR = [], refined = [];
  for (const q of parts) { for (let i = 0; i < q.P.length; i++) { P.push(q.P[i]); SNR.push(q.SNR[i]); DEP.push(q.DEP[i]); T0.push(q.T0[i]); DUR.push(q.DUR[i]); } refined.push(...q.refined); }
  const { seasonal, pSplit } = parts[0], events = Math.max(...parts.map((q) => q.events)), levels = [...new Set(parts.flatMap((q) => q.levels))];
  // SDE against the median of 200 blocks in log period, interpolated
  const idx = [...P.keys()].sort((a, b) => P[b] - P[a]), sorted = (A) => Float64Array.from(idx, (i) => A[i]);
  const Ps = sorted(P), Ss = sorted(SNR), n = Ps.length, sde = new Float64Array(n), resid = new Float64Array(n), lp = Ps.map(Math.log), l0 = lp[n - 1], l1 = lp[0];
  const nbk = Math.min(200, Math.max(1, n >> 4)), blk = Array.from({ length: nbk }, () => []), bi = (x) => Math.min(nbk - 1, Math.floor(((x - l0) / (l1 - l0 || 1)) * nbk));
  for (let i = 0; i < n; i++) blk[bi(lp[i])].push(Ss[i]);
  const cen = blk.map((b, k) => [l0 + ((k + 0.5) / nbk) * (l1 - l0), b.length ? median(b) : NaN]).filter((x) => Number.isFinite(x[1]));
  const baseAt = (x) => { if (x <= cen[0][0]) return cen[0][1]; for (let k = 1; k < cen.length; k++) if (x <= cen[k][0]) { const u = (x - cen[k - 1][0]) / (cen[k][0] - cen[k - 1][0]); return cen[k - 1][1] + u * (cen[k][1] - cen[k - 1][1]); } return cen[cen.length - 1][1]; };
  for (let i = 0; i < n; i++) resid[i] = Ss[i] - baseAt(lp[i]);
  const sc = mad(resid, 0) || 1; for (let i = 0; i < n; i++) sde[i] = resid[i] / sc;
  const sdeAt = (per) => { let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (Ps[m] > per) a = m; else b = m; } return (Math.abs(Ps[a] - per) < Math.abs(Ps[b] - per) ? sde[a] : sde[b]); };
  // the peaks to refine: the coherent spectrum's strongest, and the coherently refined seasonal peaks
  const cand = [], T0s = sorted(T0), Ds = sorted(DUR), DEPs = sorted(DEP);
  for (let i = 0; i < n; i++) if (!seasonal || Ps[i] >= pSplit) cand.push({ per: Ps[i], snr: Ss[i], t0: T0s[i], dur: Ds[i], depth: DEPs[i], sde: sde[i] });
  for (const r of refined) cand.push({ per: r.per, snr: r.snr, t0: r.t0, dur: r.dur, depth: r.depth, sde: r.pairs ? r.sde : sdeAt(r.per) });
  // by SDE (the SNR's rise with period and the pair trains' look-elsewhere taken out), as BLS peaks are ranked
  cand.sort((a, b) => b.sde - a.sde);
  const top = []; for (const c of cand) { if (top.length >= peaks) break; if (top.every((d) => Math.abs(c.per / d.per - 1) > 0.01)) top.push(c); }
  return { periods: Ps, snr: Ss, depth: DEPs, t0: T0s, dur: Ds, sde, peaks: top, trains: parts.flatMap((q) => q.trains || []), mode: seasonal ? `seasonal (${parts[0].seasons} seasons; above ${pSplit.toFixed(1)} d from pairs of ${events} single events)` : 'coherent', levels };
}

/** The trial durations of the periodogram, in units of the central duration at the period and stellar density. */
export const DUR_FACTORS = Object.freeze([0.25, 0.35, 0.5, 0.7, 1, 1.35, 1.7]);

/**
 * The durations a signal at period `per` may have: { lo, hi } (days). hi: the periodogram's longest trial duration for
 * the stellar density rho (DUR_FACTORS' last × centralDuration; with rho unknown, none), the longest a transit across
 * the star lasts with room for an error in rho and some eccentricity. lo: one cadence, since exposures of `cadence`
 * smear every transit to at least that. Longer boxes fit stellar variability (half an orbit of a spotted star at 0.7 d:
 * Kepler-7, Kepler-523), shorter ones single points.
 */
export function durationLimits(per, { rho = null, cadence = 0 } = {}) {
  const hi = rho > 0 ? DUR_FACTORS[DUR_FACTORS.length - 1] * centralDuration(per, rho) : Infinity;
  return { lo: Math.min(cadence > 0 ? cadence : 0, hi), hi };
}

/** Refine (P, T0, D) with the template on a fine grid around a peak. With rho (stellar density) the duration stays
 * inside durationLimits: refine maximises Δχ², which on a variable star grows the box to half the orbit. */
export function refine(L, per, t0, dur, { ld, keep = null, span = L.span, rounds = 2, rho = null } = {}) {
  const bound = (p, d) => { const q = durationLimits(p, { rho, cadence: L.cadence }); return Math.min(q.hi, Math.max(q.lo, d)); };
  dur = bound(per, dur);
  // the mid-time is held at the epoch nearest the middle of the data, where it does not move with the period (from
  // the first transit, a step in P shifts the last transits by the whole baseline's worth: seasons years apart)
  const mid = 0.5 * (L.t[0] + L.t[L.t.length - 1]), first = (x) => x.t0 - Math.floor((x.t0 - L.t[0]) / x.per) * x.per;
  let best = fitAt(L, per, t0 + Math.round((mid - t0) / per) * per, dur, { ld, keep });
  if (!best) return null;
  // each round's grid is searched again around its best while that moves (up to three times), then halved
  for (let r = 0; r < rounds; r++) {
    for (let rep = 0, moved = true; moved && rep < 3; rep++) {
      moved = false; const c0 = best;
      const dP = (0.25 * c0.dur * c0.per) / span / (r + 1), dT = c0.dur / (6 * (r + 1));
      for (const a of [-2, -1, 0, 1, 2]) for (const b of [-3, -2, -1, 0, 1, 2, 3]) for (const c of [0.7, 0.85, 1, 1.18, 1.4]) {
        // the least-squares best (white-noise Δχ²): β(D) only scales the significance. Where β rises with D (a phase
        // curve, granulation) the β-scaled SNR prefers a template shorter than the transit, inside which the period and
        // mid-time are free to wander (WASP-18 b: a 1-h template in a 2.2-h transit, the period 1.9e-4 d off)
        const p1 = c0.per + a * dP, x = fitAt(L, p1, c0.t0 + b * dT, bound(p1, c0.dur * (r ? Math.sqrt(c) : c)), { ld, keep });
        if (x && x.snr * x.beta > best.snr * best.beta) { best = x; moved = true; }
      }
    }
  }
  return best.t0 === first(best) ? best : fitAt(L, best.per, first(best), best.dur, { ld, keep });
}

/** The period among P, P/2, P/3, 2P, 3P that the transits support (step 6 above). Returns { fit, alias }. */
export function resolveAlias(L, fit, opts = {}) {
  let cur = fit, alias = 'none';
  // shorter: the new phases must hold transits of the same depth
  for (const k of [2, 3]) {
    if (cur.per / k < (opts.pmin || 0.2)) continue;
    const x = refine(L, cur.per / k, cur.t0, cur.dur, opts); if (!x) continue;
    const added = x.transits.filter((tr) => ((tr.epoch % k) + k) % k !== 0);
    let a = 0, b = 0; for (const tr of added) { a += tr.depth / tr.err ** 2; b += 1 / tr.err ** 2; }
    const dAdd = b ? a / b : NaN, sAdd = b ? 1 / Math.sqrt(b) : NaN;
    if (b && dAdd / sAdd > 3 && Math.abs(dAdd - cur.depth) < 3 * Math.hypot(sAdd, cur.err) && x.snr > cur.snr) { cur = x; alias = `P/${k} of the strongest peak`; break; }
  }
  // longer: odd and even transits differ, one set consistent with nothing
  const v = vet(cur, opts);
  if (Math.abs(v.oddEven) > 3) {
    const weak = v.odd.d < v.even.d ? v.odd : v.even, strong = weak === v.odd ? v.even : v.odd;
    if (Math.abs(weak.d / weak.s) < 3) {
      const t0 = strong === v.odd ? cur.t0 + cur.per : cur.t0, x = refine(L, 2 * cur.per, t0, cur.dur, opts);
      if (x) { cur = x; alias = alias === 'none' ? '2P of the strongest peak (every other dip is empty)' : alias + ', then 2P'; }
    }
  }
  return { fit: cur, alias };
}

/** Mask (keep = 0) the points within ±(1 + pad/2) durations of the transits of a signal. */
export function maskSignal(L, s, keep, pad = 1) {
  const half = (s.dur * (1 + pad)) / 2;
  for (let i = 0; i < L.t.length; i++) { const x = ((L.t[i] - s.t0) / s.per) % 1, ph = (x < 0 ? x + 1 : x) * s.per; if (ph < half || s.per - ph < half) keep[i] = 0; }
  return keep;
}

/**
 * The stellar density that may limit a transit's duration: o.rho where it is known, else null. A search needs some
 * density for its grid of trial durations and takes the Sun's without one; that assumption must not cut a transit
 * short (a star of 0.05 solar: an 8.3-h transit held to 4.9 h). o.rho_known false: rho was assumed.
 */
export const knownRho = (o) => (o && o.rho > 0 && o.rho_known !== false ? o.rho : null);
/** A search's options with the defaults, rho always a number and rho_known saying whether it was given. */
const searchDefaults = (opts) => ({ ...DEFAULTS, ...opts, rho: opts.rho > 0 ? opts.rho : DEFAULTS.rho, rho_known: knownRho(opts) != null });
const DEFAULTS = { pmin: 0.5, pmax: null, rho: 1, ld: [0.4, 0.2], snr_min: 7.1, sde_min: 7, max_planets: 5, peaks: 5, min_transits: 2, oversample: 1 };
/** The options of one spectrum of a search. */
export const spectrumOptions = (o, keep) => ({ pmin: o.pmin, pmax: o.pmax, rho: o.rho, oversample: o.oversample, keep, minTransits: o.min_transits });

/** One iteration after its spectrum S: the best signal, refined, vetted and alias-resolved; null when nothing to refine. */
function searchStep(L, o, keep, S) {
  // the strongest peaks (at least 1% apart in period), refined with the template
  const fits = S.peaks.slice(0, o.peaks).map((c) => { const x = refine(L, c.per, c.t0, c.dur, { ld: o.ld, keep, rho: knownRho(o) }); return x && { ...x, sde: c.sde }; }).filter(Boolean);
  if (!fits.length) return null;
  // rank by the robust SNR (a single event cannot win), then resolve aliases of the winner
  const ranked = fits.map((x) => ({ x, v: vet(x, { minTransits: o.min_transits }) })).sort((a, b) => Math.min(b.x.snr, b.v.snrRobust * 1.5) - Math.min(a.x.snr, a.v.snrRobust * 1.5));
  // o.resolveAlias: another decision between the aliases (src/core/vetnet.js aliasResolver: a network's), same signature
  const res = (o.resolveAlias || resolveAlias)(L, ranked[0].x, { ld: o.ld, keep, pmin: o.pmin, minTransits: o.min_transits, rho: knownRho(o) }), alias = res.alias, sde = ranked[0].x.sde;
  let fit = res.fit;
  // seasons years apart: the cycle count across the gaps may not be settled. The periods one or two cycles over the
  // baseline away (P ± kP²/span) are refitted; the best is taken, the others within Δχ² = 9 of it named.
  let alternatives = [];
  if (seasons(L.t).length > 1) {
    const dP = (fit.per * fit.per) / L.span, comb = [fit];
    for (const k of [-2, -1, 1, 2]) {
      const x = refine(L, fit.per + k * dP, fit.t0, fit.dur, { ld: o.ld, keep, rho: knownRho(o) });
      if (x && comb.every((y) => Math.abs(x.per - y.per) > 0.5 * dP)) comb.push(x);
    }
    // ranked by least squares as refine is, the Δχ² in the β-scaled errors of the best
    const W = (x) => (x.snr * x.beta) ** 2;
    comb.sort((a, b) => W(b) - W(a)); fit = comb[0];
    alternatives = comb.slice(1).filter((x) => (W(fit) - W(x)) / fit.beta ** 2 < 9).map((x) => ({ per: x.per, snr: x.snr }));
  }
  const found = describe(L, fit, { ld: o.ld, keep, snr_min: o.snr_min, min_transits: o.min_transits, sde, alias, alternatives }), v = { snrRobust: found.snr_robust };
  // accepted on the SNR that survives losing its strongest transit too (× 1.5: two equal transits keep 0.71 of it), so
  // one event, however deep, cannot pass
  // one event, however deep, cannot pass. The SDE gate is for signals near the threshold: a strong one fills the
  // spectrum with its own harmonics, which raise the median and scatter the SDE is measured against
  const score = Math.min(fit.snr, 1.5 * v.snrRobust);
  return { fit, found, accept: score >= o.snr_min && (sde >= o.sde_min || score >= 2 * o.snr_min) };
}

/**
 * Search a flattened light curve for transiting planets. t (days), f (flattened, ≈ 1). Options: pmin (0.5 d), pmax
 * (span / 2), rho (stellar density, solar; 1), ld ([u1, u2] of the template; [0.4, 0.2]), snr_min (7.1), sde_min (7),
 * max_planets (5), peaks (refined per search; 5), min_transits (2), oversample (1), onProgress. Returns
 * { planets: [{ per, t0, dur, depth, err, snr, snr_robust, sde, transits, flags, alias, ... }], spectra, noise, ms }.
 */
export function transitSearch(t, f, opts = {}) {
  const t0ms = (globalThis.performance || Date).now(), o = searchDefaults(opts);
  const L = prepareSearch(t, f, opts), keep = new Uint8Array(L.t.length).fill(1), planets = [], spectra = [];
  for (let k = 0; k < o.max_planets; k++) {
    const S = boxSpectrum(L, spectrumOptions(o, keep)); spectra.push(S);
    const r = searchStep(L, o, keep, S); if (!r) break;
    if (!r.accept) { if (o.onProgress) o.onProgress({ stop: r.found }); break; }
    planets.push(r.found); if (o.onProgress) o.onProgress({ found: r.found });
    maskSignal(L, r.fit, keep);
  }
  return { planets, spectra, noise: { white: L.noise.white, betas: L.noise.betas }, points: L.t.length, span: L.span, ms: (globalThis.performance || Date).now() - t0ms };
}

/**
 * The same search with the spectra computed elsewhere: opts.spectrum(L, spectrumOptions) -> Promise of what
 * boxSpectrum returns (for example by workers over spectrumRanges, merged with finishSpectrum). Same result.
 */
export async function transitSearchAsync(t, f, opts = {}) {
  const t0ms = (globalThis.performance || Date).now(), o = searchDefaults(opts);
  const L = prepareSearch(t, f, opts), keep = new Uint8Array(L.t.length).fill(1), planets = [], spectra = [];
  const spectrum = opts.spectrum || (async (LL, so) => boxSpectrum(LL, so));
  for (let k = 0; k < o.max_planets; k++) {
    const S = await spectrum(L, spectrumOptions(o, keep)); spectra.push(S);
    const r = searchStep(L, o, keep, S); if (!r) break;
    if (!r.accept) { if (o.onProgress) o.onProgress({ stop: r.found }); break; }
    planets.push(r.found); if (o.onProgress) o.onProgress({ found: r.found });
    maskSignal(L, r.fit, keep);
  }
  return { planets, spectra, noise: { white: L.noise.white, betas: L.noise.betas }, points: L.t.length, span: L.span, ms: (globalThis.performance || Date).now() - t0ms };
}
