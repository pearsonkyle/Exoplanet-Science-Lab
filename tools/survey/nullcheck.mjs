// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// How much of what the residual search lists is noise? Two experiments on the light curves kept in
// data-src/tess/lc/ (tools/survey/residual.mjs keeps them), both with the search exactly as the survey runs it:
//
//   node tools/survey/nullcheck.mjs --stars [--tics a,b] [--max-sectors 16] [--threads 7]
//     every star with three sectors or more: the residual search as observed and on the light curve upside down
//     (residualSearch's null_test). No planet dims an inverted light curve, so its dips are the star's noise. Per star:
//     the strongest dip of each (on the period grid, and among the trains through pairs of single events), the dips
//     listed without and with the null (listedDips), and the event network's scores of real and null dips.
//   node tools/survey/nullcheck.mjs --inject --tic 115524421 [--per 95] [--depths 1000,1500,2000,2500,3000,4000] [--phases 6]
//     planets with exactly two transits in the data injected at that period (clear of the known planets' transits);
//     is the dip listed (isolated and NULL_EXCESS above the star's null)?
//
// Writes tools/survey/nullcheck.json (--out). Nothing is fetched. (docs/guide/validation.md quotes a first run made
// before the last changes to the subtraction; the file is not in the repository until it has been run again.)
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadStar, REPO } from './starlc.mjs';
import { residualSearch, listedDips, SET_ASIDE } from '../../src/core/searchapi.js';
import { aRstar, centralDuration } from '../../src/core/transitsearch.js';
import { makeTransit } from '../../src/core/transit.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k), r2 = (v) => (v == null ? null : +v.toFixed(2));
const SELF = fileURLToPath(import.meta.url), outF = arg('--out', join(REPO, 'tools/survey/nullcheck.json')), threads = +arg('--threads', 7);
const nets = () => ({ alias: new Uint8Array(readFileSync(join(REPO, 'public/ml/alias.eslm'))), event: new Uint8Array(readFileSync(join(REPO, 'public/ml/event.eslm'))) });
const searched = (p) => !SET_ASIDE.includes(p.flag) && !p.same_events_as;
const pool = async (jobs, run) => { const out = new Array(jobs.length); let k = 0; await Promise.all(Array.from({ length: Math.min(threads, jobs.length) }, async () => { while (k < jobs.length) { const i = k++; out[i] = await run(jobs[i]); } })); return out; };
const child = (args) => new Promise((res) => execFile(process.execPath, [SELF, ...args], { maxBuffer: 1 << 26 }, (err, so) => { try { res(JSON.parse(so.trim().split('\n').pop())); } catch { res({ error: String(err || so).slice(0, 200) }); } }));

// ---- one star, as observed and inverted -----------------------------------------------------------------------------
async function oneStar(tic) {
  const S = await loadStar(tic, { fetch: false }); if (S.parts.length < 3) return { tic: +tic, error: 'under three sectors on disk' };
  const X = residualSearch({ parts: S.parts }, S.known, { rho: S.rho, rho_known: S.rhoKnown, peaks: 12, iterations: 1, null_test: true, classifier: nets() }), L = listedDips(X), L0 = listedDips({ ...X, null: null });
  const top = (pairs) => r2(X.peaks.filter((p) => searched(p) && !!p.from_pairs === pairs).reduce((a, p) => Math.max(a, p.clean.snr), 0)) || null, dip = (p) => ({ per: +p.per.toFixed(4), snr: p.clean.snr, transits: p.transits, flag: p.flag, isolation: p.isolation, null_excess: p.null_excess, ...(p.from_pairs ? { from_pairs: true } : {}) });
  return { tic: +tic, host: S.K.host, known: S.known.map((k) => k.name), sectors: S.parts.length, span: +X.span.toFixed(0), real: { grid: top(false), pairs: top(true) }, null: { grid: X.null.grid, pairs: X.null.pairs },
    isolated: L0.listed.length, listed: L.listed.map(dip), matched: L.matched.map(dip),
    scores: { real: X.peaks.filter(searched).map((p) => [p.from_pairs ? 1 : 0, p.ml ? p.ml.median_score : null]), null: X.null.dips.map((d) => [d.from_pairs ? 1 : 0, d.score ?? null]) } };
}
// ---- one injection ----------------------------------------------------------------------------------------------------
async function oneInjection(tic, per, depth, k, nPh, nul) {
  const S = await loadStar(tic, { fetch: false }), all = S.parts.flatMap((p) => Array.from(p.t)).sort((a, b) => a - b), D = centralDuration(per, S.rho);
  const at = (x) => { let lo = 0, hi = all.length; while (lo < hi) { const m = (lo + hi) >> 1; if (all[m] < x) lo = m + 1; else hi = m; } return lo > 0 && lo < all.length && Math.min(all[lo] - x, x - all[lo - 1]) < 0.02; };
  const inData = (x) => at(x) && at(x - 0.6) && at(x + 0.6), clear = (x) => S.known.every((q) => { const e = Math.round((x - q.t0) / q.period); return Math.abs(x - q.t0 - e * q.period) > 0.5; });
  const phases = []; for (let i = 0; i < 950; i++) { const t0 = all[0] + (i / 950) * per, tr = []; for (let x = t0; x < all[all.length - 1]; x += per) if (inData(x)) tr.push(x); if (tr.length === 2 && tr.every(clear)) phases.push(tr); }
  const tr = phases[Math.floor(((k + 0.5) / nPh) * phases.length)]; if (!tr) return { depth_ppm: depth, k, error: 'no phase with two transits' };
  const m = makeTransit({ rprs: Math.sqrt(depth * 1e-6), per, tmid: 0, ars: aRstar(per, S.rho), inc: 90, ecc: 0, omega: 90, ldLaw: 'quadratic', ld: [0.4, 0.2] });
  for (const p of S.parts) for (let i = 0; i < p.t.length; i++) for (const tc of tr) if (Math.abs(p.t[i] - tc) < 1) p.f[i] *= m(p.t[i] - tc);
  const X = residualSearch({ parts: S.parts }, S.known, { rho: S.rho, rho_known: S.rhoKnown, peaks: 12, iterations: 1, classifier: nets() }); X.null = nul;
  const hit = (p) => tr.every((tc) => { const e = Math.round((tc - p.t0) / p.per); return Math.abs(tc - p.t0 - e * p.per) < 0.5 * D; }), L = listedDips(X), f = X.peaks.filter(hit).sort((a, b) => b.clean.snr - a.clean.snr)[0];
  return { depth_ppm: depth, k, transits: tr.map((x) => +x.toFixed(2)), found: f ? { per: +f.per.toFixed(3), snr: f.clean.snr, isolation: f.isolation, score: f.ml ? f.ml.median_score : null } : null, listed: L.listed.some(hit), isolated_not_above_null: L.matched.some(hit) };
}

if (has('--one')) { console.log(JSON.stringify(await oneStar(arg('--one')))); process.exit(0); }
if (has('--one-injection')) { const [tic, per, depth, k, nPh, g, p] = arg('--one-injection').split(','); console.log(JSON.stringify(await oneInjection(tic, +per, +depth, +k, +nPh, { grid: +g || null, pairs: +p || null }))); process.exit(0); }
const prev = existsSync(outF) ? JSON.parse(readFileSync(outF, 'utf8')) : {}, built = new Date().toISOString().slice(0, 10);
if (has('--stars')) {
  const dir = join(REPO, 'data-src/tess/lc'), maxS = +arg('--max-sectors', 16), n = (d) => { try { return readdirSync(join(dir, d)).filter((f) => f.endsWith('.fits')).length; } catch { return 0; } };
  const tics = (arg('--tics') ? arg('--tics').split(',') : readdirSync(dir).filter((d) => /^\d+$/.test(d))).filter((d) => n(d) >= 3 && n(d) <= maxS).sort((a, b) => a - b);
  const rows = (await pool(tics, (t) => child(['--one', t]))).filter((x) => !x.error), diff = (k) => rows.map((x) => (x.real[k] != null && x.null[k] != null ? r2(x.real[k] - x.null[k]) : null)).filter((v) => v != null);
  const sc = (which, pairs) => { const v = rows.flatMap((x) => x.scores[which].filter((q) => q[0] === pairs && q[1] != null).map((q) => q[1])).sort((a, b) => a - b); return v.length ? { dips: v.length, median: v[v.length >> 1], at_least_0_9: v.filter((q) => q >= 0.9).length } : null; };
  const side = (k) => { const d = diff(k); return { stars: d.length, real_2_above_null: d.filter((v) => v >= 2).length, null_2_above_real: d.filter((v) => v <= -2).length, within_1: d.filter((v) => Math.abs(v) < 1).length, differences: d.sort((a, b) => a - b) }; };
  const stars = { built, stars: rows.length, isolated_without_null: rows.reduce((a, x) => a + x.isolated, 0), stars_with_isolated: rows.filter((x) => x.isolated).length, listed_with_null: rows.reduce((a, x) => a + x.listed.length, 0), stars_with_listed: rows.filter((x) => x.listed.length).length,
    strongest_real_minus_null: { grid: side('grid'), pairs: side('pairs') }, event_network_median_score: { pairs: { real: sc('real', 1), null: sc('null', 1) }, grid: { real: sc('real', 0), null: sc('null', 0) } }, rows: rows.map(({ scores, ...x }) => x) };
  writeFileSync(outF, JSON.stringify({ ...prev, format: 'esl-survey-nullcheck', stars }, null, 1));
  for (const x of rows) console.log(`${String(x.tic).padEnd(10)} ${x.host.padEnd(14)} real ${x.real.grid ?? '-'} / ${x.real.pairs ?? '-'}   null ${x.null.grid ?? '-'} / ${x.null.pairs ?? '-'}   isolated ${x.isolated}, listed ${x.listed.map((p) => `${p.per} d (SNR ${p.snr})`).join(', ') || 'none'}`);
  console.log(`${rows.length} stars: ${stars.isolated_without_null} isolated dips on ${stars.stars_with_isolated} stars; ${stars.listed_with_null} on ${stars.stars_with_listed} stand 2 above the null as well`);
}
if (has('--inject')) {
  const tic = arg('--tic'), per = +arg('--per', 95), depths = arg('--depths', '1000,1500,2000,2500,3000,4000').split(',').map(Number), nPh = +arg('--phases', 6);
  const S = await loadStar(tic, { fetch: false }), N = residualSearch({ parts: S.parts }, S.known, { rho: S.rho, rho_known: S.rhoKnown, peaks: 12, iterations: 1, invert: true }), ok = N.peaks.filter((p) => !SET_ASIDE.includes(p.flag)), top = (pairs) => r2(ok.filter((p) => !!p.from_pairs === pairs).reduce((a, p) => Math.max(a, p.snr), 0)) || null, nul = { grid: top(false), pairs: top(true) };
  const jobs = depths.flatMap((d) => Array.from({ length: nPh }, (_, k) => [tic, per, d, k, nPh, nul.grid ?? 0, nul.pairs ?? 0].join(','))), runs = await pool(jobs, (j) => child(['--one-injection', j]));
  const by = depths.map((d) => { const q = runs.filter((x) => x.depth_ppm === d && !x.error); return { depth_ppm: d, injected: q.length, listed: q.filter((x) => x.listed).length, isolated_not_above_null: q.filter((x) => x.isolated_not_above_null).length, snr: q.filter((x) => x.listed).map((x) => x.found.snr) }; });
  writeFileSync(outF, JSON.stringify({ ...prev, format: 'esl-survey-nullcheck', injections: { ...(prev.injections || {}), [`${tic}@${per}`]: { built, tic: +tic, host: S.K.host, period: per, transits: 2, null: nul, by_depth: by, runs } } }, null, 1));
  console.log(`${S.K.host}: two transits at ${per} d; the null's strongest dip ${nul.grid ?? '-'} (grid), ${nul.pairs ?? '-'} (pairs)`); for (const b of by) console.log(`  ${b.depth_ppm} ppm: listed ${b.listed} of ${b.injected}${b.isolated_not_above_null ? ` (${b.isolated_not_above_null} isolated, not above the null)` : ''}`);
}
if (!has('--stars') && !has('--inject')) console.error('--stars or --inject --tic N');
