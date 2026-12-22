// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The assistant's timing and dynamics tools on a session document (src/assistant/ops.js: measureTimesOf,
// companionSearchOf, addCompanionInto, stabilityOf, setNbody) and the optional model terms the session api turns on
// (src/assistant/docApi.js enableKeys). References:
//   - injected transits with known mid-times: a sinusoidal timing variation of 1.5 min put into the light curve, measured
//     back from the epoch-labelled set and from the same points as one unlabelled light curve;
//   - the companion of the "nbody" example (simulated: 0.1036 M Jup at 5.3436 d), found again from planet b's times,
//     and the elements companionStart returns checked against a direct integration of them (dynamicalModel);
//   - the mutual Hill separation by hand (Gladman 1993) against stabilityOf;
//   - an injected Rossiter–McLaughlin anomaly (lambda = 35°): the likelihood of the session with lambda turned on peaks there;
//   - dilution: the depth of the model with dil = d is the undiluted depth over 1 + d.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { synthesize, combineEpochs } from '../src/core/data.js';
import { buildProblem } from '../src/core/model.js';
import { specFromSession, valuesFromSession, planetValuesOf, FORMAT } from '../src/core/session.js';
import { dynamicalModel } from '../src/core/nbody.js';
import { makeRng } from '../src/core/stats.js';
import * as ops from '../src/assistant/ops.js';
import { createDocApi } from '../src/assistant/docApi.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const rms = (a) => Math.sqrt(a.reduce((x, y) => x + y * y, 0) / a.length);
const pub = (p) => readFileSync(fileURLToPath(new URL('../public/' + p, import.meta.url)), 'utf8');

// ---- mid-transit times from a light curve with an injected timing variation -----------------------------------------
const PL = { rprs: 0.11, ars: 8.2, inc: 87.5, per: 3.21, tmid: 1.5, ecc: 0, omega: 0 }, LD = [0.42, 0.24], TREF = 2459000, NE = 24, AMP = 1.5 / 1440;
const ttv = (E) => AMP * Math.sin((2 * Math.PI * E) / 9.3), truth = [];
const parts = [];
for (let E = 0; E < NE; E++) {
  const tc = PL.tmid + E * PL.per + ttv(E); truth.push(tc + TREF);
  parts.push({ ...synthesize({ ...PL, tmid: tc, ld0: LD[0], ld1: LD[1] }, 'quadratic', { exptimeMin: 2, noisePpm: 700, baselineHr: 2.5, seed: 100 + E }), name: `night ${E}` });
}
const lc = combineEpochs(parts);
const doc = {
  format: FORMAT, version: 1, name: 'Injected', star: { teff: 5600, rstar: 1, mstar: 1 }, limb_darkening: { law: 'quadratic', mode: 'coeffs', coefficients: LD },
  planets: [{ letter: 'b', parameters: { ...PL, tmid: PL.tmid + TREF } }], kepler: false, time_reference: TREF,
  data: { light_curve: { name: 'injected', time: Array.from(lc.t, (x) => x + TREF), flux: Array.from(lc.f), flux_err: Array.from(lc.e), airmass: null, exposure_min: 2, epoch: Array.from(lc.epoch), epochs: lc.segments.map((s) => ({ name: s.name, airmass: false })) }, radial_velocity: [], timing: [] },
  fit: { use: { lc: true, rv: false, timing: false }, free: [], fixed: {}, priors: {}, sampler: { nlive: 200, seed: 1 } }, result: null,
};
{
  const t0 = Date.now(), m = ops.measureTimesOf(doc, {}), pulls = m.rows.map((r, i) => (r.time - truth[i]) / r.err);
  // the sinusoid's amplitude from the measured times, against a straight line in epoch (least squares on sin and cos of the known period)
  const E = m.rows.map((r) => r.epoch), y = m.rows.map((r) => r.time - (PL.tmid + TREF) - r.epoch * PL.per);
  let ss = 0, sy = 0; E.forEach((e, i) => { const s = Math.sin((2 * Math.PI * e) / 9.3); ss += s * s; sy += s * y[i]; });
  const amp = sy / ss;
  check('measureTimesOf: 24 injected transits with a 1.5 min sinusoidal timing variation come back within their errors',
    m.rows.length === NE && m.good === NE && m.rows.every((r, i) => r.epoch === i) && pulls.every((z) => Math.abs(z) < 4) && rms(pulls) > 0.5 && rms(pulls) < 1.5 && Math.abs(amp - AMP) < 0.25 / 1440 && m.text.split('\n').length === NE,
    `pull rms ${rms(pulls).toFixed(2)}, largest ${Math.max(...pulls.map(Math.abs)).toFixed(2)}; amplitude ${(amp * 1440).toFixed(2)} min (injected 1.50); median error ${(m.rows.map((r) => r.err).sort((a, b) => a - b)[NE >> 1] * 1440).toFixed(2)} min; ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  // the same points as one light curve without epoch labels, and with the period off by 20 s: the windows are still found
  const flat = JSON.parse(JSON.stringify(doc)); flat.data.light_curve.epoch = null; flat.data.light_curve.epochs = []; flat.planets[0].parameters.per = PL.per + 20 / 86400 / NE;
  const m2 = ops.measureTimesOf(flat, { planet: 'b' }), d2 = m2.rows.map((r, i) => (r.time - truth[i]) / r.err);
  check('measureTimesOf: the same light curve without epoch labels gives the same times', m2.rows.length === NE && d2.every((z) => Math.abs(z) < 4) && m2.rows.every((r, i) => Math.abs(r.time - m.rows[i].time) < 0.5 * r.err), `largest pull ${Math.max(...d2.map(Math.abs)).toFixed(2)}`);
  // a light curve without the transit of the planet: refused, with the reason
  const off = JSON.parse(JSON.stringify(doc)); off.planets[0].parameters.inc = 60;
  let msg = ''; try { ops.measureTimesOf(off, {}); } catch (e) { msg = e.message; }
  let msg2 = ''; try { ops.measureTimesOf({ ...doc, data: { ...doc.data, light_curve: null } }, {}); } catch (e) { msg2 = e.message; }
  check('measureTimesOf: a planet that does not transit, or no light curve, is refused with the reason', /does not transit/.test(msg) && /no light curve/.test(msg2), msg.slice(0, 60));
  // one deliberately empty night (flat, no transit): marked bad, left out of the timing text
  const bad = JSON.parse(JSON.stringify(doc)), L = bad.data.light_curve, R = makeRng(5);
  for (let i = 0; i < L.time.length; i++) if (L.epoch[i] === 7) L.flux[i] = 1 + 700e-6 * R.normal();
  const m3 = ops.measureTimesOf(bad, {}), r7 = m3.rows.find((r) => r.epoch === 7);
  check('measureTimesOf: a night without a transit is marked bad and left out of the list', r7 && r7.bad.length > 0 && m3.good === NE - 1 && m3.text.split('\n').length === NE - 1, r7 ? r7.bad.join(', ') : 'missing');
}

// ---- the companion search on the session: the nbody example without its companion ------------------------------------
{
  const ex = JSON.parse(pub('examples/results/nbody.json')); ex.result = null;
  const one = ops.removePlanet(ex, 'c').doc; delete one.nbody;
  const r = ops.companionSearchOf(one, { masses: [0.05, 0.1, 0.2], ratios: [1.87, 1.89, 1.91, 1.93, 1.95] });
  check('companionSearchOf: the injected companion (0.1036 M Jup at 5.3436 d) is found in planet b\'s 72 times', r.significant && r.refined && Math.abs(r.mass - 0.1036) < 0.02 && Math.abs(r.period - 5.3436) < 0.01 && r.delta_chi2 > 200 && r.n_times === 72,
    `${r.mass} M Jup at ${r.period} d, Δχ² ${r.delta_chi2}, ${r.simulations} simulations`);
  const a = ops.addCompanionInto(one, r), d = a.doc, tRef = d.time_reference;
  // the elements put into the session, integrated directly, reproduce the times to the chi-square the search reports
  const rows = d.data.timing.filter((x) => x.planet === 'b').sort((x, y) => x.time - y.time), sys = { mstar: d.star.mstar, rstar: d.star.rstar, epoch: d.nbody.epoch - tRef, planets: d.planets.map((p) => ({ ...p.parameters, tmid: p.parameters.tmid - tRef })) };
  const dm = dynamicalModel(sys, { timing: [{ planet: 0, t: rows.map((x) => x.time - tRef) }], event: 'conjunction', stepsPerOrbit: 20, exactSync: false });
  let c2 = 0; rows.forEach((x, i) => { c2 += ((x.time - tRef - dm.timing[0].model[i]) / x.err) ** 2; });
  check('addCompanionInto: the companion is planet c with the N-body model on, and a direct integration of the session\'s elements fits the times as the search said', a.letter === 'c' && d.planets.length === 2 && d.nbody.linear === true && a.free.join() === 'per@c,tmid@c,mplanet@c' && d.fit.use.timing && !d.fit.use.lc && dm.ok && Math.abs(c2 - r.chi2) < 0.05 * r.chi2 + 1,
    `χ² ${c2.toFixed(1)} by direct integration, ${r.chi2} from the search, ${r.chi2_no_companion} without a companion`);
  // and through the likelihood of the session (buildProblem), at the starting values
  const det = buildProblem({ ...specFromSession(d), free: [] }).detail([]);
  check('the session with the companion: buildProblem\'s chi-square at the starting values is the search\'s', det && Math.abs(det.chi2 - r.chi2) < 0.05 * r.chi2 + 1, det ? `χ² ${det.chi2.toFixed(1)}` : 'no model');
  let few = ''; try { ops.companionSearchOf({ ...one, data: { ...one.data, timing: one.data.timing.slice(0, 5) } }, {}); } catch (e) { few = e.message; }
  let nom = ''; { const x = JSON.parse(JSON.stringify(one)); delete x.planets[0].parameters.mplanet; try { ops.companionSearchOf(x, {}); } catch (e) { nom = e.message; } }
  check('companionSearchOf: fewer than eight times, or a planet without a mass, is refused as on the page', /at least eight/.test(few) && /needs the mass of planet b/.test(nom));
}

// ---- N-body switch and stability -----------------------------------------------------------------------------------
{
  const base = { format: FORMAT, version: 1, name: 'Pair', star: { teff: 5700, rstar: 1, mstar: 1 }, limb_darkening: { law: 'quadratic', mode: 'coeffs', coefficients: [0.4, 0.25] }, kepler: false, time_reference: 0,
    planets: [{ letter: 'b', parameters: { rprs: 0.1, ars: 8.8, inc: 89, per: 3, tmid: 0.2, ecc: 0, omega: 0 } }, { letter: 'c', parameters: { rprs: 0.05, ars: 14, inc: 89, per: 6, tmid: 1.1, ecc: 0, omega: 0 } }],
    data: { light_curve: null, radial_velocity: [], timing: [] }, fit: { use: { lc: false, rv: false, timing: false }, free: [], fixed: {}, priors: {}, sampler: {} }, result: null };
  let m1 = ''; try { ops.setNbody(base, { on: true }); } catch (e) { m1 = e.message; }
  const withM = JSON.parse(JSON.stringify(base)); withM.planets[0].parameters.mplanet = 1; withM.planets[1].parameters.mplanet = 0.3;
  const noStar = JSON.parse(JSON.stringify(withM)); delete noStar.star.mstar; let m2 = ''; try { ops.setNbody(noStar, { on: true }); } catch (e) { m2 = e.message; }
  const on = ops.setNbody(withM, { on: true, integrator: 'ias15', steps_per_orbit: 40, exact_sync: false }), spec = specFromSession(on.doc);
  let m3 = ''; try { ops.setNbody(withM, { on: true, integrator: 'euler' }); } catch (e) { m3 = e.message; }
  check('setNbody: planets without a mass and a star without one are refused; the integrator settings reach the model\'s specification',
    /planets b, c need a mass/.test(m1) && /star needs a mass/.test(m2) && /"wh"/.test(m3) && spec.nbody.integrator === 'ias15' && spec.nbody.stepsPerOrbit === 40 && spec.nbody.exactSync === false && Math.abs(spec.nbody.epoch - (0.2 - 1.5)) < 1e-9 && !ops.setNbody(on.doc, { on: false }).doc.nbody, m1.slice(0, 50));
  const s = ops.stabilityOf(withM, { orbits: 300 }), a1 = 1, a2 = 2 ** (2 / 3), hill = (a2 - a1) / (Math.cbrt((1.3 * 9.5458e-4) / 3) * (a1 + a2) / 2);
  const cross = JSON.parse(JSON.stringify(withM)); cross.planets[1].parameters.per = 3.3; cross.planets[1].parameters.ecc = 0.4;
  const sc = ops.stabilityOf(cross, { orbits: 0 });
  check('stabilityOf: the Hill separation is the hand value (Gladman 1993), MEGNO is 2 for the regular pair, crossing orbits are not stable',
    s.stable === true && Math.abs(s.pairs[0].separation_mutual_hill_radii / hill - 1) < 0.01 && Math.abs(s.integration.megno - 2) < 0.2 && s.integration.chaotic === false && sc.stable === false && sc.pairs[0].orbits_cross && sc.integration === null,
    `Δ = ${s.pairs[0].separation_mutual_hill_radii} (by hand ${hill.toFixed(3)}), MEGNO ${s.integration.megno}`);
}

// ---- optional terms through the session api --------------------------------------------------------------------------
{
  // Rossiter–McLaughlin: velocities through a transit made with lambda = 35°, vsini = 3 km/s; the session's likelihood peaks there
  const TR = 2459000, P0 = { rprs: 0.1, ars: 8, inc: 87, per: 4, tmid: TR + 2, ecc: 0, omega: 0, mplanet: 1 }, R = makeRng(11), g = () => R.normal();
  const t = Array.from({ length: 60 }, (_, i) => TR + 2 - 0.12 + (0.24 * i) / 59);
  const mk = (v) => ({ format: FORMAT, version: 1, name: 'RM', star: { teff: 6000, rstar: 1.1, mstar: 1.1 }, limb_darkening: { law: 'quadratic', mode: 'coeffs', coefficients: [0.4, 0.25] }, planets: [{ letter: 'b', parameters: { ...P0 } }], kepler: true, time_reference: TR,
    data: { light_curve: null, radial_velocity: [{ name: 'spec', time: t, velocity: v, velocity_err: t.map(() => 2) }], timing: [] }, fit: { use: { lc: false, rv: true, timing: false }, free: [], fixed: { rvlin: 0, rvquad: 0, 'jit@rv1': 0 }, priors: {}, sampler: {} }, result: null });
  const truthDoc = mk(t.map(() => 0)); truthDoc.fit.fixed.vsini = 3; truthDoc.fit.fixed.lambda = 35;
  const model = buildProblem({ ...specFromSession(truthDoc), free: [] }).detail([]).rv[0], vel = Array.from(model.model, (x) => x + 2 * g());
  const api = createDocApi({ session: mk(vel) });
  const before = api.state().parameters.map((p) => p.key);
  let refused = ''; try { createDocApi({ session: { ...mk(vel), data: { light_curve: null, radial_velocity: [], timing: [] }, fit: { use: { lc: false, rv: false, timing: false }, free: [], fixed: {}, priors: {}, sampler: {} } } }).enableKeys(['lambda']); } catch (e) { refused = e.message; }
  const notes = api.enableKeys(['lambda']); api.setValue('vsini', 3); api.setFree('lambda', true);
  const st = api.state(), prob = buildProblem(specFromSession(api.exportSession(false)));
  let best = -Infinity, at = 0; for (let l = -180; l <= 180; l += 1) { const ll = prob.loglike([l]); if (ll > best) { best = ll; at = l; } }
  check('enableKeys: lambda turns the Rossiter–McLaughlin term on where there are velocities, and the session\'s likelihood peaks at the injected 35°',
    !before.includes('lambda') && notes.length === 1 && st.parameters.some((p) => p.key === 'vsini' && p.value === 3) && st.parameters.some((p) => p.key === 'lambda' && p.free && p.prior.a === -180 && p.prior.b === 180) && Math.max(...Array.from(model.rm).map(Math.abs)) > 10 && Math.abs(at - 35) <= 6 && /needs radial velocities/.test(refused),
    `largest anomaly ${Math.max(...Array.from(model.rm).map(Math.abs)).toFixed(1)} m/s; likelihood peaks at λ = ${at}°`);

  // √e cos ω, √e sin ω replace ecc and omega and give the same orbit; dilution scales the depth by 1 / (1 + d); jitter per epoch
  const api2 = createDocApi({ session: (() => { const d = JSON.parse(JSON.stringify(doc)); d.planets[0].parameters.ecc = 0.3; d.planets[0].parameters.omega = 60; return d; })() });
  const d0 = buildProblem({ ...specFromSession(api2.exportSession(false)), free: [] }).detail([]), depth0 = 1 - Math.min(...d0.model);
  api2.enableKeys(['secosw']); const s2 = api2.state(), k2 = s2.parameters.map((p) => p.key), q = planetValuesOf(valuesFromSession(api2.exportSession(false)), '', false);
  api2.enableKeys(['dil', 'jitlc@3']); api2.setValue('dil', 0.5);
  const s3 = api2.state(), d1 = buildProblem({ ...specFromSession(api2.exportSession(false)), free: [] }).detail([]), depth1 = 1 - Math.min(...d1.model);
  let wrong = ''; try { api2.enableKeys(['jitlc@99']); } catch (e) { wrong = e.message; }
  check('enableKeys: secosw and sesinw stand in for ecc and omega with the same orbit; dil = 0.5 makes the transit 1.5 times shallower; the light-curve jitter is one key per epoch',
    k2.includes('secosw') && k2.includes('sesinw') && !k2.includes('ecc') && !k2.includes('omega') && Math.abs(q.ecc - 0.3) < 1e-4 && Math.abs(q.omega - 60) < 1e-2 && Math.abs(depth0 / depth1 - 1.5) < 0.01 && s3.parameters.filter((p) => /^jitlc@\d+$/.test(p.key)).length === NE && /one per epoch/.test(wrong),
    `e ${q.ecc.toFixed(4)}, ω ${q.omega.toFixed(2)}; depth ratio ${(depth0 / depth1).toFixed(3)}`);
}

process.exit(ok ? 0 : 1);
