// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The analyzer's scripting surface (window.__esl.api, makeAPI() in src/main.js) implemented on a session
// document instead of the page, through src/core only. The MCP server drives this, so the same tool handlers
// (tools.js) work with and without a browser, and the Node tests exercise them against real fits.
//
// It follows the page where that matters for an analysis (parameter keys, relative times in state(), what
// loading data does to T mid and to the tick boxes) and is simpler elsewhere: default priors are plain
// rules rather than the page's (which use the transit duration), limb darkening that follows the star takes
// its coefficients from the bundled table at the star's values and keeps them in step when those are set, but
// Teff and [Fe/H] are not sampled with the coefficients following them (the page and Python do that), and a
// catalogue look-up does not invent a stand-in light curve.

import { activeParams, PLANET_FIELDS, planetKey, ECC_PARAMS, lcJitterKey } from '../core/model.js';
import { LD_LAWS } from '../core/limbdark.js';
import { validatePrior } from '../core/priors.js';
import { parseLightCurve, parseRV, combineEpochs, nearestEpoch } from '../core/data.js';
import { parseTimings } from '../core/ephemeris.js';
import { readTimingIndex, timingOf, timingRows } from '../core/timesources.js';
import { arsFromKepler } from '../core/rv.js';
import { deriveSystem } from '../core/derive.js';
import { FORMAT, FORMAT_VERSION, validateSession, valuesFromSession, planetValuesOf, runSession, specFromSession } from '../core/session.js';
import { buildProblem } from '../core/model.js';
import { loadIndex, lookupHost, systemFromRows, encyclopaediaRows } from '../core/catalog.js';
import EU_SOURCE from '../core/sources/eu.js';
import { lcBlock, isPlanetExtra, companionSearchOf, addCompanionInto, setLimbDarkening as lawInto } from './ops.js';
import { ldSourceFor, ldFromStar } from '../core/pyentry.js';
import { FILTERS } from '../core/ldest.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const base = (k) => String(k).split('@')[0];
const r6 = (x) => Number(Number(x).toPrecision(6));
const STAR_KEYS = ['teff', 'feh', 'mstar', 'rstar', 'logg'];

export const EXAMPLE_LIST = [
  { id: 'single', title: 'Single transit', about: 'HAT-P-32 b · simulated ground-based night with an airmass trend', kinds: ['transit'] },
  { id: 'hd80606-tess', title: 'TESS transit of HD 80606 b', about: 'the 12-hour transit of a planet on an e = 0.93 orbit', kinds: ['transit'] },
  { id: 'multi', title: 'Several transits, one fit', about: 'five simulated nights, each with its own airmass trend; the period is free', kinds: ['transit'] },
  { id: 'hd80606-rv', title: 'Radial velocities of HD 80606 b', about: '264 velocities from seven instruments over 20 years', kinds: ['rv'] },
  { id: 'hd80606-joint', title: 'HD 80606 b: transit, velocities and timing together', about: 'a joint fit of the three kinds of data', kinds: ['transit', 'rv', 'ephemeris'] },
  { id: 'toy1873', hidden: true, title: 'Three planets', about: 'three transiting planets and velocities, masses free', kinds: ['transit', 'rv'] },
  // the rest of the analyzer's worked examples that have a stored session (public/examples/results)
  { id: 'hd80606-rm', title: 'HD 80606 b: the Rossiter–McLaughlin effect', about: 'velocities through the transit: the spin–orbit angle', kinds: ['rv'] },
  { id: 'toi1873', hidden: true, title: 'TOI-1873: two planets and a candidate, TESS + NEID', about: 'real TESS photometry and NEID velocities', kinds: ['transit', 'rv'] },
  { id: 'phasecurve', title: 'WASP-43 b: full-orbit phase curve', about: 'the planet\'s own light around the orbit', kinds: ['transit', 'phase'] },
  { id: 'eclipsemap', title: 'WASP-43 b: eclipse map', about: 'the day side mapped from the eclipse shape', kinds: ['transit', 'phase'] },
  { id: 'eclipsemap-sim', title: 'Eclipse map at JWST precision (simulated)', about: 'a map recovered from a simulated eclipse', kinds: ['transit', 'phase'] },
  { id: 'exomoon', title: 'A planet with a moon (simulated)', about: 'transits with a moon\'s dips and timing shifts', kinds: ['transit', 'moon'] },
  { id: 'toi1873-oc', hidden: true, title: 'TOI-1873: ephemerides, O − C and periodogram', about: 'mid-transit times of three planets', kinds: ['ephemeris'] },
  { id: 'kepler88', title: 'Kepler-88: weighing a hidden planet by transit timing (real data)', about: 'Kepler mid-transit times and an N-body fit', kinds: ['ephemeris', 'nbody'] },
  { id: 'ttvpair', title: 'Masses from timing alone (simulated)', about: 'two planets near resonance, masses from their timing variations', kinds: ['ephemeris', 'nbody'] },
  { id: 'nbody', title: 'Timing variations from an unseen companion (simulated)', about: 'a transiting planet pulled by a planet that does not transit', kinds: ['ephemeris', 'nbody'] },
  { id: 'toi2202', title: 'TOI-2202: the hidden planet c from timing and velocities (N-body, real data)', about: '18 TESS transit times of b and HARPS velocities in one N-body fit', kinds: ['ephemeris', 'rv', 'nbody'] },
  // the analyzer's examples built from mid-transit times (no stored session): the catalogue's planet and the times, timing in the fit
  { id: 'decay', title: 'Orbital decay of WASP-12 b', about: '457 mid-transit times over 15 years: is the period changing? (fit_ephemeris, then timing_periodogram)', kinds: ['ephemeris'] },
  { id: 'decay-archive', title: 'Orbital decay of WASP-12 b from the published times', about: 'every published mid-transit time the site keeps, each transit once (fit_ephemeris)', kinds: ['ephemeris'] },
  { id: 'companion-table', title: 'A hidden companion from timing (TOI-2202 b)', about: '18 TESS transit times; companion_estimate, then companion_search', kinds: ['ephemeris'] },
  { id: 'ephemeris', title: 'Ephemeris from 40 mid-transit times (simulated)', about: 'an exercise list from EXOTIC\'s sample data: fit_ephemeris and timing_periodogram', kinds: ['ephemeris'] },
];
// how the timing examples are built: the planet from the catalogue (none: a simulated planet at that period) and its times
const TIMING_EXAMPLES = {
  decay: { planet: 'WASP-12 b', file: 'examples/ephemeris/wasp12_decay_times.csv' },
  'decay-archive': { planet: 'WASP-12 b', archive: true },
  'companion-table': { planet: 'TOI-2202 b', archive: true },
  ephemeris: { planet: null, per: 2.7962868, file: 'examples/ephemeris/transit_times.csv' },
};

/** An empty session to start from. */
export function blankSession(name = 'New system') {
  return { format: FORMAT, version: FORMAT_VERSION, software: { name: 'exoplanet-science-lab', version: '0.2.0', commit: null }, created: new Date().toISOString(), name, title: name, notes: '',
    star: { teff: 5700, teffErr: 100, logg: 4.4, loggErr: 0.1, feh: 0, fehErr: 0.1, rstar: 1, rstarErr: 0.05, mstar: 1, mstarErr: 0.05 },
    limb_darkening: { law: 'quadratic', mode: 'coeffs', band: '', coefficients: [0.4, 0.26] },
    planets: [{ letter: 'b', parameters: { rprs: 0.1, ars: 8.8, inc: 88, per: 3, tmid: 0, ecc: 0, omega: 0 } }], kepler: false, time_reference: 0,
    data: { light_curve: null, radial_velocity: [], timing: [] },
    fit: { use: { lc: true, rv: false, timing: false }, free: [], fixed: { a2: 0 }, priors: {}, timing_noise: 0, sampler: { nlive: 400, fracRemain: 0.01, seed: 42, maxCalls: 1e6 } }, ui: { planet: '' }, result: null };
}

/**
 * createDocApi({ session, fetchText, fetchJson, store }) -> the api.
 *   fetchText(path)   text of a file under the site's public folder ("examples/results/single.json")
 *   fetchJson(name)   parsed JSON of a file of the catalogue folder ("index.json")
 *   store             { save(doc, name) -> meta, list() -> [meta], get(id) -> doc|null, delete(id) } for save/open
 *   ldTable           the bundled limb-darkening table (LD_TABLE of src/data/ld_table.js), for coefficients that follow the star
 */
export function createDocApi({ session, fetchText, fetchJson, store, ldTable = null } = {}) {
  let doc = session ? clone(validateSession(session)) : blankSession(), running = false, stopFlag = false, catalog = null, euRecords = null;
  const UNDO = [], REDO = [];
  const push = () => { UNDO.push(JSON.stringify(doc)); if (UNDO.length > 30) UNDO.shift(); REDO.length = 0; };
  const tRef = () => doc.time_reference || 0;
  const sfxOf = (i) => (i ? doc.planets[i].letter : '');
  const shown = () => { const i = doc.planets.findIndex((p, k) => sfxOf(k) === ((doc.ui || {}).planet || '')); return Math.max(0, i); };
  const lc = () => (doc.data || {}).light_curve;
  const nEpochs = () => { const L = lc(); return L ? (L.epochs && L.epochs.length > 1 ? L.epochs.length : 1) : 0; };
  const rvOn = () => !!(doc.fit.use || {}).rv && (doc.data.radial_velocity || []).length > 0;
  // optional terms of the model are on when a key of theirs has a value (as on the page): light-curve jitter "jitlc",
  // dilution "dil", Rossiter–McLaughlin "vsini" (with velocities), and √e cos ω, √e sin ω in place of e and ω
  const fixedHas = (b) => Object.entries(doc.fit.fixed || {}).some(([k, x]) => base(k) === b && Number.isFinite(x));
  const sqrtE = (sfx) => Number.isFinite((doc.fit.fixed || {})[planetKey('secosw', sfx)]) && Number.isFinite((doc.fit.fixed || {})[planetKey('sesinw', sfx)]);
  const actParams = () => {
    const L = lc(), air = !L || !L.airmass ? false : nEpochs() > 1 ? L.epochs.map((e) => !!e.airmass) : true, nRV = (doc.data.radial_velocity || []).length, many = doc.planets.length > 1;
    // light-curve jitter is per epoch: the epochs are listed even without airmass columns
    const airJ = L && fixedHas('jitlc') && nEpochs() > 1 ? (Array.isArray(air) ? air : L.epochs.map(() => false)) : air;
    const out = activeParams((doc.limb_darkening || {}).law || 'quadratic', airJ, { planets: doc.planets.map((p, i) => ({ sfx: sfxOf(i), letter: p.letter })), kepler: !!doc.kepler, mass: !!doc.kepler || nRV > 0 || !!doc.nbody || many || !!(doc.ui || {}).mass, rv: (doc.data.radial_velocity || []).map((r) => r.name),
      moons: doc.planets.map((p, i) => (p.parameters.rmoon !== undefined ? sfxOf(i) : null)).filter((x) => x !== null), phase: Object.fromEntries(doc.planets.map((p, i) => (p.parameters.fpfs !== undefined ? [sfxOf(i), doc.phase || { mode: 'harmonic' }] : null)).filter(Boolean)),
      lcJitter: !!L && fixedHas('jitlc'), dilution: !!L && fixedHas('dil'), rm: nRV > 0 && fixedHas('vsini') });
    // a planet whose eccentricity is sampled as √e cos ω, √e sin ω lists those two in place of ecc and omega
    return out.flatMap((p) => {
      if (p.group !== 'planet' || !sqrtE(p.planet || '') || (p.base !== 'ecc' && p.base !== 'omega')) return [p];
      const e = ECC_PARAMS[p.base === 'ecc' ? 0 : 1], L2 = doc.planets.find((x, i) => sfxOf(i) === (p.planet || ''));
      return [{ ...e, key: planetKey(e.key, p.planet || ''), base: e.key, planet: p.planet || '', label: many ? `${e.label} · ${L2.letter}` : e.label, group: 'planet' }];
    });
  };
  const values = () => { const v = valuesFromSession(doc); for (const k of STAR_KEYS) if (Number.isFinite((doc.star || {})[k])) v[k] = doc.star[k]; return v; };
  const priors = () => (doc.fit.priors = doc.fit.priors || {});
  const freeEntry = (key) => doc.fit.free.find((f) => f.key === key);
  const rel = (key, p) => (base(key) === 'tmid' && p ? (p.type === 'uniform' ? { ...p, a: p.a - tRef(), b: p.b - tRef() } : { ...p, a: p.a - tRef() }) : p);
  const abs = (key, p) => (base(key) === 'tmid' && p ? (p.type === 'uniform' ? { ...p, a: p.a + tRef(), b: p.b + tRef() } : { ...p, a: p.a + tRef() }) : p);

  /** A plain default prior around the current value (stored in the document's terms: tmid absolute). */
  function defaultPrior(key) {
    const b = base(key), v = values()[key] ?? 0, sfx = PLANET_FIELDS.includes(b) ? key.split('@')[1] || '' : '';
    let t14 = 0.1; try { t14 = deriveSystem(planetValuesOf(values(), sfx, doc.kepler), doc.star || {}).t14 || 0.1; } catch { /* keep the guess */ }
    const U = (a, c) => ({ type: 'uniform', a: r6(a), b: r6(c) }), N = (a, c) => ({ type: 'normal', a, b: r6(c) });
    switch (b) {
      case 'rprs': return U(Math.max(0.001, v * 0.5), Math.min(0.6, v * 1.6));
      case 'ars': return U(Math.max(1.2, v * 0.75), v * 1.3);
      case 'inc': return U(Math.max(60, v - 5), 90);
      case 'per': return N(v, Math.max(1e-6, v * 1e-5));
      case 'tmid': { const w = Math.max(0.01, 0.2 * t14), a = v + tRef(); return { type: 'uniform', a: Number((a - w).toFixed(6)), b: Number((a + w).toFixed(6)) }; }
      case 'ecc': return U(0, Math.min(0.95, Math.max(0.2, v + 0.2)));
      case 'omega': return U(v - 180, v + 180);
      case 'mplanet': return U(0, Math.max(5 * v, 0.02));
      case 'K': return U(0, Math.max(5 * v, 10));
      case 'a2': return U(-0.2, 0.2);
      case 'rvlin': return U(-0.1, 0.1);
      case 'rvquad': return U(-1e-3, 1e-3);
      case 'jit': return U(0, 30);
      case 'vsini': return U(0, Math.max(20, 3 * v));
      case 'lambda': return U(-180, 180);
      case 'secosw': case 'sesinw': return U(Math.max(-1, v - 0.3), Math.min(1, v + 0.3));
      case 'dil': return U(0, Math.max(1, 3 * v));
      case 'jitlc': { const L = lc(), e = L ? [...L.flux_err].filter((x) => x > 0).sort((a, c) => a - c) : []; return U(0, Math.max(5 * v, e.length ? r6(5e6 * e[e.length >> 1]) : 1000)); }
      case 'rmoon': case 'fpfs': return U(0, Math.max(5 * v, 0.01));
      case 'permoon': return U(Math.max(1e-3, v * 0.3), v * 3);
      case 'phmoon': return U(0, 1);
      case 'mmoon': return U(0, Math.max(5 * v, 0.1));
      case 'imoon': return U(0, 180);
      case 'hotspot': return U(-90, 90);
      case 'contrast': return U(0, 1);
      case 'mstar': case 'rstar': { const e = (doc.star || {})[b + 'Err']; return N(r6(v), e > 0 ? e : 0.05 * v); }
      case 'teff': return N(v, (doc.star || {}).teffErr || 100);
      case 'feh': return N(v, (doc.star || {}).fehErr || 0.1);
      default: return /^ld[0-3]$/.test(b) ? U(Math.max(-1.5, v - 0.3), Math.min(1.5, v + 0.3)) : U(v - 1, v + 1);
    }
  }
  function setValue(key, v) {
    v = Number(v); if (!Number.isFinite(v)) throw new Error(`${key}: not a number`);
    const b = base(key), sfx = key.split('@')[1] || '';
    if (STAR_KEYS.includes(key)) doc.star = { ...doc.star, [key]: v };
    else if (PLANET_FIELDS.includes(b) || isPlanetExtra(b)) { const i = sfx ? doc.planets.findIndex((p, k) => k > 0 && p.letter === sfx) : 0; if (i < 0) throw new Error(`no planet ${sfx}`); doc.planets[i].parameters[b] = b === 'tmid' ? v + tRef() : v; }
    else if (/^ld[0-3]$/.test(key)) { const n = LD_LAWS[doc.limb_darkening.law].names.length, j = Number(key[2]); if (j >= n) throw new Error(`${key} is not a coefficient of the ${doc.limb_darkening.law} law`); doc.limb_darkening.coefficients[j] = v; }
    else doc.fit.fixed = { ...doc.fit.fixed, [key]: v };
  }
  function known(key) { const p = actParams().find((x) => x.key === key); if (!p && !STAR_KEYS.includes(key)) throw new Error(`"${key}" is not a parameter of this set-up (parameters: ${actParams().map((x) => x.key).join(', ')})`); return p; }
  function ensureRV() {
    for (const p of actParams()) {
      if (p.base === 'mplanet') { const i = p.planet ? doc.planets.findIndex((x) => x.letter === p.planet) : 0; if (!(doc.planets[i].parameters.mplanet >= 0)) doc.planets[i].parameters.mplanet = 1; }
      else if (p.group === 'rv' && !Number.isFinite(doc.fit.fixed[p.key])) doc.fit.fixed[p.key] = 0;
    }
  }
  function fromCatalogSystem(sys, kinds, snapshot) {
    const val = (v, k, d) => (v[k] && Number.isFinite(v[k].value) ? v[k].value : d), err = (v, k) => (v[k] && v[k].err > 0 ? v[k].err : 0);
    const sv = sys.star.values, wantRV = kinds.includes('rv'), wantLC = kinds.includes('transit') || !kinds.length;
    const d = blankSession(sys.host);
    d.star = { teff: Math.round(val(sv, 'teff', 5700)), teffErr: Math.round(err(sv, 'teff')) || 100, logg: Number(val(sv, 'logg', 4.4).toFixed(3)), loggErr: err(sv, 'logg') || 0.1, feh: Number(val(sv, 'feh', 0).toFixed(3)), fehErr: err(sv, 'feh') || 0.1,
      rstar: Number(val(sv, 'rstar', 1).toFixed(4)), rstarErr: Number((err(sv, 'rstar') || 0.05 * val(sv, 'rstar', 1)).toFixed(4)), mstar: Number(val(sv, 'mstar', 1).toFixed(4)), mstarErr: Number((err(sv, 'mstar') || 0.05 * val(sv, 'mstar', 1)).toFixed(4)) };
    const letters = sys.planets.map((p, i) => (p.planet.match(/\s([a-z])$/) || [])[1] || 'bcdefghij'[i]);
    d.planets = sys.planets.map((p, i) => { const v = p.values; return { letter: letters[i], parameters: { rprs: val(v, 'rprs', 0.1), ars: val(v, 'ars', 10), inc: val(v, 'inc', 89), per: val(v, 'per', 3), tmid: val(v, 'tmid', 0), ecc: val(v, 'ecc', 0), omega: val(v, 'omega', 0), ...(Number.isFinite(val(v, 'mplanet', NaN)) ? { mplanet: val(v, 'mplanet') } : wantRV ? { mplanet: 0.1 } : {}) },
      // a planet the catalogue does not list as transiting (issue #45): its Rp/R*, inclination and mid-transit time are stand-ins
      ...(p.reference && p.reference.transit === false ? { transiting: false } : {}) }; });
    d.kepler = wantRV; d.time_reference = Math.floor(d.planets[0].parameters.tmid) || 0;
    sys.planets.forEach((p, i) => {
      const key = (f) => (i ? `${f}@${letters[i]}` : f);
      for (const [f, pr] of Object.entries(p.priors || {})) if (['rprs', 'ars', 'inc', 'per', 'tmid', 'ecc', 'omega', 'mplanet'].includes(f) && Number.isFinite(pr.a) && Number.isFinite(pr.b)) d.fit.priors[key(f)] = { type: pr.type, a: pr.a, b: pr.b };
      if (wantLC && d.planets[i].transiting !== false) for (const f of ['rprs', 'inc', 'tmid']) d.fit.free.push({ key: key(f), prior: d.fit.priors[key(f)] });
    });
    d.notes = `Parameters for ${sys.host} from the NASA Exoplanet Archive snapshot of ${snapshot}. No observations are loaded.`;
    d.sources = { host: sys.host, snapshot, planets: sys.planets.map((p, i) => ({ letter: letters[i], planet: p.planet, reference: p.reference })) };
    return d;
  }

  /**
   * Every free parameter gets a prior. The catalogue gives none for a quantity it does not list (Rp/R* and T mid of a
   * planet known from velocities or imaging), and a free parameter without one cannot be put into a model (issue #44).
   */
  function fillPriors() {
    doc.fit.priors = doc.fit.priors || {};
    doc.fit.free = doc.fit.free.map((f) => (f.prior && !validatePrior(f.prior) ? f : { ...f, prior: (doc.fit.priors[f.key] = defaultPrior(f.key)) }));
  }

  // ---- limb darkening that follows the star (issue #47) ------------------------------------------------------------
  /** The bundled passband a name means: its own name, without "(approx.)", or the one band that ends with it ("V": Johnson V). */
  function bandOf(name) {
    const all = Object.keys(FILTERS), q = String(name || '').trim(), low = q.toLowerCase(), short = (k) => k.replace(' (approx.)', '');
    const hit = all.find((k) => k === q) || all.find((k) => k.toLowerCase() === low || short(k).toLowerCase() === low);
    if (hit) return hit;
    for (const set of [all.filter((k) => short(k).endsWith(' ' + q)), all.filter((k) => short(k).toLowerCase().endsWith(' ' + low)), all.filter((k) => short(k).toLowerCase().includes(low))]) if (q && set.length === 1) return set[0];
    throw new Error(`"${name}" is not ${q && all.some((k) => short(k).toLowerCase().includes(low)) ? 'one passband (several match)' : 'a passband of the table'}. Give band as one of: ${all.map(short).join(', ')}.`);
  }
  /** The coefficients the star implies for a law in a band: { coeffs, band, source: 'table' | 'grey', clamped }. */
  function starLD(law, band) {
    if (!ldTable) throw new Error('limb darkening that follows the star needs the coefficient table, which is not available here: give the coefficients');
    const st = doc.star || {}; if (!Number.isFinite(st.teff)) throw new Error('limb darkening that follows the star needs the stellar temperature: set_parameters {"values": {"teff": <K>}} or lookup_planet first');
    const src = ldSourceFor({ limb_darkening: { law, band } }, { ld: ldTable, spectral: null }, law), r = ldFromStar(src, st);
    return { coeffs: r.coeffs.map((c) => Number(c.toFixed(5))), band: src.band, source: src.source, clamped: !!r.clamped };
  }
  /** Keep the coefficients in step with the star while they follow it. */
  function syncLD() { const ld = doc.limb_darkening; if (ld && ld.mode === 'star' && ld.law !== 'uniform' && ld.band && ldTable) { try { ld.coefficients = starLD(ld.law, ld.band).coeffs; } catch { /* the star has no temperature: the coefficients stay */ } } }
  /** A coefficient set or freed by hand is a parameter again. */
  const ownLD = (key) => { if (/^ld[0-3]$/.test(key) && doc.limb_darkening && doc.limb_darkening.mode === 'star') doc.limb_darkening.mode = 'coeffs'; };

  /** Rp/R* given or freed by the user: the planet is treated as transiting from here on. */
  const transits = (key) => { const sfx = key.split('@')[1] || '', p = doc.planets.find((x, i) => sfxOf(i) === sfx); if (p && p.transiting === false) delete p.transiting; };

  const api = {
    state() {
      const v = values(), L = lc(), act = actParams(), P = priors();
      return { name: doc.name, planets: doc.planets.map((p) => p.letter), showing: doc.planets[shown()].letter, kepler: !!doc.kepler, nonTransiting: doc.planets.filter((p) => p.transiting === false).map((p) => p.letter),
        lightCurve: { name: L ? L.name : '', points: L ? L.time.length : 0, epochs: nEpochs(), airmass: !!(L && L.airmass), inFit: !!(doc.fit.use || {}).lc && !!L, timeReference: tRef() },
        radialVelocity: (doc.data.radial_velocity || []).map((r) => ({ name: r.name, points: r.time.length })), rvInFit: rvOn(), timing: { points: (doc.data.timing || []).length, inFit: !!(doc.fit.use || {}).timing },
        parameters: act.map((p) => { const f = freeEntry(p.key); return { key: p.key, label: p.label, unit: p.unit || '', value: v[p.key], free: !!f, prior: rel(p.key, (f && f.prior) || P[p.key] || null), group: p.group }; }),
        star: { ...doc.star }, limbDarkening: { law: doc.limb_darkening.law, mode: doc.limb_darkening.mode || 'coeffs', band: doc.limb_darkening.band || '' }, sampler: { ...doc.fit.sampler }, running, hasResult: !!doc.result, chi2: api._chi2() };
    },
    _chi2() { try { const det = buildProblem({ ...specFromSession(doc), free: [] }).detail([]); return det ? det.chi2 : null; } catch { return null; } },
    examples: () => EXAMPLE_LIST.filter((e) => !e.hidden).map((e) => ({ ...e })),
    async loadExample(id, { fresh = false } = {}) {
      if (!EXAMPLE_LIST.some((e) => e.id === id)) throw new Error(`no example "${id}"`);
      if (!fetchText) throw new Error('examples are not available here');
      const X = TIMING_EXAMPLES[id];
      if (X) {
        let rows;
        if (X.file) rows = parseTimings(await fetchText(X.file)).rows.map((r) => ({ t: r.t, e: r.e, src: r.src || 'example' }));
        else { const raw = JSON.parse(await fetchText('timing/index.json')), e = readTimingIndex(raw).find(X.planet); rows = timingRows(timingOf(raw, JSON.parse(await fetchText(`timing/s${e.shard}.json`)), e.name).filter((r) => r.source !== 'nea-ps')).map((r) => ({ t: r.t, e: r.e, src: r.src })); }
        if (X.planet) await api.lookup(X.planet, ['ephemeris']);
        else { push(); doc = blankSession('Simulated planet'); const t0 = rows[0].t; doc.time_reference = Math.floor(t0); Object.assign(doc.planets[0].parameters, { per: X.per, tmid: t0 - doc.time_reference }); fillPriors(); }
        const L = doc.planets[0].letter;
        doc.data.timing = rows.map((r) => ({ planet: L, kind: 'transit', time: r.t, err: r.e, source: r.src }));
        doc.fit.use = { lc: false, rv: false, timing: true }; doc.result = null;
        doc.title = doc.name; doc.notes = `Worked example "${id}": ${rows.length} mid-transit times of ${X.planet || 'a simulated planet'}. fit_ephemeris gives the linear and quadratic ephemeris; timing_periodogram searches the O − C.`;
        for (const k of ['per', 'tmid']) api.setFree(k, true);
        return true;
      }
      const d = JSON.parse(await fetchText(`examples/results/${id}.json`)); if (fresh) d.result = null;
      api.importSession(d); return true;
    },
    async lookup(name, kinds = ['transit']) {
      if (!fetchJson) throw new Error('the catalogue is not available here');
      if (!catalog) catalog = await loadIndex(fetchJson);
      const L = await lookupHost(catalog, name, fetchJson);
      if (!L || !L.rows || !L.rows.length) {
        // a planet only the Exoplanet Encyclopaedia lists (archive_holdings counts them): its rows in the archive's columns
        if (fetchText && !euRecords) { try { const j = JSON.parse(await fetchText(EU_SOURCE.file)); euRecords = { ...EU_SOURCE.records(j), date: j.date }; } catch { euRecords = { records: [], date: null }; } }
        const E = euRecords && encyclopaediaRows(euRecords.records, name);
        if (!E) throw new Error(`${name} is in neither the NASA archive's catalog snapshot nor the Exoplanet Encyclopaedia's`);
        const sys = systemFromRows(E.planet ? E.rows.filter((r) => r.pl_name === E.planet) : E.rows, { use: kinds.length === 1 ? kinds[0] : 'all' });
        push(); doc = fromCatalogSystem(sys, kinds, euRecords.date);
        for (const [k, c] of [['ra', 'ra'], ['dec', 'dec']]) if (Number.isFinite(E.system[c])) doc.star[k] = E.system[c];
        doc.sources.catalogue = 'exoplanet.eu'; fillPriors();
        doc.notes = `Parameters for ${E.planet || sys.host} from the Exoplanet Encyclopaedia (exoplanet.eu) snapshot of ${euRecords.date}: the NASA Exoplanet Archive's snapshot does not list it. One value per quantity without its paper; Rp/R* and a/R* follow from its radii and semi-major axis.${sys.planets.some((p) => !(p.values.tmid && Number.isFinite(p.values.tmid.value))) ? ' No mid-transit time is given: find_transit_times sets the published ones.' : ''} No observations are loaded.`;
        return true;
      }
      const rows = L.planet ? L.rows.filter((r) => r.pl_name === L.planet) : L.rows;
      push(); doc = fromCatalogSystem(systemFromRows(rows, { use: kinds.length === 1 ? kinds[0] : 'all' }), kinds, L.snapshot || catalog.date); fillPriors(); return true;
    },
    /**
     * Turn on the optional terms the given keys belong to, where the model supports them, each at a neutral starting value:
     * vsini / lambda (Rossiter–McLaughlin: needs velocities), jitlc and dil (need a light curve), secosw / sesinw (a
     * planet's e and ω, re-expressed). Keys that are already parameters, or are not optional ones, are left alone.
     * Returns the sentences saying what was turned on.
     */
    enableKeys(keys = []) {
      const have = new Set(actParams().map((p) => p.key)), notes = [], fx = () => (doc.fit.fixed = { ...(doc.fit.fixed || {}) });
      let pushed = false; const once = () => { if (!pushed) { push(); pushed = true; doc.result = null; } };
      for (const key of keys) {
        if (have.has(key)) continue;
        const b = base(key), sfx = key.split('@')[1] || '';
        // the planet mass is listed with velocities, Kepler mode, N-body or several planets; naming it lists it (a companion search needs it)
        if (b === 'mplanet' && !sfx) { once(); doc.ui = { ...(doc.ui || {}), mass: true }; if (!Number.isFinite(doc.planets[0].parameters.mplanet)) doc.planets[0].parameters.mplanet = 0; continue; }
        if (b === 'vsini' || b === 'lambda') {
          if (!(doc.data.radial_velocity || []).length) throw new Error(`"${key}" belongs to the Rossiter–McLaughlin effect, which needs radial velocities taken through a transit: load them first (load_radial_velocities, find_radial_velocities with load=true)`);
          if (b === 'lambda' && sfx && !doc.planets.some((p, i) => i > 0 && p.letter === sfx)) throw new Error(`no planet ${sfx}`);
          once(); const f = fx(); if (!Number.isFinite(f.vsini)) { f.vsini = 2; notes.push('Rossiter–McLaughlin effect turned on: vsini starts at 2 km/s (set the star\'s measured v sin i with set_parameters, or free it) and lambda at 0°. The anomaly is only in velocities taken during a transit.'); }
          doc.planets.forEach((p, i) => { const k = planetKey('lambda', sfxOf(i)); if (!Number.isFinite(f[k])) f[k] = 0; });
        } else if (b === 'jitlc' || b === 'dil') {
          if (!lc()) throw new Error(`"${key}" is a term of the light curve: load one first`);
          once(); const f = fx();
          if (b === 'dil') { if (key !== 'dil') throw new Error('the dilution key is "dil"'); f.dil = 0; notes.push('Dilution turned on at 0 (flux of other stars in the aperture over the target\'s): give it its value with set_parameters, or free it with an informative prior; depth and dilution are degenerate.'); }
          else { const n = nEpochs(), want = Array.from({ length: n }, (_, k) => lcJitterKey(k, n)); if (!want.includes(key)) throw new Error(`the light-curve jitter ${n > 1 ? 'keys are ' + want.join(', ') + ' (one per epoch)' : 'key is "jitlc"'}`); for (const k of want) if (!Number.isFinite(f[k])) f[k] = 0; notes.push(`Light-curve jitter turned on (${want.join(', ')}, in ppm): extra white noise added in quadrature to the error bars.`); }
        } else if (b === 'secosw' || b === 'sesinw') {
          const i = sfx ? doc.planets.findIndex((p, k) => k > 0 && p.letter === sfx) : 0; if (i < 0) throw new Error(`no planet ${sfx}`);
          once(); const f = fx(), q = doc.planets[i].parameters, e = Math.max(0, q.ecc || 0), w = ((q.omega || 0) * Math.PI) / 180, kc = planetKey('secosw', sfx), ks = planetKey('sesinw', sfx);
          f[kc] = r6(Math.sqrt(e) * Math.cos(w)); f[ks] = r6(Math.sqrt(e) * Math.sin(w));
          doc.fit.free = doc.fit.free.filter((x) => x.key !== planetKey('ecc', sfx) && x.key !== planetKey('omega', sfx));
          notes.push(`The eccentricity of planet ${doc.planets[i].letter} is now given by ${kc} and ${ks} (√e cos ω, √e sin ω) in place of ecc and omega: free both together; uniform priors on them are uniform in e and ω.`);
        }
      }
      return notes;
    },
    /** Search the shown planet's mid-transit times for an unseen companion (ops.companionSearchOf). */
    async companionSearch(o = {}) { if (running) throw new Error('a fit is running'); return companionSearchOf(doc, o); },
    /** Add the companion a search found as a planet with the N-body model on (ops.addCompanionInto). Returns its letter. */
    addCompanion(cell) { const o = addCompanionInto(doc, cell); push(); doc = o.doc; return o.letter; },
    setValue(key, v) { if (!STAR_KEYS.includes(key)) known(key); push(); ownLD(key); setValue(key, v); doc.result = null; if (base(key) === 'rprs') transits(key); if (STAR_KEYS.includes(key)) syncLD(); },
    setFree(key, on) {
      if (base(key) === 'ars') throw new Error('a/R★ cannot be fitted: use Kepler\'s law and fit M★');
      if (on && (key === 'teff' || key === 'feh') && (doc.limb_darkening || {}).mode === 'star') throw new Error(`${key} cannot be sampled here: this server takes the limb-darkening coefficients from the star's fixed values. Sampling Teff or [Fe/H] with the coefficients following them is done by the web app and by the Python package (Session.run); here, free the coefficients instead (set_free ld0, ld1).`);
      known(key); push(); doc.result = null; if (on && base(key) === 'rprs') transits(key); if (on) ownLD(key);
      const f = freeEntry(key);
      if (on && !f) { const p = known(key) || {}, pr = priors()[key] || (priors()[key] = defaultPrior(key)); doc.fit.free.push({ key, label: p.label || key, unit: p.unit || '', prior: { ...pr } }); }
      if (!on && f) { priors()[key] = f.prior; doc.fit.free = doc.fit.free.filter((x) => x !== f); }
    },
    setPrior(key, prior) {
      const bad = validatePrior(prior); if (bad) throw new Error(`prior for ${key}: ${bad}`);
      push(); const p = abs(key, { type: prior.type, a: Number(prior.a), b: Number(prior.b) }); priors()[key] = p; const f = freeEntry(key); if (f) f.prior = { ...p };
    },
    /**
     * The law and where its coefficients come from, as the page's call: { law, coeffs: [..] | 'star', mode: 'star' | 'coeffs', band }.
     * law defaults to the current one. In "star" mode the coefficients are the bundled table's at the star's Teff, log g and
     * [Fe/H] in the band, and are no longer free. Returns { law, mode, band, coeffs, note }.
     */
    setLimbDarkening(o = {}) {
      const old = doc.limb_darkening || {}, law = o.law || old.law || 'quadratic', given = Array.isArray(o.coeffs) ? o.coeffs : null;
      const star = law !== 'uniform' && (o.mode ? o.mode === 'star' : o.coeffs === 'star' || (old.mode === 'star' && !given));
      if (star && given) throw new Error('give the coefficients, or follow_star=true to take them from the star, not both');
      const band = o.band !== undefined && o.band !== '' ? bandOf(o.band) : old.band && FILTERS[old.band] ? old.band : '';
      if (star && !band) throw new Error(`give "band", the passband of the light curve: one of ${Object.keys(FILTERS).map((k) => k.replace(' (approx.)', '')).join(', ')}`);
      const info = star ? starLD(law, band) : null, out = lawInto(doc, { law, coefficients: info ? info.coeffs : given || undefined });
      push(); doc = out.doc; doc.limb_darkening = { ...doc.limb_darkening, mode: star ? 'star' : 'coeffs', band };
      if (star) doc.fit.free = doc.fit.free.filter((f) => !/^ld[0-3]$/.test(f.key));
      const st = doc.star || {}, note = star
        ? `${info.source === 'grey' ? 'From a grey-atmosphere estimate (the table does not hold this band)' : 'From the bundled PHOENIX table'} at Teff ${st.teff} K, log g ${st.logg ?? 4.44}, [Fe/H] ${st.feh ?? 0} in ${info.band}${info.clamped ? '; the star is outside the table, so the nearest edge was used' : ''}. The coefficients are fixed and are set again when the star's values change. To fit them instead, free them (set_free ld0, ...).`
        : out.defaulted ? 'The coefficients are the law\'s generic defaults, not values for this star and band: set follow_star=true with a band, set them, or free them (set_free).'
          : o.band !== undefined && !given && law !== 'uniform' ? 'The band was noted; the coefficients did not change. follow_star=true takes them from the star in this band.' : undefined;
      return { law, mode: star ? 'star' : 'coeffs', band, coeffs: [...doc.limb_darkening.coefficients], note };
    },
    setUse(use) { push(); doc.fit.use = { ...doc.fit.use, ...use }; if (doc.fit.use.rv) ensureRV(); doc.result = null; },
    setKepler(on) {
      push(); on = !!on; doc.result = null;
      if (!on) { const v = values(); doc.planets.forEach((p, i) => { const o = planetValuesOf(v, sfxOf(i), true); if (Number.isFinite(o.ars)) p.parameters.ars = Number(o.ars.toPrecision(8)); }); }
      doc.kepler = on; doc.fit.free = doc.fit.free.filter((f) => base(f.key) !== 'ars' && (on || !['mstar', 'rstar'].includes(f.key)));
      if (on) for (const p of doc.planets) if (!(p.parameters.mplanet >= 0)) p.parameters.mplanet = 0;
    },
    setSampler(o) { push(); doc.fit.sampler = { ...doc.fit.sampler, ...o }; },
    loadLightCurve(text, name = 'Light curve') {
      const p = parseLightCurve(text, name, { time: 'auto', flux: 'auto' });
      push(); const b = doc.planets[0].parameters, tmidOld = b.tmid;
      doc.time_reference = p.tRef || 0;
      doc.data.light_curve = lcBlock({ ...p, name }, { exposure_min: p.meta.exptimeMin || cadenceMin(p), synthetic: false });
      if (p.meta.planet) doc.name = p.meta.planet;
      // as the page: T mid moves by whole periods onto the data, the first planet alone remains, priors are rebuilt
      const tAbs = Array.from(p.t, (x) => x + (p.tRef || 0));
      b.tmid = p.meta.tmid !== undefined ? p.meta.tmid + (p.tRef || 0) : nearestEpoch(tmidOld, b.per, tAbs);
      doc.planets = [doc.planets[0]]; doc.fit.use = { ...doc.fit.use, lc: true }; doc.result = null;
      const keep = new Set(actParams().map((x) => x.key)); doc.fit.priors = {};
      doc.fit.free = doc.fit.free.filter((f) => keep.has(f.key)).map((f) => ({ ...f, prior: (doc.fit.priors[f.key] = defaultPrior(f.key)) }));
      return { points: p.t.length, notes: p.notes || [] };
    },
    addLightCurveEpoch(text, name = 'epoch') {
      const L = lc(); if (!L) return (api.loadLightCurve(text, name), { epochs: 1 });
      const p = parseLightCurve(text, name, { time: 'auto', flux: 'auto' });
      const cur = { name: L.name, tRef: tRef(), t: Float64Array.from(L.time, (x) => x - tRef()), f: Float64Array.from(L.flux), e: Float64Array.from(L.flux_err), airmass: L.airmass ? Float64Array.from(L.airmass) : null, notes: L.notes || [] };
      if (L.epoch && L.epochs.length > 1) { cur.epoch = Int32Array.from(L.epoch); cur.segments = L.epochs.map((e) => ({ name: e.name, airmass: !!e.airmass })); }
      const d = combineEpochs([cur, { ...p, name }]);
      push(); doc.time_reference = d.tRef;
      doc.data.light_curve = lcBlock({ ...d, name: `${doc.name} · ${d.segments.length} epochs` }, { exposure_min: L.exposure_min, synthetic: false }); doc.result = null;
      return { epochs: d.segments.length };
    },
    addRadialVelocities(text, name = 'RV') {
      const r = parseRV(text, name.replace(/\.[a-z0-9]+$/i, ''));
      push(); const taken = new Set(doc.data.radial_velocity.map((x) => x.name)), first = !doc.data.radial_velocity.length;
      if (!tRef()) { const t0 = Math.min(...r.sets.map((x) => x.t[0])); if (t0 > 1e5) { doc.time_reference = Math.floor(t0); if (lc() && lc().time[0] < 1e5) doc.fit.use = { ...doc.fit.use, lc: false }; } }
      for (const s of r.sets) { let nm = s.name, k = 2; while (taken.has(nm)) nm = `${s.name} ${k++}`; taken.add(nm); doc.data.radial_velocity.push({ name: nm, time: Array.from(s.t), velocity: Array.from(s.v), velocity_err: Array.from(s.e) }); }
      doc.fit.use = { ...doc.fit.use, rv: true }; doc.result = null; ensureRV();
      if (first) for (const p of actParams()) if (p.base === 'mplanet' && !freeEntry(p.key)) { const pr = priors()[p.key] || (priors()[p.key] = defaultPrior(p.key)); doc.fit.free.push({ key: p.key, label: p.label, unit: p.unit || '', prior: { ...pr } }); }
      return doc.data.radial_velocity.map((x) => ({ name: x.name, points: x.time.length }));
    },
    /** Attach provenance to loaded velocity sets by name ({ name: source }), as the page keeps it for archive sets. */
    setRVSources(map) {
      for (const r of doc.data.radial_velocity) if (map[r.name]) r.source = { ...map[r.name] };
      return doc.data.radial_velocity.filter((r) => r.source).map((r) => r.name);
    },
    setTimings(text) {
      const p = parseTimings(text), L = doc.planets[shown()].letter, first = doc.planets[0].letter;
      push(); doc.data.timing = [...(doc.data.timing || []).filter((r) => (r.planet || first) !== L || r.kind === 'eclipse'), ...p.rows.map((r) => ({ planet: L, kind: 'transit', time: r.t, err: r.e, source: r.src || 'provided' }))];
      return { times: p.rows.length };
    },
    showPlanet(letter) { const i = doc.planets.findIndex((x) => x.letter === letter); if (i < 0) throw new Error(`no planet ${letter}`); doc.ui = { ...(doc.ui || {}), planet: sfxOf(i) }; },
    setView(o) { doc.ui = { ...(doc.ui || {}), ...(o.view ? { view: o.view } : {}), ...(o.fold !== undefined ? { fold: !!o.fold } : {}), ...(o.allPlanets !== undefined ? { all_planets: !!o.allPlanets } : {}) }; },
    showTab() {},
    /** Run the fit. opts.onProgress receives the sampler's progress ({ it, ncalls, logZ, remFrac, elapsed }). */
    async run(opts = {}) {
      if (running) throw new Error('a fit is already running');
      if (!doc.fit.free.length) throw new Error('Tick at least one parameter to fit.');
      const bad = doc.fit.free.find((f) => validatePrior(f.prior)); if (bad) throw new Error(`Prior for ${bad.key}: ${validatePrior(bad.prior)}.`);
      const u = doc.fit.use || {}, has = { lc: u.lc !== false && !!lc(), rv: rvOn(), timing: !!u.timing && (doc.data.timing || []).length > 0 };
      if (!has.lc && !has.rv && !has.timing) throw new Error('Nothing to fit: include the light curve, the radial velocities or the timing list.');
      running = true; stopFlag = false;
      try {
        const out = await runSession({ ...doc, fit: { ...doc.fit, use: has } }, { keepSamples: true, maxSamples: 1500, onProgress: opts.onProgress || (() => {}), shouldStop: () => stopFlag });
        push(); doc = { ...doc, result: { ...out.session.result, sampler_state: { nlive: out.res.nlive, insertion_p: out.res.insertionP ?? 1, mode: out.res.mode || null } } };
        // the best-fit point becomes the current values, as on the page
        for (const p of doc.result.parameters) { try { setValue(p.key, base(p.key) === 'tmid' ? p.best - tRef() : p.best); } catch { /* a key this document cannot hold */ } }
      } finally { running = false; }
      return api.results();
    },
    stop() { stopFlag = true; },
    results() { if (!doc.result) return null; const r = clone(doc.result); delete r.samples; return r; },
    exportSession(withResult = true) { const d = clone(doc); d.created = new Date().toISOString(); if (!withResult) d.result = null; d.fit.use = { lc: !!(d.fit.use || {}).lc && !!lc(), rv: rvOn(), timing: !!(d.fit.use || {}).timing && (d.data.timing || []).length > 0 }; return d; },
    importSession(d) { validateSession(d); push(); doc = clone(d); doc.data = { light_curve: null, radial_velocity: [], timing: [], ...(doc.data || {}) }; doc.fit = { use: {}, fixed: {}, priors: {}, sampler: {}, ...doc.fit }; return doc; },
    async save(name) { if (!store) throw new Error('saving is not available here'); const d = api.exportSession(true); if (name) d.title = name; return store.save(d, name || d.title || d.name); },
    async listSaved() { return store ? store.list() : []; },
    async openSaved(id) { const d = store && (await store.get(id)); if (!d) throw new Error('that saved analysis no longer exists'); api.importSession(d.session || d); },
    async deleteSaved(id) { if (!store) throw new Error('saving is not available here'); return store.delete(id); },
    undo() { if (!UNDO.length) return false; REDO.push(JSON.stringify(doc)); doc = JSON.parse(UNDO.pop()); return true; },
    redo() { if (!REDO.length) return false; UNDO.push(JSON.stringify(doc)); doc = JSON.parse(REDO.pop()); return true; },
  };
  return api;
}
function cadenceMin(d) { const dt = []; for (let i = 1; i < d.t.length; i++) { const x = d.t[i] - d.t[i - 1]; if (x > 0) dt.push(x); } dt.sort((a, b) => a - b); return dt.length ? Number((dt[dt.length >> 1] * 1440).toPrecision(4)) : 0; }
export { arsFromKepler };
