// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Adaptive importance sampling (src/core/adaptis.js). References: Gaussian likelihoods under uniform priors, whose
// evidence and posterior moments are known in closed form (also cut by a prior edge, and two separate peaks), and the
// nested sampler (src/core/nested.js) on the same problems; and an N-body fit of transit times (the example ttvpair,
// whose injected masses are known) against its stored nested-sampling result.
import { adaptiveImportance } from '../src/core/adaptis.js';
import { MiniNest } from '../src/core/nested.js';
import { readFileSync } from 'node:fs';
import { runSession } from '../src/core/session.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const t0 = Date.now();
const moments = (r, k) => { let m = 0, v = 0; for (let i = 0; i < r.n; i++) m += r.weights[i] * r.samples[i * r.ndim + k]; for (let i = 0; i < r.n; i++) v += r.weights[i] * (r.samples[i * r.ndim + k] - m) ** 2; return [m, Math.sqrt(v)]; };
const nest = (p) => { const ns = new MiniNest({ ...p, nlive: 400, seed: 3 }); while (!ns.done) ns.step(50); return ns.result(); };

// ---- 1. a correlated Gaussian in five dimensions, priors a thousand widths across -------------------------------------------
{
  const d = 5, lo = -50, hi = 50, mu = [1.2, -3, 0.4, 7, -11], sig = [0.02, 0.5, 0.1, 0.03, 1.5], rho = 0.9;   // parameters 0 and 1 correlated
  const transform = (u, th) => { for (let i = 0; i < d; i++) th[i] = lo + (hi - lo) * u[i]; };
  const loglike = (th) => { const x = (th[0] - mu[0]) / sig[0], y = (th[1] - mu[1]) / sig[1]; let c = (x * x - 2 * rho * x * y + y * y) / (1 - rho * rho); for (let i = 2; i < d; i++) c += ((th[i] - mu[i]) / sig[i]) ** 2; return -0.5 * c; };
  const lnZ = 0.5 * d * Math.log(2 * Math.PI) + sig.reduce((s, v) => s + Math.log(v), 0) + 0.5 * Math.log(1 - rho * rho) - d * Math.log(hi - lo);
  const start = mu.map((m, i) => m + 3 * sig[i]), r = adaptiveImportance({ ndim: d, loglike, transform, start, seed: 1 });
  const mom = mu.map((_, k) => moments(r, k)), worstM = Math.max(...mom.map((m, k) => Math.abs(m[0] - mu[k]) / sig[k])), worstS = Math.max(...mom.map((m, k) => Math.abs(m[1] / sig[k] - 1)));
  let cxy = 0; for (let i = 0; i < r.n; i++) cxy += r.weights[i] * (r.samples[i * d] - mom[0][0]) * (r.samples[i * d + 1] - mom[1][0]); cxy /= mom[0][1] * mom[1][1];
  check('a correlated Gaussian in 5 dimensions under priors a thousand widths across, started 3σ off: ln Z within 3 of its errors and 0.05 of the closed form, means within 0.1σ, widths within 6%, the correlation within 0.03, converged',
    r.converged && Math.abs(r.logZ - lnZ) < Math.max(0.05, 3 * r.logZerr) && Math.abs(r.logZ - lnZ) < 0.05 && worstM < 0.1 && worstS < 0.06 && Math.abs(cxy - rho) < 0.03,
    `ln Z ${r.logZ.toFixed(3)} ± ${r.logZerr.toFixed(3)} (exact ${lnZ.toFixed(3)}); ${r.ncalls} calls, ${r.importance.rounds} rounds, effective sample ${r.ess.toFixed(0)} of ${r.n}; means off by ${worstM.toFixed(3)}σ, widths by ${(100 * worstS).toFixed(1)}%, ρ ${cxy.toFixed(3)}`);
  const n = nest({ ndim: d, loglike, transform });
  check('the nested sampler on the same problem agrees, and needs more than five times the likelihood calls', Math.abs(n.logZ - r.logZ) < 3 * Math.hypot(n.logZerr, r.logZerr) + 0.05 && n.ncalls > 5 * r.ncalls, `nested ln Z ${n.logZ.toFixed(3)} ± ${n.logZerr.toFixed(3)} in ${n.ncalls} calls; importance ${r.ncalls}`);
  const r0 = adaptiveImportance({ ndim: d, loglike, transform, seed: 2 });
  check('with no start (the prior median, hundreds of widths from the peak) the result is not passed off as converged unless it is right', !r0.converged || Math.abs(r0.logZ - lnZ) < 0.1, `${r0.converged ? 'converged' : 'not converged'}: ${r0.stopReason}, ln Z ${Number.isFinite(r0.logZ) ? r0.logZ.toFixed(2) : 'none'}`);
}
// ---- 2. a posterior cut by a prior edge (a mass that cannot be negative) ---------------------------------------------------
{
  const transform = (u, th) => { th[0] = 3 * u[0]; th[1] = -5 + 10 * u[1]; }, s = 0.4, loglike = (th) => -0.5 * ((th[0] / s) ** 2 + ((th[1] - 1) / 0.2) ** 2);
  const lnZ = Math.log(0.5 * Math.sqrt(2 * Math.PI) * s / 3) + Math.log(Math.sqrt(2 * Math.PI) * 0.2 / 10), r = adaptiveImportance({ ndim: 2, loglike, transform, start: [0.3, 1], seed: 5 }), m = moments(r, 0);
  const se = m[1] / Math.sqrt(r.ess);
  check('a half-Gaussian against the lower edge of its prior: ln Z within 0.03 of the closed form, the mean within 3 standard errors of σ√(2/π)', r.converged && Math.abs(r.logZ - lnZ) < 0.03 && Math.abs(m[0] - s * Math.sqrt(2 / Math.PI)) < 3 * se,
    `ln Z ${r.logZ.toFixed(3)} ± ${r.logZerr.toFixed(3)} (exact ${lnZ.toFixed(3)}); mean ${m[0].toFixed(4)} ± ${se.toFixed(4)} (exact ${(s * Math.sqrt(2 / Math.PI)).toFixed(4)}); ${r.ncalls} calls`);
}
// ---- 3. two separate peaks: what it finds is what it is started on ----------------------------------------------------------
{
  const transform = (u, th) => { th[0] = -10 + 20 * u[0]; th[1] = -10 + 20 * u[1]; }, g = (th, a, s) => -0.5 * (((th[0] - a) / s) ** 2 + (th[1] / s) ** 2), s = 0.1;
  const loglike = (th) => { const a = g(th, -4, s), b = g(th, 4, s) + Math.log(0.5), m = Math.max(a, b); return m + Math.log(Math.exp(a - m) + Math.exp(b - m)); };
  const one = Math.log(2 * Math.PI * s * s / 400), both = one + Math.log(1.5), r1 = adaptiveImportance({ ndim: 2, loglike, transform, start: [-4, 0], seed: 7 }), r2 = adaptiveImportance({ ndim: 2, loglike, transform, start: [-4, 0], starts: [[4, 0]], seed: 7 });
  let right = 0; for (let i = 0; i < r2.n; i++) if (r2.samples[i * 2] > 0) right += r2.weights[i];
  check('two peaks 80 widths apart, started on one: it returns that peak\'s evidence and says that it does not search; started on both: the whole evidence and the peaks\' shares (2/3, 1/3)',
    Math.abs(r1.logZ - one) < 0.05 && r1.warnings.some((w) => /does not search/.test(w)) && Math.abs(r2.logZ - both) < 0.05 && Math.abs(right - 1 / 3) < 0.04 && r2.importance.components === 2,
    `one start: ln Z ${r1.logZ.toFixed(3)} (that peak ${one.toFixed(3)}); two starts: ${r2.logZ.toFixed(3)} (both ${both.toFixed(3)}), share of the second ${right.toFixed(3)}`);
}
// ---- 4. a curved posterior: it must say so rather than pass a poor fit off ---------------------------------------------------
{
  const transform = (u, th) => { th[0] = -10 + 20 * u[0]; th[1] = -10 + 40 * u[1]; }, loglike = (th) => -0.5 * ((th[0] / 1.5) ** 2 + ((th[1] - th[0] * th[0]) / 0.15) ** 2);
  const lnZ = Math.log(2 * Math.PI * 1.5 * 0.15 / 800), r = adaptiveImportance({ ndim: 2, loglike, transform, start: [0, 0], seed: 9 });
  check('a banana (y = x² ± 0.15 over x = ±1.5): either the evidence is right within 0.1, or the result is marked not converged with the reason', r.converged ? Math.abs(r.logZ - lnZ) < 0.1 : r.warnings.some((w) => /nested sampler/.test(w)),
    `${r.converged ? 'converged' : 'not converged'}: ln Z ${r.logZ.toFixed(3)} ± ${r.logZerr.toFixed(3)} (exact ${lnZ.toFixed(3)}), effective sample ${r.ess.toFixed(0)} of ${r.n}, largest weight ${(100 * r.importance.max_weight).toFixed(1)}%, Pareto k ${r.importance.pareto_k.toFixed(2)}`);
}
// ---- 5. an N-body fit: two planets near 2:1, masses from their transit times (public/examples/ttvpair) -------------------------
{
  const doc = JSON.parse(readFileSync(new URL('../public/examples/results/ttvpair.json', import.meta.url), 'utf8')), truth = JSON.parse(readFileSync(new URL('../public/examples/ttvpair/truth.json', import.meta.url), 'utf8')), ref = doc.result;
  const out = await runSession({ ...doc, result: null, fit: { ...doc.fit, sampler: { ...(doc.fit.sampler || {}), method: 'importance', seed: 1 } } }, {}), q = out.session.result;
  const par = (r) => Object.fromEntries(r.parameters.map((p) => [p.key, p])), sg = (p) => 0.5 * (p.plus + p.minus), a = par(ref), b = par(q);
  const shift = Math.max(...Object.keys(a).map((k) => Math.abs(b[k].median - a[k].median) / sg(a[k]))), width = Math.max(...Object.keys(a).map((k) => Math.abs(sg(b[k]) / sg(a[k]) - 1)));
  check('the N-body fit of two planets\' transit times (4 free: both masses, the outer period and mid-time), started at the session\'s values: converged, medians within 0.2σ of the stored nested-sampling run, widths within 10%, ln Z within 0.5, in under a fifth of its likelihood calls',
    q.converged && shift < 0.2 && width < 0.1 && Math.abs(q.logZ - ref.logZ) < 0.5 && q.ncalls < ref.ncalls / 5,
    `${q.ncalls} calls against ${ref.ncalls}; largest shift ${shift.toFixed(2)}σ, widths within ${(100 * width).toFixed(0)}%; ln Z ${q.logZ.toFixed(2)} ± ${q.logZerr.toFixed(2)} against ${ref.logZ.toFixed(2)} ± ${ref.logZerr.toFixed(2)}; effective sample ${(100 * q.importance.ess_fraction).toFixed(0)}%, Pareto k ${q.importance.pareto_k.toFixed(2)}`);
  const mb = truth.planets ? truth.planets.map((p) => p.mplanet) : [truth.mplanet_b ?? truth.b?.mplanet, truth.mplanet_c ?? truth.c?.mplanet];
  if (mb.every((v) => v > 0)) check('and both injected masses are recovered within 2σ', Math.abs(b.mplanet.median - mb[0]) < 2 * sg(b.mplanet) && Math.abs(b['mplanet@c'].median - mb[1]) < 2 * sg(b['mplanet@c']), `b ${b.mplanet.median.toFixed(4)} ± ${sg(b.mplanet).toFixed(4)} (injected ${mb[0]}), c ${b['mplanet@c'].median.toFixed(4)} ± ${sg(b['mplanet@c']).toFixed(4)} (injected ${mb[1]})`);
  else console.log('info  truth.json holds no masses in a form read here: ' + Object.keys(truth).join(', '));
}
console.log(`${ok ? 'all passed' : 'FAILED'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
process.exit(ok ? 0 : 1);
