// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's global fits: every transit window of a planet's TESS product in one model, sampled, so Rp/R★, the
// inclination, the ephemeris and what follows from them (a/R★, b, T14, depth) have uncertainties (src/core/surveyfit.js).
//
//   node tools/survey/fit.mjs --only "WASP-12 b,TOI-270 c" | --all [--planets-only] [--min-times 3] [--shard k/n] [--limit N] [--threads 8] [--redo]
//     [--no-individual] [--window-seconds 120] [--in data-src/tess/out: the products, another mission's (data-src/kepler/out) with its own --out]
//
// The star: its radius from the survey's SED fit (data-src/survey/stars/<tic>.json, when its magnitudes were the
// star's, no neighbour or poor astrometry suggests a blend and the scatter about the model is under 0.05 mag; a floor
// of 3% on the error) else the catalogue's; its mass from the catalogue (the TOI
// table has none: from log g and the radius, 15%). The ephemeris prior: the timing stage's (data-src/survey/timing/).
// A planet the timing stage flagged has its timing variations taken out of the windows first (`shifted`: the measured
// O-C where it is well known, else the two-sinusoid curve through the measured ones, timingShifts), so the shape is
// not smeared. Limb darkening in the mission's band: from the survey's own star when its SED radius is used. Then each window is fitted on its own (windowFits: `individual`, the median and scatter of the
// single-transit fits, every parameter but the times). Writes data-src/survey/fit/<planet>.json and data-src/survey/fit.csv. Resumable; one planet per thread.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { globalFit, windowFits, timingShifts } from '../../src/core/surveyfit.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';
import { planetFile } from '../../src/core/tessproducts.js';
import { starFor } from './starlc.mjs';

const has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const dirIn = arg('--in', 'data-src/tess/out'), out = arg('--out', 'data-src/survey'), dirF = join(out, 'fit');

if (!isMainThread) {
  parentPort.on('message', ({ file, star, how, ld }) => {
    try {
      const p = JSON.parse(readFileSync(join(dirIn, file), 'utf8')); let eph = null, shifts = null, flags = [], shiftInfo = null;
      // limb darkening of the survey's own star, in this mission's band
      if (ld) p.ld_prior = { ...(p.ld_prior || {}), law: 'quadratic', u: ld.u, sigma: (p.ld_prior && p.ld_prior.sigma) || 0.1 };
      try { const t = JSON.parse(readFileSync(join(out, 'timing', file), 'utf8')); if (t.ephemeris) { eph = { t0: t.ephemeris.t0, per: t.ephemeris.per, t0_err: t.ephemeris.t0_err, per_err: t.ephemeris.per_err }; flags = t.flags || []; if (t.candidate && t.oc) { const S = timingShifts(t.oc, p.windows.map((w) => w.epoch)); shifts = S.shifts; shiftInfo = { measured: S.measured, curve: S.curve, unshifted: S.unshifted, terms: S.terms, rms_curve_min: S.rms_curve_min };
          // the windows are then on the line itself: its errors as fitted, not scaled up by the scatter the shifts took out
          // (Kepler-9 c: scaled, T0 was free over ±2 d and the sampler found the likelihood flat)
          const k = t.ephemeris.scaled && t.ephemeris.chi2r > 1 ? Math.sqrt(t.ephemeris.chi2r) : 1; eph.t0_err /= k; eph.per_err /= k; } } } catch { /* no timing analysis: the product's ephemeris */ }
      const r = globalFit(p, star, { ephemeris: eph, shifts, maxSeconds: workerData.maxSeconds });
      // each window on its own as well (all parameters but the times; P held at the global fit's)
      if (r.status === 'ok' && !workerData.noIndividual) {
        const W = windowFits(p, star, { ephemeris: { per: r.parameters.per.median, per_err: 0.5 * (r.parameters.per.hi - r.parameters.per.lo) }, shifts, maxSeconds: workerData.windowSeconds, ecc: r.ecc, omega: r.omega });
        const q = (v) => (Number.isFinite(v) ? +v.toPrecision(7) : null);
        r.individual = { status: W.status, n: W.n, parameters: W.parameters && Object.fromEntries(Object.entries(W.parameters).map(([k, v]) => [k, { median: q(v.median), scatter: q(v.scatter), err: q(v.err), single_err: q(v.single_err), n: v.n }])), windows: W.windows, failed: W.failed };
      }
      const rec = { format: 'esl-survey-fit', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: p.planet, host: p.host, tic: p.tic, star: { ...star, from: how }, ld_from: ld ? { teff: ld.teff, logg: ld.logg, feh: ld.feh, band: ld.band, from: ld.from } : { from: 'the timing product\'s (the catalogue\'s temperature, log g and metallicity)' }, ...(shiftInfo ? { shifts: shiftInfo } : {}), ephemeris_prior: eph ? 'timing stage' : 'catalogue', timing_flags: flags, ...r };
      if (r.status === 'ok') for (const v of Object.values(rec.parameters)) for (const k of Object.keys(v)) v[k] = +v[k].toPrecision(12);
      writeFileSync(join(dirF, file), JSON.stringify(rec)); parentPort.postMessage({ file, rec: { ...rec, parameters: rec.parameters } });
    } catch (e) { parentPort.postMessage({ file, error: e.message }); }
  });
} else {
  mkdirSync(dirF, { recursive: true });
  const only = arg('--only') ? new Set(arg('--only').split(',').map((s) => planetFile(s))) : null, minTimes = +arg('--min-times', 3);
  let files = readdirSync(dirIn).filter((f) => f.endsWith('.json') && (only ? only.has(f) : true)).sort();
  if (!only) {
    if (!has('--all')) { console.error('give --only "planet, ..." or --all'); process.exit(2); }
    const n = new Map(); for (const l of readFileSync(join(out, 'timing.csv'), 'utf8').split('\n').slice(1)) { const m = l.match(/^"([^"]*)","[^"]*",\d+,(\d),(\d+)/); if (m) n.set(planetFile(m[1]), { toi: m[2] === '1', n: +m[3] }); }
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
      while (k < todo.length) { const file = todo[k++], p = JSON.parse(readFileSync(join(dirIn, file), 'utf8').replace(/,"windows":[\s\S]*$/, '}')), s = starFor(p.tic, out, /kepler|k2/i.test(p.mission || '') ? 'Kepler (approx.)' : 'TESS (approx.)');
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
