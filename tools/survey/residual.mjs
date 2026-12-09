// What is left in a star's TESS light curve once the transits of its known planets are taken out at the times the
// timing survey measured them (not at a linear ephemeris: a planet with timing variations would leave its ingress
// and egress behind). Step by step: each known planet's mean transit is subtracted, the periodogram taken, its
// strongest dip fitted and subtracted, the periodogram taken again. The strongest dips are refined and vetted, with
// their depth in each season, and the depth a planet would need to be found at a few periods.
//
//   node tools/survey/residual.mjs --tic 115524421 [--pmin 0.5] [--pmax N: default the longest period the data test] [--peaks 12] [--iterations 1] [--no-network]
//                                  [--flag-snr 4] [--mask] [--out file.json]
//
// The light curves are kept in data-src/tess/lc/<tic>/ (as tools/tess/search_tess.mjs --keep). A peak listed here is
// not a detection: the search's threshold is SNR 7.1 with SDE 7. Dips from SNR 4 with two transits are flagged as
// candidates to look at; noise alone gives such dips among thousands of trial periods.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostLightCurves, downloadLightCurve } from '../tess/mast.mjs';
import { partFromLcFits } from '../../src/photometry/prep.js';
import { knownTransits, residualSearch } from '../../src/core/searchapi.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const tic = arg('--tic'); if (!tic) { console.error('--tic N'); process.exit(2); }
const tables = { nea: JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), toi: JSON.parse(readFileSync(join(REPO, 'public/catalog-table/toi.json'), 'utf8')) };
const K = knownTransits(tables, { tic }), rho = K.rho || 1;
const dir = join(REPO, 'data-src/tess/lc', tic), listF = join(dir, 'list.json'); mkdirSync(dir, { recursive: true });
const lcs = existsSync(listF) ? JSON.parse(readFileSync(listF, 'utf8')) : await hostLightCurves(tic); writeFileSync(listF, JSON.stringify(lcs));
const parts = [];
for (const p of lcs) { const f = join(dir, p.name), buf = existsSync(f) ? readFileSync(f) : await downloadLightCurve(p); if (!existsSync(f)) writeFileSync(f, buf); try { const part = await partFromLcFits(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), `S${p.sector} ${p.author}`, { quality: 'default' }); part.sector = p.sector; parts.push(part); } catch (e) { console.log(`sector ${p.sector} left out: ${e.message}`); } }
const pmin = +arg('--pmin', 0.5), pmax = arg('--pmax') ? +arg('--pmax') : undefined;

// the known planets with the times the timing survey measured (data-src/tess/out/<planet>.json), where there are any;
// the masking, the spectrum, the peaks and the limits are residualSearch's (src/core/searchapi.js)
const dirP = join(REPO, 'data-src/tess/out');
const known = K.known.map((k) => { const f = join(dirP, k.name.replace(/[^A-Za-z0-9+-]+/g, '_') + '.json'), prod = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; return { ...k, times: prod ? prod.times.map((x) => x.bjd_tdb) : [] }; });
const X = residualSearch({ parts }, known, { pmin, pmax, rho, peaks: +arg('--peaks', 8), iterations: +arg('--iterations', 1), classifier: process.argv.includes('--no-network') ? null : { alias: new Uint8Array(readFileSync(join(REPO, 'public/ml/alias.eslm'))), event: new Uint8Array(readFileSync(join(REPO, 'public/ml/event.eslm'))) }, flag_snr: +arg('--flag-snr', 4), remove: process.argv.includes('--mask') ? 'mask' : 'subtract' }), { masked, peaks: out, limits } = X;
console.log(`${K.host} (TIC ${tic}, ρ★ ${rho.toFixed(2)}): ${parts.length} sectors, ${X.points} points over ${X.span.toFixed(0)} d, white noise ${(X.white * 1e6).toFixed(0)} ppm`);
for (const m of masked) console.log(`  ${m.name} (P ${m.period} d) ${m.removed}: ${m.transits} transits (${m.points} points), ${m.measured_times} at their measured times (largest departure ${m.largest_departure_min} min)${m.removed === 'subtracted' ? `; mean transit ${(m.depth * 1e6).toFixed(0)} ppm deep, scatter in the windows after ${(m.rms_in * 1e6).toFixed(0)} ppm against ${(m.rms_out * 1e6).toFixed(0)} ppm outside` : ''}`);
console.log(`  noise floor of the periodogram: SNR ${X.floor_snr.toFixed(1)} (median over the trial periods)`);
for (const it of X.iterations) console.log(`  step ${it.step} (${it.label}): strongest peak P ${it.top ? it.top.per.toFixed(4) : '-'} d, SNR ${it.top ? it.top.snr.toFixed(1) : '-'}`);
console.log(`spectrum: ${X.trial_periods} periods (${X.mode}); the strongest dips left (threshold of the search: SNR 7.1 and SDE 7; flagged as candidates from SNR ${X.threshold.flag_snr}):`);
for (const p of out) console.log(`  P ${p.per.toFixed(5)} d  depth ${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)} ppm  D ${(p.dur * 24).toFixed(2)} h  SNR ${p.snr.toFixed(1)} (robust ${p.snr_robust.toFixed(1)})  SDE ${p.sde.toFixed(1)}  ${p.transits} transits  odd/even ${p.odd_even_sigma == null ? '-' : p.odd_even_sigma.toFixed(1)}σ  seasons ${p.seasons.map((s) => (s.depth / s.err).toFixed(1)).join(' ')}σ${p.near_ratio ? `  [${p.near_ratio}]` : ''}${p.flag ? `  ${p.flag}${p.repeats ? ', repeats' : ''}` : ''}${p.ml ? `  network: period read as ${p.ml.alias ? `${p.ml.alias.true_period} (${p.ml.alias.p})` : '-'}, transit score ${p.ml.median_score}${p.ml.scorable ? '' : ' (single transits in the noise)'}` : ''}${p.step > 1 ? `  (step ${p.step})` : ''}`);
console.log('a transit would be found (7.1σ) if deeper than: ' + limits.map((l) => `${(l.depth_7_1 * 1e6).toFixed(0)} ppm at ${l.per} d`).join(', '));
const rec = { format: 'esl-survey-residual', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: K.host, tic: +tic, rho, sectors: parts.map((p) => p.sector), points: X.points, span: X.span, white: X.white, masked, pmin, pmax: X.pmax, peaks: out, limits, spectrum: X.spectrum, iterations: X.iterations, threshold: X.threshold, trial_periods: X.trial_periods, floor_snr: X.floor_snr };
const outF = arg('--out', join(REPO, 'data-src/survey/residual', `${tic}.json`)); mkdirSync(join(outF, '..'), { recursive: true }); writeFileSync(outF, JSON.stringify(rec)); console.log('wrote', outF);
