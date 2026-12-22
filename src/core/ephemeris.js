// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Transit ephemerides from mid-transit times.
//
//   linear      T(E) = T0 + P E
//   quadratic   T(E) = T0 + P E + (1/2) (dP/dE) E^2      (orbital decay, apsidal precession to first order)
//
// Weighted least squares with the covariance taken from the supplied error bars
// (not rescaled by chi^2). The fit is done in a centred, scaled epoch variable and
// with a time offset removed, so Julian dates of 2.4 million keep their precision;
// the result is then mapped back to epoch 0. No DOM, no dependencies.

/** Milliseconds per year for each day/day of period change. */
export const MS_PER_YEAR = 365.25 * 86400e3;

function invertSym(a, n) {
  // Gauss-Jordan with partial pivoting on a small (2x2 or 3x3) matrix; null when singular
  const m = a.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (!(Math.abs(m[p][c]) > 1e-300)) return null;
    [m[c], m[p]] = [m[p], m[c]];
    const d = m[c][c];
    for (let j = 0; j < 2 * n; j++) m[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c]; if (f !== 0) for (let j = 0; j < 2 * n; j++) m[r][j] -= f * m[c][j]; }
  }
  return m.map((row) => row.slice(n));
}

/**
 * Fit an ephemeris. epochs: integers; times, errs: days. order: 1 (linear) or 2 (quadratic).
 * Returns { order, n, k, t0, per, dPdE, err: {t0, per, dPdE}, cov (k x k, order t0, per, dPdE),
 *           chi2, dof, bic, dPdt (days/day), dPdtErr, predict(E) -> {t, sigma}, residual(i) }.
 * Throws when there are too few points or the epochs cannot constrain the model.
 */
export function fitEphemeris(epochs, times, errs, order = 1) {
  const n = epochs.length, k = order + 1;
  if (order !== 1 && order !== 2) throw new Error('order must be 1 or 2');
  if (times.length !== n || errs.length !== n) throw new Error('epochs, times and errors must have the same length');
  if (n < k) throw new Error(`need at least ${k} mid-transit times for a ${order === 1 ? 'linear' : 'quadratic'} ephemeris`);
  for (let i = 0; i < n; i++) if (!(errs[i] > 0) || !Number.isFinite(times[i]) || !Number.isFinite(epochs[i])) throw new Error('every time needs a finite value and a positive uncertainty');
  // a period needs times of at least `k` different transits (papers' reference epochs are often all of one transit)
  const distinct = new Set(epochs).size;
  if (distinct < k) throw new Error(`the ${n} times are of ${distinct === 1 ? 'one transit' : `${distinct} transits`}: a ${order === 1 ? 'linear' : 'quadratic'} ephemeris needs times of at least ${k} different transits`);
  // centre and scale
  let sw = 0, swe = 0, emin = Infinity, emax = -Infinity;
  for (let i = 0; i < n; i++) { const w = 1 / (errs[i] * errs[i]); sw += w; swe += w * epochs[i]; emin = Math.min(emin, epochs[i]); emax = Math.max(emax, epochs[i]); }
  const m = swe / sw, s = Math.max(1, (emax - emin) / 2), tRef = times[0];
  const A = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0);
  for (let i = 0; i < n; i++) {
    const w = 1 / (errs[i] * errs[i]), x = (epochs[i] - m) / s, y = times[i] - tRef, pw = [1, x, x * x];
    for (let r = 0; r < k; r++) { b[r] += w * pw[r] * y; for (let c = 0; c < k; c++) A[r][c] += w * pw[r] * pw[c]; }
  }
  const C = invertSym(A, k);
  if (!C) throw new Error('the epochs do not constrain this ephemeris (are they all the same?)');
  const c = C.map((row) => row.reduce((acc, v, j) => acc + v * b[j], 0));
  // back to T0 at epoch 0, P, dP/dE:  x = (E - m)/s
  const J = order === 1
    ? [[1, -m / s], [0, 1 / s]]
    : [[1, -m / s, (m * m) / (s * s)], [0, 1 / s, (-2 * m) / (s * s)], [0, 0, 2 / (s * s)]];
  const par = J.map((row) => row.reduce((acc, v, j) => acc + v * c[j], 0));
  const cov = J.map((ri) => J.map((rj) => { let v = 0; for (let a = 0; a < k; a++) for (let d = 0; d < k; d++) v += ri[a] * C[a][d] * rj[d]; return v; }));
  const t0 = tRef + par[0], per = par[1], dPdE = order === 2 ? par[2] : 0;
  const model = (E) => { const x = (E - m) / s; return tRef + c[0] + c[1] * x + (order === 2 ? c[2] * x * x : 0); };
  const predict = (E) => {
    const x = (E - m) / s, g = order === 2 ? [1, x, x * x] : [1, x];
    let v = 0; for (let a = 0; a < k; a++) for (let d = 0; d < k; d++) v += g[a] * C[a][d] * g[d];
    return { t: model(E), sigma: Math.sqrt(Math.max(0, v)) };
  };
  let chi2 = 0;
  for (let i = 0; i < n; i++) chi2 += ((times[i] - model(epochs[i])) / errs[i]) ** 2;
  const sd = (i) => Math.sqrt(Math.max(0, cov[i][i]));
  const out = {
    order, n, k, t0, per, dPdE, err: { t0: sd(0), per: sd(1), dPdE: order === 2 ? sd(2) : 0 }, cov,
    chi2, dof: n - k, bic: chi2 + k * Math.log(n), predict, model,
    residual: (i) => times[i] - model(epochs[i]),
  };
  if (order === 2) {
    // dP/dt = (dP/dE) / P, with the (small) contribution of the period's own uncertainty
    out.dPdt = dPdE / per;
    out.dPdtErr = Math.sqrt(Math.max(0, cov[2][2] / (per * per) + (dPdE * dPdE * cov[1][1]) / per ** 4 - (2 * dPdE * cov[1][2]) / per ** 3));
  }
  return out;
}

/**
 * Whole-orbit counts for a list of times, given a period and a reference time.
 * Returns { epochs, maxFrac }: maxFrac is the largest distance from a whole orbit, in periods
 * (near 0.5 means the period is too uncertain to count orbits).
 */
export function assignEpochs(times, per, tRef) {
  let maxFrac = 0;
  const epochs = Array.from(times, (t) => { const x = (t - tRef) / per, e = Math.round(x); maxFrac = Math.max(maxFrac, Math.abs(x - e)); return e; });
  return { epochs, maxFrac };
}

/**
 * The period near an approximate one that counts the orbits between the times best: every trial period from
 * per/(1+width) to per*(1+width), in steps that move the last time by 1/50 of an orbit, counts whole orbits
 * (assignEpochs from the first time), and the weighted straight line through those counts is scored by chi2.
 * An approximate period a few per cent off otherwise gives wrong counts and a confident wrong line.
 * Returns { per, chi2, trials } (per: the line's slope at the best count; chi2 of that line).
 */
export function refinePeriod(times, errs, per, { width = 0.15 } = {}) {
  const r = scanPeriods(times, errs, per / (1 + width), per * (1 + width), per);
  return { per: r.best.per, chi2: r.best.chi2, trials: r.trials };
}

/**
 * The period of a list of mid-transit times with nothing else known: the longest period that puts every time on a
 * whole orbit. Every trial from pmin to the shortest gap between two transits (times closer than pmin/2 are the same
 * transit) is scored as in refinePeriod; P/2, P/3, ... fit as well as P by construction, so the longest period whose
 * chi2 is within 5% (+10) of the best is taken, and the next shorter distinct solutions are listed.
 * Returns { per, chi2, dof, maxPeriod, trials, shorter: [periods] }.
 */
export function periodFromTimes(times, errs, { pmin = 0.2 } = {}) {
  const t = [...times], n = t.length; if (n < 3) throw new Error('at least 3 mid-transit times are needed to find a period from the times alone');
  const gaps = []; for (let i = 1; i < n; i++) { const g = t[i] - t[i - 1]; if (g >= pmin / 2) gaps.push(g); }
  if (!gaps.length) throw new Error('the times are all within one transit');
  const pmax = Math.min(...gaps) * 1.02, all = [];
  const r = scanPeriods(t, errs, pmin, pmax, null, all);
  const cut = r.best.chi2 * 1.05 + 10, ok = all.filter((x) => x.chi2 <= cut).sort((a, b) => b.per - a.per);
  const top = ok[0], distinct = [];
  for (const x of ok) if (!distinct.some((y) => Math.abs(y / x.per - 1) < 1e-3)) distinct.push(x.per);
  return { per: top.per, chi2: top.chi2, dof: n - 2, maxPeriod: pmax, trials: r.trials, shorter: distinct.slice(1, 4) };
}

function scanPeriods(times, errs, lo, hi, start, minima = null) {
  const n = times.length, t0 = times[0], span = times[n - 1] - t0;
  const w = Array.from(errs, (e) => 1 / (e > 0 ? e * e : 1)), y = Array.from(times, (t) => t - t0);
  const line = (P) => {
    let S = 0, Sx = 0, Sy = 0, Sxx = 0, Sxy = 0;
    for (let i = 0; i < n; i++) { const x = Math.round(y[i] / P); S += w[i]; Sx += w[i] * x; Sy += w[i] * y[i]; Sxx += w[i] * x * x; Sxy += w[i] * x * y[i]; }
    const D = S * Sxx - Sx * Sx; if (!(D > 0)) return { per: P, chi2: Infinity };
    const b = (S * Sxy - Sx * Sy) / D, a = (Sy - b * Sx) / S;
    let c = 0; for (let i = 0; i < n; i++) { const r = y[i] - a - b * Math.round(y[i] / P); c += w[i] * r * r; }
    return { per: b, chi2: c };
  };
  let best = start ? line(start) : { per: NaN, chi2: Infinity }, trials = start ? 1 : 0;
  if (!(span > 0) || n < 3) return { best, trials };
  let prev = null, prev2 = null;   // local minima of chi2 along the scan (each solution and its aliases)
  for (let P = lo; P <= hi; P += 0.02 * P * P / span) {
    const r = line(P); trials++; if (r.chi2 < best.chi2 && r.per > 0) best = r;
    if (minima && prev && prev.per > 0 && prev.chi2 <= r.chi2 && (!prev2 || prev.chi2 < prev2.chi2)) minima.push(prev);
    prev2 = prev; prev = r;
  }
  if (minima && prev && prev.per > 0 && (!prev2 || prev.chi2 < prev2.chi2)) minima.push(prev);
  return { best, trials };
}

/**
 * Read mid-transit times from text: one transit per line, columns separated by commas,
 * semicolons, tabs or spaces. Two columns are (time, uncertainty); with three, the
 * all-integer column is the epoch. A comma-separated row may end in a text label (where the time comes from).
 * Lines that are not numbers (headers, comments) are skipped.
 * Returns { rows: [{ t, e, epoch|null, src? }], skipped }.
 */
export function parseTimings(text) {
  const raw = [], labels = []; let skipped = 0;
  for (const line of String(text).split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    // a comma-separated row may end in a label (where the time comes from): "2455000.1, 0.0004, Ivshina 2022 · TESS"
    let label = '', body = s;
    if (s.includes(',')) { const f = s.split(','), k = f.findIndex((x, i) => i >= 2 && x.trim() !== '' && !Number.isFinite(Number(x))); if (k >= 2) { label = f.slice(k).join(',').trim().replace(/^"|"$/g, ''); body = f.slice(0, k).join(','); } }
    const tok = body.split(/[,;\s]+/).filter(Boolean).map(Number);
    if (tok.length < 2 || tok.length > 3 || tok.some((v) => !Number.isFinite(v))) { skipped++; continue; }
    raw.push(tok); labels.push(label);
  }
  if (!raw.length) throw new Error('no rows of numbers found: expected "time, uncertainty" or "epoch, time, uncertainty" on each line');
  const nc = raw[0].length;
  if (raw.some((r) => r.length !== nc)) throw new Error('rows have different numbers of columns');
  const col = (j) => raw.map((r) => r[j]), med = (a) => [...a].map(Math.abs).sort((x, y) => x - y)[a.length >> 1];
  let iE = -1;
  if (nc === 3) {
    // the epoch column holds whole numbers; if several do, it is the one that is not the largest (times) or smallest (errors)
    const ints = [0, 1, 2].filter((j) => col(j).every(Number.isInteger));
    if (!ints.length) throw new Error('three columns but none holds whole-number epochs');
    iE = ints.length === 1 ? ints[0] : ints.sort((a, b) => med(col(a)) - med(col(b)))[ints.length === 3 ? 1 : 0];
  }
  const rest = [0, 1, 2].slice(0, nc).filter((j) => j !== iE);
  const [iT, iS] = med(col(rest[0])) >= med(col(rest[1])) ? rest : [rest[1], rest[0]];
  const rows = raw.map((r, i) => ({ t: r[iT], e: r[iS], epoch: iE >= 0 ? r[iE] : null, ...(labels[i] ? { src: labels[i] } : {}) }));
  const bad = rows.findIndex((r) => !(r.e > 0));
  if (bad >= 0) throw new Error(`row ${bad + 1}: the uncertainty must be positive`);
  rows.sort((a, b) => a.t - b.t);
  return { rows, skipped };
}
