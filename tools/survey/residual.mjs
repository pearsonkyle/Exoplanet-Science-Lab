// What is left in a star's TESS light curve once the transits of its known planets are taken out at the times the
// timing survey measured them (not at a linear ephemeris: a planet with timing variations would leave its ingress
// and egress behind): the strongest periodic dips, each refined and vetted, with its depth in each season, and the
// depth a planet would need to be found at 7.1σ at a few periods.
//
//   node tools/survey/residual.mjs --tic 115524421 [--pmin 0.5] [--pmax 30] [--peaks 12] [--out file.json]
//
// The light curves are kept in data-src/tess/lc/<tic>/ (as tools/tess/search_tess.mjs --keep). A peak listed here is
// not a detection: the search's threshold is SNR 7.1 with SDE 7, and what is below it is shown so it can be judged.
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
const pmin = +arg('--pmin', 0.5), pmax = +arg('--pmax', 30);

// the known planets with the times the timing survey measured (data-src/tess/out/<planet>.json), where there are any;
// the masking, the spectrum, the peaks and the limits are residualSearch's (src/core/searchapi.js)
const dirP = join(REPO, 'data-src/tess/out');
const known = K.known.map((k) => { const f = join(dirP, k.name.replace(/[^A-Za-z0-9+-]+/g, '_') + '.json'), prod = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; return { ...k, times: prod ? prod.times.map((x) => x.bjd_tdb) : [] }; });
const X = residualSearch({ parts }, known, { pmin, pmax, rho, peaks: +arg('--peaks', 8) }), { masked, peaks: out, limits } = X;
console.log(`${K.host} (TIC ${tic}, ρ★ ${rho.toFixed(2)}): ${parts.length} sectors, ${X.points} points over ${X.span.toFixed(0)} d, white noise ${(X.white * 1e6).toFixed(0)} ppm`);
for (const m of masked) console.log(`  ${m.name} (P ${m.period} d) taken out: ${m.points} points, ${m.measured_times} transits at their measured times (largest departure ${m.largest_departure_min} min)`);
console.log(`spectrum: ${X.trial_periods} periods (${X.mode}); the strongest dips left (threshold of the search: SNR 7.1 and SDE 7):`);
for (const p of out) console.log(`  P ${p.per.toFixed(5)} d  depth ${(p.depth * 1e6).toFixed(0)} ± ${(p.err * 1e6).toFixed(0)} ppm  D ${(p.dur * 24).toFixed(2)} h  SNR ${p.snr.toFixed(1)} (robust ${p.snr_robust.toFixed(1)})  SDE ${p.sde.toFixed(1)}  ${p.transits} transits  odd/even ${p.odd_even_sigma == null ? '-' : p.odd_even_sigma.toFixed(1)}σ  seasons ${p.seasons.map((s) => (s.depth / s.err).toFixed(1)).join(' ')}σ${p.near_ratio ? `  [${p.near_ratio}]` : ''}`);
console.log('a transit would be found (7.1σ) if deeper than: ' + limits.map((l) => `${(l.depth_7_1 * 1e6).toFixed(0)} ppm at ${l.per} d`).join(', '));
const rec = { format: 'esl-survey-residual', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: K.host, tic: +tic, rho, sectors: parts.map((p) => p.sector), points: X.points, span: X.span, white: X.white, masked, pmin, pmax, peaks: out, limits, spectrum: X.spectrum };
const outF = arg('--out', join(REPO, 'data-src/survey/residual', `${tic}.json`)); mkdirSync(join(outF, '..'), { recursive: true }); writeFileSync(outF, JSON.stringify(rec)); console.log('wrote', outF);
