// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR3 XP spectra (src/core/xp.js): the sampled spectrum and its covariance from coefficients against VizieR and
// numpy, the line-spread operator against scipy on CALSPEC standards, the eigen-decomposed likelihood against direct
// Cholesky factorisation; then SED fits with XP spectra of stars with interferometric diameters (test/sed_benchmarks.json),
// none of them among the calibration's CALSPEC stars. Reference: test/xp_reference.json and test/data/xp/
// (test/make_xp_reference.py).
import { readFileSync } from 'node:fs';
import * as X from '../src/core/xp.js';
import { parseStellar } from '../src/core/stellarspec.js';
import { fitSed } from '../src/core/sed.js';
let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ref = JSON.parse(read('./xp_reference.json')), S = JSON.parse(read('../public/stellar/xp_dr3_sampling.json'));
const csv = X.parseCsvRows(read('./data/xp/gaiaxpy_dr3_continuous.csv'));

{
  const wOk = S.wl_nm.every((l, i) => S.wl_nm[i] === X.XP_WL[i] && Math.abs(S.weightBP[i] - X.weightBP(l)) < 1e-12 && Math.abs(S.weightRP[i] - (1 - X.weightBP(l))) < 1e-12);
  check('the sampling table and the merge weights', S.wl_nm.length === 343 && S.nBasis === 55 && wOk, `${S.wl_nm.length} wavelengths, ${S.nBasis} basis functions per band (solution ${S.solution_id}); BP's weight 1 below 635 nm, 0 above 643 nm, linear between, as VizieR I/355/xpmerge`);
}
const cont = csv.map((row) => ({ row, got: X.xpFromContinuous(S, row), want: ref.continuous.find((c) => c.source_id === row.source_id) }));
{
  let df = 0, de = 0, dv = 0;
  for (const { got, want } of cont) {
    got.flux.forEach((v, i) => { df = Math.max(df, Math.abs(v / want.flux[i] - 1)); de = Math.max(de, Math.abs(got.err[i] / want.err[i] - 1)); });
    const vz = X.parseXpTsv('_r\tSource\tRA_ICRS\tDE_ICRS\tlambda\tFlux\te_Flux\n' + read(`./data/xp/vz_${want.source_id}.tsv`))[0];
    vz.flux.forEach((v, i) => { dv = Math.max(dv, Math.abs(got.flux[i] / v - 1), Math.abs(got.err[i] / vz.err[i] - 1)); });
  }
  check('sampled spectra and their errors from coefficients, errors and correlations', df < 1e-12 && de < 1e-10 && dv < 5e-7,
    `${cont.length} DR3 sources of GaiaXPy's test file (Proxima Cen and a G = 13.2 star): flux within ${df.toExponential(1)} and errors within ${de.toExponential(1)} of numpy; within ${dv.toExponential(1)} of what VizieR serves (I/355/xpsample, 8 significant digits; numpy against VizieR: ${Math.max(...ref.continuous.map((c) => Math.max(c.vizier_flux_maxrel, c.vizier_err_maxrel))).toExponential(1)})`);
}
{
  const p = X.parseXpTsv(read('./data/xp/vizier_xpsample_proxima.tsv')), v = p.find((s) => s.source_id === '5853498713190525696');
  check('a VizieR answer read as it comes', p.length === 1 && v.wl.length === 343 && v.wl[0] === 336 && v.wl[342] === 1020 && Math.abs(v.flux[0] / 3.3061049e-16 - 1) < 1e-7, `${p.length} source, ${v.wl.length} points, ${v.wl[0]}-${v.wl[342]} nm, the cone's distance column skipped`);
}
{
  const cs = JSON.parse(read('./data/xp/calspec_xp.json')), I0 = cs.grid_first_bin, rows = [];
  for (const s of cs.stars) {
    const edges = Array.from({ length: s.binned.length + 1 }, (_, i) => 0.1 * Math.pow(55, (I0 + i) / 420)), op = X.xpOperator(edges), m = op.apply(s.binned.map((v) => v * 1e3));
    let d = 0; m.forEach((v, j) => { d = Math.max(d, Math.abs(v / s.model[j] - 1)); }); rows.push(`${s.name} ${d.toExponential(1)}`);
    if (!(d < 1e-6)) ok = false;
  }
  const L = ref.lsf, f = (o) => Object.entries(o).map(([k, v]) => `${v.toFixed(1)} nm at ${k}`).join(', ');
  check('the line-spread operator against scipy on CALSPEC spectra', rows.length === 3 && rows.every((r) => +r.split(' ').pop() < 1e-6), `${rows.join(', ')} (largest relative difference; tolerance 1e-6). FWHM measured on ${L.stars} CALSPEC standards: BP ${f(L.fwhm_bp)}; RP ${f(L.fwhm_rp)}. Chi-square per point ${L.chi2_per_point.toFixed(2)} (2 % floor) against ${L.chi2_unsmoothed.toFixed(2)} unsmoothed, ${L.chi2_scaled_0p7.toFixed(2)} and ${L.chi2_scaled_1p3.toFixed(2)} with the widths times 0.7 and 1.3`);
  const sy = ref.systematics;
  console.log(`     systematics on ${sy.stars} CALSPEC stars (G >= 6.5, not VB 8): ${(100 * sy.short_rms).toFixed(2)} % over ${sy.short_len_nm.toFixed(1)} nm and ${(100 * sy.long_rms).toFixed(2)} % over ${sy.long_len_nm.toFixed(0)} nm (-ln L ${sy.nll.toFixed(1)}; ${sy.nll_without_long.toFixed(1)} without the long part); rms per star ${(100 * sy.rms_360_1000).toFixed(1)} % over 360-1000 nm, ${(100 * sy.rms_336_1020).toFixed(1)} % over 336-1020 nm; mean residual ${(100 * sy.mean_residual['336-360']).toFixed(1)} % below 360 nm`);
  check('the constants of xp.js are the measured ones', X.XP_LSF.every((v, i) => Math.abs(v - L.p[i]) < 1e-6) && Math.abs(X.XP_SYS.short / sy.short_rms - 1) < 1e-4 && Math.abs(X.XP_SYS.long / sy.long_rms - 1) < 1e-4 && Math.abs(X.XP_SYS.shortLen / sy.short_len_nm - 1) < 1e-4 && Math.abs(X.XP_SYS.longLen / sy.long_len_nm - 1) < 1e-3);
}
{
  const shapes = { tilt3pc: (l) => 0.03 * (l - 678) / 342, wave100: (l) => 0.02 * Math.sin(2 * Math.PI * l / 100), wave15: (l) => 0.01 * Math.sin(2 * Math.PI * l / 15), bump: (l) => 0.05 * Math.exp(-0.5 * ((l - 450) / 20) ** 2) };
  const sy = ref.systematics, fullSys = { short: sy.short_rms, shortLen: sy.short_len_nm, long: sy.long_rms, longLen: sy.long_len_nm };   // the reference's own precision (xp.js rounds to 5 digits)
  let worst = 0, n = 0, ms = 0; const lines = [];
  for (const { got } of cont) for (const kind of ['exact', 'diagonal']) {
    const spec = kind === 'exact' ? got : { wl: got.wl, flux: got.flux, err: got.err }, idx = X.xpPoints(spec, { range: ref.likelihood.range_nm }), t0 = performance.now(), P = X.prepareXp(spec, idx, { sys: fullSys }); ms = Math.max(ms, performance.now() - t0);
    for (const c of ref.likelihood.cases.filter((c) => c.source_id === cont.find((q) => q.got === got).row.source_id)) {
      const w = c[kind];
      for (const [k, f] of Object.entries(shapes)) {
        const model = Float64Array.from(got.wl, (l, i) => got.flux[i] - got.flux[i] * f(l)), r = X.xpLogLike(P, model, c.gamma);
        { const e1 = Math.abs(r.chi2 / w.chi2[k] - 1), e2 = Math.abs(r.logdet - w.logdet) / Math.abs(w.logdet); if (process.env.XPDBG && Math.max(e1, e2) > 1e-6) console.log(kind, c.source_id.slice(0, 6), c.gamma, k, e1.toExponential(1), e2.toExponential(1)); worst = Math.max(worst, e1, e2); } n++;
        if (k === 'tilt3pc' && c.source_id.startsWith('5853')) lines.push(`${kind} gamma ${c.gamma}: ${r.chi2.toFixed(1)}`);
      }
    }
  }
  check('the eigen-decomposed likelihood against direct Cholesky factorisation', worst < 1e-6, `${n} chi-squares and log determinants (two stars, exact and diagonal statistical covariance, gamma 0.005, 0.02, 0.05, four residual shapes), within ${worst.toExponential(1)} (tolerance 1e-6); set-up ${ms.toFixed(0)} ms per spectrum. A smooth 3 % tilt across Proxima Cen's spectrum costs chi-square ${lines.join(', ')}`);
}
{
  let threw = false; try { X.xpPoints({ wl: [400], flux: [1], err: [1] }, { gmag: 4.5 }); } catch { threw = true; }
  const sp = { wl: Array.from(X.XP_WL), flux: Array(343).fill(1), err: Array(343).fill(0.01) }, a = X.xpPoints(sp), b = X.xpPoints(sp, { gmag: 7 });
  check('the points used: 360-1000 nm; not above 850 nm for G < 8; nothing for G < 5', threw && sp.wl[a[0]] === 360 && sp.wl[a[a.length - 1]] === 1000 && sp.wl[b[b.length - 1]] === 850, `${a.length} points by default, ${b.length} at G = 7`);
}
{
  // SED fits with and without the XP spectrum (saved from VizieR, test/data/xp/bench_*.tsv: errors only, as the browser gets them)
  const gb = readFileSync(new URL('../public/stellar/phoenix.esls', import.meta.url)), grid = parseStellar(gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength));
  const bench = JSON.parse(read('./sed_benchmarks.json')), rows = {};
  for (const name of ['HD 209458', 'HD 189733', 'WASP-39', 'GJ 1214']) {
    const s = bench.stars[name], xp = X.parseXpTsv(read(`./data/xp/bench_${name.toLowerCase().replace(/[ -]/g, '')}.tsv`))[0];
    const opts = { priors: { plx: s.plx, logg: s.logg ? [s.logg, 0.1] : null, feh: s.feh != null ? [Math.max(-0.5, Math.min(0.5, s.feh)), 0.1] : null, avMax: s.avMax }, ...(name === 'GJ 1214' ? { maxCalls: 1.5e5 } : {}) }, obs = s.obs.filter((o) => o.use !== false);
    const t0 = performance.now(), withXp = fitSed(grid, obs, { ...opts, xp }), sec = (performance.now() - t0) / 1e3;
    rows[name] = { s, mm: s.measured, mag: name === 'GJ 1214' ? null : fitSed(grid, obs, opts), xp: withXp, sec };
  }
  const q = (v, d) => `${v.median.toFixed(d)} ± ${(0.5 * (v.hi - v.lo)).toFixed(d)}`, line = (name, k, d) => { const r = rows[name]; return `${q(r.mag.parameters[k], d)} → ${q(r.xp.parameters[k], d)}`; };
  const fgk = ['HD 209458', 'HD 189733', 'WASP-39'].map((n) => ({ n, ...rows[n], P: rows[n].xp.parameters, M: rows[n].mag.parameters }));
  const dth = (P, mm) => P.theta_mas.median / mm.theta_mas[0] - 1, a = fgk[0], b = fgk[1], c = fgk[2];
  check('benchmark stars with their XP spectra: diameters and temperatures against interferometry and published values',
    fgk.every((x) => x.xp.converged && x.P.xp_sys.median < 0.035 && x.P.teff.hi - x.P.teff.lo <= x.M.teff.hi - x.M.teff.lo + 4) && Math.abs(dth(a.P, a.mm)) < 0.02 && Math.abs(a.P.teff.median - a.mm.teff[0]) < 60
      && Math.abs(dth(b.P, b.mm)) < 0.09 && Math.abs(b.P.teff.median - b.mm.teff[0]) < 200 && Math.abs(c.P.rstar.median / c.mm.rstar[0] - 1) < 0.03 && Math.abs(c.P.teff.median - c.mm.teff[0]) < 100,
    fgk.map((x) => `${x.n}: Teff ${line(x.n, 'teff', 0)} K (${x.mm.teff[0]} ± ${x.mm.teff[1]}), ${x.mm.theta_mas ? `θ ${line(x.n, 'theta_mas', 4)} mas (${x.mm.theta_mas[0]} ± ${x.mm.theta_mas[1]})` : `R ${line(x.n, 'rstar', 3)} R☉ (${x.mm.rstar[0]} ± ${x.mm.rstar[1]})`}, XP systematics ${(100 * x.P.xp_sys.median).toFixed(1)} %, ${x.xp.xp.n} XP points, ${x.sec.toFixed(0)} s`).join('; ')
      + ' (magnitudes only → with XP). Tolerances: HD 209458 2 % in θ and 60 K; HD 189733 9 % and 200 K (the magnitudes alone are 150 K hot, see sed.test.mjs); WASP-39 3 % in R and 100 K; systematics below 3.5 %; the temperature no less precise than without XP');
  const m = rows['GJ 1214'], P = m.xp.parameters;
  check('an M dwarf: the model atmospheres miss its XP spectrum, and the fit says so', P.xp_sys.median > 0.06 && m.xp.warnings.some((w) => /XP spectrum departs from the model/.test(w)),
    `GJ 1214 (about 3000 K): XP systematics ${(100 * P.xp_sys.median).toFixed(0)} % (CALSPEC standards: 1.8 %), Teff ${q(P.teff, 0)} K (${m.mm.teff[0]} ± ${m.mm.teff[1]}), magnitudes' scatter ${P.scatter_mag.median.toFixed(2)} mag; warned: "${m.xp.warnings.find((w) => /XP spectrum/.test(w)).slice(0, 70)}…"`);
}
if (!ok) { console.log('xp: FAILED'); process.exit(1); } else console.log('xp: all checks passed');
