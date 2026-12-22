// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The MCP tool system_dynamics (src/core/followup.js): the catalogued planets of a star integrated as an N-body system
// and compared with the timing variations measured, and the stability of the system with a hypothetical planet added
// at each period given. The same calculation as tools/survey/dynamics.mjs and Python's esl.system_dynamics.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { systemDynamics } from '../src/core/followup.js';
import { timingAnalysis } from '../src/core/survey.js';
import { ttvEstimate, ttvFromTable, readTtvTable } from '../src/core/ttvtable.js';

export const DYNAMICS_TOOL = {
  name: 'system_dynamics', readOnly: true,
  description: 'Dynamics of a planetary system against what is measured. (a) ttv: the catalogued planets (NASA Exoplanet Archive: periods, mid-times, eccentricities, masses) integrated as an N-body system, and the timing variations that integration gives each transiting planet compared with the measured ones (half-amplitudes in minutes and periods; not phase: published elements are years old). Needs two planets or more, all with a mass. The measured times: `times`, or by default the published mid-transit times of the site\'s copy (as find_transit_times: each transit once, papers\' reference epochs left out). (b) stability: of the catalogued system, and of the system with a hypothetical planet added at each of `candidates` (a period, e.g. a peak of transit_residual_search): its radius from the depth, a mass assumed from the radius (Earth\'s density to 1.6 R⊕, then M = 2.7 R^1.3, Wolfgang et al. 2016), the velocity amplitude that mass would give (k_ms), the distance to the nearest planet in mutual Hill radii, and a direct integration of 2000 orbits with MEGNO: stable true, false, or null (undecided). With grid=true also the companion the times alone prefer (a grid of masses and periods; about 20 s a planet). Nothing here confirms a planet: it says what the numbers at hand allow. A few seconds per candidate.',
  parameters: { type: 'object', properties: {
    name: { type: 'string', description: 'Host star or planet in the catalogue ("WASP-148" or "WASP-148 b"): its planets and the star\'s mass and radius.' },
    planets: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, per: { type: 'number', description: 'Period (days).' }, tmid: { type: 'number', description: 'Mid-transit time (BJD_TDB).' }, ecc: { type: 'number' }, omega: { type: 'number', description: 'Argument of periastron (deg; default 90).' }, inc: { type: 'number', description: 'Inclination (deg; default 90).' }, mplanet: { type: 'number', description: 'Mass (Jupiter masses).' }, transiting: { type: 'boolean' } }, required: ['name', 'per', 'tmid', 'mplanet'] }, description: 'The planets, instead of the catalogue\'s.' },
    mstar: { type: 'number', description: 'Stellar mass (solar; default the catalogue\'s).' }, rstar: { type: 'number', description: 'Stellar radius (solar; default the catalogue\'s).' },
    times: { type: 'array', items: { type: 'object', properties: { planet: { type: 'string' }, bjd_tdb: { type: 'number' }, err_days: { type: 'number' } }, required: ['planet', 'bjd_tdb', 'err_days'] }, description: 'Measured mid-transit times, instead of the published ones of the site\'s copy.' },
    candidates: { type: 'array', items: { type: 'object', properties: { period: { type: 'number', description: 'Days.' }, t0: { type: 'number', description: 'A mid-transit time (BJD_TDB; default the first planet\'s: the stability of a planet close to another depends on where it starts).' }, depth_ppm: { type: 'number', description: 'Transit depth, for the radius and the assumed mass.' }, mass_earth: { type: 'number', description: 'A mass to use instead (Earth masses). With neither, 1.' }, snr: { type: 'number' } }, required: ['period'] }, description: 'Hypothetical planets to add, one at a time (at most 12).' },
    grid: { type: 'boolean', description: 'Also the companion (mass, period) that the measured times alone prefer. Default false.' } } },
};

let nea = null;
const key = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
/** The planets of a host (by host or planet name) with the star's mass and radius, from the site's catalogue table,
 * as tools/survey/dynamics.mjs reads them. */
export function catalogueSystem(pub, name) {
  nea ??= JSON.parse(readFileSync(resolve(pub, 'catalog-table/nea.json'), 'utf8'));
  const C = nea.columns.map((c) => c[0]), cell = (x) => (Array.isArray(x) ? x[0] : x), col = (r, k) => cell(r[C.indexOf(k)]), num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const want = key(name), hit = nea.rows.find((r) => key(col(r, 'hostname')) === want) || nea.rows.find((r) => key(col(r, 'pl_name')) === want);
  if (!hit) return null;
  const host = col(hit, 'hostname'), rows = nea.rows.filter((r) => col(r, 'hostname') === host);
  return { host, tic: String(col(rows[0], 'tic_id') || '').replace(/\D/g, '') || null, star: { mstar: num(col(rows[0], 'st_mass')), rstar: num(col(rows[0], 'st_rad')) },
    planets: rows.map((r) => ({ name: col(r, 'pl_name'), letter: String(col(r, 'pl_name')).split(' ').pop(), per: num(col(r, 'pl_orbper')), tmid: num(col(r, 'pl_tranmid')), ecc: num(col(r, 'pl_orbeccen')) ?? 0, omega: num(col(r, 'pl_orblper')) ?? 90, inc: num(col(r, 'pl_orbincl')) ?? 90, mplanet: num(col(r, 'pl_bmassj')), transiting: !!col(r, 'tran_flag'), K: num(col(r, 'pl_rvamp')) })).filter((p) => p.per > 0) };
}

/** ctx.publishedTimes(planet name) -> { built, times: [{ t (BJD_TDB), e (days) }] } (the site's timing copy) or null. */
export async function systemDynamicsTool(args, { pub, publishedTimes, log = () => {} }) {
  const cat = args.name ? catalogueSystem(pub, args.name) : null, given = Array.isArray(args.planets) && args.planets.length;
  if (args.name && !cat && !given) throw new Error(`${args.name} is not a host or a planet of the catalogue snapshot: give planets (name, per, tmid, mplanet, ...) with mstar and rstar`);
  if (!cat && !given) throw new Error('give name (a host or planet of the catalogue), or planets with mstar and rstar');
  const star = { mstar: args.mstar > 0 ? args.mstar : cat ? cat.star.mstar : null, rstar: args.rstar > 0 ? args.rstar : cat ? cat.star.rstar : null };
  if (!(star.mstar > 0)) throw new Error(`no stellar mass${cat ? ` for ${cat.host} in the catalogue` : ''}: give mstar (solar masses)`);
  const planets = given ? args.planets.map((p) => ({ ...p, letter: p.letter || String(p.name || '').split(' ').pop(), ecc: p.ecc ?? 0, omega: p.omega ?? 90, inc: p.inc ?? 90, transiting: p.transiting !== false })) : cat.planets;
  if (planets.some((p) => !(p.per > 0))) throw new Error('every planet needs a period (per, days)');
  // ---- the measured times of each transiting planet, as an O − C (timingAnalysis of src/core/survey.js) ---------------------
  const timing = {}, timingNote = [];
  for (const p of planets.filter((q) => q.transiting && q.tmid > 0)) {
    let rows, from;
    if (Array.isArray(args.times)) { rows = args.times.filter((x) => key(x.planet) === key(p.name) || key(x.planet) === key(p.letter)).map((x) => ({ t: x.bjd_tdb, e: x.err_days })); from = 'given'; }
    else { const pub0 = publishedTimes ? publishedTimes(p.name) : null; rows = pub0 ? pub0.times : []; from = pub0 ? `published times of the site's copy (built ${pub0.built})` : 'none in the site\'s copy'; }
    rows = rows.filter((x) => Number.isFinite(x.t) && x.e > 0);
    const a = timingAnalysis({ planet: p.name, ephemeris: { per: p.per, tmid: p.tmid }, times: rows.map((x) => ({ epoch: Math.round((x.t - p.tmid) / p.per), bjd_tdb: x.t, err: x.e, bad: [] })) });
    timingNote.push({ planet: p.name, times: rows.length, from, status: a.status, ...(a.status === 'ok' ? { rms_min: +a.rms_min.toFixed(2), flags: a.flags } : {}) });
    if (a.status === 'ok') timing[p.name] = a;
  }
  const candidates = (args.candidates || []).filter((c) => c && c.period > 0).slice(0, 12).map((c) => ({ per: c.period, t0: Number.isFinite(c.t0) ? c.t0 : undefined, depth: c.depth_ppm > 0 ? c.depth_ppm * 1e-6 : undefined, mass_earth: c.mass_earth > 0 ? c.mass_earth : undefined, snr: Number.isFinite(c.snr) ? c.snr : undefined }));
  log(`system_dynamics: ${planets.length} planets, ${Object.keys(timing).length} with times, ${candidates.length} candidates${args.grid ? ', grid' : ''}`);
  const D = systemDynamics({ star, planets, timing, candidates, grid: !!args.grid });
  // ---- in words -------------------------------------------------------------------------------------------------------------
  const word = (s) => (s === true ? 'stable' : s === false ? 'unstable' : 'undecided'), say = [];
  for (const r of D.ttv) say.push(r.status === 'ok' ? `${r.planet}: the catalogued planets give timing variations of ±${r.simulated.half_amplitude_min} min (±${r.simulated.half_amplitude_in_tess_span_min} min over the span of the measured times${r.simulated.periods_days.length ? `; strongest period ${r.simulated.periods_days[0]} d` : ''}); measured ±${r.measured.half_amplitude_min} min (rms ${r.measured.rms_min} min, ${r.measured.n} times${r.measured.period_days ? `; periodogram ${r.measured.period_days} d` : ''})` : `${r.planet}: the integration failed (${r.status})`);
  if (!D.ttv.length) say.push(planets.length < 2 ? 'No timing comparison: one catalogued planet (timing variations need a second one)' : !planets.every((p) => p.mplanet > 0 && p.tmid > 0) ? `No timing comparison: ${planets.filter((p) => !(p.mplanet > 0 && p.tmid > 0)).map((p) => `${p.name} has no ${[!(p.mplanet > 0) && 'mass (mplanet, Jupiter masses)', !(p.tmid > 0) && 'mid-time (tmid, BJD: for a planet that does not transit, its time of inferior conjunction from the paper that found it)'].filter(Boolean).join(' and no ')}`).join('; ')}${args.planets ? ' in the planets given' : ' in the catalogue'}. Add ${planets.filter((p) => !(p.mplanet > 0 && p.tmid > 0)).length > 1 ? 'them' : 'it'} to planets and call again; the same planets again give this same answer. Without it, ttv_companion_estimate reads the measured timing alone` : 'No timing comparison: no transiting planet has three measured times or more');
  if (D.stability) {
    say.push(`The catalogued system is ${word(D.stability.known.stable)} by the criteria applied`);
    const c = D.stability.candidates;
    if (c.length) say.push(`Of ${c.length} hypothetical planet${c.length > 1 ? 's' : ''} added: ${['stable', 'undecided', 'unstable'].map((w) => { const l = c.filter((x) => word(x.stable) === w); return l.length ? `${l.length} ${w} (${l.map((x) => `${x.per} d`).join(', ')})` : null; }).filter(Boolean).join('; ')}, over 2000 orbits with the mass assumed`);
  } else say.push('No stability report: no planet has both a mass and a mid-time');
  return { host: cat ? cat.host : null, tic: cat ? cat.tic : null, star, catalogue_planets: planets, timing: timingNote, ...D,
    reading: say.join('. ') + '. This says what the numbers at hand allow: it confirms no planet, and a hypothetical planet that could stay is not thereby a candidate.' };
}

// ---- ttv_companion_estimate: measured times -> the companions that could cause them, from the look-up table ----------------

export const TTV_ESTIMATE_TOOL = {
  name: 'ttv_companion_estimate', readOnly: true,
  description: 'A fast first answer to "what companion could cause these transit timing variations?", in milliseconds and without an N-body fit. The measured mid-transit times of one transiting planet are reduced to a straight line (the ephemeris) plus two sinusoids found with a Lomb-Scargle periodogram and fitted together (terms: period in transits and days, amplitude in minutes, phase). The amplitude and period are then looked up in a table of 219,504 three-body integrations (star, the transiting planet, one outer companion on a circular coplanar orbit; period ratios 1.2 to 2.5 in steps of 0.002, then to 4.2 in steps of 0.004; companion masses from 5e-7 to 7.2e-3 of the star\'s, that is 0.25 Earth masses around a 1.5 solar-mass star to 1.5 Jupiter masses around a 0.29 solar-mass star; the table is in mass ratios and inner periods, so it serves any star and period). Returned: the fit (ephemeris, O-C in minutes, rms about the line and about the fit, chi-squared, beyond_errors), and prior: the table cells whose amplitude (within a factor amp_factor) and one of whose two periods (within period_factor) match, as connected groups ("modes") each with a range of period ratio, companion period in days and companion mass (Jupiter and Earth masses), and the overall bounds. Use the bounds as the prior of an N-body fit (session tools, or system_dynamics with grid); they are where to start, not a measurement. With eccentric true the same look-up is also made in a second table of companions on eccentric orbits (e = 0.1, 0.2, 0.3, 0.4 at one orientation, on a coarser grid): prior_ecc, whose modes carry ecc; an eccentric companion gives the same variations with less mass or from further out, and the amplitude changes with the orbit\'s orientation: where the table holds several orientations (omegas; 90: periastron toward the observer) each group carries its omega and cells match within a factor 2, with one orientation within a factor 3. A known planet with a catalogued eccentricity up to 0.4 also gets eccentric_half_amplitude_min. Limits: inner companions, period ratios above 4.2, an eccentric transiting planet and several companions are not in the tables; sparse times (TESS seasons) can put the periodogram on an alias, so look at the second term and the modes; no matching cell does not rule a companion out, and matching cells do not show that one exists. With name, known_planets lists the system\'s other catalogue planets and the amplitude each would give on a circular orbit: test a known planet before an unseen one. Give name (a catalogue planet: its period, mid-time, mass, the star\'s mass, and the published times of the site\'s copy) or per, mstar and times.',
  parameters: { type: 'object', properties: {
    name: { type: 'string', description: 'A transiting planet of the catalogue ("WASP-148 b"): period, mid-time, mass and stellar mass from the NASA Exoplanet Archive snapshot; times from the site\'s copy of published mid-transit times unless times is given.' },
    times: { type: 'array', items: { type: 'object', properties: { bjd_tdb: { type: 'number' }, err_days: { type: 'number' }, epoch: { type: 'integer', description: 'Transit number (optional: else from the period).' } }, required: ['bjd_tdb'] }, description: 'Measured mid-transit times (BJD_TDB) of the transiting planet, at least 8, each transit once.' },
    per: { type: 'number', description: 'Orbital period of the transiting planet (days), for numbering the transits. Default the catalogue\'s.' },
    tmid: { type: 'number', description: 'A mid-transit time (BJD_TDB) for numbering the transits. Default the catalogue\'s, else the first time.' },
    mstar: { type: 'number', description: 'Stellar mass (solar). Default the catalogue\'s.' },
    planet_mass_mjup: { type: 'number', description: 'Mass of the transiting planet (Jupiter masses): picks the table\'s layer (its mass matters little unless it is the heavier one). Default the catalogue\'s, else 3e-5 of the star.' },
    amp_factor: { type: 'number', description: 'A cell matches when its amplitude is within this factor of the measured one. Default 2.' },
    period_factor: { type: 'number', description: 'And one of its two periods within this factor of the strongest measured one. Default 1.3.' },
    max_period_transits: { type: 'number', description: 'Longest O-C period searched, in transits. Default twice the span of the times.' },
    eccentric: { type: 'boolean', description: 'Also look among companions on eccentric orbits (prior_ecc). Default false.' },
    inner: { type: 'boolean', description: 'Look among companions inside the planet\'s orbit too (prior_inner: period ratios 0.24 to 0.83, circular). Default true.' },
    series: { type: 'boolean', description: 'Also return the transit numbers (epochs) and the O-C of every time in minutes (oc_min). Default false.' } } },
};

let ttvTable = null, ttvEcc = null, ttvInner = null;
export async function ttvEstimateTool(args, { pub, publishedTimes, log = () => {} }) {
  const cat = args.name ? catalogueSystem(pub, args.name) : null, p = cat ? cat.planets.find((q) => key(q.name) === key(args.name)) || cat.planets.find((q) => q.transiting) : null;
  if (args.name && !cat && !(args.per > 0 && args.mstar > 0)) throw new Error(`${args.name} is not in the catalogue snapshot: give per, mstar and times`);
  const per = args.per > 0 ? args.per : p ? p.per : null, mstar = args.mstar > 0 ? args.mstar : cat ? cat.star.mstar : null, tmid = Number.isFinite(args.tmid) ? args.tmid : p && p.tmid > 0 ? p.tmid : undefined;
  if (!(per > 0)) throw new Error('give per (the transiting planet\'s period, days) or the name of a catalogue planet');
  if (!(mstar > 0)) throw new Error(`no stellar mass${cat ? ` for ${cat.host} in the catalogue` : ''}: give mstar (solar masses)`);
  let rows, from;
  if (Array.isArray(args.times) && args.times.length) { rows = args.times.map((x) => ({ t: x.bjd_tdb, e: x.err_days, n: x.epoch })); from = 'given'; }
  else { const pub0 = p && publishedTimes ? publishedTimes(p.name) : null; if (!pub0) throw new Error(`no times: give times${p ? ` (the site's copy has no published times of ${p.name})` : ''}`); rows = pub0.times; from = `published times of the site's copy (built ${pub0.built})`; }
  rows = rows.filter((x) => Number.isFinite(x.t));
  const withErr = rows.every((x) => x.e > 0), withEpoch = rows.every((x) => Number.isInteger(x.n));
  ttvTable ??= readTtvTable(new Uint8Array(readFileSync(resolve(pub, 'nbody/ttv_table.eslt'))));
  const innPath = resolve(pub, 'nbody/ttv_table_inner.eslt'); if (!ttvInner && existsSync(innPath)) ttvInner = readTtvTable(new Uint8Array(readFileSync(innPath)));
  const useInner = args.inner !== false && !!ttvInner;
  const eccPath = resolve(pub, 'nbody/ttv_table_ecc.eslt'); if (!ttvEcc && existsSync(eccPath)) ttvEcc = readTtvTable(new Uint8Array(readFileSync(eccPath)));
  if (args.eccentric && !ttvEcc) throw new Error('the table of eccentric companions (nbody/ttv_table_ecc.eslt) is not in this copy of the site');
  log(`ttv_companion_estimate: ${rows.length} times (${from}), P ${per} d, M★ ${mstar}`);
  const R = ttvEstimate(ttvTable, { times: rows.map((x) => x.t), errs: withErr ? rows.map((x) => x.e) : null, epochs: withEpoch ? rows.map((x) => x.n) : null, per, tmid, mstar, mIn: args.planet_mass_mjup > 0 ? args.planet_mass_mjup : p && p.mplanet > 0 ? p.mplanet : undefined },
    { ampFactor: args.amp_factor > 1 ? args.amp_factor : undefined, periodFactor: args.period_factor > 1 ? args.period_factor : undefined, maxPeriod: args.max_period_transits > 0 ? args.max_period_transits : undefined, ...(args.eccentric ? { eccentric: ttvEcc } : {}), ...(useInner ? { inner: ttvInner } : {}) });
  const r3 = (v) => +v.toPrecision(3), t = R.terms[0], say = [];
  say.push(`${R.n} times: rms about a straight line ${r3(R.rms_line_min)} min${R.beyond_errors === null ? ' (no errors given)' : R.beyond_errors ? ', beyond the errors' : ', within about the errors (reduced χ² of the line under 2): the terms below may be noise'}`);
  if (t) say.push(`strongest term ±${r3(t.amp_min)} min with a period of ${r3(t.period_days)} d (${r3(t.period_epochs)} transits)${R.terms[1] ? `, second ±${r3(R.terms[1].amp_min)} min at ${r3(R.terms[1].period_days)} d` : ''}; rms after both ${r3(R.rms_fit_min)} min`);
  if (R.prior && R.prior.cells) say.push(`${R.prior.cells} table cells match, in ${R.prior.modes.length} group${R.prior.modes.length > 1 ? 's' : ''}; the largest: period ratio ${R.prior.modes[0].ratio.map((v) => v.toFixed(3)).join(' to ')} (companion at ${R.prior.modes[0].period_days.map(r3).join(' to ')} d), ${R.prior.modes[0].mass_mearth.map(r3).join(' to ')} Earth masses`);
  else say.push(`no cell of the table matches (it covers circular outer companions at period ratios ${R.grid.ratio.join(' to ')} and ${r3(R.grid.mass_mjup[0] * 317.828)} Earth to ${r3(R.grid.mass_mjup[1])} Jupiter masses around this star)`);
  if (R.prior_ecc) { const ms = R.prior_ecc.modes.filter((m) => m.ecc > 0); say.push(ms.length ? `among eccentric companions the largest group: e = ${ms[0].ecc}, period ratio ${ms[0].ratio.map((v) => v.toFixed(3)).join(' to ')}, ${ms[0].mass_mearth.map(r3).join(' to ')} Earth masses` : 'no eccentric companion of the table matches'); R.prior_ecc = { ...R.prior_ecc, modes: ms.slice(0, 12) }; }
  if (R.prior_inner) { const mi = R.prior_inner.modes; say.push(mi.length ? `among companions inside the planet's orbit the largest group: period ratio ${mi[0].ratio.map((v) => v.toFixed(3)).join(' to ')} (${mi[0].period_days.map(r3).join(' to ')} d), ${mi[0].mass_mearth.map(r3).join(' to ')} Earth masses` : `no circular inner companion of the table matches (period ratios ${R.grid_inner.ratio.join(' to ')})`); R.prior_inner = { ...R.prior_inner, modes: mi.slice(0, 12) }; }
  if (!args.series) { delete R.epochs; delete R.oc_min; }
  // the catalogue's other planets of the system: what each would give on a circular orbit (the first explanation to test)
  const known = [];
  for (const o of cat && p ? cat.planets.filter((q) => q.name !== p.name && q.per > 0) : []) {
    const ratio = o.per / R.ephemeris.per, k = { name: o.name, period_days: o.per, period_ratio: r3(ratio), ...(o.mplanet > 0 ? { mass_mjup: o.mplanet } : {}), ...(o.ecc > 0 ? { ecc: o.ecc } : {}) };
    if (ratio < 1) { if (!useInner) k.note = 'an inner planet: the table of inner companions is not in this copy of the site'; else if (!(o.mplanet > 0)) k.note = 'no mass in the catalogue'; else { const L = ttvFromTable(ttvInner, { mstar, per: R.ephemeris.per, mIn: args.planet_mass_mjup > 0 ? args.planet_mass_mjup : p && p.mplanet > 0 ? p.mplanet : undefined, mOut: o.mplanet, ratio }); if (L.inside && L.stable) k.circular_half_amplitude_min = r3(L.amp * 1440); else k.note = L.inside ? 'the pair does not stay on circular orbits in the table' : 'outside the table of inner companions'; } }
    else if (o.mplanet > 0) { const L = ttvFromTable(ttvTable, { mstar, per: R.ephemeris.per, mOut: o.mplanet, ratio }); if (L.inside && L.stable) k.circular_half_amplitude_min = r3(L.amp * 1440); else k.note = L.inside ? 'the pair does not stay on circular orbits in the table' : 'outside the table';
      if (ttvEcc && o.ecc > 0.05) { const X = ttvFromTable(ttvEcc, { mstar, per: R.ephemeris.per, mOut: o.mplanet, ratio, ecc: o.ecc, omega: Number.isFinite(o.omega) ? o.omega : undefined }); if (X.inside && X.stable) { k.eccentric_half_amplitude_min = r3(X.amp * 1440); if (X.omega !== null && X.omega !== undefined) k.omega_deg = X.omega; if (X.amp_range) k.eccentric_half_amplitude_range_min = X.amp_range.map((v) => r3(v * 1440)); } } }
    else k.note = 'no mass in the catalogue';
    known.push(k);
  }
  for (const k of known) if (k.circular_half_amplitude_min !== undefined) say.push(`${k.name}, a known planet at ${r3(k.period_days)} d (period ratio ${k.period_ratio}), would give ±${k.circular_half_amplitude_min} min on a circular orbit against ±${r3(R.half_amplitude_min)} min measured${k.eccentric_half_amplitude_min !== undefined ? ` and ±${k.eccentric_half_amplitude_min} min with its catalogued eccentricity (e = ${k.ecc}; one orientation of the orbit, system_dynamics integrates the catalogue's orbits)` : k.ecc > 0.05 && k.circular_half_amplitude_min < R.half_amplitude_min / 2 ? ` (its orbit is eccentric, e = ${k.ecc}, beyond the table: system_dynamics integrates the catalogue's orbits)` : ''}: test the known planet before an unseen one`);
  return { planet: p ? p.name : null, host: cat ? cat.host : null, times_from: from, per_used: per, mstar, ...R, prior: R.prior ? { ...R.prior, modes: R.prior.modes.slice(0, 12) } : null, known_planets: known,
    reading: say.join('. ') + '. Where to start an N-body fit, not a measurement: one circular coplanar companion is assumed (outside the orbit, or inside it in prior_inner), and matching cells do not show that a companion exists.' };
}
