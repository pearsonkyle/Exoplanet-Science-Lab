// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What is left in a star's TESS light curve once the transits of its known planets are taken out at the times the
// timing survey measured them (not at a linear ephemeris: a planet with timing variations would leave its ingress
// and egress behind). Step by step: each known planet's mean transit is subtracted, the periodogram taken, its
// strongest dip fitted and subtracted, the periodogram taken again. The strongest dips are refined and vetted, with
// their depth in each season, and the depth a planet would need to be found at a few periods.
//
//   node tools/survey/residual.mjs --tic 115524421 [--pmin 0.5] [--pmax N: default the longest period the data test] [--peaks 12] [--iterations 1] [--no-network]
//                                  [--flag-snr 4] [--mask] [--no-null] [--look-at 2.38,5.1] [--out file.json]
//                                  [--mission kepler|k2 --lc <folder of its light curves> --products <folder of its timing products>]
//                                  [--mission kepler,tess --lc a,b --products a,b --survey a,b: the missions searched as one light curve]
//
// The null test (on unless --no-null; doubles the time) runs the same search on the light curve upside down. What it
// finds is the star's noise: a dip is listed only when it stands above that (listedDips in src/core/survey.js).
//
// The light curves are kept in data-src/tess/lc/<tic>/ (as tools/tess/search_tess.mjs --keep). A peak listed here is
// not a detection: the search's threshold is SNR 7.1 with SDE 7. Dips from SNR 4 with two transits are flagged as
// candidates to look at; noise alone gives such dips among thousands of trial periods.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStar } from './starlc.mjs';
import { residualSearch, listedDips } from '../../src/core/searchapi.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const tic = arg('--tic'); if (!tic) { console.error('--tic N'); process.exit(2); }
// the light curves (data-src/tess/lc/<tic>/, fetched from MAST when not there) and the known planets with the times the
// timing survey measured (data-src/tess/out/<planet>.json): loadStar; the masking, the spectrum, the peaks and the limits
// are residualSearch's (src/core/searchapi.js)
// several missions at once (comma lists of the same length: --mission kepler,tess --lc a,b --products a,b --survey a,b):
// one light curve of all their parts (absolute BJD_TDB), each planet subtracted at the times every mission measured
const list = (k) => (arg(k) ? arg(k).split(',') : []), mis = list('--mission').length ? list('--mission') : ['tess'];
const L0 = await Promise.all(mis.map((m, i) => loadStar(tic, { survey: list('--survey')[i] || null, mission: m, products: list('--products')[i] || undefined, lc: list('--lc')[i] || process.env.ESL_LC_DIR || null })));
const { K, rho, rhoKnown } = L0[0], parts = L0.flatMap((x) => x.parts).sort((a, b) => a.t[0] - b.t[0]), skipped = L0.flatMap((x) => x.skipped);
const known = L0[0].known.map((k, j) => { const all = L0.map((x) => x.known[j]), times = [...new Set(all.flatMap((x) => x.times || []))].sort((a, b) => a - b), from = [...new Set(all.map((x) => x.times_from).filter(Boolean))];
  return { ...(all.find((x) => x.times_from) || k), times, ...(from.length ? { times_from: from.join(', ') } : {}) }; });
for (const m of skipped) console.log(m);
const pmin = +arg('--pmin', 0.5), pmax = arg('--pmax') ? +arg('--pmax') : undefined;
const X = residualSearch({ parts }, known, { pmin, pmax, rho, rho_known: rhoKnown, peaks: +arg('--peaks', 8), iterations: +arg('--iterations', 1), null_test: !process.argv.includes('--no-null'), look_at: arg('--look-at') ? arg('--look-at').split(',').map(Number) : undefined, classifier: process.argv.includes('--no-network') ? null : { alias: new Uint8Array(readFileSync(join(REPO, 'public/ml/alias.eslm'))), event: new Uint8Array(readFileSync(join(REPO, 'public/ml/event.eslm'))) }, flag_snr: +arg('--flag-snr', 4), remove: process.argv.includes('--mask') ? 'mask' : 'subtract' }), { masked, peaks: out, limits } = X;
console.log(`${K.host} (TIC ${tic}, ρ★ ${rho.toFixed(2)}, ${mis.join(' + ')}): ${parts.length} parts, ${X.points} points over ${X.span.toFixed(0)} d, white noise ${(X.white * 1e6).toFixed(0)} ppm`);
for (const m of masked) console.log(`  ${m.name} (P ${m.period} d) ${m.removed}: ${m.transits} transits (${m.points} points), ${m.measured_times} at their measured times (largest departure ${m.largest_departure_min} min)${m.removed === 'subtracted' ? `; mean transit ${(m.depth * 1e6).toFixed(0)} ppm deep, scatter in the windows after ${(m.rms_in * 1e6).toFixed(0)} ppm against ${(m.rms_out * 1e6).toFixed(0)} ppm outside` : ''}`);
console.log(`  noise floor of the periodogram: SNR ${X.floor_snr.toFixed(1)} (median over the trial periods)`);
for (const it of X.iterations) console.log(`  step ${it.step} (${it.label}): strongest peak P ${it.top ? it.top.per.toFixed(4) : '-'} d, SNR ${it.top ? it.top.snr.toFixed(1) : '-'}`);
console.log(`spectrum: ${X.trial_periods} periods (${X.mode}); the strongest dips left (threshold of the search: SNR 7.1 and SDE 7; flagged as candidates from SNR ${X.threshold.flag_snr}):`);
for (const p of out) console.log(`  P ${p.per.toFixed(5)} d  depth ${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)} ppm  D ${(p.dur * 24).toFixed(2)} h  SNR ${p.snr.toFixed(1)} (robust ${p.snr_robust.toFixed(1)})  SDE ${p.sde.toFixed(1)}  ${p.transits} transits  odd/even ${p.odd_even_sigma == null ? '-' : p.odd_even_sigma.toFixed(1)}σ  seasons ${p.seasons.map((s) => (s.depth / s.err).toFixed(1)).join(' ')}σ${p.near_ratio ? `  [${p.near_ratio}]` : ''}${p.flag ? `  ${p.flag}${p.repeats ? ', repeats' : ''}` : ''}${p.ml ? `  network: period read as ${p.ml.alias ? `${p.ml.alias.true_period} (${p.ml.alias.p})` : '-'}, transit score ${p.ml.median_score}${p.ml.scorable ? '' : ' (single transits in the noise)'}` : ''}${p.step > 1 ? `  (step ${p.step})` : ''}`);
if (X.null) { const L = listedDips(X); console.log(`null test (the light curve upside down): strongest dip SNR ${X.null.grid ?? '-'} on the grid, ${X.null.pairs ?? '-'} from pairs of events; listed (isolated and above the null): ${L.listed.map((p) => `${p.per.toFixed(3)} d`).join(', ') || 'none'}; isolated but no stronger than the null: ${L.matched.map((p) => `${p.per.toFixed(3)} d (SNR ${p.clean.snr}, ${p.null_excess} above)`).join(', ') || 'none'}`); }
console.log('a transit would be found (7.1σ) if deeper than: ' + limits.map((l) => `${(l.depth_7_1 * 1e6).toFixed(0)} ppm at ${l.per} d`).join(', '));
const rec = { format: 'esl-survey-residual', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: K.host, tic: +tic, rho, rho_known: rhoKnown, missions: mis, sectors: parts.map((p) => p.sector), parts: parts.map((p) => p.name.split(' ')[0]), points: X.points, span: X.span, white: X.white, masked, pmin, pmax: X.pmax, peaks: out, limits, spectrum: X.spectrum, iterations: X.iterations, threshold: X.threshold, trial_periods: X.trial_periods, floor_snr: X.floor_snr, ...(X.null ? { null: X.null } : {}) };
const outF = arg('--out', join(REPO, 'data-src/survey/residual', `${tic}.json`)); mkdirSync(join(outF, '..'), { recursive: true }); writeFileSync(outF, JSON.stringify(rec)); console.log('wrote', outF);
