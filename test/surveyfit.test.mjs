// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's global fit (src/core/surveyfit.js) against batman and scipy (test/make_surveyfit_reference.py): a
// simulated product of 15 transits in three sectors, fitted here by nested sampling and there by least squares with
// the same priors. a/R★ is not sampled in either: it follows from Kepler's law with M★ and R★.
import { readFileSync } from 'node:fs';
import { globalFit, globalData, windowFits, jointFit, usefulSets, massGuess, systemFit } from '../src/core/surveyfit.js';
import { buildProblem } from '../src/core/model.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const ref = JSON.parse(readFileSync(new URL('./surveyfit_reference.json', import.meta.url), 'utf8'));
const product = JSON.parse(readFileSync(new URL('./fixtures/survey/global_simulated.json', import.meta.url), 'utf8'));
const R = Object.fromEntries(ref.names.map((k, i) => [k, { v: ref.estimate[i], s: ref.sigma[i] }]));

const r = globalFit(product, { mstar: ref.prior.mstar, rstar: ref.prior.rstar }), p = r.parameters;
// ---- 1. the same answer as least squares with batman ----
{
  const ours = { rprs: p.rprs, inc: p.inc, per: p.per, u1: p.ld0, u2: p.ld1, mstar: p.mstar, rstar: p.rstar, t0: { median: p.t0.median - r.epoch0 * p.per.median + Math.round((ref.estimate[3] - (p.t0.median - r.epoch0 * p.per.median)) / p.per.median) * p.per.median, lo: p.t0.lo, hi: p.t0.hi } };
  ours.t0.lo += ours.t0.median - p.t0.median; ours.t0.hi += ours.t0.median - p.t0.median;
  const rows = ref.names.map((k) => { const o = ours[k], sig = 0.5 * (o.hi - o.lo); return { k, d: (o.median - R[k].v) / R[k].s, ratio: sig / R[k].s }; });
  const worst = rows.reduce((a, b) => (Math.abs(b.d) > Math.abs(a.d) ? b : a)), rmin = Math.min(...rows.map((x) => x.ratio)), rmax = Math.max(...rows.map((x) => x.ratio));
  check('global fit of 15 simulated transits: every parameter within 0.5σ of scipy\'s least squares with batman, uncertainties within 30% of its', r.status === 'ok' && r.converged && Math.abs(worst.d) < 0.5 && rmin > 0.7 && rmax < 1.3,
    `${rows.map((x) => `${x.k} ${x.d >= 0 ? '+' : ''}${x.d.toFixed(2)}σ (σ ratio ${x.ratio.toFixed(2)})`).join(', ')}; ${r.points} points, ${r.ncalls} likelihood calls, ${r.seconds.toFixed(0)} s`);
  const t = ref.true, inside = [['rprs', t.rprs], ['inc', t.inc], ['per', t.per], ['mstar', t.mstar], ['rstar', t.rstar]].map(([k, v]) => (v - p[k].median) / (v > p[k].median ? p[k].hi - p[k].median : p[k].median - p[k].lo));
  check('the simulation\'s true values lie within 2.5σ; χ² equals the reference\'s; a/R★ and the duration follow from Kepler\'s law', inside.every((d) => Math.abs(d) < 2.5) && Math.abs(r.chi2 - ref.chi2) < 3 && Math.abs(p.ars.best / ref.ars - 1) < 5e-3 && Math.abs(p.t14_h.median / ref.t14_true_h - 1) < 0.01,
    `truth at ${inside.map((d) => d.toFixed(1)).join(', ')}σ (Rp/R★, i, P, M★, R★); χ² ${r.chi2.toFixed(1)} (scipy ${ref.chi2.toFixed(1)}, ${ref.points} points); a/R★ ${p.ars.median.toFixed(3)} (reference ${ref.ars.toFixed(3)}); T14 ${p.t14_h.median.toFixed(3)} h (true ${ref.t14_true_h.toFixed(3)})`);
}
// ---- 2. what goes in: bad times left out, errors scaled, the point budget ----
{
  const q = JSON.parse(JSON.stringify(product)); q.times[0].bad = ['outlier']; q.times[1].chi2r = 4; q.times[1].beta = 1.5;
  const g = globalData(q), g0 = globalData(product), n0 = product.windows[0].t.length, small = globalData(product, { maxPoints: 3000 });
  const noStar = globalFit(product, { mstar: [1, 0.1] });
  check('a transit with a bad time is left out; a window\'s errors grow by sqrt(χ²/dof) β; a point budget takes every k-th window; no star, no fit', g.windows === g0.windows - 1 && g.points === g0.points - n0 && Math.abs(g.data.e[0] / product.windows[1].e[0] - 3) < 1e-9 && small.windows < g0.windows && small.points <= 3000 && noStar.status === 'no star',
    `${g0.windows} windows, ${g0.points} points; with a budget of 3,000 points: ${small.windows} windows`);
}
// ---- 2b. short cadence binned in time: the arithmetic, and the same fit from half the points; bins longer than a third
// of the ingress are not made (asked for 10 min here, the windows stay at 4) ----
{
  const ex = product.times[0].exptime_s || 120, opt = { binAbove: 0, binCadence: ex, binSeconds: 2 * ex }, g0 = globalData(product), g = globalData(product, opt), w = product.windows.find((x) => x.epoch === g.data.segments[0].epoch);
  let sw = 0, sf = 0; for (let i = 0; i < 2; i++) { const wt = 1 / w.e[i] ** 2; sw += wt; sf += wt * w.f[i]; }
  const W = (d) => d.e.reduce((a, v) => a + 1 / (v * v), 0);
  check('binning two points to one: the first bin is the inverse-variance mean of the first two, its error from their summed weight, the exposure twice as long, the total weight kept within 1%',
    Math.abs(g.data.f[0] - sf / sw) < 1e-12 && Math.abs(g.data.e[0] - 1 / Math.sqrt(sw)) < 1e-12 && Math.abs(g.data.segments[0].exptime * 86400 - 2 * ex) < 1e-6 && Math.abs(W(g.data) / W(g0.data) - 1) < 0.01 && g.points < g0.points / 1.9,
    `${g0.points} points to ${g.points}; exposure ${ex} s to ${(g.data.segments[0].exptime * 86400).toFixed(0)} s; weight ratio ${(W(g.data) / W(g0.data)).toFixed(4)}`);
  const rb = globalFit(product, { mstar: ref.prior.mstar, rstar: ref.prior.rstar }, opt), d = ['rprs', 'inc', 'per'].map((k) => (rb.parameters[k].median - p[k].median) / (0.5 * (p[k].hi - p[k].lo))), wd = ['rprs', 'inc'].map((k) => (rb.parameters[k].hi - rb.parameters[k].lo) / (p[k].hi - p[k].lo));
  const cap = globalData(product, { binAbove: 0, binCadence: ex, binSeconds: 5 * ex });
  check('a bin is never longer than a third of the ingress', cap.data.segments[0].exptime * 86400 <= 3 * ex + 1e-6, `asked for ${5 * ex} s, made ${(cap.data.segments[0].exptime * 86400).toFixed(0)} s`);
  check('the fit of the binned windows agrees with the fit of all points (within 0.5σ, errors within 25%)', rb.status === 'ok' && d.every((v) => Math.abs(v) < 0.5) && wd.every((v) => v > 0.75 && v < 1.25),
    `Rp/R★ ${d[0] >= 0 ? '+' : ''}${d[0].toFixed(2)}σ, i ${d[1] >= 0 ? '+' : ''}${d[1].toFixed(2)}σ, P ${d[2] >= 0 ? '+' : ''}${d[2].toFixed(2)}σ; error ratios ${wd.map((v) => v.toFixed(2)).join(', ')}; ${rb.points} points in ${rb.seconds.toFixed(0)} s against ${r.points} in ${r.seconds.toFixed(0)} s`);
}
// ---- 3. the latest transit's T0, and each transit fitted on its own ----
{
  const tl = p.t0_last, k = r.epochs_to_last, sig = (x) => 0.5 * (x.hi - x.lo);
  const sP = sig(p.per), sT = sig(p.t0), sL = sig(tl), want = p.t0.median + k * p.per.median;
  check('T0 at the latest transit follows from each sample: T0 + n P, its error at least that of P times n and of T0', k > 0 && Math.abs(tl.median - want) < 0.3 * sL && sL >= Math.max(k * sP, sT) * 0.9 && sL < 1.2 * Math.hypot(k * sP, sT) + 1e-9,
    `n = ${k}; T0 last ${tl.median.toFixed(6)} ± ${(sL * 1440).toFixed(2)} min (T0 ± ${(sT * 1440).toFixed(2)} min, P ± ${(sP * 86400).toFixed(2)} s)`);
  // the simulated windows with their true times (the timing stage's measurement stands in, ± 1 min)
  const t = ref.true, q = JSON.parse(JSON.stringify(product)); q.windows = q.windows.slice(0, 6); q.times = q.times.slice(0, 6);
  q.times.forEach((row) => { row.bjd_tdb = t.t0 + row.epoch * t.per; row.err = 1 / 1440; });
  const W = windowFits(q, { mstar: ref.prior.mstar, rstar: ref.prior.rstar }, { ephemeris: { per: p.per.median, per_err: sig(p.per) }, maxSeconds: 60 }), P = W.parameters;
  const e1 = P.rprs.single_err, dk = (P.rprs.median - t.rprs) / e1, dg = (P.rprs.median - p.rprs.median) / e1, di = (P.inc.median - t.inc) / P.inc.single_err;
  check('each of six simulated transits fitted on its own: the medians of Rp/R★ and i within 1.5 single-fit errors of the truth and of the global fit; their scatter no larger than 3 such errors', W.status === 'ok' && W.n === 6 && Math.abs(dk) < 1.5 && Math.abs(dg) < 1.5 && Math.abs(di) < 1.5 && P.rprs.scatter < 3 * e1 && P.inc.scatter < 3 * P.inc.single_err,
    `Rp/R★ ${P.rprs.median.toFixed(4)} (scatter ${P.rprs.scatter.toFixed(4)}, one fit ± ${e1.toFixed(4)}; global ${p.rprs.median.toFixed(4)}, true ${t.rprs}); i ${P.inc.median.toFixed(2)}° (scatter ${P.inc.scatter.toFixed(2)}°, one fit ± ${P.inc.single_err.toFixed(2)}°, true ${t.inc}°); ${W.windows.filter((w) => w.converged).length} of ${W.n} converged`);
  const none = windowFits({ ...q, times: q.times.map((row) => ({ ...row, bad: ['x'] })) }, { mstar: [1, 0.1], rstar: [1, 0.1] });
  check('no usable window, no individual fits', none.status === 'no windows' && none.n === 0);
}
// ---- 4. the joint fit: transits and radial velocities of an eccentric planet, against batman + radvel + scipy ----
{
  const jr = JSON.parse(readFileSync(new URL('./jointfit_reference.json', import.meta.url), 'utf8')), jp = JSON.parse(readFileSync(new URL('./fixtures/survey/joint_simulated.json', import.meta.url), 'utf8'));
  const E = Object.fromEntries(jr.names.map((k, i) => [k, { v: jr.estimate[i], s: jr.sigma[i] }]));
  // as the survey's tool runs it: Rp/R★, P and T0 bounded at ±10σ of a transit-only fit (here the reference's)
  const wide = (x) => [x.v - 10 * x.s, x.v + 10 * x.s];
  const J = jointFit(jp, { mstar: jr.prior.mstar, rstar: jr.prior.rstar }, jp.rv, { around: { rprs: wide(E.rprs), per: wide(E.per), t0: wide(E.t0) } }), q = J.parameters, T = jr.true;
  const D = Object.fromEntries(jr.derived.names.map((k, i) => [k, { v: jr.derived.estimate[i], s: jr.derived.sigma[i] }]));
  const t0 = q.t0.median + Math.round((E.t0.v - q.t0.median) / q.per.median) * q.per.median;
  const rows = [['rprs', q.rprs, E.rprs], ['inc', q.inc, E.inc], ['per', q.per, E.per], ['mplanet', q.mplanet, E.mplanet], ['secosw', q.secosw, E.secosw], ['sesinw', q.sesinw, E.sesinw], ['ecc', q.ecc, D.ecc], ['omega', q.omega, D.omega], ['k_ms', q.k_ms, D.k_ms]]
    .map(([k, o, r]) => ({ k, d: (o.median - r.v) / r.s, ratio: 0.5 * (o.hi - o.lo) / r.s }));
  const worst = rows.reduce((a, b) => (Math.abs(b.d) > Math.abs(a.d) ? b : a)), rmin = Math.min(...rows.map((x) => x.ratio)), rmax = Math.max(...rows.map((x) => x.ratio));
  check('joint fit of 12 simulated transits and 60 velocities (e = 0.3): every parameter within 0.5σ of scipy\'s least squares with batman and radvel, uncertainties within 35% of its',
    J.status === 'ok' && J.converged && J.rv.ecc_free && J.rv.detected && Math.abs(worst.d) < 0.5 && rmin > 0.65 && rmax < 1.35 && Math.abs(t0 - E.t0.v) < 3 * Math.hypot(E.t0.s, Math.abs(Math.round((E.t0.v - q.t0.median) / q.per.median)) * E.per.s),
    `${rows.map((x) => `${x.k} ${x.d >= 0 ? '+' : ''}${x.d.toFixed(2)}σ (σ ratio ${x.ratio.toFixed(2)})`).join(', ')}; ${J.points} points, ${J.rv.points} velocities, ${J.ncalls} likelihood calls, ${J.seconds.toFixed(0)} s`);
  const g = J.rv.sets.map((s2, i) => s2.gamma - jr.gammas[i]);
  check('the truth lies within 2.5σ (mass, e, ω, K); the zero points of both sets are recovered; χ² of the light curve equals the reference\'s and that of the velocities is at or just below it (the fitted jitter is in its errors)',
    [['mplanet', T.mplanet], ['ecc', T.ecc], ['omega', T.omega], ['k_ms', T.k_ms]].every(([k, v]) => Math.abs(v - q[k].median) < 2.5 * 0.5 * (q[k].hi - q[k].lo)) && Math.abs(g[0]) < 5 && Math.abs(g[1]) < 15 && Math.abs(J.chi2_lc - jr.chi2_lc) < 4 && J.chi2_rv - jr.chi2_rv < 4 && J.chi2_rv - jr.chi2_rv > -8,   // ours counts the fitted jitter in the errors (the reference has none), so it lies at or below the reference's
    `Mp ${q.mplanet.median.toFixed(3)} +${(q.mplanet.hi - q.mplanet.median).toFixed(3)} −${(q.mplanet.median - q.mplanet.lo).toFixed(3)} MJ (true ${T.mplanet}); e ${q.ecc.median.toFixed(3)} ± ${(0.5 * (q.ecc.hi - q.ecc.lo)).toFixed(3)} (${T.ecc}); ω ${q.omega.median.toFixed(1)} ± ${(0.5 * (q.omega.hi - q.omega.lo)).toFixed(1)}° (${T.omega}); K ${q.k_ms.median.toFixed(1)} ± ${(0.5 * (q.k_ms.hi - q.k_ms.lo)).toFixed(1)} m/s (${T.k_ms.toFixed(1)}); zero points off by ${g.map((x) => x.toFixed(1)).join(', ')} m/s; χ² light curve ${J.chi2_lc.toFixed(1)} (${jr.chi2_lc.toFixed(1)}), velocities ${J.chi2_rv.toFixed(1)} (${jr.chi2_rv.toFixed(1)})`);
  // ---- 5. no signal: the mass is an upper limit; and which sets are worth fitting ----
  const rnd = (() => { let s3 = 12345; return () => { s3 = (s3 * 1103515245 + 12345) % 2147483648; return s3 / 2147483648; }; })(), gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const flat = [{ name: 'Noise', t: jp.rv[0].t, v: jp.rv[0].t.map(() => 30 * gauss()), e: jp.rv[0].t.map(() => 30) }];
  const N = jointFit(jp, { mstar: jr.prior.mstar, rstar: jr.prior.rstar }, flat, { nlive: 100, maxCalls: 250000 });
  check('velocities of pure noise (35 points of 30 m/s): the amplitude is not detected, the mass is reported as a 95% upper limit above zero and below the planet\'s that was left out, and the transit parameters stay',
    N.status === 'ok' && !N.rv.detected && N.parameters.mplanet.upper95 > 0 && N.parameters.k_ms.upper95 < 40 && Math.abs(N.parameters.rprs.median - q.rprs.median) < 3 * E.rprs.s && N.warnings.some((w) => /upper limit/.test(w)),
    `K < ${N.parameters.k_ms.upper95.toFixed(1)} m/s, Mp < ${N.parameters.mplanet.upper95.toFixed(3)} MJ at 95% (${N.rv.k_sigma}σ); Rp/R★ ${N.parameters.rprs.median.toFixed(4)}`);
  // a neighbour that is a velocity signal only: left out of the light curve (spec.rvOnly), the likelihood is the one
  // with its (vanishing, never transiting) light curve computed, to rounding, and a call costs far less
  {
    const G = globalData(jp), tr = 2457000, rv = jp.rv.map((s) => ({ t: Float64Array.from(s.t, (x) => x - tr), v: Float64Array.from(s.v), e: Float64Array.from(s.e) }));
    const T = jr.true, values = { rprs: T.rprs, inc: T.inc, per: T.per, tmid: T.t0 - tr, ecc: T.ecc ?? 0, omega: T.omega ?? 90, ld0: 0.4, ld1: 0.2, mstar: jr.prior.mstar[0], rstar: jr.prior.rstar[0], mplanet: T.mplanet ?? 0.5,
      'rprs@c': 1e-4, 'inc@c': 30, 'per@c': 2.7 * T.per, 'tmid@c': T.t0 - tr + 0.3, 'ecc@c': 0, 'omega@c': 90, 'K@c': 20, rvlin: 0, rvquad: 0, 'jit@rv1': 0 };
    const free = [{ key: 'rprs', prior: { type: 'uniform', a: 0.5 * T.rprs, b: 2 * T.rprs } }, { key: 'mplanet', prior: { type: 'uniform', a: 0, b: 5 } }, { key: 'K@c', prior: { type: 'uniform', a: 0, b: 100 } }];
    const mk = (extra) => buildProblem({ data: G.data, values, ldLaw: 'quadratic', kepler: true, free, rv, rvTref: values.tmid, planets: ['', 'c'], ...extra });
    const A = mk({}), B = mk({ rvOnly: ['c'] }), pts = [[T.rprs, values.mplanet, 20], [0.9 * T.rprs, 0.3, 55], [1.1 * T.rprs, 1.7, 3]];
    const d = Math.max(...pts.map((x) => Math.abs(A.loglike(x) - B.loglike(x)))), time = (P) => { const t0 = performance.now(); for (let i = 0; i < 40; i++) P.loglike(pts[i % 3]); return (performance.now() - t0) / 40; }, ta = time(A), tb = time(B);
    check('a velocity-only neighbour left out of the light curve: the same ln L as with its light curve computed (within 1e-6 at three points), at a lower cost per call', Number.isFinite(A.loglike(pts[0])) && d < 1e-6 && tb < ta, `largest difference ${d.toExponential(1)}; ${ta.toFixed(2)} ms with, ${tb.toFixed(2)} ms without (${G.points} points)`);
  }
  // a transiting neighbour (ephemeris good to under a hundredth of its orbit at every velocity) keeps period and phase
  // fixed, only its amplitude is free; one known to 2% of its period stays free in all three
  {
    const o = (per_err) => [{ suffix: 'c', name: 'c', per: 2.7 * jr.true.per, per_err, tmid: jr.true.t0 + 0.3, ecc: 0, k: 5 }];
    const H = jointFit(jp, { mstar: jr.prior.mstar, rstar: jr.prior.rstar }, jp.rv, { nlive: 100, maxCalls: 400000, others: o(1e-6), around: { rprs: wide(E.rprs), per: wide(E.per), t0: wide(E.t0) } });
    const F = jointFit(jp, { mstar: jr.prior.mstar, rstar: jr.prior.rstar }, jp.rv, { nlive: 100, maxCalls: 3000, others: o(0.02 * 2.7 * jr.true.per) });
    const oh = H.status === 'ok' && H.rv.others[0], kp = H.status === 'ok' ? H.parameters.mplanet : null;
    check('a neighbour with a precise ephemeris has its period and phase held (its amplitude alone is free) and the planet\'s mass stays within 3σ of the fit without it; a neighbour known to 2% is not held', !!oh && oh.ephemeris_held === true && H.parameters['per@c'].lo === H.parameters['per@c'].hi && Math.abs(kp.median - q.mplanet.median) < 3 * 0.5 * (q.mplanet.hi - q.mplanet.lo) && F.status === 'no posterior' && 'per@c' in F.best,
      oh ? `held, K_c ${oh.k_ms.toFixed(1)} m/s (${oh.k_sigma}σ); Mp ${kp.median.toFixed(3)} against ${q.mplanet.median.toFixed(3)} MJ; ${H.converged ? 'converged' : 'not converged'} in ${H.ncalls} calls` : H.status);
  }
  const sets = [{ name: 'fine', t: new Array(40).fill(0), e: new Array(40).fill(3) }, { name: 'gaia', t: new Array(30).fill(0), e: new Array(30).fill(900) }, { name: 'two', t: [0, 1], e: [2, 2] }];
  const hot = usefulSets(sets, 250), small = usefulSets(sets, 3);
  check('which sets enter: K √(N/2) / σ of 1 or more, three points or more; a coarse set counts for a hot Jupiter and not for a small planet; the mass guessed from a radius is only for this choice',
    hot.used.map((x) => x.name).join() === 'fine,gaia' && small.used.map((x) => x.name).join() === 'fine' && small.left.length === 2 && /coarse/.test(small.left[0].why) && /fewer/.test(small.left[1].why)
      && Math.abs(hot.scores[1].score - 250 * Math.sqrt(15) / 900) < 0.01 && Math.abs(massGuess(1) * 317.83 - 1) < 1e-9 && Math.abs(massGuess(4) * 317.83 - 2.7 * 4 ** 1.3) < 1e-9 && massGuess(12) === 0.5 && massGuess(null) === null && jointFit(jp, { mstar: [1, 0.05], rstar: [1, 0.03] }, []).status === 'no velocities',
    `K 250 m/s: ${hot.scores.map((x) => `${x.name} ${x.score}`).join(', ')}; K 3 m/s: ${small.scores.map((x) => `${x.name} ${x.score}`).join(', ')}`);
}
// ---- 6. the shifts of a planet with timing variations: measured times, and a smooth curve for the transits without one ----
{
  const { timingShifts, SHIFT_CURVE_MIN } = await import('../src/core/surveyfit.js');
  let sd = 7; const r = () => { sd = (sd * 1103515245 + 12345) % 2147483648; return sd / 2147483648; }, g = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  const truth = (E) => 12 * Math.sin(2 * Math.PI * E / 37 + 0.4) + 3 * Math.sin(2 * Math.PI * E / 11 + 1), oc = [];
  for (let E = 0; E < 120; E += 3) { const err = E % 9 === 0 ? 6 : 0.8; oc.push({ product_epoch: E, oc_min: truth(E) + err * g(), err_min: err }); }
  const S = timingShifts(oc, Array.from({ length: 130 }, (_, i) => i - 5)); let worst = 0;
  for (const [E, v] of S.shifts) if (E % 3 !== 0) worst = Math.max(worst, Math.abs(v * 1440 - truth(E)));
  const few = timingShifts(oc.slice(0, SHIFT_CURVE_MIN - 1), Array.from({ length: 60 }, (_, i) => i));
  check('timing shifts: every third transit timed (two sinusoids of 12 and 3 min injected, a third of the times poor): the good times are kept, the poor ones and the untimed transits take the curve, within 2 min of the truth; nothing outside the measured span is shifted; under 20 times no curve is fitted',
    S.terms && Math.abs(S.terms[0].period_epochs / 37 - 1) < 0.03 && worst < 2 && S.measured >= 20 && S.curve >= 80 && S.unshifted === 12 && few.terms === null && few.curve === 0 && few.measured === SHIFT_CURVE_MIN - 1,
    `${S.measured} measured, ${S.curve} from the curve, ${S.unshifted} unshifted; periods ${S.terms ? S.terms.map((t) => t.period_epochs.toFixed(2)).join(' and ') : '-'} epochs (37 and 11 injected); worst error of the curve at an untimed transit ${worst.toFixed(2)} min`);
}

// ---- 7. one planet in two passbands (TESS and Kepler): the model of each band against batman's, and the fit of both
// against scipy's least squares with batman (test/make_multiband_reference.py) ----
{
  const { buildProblem } = await import('../src/core/model.js');
  const ref = JSON.parse(readFileSync(new URL('./multiband_reference.json', import.meta.url), 'utf8')), { products } = JSON.parse(readFileSync(new URL('./fixtures/survey/multiband_simulated.json', import.meta.url), 'utf8')), T = ref.true, D = ref.direct;
  { // the model itself: each band's limb darkening and exposure, on batman's own times
    const t = [...D[0].t, ...D[1].t], f = [...D[0].flux, ...D[1].flux], ep = [...D[0].t.map(() => 0), ...D[1].t.map(() => 1)];
    const data = { t: Float64Array.from(t), f: Float64Array.from(f), e: Float64Array.from(t, () => 1e-4), epoch: Int32Array.from(ep), segments: [{ exptime: D[0].exp_s / 86400, supersample: 1, band: 0 }, { exptime: D[1].exp_s / 86400, supersample: 21, band: 1 }] };
    const values = { rprs: T.rprs, inc: T.inc, per: T.per, tmid: T.t0 - 2457000, ecc: 0, omega: 90, mstar: T.mstar, rstar: T.rstar, mplanet: 0, ld0: D[0].u[0], ld1: D[0].u[1], 'ld0@band2': D[1].u[0], 'ld1@band2': D[1].u[1] };
    const one = [{ key: 'rprs', prior: { type: 'uniform', a: 0.01, b: 0.3 } }], d = buildProblem({ data, values, ldLaw: 'quadratic', kepler: true, free: one }).detail([T.rprs]), w = [0, 0];
    for (let i = 0; i < t.length; i++) w[ep[i]] = Math.max(w[ep[i]], Math.abs(d.transit[i] * d.base[i] - f[i]));
    // the second band given the first band's coefficients must then differ by far more (the bands are really used)
    const d1 = buildProblem({ data, values: { ...values, 'ld0@band2': D[0].u[0], 'ld1@band2': D[0].u[1] }, ldLaw: 'quadratic', kepler: true, free: one }).detail([T.rprs]); let w1 = 0;
    for (let i = 0; i < t.length; i++) if (ep[i] === 1) w1 = Math.max(w1, Math.abs(d1.transit[i] * d1.base[i] - f[i]));
    check('two bands in one model: each band equals batman with its own limb darkening (120 s within 0.1 ppm; 1,765 s exposures, 21 samples against batman\'s 301, within 10 ppm); the wrong band\'s coefficients are off by over 100 ppm', w[0] < 1e-7 && w[1] < 1e-5 && w1 > 1e-4, `${(w[0] * 1e6).toFixed(3)} and ${(w[1] * 1e6).toFixed(1)} ppm; wrong band ${(w1 * 1e6).toFixed(0)} ppm`);
  }
  const star = { mstar: ref.prior.mstar, rstar: ref.prior.rstar }, F = globalFit(products[0], star, { also: [{ product: products[1] }], maxSeconds: 1200 });
  const map = { rprs: 'rprs', inc: 'inc', per: 'per', t0: 't0', u1_tess: 'ld0', u2_tess: 'ld1', u1_kepler: 'ld0_band2', u2_kepler: 'ld1_band2', mstar: 'mstar', rstar: 'rstar' };
  // (T0: the fit quotes it at the middle of all the data, the reference at the TESS epoch, so its value is carried there by whole periods and its error is not compared)
  const rows = ref.names.map((n, i) => { const p = F.parameters[map[n]], s = 0.5 * (p.hi - p.lo); let v = p.median; if (n === 't0') v -= Math.round((v - ref.estimate[i]) / F.parameters.per.median) * F.parameters.per.median; return { n, d: (v - ref.estimate[i]) / ref.sigma[i], r: s / ref.sigma[i] }; });
  const truth = [T.rprs, T.inc, T.per, null, D[0].u[0], D[0].u[1], D[1].u[0], D[1].u[1], T.mstar, T.rstar].map((v, i) => (v === null ? 0 : (F.parameters[map[ref.names[i]]].median - v) / (0.5 * (F.parameters[map[ref.names[i]]].hi - F.parameters[map[ref.names[i]]].lo))));
  check('TESS and Kepler transits in one fit: every parameter within 0.5σ of scipy\'s least squares with batman, uncertainties within 30% of its, each band with its own limb darkening', F.status === 'ok' && F.converged && rows.every((x) => Math.abs(x.d) < 0.5 && (x.n === 't0' || (x.r > 0.7 && x.r < 1.3))), rows.map((x) => `${x.n} ${x.d >= 0 ? '+' : ''}${x.d.toFixed(2)}σ (${x.r.toFixed(2)})`).join(', ') + `; ${F.ncalls} calls, ${F.seconds.toFixed(0)} s`);
  check('the true values lie within 2.5σ; each band\'s χ² within 6 of the reference\'s; the bands are named with their windows', truth.every((x) => Math.abs(x) < 2.5) && F.bands.length === 2 && F.bands[0].label === 'TESS' && F.bands[1].label === 'Kepler' && F.bands[0].windows === ref.bands[0].windows && F.bands[1].windows === ref.bands[1].windows && F.bands.every((b, j) => Math.abs(b.chi2 - ref.chi2_band[j]) < 6),
    `χ² ${F.bands.map((b) => b.chi2.toFixed(1)).join(' and ')} (reference ${ref.chi2_band.map((v) => v.toFixed(1)).join(' and ')}); truth at ${truth.map((x) => x.toFixed(1)).join(', ')}σ`);
  // Kepler alone and both: the second mission must tighten the period (a baseline of eleven years)
  const A = globalFit(products[0], star, { maxSeconds: 600 }), sp = (X) => 0.5 * (X.parameters.per.hi - X.parameters.per.lo);
  check('the second mission tightens the period by more than ten times', A.status === 'ok' && sp(A) > 10 * sp(F), `TESS alone ± ${sp(A).toExponential(1)} d, both ± ${sp(F).toExponential(1)} d`);
  // a run cut short: one sample carries the weight, and percentiles of that would be an interval of zero width
  const cut = globalFit(products[0], star, { maxCalls: 3000 });
  check('a fit stopped with under 10 effective samples gives no intervals: status "no posterior", the best values only', cut.status === 'no posterior' && !cut.parameters && cut.converged === false && cut.effective_samples < 10 && cut.best.rprs > 0 && /no uncertainties/.test(cut.warnings.join(' ')),
    `${cut.status}, ${cut.effective_samples?.toFixed(1)} effective samples after ${cut.ncalls} calls`);
}
// ---- 8. every planet of one star in one fit (systemFit): each window models its own planet only (data.segments[s].planets
// of buildProblem), the star shared. Reference: test/make_systemfit_reference.py (two planets, batman, scipy's least squares) ----
{
  const ref = JSON.parse(readFileSync(new URL('./systemfit_reference.json', import.meta.url), 'utf8')), { products } = JSON.parse(readFileSync(new URL('./fixtures/survey/system_simulated.json', import.meta.url), 'utf8'));
  // (a) the mask, exactly: with c's transit put inside one of b's windows, the likelihood of both together with each window
  // modelling its own planet is the sum of the two single-planet likelihoods; with every planet in every window it is not
  const [Gb, Gc] = products.map((p) => globalData(p)), mid = 0.5 * (Gb.data.t[0] + Gb.data.t[Gb.data.segments.length ? 40 : 0]);
  const vb = { rprs: 0.06, inc: 87.6, per: 2.6311, tmid: 2459000.221 - 2457000, ecc: 0, omega: 90, ld0: 0.4, ld1: 0.25, mstar: 0.9, rstar: 0.85, mplanet: 0 }, vc = { ...vb, rprs: 0.032, inc: 88.6, per: 7.0473, tmid: mid };
  const one = (G, v) => buildProblem({ data: G.data, values: v, ldLaw: 'quadratic', kepler: true, free: [{ key: 'rprs', prior: { type: 'uniform', a: 0.001, b: 0.5 } }] }).loglike([v.rprs]);
  const cat = (A, B, T) => { const o = new T(A.length + B.length); o.set(A); o.set(B, A.length); return o; }, nb = Gb.data.segments.length;
  const both = (mask) => ({ t: cat(Gb.data.t, Gc.data.t, Float64Array), f: cat(Gb.data.f, Gc.data.f, Float64Array), e: cat(Gb.data.e, Gc.data.e, Float64Array), epoch: cat(Gb.data.epoch, Gc.data.epoch.map((x) => x + nb), Int32Array), regressors: [cat(Gb.data.regressors[0], Gc.data.regressors[0], Float64Array)],
    segments: [...Gb.data.segments.map((g) => ({ ...g, ...(mask ? { planets: [''] } : {}) })), ...Gc.data.segments.map((g) => ({ ...g, ...(mask ? { planets: ['c'] } : {}) }))] });
  const vs = { ...vb, 'rprs@c': vc.rprs, 'inc@c': vc.inc, 'per@c': vc.per, 'tmid@c': vc.tmid, 'ecc@c': 0, 'omega@c': 90, 'mplanet@c': 0 };
  const sys = (mask) => buildProblem({ data: both(mask), values: vs, ldLaw: 'quadratic', kepler: true, planets: ['', 'c'], free: [{ key: 'rprs', prior: { type: 'uniform', a: 0.001, b: 0.5 } }] }).loglike([vb.rprs]);
  const sum = one(Gb, vb) + one(Gc, vc), lm = sys(true), lu = sys(false);
  check('each window models its own planet: the system\'s ln L is the sum of the single planets\' (to 1e-9), and differs with every planet in every window', Math.abs(lm - sum) < 1e-9 * Math.abs(sum) && Math.abs(lu - sum) > 1, `ln L ${lm.toFixed(4)} against ${sum.toFixed(4)}; unmasked ${lu.toFixed(4)}`);
  // (b) the fit against least squares with batman
  const F = systemFit(products.map((product) => ({ product })), { mstar: ref.prior.mstar, rstar: ref.prior.rstar }), Rf = Object.fromEntries(ref.names.map((k, i) => [k, { v: ref.estimate[i], s: ref.sigma[i] }]));
  const ours = F.status === 'ok' ? { ...Object.fromEntries(F.planets.flatMap((p, j) => ['rprs', 'inc', 'per'].map((k) => [`${k}_${j}`, p.parameters[k]]))), u1: F.star.ld0, u2: F.star.ld1, mstar: F.star.mstar, rstar: F.star.rstar } : {};
  const rows = Object.entries(ours).map(([k, o]) => ({ k, d: (o.median - Rf[k].v) / Rf[k].s, ratio: 0.5 * (o.hi - o.lo) / Rf[k].s }));
  // (0.6σ: the inclination's posterior is cut at 90°, so its median sits off least squares' best value; on this
  // simulation b's is +0.56σ, every other parameter within 0.42σ)
  check('two planets of one star: every parameter within 0.6σ of scipy\'s least squares with batman, uncertainties within 40% of its', F.status === 'ok' && F.converged && rows.every((r) => Math.abs(r.d) < 0.6 && r.ratio > 0.6 && r.ratio < 1.4),
    `${rows.map((x) => `${x.k} ${x.d >= 0 ? '+' : ''}${x.d.toFixed(2)}σ (σ ratio ${x.ratio.toFixed(2)})`).join(', ')}; ${F.points} points, ${F.ncalls} calls, ${F.seconds?.toFixed(0)} s`);
  const tr = ref.planets.map((p) => [['rprs', p.rprs], ['inc', p.inc], ['per', p.per]]), truth = F.status === 'ok' ? tr.flatMap((L, j) => L.map(([k, v]) => { const q = F.planets[j].parameters[k]; return (v - q.median) / (v > q.median ? q.hi - q.median : q.median - q.lo); })) : [9];
  check('the true values lie within 2.5σ; one stellar density gives both planets\' a/R★', truth.every((x) => Math.abs(x) < 2.5) && F.planets.every((p) => Math.abs(p.parameters.ars.median / (215.032 * Math.cbrt(F.star.mstar.median * (p.parameters.per.median / 365.25) ** 2) / F.star.rstar.median) - 1) < 0.01),
    `truth at ${truth.map((x) => x.toFixed(1)).join(', ')}σ; a/R★ ${F.planets?.map((p) => p.parameters.ars.median.toFixed(2)).join(' and ')}`);
  // (d) bounds from each planet's own fit (sysfit.mjs passes ±10σ): Rp/R★ and P taken as given, T0 given five orbits
  // later and moved back to the fit's epoch, widened by five periods' band; a planet without them keeps the wide box
  if (F.status === 'ok') {
    const band = (x, n = 10) => { const h = 0.5 * (x.hi - x.lo); return [x.median - n * h, x.median + n * h]; }, P0 = F.planets[0].parameters, per = P0.per.median;
    const around = { rprs: band(P0.rprs), per: band(P0.per), t0: band(P0.t0).map((v) => v + 5 * per) };
    const B = systemFit([{ product: products[0], around }, { product: products[1] }], { mstar: ref.prior.mstar, rstar: ref.prior.rstar }, { maxCalls: 1500 });
    // the box is centred on the fit's own epoch (nE orbits from the product's T0), |k| orbits from the one given
    const b0 = B.planets[0].bounds, b1 = B.planets[1].bounds, nE = B.planets[0].nE, near = (a, b, tol = 1e-9) => Math.abs(a - b) < tol * Math.max(1, Math.abs(b));
    // (the given T0 carried by whole orbits to the fit's epoch, the product's orbit nE, whatever epoch the own fit reported it at)
    const m0 = 0.5 * (around.t0[0] + around.t0[1]), k = Math.round((products[0].ephemeris.tmid + nE * per - m0) / per), mid = m0 + k * per, half = 10 * 0.5 * (P0.t0.hi - P0.t0.lo) + Math.abs(k) * 0.5 * (around.per[1] - around.per[0]);
    const okT = Math.abs(0.5 * (b0.t0[0] + b0.t0[1]) - mid) < 1e-5 && near(0.5 * (b0.t0[1] - b0.t0[0]), half, 1e-3);
    check('bounds from a planet\'s own fit: Rp/R★ and P as given, T0 moved to the fit\'s epoch and widened by the period\'s band over the orbits between, the other planet unbounded',
      b0.from_own_fit && !b1.from_own_fit && near(b0.rprs[0], around.rprs[0]) && near(b0.rprs[1], around.rprs[1]) && near(b0.per[0], around.per[0]) && okT && b0.t0[0] < mid && b0.t0[1] > mid && b1.rprs[1] - b1.rprs[0] > 2 * (b0.rprs[1] - b0.rprs[0]),
      `Rp/R★ ${b0.rprs.map((v) => v.toFixed(4)).join('–')} (wide: ${b1.rprs.map((v) => v.toFixed(3)).join('–')}); T0 ±${(1440 * 0.5 * (b0.t0[1] - b0.t0[0])).toFixed(2)} min at orbit ${nE} of the product`);
  }
}
process.exit(ok ? 0 : 1);
