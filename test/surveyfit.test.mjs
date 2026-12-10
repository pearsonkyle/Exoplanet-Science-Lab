// The survey's global fit (src/core/surveyfit.js) against batman and scipy (test/make_surveyfit_reference.py): a
// simulated product of 15 transits in three sectors, fitted here by nested sampling and there by least squares with
// the same priors. a/R★ is not sampled in either: it follows from Kepler's law with M★ and R★.
import { readFileSync } from 'node:fs';
import { globalFit, globalData, windowFits } from '../src/core/surveyfit.js';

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
process.exit(ok ? 0 : 1);
