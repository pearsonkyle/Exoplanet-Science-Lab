// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A star's follow-up file: what the archives hold in radial velocities, whether its known planets explain the timing
// variations the survey measured, and whether a planet at each period the residual search (tools/survey/residual.mjs)
// left as its strongest dips could stay in the system.
//
//   node tools/survey/dynamics.mjs --tic 115524421 [--no-rv] [--grid] [--out file.json]
//
// Reads the survey's stages from data-src/survey (or --survey DIR, where its files then go too).
// Writes data-src/survey/dynamics/<tic>.json (or --out) and, when velocities are found, data-src/survey/rv/<tic>.csv.
//   rv:        every set of the public archives at the star (src/core/rvarchive.js), counted once, with its span in
//              orbits of each planet and candidate (a mass needs the orbit sampled; a period, several of them)
//   ttv:       per planet with measured times: the N-body integration of the catalogue's planets from their published
//              elements, its timing variations against the measured ones (amplitude and period, not phase: the
//              published elements are years old), and with --grid the companion that the times alone prefer (ttvGrid)
//   stability: the catalogued system, then the same with a planet added at each residual peak (stabilityReport)
// The timing comparison and the stability are systemDynamics (src/core/followup.js), which the MCP tool system_dynamics
// and Python's esl.system_dynamics share. Nothing here confirms a planet; it says what the data at hand allow.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveVelocities, pickSets, velocityCsv } from '../../src/core/rvarchive.js';
import { systemDynamics } from '../../src/core/followup.js';
import { fetchRetry } from '../../src/core/retry.js';
import { SURVEY_VERSION } from '../../src/core/survey.js';
import { planetFile } from '../../src/core/tessproducts.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const tic = arg('--tic'); if (!tic) { console.error('--tic N'); process.exit(2); }
const out = arg('--survey', join(REPO, 'data-src/survey')), read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const nea = JSON.parse(readFileSync(join(REPO, 'public/catalog-table/nea.json'), 'utf8')), C = nea.columns.map((c) => c[0]), cell = (x) => (Array.isArray(x) ? x[0] : x), col = (r, k) => cell(r[C.indexOf(k)]), num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = nea.rows.filter((r) => String(col(r, 'tic_id') || '').replace(/\D/g, '') === String(tic));
if (!rows.length) { console.error(`TIC ${tic} is not a host in the archive's table`); process.exit(1); }
const host = col(rows[0], 'hostname'), mstar = num(col(rows[0], 'st_mass')), rstar = num(col(rows[0], 'st_rad')), ra = col(rows[0], 'ra'), dec = col(rows[0], 'dec');
const planets = rows.map((r) => ({ name: col(r, 'pl_name'), letter: String(col(r, 'pl_name')).split(' ').pop(), per: num(col(r, 'pl_orbper')), tmid: num(col(r, 'pl_tranmid')), ecc: num(col(r, 'pl_orbeccen')) ?? 0, omega: num(col(r, 'pl_orblper')) ?? 90, inc: num(col(r, 'pl_orbincl')) ?? 90, mplanet: num(col(r, 'pl_bmassj')), transiting: !!col(r, 'tran_flag'), K: num(col(r, 'pl_rvamp')) })).filter((p) => p.per > 0);
const rec = { format: 'esl-survey-dynamics', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host, tic: +tic, star: { mstar, rstar }, catalogue_planets: planets };
console.log(`${host}: ${planets.map((p) => `${p.letter} P ${p.per} d, ${p.mplanet ?? '?'} MJ, e ${p.ecc}${p.transiting ? '' : ' (not transiting)'}`).join('; ')}`);
const residual = read(join(out, 'residual', `${tic}.json`));

// ---- radial velocities in the archives -----------------------------------------------------------------------------------
if (!has('--no-rv')) {
  const fetchText = async (url) => { const r = await fetchRetry(url, { headers: { 'user-agent': 'exoplanet-science-lab' } }, { timeout: 30000, tries: 2 }); if (!r.ok) throw new Error(`${r.status} ${r.statusText}`); return r.text(); };
  const fetchSite = async (p) => readFileSync(join(REPO, 'public', p), 'utf8');
  // the proper motion, from the survey's own Gaia row when the star stage has run
  const viz = read(join(out, 'vizier', `${tic}.json`)), g = viz && viz.gaia;
  const found = await archiveVelocities({ ra, dec, pmra: g ? g.pmRA : null, pmdec: g ? g.pmDE : null, fetchText, fetchSite }), picked = pickSets(found, { minPoints: 2 });
  const n = picked.reduce((a, p) => a + p.time.length, 0), all = picked.flatMap((p) => p.time), span = n ? Math.max(...all) - Math.min(...all) : 0;
  rec.rv = { retrieved: found.retrieved, points: n, span_days: +span.toFixed(1), first: n ? Math.min(...all) : null, last: n ? Math.max(...all) : null,
    sets: found.sets.map((s) => ({ id: s.id, instrument: s.instrument, points: s.points, unique: s.unique, first: s.first, last: s.last, span_days: s.span_days, median_error: s.median_error, reference: s.reference, bibcode: s.bibcode })),
    sources: found.sources.map((s) => ({ source: s.source, status: s.status, sets: s.sets, ...(s.message ? { message: s.message } : {}) })),
    orbits_covered: planets.map((p) => ({ name: p.name, orbits: +(span / p.per).toFixed(1) })) };
  // the catalogue quotes a velocity amplitude for a planet: velocities were published, whether or not an archive searched here holds them
  rec.rv.published_amplitudes = planets.filter((p) => p.K > 0).map((p) => ({ name: p.name, k_ms: p.K }));
  if (n) { mkdirSync(join(out, 'rv'), { recursive: true }); writeFileSync(join(out, 'rv', `${tic}.csv`), velocityCsv(found, picked)); rec.rv.file = `rv/${tic}.csv`; }
  console.log(`radial velocities: ${n} unique points in ${picked.length} sets over ${span.toFixed(0)} d: ${rec.rv.sets.map((s) => `${s.id} ${s.unique}/${s.points} (σ ${s.median_error} m/s)`).join('; ') || 'none'}`);
  for (const s of rec.rv.sources.filter((x) => x.status === 'error')) console.log(`  ${s.source}: ${s.status} ${s.message || ''}`);
}

// ---- do the catalogued planets explain the measured times? could a planet at each residual peak stay? -----------------
const timing = {};
for (const p of planets) { const t = read(join(out, 'timing', planetFile(p.name))); if (t) timing[p.name] = t; }
const D = systemDynamics({ star: { mstar, rstar }, planets, timing, candidates: (residual ? residual.peaks : []).slice(0, 12), grid: has('--grid') });
rec.ttv = D.ttv;
for (const r of rec.ttv.filter((x) => x.status === 'ok')) {
  console.log(`${r.planet}: the catalogue's planets give timing variations of ±${r.simulated.half_amplitude_min} min (±${r.simulated.half_amplitude_in_tess_span_min} over TESS's span), strongest periods ${r.simulated.periods_days.join(', ')} d; measured ±${r.measured.half_amplitude_min} min (rms ${r.measured.rms_min}), periodogram ${r.measured.period_days} d`);
  if (r.grid) console.log(`  companion preferred by the ${r.grid.ndata} times alone (circular, coplanar, outside): ${r.grid.best.mass_mjup} MJ at ${r.grid.best.period_days} d, χ² ${r.grid.best.chi2} against ${r.grid.chi2_linear} without; ${r.grid.within_1sigma} of ${r.grid.cells} cells within 1σ (periods ${JSON.stringify(r.grid.period_range_1sigma)})`);
}
if (D.stability) {
  rec.stability = D.stability;
  const word = (s) => (s === true ? 'stable' : s === false ? 'UNSTABLE' : 'undecided');
  console.log(`catalogued system: ${word(D.stability.known.stable).toLowerCase()}; ${D.stability.known.findings[0] || ''}`);
  for (const c of D.stability.candidates) console.log(`  + P ${c.per.toFixed(3)} d (SNR ${c.snr.toFixed(1)}, ${c.radius_earth.toFixed(1)} R⊕, ${c.mass_earth_assumed.toFixed(0)} M⊕ assumed): ${word(c.stable)}; nearest planet ${c.min_delta_hill == null ? '-' : c.min_delta_hill.toFixed(1)} Hill radii; ${c.integration_ok == null ? '' : c.integration_ok ? `MEGNO ${c.megno == null ? '-' : c.megno.toFixed(2)}` : 'integration failed'}`);
}
const outF = arg('--out', join(out, 'dynamics', `${tic}.json`)); mkdirSync(join(outF, '..'), { recursive: true }); writeFileSync(outF, JSON.stringify(rec)); console.log('wrote', outF);
