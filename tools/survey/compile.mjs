// The survey's results, one file per star: what the stages wrote (timing, search, stars, fit under data-src/survey/)
// joined into <to>/systems/<tic>.json and an index <to>/index.json, which the survey's system page reads
// (survey/?system=<host or TIC>, src/survey/).
//
//   node tools/survey/compile.mjs [--tics a,b] [--to data-src/survey/site]
//
// A system file: { format: 'esl-survey-system', version, built, host, tic, star (the SED fit, or null),
//   planets: [{ name, candidate_of_tess, timing (ephemeris, O-C, flags; null without one), fit (the global fit; null) }],
//   search (the signals found, which are not known, the periodogram; null when the star was not searched),
//   followup ({ residual, dynamics } of tools/survey/residual.mjs and dynamics.mjs; null without) }.
// Also <to>/ephemerides.json: the ephemeris of every planet and candidate the timing stage has one for (all stars, whatever --tics).
// Everything in it is ours: catalogue values appear only where a stage compared with them, and are named so.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SURVEY_VERSION, planningEntry, packEphemerides } from '../../src/core/survey.js';
import { ttvEstimate, ttvFromTable, readTtvTable, ttvModeCurve } from '../../src/core/ttvtable.js';
import { residualClean, residualViews } from '../../src/core/searchapi.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const src = arg('--from', 'data-src/survey'), to = arg('--to', 'data-src/survey/site'), only = arg('--tics') ? new Set(arg('--tics').split(',').map((s) => s.trim())) : null;
mkdirSync(join(to, 'systems'), { recursive: true });
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, ls = (d) => (existsSync(join(src, d)) ? readdirSync(join(src, d)).filter((f) => f.endsWith('.json')) : []);
const sys = new Map(), at = (tic, host) => { const k = String(tic); if (!sys.has(k)) sys.set(k, { host: host || null, tic: +tic, star: null, planets: new Map(), search: null }); const s = sys.get(k); if (!s.host && host) s.host = host; return s; };
const keep = (tic) => tic != null && (!only || only.has(String(tic))), plan = [];
for (const f of ls('timing')) { const t = read(join(src, 'timing', f)); if (!t) continue; plan.push({ name: t.planet, entry: planningEntry(t) }); if (!keep(t.tic)) continue; const { format, version, built, host, tic, product, ...rest } = t; at(tic, host).planets.set(t.planet, { name: t.planet, candidate_of_tess: !!t.candidate_of_tess, timing: { built, ...rest }, fit: null }); }
for (const f of ls('fit')) { const t = read(join(src, 'fit', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, planet, ...rest } = t, s = at(tic, host); if (!s.planets.has(planet)) s.planets.set(planet, { name: planet, candidate_of_tess: /^TOI-\d+\.\d+$/.test(planet), timing: null, fit: null }); s.planets.get(planet).fit = rest; }
for (const f of ls('stars')) { const t = read(join(src, 'stars', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; at(tic, host).star = rest; }
// follow-up of a star (tools/survey/residual.mjs, dynamics.mjs): the search with the known planets taken out at their measured times, the archives' velocities, the dynamics
for (const f of ls('residual')) { const t = read(join(src, 'residual', f)); if (!t || !keep(t.tic)) continue; if (t.spectrum && !t.spectrum.snr_clean) { const c = residualClean(t); if (c) t.spectrum = { ...t.spectrum, ...c }; }   // files written before the residual spectrum was cleaned of aliases
  const { format, version, host, tic, ...rest } = t; const s = at(tic, host);
  { const i0 = (rest.iterations || []).find((x) => x.step === 0); if (i0 && !i0.snr_clean) { const v = residualViews(rest); if (v.observed) i0.snr_clean = v.observed.snr_clean; } }   // the as-observed spectrum without aliases, for older files
  s.followup = { ...(s.followup || {}), residual: rest }; }
for (const f of ls('dynamics')) { const t = read(join(src, 'dynamics', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; const s = at(tic, host); s.followup = { ...(s.followup || {}), dynamics: rest }; }
for (const f of ls('search')) { const t = read(join(src, 'search', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; at(tic, host).search = rest; }

// a planet whose timing is flagged: which outer companion would give that O − C (the look-up table of three-body
// integrations, src/core/ttvtable.js). Starting bounds for a fit, shown as such on the page.
const ttvFile = 'public/nbody/ttv_table.eslt', ttvTable = existsSync(ttvFile) ? readTtvTable(new Uint8Array(readFileSync(ttvFile))) : null, eccFile = 'public/nbody/ttv_table_ecc.eslt', ttvEcc = existsSync(eccFile) ? readTtvTable(new Uint8Array(readFileSync(eccFile))) : null; let estimated = 0;
function companionOf(s, P) {
  const t = P.timing, f = P.fit && P.fit.status === 'ok' ? P.fit : null, sp = s.star && s.star.parameters, mstar = f && f.star && f.star.mstar ? f.star.mstar[0] : sp && sp.mstar ? sp.mstar.median : null;
  if (!ttvTable || !t || t.status !== 'ok' || !(t.flags || []).length || !(mstar > 0)) return null;
  const oc = t.oc.filter((r) => !(r.bad && r.bad.length)); if (oc.length < 8) return null;
  try {
    const E = ttvEstimate(ttvTable, { times: oc.map((r) => r.t), errs: oc.map((r) => r.err_min / 1440), epochs: oc.map((r) => r.epoch), per: t.ephemeris.per, mstar }, ttvEcc ? { eccentric: ttvEcc } : {}), r3 = (v) => +v.toPrecision(3), r4 = (v) => +v.toPrecision(4);
    estimated++;
    // what each group's companion would do to these times (ttvModeCurve: the table's terms, their phases fitted), for the O−C figure
    const curveOf = (T, pr, m) => { try { const c = ttvModeCurve(T, { mstar, per: t.ephemeris.per, qIn: pr.layer }, m, oc.map((r) => r.epoch), oc.map((r) => r.oc_min), oc.map((r) => r.err_min)); return c ? { curve: c } : {}; } catch { return {}; } };
    // the system's other known planets against the estimate: what each would give on a circular orbit (outer ones in the table's range)
    const cat = (s.followup && s.followup.dynamics && s.followup.dynamics.catalogue_planets) || [], seen = new Set(), known = [];
    for (const o of [...cat, ...[...s.planets.values()].map((x) => ({ name: x.name, per: x.timing && x.timing.ephemeris ? x.timing.ephemeris.per : null }))]) {
      if (!o || o.name === P.name || seen.has(o.name) || !(o.per > 0)) continue; seen.add(o.name);
      const ratio = o.per / t.ephemeris.per, k = { name: o.name, period_days: r4(o.per), ratio: r4(ratio), ...(o.mplanet > 0 ? { mass_mjup: r3(o.mplanet) } : {}), ...(o.ecc > 0 ? { ecc: o.ecc } : {}) };
      if (ratio < 1) k.inner = true;
      else if (o.mplanet > 0) { const L = ttvFromTable(ttvTable, { mstar, per: t.ephemeris.per, mOut: o.mplanet, ratio }); if (L.inside && L.stable) k.circular_amp_min = r3(L.amp * 1440); else if (!L.inside) k.outside_table = true;
        // with its catalogued eccentricity, from the table of eccentric companions (one orientation of the orbit)
        if (ttvEcc && o.ecc > 0.05) { const X = ttvFromTable(ttvEcc, { mstar, per: t.ephemeris.per, mOut: o.mplanet, ratio, ecc: o.ecc, omega: Number.isFinite(o.omega) ? o.omega : undefined }); if (X.inside && X.stable) { k.eccentric_amp_min = r3(X.amp * 1440); if (X.omega !== null && X.omega !== undefined) k.omega = r3(X.omega); if (X.amp_range) k.eccentric_amp_range_min = X.amp_range.map((v) => r3(v * 1440)); } } }
      known.push(k);
    }
    return { mstar: r3(mstar), n: E.n, rms_line_min: r3(E.rms_line_min), rms_fit_min: r3(E.rms_fit_min), beyond_errors: E.beyond_errors, terms: E.terms.map((x) => ({ amp_min: r3(x.amp_min), period_days: r4(x.period_days), period_epochs: r4(x.period_epochs) })),
      cells: E.prior ? E.prior.cells : 0, groups: E.prior ? E.prior.modes.length : 0, modes: E.prior ? E.prior.modes.slice(0, 5).map((m) => ({ ratio: m.ratio.map(r4), period_days: m.period_days.map(r4), mass_mjup: m.mass_mjup.map(r3), mass_mearth: m.mass_mearth.map(r3), cells: m.cells, ...curveOf(ttvTable, E.prior, m) })) : [],
      ...(E.prior_ecc ? { ecc_modes: (() => {   // the three largest eccentric groups, and any group that holds a known planet of the system (named)
        const em = E.prior_ecc.modes.filter((m) => m.ecc > 0), holds = (m) => (known.find((k) => !k.inner && k.mass_mjup > 0 && k.ratio >= m.ratio[0] - 0.01 && k.ratio <= m.ratio[1] + 0.01 && k.mass_mjup >= m.mass_mjup[0] && k.mass_mjup <= m.mass_mjup[1]) || {}).name;
        return em.map((m, i) => ({ m, i, holds: holds(m) })).filter((x) => x.i < 3 || x.holds).slice(0, 6).map(({ m, holds: hn }) => ({ ecc: m.ecc, ...(m.omega !== undefined ? { omega: m.omega } : {}), ratio: m.ratio.map(r4), period_days: m.period_days.map(r4), mass_mjup: m.mass_mjup.map(r3), cells: m.cells, ...(hn ? { holds: hn } : {}), ...curveOf(ttvEcc, E.prior_ecc, m) })); })() } : {}),
      half_amplitude_min: r3(E.half_amplitude_min), known, covers: { ratio: E.grid.ratio, mass_mjup: E.grid.mass_mjup.map(r3) } };
  } catch { return null; }
}

const index = [], built = new Date().toISOString().slice(0, 10); let bytes = 0;
for (const s of [...sys.values()].sort((a, b) => a.tic - b.tic)) {
  const planets = [...s.planets.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  for (const P of planets) { const c = companionOf(s, P); if (c) P.companion_estimate = c; }
  const rec = { format: 'esl-survey-system', version: SURVEY_VERSION, built, host: s.host, tic: s.tic, star: s.star, planets, search: s.search, followup: s.followup || null }, txt = JSON.stringify(rec);
  writeFileSync(join(to, 'systems', `${s.tic}.json`), txt); bytes += txt.length;
  const p = s.star && s.star.parameters;
  index.push({ tic: s.tic, host: s.host, planets: planets.map((x) => x.name), times: planets.reduce((n, x) => n + ((x.timing && x.timing.n) || 0), 0), fits: planets.filter((x) => x.fit && x.fit.status === 'ok').length,
    flags: [...new Set(planets.flatMap((x) => (x.timing && x.timing.flags) || []))], star: p ? { teff: Math.round(p.teff.median), rstar: p.rstar ? +p.rstar.median.toFixed(3) : null } : null,
    searched: !!s.search, followup: !!s.followup, unknown_signals: s.search ? s.search.new.length : null });
}
// every ephemeris of the timing stage, for the planner's choice "ESL survey" (src/plan/targets.js; surveyEphemeris decides which hold a period)
const eph = packEphemerides(plan, { version: SURVEY_VERSION, built }); writeFileSync(join(to, 'ephemerides.json'), JSON.stringify(eph));
console.log(`${Object.keys(eph.planets).length} ephemerides for planning (${(JSON.stringify(eph).length / 1e3).toFixed(0)} kB), ${Object.values(eph.planets).filter((r) => r[7] > 0).length} with an allowance for timing variations`);
writeFileSync(join(to, 'index.json'), JSON.stringify({ format: 'esl-survey-index', version: SURVEY_VERSION, built, systems: index }));
console.log(`${index.length} systems, ${(bytes / 1e6).toFixed(1)} MB (${(bytes / Math.max(1, index.length) / 1e3).toFixed(0)} kB each) in ${to}; ${index.filter((x) => x.star).length} with a star, ${index.reduce((n, x) => n + x.fits, 0)} global fits, ${index.filter((x) => x.searched).length} searched, ${estimated} companion estimates from flagged timing`);
