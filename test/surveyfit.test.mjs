// The survey's global fit (src/core/surveyfit.js) against batman and scipy (test/make_surveyfit_reference.py): a
// simulated product of 15 transits in three sectors, fitted here by nested sampling and there by least squares with
// the same priors. a/R★ is not sampled in either: it follows from Kepler's law with M★ and R★.
import { readFileSync } from 'node:fs';
import { globalFit, globalData } from '../src/core/surveyfit.js';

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
process.exit(ok ? 0 : 1);
