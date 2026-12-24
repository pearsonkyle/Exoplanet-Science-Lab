// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The transit search and the vetting of a signal, for scripts: the MCP tools transit_search and transit_characterize,
// Python's esl.transit_search / esl.characterize_transit / esl.tess_light_curves, the Photometry page's search panel
// and tools/tess/search_tess.mjs all call these, so they share one preparation, one search and one summary.
//
//   prepareForSearch(parts, opts)   light curves (one per sector or file) → one flattened light curve
//   searchLightCurve(lc, opts)      the search (src/core/transitsearch.js) → JSON: signals with their vetting and
//                                   verdicts (measured again with their transits masked from the trend), the
//                                   noise, a thinned spectrum, and known ephemerides refitted
//   characterizeSignal(lc, s, opts) one ephemeris (a candidate, a TOI) refitted and vetted, with its folded light curve
//   residualSearch(lc, known, opts) what is left once the known planets' transits are taken out at their measured times:
//                                   the strongest dips (below the threshold too), each vetted, and detection limits
//   mastRequests / pickLightCurves  the MAST portal requests that list a TIC id's TESS light curves and the choice of one
//                                   per sector; each host does the HTTP itself (no network here)
//   tessPartFromFits(bytes | base64) a TESS light-curve FITS file as a part
//
// No DOM, no network: Node, the browser and the Python package's embedded engine.
import { transitSearch, transitSearchAsync, characterize, centralDuration, template, prepareSearch, refine, boxSpectrum, fitAt, twoTransitCoverage, longestTestedPeriod, vet, oddEvenTest, secondaryEclipse, seasons, durationLimits, phaseLocking, variabilityTest, knownRho } from './transitsearch.js';
import { loadVetModel, aliasResolver, scoreTransits, aliasProbabilities } from './vetnet.js';
import { ALIAS } from './mlsets.js';
import { isProminent, prominentDips, isIsolated, aboveNull, listedDips, SHAPE_FLAGS } from './survey.js';
import { massFromRadiusCK17 } from './relations.js';
import { flatten, clipOutliers, trimAfterGaps, stitch, nanMedian, nanStd } from './lcprep.js';
import { lightCurveFromFits } from './lcfits.js';

export const SEARCH_API_VERSION = 1;
const fin = Number.isFinite;

// ---- light curves ---------------------------------------------------------------------------------------------------

/** The flattening window (days) for a search up to pmax at stellar density rho: three times the longest transit
 * searched for (periods to 30 d), between 0.5 and 1.5 d, so that no transit is flattened away. */
export const searchWindow = (pmax = 30, rho = 1) => Math.min(1.5, Math.max(0.5, 3 * centralDuration(Math.min(pmax || 30, 30), rho || 1)));

/**
 * Light curves → one flattened light curve for the search. parts: [{ name?, t (days), f, e?, sector?, author? }] (each
 * one sector or one file; any normalisation). Per part: non-finite and non-positive flux out, 30 min after gaps (60 min at the start) trimmed
 * (trimMinutes), 4σ outliers clipped against a 30-min smooth (clipSigma; dips are kept: only points above the
 * smooth by 4σ are clipped, so a deep transit is not), normalised, and divided by a time-windowed biweight trend of
 * `window` days (default searchWindow(pmax, rho)); opts.signals [{ per, t0, dur }] (days) are masked from the trend
 * (±1 duration). Returns { t, f, e, window, parts: [{ name, sector, author, n,
 * clipped, trimmed, scatter_ppm }], points }.
 */
export function prepareForSearch(parts, opts = {}) {
  const window = opts.window > 0 ? opts.window : searchWindow(opts.pmax, opts.rho), rows = [], info = [];
  for (const [k, P] of parts.entries()) {
    const n = P.t.length, good = Uint8Array.from({ length: n }, (_, i) => (fin(P.t[i]) && fin(P.f[i]) && P.f[i] > 0 ? 1 : 0));
    const trim = opts.trimMinutes === 0 ? new Uint8Array(n) : trimAfterGaps(P.t, good, opts.trimMinutes ?? 30, 1 / 24);
    // clip only upward outliers: a transit (or an eclipse) is a dip and must survive
    const m0 = nanMedian(P.f), keep = clipOutliers(P.t, P.f, Uint8Array.from(P.f, (v) => (v < m0 ? 1 : 0)), opts.clipSigma ?? 4);
    const idx = []; let nt = 0, nc = 0;
    for (let i = 0; i < n; i++) { if (!good[i]) continue; if (trim[i]) { nt++; continue; } if (!keep[i]) { nc++; continue; } idx.push(i); }
    if (idx.length < 50) { info.push({ name: P.name || `part ${k + 1}`, sector: P.sector ?? null, author: P.author || null, n: idx.length, skipped: `only ${idx.length} usable points` }); continue; }
    idx.sort((a, b) => P.t[a] - P.t[b]);
    const t = Float64Array.from(idx, (i) => P.t[i]), f0 = Float64Array.from(idx, (i) => P.f[i]), med = nanMedian(f0), f = f0.map((v) => v / med);
    const e = Float64Array.from(idx, (i) => (P.e && fin(P.e[i]) && P.e[i] > 0 ? P.e[i] / med : NaN));
    // transits already found are left out of the trend (±1 duration about each), so that it does not dip under them
    const mask = opts.signals && opts.signals.length ? Uint8Array.from(t, (x) => (opts.signals.some((q) => { const d = ((((x - q.t0) / q.per) % 1) + 1.5) % 1 - 0.5; return Math.abs(d * q.per) < q.dur; }) ? 1 : 0)) : null;
    const { flat } = flatten(t, f, { window, breakTolerance: 0.5, mask });
    const ok = []; for (let i = 0; i < t.length; i++) if (fin(flat[i])) { ok.push(i); rows.push([t[i], flat[i], e[i]]); }
    info.push({ name: P.name || `part ${k + 1}`, sector: P.sector ?? null, author: P.author || null, n: ok.length, clipped: nc, trimmed: nt, scatter_ppm: 1e6 * nanStd(Float64Array.from(ok, (i) => flat[i])) });
  }
  if (!rows.length) throw new Error('no light curve had enough usable points (50 at least)');
  rows.sort((a, b) => a[0] - b[0]);
  // the same cadence twice (a sector in 20 s and in 2 min): the first is kept
  const keep = rows.filter((r, i) => i === 0 || r[0] - rows[i - 1][0] > 1 / 86400);
  return { t: Float64Array.from(keep, (r) => r[0]), f: Float64Array.from(keep, (r) => r[1]), e: Float64Array.from(keep, (r) => r[2]), window, parts: info, points: keep.length };
}

const r = (x, d = 6) => (fin(x) ? Number(x.toFixed(d)) : null);

/**
 * The verdict on a signal: 'eclipsing binary?' (the odd/even test or a secondary eclipse too bright for a planet),
 * 'single event' or 'too few transits' (not periodic yet), 'planet candidate' otherwise; with the reasons.
 */
export function verdictOf(s) {
  if (s.eb_like) return { verdict: 'eclipsing binary?', why: s.flags.filter((x) => /odd\/even|eclipsing binary\)/.test(x)) };
  const single = s.flags.find((x) => /single event/.test(x)), few = s.flags.find((x) => /transits? with data$/.test(x));
  if (single || few) return { verdict: few ? 'too few transits' : 'single event', why: [single || few] };
  return { verdict: 'planet candidate', why: s.flags };
}

/** A found signal (transitSearch's planets, characterize's result) as JSON for scripts: depths in ppm, times in the
 * light curve's system, durations in hours, the verdict, and per transit { epoch, tc, depth_ppm, err_ppm, snr }. */
export function signalSummary(s) {
  if (!s) return null;
  const v = verdictOf(s);
  return {
    period: r(s.per, 7), t0: r(s.t0, 6), duration_hours: r(s.dur * 24, 3), depth_ppm: r(s.depth * 1e6, 1), depth_err_ppm: r(s.err * 1e6, 1),
    snr: r(s.snr, 2), snr_robust: r(s.snr_robust, 2), sde: s.sde == null ? null : r(s.sde, 2), beta: r(s.beta, 3), transits: s.transits,
    rp_rs: s.depth > 0 ? r(Math.sqrt(s.depth), 4) : null,
    odd_even: s.odd_even ? { depth_odd_ppm: r(s.odd_even.depth_odd * 1e6, 1), err_odd_ppm: r(s.odd_even.err_odd * 1e6, 1), depth_even_ppm: r(s.odd_even.depth_even * 1e6, 1), err_even_ppm: r(s.odd_even.err_even * 1e6, 1),
      depth_sigma: r(s.odd_even.depth_sigma, 2), dt_min: r(s.odd_even.dt_min, 2), dt_sigma: r(s.odd_even.dt_sigma, 2), transits_odd: s.odd_even.transits_odd, transits_even: s.odd_even.transits_even } : null,
    secondary: s.secondary ? { phase: r(s.secondary.phase, 4), depth_ppm: r(s.secondary.depth * 1e6, 1), err_ppm: r(s.secondary.err * 1e6, 1), snr: r(s.secondary.snr, 2), snr_robust: r(s.secondary.robust, 2),
      ratio: r(s.secondary.ratio, 3), depth_half_ppm: s.secondary.depth_half == null ? null : r(s.secondary.depth_half * 1e6, 1), err_half_ppm: s.secondary.err_half == null ? null : r(s.secondary.err_half * 1e6, 1) } : null,
    eclipsing_binary: !!s.eb_like, verdict: v.verdict, reasons: v.why, flags: s.flags, alias: s.alias || 'none',
    alternatives: (s.alternatives || []).map((a) => ({ period: r(a.per, 7), snr: r(a.snr, 2) })),
    per_transit: (s.per_transit || []).map((x) => ({ epoch: x.epoch, tc: r(s.t0 + x.epoch * s.per, 6), depth_ppm: r(x.depth * 1e6, 1), err_ppm: r(x.err * 1e6, 1), snr: r(x.snr, 2), points: x.n })),
  };
}

/** A spectrum thinned to at most `n` points (the highest SNR in each bin of log period, so no peak is lost). */
export function thinSpectrum(S, n = 1500, pmax = null) {
  const q = thinGrid(S, n), l = pmax ? longTrains(S, pmax) : null;
  return l ? { periods: [...l.periods, ...q.periods], snr: [...l.snr, ...q.snr], sde: [...l.periods.map(() => null), ...q.sde], trains_above: q.periods[0] } : q;
}
function thinGrid(S, n) {
  const P = S.periods, m = P.length;
  if (m <= n) return { periods: Array.from(P, (x) => r(x, 6)), snr: Array.from(S.snr, (x) => r(x, 3)), sde: Array.from(S.sde, (x) => r(x, 3)) };
  const l0 = Math.log(P[0]), l1 = Math.log(P[m - 1]), out = { periods: [], snr: [], sde: [] };
  let b = -1, best = -1;
  const push = () => { if (best >= 0) { out.periods.push(r(P[best], 6)); out.snr.push(r(S.snr[best], 3)); out.sde.push(r(S.sde[best], 3)); } };
  for (let i = 0; i < m; i++) {
    const k = Math.min(n - 1, Math.floor(((Math.log(P[i]) - l0) / (l1 - l0 || 1)) * n));
    if (k !== b) { push(); b = k; best = i; } else if (S.snr[i] > S.snr[best]) best = i;
  }
  push();
  return out;
}

/** The light curve folded on a signal: binned flux around the transit (±phaseHalf durations) and over the whole orbit.
 * Returns { transit: { hours, flux, err, n, model }, orbit: { phase, flux, err, n }, even, odd: { hours, flux, err } (the
 * transits of even and of odd epochs, in half as many bins) } (flux ≈ 1). */
export function foldSignal(t, f, s, { bins = 60, half = 2.5, orbitBins = 200 } = {}) {
  const P = s.per, D = s.dur, bin = (xs, ys, lo, hi, nb) => {
    const sum = new Float64Array(nb), sq = new Float64Array(nb), cnt = new Uint32Array(nb);
    for (let i = 0; i < xs.length; i++) { const k = Math.floor(((xs[i] - lo) / (hi - lo)) * nb); if (k < 0 || k >= nb) continue; sum[k] += ys[i]; sq[k] += ys[i] * ys[i]; cnt[k]++; }
    const x = [], y = [], e = [], n = [];
    for (let k = 0; k < nb; k++) { if (!cnt[k]) continue; const m = sum[k] / cnt[k], v = Math.max(0, sq[k] / cnt[k] - m * m); x.push(lo + ((k + 0.5) * (hi - lo)) / nb); y.push(m); e.push(cnt[k] > 1 ? Math.sqrt(v / (cnt[k] - 1)) : NaN); n.push(cnt[k]); }
    return { x, y, e, n };
  };
  const dtt = [], ft = [], ph = [], fo = [], par = [[[], []], [[], []]];
  for (let i = 0; i < t.length; i++) {
    let x = ((t[i] - s.t0) / P) % 1; if (x < 0) x += 1;
    ph.push(x); fo.push(f[i]);
    const d = (x > 0.5 ? x - 1 : x) * P;
    if (Math.abs(d) < half * D) { dtt.push(d * 24); ft.push(f[i]); const q = par[((Math.round((t[i] - s.t0) / P) % 2) + 2) % 2]; q[0].push(d * 24); q[1].push(f[i]); }
  }
  const T = bin(dtt, ft, -half * D * 24, half * D * 24, bins), O = bin(ph, fo, 0, 1, orbitBins);
  // even epochs (0, 2, ...) and odd ones apart, in half as many bins: an eclipsing binary at twice the period shows two depths
  const half2 = (q) => { const B = bin(q[0], q[1], -half * D * 24, half * D * 24, Math.max(10, bins >> 1)); return { hours: B.x.map((v) => r(v, 4)), flux: B.y.map((v) => r(v, 7)), err: B.e.map((v) => r(v, 7)) }; };
  const base = 1;
  return {
    transit: { hours: T.x.map((v) => r(v, 4)), flux: T.y.map((v) => r(v, 7)), err: T.e.map((v) => r(v, 7)), n: T.n, model: T.x.map((h) => r(base - s.depth * template((2 * h) / (D * 24)), 7)) },
    orbit: { phase: O.x.map((v) => r(v, 4)), flux: O.y.map((v) => r(v, 7)), err: O.e.map((v) => r(v, 7)), n: O.n },
    even: half2(par[0]), odd: half2(par[1]),
  };
}

// ---- networks (opts.classifier) ---------------------------------------------------------------------------------------
// opts.classifier: { alias, event, own? }: the bytes of model files (.eslm; the host fetches them) or loaded models. With
// `alias` the network joins the decision between a period and its aliases (after the rules; src/core/vetnet.js);
// with `event` every transit of every signal gets the network's score, reported as the signal's `ml`.
const modelOf = (m, task) => (!m ? null : m.layers ? m : loadVetModel(typeof m === 'string' ? base64Bytes(m) : m, task)); // bytes, base64 (Python's bridge) or a loaded model
function classifierOf(opts) {
  const c = opts.classifier; if (!c) return null;
  if (!c._nets) {
    const nets = { alias: modelOf(c.alias, 'alias'), event: modelOf(c.event, 'event') };
    // `own`: a model of the user's (or several), each in place of the site's network for its task
    for (const m of c.own ? [].concat(c.own) : []) { const n = modelOf(m, null); if (!(n.meta.task in nets)) throw new Error(`this model is for '${n.meta.task}': the search uses 'event' and 'alias' models`); nets[n.meta.task] = n; }
    Object.defineProperty(c, '_nets', { value: nets });
  }
  return c._nets;
}
/** The networks' view of a signal (found by the search or characterised): { model, transits: [{ epoch, tc, score }],
 * median, doubtful (transits scored under 0.5), transit_snr (the signal's SNR over √transits), scorable (transit_snr ≥ 4:
 * below it single transits are in the noise and low scores are expected) } from the event network, and with the alias network
 * alias: { true_period ('P', 'P/2', 'P/3', '2P', '3P': the true period in units of this one), p, period (days) }.
 * null without an event model. */
function mlOf(nets, L, x) {
  if (!nets || !nets.event || !x) return null;
  const Lp = prepareSearch(L.t, L.f), tr = scoreTransits(nets.event, Lp, x), sc = tr.map((q) => q.score).sort((a, b) => a - b);
  const out = { model: nets.event.meta.name || 'event', transits: tr.map((q) => ({ epoch: q.epoch, tc: r(q.tc, 6), score: r(q.score, 3), coverage: r(q.coverage, 2) })), median: sc.length ? r(sc[sc.length >> 1], 3) : null, doubtful: sc.filter((v) => v < 0.5).length,
    // one transit's own SNR: under about 4 a single transit is in the noise and its score says little (recovery at 1% false
    // alarms is 64% at SNR 4 to 6, 37% under 4), however sure the folded signal is
    transit_snr: x.transits > 0 ? r(x.snr / Math.sqrt(x.transits), 2) : null, scorable: x.transits > 0 && x.snr / Math.sqrt(x.transits) >= 4 };
  if (nets.alias) { const q = aliasProbabilities(nets.alias, Lp, x); out.alias = { true_period: ALIAS.classes[q.best], p: r(q.p[q.best], 3), period: r(x.per * ALIAS.ratios[q.best], 6) }; }
  return out;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/**
 * The periodogram without the aliases of the signals found. A planet of period P raises the spectrum at every simple
 * ratio of P (P/2, 2P, 3P/2, ...), the same dips counted at another period, and a strong one lifts the whole spectrum.
 * spec: a thinned spectrum { periods, snr } (periods in either order); found: [{ period, duration_hours }]; span (days).
 * With `residual` (the spectrum of the light curve after the transits of every signal found were taken out, in the same
 * bins: what the search computes last, when it stopped because nothing more passed) snr_clean is that spectrum, with
 * the signals' own peaks kept from the first (clean_method 'residual'): nothing is assumed about where aliases fall.
 * Without it ('comb'): a point within the width of a peak (2 D / span in relative period, at least 0.5%) of
 * period × a/b (a, b ≤ max, not the period itself) is replaced by the median of the 60 nearest points that are not.
 * Returns { snr_clean, clean_method, aliases: [{ signal (index), ratio 'a/b', period, snr (the peak in the first
 * spectrum) }] (the comb's peaks that rose above the spectrum's median by 3 at least) }.
 */
export function cleanSpectrum(spec, found, span, { max = 6, residual = null } = {}) {
  const P = spec.periods, n = P.length, own = new Uint8Array(n), al = new Int32Array(n).fill(-1), list = [];
  let lo = Infinity, hi = -Infinity; for (const p of P) { if (p < lo) lo = p; if (p > hi) hi = p; } // either order
  found.forEach((s, k) => {
    const tol = Math.max(0.005, (2 * (s.duration_hours / 24)) / span);
    for (let a = 1; a <= max; a++) for (let b = 1; b <= max; b++) {
      if (gcd(a, b) !== 1) continue;
      const pr = (s.period * a) / b; if (pr < lo * (1 - tol) || pr > hi * (1 + tol)) continue;
      let top = -Infinity;
      for (let i = 0; i < n; i++) if (Math.abs(P[i] / pr - 1) < tol) { if (a === b) own[i] = 1; else if (al[i] < 0) al[i] = list.length; top = Math.max(top, spec.snr[i]); }
      if (a !== b) list.push({ signal: k, ratio: `${a}/${b}`, period: r(pr, 6), snr: r(top, 2) });
    }
  });
  const free = []; for (let i = 0; i < n; i++) if (al[i] < 0 && !own[i] && spec.snr[i] != null) free.push(i);
  const med = (xs) => { const v = xs.map((i) => spec.snr[i]).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : 0; }, base = med(free), clean = spec.snr.slice();
  const aliases = list.filter((x) => fin(x.snr) && x.snr > base + 3);
  if (residual && residual.length === n && found.length) {
    for (let i = 0; i < n; i++) if (!own[i] && spec.snr[i] != null && residual[i] != null) clean[i] = r(Math.min(spec.snr[i], residual[i]), 3);
    return { snr_clean: clean, clean_method: 'residual', aliases };
  }
  let q = 0;
  for (let i = 0; i < n; i++) if (al[i] >= 0 && !own[i] && spec.snr[i] != null) { while (q < free.length && free[q] < i) q++; clean[i] = r(Math.min(spec.snr[i], med(free.slice(Math.max(0, q - 30), q + 30))), 3); }
  return { snr_clean: clean, clean_method: found.length ? 'comb' : null, aliases };
}

const LONG_BINS = 200;
/**
 * The long periods of a seasonal search for a figure. Beyond the spectrum's longest period (half the longest season)
 * the search has no grid: it scores trains of boxes through pairs of single events (boxSpectrum's `trains`). This is
 * the best train's SNR in each of 200 bins of log period from there to pmax, null where no pair gave a period: what
 * was searched there, on the same SNR scale. Returns { periods, snr } (periods falling) or null (one season, or pmax
 * inside the grid).
 */
export function longTrains(S, pmax) {
  const tr = (S && S.trains) || []; let p0 = -Infinity; for (const p of S.periods) if (p > p0) p0 = p;
  if (!tr.length || !(pmax > p0 * 1.02)) return null;
  const l0 = Math.log(p0), l1 = Math.log(pmax), best = new Array(LONG_BINS).fill(null), periods = [], snr = [];
  for (const [p, x] of tr) { if (!(p > p0 && p <= pmax)) continue; const k = Math.min(LONG_BINS - 1, Math.floor(((Math.log(p) - l0) / (l1 - l0)) * LONG_BINS)); if (best[k] == null || x > best[k]) best[k] = r(x, 3); }
  for (let k = LONG_BINS - 1; k >= 0; k--) { periods.push(r(Math.exp(l0 + ((k + 0.5) / LONG_BINS) * (l1 - l0)), 6)); snr.push(best[k]); }
  return { periods, snr };
}

/**
 * The width of a planet's Hill sphere as a fraction of its period: an orbit within one Hill radius, a (q/3)^(1/3), of
 * the planet's has a period within 1.5 (q/3)^(1/3) of its own (Kepler's third law). No second planet stays there, so
 * a dip at such a period is what the subtraction left of the planet. q: the planet's mass over the star's.
 */
export const hillPeriodZone = (q) => 1.5 * Math.cbrt(q / 3);
/**
 * Hill stability (Gladman 1993): two planets on circular, coplanar orbits can never come close when their orbits are
 * more than 2√3 mutual Hill radii apart, (a2 − a1)/a > 2.40 (q1 + q2)^(1/3). Closer than that nothing forbids an
 * encounter, and such pairs are lost within a few thousand orbits unless a resonance protects them (the co-orbital
 * 1:1 for one). For a companion of negligible mass beside a planet of mass ratio q: the period ratios [inner, outer]
 * between which an orbit is not Hill-stable, (1 ∓ 2.40 q^(1/3))^(3/2). An eccentric planet's zone is wider: this is
 * the least that is excluded.
 */
export const hillStableZone = (q) => { const d = 2.4 * Math.cbrt(q); return [Math.max(0, 1 - d) ** 1.5, (1 + d) ** 1.5]; };
/** The least share of mid-transit phases showing two transits for a period to count as tested (twoTransitCoverage). */
export const TESTED_COVERAGE = 0.5;
/** A dip whose fold samples under this share of its transit's phases, and fewer than its transits would at 99% of the periods
 * within a cadence of its own (phaseLocking: the period is locked to it), is flagged 'undersampled'. */
export const SAMPLED_COVERAGE = 0.5;
/** The flags of residualSearch that set a dip aside whatever its SNR: never a candidate, never listed as a dip. */
export const SET_ASIDE = Object.freeze(['residue', 'unstable', 'untested', 'duration', 'variability', 'undersampled']);
/**
 * A transiting planet's mass ratio from its depth, where no mass is given: radius from the depth and the star's
 * radius (rstar, solar; without it the main sequence's at the density rho: R = rho^-0.57, M = rho R³), mass from Chen
 * & Kipping (2017), one Jupiter mass above 11.3 R⊕ where that relation is not single-valued. An estimate for the Hill
 * sphere only (it enters as a cube root).
 */
export function massRatioFromDepth(depth, rho = 1, { rstar = null, mstar = null } = {}) {
  if (!(depth > 0)) return null;
  const R = rstar > 0 ? rstar : (rho > 0 ? rho : 1) ** -0.57, M = mstar > 0 ? mstar : (rho > 0 ? rho : 1) * R ** 3, rE = Math.sqrt(depth) * R * 109.2, m = massFromRadiusCK17(rE);
  return ((m ? m.value : rE > 11.3 ? 317.8 : 1) * 3.003e-6) / M;
}

/** The spectrum S2 (same trial periods as S) in the bins thinSpectrum(S, n) made: the highest SNR of each; null when
 * the periods differ. */
export function thinLike(S, S2, n, pmax = null) {
  const th = thinLikeGrid(S, S2, n), l = th && pmax ? longTrains(S, pmax) : null; if (!l) return th;
  const l2 = longTrains(S2, pmax); return [...(l2 && l2.snr.length === l.snr.length ? l2.snr : l.snr.map(() => null)), ...th];
}
function thinLikeGrid(S, S2, n) {
  const P = S.periods, m = P.length; if (!S2 || S2.periods.length !== m) return null;
  if (m <= n) return Array.from(S2.snr, (x) => r(x, 3));
  const l0 = Math.log(P[0]), l1 = Math.log(P[m - 1]), out = [];
  let b = -1, best = -Infinity;
  for (let i = 0; i < m; i++) { const k = Math.min(n - 1, Math.floor(((Math.log(P[i]) - l0) / (l1 - l0 || 1)) * n)); if (k !== b) { if (b >= 0) out.push(r(best, 3)); b = k; best = S2.snr[i]; } else if (S2.snr[i] > best) best = S2.snr[i]; }
  out.push(r(best, 3));
  return out;
}

/** The strongest peaks of a search's first spectrum (S.peaks: by SDE), each named: one of the signals found, an alias
 * of one (period × a/b, a and b to 6; × 1/b to 12), or, with the alias network, what the network makes of it: its own
 * period, or an alias of a period it names (true period = this × 1/2, 1/3, 2, 3). snr_left: the SNR at that period in
 * the search's last spectrum (the transits of every signal found taken out), when there is one. */
function namePeaks(S, L, found, span, nets, o, left = null, top = 8) {
  const out = [], Lp = nets && nets.alias ? prepareSearch(L.t, L.f) : null;
  for (const c of S.peaks || []) {
    if (out.length >= top) break;
    const row = { period: r(c.per, 6), sde: r(c.sde, 2), is: 'unexplained' };
    for (const [k, s] of found.entries()) {
      const tol = Math.max(0.005, (2 * (s.duration_hours / 24)) / span);
      for (let a = 1; a <= 6 && row.is === 'unexplained'; a++) for (let b = 1; b <= (a === 1 ? 12 : 6); b++) if (gcd(a, b) === 1 && Math.abs((c.per * b) / (s.period * a) - 1) < tol) { row.is = a === b ? 'signal' : 'alias'; row.signal = k; row.ratio = `${a}/${b}`; break; }
      if (row.is !== 'unexplained') break;
    }
    if (row.is === 'unexplained' && Lp) {
      const x = refine(Lp, c.per, c.t0, c.dur, { ld: o.ld, rho: knownRho(o) }); if (x) { const q = aliasProbabilities(nets.alias, Lp, x); row.snr = r(x.snr, 2); row.network = { true_period: ALIAS.classes[q.best], p: r(q.p[q.best], 3), period: r(x.per * ALIAS.ratios[q.best], 6) }; }
    }
    // what the search's last spectrum (every signal's transits out) has at this period
    if (left) { let m = -Infinity; for (let i = 0; i < left.periods.length; i++) if (Math.abs(left.periods[i] / c.per - 1) < 0.01 && left.snr[i] > m) m = left.snr[i]; if (fin(m)) row.snr_left = r(m, 2); }
    out.push(row);
  }
  return out;
}

function searchOpts(lc, opts) {
  const span = lc.t.length ? lc.t[lc.t.length - 1] - lc.t[0] : 0;
  return { pmin: opts.pmin ?? 0.5, pmax: opts.pmax ?? Math.min(100, span / 2), rho: opts.rho > 0 ? opts.rho : 1, rho_known: knownRho(opts) != null, max_planets: opts.max_planets ?? 5, snr_min: opts.snr_min ?? 7.1, sde_min: opts.sde_min ?? 7, min_transits: opts.min_transits ?? 2, oversample: opts.oversample ?? 1 };
}

function prepared(lc, opts, signals = null) {
  // flatten unless told the light curve is flat already (flatten: false); a flat light curve is unchanged by it
  // lc.parts: several light curves (TESS sectors), each normalised and flattened on its own
  if (opts.flatten === false && !lc.parts) return { t: Float64Array.from(lc.t), f: Float64Array.from(lc.f), window: null, parts: null };
  return prepareForSearch(lc.parts || [{ name: lc.name || 'light curve', t: lc.t, f: lc.f, e: lc.e }], { window: opts.window, pmax: opts.pmax, rho: opts.rho, signals });
}

// A trend fitted through a transit dips under it: in 1000 ppm noise a 1200 ppm transit of 2.7 h lost a fifth of its
// depth to a 17-h biweight (the transit's points are not outliers to it). So what is found is measured again on the
// light curve flattened with the transits masked, from the search's ephemerides.
function remeasure(lc, opts, L, fits, o) {
  if ((opts.flatten === false && !lc.parts) || !fits.length) return { L, fits };
  const L2 = prepared(lc, opts, fits.map((x) => ({ per: x.per, t0: x.t0, dur: x.dur })));
  return { L: L2, fits: fits.map((x) => { const y = characterize(L2.t, L2.f, { per: x.per, t0: x.t0, dur: x.dur }, { rho: o.rho, rho_known: o.rho_known, snr_min: o.snr_min, min_transits: o.min_transits, others: fits.filter((z) => z !== x) }); return y ? { ...y, sde: x.sde, alias: x.alias, alternatives: x.alternatives, flags: [...y.flags, ...x.flags.filter((f) => /cycle count/.test(f))] } : x; }) };
}

function report(lc, L0, res, o, opts, t0ms) {
  const { L, fits } = remeasure(lc, opts, L0, res.planets, o);
  res = { ...res, planets: fits };
  const known = (opts.known || []).filter((k) => k && k.period > 0 && fin(k.t0)).map((k) => {
    // the other signals found are masked (not the one this ephemeris is: the same period, or a simple ratio of it)
    const same = (z) => [[1, 1], [1, 2], [2, 1], [1, 3], [3, 1]].some(([a, b]) => Math.abs((z.per * b) / (k.period * a) - 1) < 2e-3);
    const x = characterize(L.t, L.f, { per: k.period, t0: k.t0, dur: k.duration_hours > 0 ? k.duration_hours / 24 : null }, { rho: o.rho, rho_known: o.rho_known, snr_min: o.snr_min, others: res.planets.filter((z) => !same(z)) });
    return { name: k.name || null, period_given: k.period, t0_given: k.t0, ...(x ? signalSummary(x) : { verdict: 'no transit with data' }) };
  });
  const nets = classifierOf(opts), found = res.planets.map((p) => { const s = signalSummary(p), ml = mlOf(nets, L, p); return ml ? { ...s, ml } : s; });
  // which found signal is which known one (the period within 0.2%, or a simple ratio of it)
  for (const s of found) {
    for (const k of opts.known || []) {
      const hit = [[1, 1], [1, 2], [2, 1], [1, 3], [3, 1]].find(([a, b]) => k.period > 0 && Math.abs((s.period * b) / (k.period * a) - 1) < 2e-3);
      if (hit) { s.known = { name: k.name || null, ratio: hit[0] === hit[1] ? '1' : `${hit[0]}/${hit[1]}` }; break; }
    }
  }
  const S = res.spectra[0];
  return {
    version: SEARCH_API_VERSION, points: res.points, span_days: r(res.span, 3), window_days: L.window == null ? null : r(L.window, 3), parts: L.parts,
    noise: { white_ppm: r(res.noise.white * 1e6, 1), beta: res.noise.betas.map(([d, b]) => ({ hours: r(d * 24, 2), beta: r(b, 3) })) },
    options: o, mode: S ? S.mode : null, trial_periods: S ? S.periods.length : 0, found, known,
    spectrum: S ? (() => { const np = opts.spectrum_points ?? 1500, sp = thinSpectrum(S, np, o.pmax), left = res.spectra.length > res.planets.length ? thinLike(S, res.spectra[res.planets.length], np, o.pmax) : null; return { ...sp, ...cleanSpectrum(sp, found, res.span, { residual: left }), peaks: namePeaks(S, L0, found, res.span, nets, o, left && { periods: sp.periods, snr: left }) }; })() : null,
    folds: opts.folds === false ? null : res.planets.map((p) => foldSignal(L.t, L.f, p)),
    ms: Math.round((globalThis.performance || Date).now() - t0ms),
  };
}

/**
 * Search a light curve for transiting planets and vet what is found. lc: { t (days, any zero point; BJD_TDB for TESS),
 * f, e? }, or { parts: [{ name, t, f, e?, sector? }] } (several sectors or files: each normalised and flattened apart). opts: pmin (0.5 d), pmax (span/2, ≤ 100 d), rho (stellar density, solar; 1),
 * max_planets (5), snr_min (7.1), sde_min (7), min_transits (2), flatten (true; false: lc is flat already), window
 * (days; searchWindow), known: [{ name, period, t0, duration_hours? }] (refitted and vetted at their own ephemerides, and
 * matched to what is found), folds (true), classifier ({ alias, event }: model files' bytes; see above). Returns JSON: { found: [signalSummary + known match], known, noise,
 * spectrum (thinned: periods, snr, sde; snr_clean and aliases: the same without the aliases of the signals found,
 * cleanSpectrum; peaks: the strongest peaks named), folds, ... }.
 */
export function searchLightCurve(lc, opts = {}) {
  const t0ms = (globalThis.performance || Date).now(), L = prepared(lc, opts), o = searchOpts(L, opts);
  const nets = classifierOf(opts), res = transitSearch(L.t, L.f, nets && nets.alias ? { ...o, resolveAlias: aliasResolver(nets.alias) } : o);
  return report(lc, L, res, o, opts, t0ms);
}

/** The same with the spectra computed by opts.spectrum (workers; see transitSearchAsync) and opts.onProgress. */
export async function searchLightCurveAsync(lc, opts = {}) {
  const t0ms = (globalThis.performance || Date).now(), L = prepared(lc, opts), o = searchOpts(L, opts);
  const nets = classifierOf(opts);
  const res = await transitSearchAsync(L.t, L.f, { ...o, spectrum: opts.spectrum, onProgress: opts.onProgress, ...(nets && nets.alias ? { resolveAlias: aliasResolver(nets.alias) } : {}) });
  return report(lc, L, res, o, opts, t0ms);
}

/**
 * One ephemeris in a light curve (a candidate, a TOI, a known planet): refined from there and vetted (odd/even,
 * secondary eclipse, single events, depth consistency), with its folded light curve. signal: { period, t0,
 * duration_hours? }; opts: rho, flatten, window, refine (true), others ([{ period, t0, duration_hours? }]: the star's
 * other planets, masked). Returns { signal: signalSummary, fold, points } or
 * { signal: null } when no transit has data.
 */
export function characterizeSignal(lc, signal, opts = {}) {
  const o = { ...opts, pmax: signal.period }, dur = signal.duration_hours > 0 ? signal.duration_hours / 24 : null;
  // other planets of the star: masked from the trend and from this signal's fits (their transits would be read as its
  // secondary eclipse)
  const others = (opts.others || []).filter((q) => q && q.period > 0 && fin(q.t0)).map((q) => ({ per: q.period, t0: q.t0, dur: q.duration_hours > 0 ? q.duration_hours / 24 : centralDuration(q.period, opts.rho || 1) }));
  const L0 = prepared(lc, o, others.length ? others : null), x0 = characterize(L0.t, L0.f, { per: signal.period, t0: signal.t0, dur }, { rho: opts.rho, rho_known: opts.rho_known, refine: opts.refine, snr_min: opts.snr_min, others });
  // measured again with its transits masked from the trend too (see remeasure)
  let L = L0, x = x0;
  if (x0 && !(opts.flatten === false && !lc.parts)) {
    L = prepared(lc, o, [{ per: x0.per, t0: x0.t0, dur: x0.dur }, ...others]);
    x = characterize(L.t, L.f, { per: x0.per, t0: x0.t0, dur: x0.dur }, { rho: opts.rho, rho_known: opts.rho_known, refine: opts.refine, snr_min: opts.snr_min, others }) || x0;
  }
  const ml = mlOf(classifierOf(opts), L, x), sum = signalSummary(x);
  return { points: L.t.length, window_days: L.window == null ? null : r(L.window, 3), signal: ml ? { ...sum, ml } : sum, fold: x ? foldSignal(L.t, L.f, x) : null };
}

// ---- what is left once the known planets are taken out -------------------------------------------------------------------

/** The periods at which residualSearch quotes the depth a transit would need (days; those inside pmin ... pmax). */
export const RESIDUAL_LIMIT_PERIODS = [0.7, 1, 1.5, 2, 3, 4, 5, 6, 7, 10, 15, 20];
/** The period ratios (a/b of a known planet's period) residualSearch names in near_ratio, within 1%. */
export const RESIDUAL_RATIOS = [[1, 2], [1, 3], [2, 3], [1, 4], [3, 4], [2, 1], [3, 2], [1, 5], [2, 5]];

// The light curve of the residual search, prepared as the photometry page prepares one (prepareParts of
// src/photometry/prep.js): per part, non-finite and non-positive flux out, 30 min after gaps of an hour trimmed, 4σ
// outliers clipped on BOTH sides of a 30-min smooth (prepareForSearch clips only upward), a biweight trend of `window`
// days broken at gaps of an hour (prepareForSearch: half a day) divided out; then the parts joined (lcprep.stitch: each
// over its median, repeated cadences once). `inTransit(t)` marks the known planets' transits: those points are kept out
// of the trend's estimate and are never clipped (a deep transit would otherwise pull the trend down and leave a rim).
function preparedWhole(lc, opts, inTransit = null) {
  if (opts.flatten === false && !lc.parts) return { t: Float64Array.from(lc.t), f: Float64Array.from(lc.f), window: null };
  const window = opts.window > 0 ? opts.window : searchWindow(opts.pmax, opts.rho), out = [];
  for (const [k, P] of (lc.parts || [{ name: lc.name || 'light curve', t: lc.t, f: lc.f }]).entries()) {
    const n = P.t.length, good = Uint8Array.from({ length: n }, (_, i) => (fin(P.t[i]) && fin(P.f[i]) && P.f[i] > 0 ? 1 : 0)), tm = inTransit ? Uint8Array.from(P.t, (x) => (inTransit(x) ? 1 : 0)) : new Uint8Array(n);
    const trim = opts.trimMinutes === 0 ? new Uint8Array(n) : trimAfterGaps(P.t, good, opts.trimMinutes ?? 30, 1 / 24), clip = clipOutliers(P.t, P.f, tm, opts.clipSigma ?? 4);
    const idx = []; for (let i = 0; i < n; i++) if (good[i] && !trim[i] && clip[i]) idx.push(i);
    if (idx.length < 30) continue;
    const t = Float64Array.from(idx, (i) => P.t[i]), f = Float64Array.from(idx, (i) => P.f[i]);
    out.push({ name: P.name || `part ${k + 1}`, t, f: flatten(t, f, { window, mask: Uint8Array.from(idx, (i) => tm[i]), breakTolerance: 1 / 24 }).flat });
  }
  if (!out.length) throw new Error('no light curve had enough usable points (30 at least)');
  const S = stitch(out);
  return { t: S.t, f: S.f, window };
}

/** The transits of a known planet between two times: [{ tc, half, measured }] (half: duration/2 + 1 h, widened by the
 * largest measured departure from the ephemeris, or by ttvMax (days) if that is larger, where the transit has no
 * measured time: that margin is how far such a transit can be followed when it is timed), with dur, dev (days), at. */
function transitsOf(k, lo, hi, rho, ttvMax = 0) {
  const dur = k.duration_hours > 0 ? k.duration_hours / 24 : centralDuration(k.period, rho), half = 0.5 * dur + 1 / 24, at = new Map((k.times || []).map(Number).filter(fin).map((tc) => [Math.round((tc - k.t0) / k.period), tc]));
  const dev = Math.max(0, ...[...at.entries()].map(([e, tc]) => Math.abs(tc - (k.t0 + e * k.period)))), list = [];
  for (let e = Math.floor((lo - k.t0) / k.period); e <= Math.ceil((hi - k.t0) / k.period); e++) list.push({ tc: at.get(e) ?? k.t0 + e * k.period, half: at.has(e) ? half : half + Math.max(dev, ttvMax), measured: at.has(e) });
  return { dur, dev, at, list };
}

/** Index range [a, b) of the sorted times within ±half of tc. */
function rangeOf(t, tc, half) {
  let a = 0, b = t.length; while (a < b) { const m = (a + b) >> 1; if (t[m] < tc - half) a = m + 1; else b = m; }
  let e = a; while (e < t.length && t[e] <= tc + half) e++;
  return [a, e];
}

/**
 * A known planet's transits taken out of a flat light curve by subtraction. The model is the planet's own mean
 * transit: every transit window (±half about its mid-time) laid on the others, the median flux in bins of
 * duration/80 (wider when that would hold fewer than about six points: the transits fall at different phases of the
 * cadence, so the bins can be finer than it), joined by straight lines; it follows the limb darkening and the ingress whatever they are,
 * and every transit is placed at its own mid-time (the measured one; a transit without one is timed here against
 * the mean transit), so the planet's timing variations go out with it: this is not one model at a constant period.
 * It is subtracted from every window,
 * and the points stay in the search (a second planet that transits during one of these is not lost, and the windows
 * leave no gaps for the periodogram to fold). With fewer than `minTransits` (3) transits holding data the mean
 * transit is the data: those windows are masked instead (keep = 0). Returns { f (new), removed: 'subtracted' | 'masked',
 * transits (with data), points, depth (the mean transit's, over its middle third), season_depths (with several seasons: each
 * season's own mean transit is what is subtracted there, so a transit that changes over the years goes out too), rms_in, rms_out (scatter in the windows after the
 * subtraction, and outside them) }.
 */
export function subtractKnownTransits(t, f, base, T, keep, minTransits = 3) {
  const n = t.length, dts = []; for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const cad = nanMedian(dts), H = Math.max(...T.list.map((w) => w.half)), wins0 = T.list.map((w) => ({ ...w })).filter((w) => { const r = rangeOf(t, w.tc, w.half); return r[1] > r[0]; });
  const span = (w) => rangeOf(t, w.tc, w.half), full = wins0.filter((w) => { const r = span(w); return r[1] - r[0] >= 5; }).length;
  let pts = 0; for (const w of wins0) { const r = span(w); pts += r[1] - r[0]; }
  if (full < minTransits) { for (const w of wins0) { const r = span(w); for (let i = r[0]; i < r[1]; i++) keep[i] = 0; } return { f, removed: 'masked', transits: wins0.length, points: pts, fitted_times: 0, depth: null, rms_in: null, rms_out: null }; }
  // the mean transit from the windows as they are placed now (bins sized for the number of windows given)
  const profile = (wins) => {
    // (the cadence of these windows' own points: seasons differ, 30 min in the early sectors and 2 min later)
    const dl = []; for (const w of wins) { const r = span(w); for (let i = r[0] + 1; i < r[1]; i++) dl.push(t[i] - t[i - 1]); }
    const cadW = dl.length ? nanMedian(dl) : cad, nf = Math.max(1, wins.filter((w) => { const r = span(w); return r[1] - r[0] >= 5; }).length), bw = Math.max(T.dur / 80, (6 * cadW) / nf), nb = Math.max(3, Math.ceil((2 * H) / bw));
    const bins = Array.from({ length: nb }, () => ({ x: [], y: [] }));
    for (const w of wins) { const r = span(w); for (let i = r[0]; i < r[1]; i++) { const x = t[i] - w.tc, b = bins[Math.min(nb - 1, Math.max(0, Math.floor((x + H) / bw)))]; b.x.push(x); b.y.push(f[i] - base); } }
    const xs = [], ys = []; for (const b of bins) if (b.y.length >= 3) { xs.push(b.x.reduce((a, v) => a + v, 0) / b.x.length); ys.push(nanMedian(b.y)); }
    const at = (x) => { if (!xs.length) return 0; if (x <= xs[0]) return ys[0]; if (x >= xs[xs.length - 1]) return ys[ys.length - 1]; let a = 0, b = xs.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (xs[m] <= x) a = m; else b = m; } return ys[a] + ((ys[b] - ys[a]) * (x - xs[a])) / (xs[b] - xs[a] || 1); };
    const mid = ys.filter((_, i) => Math.abs(xs[i]) < T.dur / 6);
    return { at, depth: mid.length ? -nanMedian(mid) : ys.length ? -Math.min(...ys) : null };
  };
  // each transit that came without a measured time is timed here: the mean transit slid over its own window (steps of half a
  // minute, up to the window's margin), three times, the mean transit rebuilt in between. A transit is then subtracted where
  // it was observed, so a planet with timing variations leaves nothing behind whether or not its times were given.
  let prof = profile(wins0), fitted = 0;
  const free = wins0.filter((w) => !w.measured);
  for (let pass = 0; pass < 3 && free.length; pass++) {
    fitted = 0;
    for (const w of free) {
      const r = rangeOf(t, w.tc0 ?? (w.tc0 = w.tc), w.half); let inT = 0; for (let i = r[0]; i < r[1]; i++) if (Math.abs(t[i] - w.tc0) < T.dur / 2) inT++;
      if (inT < 8) continue;
      const reach = Math.max(w.half - T.dur / 2 - 1 / 144, 0); let best = Infinity, bd = 0;
      for (let d = -reach; d <= reach + 1e-9; d += 1 / 2880) { let c = 0; for (let i = r[0]; i < r[1]; i++) { const v = f[i] - base - prof.at(t[i] - w.tc0 - d); c += v * v; } if (c < best) { best = c; bd = d; } }
      w.tc = w.tc0 + bd; fitted++;
    }
    prof = profile(wins0);
  }
  // a transit whose shape changes over the years (a grazing planet on a precessing orbit: TOI-1408 b) is not its mean
  // over all of them: each season (a gap of over 100 d apart) with minTransits full windows gets its own mean transit
  const groups = []; for (const w of wins0.slice().sort((a, b) => a.tc - b.tc)) { const q = groups[groups.length - 1]; if (q && w.tc - q[q.length - 1].tc < 100) q.push(w); else groups.push([w]); }
  const own = new Map(), depths = [];
  if (groups.length > 1) for (const q of groups) { if (q.filter((w) => { const r = span(w); return r[1] - r[0] >= 5; }).length < minTransits) continue; const pq = profile(q); depths.push(pq.depth); for (const w of q) own.set(w, pq); }
  const g = Float64Array.from(f), inWin = new Uint8Array(n);
  for (const w of wins0) { const r = span(w), pw = own.get(w) || prof; for (let i = r[0]; i < r[1]; i++) { if (!inWin[i]) g[i] = f[i] - pw.at(t[i] - w.tc); inWin[i] = 1; } }
  const rms = (sel) => { const v = []; for (let i = 0; i < n; i++) if (!!inWin[i] === sel) v.push(g[i]); return v.length > 2 ? nanStd(v) : null; };
  return { f: g, removed: 'subtracted', transits: wins0.length, points: pts, fitted_times: fitted, depth: prof.depth, ...(depths.length > 1 ? { season_depths: depths } : {}), rms_in: rms(true), rms_out: rms(false) };
}

/** SNR from which residualSearch flags a dip as a candidate to look at (a flag, not a detection). */
export const RESIDUAL_FLAG_SNR = 4;
export { isProminent, isIsolated, aboveNull, listedDips };

/**
 * The two periodograms of a residual search with their anti-aliased versions (cleanSpectrum): `observed` (step 0, the
 * light curve as observed) without the aliases of the known planets, whose subtracted spectrum (step 1) stands in at
 * their ratios; `residual` (step 1, the known planets out) without the aliases of the strongest dip, whose subtracted
 * spectrum (step 2) stands in; with no step 2 (nothing reached the flag level) there is nothing to alias and the two
 * are equal. R: residualSearch's result (or a survey file's `followup.residual`). Returns { observed: { periods, snr,
 * snr_clean, clean_method } | null, residual: { ... }, prominent: [peaks] }.
 */
export function residualViews(R) {
  const its = R.iterations || [], at = (k) => its.find((x) => x.step === k), grid = (it) => (it && it.periods) || R.spectrum.periods;
  const view = (a, b, found) => {
    if (!a) return null; const periods = grid(a), same = b && grid(b) === periods, spec = { periods, snr: a.snr };
    if (!found.length) return { periods, snr: a.snr, snr_clean: a.snr.slice(), clean_method: null };
    const c = cleanSpectrum(spec, found, R.span, { residual: same ? b.snr : null });
    return { periods, snr: a.snr, snr_clean: c.snr_clean, clean_method: c.clean_method };
  };
  const known = (R.masked || []).filter((m) => m.period > 0).map((m) => ({ period: m.period, duration_hours: 24 * centralDuration(m.period, R.rho || 1) }));
  const s1 = at(1) || { step: 1, snr: R.spectrum.snr }, s2 = at(2), dip = s2 && s2.removed ? [{ period: s2.removed.per, duration_hours: 24 * s2.removed.dur }] : [];
  const rc = residualClean(R), rv = view(s1, s2, dip);
  return { observed: at(0) ? view(at(0), s1, known) : null, residual: rc && rv ? { ...rv, snr_clean: rc.snr_clean, clean_method: rc.clean_method } : rv, prominent: prominentDips(R) };
}

/**
 * The residual search: what is left in a light curve once the transits of the star's known planets are taken out at
 * the times they were MEASURED at (not at a linear ephemeris: a planet with timing variations would leave its ingress
 * and egress behind), step by step: each known planet's fitted transit is subtracted (subtractKnownTransits), the box
 * periodogram of the rest is taken, its strongest dip is fitted and subtracted, and the periodogram is taken again,
 * until nothing reaches the flag level or `iterations` signals are out. The strongest dips are refined and vetted,
 * each with its depth season by season, and the depth a transit would need to be found is given.
 *
 * lc: as in searchLightCurve ({ t, f, e? } or { parts: [...] }; times in days, BJD_TDB when `times` are). The known
 *   planets' transits are kept out of the trend that is divided out and are not clipped (preparedWhole above);
 *   opts.flatten false: a flat light curve is used as it is.
 * known: [{ name, period, t0, duration_hours?, times?: [mid-transit times measured, same time system as lc] }]. Each
 *   transit's window is ±(duration/2 + 1 h) (duration from the period and rho when not given) about its measured
 *   time; a transit without one, about the linear ephemeris (period, t0), widened by the largest departure of the
 *   measured times from that ephemeris.
 * opts: pmin (0.5 d), pmax (the longest period the data test, longestTestedPeriod: two transits for half the phases or more, at most 100 d; over seasons years apart the periods
 * beyond half the longest season come from pairs of single events, from_pairs), mass_ratio on a known planet (for its Hill sphere; else from its depth), rstar, mstar (solar; for that estimate), rho (stellar density, solar; 1), peaks (8: that many of the spectrum's strongest,
 *   and as many of the strongest inside the innermost known planet's orbit, P < 0.95 P_in), remove ('subtract';
 *   'mask': the known transits' points are cut out instead), iterations (1: how many of the strongest dips are
 *   subtracted in turn after the known planets), classifier ({ alias, event }: the networks' files, as in
 *   searchLightCurve: every dip gets `ml`), flag_snr (RESIDUAL_FLAG_SNR), ttv_max_min (0: minutes by which
 *   the window of a transit without a measured time is widened, so that it can be timed that far from the ephemeris;
 *   the 1-h margin alone follows about 50 min), limit_periods (RESIDUAL_LIMIT_PERIODS), window (days; searchWindow),
 *   flatten, spectrum_points (1500), look_at ([periods, days]: the strongest box within 1% of each is described too,
 *   marked `asked`), null_test (false: the whole search again on the inverted light curve, for `null`;
 *   doubles the time), invert (false: search the inverted light curve itself).
 *
 * Returns { rho, points, span (days), white (white noise per point, after the known planets are out), masked: [{ name,
 *   period, measured_times, largest_departure_min, points, removed ('subtracted' | 'masked'), transits, fitted_times (transits timed
 *   here because no measured time was given), left_behind (the scatter in its windows after the subtraction is
 *   over 1.15 × the scatter outside: transits were not all placed right, as when timing variations exceed the
 *   window's margin and no times were given; give `times` or raise ttv_max_min), depth, rms_in,
 *   rms_out }], pmin, pmax, peaks: [{ per, t0, dur (days), depth, err, snr, snr_robust, sde, transits, depth_chi2dof,
 *   max_share, odd_even_sigma, secondary: { phase, depth, snr } | null, seasons: [{ from, to, depth, err }] (the same
 *   template in each season: a planet is there every time), seasons_positive, near_ratio ('a/b of <known planet>'
 *   within 1%, or null), flags, per_transit: [[epoch, depth ppm, error ppm]], step (the iteration whose spectrum it
 *   came from), flag ('threshold': SNR 7.1 with SDE 7; 'candidate': SNR ≥ flag_snr with two transits or more;
 *   'alias': such a dip whose period is a simple ratio of a known planet's, or that the alias network reads as
 *   another period; 'unstable': closer to a known planet than Hill stability allows (hillStableZone); 'untested': at a period the data show twice for under half the phases (coverage); 'duration': a duration no transit across this star has (durationLimits: refine keeps inside it, so rare); 'variability': two harmonics at the period explain the light curve as well as the box (variabilityTest; variability: { box, sine } Δχ²); 'undersampled': the period is locked to the cadence (phaseLocking: phase_coverage under SAMPLED_COVERAGE, and lower than at other periods within a cadence, whose mean is phase_coverage_expected); 'residue': a peak inside a known planet's Hill sphere (masked[].hill: hillPeriodZone), one within a thousandth of a small whole-number ratio (to 4/1 and 1/4) of a known planet's period (its occultation), or one whose signal is in the transits that fall on
 *   those of a planet the subtraction left behind (left_behind; offKnown): what the subtraction missed, never a new dip; null), clean ({ snr, transits }: the dip on the light curve with the subtracted dips out, the anti-aliased analysis; its own values for a subtracted dip), same_events_as (the subtracted dip's period, where `clean.snr` is under half its SNR: the same transits at another period, flagged 'alias'), same_events (on the subtracted dip: those other periods), isolation (clean.snr above the level near its period, taken with the strongest dip out: isIsolated from 2), null_excess (with null_test: clean.snr above the null's strongest dip of its kind; aboveNull from 2), fold (only for a dip that is prominent or isolated; its `sectors` [{ sector, transits, hours, flux }] is the transit binned per part of the light curve; foldSignal on the light curve with the known planets out: in full for a prominent dip, isProminent;
 *   { transit } alone, in 40 bins, for the others), ml (with a classifier: { model, median_score, doubtful, transits, transit_snr, scorable,
 *   alias: { true_period, p, period } }, see mlOf),
 *   floor_snr (the periodogram's median SNR within a factor 1.25 of the period; null beyond the grid),
 *   repeats (in two seasons or more, the depth is 2σ or more in each, and the SNR without the strongest transit
 *   reaches flag_snr) }]
 *   (by SNR), limits: [{ per, depth_7_1, depth_flag }] (7.1 × and flag_snr × the error of the template's depth at that
 *   period, central duration), spectrum (thinSpectrum of the first residual spectrum: periods, snr, sde; snr_clean, clean_method: residualViews'),
 *   iterations: [{ step, label, removed: { per, t0, dur, depth, snr } | null, snr (on spectrum.periods; `periods` of its
 *   own when the grid differs), top: { per, snr, sde } }] (step 0: the light curve as observed, the known planets in;
 *   1: they are out; 2...: the strongest dip of the step before is out too), mode, trial_periods, window_days,
 *   floor_snr (the median SNR of the first residual spectrum over its trial periods: what the best box at a
 *   period without a signal gives), threshold: { snr: 7.1, sde: 7, flag_snr }, null (with null_test: { method, grid,
 *   pairs (the strongest dip of the inverted light curve on the period grid and among the pair trains), floor_snr,
 *   dips: [{ per, snr, isolation, transits, from_pairs, score }] }: no planet dims an inverted light curve, so these
 *   are what the star's noise gives; listedDips keeps a dip only NULL_EXCESS above them) }.
 *
 * A peak listed is not a detection. `threshold` is the search's (SNR 7.1 with SDE 7). The flag level is lower on
 * purpose, to collect dips worth a look. The best box at a period that holds no signal already has an SNR of several
 * (floor_snr; 5.3 for WASP-148's seven TESS sectors), so SNR alone does not separate a flagged dip from
 * noise: `repeats`, odd/even and the SDE do, and a flagged dip is a candidate to check, nothing more.
 */
export function residualSearch(lc, known = [], opts = {}) {
  const rho = opts.rho > 0 ? opts.rho : 1, rhoK = knownRho(opts), pmin = opts.pmin ?? 0.5, nP = opts.peaks ?? 8, ld = [0.4, 0.2], flagSnr = opts.flag_snr ?? RESIDUAL_FLAG_SNR, nIter = opts.iterations ?? 1, nets = classifierOf(opts), nPts = opts.spectrum_points ?? 1500;
  const planets = (known || []).filter((k) => k && k.period > 0 && fin(k.t0));
  let lo = Infinity, hi = -Infinity; for (const P of lc.parts || [lc]) for (const x of P.t) if (fin(x)) { if (x < lo) lo = x; if (x > hi) hi = x; }
  const Ts = planets.map((k) => transitsOf(k, lo, hi, rho, (opts.ttv_max_min ?? 0) / 1440)), inTransit = planets.length ? (x) => Ts.some((T) => T.list.some((w) => Math.abs(x - w.tc) < w.half)) : null;
  const P0 = preparedWhole(lc, { ...opts, rho }, inTransit), L0 = prepareSearch(P0.t, P0.f, { rho }), keep = new Uint8Array(L0.t.length).fill(1), masked = [], pmax = opts.pmax ?? longestTestedPeriod(L0.t, { pmin, min: TESTED_COVERAGE }) ?? Math.min(100, L0.span / 2);
  const specOf = (L) => boxSpectrum(L, { pmin, pmax, rho, keep, peaks: 60 }), topOf = (S) => { const p = S.peaks.slice().sort((a, b) => b.snr - a.snr)[0]; return p ? { per: p.per, snr: p.snr, sde: p.sde } : null; };
  // step 0: the light curve as observed (for the figure: what the known planets do to the periodogram)
  // each known planet's Hill sphere in period (hillPeriodZone; its mass ratio as given, else from the depth of its mean
  // transit, else 0.5% of the period as the width of its own peak): a dip there is its residue, never a second planet
  const hillOf = (k, depth) => { const q = k.mass_ratio > 0 ? k.mass_ratio : massRatioFromDepth(depth, rho, opts), half = Math.max(0.005, q > 0 ? hillPeriodZone(q) : 0); return { mass_ratio: q > 0 ? +q.toPrecision(3) : null, from: k.mass_ratio > 0 ? 'mass' : q > 0 ? 'depth' : 'peak width', half, lo: +(k.period * (1 - half)).toFixed(5), hi: +(k.period * (1 + half)).toFixed(5), ...(q > 0 ? { unstable: { lo: +(k.period * Math.min(1 - half, hillStableZone(q)[0])).toFixed(5), hi: +(k.period * Math.max(1 + half, hillStableZone(q)[1])).toFixed(5) } } : {}) }; };
  const inUnstable = (per) => { const m = masked.find((q) => q.hill.unstable && per > q.hill.unstable.lo && per < q.hill.unstable.hi); return m ? planets.find((k) => k.period === m.period && (k.name ?? null) === m.name) : null; };
  const inHill = (per) => { const m = masked.find((q) => per > q.hill.lo && per < q.hill.hi); return m ? planets.find((k) => k.period === m.period && (k.name ?? null) === m.name) : null; };
  const S0 = planets.length ? specOf(L0) : null;
  // step 1: the known planets out
  let f = L0.f;
  planets.forEach((k, j) => {
    const T = Ts[j], r = opts.remove === 'mask' ? subtractKnownTransits(L0.t, f, L0.base, T, keep, Infinity) : subtractKnownTransits(L0.t, f, L0.base, T, keep); f = r.f;
    masked.push({ name: k.name ?? null, period: k.period, measured_times: T.at.size, largest_departure_min: +(T.dev * 1440).toFixed(1), points: r.points, removed: r.removed, transits: r.transits, fitted_times: r.fitted_times, left_behind: r.removed === 'subtracted' && r.rms_in > 1.15 * r.rms_out, depth: r.depth, ...(r.season_depths ? { season_depths: r.season_depths } : {}), rms_in: r.rms_in, rms_out: r.rms_out, hill: hillOf(k, r.depth) });
  });
  // the null test (opts.invert): the same light curve upside down. A transit there is a brightening, which no planet
  // makes, so every dip of that search is noise or systematics: what the search finds on this star with nothing to find
  if (opts.invert) { const b = L0.base; f = Float64Array.from(f, (v) => 2 * b - v); }
  let L = planets.length || opts.invert ? prepareSearch(L0.t, f, { rho }) : L0;
  if (opts.only_subtract) return { L, keep, masked, rho };   // subtractedLightCurve: the light curve the search would run on
  const S = specOf(L), seas = seasons(L.t), out = [];
  // the figure's spectrum: the grid, and beyond its longest period the best train of the pair search (longTrains)
  const LT = longTrains(S, pmax);
  const thin = (Sx) => thinSpectrum(Sx, nPts, pmax), like = (Sx) => thinLike(S, Sx, nPts, pmax);
  const sp = thin(S);
  // how much of each period the data test (two transits for which share of the phases)
  sp.coverage = Array.from(twoTransitCoverage(L.t, sp.periods), (v) => +v.toFixed(2));
  const covAt = (per) => twoTransitCoverage(L.t, [per])[0];
  const pIn = Math.min(...planets.map((k) => k.period)), bySnr = (list) => list.slice().sort((a, b) => b.snr - a.snr);
  // a known planet whose subtraction left its transits behind (left_behind: a grazing or changing transit the mean
  // shape misses) rings at its own period and at every period whose transits keep landing on its own (2P, P/2, 5P/2,
  // 4P/3 ...). Such a dip's signal is in those transits: its SNR from the transits clear of the planet's windows (each
  // ±half of both durations, widened by the planet's largest measured departure) falls to under 0.6 of its SNR from all.
  // A new planet loses only the few transits that happen to coincide. Returns [SNR clear / SNR all, name] or null.
  const lb = planets.filter((k) => masked.some((m) => m.left_behind && m.period === k.period && m.name === (k.name ?? null)));
  const devOf = (k) => { const m = masked.find((q) => q.period === k.period && q.name === (k.name ?? null)); return m && m.largest_departure_min > 0 ? m.largest_departure_min / 1440 : 0; };
  const offKnown = (x) => {
    if (!lb.length || !x.transits || !x.transits.length) return null;
    let ga = 0, ya = 0, gc = 0, yc = 0; const hits = new Map();
    for (const tr of x.transits) {
      if (!(tr.err > 0)) continue;
      const tc = x.t0 + tr.epoch * x.per, k = lb.find((q) => { const n = Math.round((tc - q.t0) / q.period); return Math.abs(tc - (q.t0 + n * q.period)) < 0.5 * (x.dur + centralDuration(q.period, rho)) + devOf(q); });
      ga += 1 / tr.err ** 2; ya += tr.depth / tr.err ** 2;
      if (k) hits.set(k.name, (hits.get(k.name) || 0) + 1); else { gc += 1 / tr.err ** 2; yc += tr.depth / tr.err ** 2; }
    }
    const all = ga > 0 ? ya / Math.sqrt(ga) : 0, clear = gc > 0 ? yc / Math.sqrt(gc) : 0, top = [...hits].sort((a, b) => b[1] - a[1])[0];
    return all > 0 && top ? [clear / all, top[0]] : null;
  };
  // the noise level of the periodogram near a period: the median SNR of the trial periods within a factor 1.25 (it
  // rises toward long periods, where fewer transits are averaged); null beyond the grid (periods found from pairs of events)
  const floorAt = (per, Sx = S, LTx = LT) => { const Q = LTx && per > sp.trains_above ? LTx : Sx, v = []; for (let i = 0; i < Q.periods.length; i++) if (Q.periods[i] > per / 1.25 && Q.periods[i] < per * 1.25 && fin(Q.snr[i])) v.push(Q.snr[i]); return v.length >= 20 ? nanMedian(Float64Array.from(v)) : null; };
  const describe = (Lk, c, step) => {
    const x = refine(Lk, c.per, c.t0, c.dur, { ld, keep, rho: rhoK }); if (!x || !(x.depth > 0)) return null;
    const v = vet(x, { minTransits: 2 }), oe = oddEvenTest(Lk, x, { ld, keep }), se = secondaryEclipse(Lk, x, { ld, keep });
    // the same template in each season on its own: a planet is there every time
    const per = seas.map(([i0, i1]) => { const s = { t0: Lk.t[i0], t1: Lk.t[i1 - 1] }; let gg = 0, gy = 0; for (const tr of x.transits) { const tc = x.t0 + tr.epoch * x.per; if (tc >= s.t0 - x.dur && tc <= s.t1 + x.dur) { gg += 1 / tr.err ** 2; gy += tr.depth / tr.err ** 2; } } return gg > 0 ? { from: s.t0, to: s.t1, depth: gy / gg, err: 1 / Math.sqrt(gg) } : null; }).filter(Boolean);
    // the shape checks: a duration the star allows (durationLimits; refine keeps inside it, so this catches only a
    // period where no duration is allowed), a box the star's variability does not explain better (variabilityTest), and
    // a fold not locked to the cadence, which samples the transit at the same few phases every time (phaseLocking)
    const lim = durationLimits(x.per, { rho: rhoK, cadence: Lk.cadence }), durOff = x.dur > 1.001 * lim.hi || x.dur < 0.999 * lim.lo;
    const vt = variabilityTest(Lk, x, { keep, ld }), lock = phaseLocking(Lk, x, { keep, min: SAMPLED_COVERAGE });
    const same = inHill(x.per), uns = same ? null : inUnstable(x.per), cov = covAt(x.per), off = same ? null : offKnown(x), echo = off && off[0] < 0.6 ? `its transits fall on ${off[1]}'s, which its subtraction left behind (SNR from the others ${(100 * Math.max(0, off[0])).toFixed(0)}% of all)` : null;
    // a ratio of small whole numbers (to 4) of the planet's own period, within a thousandth: its occultation and phase
    // curve, which the subtraction of its transits leaves in (HAT-P-7 b's 70 ppm occultation in Kepler's data gives
    // dips at P and P/2 at SNR 34). A real planet in resonance sits a per cent or more off the exact ratio.
    const harm = same || echo ? null : planets.map((k) => { for (let a = 1; a <= 4; a++) for (let b = 1; b <= 4; b++) if (Math.abs((x.per * b) / (k.period * a) - 1) < 1e-3) return `${a}/${b} of the period of ${k.name} within a thousandth: its occultation or phase curve, which the subtraction of its transits leaves in`; return null; }).find(Boolean) || null;
    const near = same ? (Math.abs(x.per / same.period - 1) < 0.005 ? `1/1 of ${same.name}` : `inside the Hill sphere of ${same.name}`) : echo || harm || planets.map((k) => { for (const [a, b] of RESIDUAL_RATIOS) if (Math.abs((x.per * b) / (k.period * a) - 1) < 0.01) return `${a}/${b} of ${k.name}`; return null; }).find(Boolean) || (uns ? `not Hill-stable beside ${uns.name}` : null);
    return { per: x.per, t0: x.t0, dur: x.dur, depth: x.depth, err: x.err, snr: x.snr, snr_robust: v.snrRobust, sde: c.sde, transits: v.transits, depth_chi2dof: v.chi2dof, max_share: v.maxShare, odd_even_sigma: oe ? oe.depth_sigma : null, secondary: se.best ? { phase: se.best.phase, depth: se.best.depth, snr: se.best.snr } : null, seasons: per, seasons_positive: per.filter((s) => s.depth > 0).length, near_ratio: near, flags: [...v.flags, ...(oe ? oe.flags : []), ...se.flags],
      per_transit: x.transits.map((tr) => [tr.epoch, +(tr.depth * 1e6).toFixed(0), +(tr.err * 1e6).toFixed(0)]), step,
      flag: ((fl) => (!fl ? null : same || echo || harm ? 'residue' : uns ? 'unstable' : cov < TESTED_COVERAGE ? 'untested' : durOff ? 'duration' : vt && vt.variability ? 'variability' : lock.locked ? 'undersampled' : fl))(x.snr >= 7.1 && c.sde >= 7 ? 'threshold' : x.snr >= flagSnr && v.transits >= 2 ? 'candidate' : null), coverage: +cov.toFixed(2), phase_coverage: +lock.coverage.toFixed(2), ...(lock.expected != null ? { phase_coverage_expected: +lock.expected.toFixed(2) } : {}), ...(vt ? { variability: { box: +vt.box.toFixed(1), sine: +vt.sine.toFixed(1) } } : {}), level: x.snr >= 7.1 && c.sde >= 7 ? 'threshold' : x.snr >= flagSnr && v.transits >= 2 ? 'candidate' : null,
      repeats: per.length >= 2 && per.every((q) => q.depth / q.err >= 2) && v.snrRobust >= flagSnr, floor_snr: floorAt(x.per), ...(LT && x.per > sp.trains_above ? { from_pairs: true } : {}) };
  };
  // the networks' reading of a dip (mlOf): each transit scored, and the period read against its aliases. A dip the alias
  // network reads as another period (P/2, P/3, 2P, 3P) with a probability over a half, or whose period is a simple
  // ratio of a known planet's, is flagged 'alias' and not 'candidate': the same dips counted at another period.
  const withMl = (Lk, d) => {
    if (!d) return d;
    if (nets) { const m = mlOf(nets, Lk, { per: d.per, t0: d.t0, dur: d.dur, snr: d.snr, transits: d.transits }); if (m) { d.ml = { model: m.model, median_score: m.median, doubtful: m.doubtful, transits: m.transits.length, transit_snr: m.transit_snr, scorable: m.scorable, ...(m.alias ? { alias: m.alias } : {}) }; if (lvl(d) === 'candidate' && m.alias && m.alias.true_period !== 'P' && m.alias.p > 0.5) d.flag = 'alias'; } }
    if (lvl(d) === 'candidate' && /^\d+\/\d+ of /.test(d.near_ratio || '')) d.flag = 'alias';
    return d;
  };
  // the strongest overall, and the strongest inside the innermost known planet's orbit (ranked by SNR among the spectrum's peaks)
  // (peaks at the known planets' own periods take one place: the strongest; the others would crowd out new dips)
  // the level a dip reached before a zone took it out (an alias there is still named an alias; a dip without a transit's
  // shape keeps that flag: 'alias' would let a list show it again)
  const lvl = (d) => (SHAPE_FLAGS.includes(d.flag) ? d.flag : SET_ASIDE.includes(d.flag) && d.flag !== 'residue' ? d.level : d.flag);
  // (a peak beside a known planet but outside its Hill sphere is kept and flagged 'unstable': the stability limit is an
  // estimate for circular orbits, and a signal no catalogue holds is not to be hidden by it)
  const isRes = (c) => !!inHill(c.per);
  const firstRes = S.peaks.find(isRes), peaksNew = S.peaks.filter((c) => c === firstRes || !isRes(c));
  // nP dips that are not a known planet's leftovers: where a subtraction left a planet behind, its residues at many
  // ratios of its period would fill the list and crowd out anything new (at most 3 nP are refined)
  const take = (list) => { let n = 0, m = 0; for (const c of list) { if (n >= nP || m >= 3 * nP) break; if (out.some((d) => Math.abs(d.per / c.per - 1) < 0.005)) continue; const d = withMl(L, describe(L, c, 1)); m++; if (!d || out.some((q) => Math.abs(q.per / d.per - 1) < 0.005)) continue; out.push(d); if (d.flag !== 'residue') n++; } };
  take(peaksNew); take(bySnr(peaksNew.filter((c) => c.per < 0.95 * pIn)));
  // periods asked for by name (opts.look_at, days): the spectrum's best box nearest each, described like the others
  for (const want of opts.look_at || []) { let k = -1; for (let i = 0; i < S.periods.length; i++) if (Math.abs(S.periods[i] / want - 1) < 0.01 && (k < 0 || S.snr[i] > S.snr[k])) k = i; if (k < 0 || out.some((d) => Math.abs(d.per / S.periods[k] - 1) < 0.005)) continue; const d = withMl(L, describe(L, { per: S.periods[k], t0: S.t0[k], dur: S.dur[k], sde: S.sde[k] }, 1)); if (d) { d.asked = true; out.push(d); } }
  // the steps after: the strongest dip fitted (the search's template at its refined period, time and duration) and
  // subtracted, the periodogram taken again
  const label = (ks) => ks.map((k) => k.name || `P ${k.period} d`).join(', ');
  const iterations = [...(S0 ? [{ step: 0, label: 'as observed', removed: null, ...(like(S0) ? { snr: like(S0) } : (({ periods, snr }) => ({ periods, snr }))(thin(S0))), top: topOf(S0) }] : []),
    { step: 1, label: planets.length ? `${label(planets)} removed` : 'as observed', removed: null, snr: sp.snr, top: topOf(S) }];
  let Sk = S;
  for (let it = 0; it < nIter; it++) {
    const c = bySnr(Sk.peaks)[0], x = c && refine(L, c.per, c.t0, c.dur, { ld, keep, rho: rhoK });
    if (!x || !(x.depth > 0) || x.snr < flagSnr) break;
    const g = Float64Array.from(L.f), half = x.dur / 2;
    for (let e = Math.ceil((L.t[0] - x.t0 - half) / x.per); e <= Math.floor((L.t[L.t.length - 1] - x.t0 + half) / x.per); e++) { const tc = x.t0 + e * x.per, [a, b] = rangeOf(L.t, tc, half); for (let i = a; i < b; i++) g[i] += x.depth * template((2 * (L.t[i] - tc)) / x.dur, ld); }
    L = prepareSearch(L.t, g, { rho }); Sk = specOf(L);
    const th = like(Sk), step = iterations[iterations.length - 1].step + 1;
    iterations.push({ step, label: `P ${x.per.toFixed(3)} d removed`, removed: { per: x.per, t0: x.t0, dur: x.dur, depth: x.depth, snr: x.snr }, ...(th ? { snr: th } : (({ periods, snr }) => ({ periods, snr }))(thin(Sk))), top: topOf(Sk) });
    // a dip that only shows once a stronger one is out joins the list
    const n = bySnr(Sk.peaks)[0]; if (n && !out.some((p) => Math.abs(p.per / n.per - 1) < 0.005)) { const d = withMl(L, describe(L, n, step)); if (d && !out.some((p) => Math.abs(p.per / d.per - 1) < 0.005)) out.push(d); }
  }
  // the level near each dip from the last spectrum (the strongest dip out): a strong signal lifts the periodogram around
  // its own period and its ratios, which is not the level a dip there stands on
  if (Sk !== S) { const LTk = longTrains(Sk, pmax); for (const d of out) { const v = floorAt(d.per, Sk, LTk); if (v != null) d.floor_snr = d.floor_snr != null ? Math.min(d.floor_snr, v) : v; } }
  // every dip on the light curve with the dips subtracted above out (the anti-aliased analysis): one that was those
  // dips' transits counted at another period (a pair of single events fits every period Δt/n) has nothing left, and is
  // that dip's alias; the subtracted dip keeps its own values and the other periods of the same transits (same_events)
  const gone = iterations.filter((it) => it.removed).map((it) => it.removed);
  for (const d of out) {
    const own = gone.find((g) => Math.abs(g.per / d.per - 1) < 0.005);
    if (own || d.step > gone.length || !gone.length) { d.clean = { snr: +d.snr.toFixed(2), transits: d.transits }; continue; }
    const x = fitAt(L, d.per, d.t0, d.dur, { ld, keep }), n = x ? x.transits.filter((q) => q.err > 0 && q.depth / q.err >= 2).length : 0;
    d.clean = { snr: x ? +Math.max(0, x.snr).toFixed(2) : 0, transits: n };
    if (d.clean.snr < 0.5 * d.snr && !SET_ASIDE.includes(d.flag)) { const g = gone.slice().sort((a, b) => Math.abs(Math.log(a.per / d.per)) - Math.abs(Math.log(b.per / d.per)))[0], of = out.find((q) => Math.abs(q.per / g.per - 1) < 0.005); d.same_events_as = g.per; if (d.flag) d.flag = 'alias'; d.near_ratio = d.near_ratio || (d.clean.transits ? `shares transits with P ${g.per.toFixed(2)} d` : `the transits of P ${g.per.toFixed(2)} d at another period`); if (of && !d.clean.transits) (of.same_events = of.same_events || []).push(+d.per.toFixed(4)); }
  }
  out.sort((a, b) => b.snr - a.snr);
  // a dip above the threshold that the alias network reads as another period, where a stronger dip sits at that period,
  // is that dip counted again
  for (const d of out) if (lvl(d) === 'threshold' && d.ml && d.ml.alias && d.ml.alias.true_period !== 'P' && d.ml.alias.p > 0.5 && out.some((q) => q !== d && q.snr > d.snr && Math.abs(q.per / d.ml.alias.period - 1) < 0.01)) d.flag = 'alias';
  // what could have been found (on the light curve with the known planets out)
  const L1 = planets.length || opts.invert ? prepareSearch(L0.t, f, { rho }) : L0;
  const limits = (opts.limit_periods || RESIDUAL_LIMIT_PERIODS).filter((p) => p >= pmin && p <= pmax).map((per) => { const x = fitAt(L1, per, L1.t[0] + 0.37 * per, centralDuration(per, rho), { ld, keep }); return x ? { per, depth_7_1: 7.1 * x.err, depth_flag: flagSnr * x.err } : null; }).filter(Boolean);
  // a prominent dip (isProminent, at most two) folded on the light curve with the known planets out, for a look by eye
  const floor = nanMedian(Float64Array.from(S.snr).filter(fin));
  // every other dip listed: its transit alone in fewer bins (what a page shows when a row of the list is pointed at)
  // (a dip is listed when it is prominent or isolated, isIsolated: only those carry a fold; `sectors`: the same transit
  // binned per part of the light curve, so a figure can show how much each sector adds)
  const partOf = (lc.parts || []).map((p, k) => { let a = Infinity, b = -Infinity; for (const x of p.t) { if (x < a) a = x; if (x > b) b = x; } return { sector: p.sector ?? p.name ?? k + 1, a, b }; });
  // (each part binned as finely as the fold, D/8, and only as far as half an orbit: wider bins than the transit or a window
  // past the orbit put a long dip's sectors in a few columns that read as undersampled data)
  const bySector = (d) => partOf.map((q) => { const H = Math.min(2.5 * d.dur, 0.5 * d.per), nb = Math.max(4, Math.round((16 * H) / d.dur)), sum = new Float64Array(nb), cnt = new Uint32Array(nb), eps = new Set(); let i0 = 0; while (i0 < L1.t.length && L1.t[i0] < q.a) i0++;
    for (let i = i0; i < L1.t.length && L1.t[i] <= q.b; i++) { const e = Math.round((L1.t[i] - d.t0) / d.per), x = L1.t[i] - d.t0 - e * d.per; if (Math.abs(x) >= H) continue; const k = Math.min(nb - 1, Math.floor(((x + H) / (2 * H)) * nb)); sum[k] += L1.f[i]; cnt[k]++; if (Math.abs(x) < d.dur / 2) eps.add(e); }
    const hours = [], flux = []; for (let k = 0; k < nb; k++) if (cnt[k]) { hours.push(+((((k + 0.5) / nb) * 2 - 1) * H * 24).toFixed(3)); flux.push(+(sum[k] / cnt[k]).toFixed(6)); }
    return { sector: q.sector, transits: eps.size, hours, flux }; }).filter((q) => q.transits > 0);
  for (const d of out) d.isolation = +(d.clean.snr - (fin(d.floor_snr) ? d.floor_snr : floor)).toFixed(2);
  { const top = out.filter((q) => isProminent(q, floor)).slice(0, 2); for (const d of out) { if (top.includes(d)) d.fold = foldSignal(L1.t, L1.f, d); else if (d.asked || isIsolated(d, floor) || isProminent(d, floor)) d.fold = { transit: foldSignal(L1.t, L1.f, d, { bins: 40, orbitBins: 8 }).transit }; else d.fold = null; if (d.fold && partOf.length > 1) d.fold.sectors = bySector(d); } }
  const R = { rho, rho_known: rhoK != null, cadence: L1.cadence, points: L1.t.length, span: L1.span, white: L1.noise.white, masked, pmin, pmax, peaks: out, limits, spectrum: sp, iterations, floor_snr: floor,
    mode: S.mode, trial_periods: S.periods.length, window_days: P0.window, threshold: { snr: 7.1, sde: 7, flag_snr: flagSnr } };
  const c = residualClean(R); if (c) R.spectrum = { ...R.spectrum, ...c };
  const views = residualViews(R); if (views.observed && R.iterations[0] && R.iterations[0].step === 0) R.iterations[0].snr_clean = views.observed.snr_clean;
  // the null test (opts.null_test): the whole search again on the inverted light curve; what it finds is this star's noise
  if (opts.null_test && !opts.invert) {
    const N = residualSearch(lc, known, { ...opts, invert: true, null_test: false }), ok = N.peaks.filter((p) => !SET_ASIDE.includes(p.flag));
    const top = (pairs) => +ok.filter((p) => !!p.from_pairs === pairs).reduce((a, p) => Math.max(a, p.snr), 0).toFixed(2) || null;
    R.null = { method: 'inverted light curve', grid: top(false), pairs: top(true), floor_snr: N.floor_snr,
      dips: ok.filter((p) => !p.same_events_as).slice(0, 6).map((p) => ({ per: p.per, snr: p.snr, isolation: p.isolation, transits: p.transits, ...(p.from_pairs ? { from_pairs: true } : {}), ...(p.ml ? { score: p.ml.median_score } : {}) })) };
    for (const d of R.peaks) { const lvl = d.from_pairs ? R.null.pairs ?? R.null.grid : R.null.grid ?? R.null.pairs; d.null_excess = lvl > 0 ? +(d.clean.snr - lvl).toFixed(2) : null; }
  }
  return R;
}

/** The light curve residualSearch runs on: flattened, the known planets' transits subtracted at their measured or
 * fitted times. Returns { L (prepareSearch's: t, f, sigma, noise, base, span), keep, masked (as residualSearch's), rho }. */
export const subtractedLightCurve = (lc, known = [], opts = {}) => residualSearch(lc, known, { ...opts, only_subtract: true });

/**
 * The residual periodogram without aliases (the anti-alias filter of the search, cleanSpectrum, on the spectrum of the
 * light curve with the known planets out). Two kinds of alias are left in that spectrum: of what remains of the known
 * planets (their transits never subtract exactly), which fall at simple ratios of their periods and are replaced by
 * the level beside them (the comb); and of each dip subtracted afterwards, for which the spectrum after the last
 * subtraction is taken (nothing assumed about where they fall), the dips' own peaks kept.
 * R: residualSearch's result (or the stored file of tools/survey/residual.mjs: spectrum, iterations, masked, span, rho).
 * snr_clean is null where nothing is searched for: inside a known planet's Hill sphere (`hill` of an `excluded` entry
 * of kind 'unstable' or 'hill') and in the ranges of kind 'untested' (spectrum.coverage under TESTED_COVERAGE: fewer
 * than two transits for most phases). `excluded` [{ kind, lo, hi, name?, hill? }] also gives, as 'unstable', the wider
 * range beside a known planet that is closer than Hill stability allows (hillStableZone): the spectrum keeps its values
 * there (the limit is an estimate for circular orbits and a massless second planet), a dip there is flagged 'unstable'.
 * Returns { snr_clean (on spectrum.periods), clean_method: 'comb' | 'residual+comb' | 'residual', aliases: [{ of
 *   (the period whose alias it is), kind: 'known planet' | 'dip', ratio, period, snr }] } or null without a spectrum.
 */
export function residualClean(R) {
  const sp = R && R.spectrum; if (!sp || !sp.periods || !sp.snr) return null;
  const dips = (R.iterations || []).filter((it) => it.removed).map((it) => ({ period: it.removed.per, duration_hours: it.removed.dur * 24 }));
  const known = (R.masked || []).filter((m) => m.period > 0).map((m) => ({ period: m.period, duration_hours: 24 * centralDuration(m.period, R.rho || 1) }));
  const last = (R.iterations || [])[(R.iterations || []).length - 1], res = dips.length && last && !last.periods && last.snr.length === sp.snr.length ? last.snr : null;
  let snr = sp.snr; const aliases = [], how = [];
  if (res) { const c = cleanSpectrum({ periods: sp.periods, snr }, dips, R.span, { residual: res }); snr = c.snr_clean; how.push('residual'); aliases.push(...c.aliases.map((a) => ({ of: dips[a.signal].period, kind: 'dip', ratio: a.ratio, period: a.period, snr: a.snr }))); }
  if (known.length) { const c = cleanSpectrum({ periods: sp.periods, snr }, known, R.span); snr = c.snr_clean; how.push('comb'); aliases.push(...c.aliases.map((a) => ({ of: known[a.signal].period, kind: 'known planet', ratio: a.ratio, period: a.period, snr: a.snr }))); }
  // where nothing is searched for, the cleaned spectrum has no value: beside a known planet closer than Hill stability
  // allows (its Hill sphere included), and at periods the data do not show twice for half the phases
  const excluded = (R.masked || []).filter((m) => m.hill).map((m) => ({ kind: m.hill.unstable ? 'unstable' : 'hill', name: m.name, ...(m.hill.unstable || { lo: m.hill.lo, hi: m.hill.hi }), hill: [m.hill.lo, m.hill.hi] })).filter((z) => sp.periods.some((p) => p > z.lo && p < z.hi));
  if (sp.coverage) { let run = null; const P = sp.periods; for (let i = 0; i <= P.length; i++) { const low = i < P.length && sp.coverage[i] < TESTED_COVERAGE; if (low && !run) run = { kind: 'untested', hi: i ? Math.sqrt(P[i] * P[i - 1]) : P[0] * 1.0001, lo: P[i] }; if (low) run.lo = i + 1 < P.length ? Math.sqrt(P[i] * P[i + 1]) : P[i] * 0.9999; else if (run) { excluded.push({ ...run, lo: +run.lo.toFixed(5), hi: +run.hi.toFixed(5) }); run = null; } } }
  // (inside a Hill sphere and where the data do not test; the wider zone that is not Hill-stable keeps its values, for a figure to shade)
  if (excluded.length) { snr = snr.slice(); for (let i = 0; i < snr.length; i++) if (excluded.some((z) => (z.kind === 'unstable' ? sp.periods[i] > z.hill[0] && sp.periods[i] < z.hill[1] : sp.periods[i] > z.lo && sp.periods[i] < z.hi))) snr[i] = null; }
  return how.length || excluded.length ? { snr_clean: snr, clean_method: how.join('+') || null, aliases, excluded } : null;
}

// ---- TESS light curves from MAST ------------------------------------------------------------------------------------

export const MAST_INVOKE = 'https://mast.stsci.edu/api/v0/invoke';
export const MAST_DOWNLOAD = 'https://mast.stsci.edu/api/v0.1/Download/file?uri=';

/** The MAST portal requests (POST to MAST_INVOKE, form field request=<JSON>): the TESS time-series observations of a
 * TIC id, then (given their obsids) their products. */
export const mastRequests = {
  observations: (tic) => ({ service: 'Mast.Caom.Filtered', format: 'json', pagesize: 5000, page: 1, params: { columns: 'obsid,obs_id,provenance_name,sequence_number', filters: [
    { paramName: 'target_name', values: [String(tic).replace(/^TIC\s*/i, '')] }, { paramName: 'obs_collection', values: ['TESS', 'HLSP'] }, { paramName: 'provenance_name', values: ['SPOC', 'TESS-SPOC', 'QLP'] }, { paramName: 'dataproduct_type', values: ['timeseries'] }] } }),
  products: (obsids) => ({ service: 'Mast.Caom.Products', format: 'json', pagesize: 50000, page: 1, params: { obsid: obsids.join(',') } }),
};

/** The TESS light-curve products we use, by file name: { author, kind: 'lc' | 'tp' | 'dv' | 'txt', cadence (s), sector } or null. */
export function tessFileClass(name) {
  let m;
  if ((m = name.match(/^tess\d+-s(\d{4})-\d{16}-\d{4}-(s|a_fast)[_-](lc|tp)\.fits$/))) return { author: 'SPOC', kind: m[3], cadence: m[2] === 'a_fast' ? 20 : 120, sector: +m[1] };
  if ((m = name.match(/^tess\d+-s(\d{4})-s(\d{4})-\d{16}-.*_dv[tmrs]\.(fits|pdf|xml)$/))) return { author: 'SPOC', kind: 'dv', cadence: 120, sector: +m[1] };
  if ((m = name.match(/^hlsp_tess-spoc_tess_phot_\d{16}-s(\d{4})_tess_v\d+_(lc|tp)\.fits$/))) { const s = +m[1]; return { author: 'TESS-SPOC', kind: m[2], cadence: s <= 26 ? 1800 : s <= 55 ? 600 : 200, sector: s }; }
  if ((m = name.match(/^hlsp_qlp_tess_ffi_s(\d{4})-\d{16}_tess_v\d+_llc\.(fits|txt)$/))) { const s = +m[1]; return { author: 'QLP', kind: m[2] === 'fits' ? 'lc' : 'txt', cadence: s <= 26 ? 1800 : s <= 55 ? 600 : 200, sector: s }; }
  return null;
}
/** The preference among a sector's light curves: SPOC 2 min, SPOC 20 s, TESS-SPOC, QLP. */
export const lcRank = (p) => (p.author === 'SPOC' && p.cadence === 120 ? 0 : p.author === 'SPOC' ? 1 : p.author === 'TESS-SPOC' ? 2 : 3);
/** The single-sector observations of the observations request's rows (multi-sector products are left out). */
export const singleSector = (rows) => rows.filter((o) => !/-s\d{4}-s\d{4}-/.test(o.obs_id));
/** One light curve per sector from the products request's rows: [{ sector, author, cadence, name, uri, bytes, url }]. */
export function pickLightCurves(products, { sectors = null } = {}) {
  const by = new Map(), want = sectors && sectors.length ? new Set(sectors.map(Number)) : null;
  for (const d of products) {
    const k = tessFileClass(d.productFilename); if (!k || k.kind !== 'lc' || (want && !want.has(k.sector))) continue;
    const p = { ...k, name: d.productFilename, uri: d.dataURI, bytes: Number(d.size), url: MAST_DOWNLOAD + encodeURIComponent(d.dataURI) };
    const cur = by.get(k.sector); if (!cur || lcRank(p) < lcRank(cur)) by.set(k.sector, p);
  }
  return [...by.values()].sort((a, b) => a.sector - b.sector);
}

/** Base64 to bytes (the Python package hands FITS files over as text; no atob in a bare engine). */
export function base64Bytes(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', map = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) map[A.charCodeAt(i)] = i;
  const clean = String(s).replace(/[^A-Za-z0-9+/]/g, ''), n = Math.floor((clean.length * 3) / 4), out = new Uint8Array(n);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = map[clean.charCodeAt(i)], b = map[clean.charCodeAt(i + 1)], c = i + 2 < clean.length ? map[clean.charCodeAt(i + 2)] : 0, d = i + 3 < clean.length ? map[clean.charCodeAt(i + 3)] : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < n) out[o++] = (v >> 16) & 255; if (o < n) out[o++] = (v >> 8) & 255; if (o < n) out[o++] = v & 255;
  }
  return out;
}

/** A TESS light-curve FITS file (bytes, ArrayBuffer or base64 text) as a part: { name, sector, author, t (BJD_TDB),
 * f, e, exptime (s), object }, lightkurve's 'default' quality mask, PDCSAP flux (SAP when there is none). */
export async function tessPartFromFits(data, name = 'light curve') {
  const u8 = typeof data === 'string' ? base64Bytes(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  const x = await lightCurveFromFits(buf, { quality: 'default' }), m = x.meta, A = x.arrays;
  const k = tessFileClass(name);
  return { name, sector: m.sector ?? (k && k.sector), author: k ? k.author : m.author, t: Array.from(A.time), f: Array.from(A.flux), e: Array.from(A.err), exptime: m.cadenceDays > 0 ? Math.round(m.cadenceDays * 86400) : k && k.cadence, object: m.object };
}

// ---- what is known at a star: the site's catalogue tables (public/catalog-table/nea.json, toi.json) ------------------

const cell = (x) => (Array.isArray(x) ? x[0] : x);
const ticOf = (x) => { const m = String(x ?? '').match(/(\d+)/); return m ? m[1] : null; };

/**
 * The transiting planets and TESS Objects of Interest of a star, from the site's catalogue tables (the NASA archive's
 * default parameter set and ExoFOP's TOI table, as the site keeps them), by TIC id or host name: { host, tic, rho
 * (stellar density, solar; from the archive's mass and radius, else the TOI table's log g and radius), known: [{ name,
 * kind ('planet' | the TOI's TFOPWG disposition), period, t0 (BJD_TDB), duration_hours, mass_ratio (planet to star, where
 * the archive has both masses; residualSearch's Hill sphere) }] }. A TOI that is an archive
 * planet (the same period within 0.1%) is left out. A host named for its TOI ("TOI-2302") is found through the TOI table.
 * tables: { nea, toi } (either may be null).
 */
export function knownTransits(tables, { tic = null, host = null } = {}) {
  const want = ticOf(tic), out = [];
  let rho = null, name = host || null, foundTic = want;
  const nea = tables.nea;
  if (nea) {
    const C = nea.columns.map((c) => c[0]), ix = (k) => C.indexOf(k), get = (r, k) => cell(r[ix(k)]);
    const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
    for (const r of nea.rows) {
      const rt = ticOf(get(r, 'tic_id')), h = get(r, 'hostname');
      if (!((want && rt === want) || (host && norm(h) === norm(host)))) continue;
      name = name || h; foundTic = foundTic || rt;
      const m = get(r, 'st_mass'), rad = get(r, 'st_rad'); if (rho == null && m > 0 && rad > 0) rho = m / rad ** 3;
      if (!get(r, 'tran_flag')) continue;
      const per = get(r, 'eph_per') || get(r, 'pl_orbper'), t0 = get(r, 'eph_tmid') || get(r, 'pl_tranmid');
      // the catalogue's mass where it has one: the planet's Hill sphere in residualSearch then does not hang on a depth
      // that timing variations smear (TOI-1408 c: 52 ppm in the mean transit, 87 ppm in the archive)
      const mj = get(r, 'pl_bmassj'), q = mj > 0 && m > 0 ? mj * 9.5458e-4 / m : null;
      if (per > 0 && t0 > 2e6) out.push({ name: get(r, 'pl_name'), kind: 'planet', period: per, t0, duration_hours: get(r, 'pl_trandur') > 0 ? get(r, 'pl_trandur') : null, ...(get(r, 'pl_ratror') > 0 ? { rprs: get(r, 'pl_ratror') } : {}), ...(q ? { mass_ratio: +q.toPrecision(4) } : {}) });
    }
  }
  const toi = tables.toi, toiN = String(host || '').match(/^\s*TOI[\s-]*(\d+)/i);
  if (toi && !foundTic && toiN) {
    // a host named for its TOI (TOI-2302): its TIC id from the TOI table
    const C = toi.columns.map((c) => c[0]), r = toi.rows.find((x) => Math.floor(cell(x[C.indexOf('toi')])) === Number(toiN[1]));
    if (r) { foundTic = String(cell(r[C.indexOf('tid')])); name = `TOI-${toiN[1]}`; }
  }
  if (toi && foundTic) {
    const C = toi.columns.map((c) => c[0]), ix = (k) => C.indexOf(k), get = (r, k) => cell(r[ix(k)]);
    for (const r of toi.rows) {
      if (String(get(r, 'tid')) !== foundTic) continue;
      const d = get(r, 'tfopwg_disp'), disp = typeof d === 'number' && toi.strs ? toi.strs[d] : d;
      const per = get(r, 'pl_orbper'), t0 = get(r, 'pl_tranmid');
      if (rho == null) { const g = get(r, 'st_logg'), R = get(r, 'st_rad'); if (g > 0 && R > 0) rho = 10 ** (g - 4.438) / R; }
      if (!(per > 0 && t0 > 2e6) || out.some((k) => k.kind === 'planet' && Math.abs(k.period / per - 1) < 1e-3)) continue;
      out.push({ name: `TOI-${Number(get(r, 'toi')).toFixed(2)}`, kind: disp ? `TOI (${disp})` : 'TOI', period: per, t0, duration_hours: get(r, 'pl_trandurh') > 0 ? get(r, 'pl_trandurh') : null });
    }
  }
  return { host: name, tic: foundTic, rho, known: out };
}
