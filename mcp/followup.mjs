// The MCP tool system_dynamics (src/core/followup.js): the catalogued planets of a star integrated as an N-body system
// and compared with the timing variations measured, and the stability of the system with a hypothetical planet added
// at each period given. The same calculation as tools/survey/dynamics.mjs and Python's esl.system_dynamics.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { systemDynamics } from '../src/core/followup.js';
import { timingAnalysis } from '../src/core/survey.js';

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
function catalogueSystem(pub, name) {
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
  if (!D.ttv.length) say.push(planets.length < 2 ? 'No timing comparison: one catalogued planet (timing variations need a second one)' : !planets.every((p) => p.mplanet > 0 && p.tmid > 0) ? `No timing comparison: ${planets.filter((p) => !(p.mplanet > 0 && p.tmid > 0)).map((p) => p.name).join(', ')} ${planets.filter((p) => !(p.mplanet > 0 && p.tmid > 0)).length > 1 ? 'have' : 'has'} no mass or no mid-time in the catalogue (give planets)` : 'No timing comparison: no transiting planet has three measured times or more');
  if (D.stability) {
    say.push(`The catalogued system is ${word(D.stability.known.stable)} by the criteria applied`);
    const c = D.stability.candidates;
    if (c.length) say.push(`Of ${c.length} hypothetical planet${c.length > 1 ? 's' : ''} added: ${['stable', 'undecided', 'unstable'].map((w) => { const l = c.filter((x) => word(x.stable) === w); return l.length ? `${l.length} ${w} (${l.map((x) => `${x.per} d`).join(', ')})` : null; }).filter(Boolean).join('; ')}, over 2000 orbits with the mass assumed`);
  } else say.push('No stability report: no planet has both a mass and a mid-time');
  return { host: cat ? cat.host : null, tic: cat ? cat.tic : null, star, catalogue_planets: planets, timing: timingNote, ...D,
    reading: say.join('. ') + '. This says what the numbers at hand allow: it confirms no planet, and a hypothetical planet that could stay is not thereby a candidate.' };
}
