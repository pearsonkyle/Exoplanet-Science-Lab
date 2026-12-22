// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR3 XP spectra (BP and RP, 336-1020 nm, sampled every 2 nm) as data for the SED fit (src/core/sed.js).
//
// What a sampled XP spectrum is. Gaia publishes each star's BP and RP spectra as 55 coefficients each of a set of basis
// functions; the "sampled" spectrum (VizieR I/355/xpsample, the Gaia archive's xp_sampled_mean_spectrum) is those
// coefficients times fixed sampling matrices (VizieR I/355/xpsamp), BP and RP merged with weights that change from BP
// to RP between 635 and 643 nm (I/355/xpmerge). Fluxes in W m^-2 nm^-1. The spectra are not deconvolved: they keep the
// instrument's resolution, and their errors are correlated (343 points from 110 coefficients).
//
// The forward model here. The model spectrum, in the bins of the stellar grid, is smoothed by a Gaussian line-spread
// function per band and merged with the XP weights. The FWHM was measured on 25 CALSPEC standards (Bohlin et al. 2014)
// against their XP spectra (test/make_xp_reference.py): BP 3.7 nm at 340 nm, 11 nm at 500, 31 nm at 640; RP 4.6 nm
// at 640, 8.3 nm at 800, 38 nm at 1000 (log FWHM quadratic in wavelength per band).
// The errors. covariance = C_stat + (FLOOR D)^2 + gamma^2 D K D, D = diag(flux): C_stat the statistical covariance
// (exact when the coefficients are at hand, xpFromContinuous; else the diagonal of the published errors, which is
// what VizieR gives a browser), K the shape of the calibration systematics measured on the same CALSPEC stars (a 1.8 %
// part correlated over 5.4 nm and a 0.6 % part over 70 nm: the residuals' maximum-likelihood fit), gamma its amplitude,
// fitted per star (it also takes the mismatch of the model atmospheres). One generalised eigen-decomposition per star
// makes every later likelihood an O(n^2) product: covariance = L U (I + gamma^2 Lambda) U^T L^T.
// Which points: 360-1000 nm by default (below 360 nm the CALSPEC residuals are 4 % on average; Gaia DR3 XP papers:
// De Angeli et al. 2023, Montegriffo et al. 2023); for G < 8 the RP side above 850 nm is left out, and G < 5 is refused
// (saturated, Gaia DR4 documentation).
import { fetchRetry } from './retry.js';
import { symEig } from './detrend.js';
import { cholesky } from './gp.js';

export const XP_WL = Float64Array.from({ length: 343 }, (_, i) => 336 + 2 * i);   // nm
/** BP's merge weight at wavelength l [nm] (RP's is 1 minus it): VizieR I/355/xpmerge. */
export const weightBP = (l) => Math.min(1, Math.max(0, (643 - l) / 8));
/** Line-spread FWHM [nm] per band: log FWHM = p0 + p1 x + p2 x^2 with x = (l - 330) / 350 (BP), (l - 640) / 380 (RP). */
export const XP_LSF = [1.2438392, 2.2480484, 0.24751175, 1.5249631, 0.76826402, 1.5414508];
export const fwhmBP = (l) => { const x = (l - 330) / 350; return Math.exp(XP_LSF[0] + XP_LSF[1] * x + XP_LSF[2] * x * x); };
export const fwhmRP = (l) => { const x = (l - 640) / 380; return Math.exp(XP_LSF[3] + XP_LSF[4] * x + XP_LSF[5] * x * x); };
/** Calibration systematics (fractional): rms and Gaussian correlation lengths [nm]. */
export const XP_SYS = { short: 0.017677, shortLen: 5.4231, long: 0.0058898, longLen: 70.08 };
export const XP_FLOOR = 1e-3;

/**
 * XP sampled spectra from a VizieR answer (asu-tsv of I/355/xpsample; the columns are found by name, an _r column
 * may lead). Returns [{ source_id, wl, flux, err }] (nm, W m^-2 nm^-1), one per source, sorted by wavelength.
 */
export function parseXpTsv(text) {
  const lines = text.split('\n'), head = lines.findIndex((l) => /(^|\t)lambda(\t|$)/.test(l) && /(^|\t)Flux(\t|$)/.test(l));
  if (head < 0) return [];
  const cols = lines[head].split('\t').map((s) => s.trim()), c = (k) => cols.indexOf(k), by = new Map();
  for (const l of lines.slice(head + 1)) {
    const f = l.split('\t'); if (f.length < cols.length) continue;
    const id = f[c('Source')].trim(), wl = Number(f[c('lambda')]), flux = Number(f[c('Flux')]), err = Number(f[c('e_Flux')]);
    if (!/^\d+$/.test(id) || !Number.isFinite(wl) || !Number.isFinite(flux)) continue;
    if (!by.has(id)) by.set(id, []); by.get(id).push([wl, flux, err]);
  }
  return [...by].map(([id, r]) => { r.sort((a, b) => a[0] - b[0]); return { source_id: id, wl: r.map((x) => x[0]), flux: r.map((x) => x[1]), err: r.map((x) => x[2]) }; });
}

const arr = (v) => (typeof v === 'string' ? v.replace(/[()[\]{}]/g, '').split(',').filter((s) => s.trim()).map(Number) : Array.from(v));
/**
 * The sampled spectrum and its full covariance from the continuous representation (the Gaia archive's
 * xp_continuous_mean_spectrum: bp_coefficients, bp_coefficient_errors, bp_coefficient_correlations (the lower triangle,
 * row by row), the same for rp_; arrays or the archive's "(a, b, ...)" strings) and the sampling matrices
 * (public/stellar/xp_dr3_sampling.json). Returns { wl, flux, err, cov: Float64Array(n * n) }.
 */
export function xpFromContinuous(sampling, row) {
  const n = sampling.wl_nm.length, nb = sampling.nBasis, flux = new Float64Array(n), cov = new Float64Array(n * n);
  for (const band of ['BP', 'RP']) {
    const b = band.toLowerCase(), c = arr(row[`${b}_coefficients`]), e = arr(row[`${b}_coefficient_errors`]), r = arr(row[`${b}_coefficient_correlations`]), k = c.length;
    if (!k) continue;
    if (r.length !== (k * (k - 1)) / 2) throw new Error(`${band}: ${k} coefficients need ${(k * (k - 1)) / 2} correlations, not ${r.length}`);
    const Cc = new Float64Array(k * k); let q = 0;
    for (let i = 0; i < k; i++) { Cc[i * k + i] = e[i] * e[i]; for (let j = 0; j < i; j++) { const v = r[q++] * e[i] * e[j]; Cc[i * k + j] = v; Cc[j * k + i] = v; } }
    const w = band === 'BP' ? sampling.weightBP : sampling.weightRP, S = sampling[band], A = new Float64Array(n * k);
    for (let l = 0; l < n; l++) if (w[l]) for (let j = 0; j < k; j++) A[l * k + j] = w[l] * S[l * nb + j];
    const AC = new Float64Array(n * k);
    for (let l = 0; l < n; l++) { let s = 0; for (let j = 0; j < k; j++) { s += A[l * k + j] * c[j]; let t = 0; for (let m = 0; m < k; m++) t += A[l * k + m] * Cc[m * k + j]; AC[l * k + j] = t; } flux[l] += s; }
    for (let l = 0; l < n; l++) for (let m = 0; m <= l; m++) { let s = 0; for (let j = 0; j < k; j++) s += AC[l * k + j] * A[m * k + j]; cov[l * n + m] += s; if (m !== l) cov[m * n + l] += s; }
  }
  return { wl: Array.from(sampling.wl_nm), flux: Array.from(flux), err: Array.from({ length: n }, (_, i) => Math.sqrt(cov[i * n + i])), cov };
}

const erf = (x) => {   // Abramowitz & Stegun 7.1.26 is too coarse here: series / continued fraction to 1e-14
  const ax = Math.abs(x); if (ax > 6) return Math.sign(x);
  if (ax < 2.5) { let s = ax, t = ax; const x2 = ax * ax; for (let k = 1; k < 200; k++) { t *= -x2 / k; const d = t / (2 * k + 1); s += d; if (Math.abs(d) < 1e-17 * Math.abs(s)) break; } return Math.sign(x) * (2 / Math.sqrt(Math.PI)) * s; }
  let f = 0; for (let k = 60; k >= 1; k--) f = (k / 2) / (ax + f); return Math.sign(x) * (1 - Math.exp(-ax * ax) / Math.sqrt(Math.PI) / (ax + f));
};
/**
 * The linear map from a spectrum in bins (edges in micron, flux density per micron) to the XP samples at wl [nm]
 * (W m^-2 nm^-1): each sample is the Gaussian line-spread function of each band integrated over the bins, the rows
 * normalised, BP and RP merged. Returns { rows: [{ i0, w: Float64Array }], apply(f, out) }.
 */
export function xpOperator(edgesUm, wl = XP_WL) {
  const e = Float64Array.from(edgesUm, (x) => x * 1e3), nbin = e.length - 1, rows = [];
  const part = (l, fw) => {
    const s = (fw / (2 * Math.sqrt(2 * Math.LN2))) * Math.SQRT2, a = l - 6 * fw, b = l + 6 * fw; let i0 = 0; while (i0 < nbin - 1 && e[i0 + 1] <= a) i0++; let i1 = i0; while (i1 < nbin && e[i1] < b) i1++;
    const w = new Float64Array(i1 - i0); let sum = 0; for (let i = i0; i < i1; i++) { w[i - i0] = 0.5 * (erf((e[i + 1] - l) / s) - erf((e[i] - l) / s)); sum += w[i - i0]; }
    for (let i = 0; i < w.length; i++) w[i] /= sum; return { i0, w };
  };
  for (const l of wl) {
    const wb = weightBP(l), pb = wb > 0 ? part(l, fwhmBP(l)) : null, pr = wb < 1 ? part(l, fwhmRP(l)) : null;
    const i0 = Math.min(pb ? pb.i0 : Infinity, pr ? pr.i0 : Infinity), i1 = Math.max(pb ? pb.i0 + pb.w.length : 0, pr ? pr.i0 + pr.w.length : 0), w = new Float64Array(i1 - i0);
    if (pb) pb.w.forEach((v, j) => { w[pb.i0 - i0 + j] += wb * v; }); if (pr) pr.w.forEach((v, j) => { w[pr.i0 - i0 + j] += (1 - wb) * v; });
    rows.push({ i0, w: w.map((v) => v * 1e-3) });   // per micron -> per nm
  }
  return { rows, apply(f, out = new Float64Array(rows.length)) { for (let j = 0; j < rows.length; j++) { const { i0, w } = rows[j]; let s = 0; for (let i = 0; i < w.length; i++) s += w[i] * f[i0 + i]; out[j] = s; } return out; } };
}

/** The points an XP spectrum contributes: inside range [nm], finite, and for bright stars without the saturated RP end. */
export function xpPoints(spec, { range = [360, 1000], gmag = null } = {}) {
  if (gmag != null && gmag < 5) throw new Error(`G = ${gmag.toFixed(2)}: the XP spectra of stars brighter than G = 5 are saturated`);
  const hi = gmag != null && gmag < 8 ? Math.min(range[1], 850) : range[1];
  return spec.wl.map((l, i) => i).filter((i) => spec.wl[i] >= range[0] && spec.wl[i] <= hi && Number.isFinite(spec.flux[i]) && spec.err[i] > 0);
}

/**
 * Everything the likelihood of one XP spectrum needs that does not change during a fit.
 *   spec: { wl, flux, err, cov? (Float64Array n*n over all of spec's points) }; idx: points kept (xpPoints)
 * Returns { idx, m, y, T (m*m: U^T L^-1), lam (generalised eigenvalues), logdetB, sys } with which
 * xpLogLike(X, model, gamma) is -0.5 [chi2 + log det + m log 2 pi] for the residual over the points kept.
 */
export function prepareXp(spec, idx, { sys = XP_SYS, floor = XP_FLOOR } = {}) {
  const m = idx.length, n = spec.wl.length, y = Float64Array.from(idx, (i) => spec.flux[i]), D = Float64Array.from(idx, (i) => Math.max(spec.flux[i], spec.err[i]));
  // B = C_stat + (floor D)^2 = L L^T
  const B = new Float64Array(m * m);
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) B[a * m + b] = spec.cov ? spec.cov[idx[a] * n + idx[b]] : a === b ? spec.err[idx[a]] ** 2 : 0;
  for (let a = 0; a < m; a++) B[a * m + a] += (floor * D[a]) ** 2;
  if (!cholesky(B, m)) throw new Error('the XP covariance is not positive definite');
  let logdetB = 0; for (let a = 0; a < m; a++) logdetB += 2 * Math.log(B[a * m + a]);
  // L^-1 (D K D) L^-T, K = exp(-d^2 / 2 ls^2) + phi exp(-d^2 / 2 ll^2), phi = (long / short)^2; gamma multiplies the short rms
  const phi = (sys.long / sys.short) ** 2, X = new Float64Array(m * m), wl = Float64Array.from(idx, (i) => spec.wl[i]);
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) { const d2 = (wl[a] - wl[b]) ** 2; X[a * m + b] = D[a] * D[b] * (Math.exp(-d2 / (2 * sys.shortLen ** 2)) + phi * Math.exp(-d2 / (2 * sys.longLen ** 2))); }
  const fwd = (col) => { for (let i = 0; i < m; i++) { let s = col[i]; for (let k = 0; k < i; k++) s -= B[i * m + k] * col[k]; col[i] = s / B[i * m + i]; } return col; };   // L^-1 v
  const Y = new Float64Array(m * m), col = new Float64Array(m);
  for (let b = 0; b < m; b++) { for (let a = 0; a < m; a++) col[a] = X[a * m + b]; fwd(col); for (let a = 0; a < m; a++) Y[a * m + b] = col[a]; }   // L^-1 X
  for (let a = 0; a < m; a++) { for (let b = 0; b < m; b++) col[b] = Y[a * m + b]; fwd(col); for (let b = 0; b < m; b++) X[a * m + b] = col[b]; }   // (L^-1 X) L^-T, symmetric
  for (let a = 0; a < m; a++) for (let b = 0; b < a; b++) { const v = 0.5 * (X[a * m + b] + X[b * m + a]); X[a * m + b] = v; X[b * m + a] = v; }
  const { values, vectors } = symEig(X, m), T = new Float64Array(m * m), Linv = new Float64Array(m * m);
  for (let b = 0; b < m; b++) { col.fill(0); col[b] = 1; fwd(col); for (let a = 0; a < m; a++) Linv[a * m + b] = col[a]; }
  for (let k = 0; k < m; k++) { const u = vectors[k]; for (let b = 0; b < m; b++) { let s = 0; for (let a = b; a < m; a++) s += u[a] * Linv[a * m + b]; T[k * m + b] = s; } }
  return { idx, m, y, wl, T, lam: Float64Array.from(values, (v) => Math.max(0, v)), logdetB, sys, floor, scratch: new Float64Array(m) };
}

/** log likelihood of an XP spectrum given the model at all of its samples (Float64Array over spec.wl) and gamma, the fractional rms of the short-scale systematics (XP_SYS.short, 0.018, on CALSPEC standards). */
export function xpLogLike(X, model, gamma) {
  const { m, idx, y, T, lam, logdetB } = X, r = X.scratch, g2 = gamma * gamma;
  for (let a = 0; a < m; a++) r[a] = y[a] - model[idx[a]];
  let chi2 = 0, logdet = logdetB;
  for (let k = 0; k < m; k++) { let z = 0; const o = k * m; for (let a = 0; a < m; a++) z += T[o + a] * r[a]; const v = 1 + g2 * lam[k]; chi2 += (z * z) / v; logdet += Math.log(v); }
  return { logL: -0.5 * (chi2 + logdet + m * Math.log(2 * Math.PI)), chi2, logdet };
}

// ---- where the spectra come from ------------------------------------------------------------------------------------
export const GAIA_DATALINK = 'https://gea.esac.esa.int/data-server/data';
const XP_VIZIER = ['https://vizier.cfa.harvard.edu/viz-bin/asu-tsv', 'https://vizier.cds.unistra.fr/viz-bin/asu-tsv'];
/**
 * The queries for one Gaia DR3 source: `continuous`, the Gaia archive's coefficients with their correlations (exact
 * covariance), through DataLink (XP_CONTINUOUS, RAW, CSV: the format of GaiaXPy's XP_CONTINUOUS_RAW.csv; the table is
 * not in the archive's TAP service, and the archive sends no CORS header, so Node, Python and the MCP server only), and
 * `sampled`, VizieR's sampled spectrum (I/355/xpsample, a cone of 0.5" at the Gaia position { ra, dec } of epoch 2016;
 * errors only).
 */
export function xpQueries(sourceId, { ra = null, dec = null } = {}) {
  const id = String(sourceId).replace(/\D/g, ''); if (!id) throw new Error('a Gaia DR3 source_id is needed');
  return { continuous: `${GAIA_DATALINK}?RETRIEVAL_TYPE=XP_CONTINUOUS&ID=${id}&RELEASE=Gaia+DR3&DATA_STRUCTURE=RAW&FORMAT=CSV&USE_ZIP_ALWAYS=false`,
    sampled: Number.isFinite(ra) && Number.isFinite(dec) ? XP_VIZIER.map((b) => `${b}?-source=I/355/xpsample&-out.all&-out.max=2000&-c=${encodeURIComponent(`${ra.toFixed(7)} ${dec >= 0 ? '+' : ''}${dec.toFixed(7)}`)}&-c.rs=0.5`) : [] };
}

/** Rows of a CSV answer (the Gaia archive's, or GaiaXPy's files) as objects; quoted fields may hold commas (the arrays). */
export function parseCsvRows(text) {
  const rows = []; let field = '', row = [], q = false;
  const s = String(text); for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(field); field = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some((x) => x !== '')) rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim()); return rows.slice(1).map((r) => Object.fromEntries(head.map((h, k) => [h, r[k] ?? ''])));
}

/**
 * One star's XP spectrum, as exact as can be had: the archive's coefficients (with `sampling`, the table of
 * public/stellar/xp_dr3_sampling.json, and archive !== false), else VizieR's sampled spectrum. fetch: the fetch
 * function to use (Node's, the page's). Returns { source_id, wl, flux, err, cov?, covariance: 'exact' | 'errors only',
 * from } or null when Gaia DR3 has no XP spectrum of the source; throws when no service answered.
 */
export async function fetchXp({ source_id, ra = null, dec = null }, { fetch, sampling = null, archive = true, timeout = 60e3 } = {}) {
  const Q = xpQueries(source_id, { ra, dec }), id = String(source_id).replace(/\D/g, ''), errors = [];
  const get = async (url) => { const r = await fetchRetry(url, {}, { fetch, timeout, tries: 2 }); if (!r.ok) throw new Error(`HTTP ${r.status}`); const t = await r.text(); if (/<html|<!DOCTYPE/i.test(t.slice(0, 500))) throw new Error('an HTML page instead of data'); return t; };
  if (archive && sampling) {
    try {
      const rows = parseCsvRows(await get(Q.continuous)), row = rows.find((r) => String(r.source_id).trim() === id);
      if (row && (row.bp_coefficients || row.rp_coefficients)) return { source_id: id, ...xpFromContinuous(sampling, row), covariance: 'exact', from: 'Gaia archive (DataLink XP_CONTINUOUS)' };
      errors.push('Gaia archive: no XP_CONTINUOUS row');   // whether the source has none is VizieR's to say below
    } catch (e) { errors.push(`Gaia archive: ${e.message}`); }
  }
  let urls = Q.sampled;
  if (!urls.length) {   // VizieR's sampled spectra are found by position: the source's own, from Gaia DR3 (I/355/gaiadr3 answers a source_id)
    for (const b of XP_VIZIER) {
      try {
        const t = await get(`${b}?-source=I/355/gaiadr3&-out=Source,RA_ICRS,DE_ICRS&Source=${id}`), row = t.split('\n').map((l) => l.split('\t')).find((f) => f[0] && f[0].trim() === id);
        if (row) { urls = xpQueries(id, { ra: Number(row[1]), dec: Number(row[2]) }).sampled; break; }
        return null;   // not a Gaia DR3 source
      } catch (e) { errors.push(`VizieR (position): ${e.message}`); }
    }
  }
  for (const url of urls) {
    try {
      const s = parseXpTsv(await get(url)).find((x) => x.source_id === id);
      return s ? { ...s, covariance: 'errors only', from: 'VizieR I/355/xpsample' } : null;
    } catch (e) { errors.push(`VizieR: ${e.message}`); }
  }
  throw new Error(`no service answered (${errors.join('; ')})`);
}
