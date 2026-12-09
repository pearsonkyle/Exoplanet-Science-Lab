// The TTV look-up table (src/core/ttvtable.js). References: sinusoids injected here (the two-term fit), the analytic
// near-resonant formula of Lithwick, Xie & Wu 2012 (amplitude and super-period of the inner planet), nbody() called
// directly with physical units (the table is in mass ratios and inner periods), and a cell simulated directly against
// the table's interpolation.
import { existsSync, readFileSync } from 'node:fs';
import { twoTermFit, ttvCell, buildTtvTable, packTtvTable, encodeTtvTable, readTtvTable, ttvFromTable, ttvPrior, ttvEstimate, ttvSearchGrid, lithwickInner } from '../src/core/ttvtable.js';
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
console.log(`${ok ? 'all passed' : 'FAILED'} (${((Date.now() - t0ms) / 1000).toFixed(0)} s)`);
process.exit(ok ? 0 : 1);
