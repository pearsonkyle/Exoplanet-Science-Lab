// The survey's global fits: every transit window of a planet's TESS product in one model, sampled, so Rp/R★, the
// inclination, the ephemeris and what follows from them (a/R★, b, T14, depth) have uncertainties (src/core/surveyfit.js).
//
//   node tools/survey/fit.mjs --only "WASP-12 b,TOI-270 c" | --all [--planets-only] [--min-times 3] [--shard k/n] [--limit N] [--threads 8] [--redo]
//     [--no-individual] [--window-seconds 120]
//
// The star: its radius from the survey's SED fit (data-src/survey/stars/<tic>.json, when its magnitudes were the
// star's, no neighbour or poor astrometry suggests a blend and the scatter about the model is under 0.05 mag; a floor
// of 3% on the error) else the catalogue's; its mass from the catalogue (the TOI
// table has none: from log g and the radius, 15%). The ephemeris prior: the timing stage's (data-src/survey/timing/).
// A planet the timing stage flagged has its measured O-C taken out of the windows first (`shifted`), so the shape is
// not smeared. Then each window is fitted on its own (windowFits: `individual`, the median and scatter of the
// single-transit fits, every parameter but the times). Writes data-src/survey/fit/<planet>.json and data-src/survey/fit.csv. Resumable; one planet per thread.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { globalFit, windowFits } from '../../src/core/surveyfit.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const dirIn = 'data-src/tess/out', out = arg('--out', 'data-src/survey'), dirF = join(out, 'fit');
const cell = (x) => (Array.isArray(x) ? x[0] : x), err = (x) => (Array.isArray(x) && x[1] > 0 ? 0.5 * (Math.abs(x[1]) + Math.abs(x[2] ?? x[1])) : null), pos = (v) => (typeof v === 'number' && v > 0 ? v : null);

if (!isMainThread) {
  parentPort.on('message', ({ file, star, how }) => {
    try {
      const p = JSON.parse(readFileSync(join(dirIn, file), 'utf8')); let eph = null, shifts = null, flags = [];
      try { const t = JSON.parse(readFileSync(join(out, 'timing', file), 'utf8')); if (t.ephemeris) { eph = { t0: t.ephemeris.t0, per: t.ephemeris.per, t0_err: t.ephemeris.t0_err, per_err: t.ephemeris.per_err }; flags = t.flags || []; if (t.candidate && t.oc) shifts = new Map(t.oc.map((x) => [x.product_epoch ?? x.epoch, x.oc_min / 1440])); } } catch { /* no timing analysis: the product's ephemeris */ }
      const r = globalFit(p, star, { ephemeris: eph, shifts, maxSeconds: workerData.maxSeconds });
      // each window on its own as well (all parameters but the times; P held at the global fit's)
      if (r.status === 'ok' && !workerData.noIndividual) {
        const W = windowFits(p, star, { ephemeris: { per: r.parameters.per.median, per_err: 0.5 * (r.parameters.per.hi - r.parameters.per.lo) }, shifts, maxSeconds: workerData.windowSeconds, ecc: r.ecc, omega: r.omega });
        const q = (v) => (Number.isFinite(v) ? +v.toPrecision(7) : null);
        r.individual = { status: W.status, n: W.n, parameters: W.parameters && Object.fromEntries(Object.entries(W.parameters).map(([k, v]) => [k, { median: q(v.median), scatter: q(v.scatter), err: q(v.err), single_err: q(v.single_err), n: v.n }])), windows: W.windows, failed: W.failed };
      }
      const rec = { format: 'esl-survey-fit', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: p.planet, host: p.host, tic: p.tic, star: { ...star, from: how }, ephemeris_prior: eph ? 'timing stage' : 'catalogue', timing_flags: flags, ...r };
      if (r.status === 'ok') for (const v of Object.values(rec.parameters)) for (const k of Object.keys(v)) v[k] = +v[k].toPrecision(12);
      writeFileSync(join(dirF, file), JSON.stringify(rec)); parentPort.postMessage({ file, rec: { ...rec, parameters: rec.parameters } });
    } catch (e) { parentPort.postMessage({ file, error: e.message }); }
  });
} else {
  mkdirSync(dirF, { recursive: true });
  // the stars' masses and radii: the archive's default set by TIC, then the TOI table
  const cat = new Map();
  { const t = JSON.parse(readFileSync('public/catalog-table/nea.json', 'utf8')), C = t.columns.map((c) => c[0]), g = (r, k) => r[C.indexOf(k)];
    for (const r of t.rows) { const tic = (String(cell(g(r, 'tic_id')) || '').match(/\d+/) || [])[0]; if (!tic || cat.has(tic)) continue; const M = pos(cell(g(r, 'st_mass'))), R = pos(cell(g(r, 'st_rad'))); cat.set(tic, { M, sM: M ? err(g(r, 'st_mass')) || 0.1 * M : null, R, sR: R ? err(g(r, 'st_rad')) || 0.05 * R : null, how: 'archive' }); } }
  { const t = JSON.parse(readFileSync('public/catalog-table/toi.json', 'utf8')), C = t.columns.map((c) => c[0]), g = (r, k) => r[C.indexOf(k)];
    for (const r of t.rows) { const tic = String(cell(g(r, 'tid'))); if (cat.has(tic) && cat.get(tic).M) continue; const R = pos(cell(g(r, 'st_rad'))), lg = pos(cell(g(r, 'st_logg'))), M = R && lg ? 10 ** (lg - 4.438) * R * R : null; if (R && M) cat.set(tic, { M, sM: 0.15 * M, R, sR: err(g(r, 'st_rad')) || 0.05 * R, how: 'TOI table (mass from log g and R)' }); } }
  const starOf = (tic) => {
    const c = cat.get(String(tic)); if (!c || !c.M) return null; let R = c.R, sR = c.sR, how = c.how;
    // the SED radius only when the star is not a blend (a neighbour in the 2MASS and WISE beams, a poor astrometric fit), not saturated, and the models fit
    try { const s = JSON.parse(readFileSync(join(out, 'stars', `${tic}.json`), 'utf8')), r = s.parameters && s.parameters.rstar; if (s.status === 'ok' && s.check.ok !== false && r && s.parameters.scatter_mag.median < 0.05 && !(s.notes || []).some((n) => /within 6"|RUWE|saturation/.test(n))) { R = r.median; sR = Math.hypot(0.5 * (r.hi - r.lo), 0.03 * R); how = `radius from the survey's SED fit, mass: ${c.how}`; } } catch { /* no SED fit */ }
    return R ? { star: { mstar: [+c.M.toPrecision(5), +c.sM.toPrecision(3)], rstar: [+R.toPrecision(5), +sR.toPrecision(3)] }, how } : null;
  };
  const only = arg('--only') ? new Set(arg('--only').split(',').map((s) => s.trim().replace(/[^A-Za-z0-9+-]+/g, '_') + '.json')) : null, minTimes = +arg('--min-times', 3);
  let files = readdirSync(dirIn).filter((f) => f.endsWith('.json') && (only ? only.has(f) : true)).sort();
  if (!only) {
    if (!has('--all')) { console.error('give --only "planet, ..." or --all'); process.exit(2); }
    const n = new Map(); for (const l of readFileSync(join(out, 'timing.csv'), 'utf8').split('\n').slice(1)) { const m = l.match(/^"([^"]*)","[^"]*",\d+,(\d),(\d+)/); if (m) n.set(m[1].replace(/[^A-Za-z0-9+-]+/g, '_') + '.json', { toi: m[2] === '1', n: +m[3] }); }
    files = files.filter((f) => n.has(f) && n.get(f).n >= minTimes && !(has('--planets-only') && n.get(f).toi));
    if (arg('--shard')) { const [k, m] = arg('--shard').split('/').map(Number); files = files.filter((_, i) => i % m === k - 1); }
    if (arg('--limit')) files = files.slice(0, +arg('--limit'));
  }
  const todo = files.filter((f) => has('--redo') || !existsSync(join(dirF, f))), nT = Math.min(todo.length, +arg('--threads', Math.max(1, availableParallelism() - 2))), t0 = Date.now(); let k = 0, done = 0, failed = 0;
  const collate = () => {
    const q = (v, p = 9) => (v == null || !Number.isFinite(v) ? '' : String(+v.toPrecision(p))), sq = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`, keys = ['rprs', 'inc', 'b', 'ars', 't14_h', 'depth_ppm', 'ld0', 'ld1', 'mstar', 'rstar', 'rho_star'];
    const rows = ['planet,host,tic,status,windows,points,converged,shifted,chi2,t0_bjd_tdb,t0_lo,t0_hi,period_days,period_lo,period_hi,' + keys.map((x) => `${x},${x}_lo,${x}_hi`).join(',') + ',star_from,warnings'];
    for (const f of readdirSync(dirF).filter((x) => x.endsWith('.json')).sort()) { const j = JSON.parse(readFileSync(join(dirF, f), 'utf8')), p = j.parameters || {}, three = (x, n) => (x ? [q(x.median, n), q(x.lo, n), q(x.hi, n)] : ['', '', '']);
      rows.push([sq(j.planet), sq(j.host), j.tic ?? '', j.status, j.windows ?? '', j.points ?? '', j.converged ? 1 : 0, j.shifted ? 1 : 0, q(j.chi2, 7), ...three(p.t0, 13), ...three(p.per, 11), ...keys.flatMap((x) => three(p[x], 6)), sq(j.star?.from), sq((j.warnings || []).join(' | '))].join(',')); }
    writeFileSync(join(out, 'fit.csv'), rows.join('\n') + '\n'); return rows.length - 1;
  };
  if (!todo.length) { console.log(`nothing to fit; ${collate()} fits in the table`); process.exit(0); }
  await new Promise((resolve) => {
    let live = nT;
    const next = (w) => {
      while (k < todo.length) { const file = todo[k++], p = JSON.parse(readFileSync(join(dirIn, file), 'utf8').replace(/,"windows":[\s\S]*$/, '}')), s = starOf(p.tic);
        if (!s) { failed++; writeFileSync(join(dirF, file), JSON.stringify({ format: 'esl-survey-fit', version: SURVEY_VERSION, planet: p.planet, host: p.host, tic: p.tic, status: 'no star', warnings: ['No stellar mass and radius in the catalogue tables.'] })); console.log(`${p.planet}: no stellar mass and radius`); continue; }
        w.postMessage({ file, ...s }); return; }
      w.terminate(); if (--live === 0) resolve();
    };
    for (let i = 0; i < nT; i++) { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { maxSeconds: +arg('--max-seconds', 3600), windowSeconds: +arg('--window-seconds', 120), noIndividual: has('--no-individual') }, argv: process.argv.slice(2) });
      w.on('message', (m) => { done++; if (m.error) { failed++; console.log(`${done}/${todo.length} ${m.file}: ${m.error}`); } else { const r = m.rec, p = r.parameters; console.log(`${done}/${todo.length} ${r.planet}: ${r.status}${p ? `, Rp/R★ ${p.rprs.median.toFixed(5)} ± ${(0.5 * (p.rprs.hi - p.rprs.lo)).toFixed(5)}, i ${p.inc.median.toFixed(2)}°, b ${p.b.median.toFixed(3)}, P ${p.per.median.toFixed(7)} ± ${(0.5 * (p.per.hi - p.per.lo)).toExponential(1)} d, ${r.windows} windows, ${r.points} points${r.converged ? '' : ', NOT converged'}${r.shifted ? ', O-C removed' : ''}, ${r.seconds.toFixed(0)} s${r.individual ? `; ${r.individual.n} single-transit fits, Rp/R★ median ${(r.individual.parameters?.rprs?.median ?? NaN).toFixed(5)} (scatter ${(r.individual.parameters?.rprs?.scatter ?? NaN).toFixed(5)})` : ''}` : ''}`); } next(w); });
      w.on('error', (e) => { failed++; console.log(`worker: ${e.message}`); if (--live === 0) resolve(); }); next(w); }
  });
  console.log(`${done} fitted, ${failed} failed or without a star; ${collate()} fits in the table; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
