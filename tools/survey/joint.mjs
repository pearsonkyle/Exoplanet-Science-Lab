// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's joint fits: a planet's transit windows and the archives' radial velocities of its star in one sampled
// model (jointFit of src/core/surveyfit.js, as the example hd80606-joint), so the mass, K, e and ω come with Rp/R★, i,
// P and T0.
//
//   node tools/survey/joint.mjs --only "WASP-12 b,HD 80606 b" | --all [--planets-only] [--shard k/n] [--limit N] [--threads 6] [--redo]
//     [--offline] [--refetch] [--useful 1] [--max-seconds 3600] [--circular] [--trend] [--no-limits: no fit where no set is useful]
//     [--max-points 5000] [--nlive 100]: the light-curve points and live points of the joint fit. Rp/R★, P and T0 are
//     bounded by the transit-only fit, so the joint fit takes a quarter of the points that fit could (the record says
//     how many windows): with 20,000 points and 200 live points 19 of the first 21 joint fits stopped unsampled or
//     unconverged at their time limit; Kepler-37 d (16 free parameters) converged in 11 min this way, not in 30 before.
//     [--in DIR: the timing products] [--out DIR: the survey folder with fit/ and timing/] [--to DIR: where joint/ and
//     joint.csv go] [--rv DIR: where rv/<tic>.csv is kept]   (a host's own folders: tools/survey/system.mjs)
//
// Needs the global fit of the planet (data-src/survey/fit/<planet>.json): its star (mass and radius with their
// priors) is used unchanged, so the two fits differ only by the velocities. The velocities: every archive of
// src/core/rvsources.js at the star (Gaia DR4, DACE, HARPS, HIRES, CARMENES, the single papers' tables), each
// exposure once, kept in data-src/survey/rv/<tic>.csv (velocities.mjs). A set enters when it can say something about
// this planet: K_expected √(N/2) / σ_median ≥ --useful (usefulSets; K from the catalogue's amplitude, else its mass,
// else a mass guessed from the radius). e is free when the velocities can hold it (10 or more beyond the zero
// points), else held at the catalogue's. The star's other catalogued planets enter as velocity signals only (K free,
// period and conjunction near the catalogue's, circular unless the catalogue gives e), as many as the velocities can
// hold. A K under 3σ is reported as an upper limit.
// Writes data-src/survey/joint/<planet>.json and data-src/survey/joint.csv. Resumable; one planet per thread.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { jointFit, usefulSets, massGuess, timingShifts } from '../../src/core/surveyfit.js';
import { semiAmplitude } from '../../src/core/rv.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';
import { planetFile } from '../../src/core/tessproducts.js';
import { starVelocities } from './velocities.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const has = (k) => process.argv.includes(k), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const abs = (p) => (p.startsWith('/') ? p : join(REPO, p));
const dirIn = abs(arg('--in', 'data-src/tess/out')), out = abs(arg('--out', 'data-src/survey')), to = arg('--to') ? abs(arg('--to')) : out, dirJ = join(to, 'joint'), dirF = join(out, 'fit'), rvRoot = arg('--rv') ? abs(arg('--rv')) : out;
const fileOf = (name) => planetFile(name.trim());
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

if (!isMainThread) {
  parentPort.on('message', ({ file, star, sets, start, meta, ld, others, around, stacked, limitOnly }) => {
    try {
      // a planet folded by the shallow stage: its stacked windows, already at their own times
      const p = JSON.parse(readFileSync(stacked ? join(out, 'shallow', 'products', file) : join(dirIn, file), 'utf8')), t = stacked ? null : read(join(out, 'timing', file)); let eph = null, shifts = stacked && p.shifts ? new Map(p.shifts) : null;
      if (ld && ld.u) p.ld_prior = { law: 'quadratic', u: ld.u, sigma: ld.sigma || 0.1 };   // the global fit's limb-darkening prior
      if (t && t.ephemeris) { eph = { t0: t.ephemeris.t0, per: t.ephemeris.per, t0_err: t.ephemeris.t0_err, per_err: t.ephemeris.per_err }; if (t.candidate && t.oc) shifts = timingShifts(t.oc, p.windows.map((w) => w.epoch)).shifts; }
      const all = sets.flatMap((s) => s.t), span = Math.max(...all) - Math.min(...all);
      const r = jointFit(p, star, sets, { ephemeris: eph, shifts, maxSeconds: workerData.maxSeconds, ecc: start.ecc, omega: start.omega, mplanet: start.mplanet, others, around, ...(workerData.maxPoints > 0 ? { maxPoints: workerData.maxPoints } : {}), ...(workerData.nlive > 0 ? { nlive: workerData.nlive } : {}), circular: workerData.circular || !!limitOnly, trend: workerData.trend, trendSpan: span });
      if (r.status === 'ok') for (const v of Object.values(r.parameters)) for (const k of Object.keys(v)) v[k] = +v[k].toPrecision(12);
      // sets too coarse for the planet: an amplitude they show is not the planet's (another star, or the set's own
      // noise: K2-124's 17 Gaia velocities scatter by 73 km/s), so it is never reported as detected; the limit stands
      if (limitOnly && r.status === 'ok' && r.rv) { if (r.rv.detected) { r.rv.variation = true; (r.warnings = r.warnings || []).push(`The velocities vary (K ${r.parameters.k_ms.median.toPrecision(3)} m/s) far beyond what this planet can cause: another star or the sets' own noise, not the planet. Only the upper limit is kept.`); } r.rv.detected = false; }
      const rec = { format: 'esl-survey-joint', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: p.planet, host: p.host, tic: p.tic, star, ephemeris_prior: eph ? 'timing stage' : 'catalogue', ...meta, ...r };
      writeFileSync(join(dirJ, file), JSON.stringify(rec)); parentPort.postMessage({ file, rec });
    } catch (e) { parentPort.postMessage({ file, error: e.message }); }
  });
} else {
  mkdirSync(dirJ, { recursive: true });
  // the catalogue: position, published amplitude, mass, radius and orbit of every planet, and how many planets its star has
  const cat = new Map(), perHost = new Map(), byHost = new Map();
  { const t = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = t.columns.map((c) => c[0]), S = t.strs || [], cell = (x) => (Array.isArray(x) ? x[0] : x), g = (r, k) => { const v = cell(r[C.indexOf(k)]); return v; }, num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const str = (r, k) => { const v = g(r, k), c = t.columns[C.indexOf(k)]; return c && c[1] === 's' && typeof v === 'number' ? S[v] : v; };
    for (const r of t.rows) { const name = str(r, 'pl_name'), host = str(r, 'hostname'); perHost.set(host, (perHost.get(host) || 0) + 1);
      const rowOf = { name: String(name), per_err: Array.isArray(r[C.indexOf('pl_orbper')]) ? Math.abs(r[C.indexOf('pl_orbper')][1]) || null : null, tmid: g(r, 'tran_flag') ? num(g(r, 'pl_tranmid')) : null, mstar: num(g(r, 'st_mass')) };   // a conjunction time only of a planet that transits: a velocity orbit's is too uncertain years later
      if (!byHost.has(host)) byHost.set(host, []); byHost.get(host).push(rowOf);
      cat.set(fileOf(String(name)), { host, ra: num(g(r, 'ra')), dec: num(g(r, 'dec')), K: num(g(r, 'pl_rvamp')), mass: num(g(r, 'pl_bmassj')), radj: num(g(r, 'pl_radj')), ecc: num(g(r, 'pl_orbeccen')), omega: num(g(r, 'pl_orblper')), per: num(g(r, 'pl_orbper')) }); Object.assign(rowOf, cat.get(fileOf(String(name)))); } }
  const toi = new Map();
  { const t = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/toi.json'), 'utf8')), C = t.columns.map((c) => c[0]), cell = (x) => (Array.isArray(x) ? x[0] : x), num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    for (const r of t.rows) { const tic = String(cell(r[C.indexOf('tid')])); if (!toi.has(tic)) toi.set(tic, { ra: num(cell(r[C.indexOf('ra')])), dec: num(cell(r[C.indexOf('dec')])) }); } }

  const only = arg('--only') ? new Set(arg('--only').split(',').map(fileOf)) : null;
  let files = readdirSync(dirF).filter((f) => f.endsWith('.json') && (only ? only.has(f) : true)).sort();
  if (!only) {
    if (!has('--all')) { console.error('give --only "planet, ..." or --all'); process.exit(2); }
    if (has('--planets-only')) files = files.filter((f) => cat.has(f));
    if (arg('--shard')) { const [k, m] = arg('--shard').split('/').map(Number); files = files.filter((_, i) => i % m === k - 1); }
    if (arg('--limit')) files = files.slice(0, +arg('--limit'));
  }
  const todo = files.filter((f) => has('--redo') || !existsSync(join(dirJ, f))), useful = +arg('--useful', 1), t0 = Date.now();
  const collate = () => {
    const q = (v, p = 6) => (v == null || !Number.isFinite(v) ? '' : String(+v.toPrecision(p))), sq = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`, keys = ['rprs', 'inc', 'b', 'ars', 't14_h', 'mplanet', 'mplanet_earth', 'k_ms', 'ecc', 'omega', 'mstar', 'rstar'];
    const rows = ['planet,host,tic,status,windows,points,velocities,sets_used,sets_left,converged,ecc_free,detected,k_sigma,t0_bjd_tdb,t0_lo,t0_hi,period_days,period_lo,period_hi,' + keys.map((x) => `${x},${x}_lo,${x}_hi`).join(',') + ',mplanet_upper95,k_upper95,ecc_upper95,catalogue_k,catalogue_mass,catalogue_ecc,planets_of_star,sets,warnings'];
    for (const f of readdirSync(dirJ).filter((x) => x.endsWith('.json')).sort()) { const j = read(join(dirJ, f)); if (!j) continue; const p = j.parameters || {}, three = (x, n) => (x ? [q(x.median, n), q(x.lo, n), q(x.hi, n)] : ['', '', '']), c = j.catalogue || {};
      rows.push([sq(j.planet), sq(j.host), j.tic ?? '', j.status, j.windows ?? '', j.points ?? '', j.rv ? j.rv.points : '', (j.velocities?.used || []).length, (j.velocities?.left || []).length, j.converged ? 1 : 0, j.rv?.ecc_free ? 1 : 0, j.rv?.detected ? 1 : 0, j.rv ? j.rv.k_sigma : '', ...three(p.t0, 13), ...three(p.per, 11), ...keys.flatMap((x) => three(p[x], 6)),
        q(p.mplanet?.upper95), q(p.k_ms?.upper95), q(p.ecc?.upper95), q(c.k_ms), q(c.mass_mjup), q(c.ecc), j.planets_of_star ?? '', sq((j.velocities?.used || []).map((s) => `${s.name} (${s.n})`).join('; ')), sq((j.warnings || []).join(' | '))].join(',')); }
    writeFileSync(join(to, 'joint.csv'), rows.join('\n') + '\n'); return rows.length - 1;
  };
  if (!todo.length) { console.log(`nothing to fit; ${collate()} joint fits in the table`); process.exit(0); }

  // ---- 1. the velocities of every star, one request at a time; which sets enter for each planet
  const jobs = []; let noRv = 0, noUse = 0;
  for (const file of todo) {
    const fit = read(join(dirF, file)); if (!fit || fit.status !== 'ok') continue;
    const c = cat.get(file) || null, pos = c && c.ra != null ? c : toi.get(String(fit.tic)) || {}, base = { format: 'esl-survey-joint', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: fit.planet, host: fit.host, tic: fit.tic };
    let V; try { V = await starVelocities({ tic: fit.tic, ra: pos.ra, dec: pos.dec, repo: REPO, out: rvRoot, offline: has('--offline'), refresh: has('--refetch') }); } catch (e) { console.log(`${fit.planet}: velocities not read (${e.message})`); continue; }
    if (V.unknown) { console.log(`${fit.planet}: velocities not asked (offline, or no position)`); continue; }
    if (V.fetched && V.sources) for (const s of V.sources.filter((x) => x.status === 'error')) console.log(`  ${fit.host}: ${s.source} ${s.status} ${s.message || ''}`);
    // an archive that did not answer may hold the star: then "no velocities" is not known, and the record says which archives failed
    const unanswered = V.fetched && V.sources ? V.sources.filter((x) => x.status === 'error').map((x) => ({ source: (x.source && x.source.id) || String(x.source), message: x.message || '' })) : [];
    if (!V.sets.length) { noRv++; writeFileSync(join(dirJ, file), JSON.stringify({ ...base, status: unanswered.length ? 'velocity search incomplete' : 'no velocities', velocities: { retrieved: V.retrieved, used: [], left: [], ...(unanswered.length ? { unanswered } : {}) }, warnings: unanswered.length ? [`${unanswered.length} archive${unanswered.length > 1 ? 's' : ''} did not answer (${unanswered.map((u) => u.source).join(', ')}): the star may have velocities there.`] : [] })); continue; }
    // the amplitude to expect: the catalogue's, else from its mass, else from a mass the radius suggests
    const P = fit.parameters, M = P.mstar.median, per = P.per.median, rE = c && c.radj > 0 ? c.radj * 11.209 : P.rprs.median * P.rstar.median * 109.2;
    const kExp = c && c.K > 0 ? c.K : semiAmplitude(per, 0, 90, c && c.mass > 0 ? c.mass : massGuess(rE), M), kFrom = c && c.K > 0 ? 'the catalogue\'s amplitude' : c && c.mass > 0 ? 'the catalogue\'s mass' : 'a mass guessed from the radius';
    // velocities taken during a transit carry the Rossiter-McLaughlin effect, which the model does not have: left out
    let inTransit = 0; const half = 0.5 * P.t14_h.median / 24 + 0.007, tc = P.t0.median;
    for (const st of V.sets) { const keepI = st.t.map((t) => { const d = t - tc; return Math.abs(d - Math.round(d / per) * per) > half; }); inTransit += keepI.filter((x) => !x).length; for (const k of ['t', 'v', 'e']) st[k] = st[k].filter((_, i) => keepI[i]); }
    const U = usefulSets(V.sets, kExp, { useful }), about = Object.fromEntries(V.sets.map((s) => [s.name, s.about]));
    const meta = { catalogue: c ? { k_ms: c.K, mass_mjup: c.mass, ecc: c.ecc, omega: c.omega } : null, planets_of_star: c ? perHost.get(c.host) : null,
      velocities: { file: V.file, retrieved: V.retrieved, k_expected: +kExp.toPrecision(4), k_expected_from: kFrom, useful, used: U.scores.filter((s) => U.used.some((u) => u.name === s.name)).map((s) => ({ ...s, about: about[s.name] })), left: U.left.map((s) => ({ ...s, about: about[s.name] })) } };
    // no set can show the expected amplitude: the sets are fitted all the same (circular, no other planet) for an upper
    // limit on K and the mass, which rules out a star or a brown dwarf; never reported as a mass (limit_only). --no-limits:
    // the old record, no fit
    let limitOnly = false;
    if (!U.used.length) { const all = usefulSets(V.sets, kExp, { useful: 0 });
      if (has('--no-limits') || !all.used.length) { noUse++; writeFileSync(join(dirJ, file), JSON.stringify({ ...base, status: 'no useful velocities', ...meta, warnings: [`None of the ${V.sets.length} velocity sets can show an amplitude of ${kExp.toPrecision(2)} m/s.`] })); continue; }
      limitOnly = true; U.used = all.used; meta.velocities.used = all.scores.filter((s) => all.used.some((u) => u.name === s.name)).map((s) => ({ ...s, about: about[s.name] })); meta.velocities.left = all.left.map((s) => ({ ...s, about: about[s.name] })); }
    // the star's other planets as velocity signals, the strongest expected first
    const others = !limitOnly && c ? (byHost.get(c.host) || []).filter((x) => x.name !== fit.planet && x.per > 0).map((x) => ({ suffix: x.name.split(' ').pop().replace(/[^A-Za-z0-9]/g, '') || 'x', name: x.name, per: x.per, per_err: x.per_err, tmid: x.tmid, ecc: x.ecc, omega: x.omega, k: x.K > 0 ? x.K : semiAmplitude(x.per, 0, 90, x.mass > 0 ? x.mass : massGuess(x.radj > 0 ? x.radj * 11.209 : 2) || 0.02, M) }))
      .sort((a, b) => b.k - a.k) : [];
    const extra = others.length ? [`The star's other catalogued planets (${others.map((x) => x.name).join(', ')}) enter as velocity signals with free amplitudes, as many as the velocities can hold (rv.others lists those fitted).`] : [];
    // Rp/R★, P and T0 within 10σ of the transit-only fit: the sampler's calls go to what the velocities add
    const band = (x, n = 10) => { const s = 0.5 * (x.hi - x.lo); return s > 0 ? [x.median - n * s, x.median + n * s] : null; }, around = { rprs: band(P.rprs), per: band(P.per), t0: band(P.t0) };
    if (limitOnly) meta.notes = [`No set can show the expected ${kExp.toPrecision(2)} m/s (${kFrom}): fitted for upper limits on K and the mass only, on a circular orbit.`];
    jobs.push({ file, others, around, limitOnly, stacked: !!fit.stacked, ld: fit.priors && fit.priors.ld, star: { mstar: fit.star.mstar, rstar: fit.star.rstar }, sets: U.used.map((s) => ({ name: s.name, t: s.t, v: s.v, e: s.e })), start: { ecc: c && c.ecc > 0 ? c.ecc : fit.ecc ?? 0, omega: c && c.omega != null ? c.omega : fit.omega ?? 90, mplanet: c && c.mass > 0 ? c.mass : null }, meta: { ...meta, ...(limitOnly ? { limit_only: true } : {}), in_transit_left_out: inTransit, star_from: fit.star.from, notes: [...(meta.notes || []), ...extra, ...(inTransit ? [`${inTransit} velocities taken during a transit are left out (the Rossiter-McLaughlin effect is not modelled).`] : [])] } });
  }
  console.log(`${todo.length} planets: ${jobs.length} to fit, ${noRv} without velocities, ${noUse} with none useful; ${((Date.now() - t0) / 1000).toFixed(0)} s`);

  // ---- 2. the fits
  const nT = Math.min(jobs.length, +arg('--threads', Math.max(1, availableParallelism() - 2))); let k = 0, done = 0, failed = 0;
  if (jobs.length) await new Promise((resolve) => {
    let live = nT;
    const next = (w) => { if (k < jobs.length) { w.postMessage(jobs[k++]); return; } w.terminate(); if (--live === 0) resolve(); };
    for (let i = 0; i < nT; i++) { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { maxSeconds: +arg('--max-seconds', 3600), maxPoints: +arg('--max-points', 5000), nlive: +arg('--nlive', 100), circular: has('--circular'), trend: has('--trend') }, argv: process.argv.slice(2) });
      w.on('message', (m) => { done++; if (m.error) { failed++; console.log(`${done}/${jobs.length} ${m.file}: ${m.error}`); } else { const r = m.rec, p = r.parameters, h = (x) => 0.5 * (x.hi - x.lo);
        console.log(`${done}/${jobs.length} ${r.planet}: ${r.status}${p ? `, ${r.rv.points} velocities in ${r.rv.sets.length} sets, K ${p.k_ms.median.toFixed(2)} ± ${h(p.k_ms).toFixed(2)} m/s${r.rv.detected ? '' : ` (not detected: < ${p.k_ms.upper95.toFixed(2)})`}, Mp ${p.mplanet.median.toPrecision(4)} ± ${h(p.mplanet).toPrecision(2)} MJ${p.ecc ? `, e ${p.ecc.median.toFixed(3)} ± ${h(p.ecc).toFixed(3)}` : ''}, Rp/R★ ${p.rprs.median.toFixed(5)}, ${r.converged ? '' : 'not converged, '}${r.seconds.toFixed(0)} s` : ''}`); }
        next(w); });
      w.on('error', (e) => { failed++; console.log(`worker: ${e.message}`); if (--live === 0) resolve(); }); next(w); }
  });
  console.log(`${done} fitted, ${failed} failed; ${collate()} joint fits in the table; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
