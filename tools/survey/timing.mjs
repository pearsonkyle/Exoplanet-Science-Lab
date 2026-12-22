// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's timing stage on every product of the TESS timing survey (data-src/tess/out/<planet>.json):
// our own ephemeris, the O-C residuals, the search for a period and for a changing period (src/core/survey.js).
//
//   node tools/survey/timing.mjs [--in data-src/tess/out] [--out data-src/survey] [--only "WASP-12 b,TOI-270 c"] [--bootstrap 0]
//
// Writes <out>/timing/<planet file>.json (one per planet with at least one kept time: the analysis without the
// light-curve windows), <out>/timing.csv (one row per planet) and <out>/timing_summary.json (counts, the candidates,
// the limits used). Pure computation on stored products: no network. About two minutes for 9,500 products.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { planetFile } from '../../src/core/tessproducts.js';
import { timingAnalysis, SURVEY_VERSION, SURVEY_LIMITS } from '../../src/core/survey.js';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const dirIn = arg('--in', 'data-src/tess/out'), dirOut = arg('--out', 'data-src/survey'), only = arg('--only', null), boot = Number(arg('--bootstrap', 0));
const want = only ? new Set(only.split(',').map((s) => planetFile(s))) : null;
mkdirSync(join(dirOut, 'timing'), { recursive: true });
const files = readdirSync(dirIn).filter((f) => f.endsWith('.json') && (!want || want.has(f))).sort();
const q = (v) => (v == null || !Number.isFinite(v) ? '' : String(+v.toPrecision(10))), s = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const head = 'planet,host,tic,candidate_of_tess,n_times,n_measured,sectors,span_days,t0_bjd_tdb,t0_err,period_days,period_err,chi2r,p_chi2,rms_min,median_err_min,catalogue_period,d_period_sigma,drift_min,dpdt_ms_yr,dpdt_err_ms_yr,quad_d_bic,ttv_period_days,ttv_amp_min,ttv_amp_err_min,ttv_fap,ttv_d_bic,alias_risk,flags';
const rows = [head], count = { products: files.length, no_times: 0, too_few: 0, analysed: 0, periodogram: 0, flags: {} }, cands = [], t0 = Date.now();
for (const f of files) {
  let p; try { p = JSON.parse(readFileSync(join(dirIn, f), 'utf8')); } catch (e) { console.error(`${f}: ${e.message}`); continue; }
  const a = timingAnalysis(p, { bootstrap: boot });
  if (a.status === 'no times') { count.no_times++; continue; }
  if (a.status === 'too few') count.too_few++; else count.analysed++;
  if (a.periodic) count.periodogram++;
  for (const fl of a.flags) count.flags[fl] = (count.flags[fl] || 0) + 1;
  const e = a.ephemeris, c = a.catalogue, qd = a.quadratic, pr = a.periodic, toi = /^TOI-\d+\.\d+$/.test(p.planet);
  const rec = { format: 'esl-survey-timing', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: p.host ?? null, tic: p.tic ?? null, candidate_of_tess: toi, product: { built: p.built, version: p.version }, ...a };
  writeFileSync(join(dirOut, 'timing', f), JSON.stringify(rec));
  rows.push([s(p.planet), s(p.host), p.tic ?? '', toi ? 1 : 0, a.n, a.n_all, a.sectors, q(a.span_days), q(e && e.t0), q(e && e.t0_err), q(e && e.per), q(e && e.per_err), q(e && e.chi2r), q(e && e.p_chi2), q(a.rms_min), q(a.median_err_min),
    q(c && c.per), q(c && c.d_per_sigma), q(c && c.drift_min), q(qd && qd.dPdt_ms_yr), q(qd && qd.err_ms_yr), q(qd && qd.d_bic), q(pr && pr.period_days), q(pr && pr.amp_min), q(pr && pr.amp_err_min), q(pr && pr.fap), q(pr && pr.d_bic), pr ? (pr.alias_risk ? 1 : 0) : '', s(a.flags.join('; '))].join(','));
  if (a.candidate) cands.push({ planet: p.planet, host: p.host, toi, n: a.n, sectors: a.sectors, flags: a.flags, chi2r: e.chi2r, rms_min: a.rms_min, median_err_min: a.median_err_min, dpdt_ms_yr: qd && qd.dPdt_ms_yr, dpdt_sigma: qd && qd.sigma, ttv_period_days: pr && pr.period_days, ttv_amp_min: pr && pr.amp_min, ttv_fap: pr && pr.fap, alias_risk: pr ? pr.alias_risk : null });
}
writeFileSync(join(dirOut, 'timing.csv'), rows.join('\n') + '\n');
cands.sort((a, b) => b.flags.length - a.flags.length || (b.chi2r || 0) - (a.chi2r || 0));
writeFileSync(join(dirOut, 'timing_summary.json'), JSON.stringify({ format: 'esl-survey-timing-summary', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), limits: SURVEY_LIMITS, bootstrap: boot, count, candidates: cands }, null, 1));
console.log(JSON.stringify(count), `; ${cands.length} candidates; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
