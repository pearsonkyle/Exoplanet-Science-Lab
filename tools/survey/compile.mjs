// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's results, one file per star: what the stages wrote (timing, search, stars, fit under data-src/survey/)
// joined into <to>/systems/<tic>.json and an index <to>/index.json, which the survey's system page reads
// (survey/?system=<host or TIC>, src/survey/).
//
//   node tools/survey/compile.mjs [--tics a,b] [--to data-src/survey/site]
//
// A system file: { format: 'esl-survey-system', version, built, host, tic, star (the SED fit, or null),
//   planets: [{ name, candidate_of_tess, timing (ephemeris, O-C, flags; null without one), fit (the global fit, with `fold`:
//     its windows folded and binned with the model, globalFold; null), catalogue (the NASA archive's values, named so),
//     archive (what the archives hold: velocities, published transit times; archivetally) }],
//   search (the signals found, which are not known, the periodogram; null when the star was not searched),
//   followup ({ residual, dynamics, nbody } of tools/survey/residual.mjs, dynamics.mjs and nbody.mjs; null without) }.
// Also <to>/ephemerides.json: the ephemeris of every planet and candidate the timing stage has one for (all stars, whatever --tics).
// Everything in it is ours: catalogue values appear only where a stage compared with them, and are named so.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SURVEY_VERSION, planningEntry, packEphemerides, sectorTiming } from '../../src/core/survey.js';
import { ttvEstimate, ttvFromTable, readTtvTable, ttvModeCurve, ttvCurveAt } from '../../src/core/ttvtable.js';
import { residualClean, residualViews } from '../../src/core/searchapi.js';
import { companionWindows } from '../../src/core/followup.js';
import { globalFold } from '../../src/core/surveyfit.js';
import { tallyTable } from '../../src/core/archivetally.js';
import { planetFile } from '../../src/core/tessproducts.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const src = arg('--from', 'data-src/survey'), to = arg('--to', 'data-src/survey/site'), only = arg('--tics') ? new Set(arg('--tics').split(',').map((s) => s.trim())) : null;
mkdirSync(join(to, 'systems'), { recursive: true });
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, ls = (d) => (existsSync(join(src, d)) ? readdirSync(join(src, d)).filter((f) => f.endsWith('.json')) : []);
const sys = new Map(), at = (tic, host) => { const k = String(tic); if (!sys.has(k)) sys.set(k, { host: host || null, tic: +tic, star: null, planets: new Map(), search: null }); const s = sys.get(k); if (!s.host && host) s.host = host; return s; };
const keep = (tic) => tic != null && (!only || only.has(String(tic))), plan = [];
for (const f of ls('timing')) { const t = read(join(src, 'timing', f)); if (!t) continue; plan.push({ name: t.planet, entry: planningEntry(t) }); if (!keep(t.tic)) continue; const { format, version, built, host, tic, product, ...rest } = t; at(tic, host).planets.set(t.planet, { name: t.planet, candidate_of_tess: !!t.candidate_of_tess, timing: { built, ...rest }, fit: null }); }
for (const f of ls('fit')) { const t = read(join(src, 'fit', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, planet, ...rest } = t, s = at(tic, host); if (!s.planets.has(planet)) s.planets.set(planet, { name: planet, candidate_of_tess: /^TOI-\d+\.\d+$/.test(planet), timing: null, fit: null }); s.planets.get(planet).fit = rest; }
// the joint fit with the archives' velocities (joint.mjs) and the long baseline with the literature's times (baseline.mjs)
const planetOf = (t) => { const s = at(t.tic, t.host); if (!s.planets.has(t.planet)) s.planets.set(t.planet, { name: t.planet, candidate_of_tess: /^TOI-\d+\.\d+$/.test(t.planet), timing: null, fit: null }); return s.planets.get(t.planet); };
for (const f of ls('joint')) { const t = read(join(src, 'joint', f)); if (!t || !keep(t.tic) || t.status !== 'ok') continue; const p = t.parameters, pick = Object.fromEntries(['k_ms', 'mplanet', 'mplanet_earth', 'ecc', 'omega', 'rprs', 'inc'].filter((k) => p[k]).map((k) => [k, p[k]]));
  planetOf(t).joint = { status: 'ok', built: t.built, converged: !!t.converged, parameters: pick, rv: t.rv, used: (t.velocities.used || []).map((v) => ({ name: v.name, n: v.n })), left: (t.velocities.left || []).map((v) => v.name), in_transit_left_out: t.in_transit_left_out || 0, catalogue: t.catalogue || null, windows: t.windows, warnings: t.warnings || [] }; }
// one planet's transits of several missions in one fit, limb darkening per band (multifit.mjs)
for (const f of ls('multi')) { const t = read(join(src, 'multi', f)); if (!t || !keep(t.tic) || t.status !== 'ok') continue; const p = t.parameters;
  planetOf(t).multi = { status: 'ok', built: t.built, missions: t.missions, converged: !!t.converged, shifted: !!t.shifted, chi2: t.chi2, points: t.points,
    parameters: Object.fromEntries(Object.keys(p).filter((k) => /^(rprs|depth_ppm|b|inc|ars|t14_h|per|t0|t0_last|ld[01](_band\d+)?)$/.test(k)).map((k) => [k, p[k]])),
    bands: (t.bands || []).map((b) => ({ label: b.label, windows: b.windows, points: b.points, chi2: b.chi2 })), single: (t.single || []).map((x) => ({ mission: x.mission, rprs: x.rprs })),
    rprs_between_missions_sigma: t.rprs_between_missions_sigma ?? null, warnings: t.warnings || [] }; }
for (const f of ls('baseline')) { const t = read(join(src, 'baseline', f)); if (!t || !keep(t.tic) || t.status !== 'ok' || !t.quadratic || Object.keys(t.groups).length < 2) continue;
  planetOf(t).baseline = { n: t.n, span_years: t.span_years, groups: t.groups, n_clipped: t.n_clipped, linear: t.linear, quadratic: t.quadratic, flags: t.flags, notes: t.notes, tide: t.tide || null,
    // the times of the page's long-baseline figure (minutes to 0.001)
    oc: (t.oc || []).map((r) => ({ t: +r.t.toFixed(6), epoch: r.epoch, oc_min: +r.oc_min.toFixed(3), err_min: +r.err_min.toFixed(3), data: r.data, ref: r.ref, ...(Number.isFinite(r.curve_min) ? { curve_min: +r.curve_min.toFixed(3) } : {}) })) }; }
for (const f of ls('stars')) { const t = read(join(src, 'stars', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; at(tic, host).star = rest; }
// follow-up of a star (tools/survey/residual.mjs, dynamics.mjs): the search with the known planets taken out at their measured times, the archives' velocities, the dynamics
for (const f of ls('residual')) { const t = read(join(src, 'residual', f)); if (!t || !keep(t.tic)) continue; if (t.spectrum && !t.spectrum.snr_clean) { const c = residualClean(t); if (c) t.spectrum = { ...t.spectrum, ...c }; }   // files written before the residual spectrum was cleaned of aliases
  const { format, version, host, tic, ...rest } = t; const s = at(tic, host);
  { const i0 = (rest.iterations || []).find((x) => x.step === 0); if (i0 && !i0.snr_clean) { const v = residualViews(rest); if (v.observed) i0.snr_clean = v.observed.snr_clean; } }   // the as-observed spectrum without aliases, for older files
  s.followup = { ...(s.followup || {}), residual: rest }; }
for (const f of ls('dynamics')) { const t = read(join(src, 'dynamics', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; const s = at(tic, host); s.followup = { ...(s.followup || {}), dynamics: rest }; }
// N-body fits of a star (tools/survey/nbody.mjs): the fitted session's posterior, shown on the Follow-up card with a link to the analysis
for (const f of ls('nbody')) { const t = read(join(src, 'nbody', f)); if (!t || !keep(t.tic)) continue; const s = at(t.tic, t.host); s.followup = { ...(s.followup || {}), nbody: t.fits }; }
for (const f of ls('search')) { const t = read(join(src, 'search', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; at(tic, host).search = rest; }

// a planet whose timing is flagged: which outer companion would give that O − C (the look-up table of three-body
// integrations, src/core/ttvtable.js). Starting bounds for a fit, shown as such on the page.
const ttvFile = 'public/nbody/ttv_table.eslt', ttvTable = existsSync(ttvFile) ? readTtvTable(new Uint8Array(readFileSync(ttvFile))) : null, eccFile = 'public/nbody/ttv_table_ecc.eslt', ttvEcc = existsSync(eccFile) ? readTtvTable(new Uint8Array(readFileSync(eccFile))) : null; const innFile = 'public/nbody/ttv_table_inner.eslt', ttvInner = existsSync(innFile) ? readTtvTable(new Uint8Array(readFileSync(innFile))) : null; let estimated = 0;
function companionOf(s, P) {
  const t = P.timing, f = P.fit && P.fit.status === 'ok' ? P.fit : null, sp = s.star && s.star.parameters, mstar = f && f.star && f.star.mstar ? f.star.mstar[0] : sp && sp.mstar ? sp.mstar.median : null;
  if (!ttvTable || !t || t.status !== 'ok' || !(t.flags || []).length || !(mstar > 0)) return null;
  const oc = t.oc.filter((r) => !(r.bad && r.bad.length)); if (oc.length < 8) return null;
  // the transiting planet's own mass picks the table's layer (the catalogue's; without one the tables' defaults)
  const mIn = P.catalogue && P.catalogue.mass_mjup > 0 ? P.catalogue.mass_mjup : undefined, own = mIn ? { mIn } : {};
  try {
    const E = ttvEstimate(ttvTable, { times: oc.map((r) => r.t), errs: oc.map((r) => r.err_min / 1440), epochs: oc.map((r) => r.epoch), per: t.ephemeris.per, mstar, ...own }, { ...(ttvEcc ? { eccentric: ttvEcc } : {}), ...(ttvInner ? { inner: ttvInner } : {}) }), r3 = (v) => +v.toPrecision(3), r4 = (v) => +v.toPrecision(4);
    estimated++;
    // what each group's companion would do to these times (ttvModeCurve: the table's terms, their phases fitted), for the O−C figure
    // (chi2: the curve against the times; every curve has the same free numbers, so it ranks the groups as the evidence would)
    const curveOf = (T, pr, m) => { try { const c = ttvModeCurve(T, { mstar, per: t.ephemeris.per, qIn: pr.layer }, m, oc.map((r) => r.epoch), oc.map((r) => r.oc_min), oc.map((r) => r.err_min)); return c ? { curve: c, chi2: r3(oc.reduce((a, r) => a + ((r.oc_min - ttvCurveAt(c, r.epoch)) / r.err_min) ** 2, 0)) } : {}; } catch { return {}; } };
    const best = (rows, n) => rows.map((x, i) => ({ x, i })).sort((a, b) => (a.x.chi2 ?? Infinity) - (b.x.chi2 ?? Infinity) || a.i - b.i).filter((q, k) => k < n || q.x.holds || q.x.near).map((q) => q.x);
    // the group nearest in period ratio to each known planet on its side of the orbit (`near`): the closest thing the table has to that planet
    const nearest = (rows, inner) => { for (const k of known.filter((q) => !!q.inner === inner)) { let bi = -1, bd = Infinity; rows.forEach((m, i) => { const d = k.ratio >= m.ratio[0] && k.ratio <= m.ratio[1] ? 0 : Math.min(Math.abs(Math.log(m.ratio[0] / k.ratio)), Math.abs(Math.log(m.ratio[1] / k.ratio))); if (d < bd) { bd = d; bi = i; } }); if (bi >= 0 && !rows[bi].holds) rows[bi].near = k.name; } return rows; };
    // the system's other known planets against the estimate: what each would give on a circular orbit (outer ones in the table's range)
    const cat = (s.followup && s.followup.dynamics && s.followup.dynamics.catalogue_planets) || [], seen = new Set(), known = [];
    for (const o of [...cat, ...[...s.planets.values()].map((x) => ({ name: x.name, per: x.timing && x.timing.ephemeris ? x.timing.ephemeris.per : null }))]) {
      if (!o || o.name === P.name || seen.has(o.name) || !(o.per > 0)) continue; seen.add(o.name);
      const ratio = o.per / t.ephemeris.per, k = { name: o.name, period_days: r4(o.per), ratio: r4(ratio), ...(o.mplanet > 0 ? { mass_mjup: r3(o.mplanet) } : {}), ...(o.ecc > 0 ? { ecc: o.ecc } : {}) };
      if (ratio < 1) { k.inner = true; if (ttvInner && o.mplanet > 0) { const L = ttvFromTable(ttvInner, { mstar, per: t.ephemeris.per, ...own, mOut: o.mplanet, ratio }); if (L.inside && L.stable) k.circular_amp_min = r3(L.amp * 1440); else if (!L.inside) k.outside_table = true; } }
      else if (o.mplanet > 0) { const L = ttvFromTable(ttvTable, { mstar, per: t.ephemeris.per, ...own, mOut: o.mplanet, ratio }); if (L.inside && L.stable) k.circular_amp_min = r3(L.amp * 1440); else if (!L.inside) k.outside_table = true;
        // with its catalogued eccentricity, from the table of eccentric companions (one orientation of the orbit)
        if (ttvEcc && o.ecc > 0.05) { const X = ttvFromTable(ttvEcc, { mstar, per: t.ephemeris.per, ...own, mOut: o.mplanet, ratio, ecc: o.ecc, omega: Number.isFinite(o.omega) ? o.omega : undefined }); if (X.inside && X.stable) { k.eccentric_amp_min = r3(X.amp * 1440); if (X.omega !== null && X.omega !== undefined) k.omega = r3(X.omega); if (X.amp_range) k.eccentric_amp_range_min = X.amp_range.map((v) => r3(v * 1440)); } } }
      known.push(k);
    }
    const holdsOf = (m, inner) => { const k = known.find((q) => !!q.inner === inner && q.mass_mjup > 0 && q.ratio >= m.ratio[0] - 0.01 && q.ratio <= m.ratio[1] + 0.01 && q.mass_mjup >= m.mass_mjup[0] && q.mass_mjup <= m.mass_mjup[1]); return k ? { holds: k.name } : {}; };
    return { mstar: r3(mstar), n: E.n, rms_line_min: r3(E.rms_line_min), rms_fit_min: r3(E.rms_fit_min), beyond_errors: E.beyond_errors, terms: E.terms.map((x) => ({ amp_min: r3(x.amp_min), period_days: r4(x.period_days), period_epochs: r4(x.period_epochs) })),
      cells: E.prior ? E.prior.cells : 0, groups: E.prior ? E.prior.modes.length : 0, modes: E.prior ? best(nearest(E.prior.modes.slice(0, 40).map((m) => ({ ratio: m.ratio.map(r4), period_days: m.period_days.map(r4), mass_mjup: m.mass_mjup.map(r3), mass_mearth: m.mass_mearth.map(r3), cells: m.cells, ...holdsOf(m, false), ...curveOf(ttvTable, E.prior, m) })), false), 5) : [],
      // a companion inside the transiting planet's orbit (the inner-companion table): the same look-up there
      ...(E.prior_inner ? { inner_groups: E.prior_inner.modes.length, inner_modes: best(nearest(E.prior_inner.modes.slice(0, 40).map((m) => ({ inner: true, ratio: m.ratio.map(r4), period_days: m.period_days.map(r4), mass_mjup: m.mass_mjup.map(r3), mass_mearth: m.mass_mearth.map(r3), cells: m.cells, ...holdsOf(m, true), ...curveOf(ttvInner, E.prior_inner, m) })), true), 5) } : {}),
      ...(E.prior_ecc ? { ecc_modes: (() => {   // the three largest eccentric groups, and any group that holds a known planet of the system (named)
        const em = E.prior_ecc.modes.filter((m) => m.ecc > 0), holds = (m) => (known.find((k) => !k.inner && k.mass_mjup > 0 && k.ratio >= m.ratio[0] - 0.01 && k.ratio <= m.ratio[1] + 0.01 && k.mass_mjup >= m.mass_mjup[0] && k.mass_mjup <= m.mass_mjup[1]) || {}).name;
        return em.map((m, i) => ({ m, i, holds: holds(m) })).filter((x) => x.i < 3 || x.holds).slice(0, 6).map(({ m, holds: hn }) => ({ ecc: m.ecc, ...(m.omega !== undefined ? { omega: m.omega } : {}), ratio: m.ratio.map(r4), period_days: m.period_days.map(r4), mass_mjup: m.mass_mjup.map(r3), cells: m.cells, ...(hn ? { holds: hn } : {}), ...curveOf(ttvEcc, E.prior_ecc, m) })); })() } : {}),
      half_amplitude_min: r3(E.half_amplitude_min), known, covers: { ratio: E.grid.ratio, mass_mjup: E.grid.mass_mjup.map(r3) } };
  } catch { return null; }
}

// ---- what the page adds to a planet: the catalogue's values (named so), the global fit as a folded light curve, and what the archives hold ----
const nea = read('public/catalog-table/nea.json'), NC = nea ? nea.columns.map((c) => c[0]) : [], cellOf = (x) => (Array.isArray(x) ? x[0] : x), nv = (r, k) => { const v = cellOf(r[NC.indexOf(k)]); return typeof v === 'number' && Number.isFinite(v) ? v : null; };
const neaByTic = new Map(); if (nea) for (const r of nea.rows) { const tic = (String(cellOf(r[NC.indexOf('tic_id')]) || '').match(/\d+/) || [])[0]; if (tic) { if (!neaByTic.has(tic)) neaByTic.set(tic, []); neaByTic.get(tic).push(r); } }
const catalogueOf = (r) => { const o = { period_days: nv(r, 'pl_orbper'), ephemeris_period_days: nv(r, 'eph_per'), ephemeris_t0: nv(r, 'eph_tmid'), mass_mjup: nv(r, 'pl_bmassj'), radius_rjup: nv(r, 'pl_radj'), rprs: nv(r, 'pl_ratror'), depth_percent: nv(r, 'pl_trandep'), ecc: nv(r, 'pl_orbeccen'), omega: nv(r, 'pl_orblper'), inc: nv(r, 'pl_orbincl'), duration_hours: nv(r, 'pl_trandur'), transiting: !!cellOf(r[NC.indexOf('tran_flag')]), from: 'NASA Exoplanet Archive' }; for (const k of Object.keys(o)) if (o[k] === null) delete o[k]; return o; };
const tallyRaw = read('public/archive/tally.json'), dirProd = arg('--products', 'data-src/tess/out'), fileOf = planetFile;
const archiveOf = (name) => { if (!tallyRaw) return null; try { const r = tallyTable(tallyRaw, { names: [name] })[0]; return r ? { rv_points: r.rv_distinct, rv_archives: r.rv_archives, rv_span_days: r.rv_span_days, rv_by: r.rv, transit_times: r.transit_times, transit_times_tess: r.transit_times_tess, transit_times_kepler: r.transit_times_kepler, transit_times_literature: r.transit_times_literature, transit_times_span_days: r.transit_times_span_days, spectra: r.spectra } : null; } catch { return null; } };
// a planet too shallow to time transit by transit (tools/survey/shallow.mjs): how it was treated (`mode`: sectors, folded,
// none), the fold at one period, and for one timed sector by sector its sector ephemerides and O − C; not the list of every transit
const shallowOf = (name) => { const t = read(join(src, 'shallow', fileOf(name))); if (!t || !t.mode) return null; const { format, version, host, tic, planet, transits, sectors, ...rest } = t;
  // a planet found sector by sector: the O − C of its sectors' mid-times with its period search (sectorTiming)
  const T = sectorTiming(t), oc = T && T.status === 'ok' ? { n: T.n, rms_min: T.rms_min, chi2r: T.ephemeris.chi2r, flags: T.flags, periodic: T.periodic ? { period_days: T.periodic.period_days, amp_min: T.periodic.amp_min, fap: T.periodic.fap, alias_risk: !!T.periodic.alias_risk } : null } : null;
  return { ...rest, n_sectors: sectors.length, ...(t.mode === 'sectors' ? { sectors } : {}), transits: (transits || []).length, ...(oc ? { sector_oc: oc } : {}) }; };
// every planet of the star in one fit, per mission (sysfit.mjs): each planet's numbers, the shared star's density
for (const f of ls('system_fit')) { const t = read(join(src, 'system_fit', f)); if (!t || !keep(t.tic) || t.status !== 'ok') continue;
  for (const x of t.planets) { const P = planetOf({ tic: t.tic, host: t.host, planet: x.planet }), cur = P.system_fit, w = (r) => (r.star.rho_star.hi - r.star.rho_star.lo) / r.star.rho_star.median;
    if (cur && cur._w <= w(t)) continue;   // the mission where the star's density is best held
    P.system_fit = { _w: w(t), mission: t.mission, built: t.built, converged: !!t.converged, planets: t.planets.map((y) => y.planet), windows: x.windows, parameters: x.parameters, rho_star: t.star.rho_star, warnings: t.warnings || [] }; } }
const foldOf = (P) => { const f = P.fit; if (!f || f.status !== 'ok') return null;
  if (f.stacked) { const sp = read(join(src, 'shallow', 'products', fileOf(P.name)));
    if (!sp || !sp.windows) return null;
    try { return globalFold(sp, null, f, { shifts: new Map(sp.shifts || []) }); } catch { return null; } }
  const prod = read(join(dirProd, fileOf(P.name))); if (!prod || !prod.windows) return null;
  const t = P.timing, shifts = f.shifted && t && t.oc ? new Map((t.oc_own || t.oc).map((x) => [x.product_epoch ?? x.epoch, x.oc_min / 1440])) : null;
  try { return globalFold(prod, null, f, { shifts }); } catch { return null; } };

const index = [], built = new Date().toISOString().slice(0, 10); let bytes = 0;
for (const s of [...sys.values()].sort((a, b) => a.tic - b.tic)) {
  const planets = [...s.planets.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  // the catalogue's planets of this star: its values beside ours, and the planets we have no result for yet
  for (const r of neaByTic.get(String(s.tic)) || []) { const name = cellOf(r[NC.indexOf('pl_name')]); let P = planets.find((x) => x.name === name); if (!P) { if (!cellOf(r[NC.indexOf('tran_flag')])) continue; P = { name, candidate_of_tess: false, timing: null, fit: null }; planets.push(P); } P.catalogue = catalogueOf(r); }   // (a planet that does not transit gets no card: it is named among the known planets of the companion estimate)
  planets.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  // each companion group against the residual search of the same star (companionWindows): what was tested there, the
  // largest dip, the size a transiting companion would have been found at. Read off the search; nothing is fitted.
  const seenIn = (P, c) => { const R = s.followup && s.followup.residual, f = P.fit && P.fit.status === 'ok' ? P.fit : null; if (!R || !R.spectrum) return;
    const rstar = f && f.star && f.star.rstar ? f.star.rstar[0] : s.star && s.star.parameters && s.star.parameters.rstar ? s.star.parameters.rstar.median : null, b = f && f.parameters.b ? f.parameters.b.median : null;
    for (const m of [...(c.modes || []), ...(c.inner_modes || []), ...(c.ecc_modes || [])]) { const w = companionWindows([m], R, { rstar, b, per: P.timing.ephemeris.per })[0];
      if (w) m.seen = { searched: w.searched, peak: w.peak, above_noise: w.above_noise, noise_snr: w.noise_snr, noise_from: w.noise_from, depth_limit_ppm: w.depth_limit_ppm, radius_limit_rearth: w.radius_limit_rearth, b_coplanar: w.b_coplanar, transits_if_coplanar: w.transits_if_coplanar, listed: w.listed.length }; } };
  for (const P of planets) { const c = companionOf(s, P); if (c) { P.companion_estimate = c; seenIn(P, c); } const fo = foldOf(P); if (fo) P.fit = { ...P.fit, fold: fo }; const ar = archiveOf(P.name); if (ar) P.archive = ar; const sh = shallowOf(P.name); if (sh) P.shallow = sh; if (P.system_fit) delete P.system_fit._w; }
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
