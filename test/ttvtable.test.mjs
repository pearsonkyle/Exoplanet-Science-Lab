// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The TTV look-up table (src/core/ttvtable.js). References: sinusoids injected here (the two-term fit), the analytic
// near-resonant formula of Lithwick, Xie & Wu 2012 (amplitude and super-period of the inner planet), nbody() called
// directly with physical units (the table is in mass ratios and inner periods), and a cell simulated directly against
// the table's interpolation.
// Eccentric companions: REBOUND (IAS15) transit times of the same three bodies, test/make_ttvecc_reference.py.
import { existsSync, readFileSync } from 'node:fs';
import { twoTermFit, ttvCell, buildTtvTable, packTtvTable, encodeTtvTable, readTtvTable, ttvFromTable, ttvPrior, ttvEstimate, ttvSearchGrid, ttvModeCurve, ttvCurveAt, lithwickInner, lithwickOuter, stackTtvTables, ttvLayer, ttvSubTable } from '../src/core/ttvtable.js';
import { nbody } from '../src/core/nbody.js';
import { rng } from '../src/core/lcprep.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const gauss = (u) => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
const MJ = 1047.5655, t0ms = Date.now();

// ---- 1. the two-term fit gives back what was put in ---------------------------------------------------------------------
{
  const u = rng(11), T0 = 2459000.3, P = 3.71234, A = [4.1 / 1440, 1.3 / 1440], PE = [23.7, 3.3], PH = [0.7, -1.9], sig = 0.25 / 1440;
  const E = [], T = []; for (let e = 0; e < 240; e++) { if (e > 60 && e < 110) continue; E.push(e); T.push(T0 + P * e + A[0] * Math.sin((2 * Math.PI * e) / PE[0] + PH[0]) + A[1] * Math.sin((2 * Math.PI * e) / PE[1] + PH[1]) + sig * gauss(u)); }
  const F = twoTermFit(E, T, E.map(() => sig)), a = F.terms[0], b = F.terms[1], dph = (x, y) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)));
  check('two sinusoids on a line with a gap and noise: periods within 0.5%, amplitudes within 6%, phases within 0.1 rad, the line\'s period to 2e-6 d, the residual at the noise',
    F.terms.length === 2 && Math.abs(a.period / PE[0] - 1) < 5e-3 && Math.abs(b.period / PE[1] - 1) < 5e-3 && Math.abs(a.amp / A[0] - 1) < 0.06 && Math.abs(b.amp / A[1] - 1) < 0.06 && dph(a.phase, PH[0]) < 0.1 && dph(b.phase, PH[1]) < 0.1 && Math.abs(F.per - P) < 2e-6 && Math.abs(F.rms / sig - 1) < 0.15 && F.explained > 0.98,
    `periods ${a.period.toFixed(2)}, ${b.period.toFixed(3)} (${PE.join(', ')}); amplitudes ${(a.amp * 1440).toFixed(2)}, ${(b.amp * 1440).toFixed(2)} min (4.1, 1.3); residual ${(F.rms * 1440).toFixed(2)} min (noise 0.25); explained ${(100 * F.explained).toFixed(1)}%`);
  const one = twoTermFit(E, E.map((e) => T0 + P * e + A[0] * Math.sin((2 * Math.PI * e) / PE[0])));
  check('one sinusoid alone: the second term is absent or under 2% of the first; too few times are refused', (one.terms.length === 1 || one.terms[1].amp < 0.02 * one.terms[0].amp) && (() => { try { twoTermFit([0, 1, 2, 3], [0, 1, 2, 3]); return false; } catch { return true; } })(), `${one.terms.length} term(s)`);
}

// ---- 2. cells against the analytic near-resonant formula ------------------------------------------------------------------
{
  const out = [];
  for (const [r, q] of [[2.06, 3e-5], [1.94, 3e-5], [1.545, 1e-5], [1.455, 1e-5], [2.08, 1e-4]]) {
    const c = ttvCell(1e-5, q, r), L = lithwickInner(1e-5, q, c.ratioMean);
    out.push({ r, q, c, L, da: c.a1 / L.amp - 1, dp: c.p1 / L.superPeriod - 1 });
  }
  check('near the 2:1 and 3:2 resonances (3 to 6% away, small masses) the slow term has the amplitude of Lithwick, Xie & Wu 2012 within 15% and their super-period within 3%',
    out.every((o) => o.c.status === 0 && o.L.valid && Math.abs(o.da) < 0.15 && Math.abs(o.dp) < 0.03), out.map((o) => `${o.r}: ${(100 * o.da).toFixed(1)}%, ${o.c.p1.toFixed(1)} against ${o.L.superPeriod.toFixed(1)} transits`).join('; '));
  const a = ttvCell(1e-5, 1e-5, 1.8), b = ttvCell(1e-5, 2e-5, 1.8);
  check('away from resonance the variations are proportional to the companion\'s mass (twice the mass: twice the amplitude within 3%)', Math.abs(b.amp / a.amp / 2 - 1) < 0.03, `ratio ${(b.amp / a.amp).toFixed(3)}`);
}

// ---- 3. one simulation stands for every star and period: nbody() in physical units ----------------------------------------
{
  const qi = 3e-5, qo = 1e-4, r = 1.62, c = ttvCell(qi, qo, r), ms = 0.47, P = 3.3;
  const sim = nbody({ mstar: ms, rstar: 0.5, planets: [{ per: P, tmid: 1, ecc: 0, omega: 90, inc: 90, mplanet: qi * ms * MJ }, { per: P * r, tmid: 1 + 0.25 * P * r, ecc: 0, omega: 90, inc: 90, mplanet: qo * ms * MJ }] }, { tEnd: 1 + 400.5 * P, transits: true });
  const tr = sim.transits[0], T = Array.from(tr.t.subarray(0, tr.n)), n = T.length; let sx = 0, sy = 0, sxx = 0, sxy = 0; T.forEach((v, i) => { sx += i; sy += v; sxx += i * i; sxy += i * v; });
  const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a0 = (sy - b * sx) / n, oc = T.map((v, i) => v - a0 - b * i), amp = 0.5 * (Math.max(...oc) - Math.min(...oc));
  check('a 0.47 M☉ star with a 3.3 d planet, integrated in days and Jupiter masses with the default step: O − C amplitude equals the cell\'s × the period within 1%', c.status === 0 && Math.abs(amp / (c.amp * P) - 1) < 0.01, `${(amp * 1440).toFixed(3)} min against ${(c.amp * P * 1440).toFixed(3)} min`);
  const ph = ttvCell(qi, qo, r, { phase: 0.75 });
  console.log(`info  the companion's starting phase: amplitude ${(100 * (ph.amp / c.amp - 1)).toFixed(1)}% different a half orbit later (the table holds one phase)`);
}

// ---- 4. a pair that does not stay ------------------------------------------------------------------------------------------
{
  const c = ttvCell(1e-5, 1e-3, 1.25);
  check('a Jupiter-mass companion at a period ratio of 1.25 is marked as not staying, with no numbers', c.status === 1 && !Number.isFinite(c.amp));
}

// ---- 5. a small table: packing, interpolation against a direct simulation, and the prior from a measured O − C --------------
{
  const T0 = buildTtvTable({ ratio: [1.42, 1.62, 21], qOut: [3e-6, 3e-4, 9], qIn: [3e-5] }), T = readTtvTable(JSON.parse(JSON.stringify(packTtvTable(T0, { built: 'test' }))));
  check('the table survives packing to JSON and reading back (4 significant figures)', T.status.length === 21 * 9 && T.status.every((s, i) => s === T0.status[i]) && Array.from(T.data.amp).every((v, i) => (Number.isNaN(v) && Number.isNaN(T0.data.amp[i])) || Math.abs(v / T0.data.amp[i] - 1) < 1e-3));
  const B = readTtvTable(encodeTtvTable(T0, { built: 'test' })), B64 = readTtvTable(Buffer.from(encodeTtvTable(T0)).toString('base64'));
  check('and the binary file (int16 of 2000 log10: 0.12% steps), read from bytes and from base64', B.built === 'test' && B.status.every((s, i) => s === T0.status[i]) && ['amp', 'p1', 'a1'].every((f) => Array.from(B.data[f]).every((v, i) => (Number.isNaN(v) && !(T0.data[f][i] > 0)) || Math.abs(v / T0.data[f][i] - 1) < 1.3e-3)) && B64.data.amp[7] === B.data.amp[7]);
  // off the grid, away from the 3:2 resonance: a 0.6 M☉ star, a 4.2 d planet, a companion of 20 Earth masses at ratio 1.587
  const sys = { mstar: 0.6, per: 4.2, mIn: 3e-5 * 0.6 * MJ, mOut: 20 / 317.828, ratio: 1.587 }, L = ttvFromTable(T, sys), d = ttvCell(3e-5, sys.mOut / (sys.mstar * MJ), sys.ratio);
  check('between cells, away from a resonance: the interpolated amplitude is within 15% of a simulation of that very system, its strongest period within 10% of one of the table\'s two (near ratio 1.59 the two terms are equal and change places)', L.inside && L.stable && Math.abs(L.amp / (d.amp * sys.per) - 1) < 0.15 && L.terms.some((t) => Math.abs(t.period_epochs / d.p1 - 1) < 0.1),
    `${(L.amp * 1440).toFixed(2)} min against ${(d.amp * sys.per * 1440).toFixed(2)} min; periods ${L.terms.map((t) => t.period_epochs.toFixed(1)).join(', ')} against ${d.p1.toFixed(1)} transits`);
  check('outside the grid the table says so', ttvFromTable(T, { ...sys, ratio: 2.2 }).inside === false && ttvFromTable(T, { ...sys, mOut: 5 }).inside === false);
  // a "measured" O − C: the companion at ratio 1.53 with 3e-5 of the star's mass, 120 transits with 20 s errors
  const u = rng(5), P = 4.2, truth = { ratio: 1.53, q: 3e-5 }, c = ttvCell(3e-5, truth.q, truth.ratio), sig = 20 / 86400;
  const E = Array.from({ length: 120 }, (_, i) => i), times = E.map((e) => 2459000 + P * e + P * (c.a1 * Math.sin((2 * Math.PI * e) / c.p1 + c.ph1) + c.a2 * Math.sin((2 * Math.PI * e) / c.p2 + c.ph2)) + sig * gauss(u));
  const F = twoTermFit(E, times, E.map(() => sig)), pr = ttvPrior(T, { per: P, mstar: 0.6, amp: F.amplitude, period_epochs: F.terms[0].period, mIn: 3e-5 * 0.6 * MJ });
  const mTrue = truth.q * 0.6 * MJ, hit = pr.modes.find((m) => truth.ratio >= m.ratio[0] - 1e-9 && truth.ratio <= m.ratio[1] + 1e-9 && mTrue >= m.mass_mjup[0] && mTrue <= m.mass_mjup[1]);
  check('the prior from a measured O − C: the two-term fit finds the slow period within 3%, and the matching cells hold the true companion (its period ratio and mass inside one group) while most of the grid is excluded',
    Math.abs(F.terms[0].period / c.p1 - 1) < 0.03 && !!hit && pr.cells > 0 && pr.cells < 0.3 * 21 * 9 && pr.mass_mjup[0] <= mTrue && pr.mass_mjup[1] >= mTrue,
    `${pr.cells} of ${21 * 9} cells in ${pr.modes.length} group(s): ${pr.modes.slice(0, 3).map((m) => `ratio ${m.ratio[0].toFixed(2)}–${m.ratio[1].toFixed(2)}, ${m.mass_mearth[0].toFixed(1)}–${m.mass_mearth[1].toFixed(1)} M⊕`).join('; ')} (true: ${truth.ratio}, ${(mTrue * 317.828).toFixed(1)} M⊕)`);
}

// ---- 6. the shipped table ---------------------------------------------------------------------------------------------------
{
  const f = new URL('../public/nbody/ttv_table.eslt', import.meta.url);
  if (!existsSync(f)) console.log('info  public/nbody/ttv_table.eslt is not built (node tools/nbody/build_ttv_table.mjs)');
  else {
    const T = readTtvTable(new Uint8Array(readFileSync(f))), ax = T.axes, n = T.status.length, okCells = T.status.reduce((a, v) => a + (v === 0), 0), gone = T.status.reduce((a, v) => a + (v === 1), 0);
    check('the shipped table covers period ratios 1.2 to 4.2 and 0.25 M⊕ around 1.5 M☉ to 1.5 MJ around 0.29 M☉, with no cell missing', ax.ratio[0] <= 1.2 && ax.ratio.at(-1) >= 4.2 - 1e-9 && ax.qOut[0] <= 0.25 / 317.828 / MJ / 1.5 * 1.01 && ax.qOut.at(-1) >= 1.5 / MJ / 0.29 && n === ax.ratio.length * ax.qOut.length * ax.qIn.length && okCells + gone > 0.999 * n,
      `${n} cells: ${okCells} with a result, ${gone} where the pair does not stay, ${n - okCells - gone} failed`);
    // three systems off the grid points against a direct simulation
    const rows = [];
    for (const s of [{ mstar: 1, per: 5, mIn: 0.03, mOut: 0.05, ratio: 1.731 }, { mstar: 0.5, per: 2.2, mIn: 0.02, mOut: 0.01, ratio: 2.213 }, { mstar: 1.2, per: 8.1, mIn: 1, mOut: 0.5, ratio: 2.357 }, { mstar: 0.95, per: 8.8, mIn: 0.29, mOut: 0.39, ratio: 3.413 }]) {
      const L = ttvFromTable(T, s), d = ttvCell(L.qIn, s.mOut / (s.mstar * MJ), s.ratio); rows.push({ s, L, d, da: L.amp / (d.amp * s.per) - 1 });
    }
    check('the shipped table read between its cells: amplitude within 20% of a direct simulation for four systems away from resonances', rows.every((x) => x.L.inside && x.L.stable && Math.abs(x.da) < 0.2), rows.map((x) => `ratio ${x.s.ratio}: ${(x.L.amp * 1440).toFixed(2)} min (${(100 * x.da).toFixed(0)}%)`).join('; '));
  }
}
// ---- 7. times in, bounds out: ttvEstimate and the search grid on the shipped table -------------------------------------------
{
  const f = new URL('../public/nbody/ttv_table.eslt', import.meta.url);
  if (existsSync(f)) {
    const T = readTtvTable(new Uint8Array(readFileSync(f))), ms = 0.8, P = 5.2, ratio = 1.53, mOut = 3e-5 * ms * MJ;
    const sim = nbody({ mstar: ms, rstar: 0.8, planets: [{ per: P, tmid: 2459000, ecc: 0, omega: 90, inc: 90, mplanet: 3e-5 * ms * MJ }, { per: P * ratio, tmid: 2459000 + 0.6 * P * ratio, ecc: 0, omega: 90, inc: 90, mplanet: mOut }] }, { tEnd: 2459000 + 150.5 * P, transits: true });
    const tr = sim.transits[0], tt = Array.from(tr.t.subarray(0, tr.n)).filter((_, i) => i % 3 !== 1), t0 = performance.now();
    const E = ttvEstimate(T, { times: tt, errs: tt.map(() => 15 / 86400), per: P, mstar: ms, mIn: 3e-5 * ms * MJ }), ms1 = performance.now() - t0, G = ttvSearchGrid(E.prior);
    const hit = E.prior.modes.find((m) => ratio >= m.ratio[0] - 1e-9 && ratio <= m.ratio[1] + 1e-9 && mOut >= m.mass_mjup[0] && mOut <= m.mass_mjup[1]);
    check('times of a simulated system (another starting phase than the table\'s, a third of the transits missing): a matching group holds the true companion, under 3% of the table matches, and the search grid spans it',
      !!hit && E.prior.cells < 0.03 * T.status.length / T.axes.qIn.length && E.beyond_errors === true && G.ratios[0] < ratio && G.ratios.at(-1) > ratio && G.masses[0] < mOut && G.masses.at(-1) > mOut,
      `${E.prior.cells} cells in ${E.prior.modes.length} groups, ${ms1.toFixed(0)} ms; the group: ratio ${hit ? hit.ratio.map((v) => v.toFixed(3)).join('–') : '?'}, ${hit ? hit.mass_mearth.map((v) => v.toFixed(1)).join('–') : '?'} M⊕ (true ${ratio}, ${(mOut * 317.828).toFixed(1)} M⊕); search grid ${G.ratios.length} ratios × ${G.masses.length} masses`);
    let threw = 0; for (const bad of [{ times: tt.slice(0, 5), per: P, mstar: ms }, { times: tt, mstar: ms }, { times: tt, per: P }]) { try { ttvEstimate(T, bad); } catch { threw++; } }
    check('too few times, no period and no stellar mass are refused', threw === 3);
    // an eccentric pair near 4:1 (WASP-148's): the circular table underestimates it, as documented
    const L = ttvFromTable(T, { mstar: 0.954, per: 8.8038, mIn: 0.29, mOut: 0.39, perOut: 34.52 });
    console.log(`info  WASP-148 c on a circular orbit (period ratio ${L.ratio.toFixed(2)}): the table gives ±${(L.amp * 1440).toFixed(1)} min; measured ±20 min, and ±30 min from the catalogue's eccentric orbits (docs/guide/validation.md)`);
    check('the table read for WASP-148 c on a circular orbit is small (under 3 min): the measured ±20 min needs its eccentricity, which the table does not hold', L.inside && L.amp * 1440 < 3);
  }
}
// ---- 8. an eccentric companion: cells against REBOUND, the eccentricity axis, the look-up and the prior ----------------------
{
  const R = JSON.parse(readFileSync(new URL('./ttvecc_reference.json', import.meta.url), 'utf8')), rows = [];
  for (const c of R.cases) {
    const T = c.times.map((t) => t / R.P), F = twoTermFit(T.map((_, i) => i), T, null), cell = ttvCell(c.q_in, c.q_out, c.ratio, { eOut: c.ecc });
    const near = (p) => F.terms.some((t) => Math.abs(t.period / p - 1) < 0.03);
    rows.push({ c, da: cell.amp / F.amplitude - 1, per: near(cell.p1), n: cell.transits === c.times.length });
  }
  check('cells with an eccentric companion (e 0.1 to 0.36, period ratios 1.7 to 3.92) against REBOUND IAS15 from the same elements: half range of O − C within 3%, the strongest period among REBOUND\'s two within 3%, the same number of transits',
    rows.every((x) => Math.abs(x.da) < 0.03 && x.per && x.n), rows.map((x) => `ratio ${x.c.ratio} e ${x.c.ecc}: ${(100 * x.da).toFixed(2)}%`).join('; ') + ` (REBOUND ${R.rebound})`);
  const w = R.cases[0], circ = ttvCell(w.q_in, w.q_out, w.ratio), ecc = ttvCell(w.q_in, w.q_out, w.ratio, { eOut: w.ecc });
  check('a giant near 4:1 (WASP-148 c\'s place): its eccentricity of 0.36 raises the inner planet\'s timing variation more than fifty-fold over a circular orbit', ecc.amp > 50 * circ.amp, `±${(circ.amp * 8.8038 * 1440).toFixed(1)} min circular, ±${(ecc.amp * 8.8038 * 1440).toFixed(0)} min at e = 0.36, for an 8.8 d planet`);
  // the orientation of the companion's orbit: the table holds periastron at 90°. Twelve companions, three other orientations each
  { let sd = 12345; const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296, rat = [];
    for (let i = 0; i < 12; i++) { const ratio = 1.3 + 2.8 * rnd(), e = [0.1, 0.2, 0.3, 0.4][i % 4], qo = 10 ** (-5 + 2 * rnd()), ref = ttvCell(3e-4, qo, ratio, { eOut: e, omegaOut: 90 }); if (ref.status !== 0) continue;
      for (const o of [0, 180, 270]) { const c = ttvCell(3e-4, qo, ratio, { eOut: e, omegaOut: o }); if (c.status === 0) rat.push(c.amp / ref.amp); } }
    const inside = (f) => rat.filter((v) => v < f && 1 / v < f).length / rat.length;
    check('another orientation of the companion\'s orbit changes the amplitude: within the factor 3 an eccentric cell is matched by for at least 3 in 4 of the orientations tried (12 companions at e 0.1 to 0.4, periastron at 0°, 180° and 270° against the table\'s 90°)', inside(3) >= 0.75 && rat.length >= 24,
      `${rat.length} cases: ${(100 * inside(2)).toFixed(0)}% within a factor 2, ${(100 * inside(3)).toFixed(0)}% within 3; from ${Math.min(...rat).toFixed(2)} to ${Math.max(...rat).toFixed(2)} times the tabulated amplitude (50 companions, 7 orientations: 78% and 89%)`); }

  // a small table with the axis: three eccentricities on one grid
  const spec = { ratio: [2.6, 2.8, 6], qOut: [3e-5, 3e-4, 4], qIn: [3e-5], orbits: 150 }, layers = [0, 0.2, 0.4].map((e) => buildTtvTable({ ...spec, eOut: e })), T = stackTtvTables(layers);
  const back = readTtvTable(encodeTtvTable(T)), n = layers[0].status.length, L1 = ttvLayer(back, 1);
  check('three eccentricities stacked along an axis survive the file: the axis, every status, every amplitude to 0.12%; a layer taken out is the table it was built as',
    back.axes.eOut.join() === '0,0.2,0.4' && back.status.length === 3 * n && back.status.every((v, i) => v === T.status[i]) && Array.from(T.data.amp).every((v, i) => !(v > 0) || Math.abs(back.data.amp[i] / v - 1) < 1.3e-3)
    && L1.eOut === 0.2 && L1.status.length === n && Array.from(layers[1].data.amp).every((v, i) => !(v > 0) || Math.abs(L1.data.amp[i] / v - 1) < 1.3e-3), `${back.status.length} cells`);
  const sub = ttvSubTable(layers[0], { ratio: [2.6, 2.72], qOut: [layers[0].axes.qOut[1]] }); let threw = false; try { ttvSubTable(layers[0], { ratio: [2.61] }); } catch { threw = true; }
  check('a table thinned to given axis values keeps those cells; a value off the axis is refused', sub.status.length === 2 && sub.data.amp[1] === layers[0].data.amp[3 * 4 + 1] && threw);
  const qT = layers[0].axes.qOut[1], p = { mstar: 1, per: 10, mIn: 3e-5 * MJ, mOut: qT * MJ, ratio: 2.68 }, at = (e) => ttvFromTable(T, { ...p, ecc: e }), d02 = ttvCell(3e-5, qT, 2.68, { eOut: 0.2, orbits: 150 });
  check('the look-up at a layer\'s eccentricity is that layer (a direct simulation of the cell, within 1%); between two layers the amplitude lies between theirs; beyond the last it says so',
    Math.abs(at(0.2).amp / (d02.amp * 10) - 1) < 0.01 && at(0.3).amp > Math.min(at(0.2).amp, at(0.4).amp) && at(0.3).amp < Math.max(at(0.2).amp, at(0.4).amp) && at(0.5).inside === false && at(0).amp < at(0.2).amp,
    `e 0, 0.2, 0.3, 0.4: ±${[0, 0.2, 0.3, 0.4].map((e) => (at(e).amp * 1440).toFixed(2)).join(', ')} min; direct at 0.2: ±${(d02.amp * 14400).toFixed(2)} min`);
  // times of a system with an eccentric companion: the circular layer cannot hold it, the eccentric one does
  const k = (2 * 6 + 3) * 4 + 2, obs = { per: 10, mstar: 1, amp: layers[1].data.amp[(3) * 4 + 2] * 10, period_epochs: layers[1].data.p1[3 * 4 + 2], mIn: 3e-5 * MJ }, pr = ttvPrior(T, obs), rT = layers[0].axes.ratio[3], mT = layers[0].axes.qOut[2] * MJ;
  const holds = (m) => rT >= m.ratio[0] - 1e-9 && rT <= m.ratio[1] + 1e-9 && mT >= m.mass_mjup[0] * 0.999 && mT <= m.mass_mjup[1] * 1.001, G = ttvSearchGrid({ ...pr, modes: pr.modes.filter((m) => m.ecc > 0) });
  check('the amplitude and period of a cell at e = 0.2: no group of the circular layer holds that companion, a group at e = 0.2 does; the groups carry their eccentricity and the search grid takes the largest group\'s',
    !pr.modes.some((m) => m.ecc === 0 && holds(m)) && pr.modes.some((m) => m.ecc === 0.2 && holds(m)) && pr.by_ecc.length === 3 && pr.by_ecc.reduce((a, b) => a + b.cells, 0) === pr.cells && G && G.ecc > 0 && G.omega === 90,
    pr.by_ecc.map((b) => `e ${b.ecc}: ${b.cells} cells`).join(', ') + `; search at e = ${G ? G.ecc : '?'}`);
  void k;
}

// ---- 8b. the orientation of the companion's orbit as a second axis ---------------------------------------------------------
{
  const spec = { ratio: [2.6, 2.8, 6], qOut: [3e-5, 3e-4, 4], qIn: [3e-5], orbits: 150 }, oms = [0, 90, 180, 270];
  const circ = buildTtvTable({ ...spec, eOut: 0 }), ecc = oms.map((o) => buildTtvTable({ ...spec, eOut: 0.3, omegaOut: o })), T = stackTtvTables([circ, ...ecc]), back = readTtvTable(encodeTtvTable(T)), n = circ.status.length;
  const same = (L, B) => Array.from(B.data.amp).every((v, i) => !(v > 0) || Math.abs(L.data.amp[i] / v - 1) < 1.3e-3) && L.status.every((v, i) => v === B.status[i]);
  check('tables at four orientations stacked on a second axis survive the file: axes e = 0, 0.3 and ω = 0, 90, 180, 270°, every layer the table it was built as, the circular table under each orientation, and the layer taken without an orientation is the one at 90°',
    back.axes.eOut.join() === '0,0.3' && back.axes.omegaOut.join() === '0,90,180,270' && back.status.length === 8 * n && oms.every((o, j) => same(ttvLayer(back, 1, j), ecc[j]) && ttvLayer(back, 1, j).omegaOut === o && same(ttvLayer(back, 0, j), circ)) && same(ttvLayer(back, 1), ecc[1]), `${back.status.length} cells`);
  const qT = circ.axes.qOut[1], p = { mstar: 1, per: 10, mIn: 3e-5 * MJ, mOut: qT * MJ, ratio: 2.68, ecc: 0.3 }, at = (o) => ttvFromTable(T, { ...p, omega: o }), d270 = ttvCell(3e-5, qT, 2.68, { eOut: 0.3, omegaOut: 270, orbits: 150 }), d315 = ttvCell(3e-5, qT, 2.68, { eOut: 0.3, omegaOut: 315, orbits: 150 });
  const lo = Math.min(at(270).amp, at(0).amp), hi = Math.max(at(270).amp, at(0).amp), none = ttvFromTable(T, p);
  check('the look-up at a tabulated orientation is that layer (a direct simulation, within 1%); at 315° it lies between the layers at 270° and 0° (the axis is periodic); without an orientation it answers for 90° and gives the range over all four',
    Math.abs(at(270).amp / (d270.amp * 10) - 1) < 0.01 && at(315).amp >= lo && at(315).amp <= hi && at(315).omega_layers.join() === '270,0'
    && Math.abs(none.amp / at(90).amp - 1) < 1e-9 && none.amp_range[0] <= Math.min(...oms.map((o) => at(o).amp)) * 1.0001 && none.amp_range[1] >= Math.max(...oms.map((o) => at(o).amp)) * 0.9999 && at(-90).amp === at(270).amp,
    `ω 0, 90, 180, 270: ±${oms.map((o) => (at(o).amp * 1440).toFixed(1)).join(', ')} min; at 315° ±${(at(315).amp * 1440).toFixed(1)} min from the table, ±${(d315.amp * 14400).toFixed(1)} min simulated: between orientations the table is a guide, not a value (40 companions: the mean of the neighbours is within a factor 2 in 88%)`);
  // a companion at ω = 270°: its amplitude and period looked up; the group that holds it carries that orientation, and the search grid takes it
  const c = 3 * 4 + 2, obs = { per: 10, mstar: 1, amp: ecc[3].data.amp[c] * 10, period_epochs: ecc[3].data.p1[c], mIn: 3e-5 * MJ }, pr = ttvPrior(T, obs), rT = circ.axes.ratio[3], mT = circ.axes.qOut[2] * MJ;
  const holds = (m) => rT >= m.ratio[0] - 1e-9 && rT <= m.ratio[1] + 1e-9 && mT >= m.mass_mjup[0] * 0.999 && mT <= m.mass_mjup[1] * 1.001, hit = pr.modes.filter((m) => m.ecc === 0.3 && m.omega === 270 && holds(m)), G = ttvSearchGrid({ ...pr, modes: hit });
  check('the amplitude and period of a cell at e = 0.3, ω = 270°: a group tagged with that eccentricity and orientation holds the companion, the circular layer is counted once, cells match within a factor 2 (not 3) when the table has the orientations, and the search grid carries e and ω',
    hit.length > 0 && pr.by_layer.length === 5 && pr.by_layer.filter((b) => b.ecc === 0).length === 1 && pr.omegas.join() === '0,90,180,270' && G.ecc === 0.3 && G.omega === 270 && pr.modes.every((m) => m.ecc === 0 ? m.omega === undefined : oms.includes(m.omega))
    && ttvPrior(T, obs, { ampFactor: 3 }).cells >= pr.cells, pr.by_layer.map((b) => `e ${b.ecc}${b.omega === null ? '' : ` ω ${b.omega}°`}: ${b.cells}`).join('; '));
}

// ---- 9. the shipped table of eccentric companions ------------------------------------------------------------------------------
{
  const f = new URL('../public/nbody/ttv_table_ecc.eslt', import.meta.url), fc = new URL('../public/nbody/ttv_table.eslt', import.meta.url);
  if (existsSync(f) && existsSync(fc)) {
    const T = readTtvTable(new Uint8Array(readFileSync(f))), C = readTtvTable(new Uint8Array(readFileSync(fc))), oms = T.axes.omegaOut || [90], n = T.status.length / (T.axes.eOut.length * oms.length), cntOf = (j) => T.axes.eOut.map((_, k) => ttvLayer(T, k, j).status.reduce((a, v) => a + (v === 0), 0)), cnts = oms.map((_, j) => cntOf(j)), cnt = cnts[Math.max(0, oms.indexOf(90))];
    check('the shipped table of eccentric companions: e = 0, 0.1, 0.2, 0.3, 0.4 at ω = 0, 90, 180, 270° on period ratios 1.2 to 4.196, no cell failed, fewer pairs stay as the eccentricity grows, and its circular layer is the circular table\'s cells',
      T.axes.eOut.join() === '0,0.1,0.2,0.3,0.4' && oms.join() === '0,90,180,270' && n === 41964 && cnts.every((c) => c[0] === cnts[0][0] && c.every((v, i) => !i || v < c[i - 1])) && T.axes.ratio[0] === 1.2 && Math.abs(T.axes.ratio.at(-1) - 4.196) < 1e-6 && !T.status.some((v) => v > 1) && cnt.every((v, i) => !i || v < cnt[i - 1])
      && [[0, 10, 3], [1, 300, 20], [2, 537, 25]].every(([i, r, q]) => { const a = ttvLayer(T, 0).data.amp[(i * T.axes.ratio.length + r) * T.axes.qOut.length + q], L = ttvFromTable(C, { mstar: 1, per: 1, mIn: T.axes.qIn[i] * MJ, mOut: T.axes.qOut[q] * MJ, ratio: T.axes.ratio[r] }); return !(a > 0) || Math.abs(L.amp / a - 1) < 2e-3; }),
      `${T.status.length} cells, ${n} a layer; with a result: ${cnts.map((c, j) => `ω ${oms[j]}°: ${c.join(', ')}`).join('; ')}`);
    // WASP-148: b (8.8038 d, 0.29 MJ) and c (34.52 d, 0.39 MJ, e = 0.36) around 0.954 M☉; b's measured timing is ±20 min
    const p = { mstar: 0.954, per: 8.8038, mIn: 0.29, mOut: 0.39, perOut: 34.52 }, a0 = ttvFromTable(T, { ...p, ecc: 0 }), a36 = ttvFromTable(T, { ...p, ecc: 0.36 });
    const q148 = (m) => m / (0.954 * MJ), d36 = ttvCell(q148(0.29), q148(0.39), 34.52 / 8.8038, { eOut: 0.36 }).amp * 8.8038 * 1440;
    check('WASP-148 c from the table: under 3 min on a circular orbit; at its catalogued eccentricity of 0.36, read between the layers at 0.3 and 0.4, within 15% of a direct simulation of that companion at the table\'s orientation, and within a factor 4 of the ±20 min measured (c\'s own orientation is another)', a0.inside && a0.amp * 1440 < 3 && a36.inside && a36.stable && Math.abs(a36.amp * 1440 / d36 - 1) < 0.15 && a36.amp * 1440 > 20 / 4 && a36.amp * 1440 < 80,
      `±${(a0.amp * 1440).toFixed(1)} min at e = 0, ±${(a36.amp * 1440).toFixed(0)} min at e = 0.36 from the table, ±${d36.toFixed(0)} min simulated directly (measured ±20; the catalogue's orbits integrated ±30)`);
    const pr = ttvPrior(T, { per: 8.8038, mstar: 0.954, amp: 20 / 1440, period_days: 460, mIn: 0.29 }), hit = pr.modes.filter((m) => m.ecc > 0 && 3.921 >= m.ratio[0] - 0.01 && 3.921 <= m.ratio[1] + 0.01 && 0.39 >= m.mass_mjup[0] && 0.39 <= m.mass_mjup[1]);
    check('WASP-148 b\'s measured timing (±20 min every 460 d) looked up: a group at e ≥ 0.2 holds c (period ratio 3.92, 0.39 MJ), and no circular group does', hit.length > 0 && !pr.modes.some((m) => m.ecc === 0 && 3.921 >= m.ratio[0] - 0.01 && 3.921 <= m.ratio[1] + 0.01 && 0.39 >= m.mass_mjup[0] && 0.39 <= m.mass_mjup[1]),
      hit.map((m) => `e ${m.ecc}: ratio ${m.ratio.map((v) => v.toFixed(2)).join('–')}, ${m.mass_mjup.map((v) => v.toFixed(2)).join('–')} MJ`).join('; ') || 'none');
  } else console.log('info  public/nbody/ttv_table_ecc.eslt is not built: node tools/nbody/build_ttv_table.mjs (see its header)');
}
// ---- 10. a table companion's curve over measured times -------------------------------------------------------------------------
{
  const fc = new URL('../public/nbody/ttv_table.eslt', import.meta.url);
  if (existsSync(fc)) {
    // reference: nbody() transit times of a 30 M⊕ companion at period ratio 1.9 (away from 3:2 and 2:1, where a cell's
    // terms change from one cell to the next), started at an arbitrary place on its
    // orbit (0.61), seen as TESS would: three seasons of 6 transits, 0.5 min noise. The table's group that holds it, with
    // the two phases fitted, follows those times; a group elsewhere (another O − C period) does not.
    const C = readTtvTable(new Uint8Array(readFileSync(fc))), ms = 1, P = 8, ratio = 1.9, mOut = 30 / 317.828, mIn = 0.3;
    const sim = nbody({ mstar: ms, rstar: 1, planets: [{ per: P, tmid: 4, ecc: 0, omega: 90, inc: 90, mplanet: mIn }, { per: P * ratio, tmid: 4 + 0.61 * P * ratio, ecc: 0, omega: 90, inc: 90, mplanet: mOut }] }, { tEnd: 4 + 200.5 * P, transits: true, stepsPerOrbit: 20, exactSync: false });
    const tr = sim.transits[0], u = rng(11), gauss = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
    const ep = [...Array(6).keys(), ...Array(6).keys()].map((k, i) => k + (i < 6 ? 0 : 90)).concat([...Array(6).keys()].map((k) => k + 180)), times = ep.map((e) => tr.t[e] + 0.5 * gauss() / 1440);
    const F = twoTermFit(ep, times, null, { terms: 1 }), lineOc = ep.map((e, i) => (times[i] - (F.t0 + F.per * e)) * 1440), all = twoTermFit(Array.from({ length: tr.n }, (_, i) => i), Array.from(tr.t.subarray(0, tr.n)), null);
    const here = { ratio: [ratio - 0.01, ratio + 0.01], mass_mjup: [mOut / 1.2, mOut * 1.2] }, off = { ratio: [1.69, 1.71], mass_mjup: [mOut / 1.2, mOut * 1.2] };
    const sys = { mstar: ms, per: P, mIn }, c = ttvModeCurve(C, sys, here, ep, lineOc, ep.map(() => 1)), d = ttvModeCurve(C, sys, off, ep, lineOc, ep.map(() => 1));
    const dense = Array.from({ length: tr.n }, (_, i) => ttvCurveAt(c, i)), simOc = Array.from({ length: tr.n }, (_, i) => (tr.t[i] - (all.t0 + all.per * i)) * 1440);
    const ampSim = 0.5 * (Math.max(...simOc) - Math.min(...simOc)), ampCurve = 0.5 * (Math.max(...dense.map((v, i) => v - c.offset_min - c.slope_min * i)) - Math.min(...dense.map((v, i) => v - c.offset_min - c.slope_min * i)));
    check('a table companion drawn over measured times: the group that holds the simulated companion follows 18 noisy transits in three seasons (scatter under a third of that about a line) with the simulation\'s amplitude within 30%; a group at another period ratio does not; the curve is the sum of its stored terms',
      c && d && c.rms_min < 0.33 * c.rms_line_min && d.rms_min > 2 * c.rms_min && Math.abs(ampCurve / ampSim - 1) < 0.3 && Math.abs(ttvCurveAt(c, 3) - (c.offset_min + 3 * c.slope_min + c.terms.reduce((s, t) => s + t.amp_min * Math.sin((6 * Math.PI) / t.period_epochs + t.phase), 0))) < 1e-9 && ttvModeCurve(C, sys, { ratio: [9, 9.1], mass_mjup: [1, 2] }, ep, lineOc) === null,
      `scatter about a line ${c.rms_line_min} min, about the group's curve ${c.rms_min} min, about the other group's ${d.rms_min} min; amplitude ±${ampCurve.toFixed(1)} min against ±${ampSim.toFixed(1)} simulated; terms ${c.terms.map((t) => `±${t.amp_min} min every ${t.period_epochs} transits`).join(', ')}`);
  }
}
// ---- an inner companion: the transiting planet is the outer body (public/nbody/ttv_table_inner.eslt) -------------------------
// References: Lithwick, Xie & Wu 2012 for the OUTER planet of a pair (their V', lithwickOuter); nbody() in days and Jupiter
// masses; a companion simulated at another starting phase; TOI-1408 b's measured O − C against the catalogued c.
{
  // the O − C of planets[0] from nbody() in physical units: half the peak-to-peak about a straight line (days) and the times
  const direct = (ms, P, mPl, mComp, ratio, phase, nOrb, e = 0, w = 90) => {
    const sim = nbody({ mstar: ms, rstar: 1, planets: [{ per: P, tmid: 1, ecc: 0, omega: 90, inc: 90, mplanet: mPl }, { per: P * ratio, tmid: 1 + phase * P * ratio, ecc: e, omega: w, inc: 90, mplanet: mComp }] }, { tEnd: 1 + (nOrb + 0.5) * P, transits: true });
    const tr = sim.transits[0], T = Array.from(tr.t.subarray(0, tr.n)), n = T.length; let sx = 0, sy = 0, sxx = 0, sxy = 0; T.forEach((v, i) => { sx += i; sy += v; sxx += i * i; sxy += i * v; });
    const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a0 = (sy - b * sx) / n, oc = T.map((v, i) => v - a0 - b * i);
    return { ok: sim.ok, n, T, amp: 0.5 * (Math.max(...oc) - Math.min(...oc)) };
  };
  // (a) cells near the 1:2 and 2:3 commensurabilities against the analytic amplitude of the outer planet
  const out = [], far = [];
  for (const [r, q] of [[0.485, 3e-5], [0.515, 3e-5], [0.53, 3e-5], [0.647, 1e-5], [0.655, 1e-5], [0.48, 1e-4]]) { const c = ttvCell(1e-5, q, r), L = lithwickOuter(1e-5, q, c.ratioMean); out.push({ r, c, L, da: c.a1 / L.amp - 1, dp: c.p1 / L.superPeriod - 1 }); }
  check('an inner companion near 1:2 and 2:3 (2 to 6% away, small masses): the slow term of the OUTER planet\'s O − C has the amplitude of Lithwick, Xie & Wu 2012 (their outer planet) within 15% and their super-period within 3%',
    out.every((o) => o.c.status === 0 && o.c.transits >= 400 && o.L.valid && Math.abs(o.da) < 0.15 && Math.abs(o.dp) < 0.03), out.map((o) => `${o.r}: ${(100 * o.da).toFixed(1)}%, ${o.c.p1.toFixed(1)} against ${o.L.superPeriod.toFixed(1)} transits`).join('; '));
  // where the formula is not enough: the side of 2:3 toward 3:4. Sampled at the outer planet's transits its chopping at
  // twice the synodic frequency falls exactly on the super-period, and the formula holds the resonant term only: the excess
  // grows with the distance from 2:3 and does not depend on the masses (so it is not the integration). Close to the
  // resonance a second, mass-dependent excess appears (orbits started circular carry a free eccentricity ~ μ/Δ).
  for (const [r, q] of [[0.672, 1e-6], [0.68, 1e-6], [0.687, 1e-6], [0.687, 1e-7], [0.672, 1e-5]]) { const c = ttvCell(q, q, r), L = lithwickOuter(q, q, c.ratioMean); far.push(`${r} at m/M★ ${q}: ${(100 * (c.a1 / L.amp - 1)).toFixed(1)}%`); }
  console.log(`info  beyond 2:3 (toward 3:4) the simulated slow term is larger than the formula's (both planets of the mass ratio given): ${far.join('; ')}`);
  const a = ttvCell(1e-5, 1e-5, 0.57), b = ttvCell(1e-5, 2e-5, 0.57);
  check('an inner companion away from resonance: twice the companion mass gives twice the amplitude within 3%', a.status === 0 && Math.abs(b.amp / a.amp / 2 - 1) < 0.03, `ratio ${(b.amp / a.amp).toFixed(3)}`);
  // (b) one cell in physical units
  { const qt = 3e-4, qc = 1e-4, r = 0.58, c = ttvCell(qt, qc, r), ms = 0.47, P = 7.3, d = direct(ms, P, qt * ms * MJ, qc * ms * MJ, r, 0.25, 400);
    check('an inner companion, a 0.47 M☉ star and a 7.3 d transiting planet integrated in days and Jupiter masses with the default step: O − C amplitude equals the cell\'s × the period within 1%; the cell holds 401 transits of the outer planet', c.status === 0 && c.transits === 401 && d.n === 401 && Math.abs(d.amp / (c.amp * P) - 1) < 0.01, `${(d.amp * 1440).toFixed(3)} min against ${(c.amp * P * 1440).toFixed(3)} min`); }
  check('a Jupiter-mass companion just inside (period ratio 0.8) is marked as not staying', ttvCell(1e-5, 1e-3, 0.8).status === 1);

  const f = new URL('../public/nbody/ttv_table_inner.eslt', import.meta.url), fo = new URL('../public/nbody/ttv_table.eslt', import.meta.url);
  if (!existsSync(f)) console.log('info  public/nbody/ttv_table_inner.eslt is not built (node tools/nbody/build_ttv_table.mjs --inner)');
  else {
    const T = readTtvTable(new Uint8Array(readFileSync(f))), ax = T.axes, n = T.status.length, okCells = T.status.reduce((s, v) => s + (v === 0), 0), gone = T.status.reduce((s, v) => s + (v === 1), 0);
    const step = (v) => { const i = ax.ratio.findIndex((x) => x >= v - 1e-9); return ax.ratio[i + 1] - ax.ratio[i]; };
    check('the shipped inner table: header companion "inner", period ratios 1/4.2 to 1/1.2 (0.0005 apart at 1:2, 3:5 and 2:3), the outer table\'s masses, no cell missing',
      T.companion === 'inner' && ax.ratio[0] <= 1 / 4.2 + 1e-9 && ax.ratio.at(-1) >= 1 / 1.2 - 1e-9 && ax.ratio.at(-1) < 1 && [0.5, 0.6, 0.6665].every((v) => Math.abs(step(v) - 0.0005) < 1e-6) && ax.qOut.length === 51 && Math.abs(ax.qOut[0] / 5e-7 - 1) < 1e-5 && Math.abs(ax.qOut.at(-1) / 7.2e-3 - 1) < 1e-5 && ax.qIn.join() === '0.000003,0.00003,0.0003,0.003' && n === ax.ratio.length * 51 * 4 && okCells + gone === n,
      `${n} cells (${ax.ratio.length} ratios × 51 × 4): ${okCells} with a result, ${gone} where the pair does not stay, ${n - okCells - gone} failed`);
    // (b) read between its cells against nbody() in physical units, away from the commensurabilities
    const rows = [];
    for (const s of [{ mstar: 1, per: 9.1, mIn: 0.03, mOut: 0.05, ratio: 0.5713 }, { mstar: 0.5, per: 6.4, mIn: 0.02, mOut: 0.01, ratio: 0.4317 }, { mstar: 1.2, per: 12.3, mIn: 1, mOut: 0.5, ratio: 0.3862 }, { mstar: 0.95, per: 30.1, mIn: 0.29, mOut: 0.39, ratio: 0.2931 }, { mstar: 0.8, per: 5.5, mIn: 0.25, mOut: 0.02, ratio: 0.7207 }]) {
      const L = ttvFromTable(T, s), qL = L.qIn * s.mstar * MJ, d = direct(s.mstar, s.per, qL, s.mOut, s.ratio, 0.25, 400), own = direct(s.mstar, s.per, s.mIn, s.mOut, s.ratio, 0.25, 400);
      rows.push({ s, L, d, da: L.amp / d.amp - 1, dOwn: L.amp / own.amp - 1 });
    }
    check('the inner table read between its cells: the O − C amplitude of the transiting (outer) planet within 20% of nbody() in days and Jupiter masses for five systems away from resonances; results tagged inner',
      rows.every((x) => x.L.inside && x.L.stable && x.L.inner === true && x.d.ok && Math.abs(x.da) < 0.2), rows.map((x) => `ratio ${x.s.ratio}: ${(x.L.amp * 1440).toFixed(2)} min against ${(x.d.amp * 1440).toFixed(2)} (${(100 * x.da).toFixed(0)}%; with the planet's own mass and not the layer's ${(100 * x.dOwn).toFixed(0)}%)`).join('; '));
    check('outside the inner grid the table says so, and the aliases mCompanion, perCompanion and mPlanet read the same cell', ttvFromTable(T, { ...rows[0].s, ratio: 1.6 }).inside === false && ttvFromTable(T, { ...rows[0].s, ratio: 0.2 }).inside === false && ttvFromTable(T, { mstar: 1, per: 9.1, mPlanet: 0.03, mCompanion: 0.05, perCompanion: 9.1 * 0.5713 }).amp === rows[0].L.amp);
    // times in, groups out: an inner companion simulated at another starting phase, a third of the transits missing
    {
      const ms = 0.9, P = 8.4, ratio = 0.521, mPl = 3e-4 * ms * MJ, mC = 4e-5 * ms * MJ, d = direct(ms, P, mPl, mC, ratio, 0.6, 150), u = rng(8), sig = 20 / 86400;
      const keep = d.T.map((_, i) => i).filter((i) => !(i > 50 && i < 100)), times = keep.map((i) => 2459000 + d.T[i] + sig * gauss(u));
      const t1 = Date.now(), E = ttvEstimate(T, { times, errs: times.map(() => sig), per: P, mstar: ms, mIn: mPl }), dt = Date.now() - t1, pr = E.prior;
      const hit = pr && pr.modes.find((m) => ratio >= m.ratio[0] - 1e-9 && ratio <= m.ratio[1] + 1e-9 && mC >= m.mass_mjup[0] && mC <= m.mass_mjup[1]);
      const G = ttvSearchGrid(pr), eo = existsSync(fo) ? ttvEstimate(readTtvTable(new Uint8Array(readFileSync(fo))), { times, errs: times.map(() => sig), per: P, mstar: ms, mIn: mPl }, { inner: T }) : null;
      check('ttvEstimate on the inner table, from simulated times of the outer planet (another starting phase, 49 of 151 transits missing, 20 s errors): the true inner companion is inside a matching group; groups carry inner: true, ratios below 1 and periods shorter than the planet\'s; the search grid stays inside; with the outer table and opt.inner the same groups come back as prior_inner beside the outer ones',
        E.beyond_errors === true && !!hit && pr.inner === true && pr.modes.every((m) => m.inner === true && m.ratio[1] < 1 && m.period_days[1] < P) && pr.cells < 0.05 * ax.ratio.length * 51 && G && G.inner === true && G.ratios.every((r) => r > 0 && r <= 1 / 1.15 + 1e-9) && G.masses.length === 6
        && (!eo || (eo.prior_inner && eo.prior_inner.cells === pr.cells && eo.prior_inner.modes.length === pr.modes.length && eo.prior && !eo.prior.inner && eo.prior.modes.every((m) => m.inner === undefined && m.ratio[0] > 1) && eo.grid_inner.ratio[1] < 1)),
        `O − C ±${E.half_amplitude_min.toFixed(2)} min every ${E.terms[0].period_days.toFixed(1)} d; ${pr.cells} of ${ax.ratio.length * 51} cells in ${pr.modes.length} groups (${dt} ms), the one holding the truth (ratio ${ratio}, ${(mC * 317.828).toFixed(1)} M⊕): ratio ${hit ? `${hit.ratio[0].toFixed(3)}–${hit.ratio[1].toFixed(3)}, ${hit.mass_mearth[0].toFixed(1)}–${hit.mass_mearth[1].toFixed(1)} M⊕, ${hit.cells} cells` : 'none'}`);
    }
    // a group's curve over measured times, as for the outer table: nbody() transit times of a 0.3 M_Jup planet at 8 d with a
    // 30 M⊕ companion inside it at period ratio 1/1.9 (5% from 1:2), started 0.61 of its orbit after the planet's transit;
    // three seasons of 6 transits 45 transits apart (the outer planet sees half as many transits per super-period as the
    // inner one: the same span in super-periods as the outer table's check), 0.5 min noise. Over twice that span the curve
    // runs out of phase: the super-period here is 9.98 transits, the table's (another starting phase, the nearest cell) 9.83.
    {
      const ms = 1, P = 8, ratio = 1 / 1.9, mC = 30 / 317.828, mPl = 0.3, d = direct(ms, P, mPl, mC, ratio, 0.61, 200), u = rng(11);
      const ep = [...Array(6).keys(), ...Array(6).keys()].map((k, i) => k + (i < 6 ? 0 : 45)).concat([...Array(6).keys()].map((k) => k + 90)), times = ep.map((e) => d.T[e] + 0.5 * gauss(u) / 1440);
      const F = twoTermFit(ep, times, null, { terms: 1 }), lineOc = ep.map((e, i) => (times[i] - (F.t0 + F.per * e)) * 1440);
      const here = { ratio: [ratio - 0.003, ratio + 0.003], mass_mjup: [mC / 1.2, mC * 1.2], inner: true }, off = { ratio: [0.585, 0.59], mass_mjup: [mC / 1.2, mC * 1.2], inner: true };
      const sys = { mstar: ms, per: P, mIn: mPl }, c = ttvModeCurve(T, sys, here, ep, lineOc, ep.map(() => 1)), o = ttvModeCurve(T, sys, off, ep, lineOc, ep.map(() => 1));
      const dense = c ? Array.from({ length: d.n }, (_, i) => ttvCurveAt(c, i) - c.offset_min - c.slope_min * i) : [0], ampCurve = 0.5 * (Math.max(...dense) - Math.min(...dense));
      check('an inner companion of the table drawn over measured times: the group that holds the simulated companion follows 18 noisy transits of the outer planet in three seasons (scatter under half of that about a line) with the simulation\'s amplitude within 30%; a group at another period ratio does not; the curve is tagged inner with the companion\'s period shorter than the planet\'s',
        !!c && !!o && c.inner === true && c.ratio < 1 && c.period_days < P && c.rms_min < 0.5 * c.rms_line_min && o.rms_min > 1.5 * c.rms_min && Math.abs(ampCurve / (d.amp * 1440) - 1) < 0.3 && ttvModeCurve(T, sys, { ratio: [0.1, 0.11], mass_mjup: [1, 2] }, ep, lineOc) === null,
        c && o ? `scatter about a line ${c.rms_line_min} min, about the group's curve ${c.rms_min} min, about the other group's ${o.rms_min} min; amplitude ±${ampCurve.toFixed(1)} min against ±${(d.amp * 1440).toFixed(1)} simulated; companion drawn at ${c.period_days} d; terms ${c.terms.map((t) => `±${t.amp_min} min every ${t.period_epochs} transits`).join(', ')}` : 'no curve');
    }
    // (c) TOI-1408 b (4.4247 d, 1.866 M_Jup, a 1.312 M☉ star): its measured O − C, ±7 min every 138.6 d; the known inner planet
    // c is at about 2.17 to 2.22 d (ratio 0.49 to 0.50) with 7.6 M⊕ on an orbit of e ≈ 0.135. The table is circular.
    {
      const sys = { per: 4.4247, mstar: 1.312, mIn: 1.866 }, mc = 7.6, pr = ttvPrior(T, { ...sys, amp: 7 / 1440, period_days: 138.6 });
      const near = pr.modes.filter((m) => m.ratio[0] <= 0.51 && m.ratio[1] >= 0.49), holds = near.filter((m) => m.mass_mearth[0] <= 3 * mc && m.mass_mearth[1] >= mc / 3), exact = near.filter((m) => m.mass_mearth[0] <= mc && m.mass_mearth[1] >= mc);
      const big = holds.slice().sort((x, y) => y.cells - x.cells)[0], fmt = (m) => `ratio ${m.ratio[0].toFixed(4)}–${m.ratio[1].toFixed(4)} (${m.period_days[0].toFixed(3)}–${m.period_days[1].toFixed(3)} d), ${m.mass_mearth[0].toFixed(1)}–${m.mass_mearth[1].toFixed(1)} M⊕, ${m.cells} cells`;
      check('TOI-1408 b, O − C ±7 min every 138.6 d, in the inner table: a matching group spans period ratios inside 0.49 to 0.51 with companion masses within a factor 3 of c\'s 7.6 M⊕ (where to start an N-body fit, not a measurement: c is eccentric, the table circular)',
        pr.inner === true && holds.length > 0 && holds.every((m) => m.inner === true && m.period_days[1] < sys.per),
        `layer m/M★ ${pr.layer} (b: ${(sys.mIn / (sys.mstar * MJ)).toExponential(2)}); ${pr.cells} cells in ${pr.modes.length} groups, ${near.length} of them reaching 0.49–0.51; the largest of those: ${big ? fmt(big) : 'none'}; groups holding 7.6 M⊕ itself: ${exact.length}${exact.length ? ` (${fmt(exact.slice().sort((x, y) => y.cells - x.cells)[0])})` : ''}`);
      // the other way: what the table gives for c as catalogued, on a circular orbit, against nbody() circular and eccentric
      const line = [];
      for (const pc of [2.17, 2.195, 2.22]) {
        const N = ttvFromTable(T, { ...sys, mOut: mc / 317.828, perOut: pc }), dc = direct(sys.mstar, sys.per, sys.mIn, mc / 317.828, pc / sys.per, 0.25, 400), de = [0, 90, 180, 270].map((w) => direct(sys.mstar, sys.per, sys.mIn, mc / 317.828, pc / sys.per, 0.25, 400, 0.135, w).amp * 1440);
        line.push(`c at ${pc} d (ratio ${(pc / sys.per).toFixed(4)}): table ±${(N.amp * 1440).toFixed(1)} min${N.terms.length ? `, terms every ${N.terms.map((t) => t.period_days.toFixed(0)).join(' and ')} d` : ''}; nbody() circular with b's own mass ±${(dc.amp * 1440).toFixed(1)} min; with e = 0.135 at four orientations ±${Math.min(...de).toFixed(1)} to ±${Math.max(...de).toFixed(1)} min`);
      }
      console.log(`info  TOI-1408 c as catalogued (7.6 M⊕), b's O − C over 400 transits; measured ±7 min every 138.6 d:\n      ${line.join('\n      ')}`);
    }
  }
}
console.log(`${ok ? 'all passed' : 'FAILED'} (${((Date.now() - t0ms) / 1000).toFixed(0)} s)`);
process.exit(ok ? 0 : 1);
