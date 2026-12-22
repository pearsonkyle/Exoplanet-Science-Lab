// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The session tools as the MCP server builds them (createTools on createDocApi, src/assistant), offline: what a model
// that calls them gets back in the cases of issues #40, #44, #45, #46, #47, #52, #53 and #54. A wrong answer has to be
// impossible, or the error has to say what to call next.   node test/mcpsession.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTools, memoryFiles } from '../src/assistant/tools.js';
import { createDocApi, blankSession } from '../src/assistant/docApi.js';
import { makeRV, massFromK } from '../src/core/rv.js';
import { LD_TABLE } from '../src/data/ld_table.js';
import { TOOL_SPECS, lintSpecs } from '../src/assistant/toolspec.js';
import { editData, bootstrapCap } from '../src/assistant/ops.js';
import { specFromSession } from '../src/core/session.js';
import { buildProblem } from '../src/core/model.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const pub = (p) => readFileSync(fileURLToPath(new URL('../public/' + p, import.meta.url)), 'utf8');
const fetchText = async (p) => pub(p), fetchJson = async (n) => JSON.parse(pub('catalog/' + n));
/** A fresh session with its tools, as mcp/server.mjs makes them. */
const fresh = () => { const api = createDocApi({ fetchText, fetchJson, ldTable: LD_TABLE }), files = memoryFiles(), T = createTools({ api, files, fetchJson, where: 'mcp', blankSession }); return { api, files, T, call: (n, a = {}) => T.call(n, a) }; };

// ---- #40: mid-transit times with no planet loaded ---------------------------------------------------------------------
{
  const S = fresh(), times = pub('examples/ephemeris/wasp12_decay_times.csv');
  S.files.add('times.csv', times);
  const set = await S.call('set_timings', { file: 'times.csv' }), eph = await S.call('fit_ephemeris', { upcoming: 5 }), pg = await S.call('timing_periodogram', {});
  const perOf = (r) => Number(String(r.data.linear.period_d).split('±')[0]);
  check('#40 set_timings with no planet loaded says so and offers lookup_planet or fit_ephemeris without a period; fit_ephemeris finds the period from the times (WASP-12 b\'s 457: 1.09142 d, never the placeholder\'s 3 d), keeps it, and timing_periodogram runs',
    set.ok && /no planet is loaded/.test(set.data.no_planet_loaded) && /lookup_planet/.test(set.data.next) && /without a period/.test(set.data.next) && eph.ok && eph.data.period_source === 'times' && /found from the times themselves/.test(eph.data.epoch_note) && Math.abs(perOf(eph) - 1.09142) < 2e-5 && /now the planet's period/.test(eph.data.period_kept || '') && pg.ok, eph.ok ? eph.data.epoch_note.slice(0, 260) : eph.text.slice(0, 150));
  // two times cannot give a period: refused as before
  const S0 = fresh(); S0.files.add('two.csv', times.split('\n').slice(0, 3).join('\n')); await S0.call('set_timings', { file: 'two.csv' }); const e0 = await S0.call('fit_ephemeris', {});
  check('#40 with two times and no planet, fit_ephemeris refuses and points at lookup_planet or a period', !e0.ok && /no planet is loaded/.test(e0.text) && /lookup_planet/.test(e0.text), e0.text.slice(0, 120));
  const withP = await S.call('fit_ephemeris', { period: 1.0914 }), look = await S.call('lookup_planet', { name: 'WASP-12 b' }), after = await S.call('fit_ephemeris', { upcoming: 5 });
  const per = (r) => Number(String(r.data.linear.period_d).split('±')[0]);
  // the catalogue's period of WASP-12 b is 1.0914 d; the linear fit of these 457 times must agree to 2e-5 d either way
  check('#40 with "period" given the orbits are counted with it, and the planet looked up afterwards (the times kept) gives the same ephemeris: WASP-12 b, 1.09142 d',
    withP.ok && /the period given, P = 1.0914 d/.test(withP.data.epoch_note) && Math.abs(per(withP) - 1.09142) < 2e-5 && look.ok && /mid-transit times/.test((look.data.kept_data || []).join()) && after.ok && after.data.times === withP.data.times && per(after) === per(withP) && after.data.next_transits.length === 5,
    withP.ok && after.ok ? `P = ${withP.data.linear.period_d} d with period given; ${after.data.linear.period_d} d after lookup_planet (${after.data.times} times)` : withP.text + after.text);
  // a period far from the truth: the orbit count is flagged and no transit is predicted from it
  const S2 = fresh(); S2.files.add('times.csv', times); await S2.call('set_timings', { file: 'times.csv' });
  const off = await S2.call('fit_ephemeris', { period: 3 }), bad = await S2.call('fit_ephemeris', { period: -1 });
  check('#40 a period that does not fit the times is flagged and no transits are predicted from it; a period of zero or less is refused',
    off.ok && /orbit count may be wrong/.test(off.data.epoch_note) && off.data.next_transits === undefined && /No transits are predicted/.test(off.data.next_note) && !bad.ok, off.ok ? off.data.epoch_note.slice(0, 120) : off.text);
  // a user who brings only times: the period given to fit_ephemeris becomes the planet's, so the periodogram follows (not when the count is in doubt)
  const S4 = fresh(); S4.files.add('times.csv', times); await S4.call('set_timings', { file: 'times.csv' });
  const e4 = await S4.call('fit_ephemeris', { period: 1.0914 }), pg4 = await S4.call('timing_periodogram', {}), st4 = await S4.call('get_state', {}), p4 = st4.data.parameters.find((q) => q.key === 'per').value;
  const S5 = fresh(); S5.files.add('times.csv', times); await S5.call('set_timings', { file: 'times.csv' }); const e5 = await S5.call('fit_ephemeris', { period: 3 }), pg5 = await S5.call('timing_periodogram', {});
  check('#40 times only: the period given and fitted is kept as the planet\'s, and timing_periodogram then runs; a period that does not fit the times is not kept (the periodogram then counts with the times\' own period)',
    e4.ok && /now the planet's period/.test(e4.data.period_kept) && Math.abs(p4 - 1.09142) < 2e-5 && pg4.ok && pg4.data.peaks.length > 0 && e5.ok && e5.data.period_kept === undefined && /from_times|times themselves/.test(JSON.stringify(e5.data)) && pg5.ok && Math.abs(Number(String(pg5.data.peaks.length >= 0 && (S5.api.state().parameters.find((q) => q.key === 'per') || {}).value)) - 3) < 1e-9, `P kept ${p4}; periodogram ${pg4.ok}`);
  // the 3 d placeholder passed back for times of a 2.796 d planet: refined to the period that counts the orbits, kept, and the periodogram runs on it
  const S6 = fresh(); S6.files.add('mine.csv', pub('examples/ephemeris/transit_times.csv')); await S6.call('set_timings', { file: 'mine.csv' });
  const e6 = await S6.call('fit_ephemeris', { period: 3 }), pg6 = await S6.call('timing_periodogram', {}), p6 = per(e6);
  check('#40 a period a few per cent off (the 3 d placeholder for the example\'s 2.796 d times) is refined, said so, kept, and the periodogram runs with it',
    e6.ok && /does not count the orbits/.test(e6.data.epoch_note) && Math.abs(p6 - 2.79628875) < 1e-6 && /now the planet's period/.test(e6.data.period_kept || '') && pg6.ok, e6.ok ? `${e6.data.linear.period_d}; ${e6.data.epoch_note.slice(0, 160)}` : e6.text);
  const S3 = fresh(); await S3.call('new_session', { name: 'My planet' }); await S3.call('set_parameters', { values: { per: 1.0914 } }); S3.files.add('times.csv', times);
  const set3 = await S3.call('set_timings', { file: 'times.csv' }), eph3 = await S3.call('fit_ephemeris', {});
  check('#40 a new session whose period was set is not a placeholder: set_timings and fit_ephemeris work as before', set3.ok && set3.data.no_planet_loaded === undefined && eph3.ok && Math.abs(per(eph3) - 1.09142) < 2e-5);
}

// ---- a file of an earlier request: a times list is not a light curve, and a worked example's simulation is not "a stand-in" ----
{
  const S = fresh(); S.files.add('times_with_note.csv', pub('examples/ephemeris/transit_times.csv'));
  const lc = await S.call('load_light_curve', { file: 'times_with_note.csv' });
  check('load_light_curve refuses a list of mid-transit times and names set_timings', !lc.ok && /not a light curve/.test(lc.text) && /set_timings/.test(lc.text), lc.text.slice(0, 160));
  await S.call('load_example', { id: 'single', fresh: true }); await S.call('set_sampler', { nlive: 40 });
  const fit = await S.call('run_fit', {});
  check('the single-transit example fits with an unrelated times file attached (the guard is for a light curve the user brought, not any file)', fit.ok, fit.text.slice(0, 160));
}

// ---- every worked example of the analyzer is open to MCP too ------------------------------------------------------------
{
  const { EXAMPLES } = await import('../src/ui/examples.js');
  const S = fresh(), list = (await S.call('list_examples', {})).data.examples.map((e) => e.id), missing = EXAMPLES.filter((e) => !e.hidden).map((e) => e.id).filter((id) => !list.includes(id)), hidden = EXAMPLES.filter((e) => e.hidden).map((e) => e.id), bad = [];
  // a hidden example is neither listed nor opened by the tool (its files stay in public/examples)
  for (const id of hidden) { const r = await S.call('load_example', { id, fresh: true }); if (r.ok) bad.push(`${id}: opened though hidden`); }
  for (const id of list) { const r = await S.call('load_example', { id, fresh: true }); if (!r.ok) bad.push(`${id}: ${r.text.slice(0, 80)}`); }
  check('every listed example of the analyzer page is in list_examples over MCP and opens from its data; the hidden ones are neither listed nor opened', missing.length === 0 && bad.length === 0 && hidden.every((id) => !list.includes(id)), `${list.length} examples, ${hidden.length} hidden${missing.length ? '; missing ' + missing.join(', ') : ''}${bad.length ? '; ' + bad.join(' | ') : ''}`);
}

// ---- #44: get_derived on catalogue systems ----------------------------------------------------------------------------
{
  // the crash: the catalogue gives no prior for a quantity it does not list, and a free parameter without a prior
  // cannot be put into a model. Every look-up must leave a session the model tools can evaluate.
  const S = fresh(), r0 = await S.call('lookup_planet', { name: '2MASS J0320-0446' }), d0 = await S.call('get_derived', {});
  const free0 = S.api.exportSession(false).fit.free;
  check('#44 get_derived answers after lookup_planet "2MASS J0320-0446" (Encyclopaedia only, no radius or mid-transit time): every free parameter has a prior',
    r0.ok && d0.ok && free0.every((f) => f.prior && Number.isFinite(f.prior.a) && Number.isFinite(f.prior.b)), d0.text.slice(0, 120));
  // one catalogue host in four, and the first 400 hosts with several planets (65 of which failed), in one session
  const idx = JSON.parse(pub('catalog/index.json')), nPl = new Map(); for (const p of idx.planets) nPl.set(p[1], (nPl.get(p[1]) || 0) + 1);
  const multi = idx.hosts.map((h, i) => [h[0], nPl.get(i) || 0]).filter((x) => x[1] > 1).slice(0, 400).map((x) => x[0]);
  const names = [...new Set([...idx.hosts.filter((_, i) => i % 4 === 0).map((h) => h[0]), ...multi])], bad = [], t0 = Date.now();
  const nonFinite = /\bNaN\b|\bInfinity\b|\bundefined\b/;
  for (const n of names) {
    const lk = await S.call('lookup_planet', { name: n }); if (!lk.ok) { bad.push(`${n}: lookup_planet ${lk.text.slice(0, 80)}`); continue; }
    for (const [tool, args] of [['get_derived', {}], ['compute_model', {}], ['get_state', {}]]) { const r = await S.call(tool, args); if (!r.ok || nonFinite.test(r.text)) bad.push(`${n}: ${tool} ${r.text.slice(0, 80)}`); }
    const f = S.api.exportSession(false).fit.free.find((x) => !x.prior || !Number.isFinite(x.prior.a) || !Number.isFinite(x.prior.b)); if (f) bad.push(`${n}: ${f.key} is free without a prior`);
  }
  check('#44 lookup_planet then get_derived, compute_model and get_state on one catalogue host in four and on the first 400 hosts with several planets: no error, no non-finite number', bad.length === 0,
    `${names.length} systems (${multi.length} with several planets) in ${((Date.now() - t0) / 1000).toFixed(0)} s${bad.length ? `; ${bad.length} problems: ${bad.slice(0, 4).join(' | ')}` : ''}`);
}

// ---- #53: a look-up of another star does not keep the previous star's observations ---------------------------------
{
  const S = fresh(), kinds = async () => (await S.call('describe_data')).data.data.map((d) => d.handle.split(':')[0]);
  await S.call('load_example', { id: 'hd80606-joint', fresh: true }); const had = await kinds();
  const same = await S.call('lookup_planet', { name: 'HD 80606 b', kinds: ['transit', 'rv'] }), hadSame = await kinds();
  check('#53 the same star looked up again keeps its observations (HD 80606: light curve, 7 velocity sets, timings)',
    same.ok && had.filter((k) => k === 'velocities').length === 7 && had.includes('timing') && had.includes('light_curve') && hadSame.join() === had.join() && same.data.cleared_data === undefined && /7 velocity set/.test(same.data.kept_data.join()), (same.data.kept_data || []).join('; '));
  const other = await S.call('lookup_planet', { name: 'TRAPPIST-1 b' }), st = await S.call('get_state'), left = await kinds();
  check('#53 another star (TRAPPIST-1) takes HD 80606\'s velocities, timings and light curve out of the session and says so; nothing of them is in the fit',
    other.ok && other.data.loaded === 'TRAPPIST-1' && left.length === 0 && other.data.cleared_data.length === 3 && /7 velocity set/.test(other.data.cleared_data.join()) && /mid-transit times/.test(other.data.cleared_data.join()) && /observations of HD 80606, another star/.test(other.data.cleared_note)
    && other.data.kept_data === undefined && st.data.in_fit.radial_velocity === false && st.data.in_fit.timing === false && !st.data.parameters.some((p) => /^jit@/.test(p.key)), other.ok ? `${other.data.cleared_data.join('; ')}. ${other.data.cleared_note}` : other.text);
  const back = await S.call('undo', {}), again = await kinds();
  check('#53 undo brings the previous star back with its observations', back.ok && back.data.system === 'HD 80606' && again.join() === had.join());
  // the user's own file, loaded before any system was chosen, takes the look-up as its star; from then on it is that star's
  const U = fresh(), lcText = pub('examples/toy1873/tess_b.csv'), t = pub('examples/ephemeris/wasp12_decay_times.csv'); U.files.add('night.csv', lcText); U.files.add('t.csv', t);
  await U.call('load_light_curve', { file: 'night.csv' }); await U.call('set_timings', { file: 't.csv' });
  const first = await U.call('lookup_planet', { name: 'WASP-12 b' }), sameStar = await U.call('lookup_planet', { name: 'WASP-12' }), gone = await U.call('lookup_planet', { name: 'HAT-P-7 b' });
  check('#53 a file loaded before a system was chosen stays for the look-up that names its star, and for the same star again; a third look-up of another star takes it out',
    first.ok && first.data.kept_data.length === 2 && first.data.cleared_data === undefined && sameStar.ok && sameStar.data.kept_data.length === 2 && gone.ok && gone.data.cleared_data.length === 2 && U.api.state().lightCurve.points === 0 && U.api.state().timing.points === 0, gone.ok ? gone.data.cleared_note : gone.text);
  // the documented way to say whose file it is: load_light_curve with "planet"
  const again2 = await U.call('load_light_curve', { file: 'night.csv' }), named = await U.call('load_light_curve', { file: 'night.csv', planet: 'WASP-12 b' });
  check('#53 load_light_curve with "planet" keeps the file under that planet, whatever was loaded before; without it, the hint no longer says a look-up keeps the file',
    again2.ok && !/the file stays loaded/.test(again2.data.next) && /"planet" argument/.test(again2.data.next) && named.ok && named.data.system.name === 'WASP-12' && U.api.state().lightCurve.points === 72 && U.api.state().name === 'WASP-12');
  // planets of one star
  const M = fresh(); M.files.add('t.csv', t); await M.call('lookup_planet', { name: 'TRAPPIST-1 b' }); await M.call('set_timings', { file: 't.csv' });
  const sib = await M.call('lookup_planet', { name: 'TRAPPIST-1 c' });
  check('#53 another planet of the same star keeps the data', sib.ok && /mid-transit times/.test((sib.data.kept_data || []).join()) && sib.data.cleared_data === undefined);
}

// ---- #45: planets that do not transit ---------------------------------------------------------------------------------
{
  const S = fresh(), lk = await S.call('lookup_planet', { name: '47 UMa c' }), der = await S.call('get_derived', {}), c = ((der.data || {}).planets || {}).c || {}, st = await S.call('get_state');
  // K by hand: 28.4329 m/s (Mp sin i / M Jup) (M* / M Sun)^(-2/3) (P / yr)^(-1/3) / sqrt(1 - e^2), the planet's mass neglected beside the star's
  const v = S.api.exportSession(false).planets[0].parameters, Khand = 28.4329 * v.mplanet * Math.pow(st.data.star.mstar, -2 / 3) * Math.pow(v.per / 365.25, -1 / 3) / Math.sqrt(1 - v.ecc ** 2);
  check('#45 47 UMa c (velocities only in the catalogue) loads as not transiting: rprs, inc and tmid are not free, the result does not quote Rp/R*, and get_derived gives K and the orbit but no depth, impact parameter, duration or radius',
    lk.ok && /not known to transit/.test(lk.data.not_transiting) && lk.data.rprs === undefined && lk.data.free.length === 0 && /radial velocities/.test(lk.data.next) && der.ok && c.transits === false && c.depth_ppm === undefined && c.impact_parameter === undefined && c.t14_hours === undefined && c.rp_jup === undefined
    && Math.abs(c.K_ms / Khand - 1) < 0.005 && !/depth_ppm|impact_parameter|t14_hours|rp_jup/.test(der.text), der.ok ? `K = ${c.K_ms} m/s (by hand ${Khand.toFixed(3)}); ${lk.data.not_transiting.slice(0, 60)}…` : der.text);
  // velocities of that orbit with K = 10 m/s and 1 m/s noise: the fit gives the mass of K = 10, and no transit quantity
  let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; }, gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const rv = makeRV({ per: v.per, tmid: v.tmid, ecc: v.ecc, omega: v.omega, K: 10 }), rows = Array.from({ length: 60 }, (_, i) => { const t = 2455000 + i * 97.3; return `${t.toFixed(4)}, ${(rv(t) + gauss()).toFixed(3)}, 1.0`; });
  S.files.add('rv.csv', '# bjd, rv_ms, err_ms\n' + rows.join('\n') + '\n');
  await S.call('load_radial_velocities', { file: 'rv.csv' }); await S.call('set_free', { free: ['mplanet'], fixed: ['per', 'ecc', 'omega', 'tmid', 'jit@rv1'] }); await S.call('set_sampler', { nlive: 80, seed: 3 });
  const fit = await S.call('run_fit', {}), d2 = await S.call('get_derived', {}), g = await S.call('get_results', { derived: true }), ex = await S.call('explain_results', {});
  const dk = Object.keys((d2.data || {}).derived || {}).map((k) => k.split(' ')[0]), K = parseFloat(((d2.data || {}).derived || {})[Object.keys((d2.data || {}).derived || {}).find((k) => /^K /.test(k))]);
  const m = fit.ok ? fit.data.parameters[Object.keys(fit.data.parameters)[0]] : '', mFit = parseFloat(m), mTrue = massFromK(10, v.per, v.ecc, 90, st.data.star.mstar);
  check('#45 after a fit of velocities the derived quantities of a non-transiting planet hold K and the mass (as injected), not b, t14, depth, radius or density; the result says the planet is not known to transit',
    fit.ok && fit.data.converged && Math.abs(mFit / mTrue - 1) < 0.1 && Math.abs(K - 10) < 1 && d2.ok && dk.includes('K') && !dk.some((k) => /^(b|t14|t23|depth|rpJup|rpEarth|rhoPlanet|inc|rprs)$/.test(k)) && /not known to transit/.test(d2.data.not_transiting) && /not known to transit/.test(fit.data.not_transiting)
    && g.ok && !Object.keys(g.data.derived).some((k) => /^(b|t14|depth|rpJup) /.test(k)) && ex.ok && /not known to transit/.test(ex.data.sentences.join(' ')) && !/Impact parameter|Transit duration|Planet radius/.test(ex.data.sentences.join(' ')),
    fit.ok ? `mplanet ${m} M Jup (injected ${mTrue.toFixed(4)}), K ${K} m/s (10); derived: ${dk.join(', ')}` : fit.text);
  // saying the planet has a radius ratio makes it a transiting planet again
  const fr = await S.call('set_parameters', { values: { rprs: 0.05 } }), d3 = await S.call('compute_model', {});
  check('#45 giving such a planet a radius ratio (the user says it transits) brings the transit quantities back', fr.ok && d3.ok && d3.data.planets.c.depth_ppm === 2500 && S.api.state().nonTransiting.length === 0);
  // a system with both kinds: 55 Cnc e transits, b, c, d and f do not
  const M = fresh(), cnc = await M.call('lookup_planet', { name: '55 Cnc' }), cd = await M.call('get_derived', {}), pl = (cd.data || {}).planets || {};
  check('#45 55 Cnc: e (transiting) is set up as before, rprs, inc and tmid free and depth and duration derived; b, c, d and f are marked and none of their transit parameters is free',
    cnc.ok && cnc.data.planets[0] === 'e' && cnc.data.free.join() === 'rprs,inc,tmid' && cnc.data.rprs > 0 && /Planets b, c, f, d are not known|Planets b, c, d, f are not known/.test(cnc.data.not_transiting) && pl.e.depth_ppm > 100 && pl.e.t14_hours > 1 && ['b', 'c', 'd', 'f'].every((k) => pl[k].transits === false && pl[k].depth_ppm === undefined),
    cnc.ok ? `free ${cnc.data.free.join(', ')}; e: depth ${pl.e && pl.e.depth_ppm} ppm, T14 ${pl.e && pl.e.t14_hours} h; ${String(cnc.data.not_transiting).slice(0, 40)}…` : cnc.text);
  // against the catalogue's own flag (the index is written by the build, independently of the choice of a solution): one host in ten
  const idx = JSON.parse(pub('catalog/index.json')), flag = new Map(idx.planets.map((x) => [x[0], !!(x[2] & 1)])), wrong = []; let nNT = 0, nT = 0;
  for (const h of idx.hosts.filter((_, i) => i % 10 === 0)) {
    const r = await M.call('lookup_planet', { name: h[0] }); if (!r.ok) { wrong.push(`${h[0]}: ${r.text.slice(0, 60)}`); continue; }
    const nt = M.api.state().nonTransiting, free = r.data.free;
    for (const L of r.data.planets) { const tr = flag.get(`${h[0]} ${L}`); if (tr === undefined) continue; tr ? nT++ : nNT++; if (tr === nt.includes(L)) wrong.push(`${h[0]} ${L}: catalogue transit flag ${tr}, marked not transiting ${nt.includes(L)}`); const key = L === r.data.planets[0] ? 'rprs' : `rprs@${L}`; if (tr !== free.includes(key)) wrong.push(`${h[0]} ${L}: transit flag ${tr} but ${key} free: ${free.includes(key)}`); }
  }
  check('#45 on one catalogue host in ten, exactly the planets without the catalogue\'s transit flag are marked, and rprs is free by default exactly for the others', wrong.length === 0 && nNT > 50 && nT > 200, `${nT} transiting, ${nNT} not${wrong.length ? '; ' + wrong.slice(0, 3).join(' | ') : ''}`);
}

// ---- #47: set_limb_darkening without "law"; coefficients that follow the star ------------------------------------------
{
  const spec = TOOL_SPECS.find((t) => t.name === 'set_limb_darkening'), S = fresh();
  await S.call('load_example', { id: 'single', fresh: true });
  const noLaw = await S.call('set_limb_darkening', { coefficients: [0.41, 0.22] }), ld = S.api.exportSession(false).limb_darkening;
  check('#47 the schema and the behaviour agree: "law" is optional and a call without it keeps the current law (here quadratic, with new coefficients)',
    !(spec.parameters.required || []).includes('law') && /defaults to the current law/.test(spec.description) && !/always needed|web app/.test(spec.description) && lintSpecs().length === 0 && noLaw.ok && noLaw.data.law === 'quadratic' && ld.coefficients.join() === '0.41,0.22', noLaw.text.slice(0, 140));
  // the anchor of test/limbdark.test.mjs: HD 80606 in the TESS band, the ExoTETHyS (PHOENIX) coefficients EXOTIC's examples use,
  // published for Teff 5565 K, log g 4.4, [Fe/H] 0. Compared as profiles, I(mu) = 1 - sum a_n (1 - mu^(n/2)), over mu in [0.05, 1].
  const A = JSON.parse(readFileSync(fileURLToPath(new URL('./limbdark_reference.json', import.meta.url)), 'utf8')).anchor;
  await S.call('set_parameters', { values: { teff: A.teff, logg: A.logg, feh: A.feh } });
  const tie = await S.call('set_limb_darkening', { law: 'nonlinear', follow_star: true, band: 'TESS' }), c = S.api.exportSession(false).limb_darkening;
  const I = (a, mu) => 1 - a.reduce((s, x, n) => s + x * (1 - Math.pow(mu, (n + 1) / 2)), 0); let rms = 0, n = 0;
  for (let mu = 0.05; mu <= 1.0001; mu += 0.01) { rms += (I(c.coefficients, mu) - I(A.nonlinear, mu)) ** 2; n++; } rms = Math.sqrt(rms / n);
  check('#47 follow_star with band "TESS": the four Claret coefficients of HD 80606 from the bundled table give the published (ExoTETHyS) profile to 1e-4, and the session says they follow the star',
    tie.ok && c.mode === 'star' && c.band === 'TESS (approx.)' && c.coefficients.length === 4 && rms < 1e-4 && /PHOENIX table at Teff 5565 K, log g 4.4, \[Fe\/H\] 0 in TESS/.test(tie.data.note) && /follow the star/.test(tie.data.mode), tie.ok ? `[${c.coefficients.join(', ')}] against [${A.nonlinear.map((x) => x.toFixed(5)).join(', ')}]: I(mu) rms ${rms.toExponential(1)}` : tie.text);
  // they stay in step with the star, are not free, and become parameters again when one is freed
  const before = c.coefficients.slice(); await S.call('set_parameters', { values: { teff: 4500 } }); const cool = S.api.exportSession(false).limb_darkening.coefficients;
  const law2 = await S.call('set_limb_darkening', { law: 'quadratic' }), q = S.api.exportSession(false).limb_darkening;
  const teffFree = await S.call('set_free', { free: ['teff'] }), ldFree = await S.call('set_free', { free: ['ld0'] }), q2 = S.api.exportSession(false).limb_darkening;
  check('#47 the coefficients move when the star\'s temperature is set (a cooler star is more limb-darkened at the limb), another law keeps following the star, teff is not a parameter that can be sampled here, and freeing a coefficient makes them parameters again',
    I(cool, 0.2) < I(before, 0.2) - 0.02 && law2.ok && q.mode === 'star' && q.coefficients.length === 2 && q.coefficients[0] > 0.3 && !teffFree.ok && /not parameters/.test(teffFree.text) && ldFree.ok && q2.mode === 'coeffs' && /ld0 ~/.test(ldFree.data.free.join(' ')),
    `I(0.2): ${I(before, 0.2).toFixed(3)} at 5565 K, ${I(cool, 0.2).toFixed(3)} at 4500 K; quadratic at 4500 K [${q.coefficients.join(', ')}]; ${teffFree.text.slice(0, 70)}`);
  const noBand = await fresh().call('set_limb_darkening', { follow_star: true }), badBand = await S.call('set_limb_darkening', { follow_star: true, band: 'Z9' }), amb = await S.call('set_limb_darkening', { follow_star: true, band: 'R' }), short = await S.call('set_limb_darkening', { follow_star: true, band: 'V' });
  const both = await S.call('set_limb_darkening', { follow_star: true, band: 'TESS', coefficients: [0.3, 0.2] }), off = await S.call('set_limb_darkening', { follow_star: false });
  check('#47 a missing, unknown or ambiguous band is answered with the list of bands; "V" means Johnson V; coefficients together with follow_star are refused; follow_star=false makes them parameters',
    !noBand.ok && /give "band"/.test(noBand.text) && /TESS, Kepler/.test(noBand.text) && !badBand.ok && /Johnson V/.test(badBand.text) && !amb.ok && /several match/.test(amb.text) && short.ok && short.data.band === 'Johnson V' && !both.ok && /not both/.test(both.text) && off.ok && S.api.exportSession(false).limb_darkening.mode === 'coeffs', badBand.text.slice(0, 90));
}

// ---- #46: edit_data trims, clips and bins without the page -------------------------------------------------------------
{
  // twelve points 10 min apart; errors 0.001, 0.002, 0.001, ...; flux 1.000, 1.002, 1.004, ... (numbers chosen for sums by hand)
  const T0 = 2460000.5, N = 12, tt = Array.from({ length: N }, (_, i) => T0 + i * 10 / 1440), ff = tt.map((_, i) => 1 + 0.002 * i), ee = tt.map((_, i) => (i % 2 ? 0.002 : 0.001));
  const csv = 'BJD_TDB,flux,flux_err\n' + tt.map((t, i) => `${t.toFixed(8)},${ff[i].toFixed(6)},${ee[i].toFixed(6)}`).join('\n') + '\n';
  const load = async () => { const S = fresh(); S.files.add('lc.csv', csv); const r = await S.call('load_light_curve', { file: 'lc.csv' }); return { S, r }; };
  const lc = (S) => S.api.exportSession(false).data.light_curve, close = (a, b, tol) => Math.abs(a - b) <= tol;
  const spec = TOOL_SPECS.find((t) => t.name === 'edit_data');
  {
    const { S, r } = await load(), L0 = lc(S);
    const asRead = r.ok && L0.time.length === N && L0.flux.every((x, i) => close(x, ff[i], 1e-12)) && L0.flux_err.every((x, i) => close(x, ee[i], 1e-12));
    // bins 24 min wide from the first point hold the points (0,1,2) (3,4) (5,6,7) (8,9) (10,11): 0, 10, 20 | 30, 40 | 50, 60, 70 | 80, 90 | 100, 110 min
    const groups = [[0, 1, 2], [3, 4], [5, 6, 7], [8, 9], [10, 11]];
    const want = groups.map((g) => { let w = 0, f = 0, t = 0; for (const i of g) { const wi = 1 / ee[i] ** 2; w += wi; f += wi * ff[i]; t += wi * tt[i]; } return { t: t / w, f: f / w, e: 1 / Math.sqrt(w) }; });
    const b = await S.call('edit_data', { bin_min: 24 }), L = lc(S);
    // by hand, first bin: weights 1e6, 2.5e5, 1e6: flux (1.000 + 0.25 x 1.002 + 1.004) / 2.25 = 1.002, time 10 min after the first point, error 1 / sqrt(2.25e6) = 1/1500
    check('#46 the description no longer sends the model to the web app; bin_min=24 on twelve 10-min points gives the five error-weighted means computed by hand (first bin: 1.002 ± 1/1500 at +10 min), the error of each mean, and the exposure time of the bins',
      !/web app/.test(spec.description) && lintSpecs().length === 0 && asRead && b.ok && L.time.length === 5 && L.time.every((t, k) => close(t, want[k].t, 1e-7) && close(L.flux[k], want[k].f, 1e-12) && close(L.flux_err[k], want[k].e, 1e-12))
      && close(L.flux[0], 1.002, 1e-12) && close(L.flux_err[0], 1 / 1500, 1e-12) && close(L.time[0], T0 + 10 / 1440, 1e-7) && close(L.flux[1], (0.25 * 1.006 + 1.008) / 1.25, 1e-12) && close(L.flux_err[1], 1 / Math.sqrt(1.25e6), 1e-12)
      && L.exposure_min === 24 && /12 points became 5/.test(b.data.done.join(' ')) && /no longer comparable/.test(b.data.note),
      b.ok ? `flux ${L.flux.map((x) => x.toFixed(6)).join(', ')}; errors ${L.flux_err.map((x) => (x * 1e6).toFixed(1)).join(', ')} ppm; ${b.data.done[0]}` : b.text);
    // the old block is not edited in place, and undo brings it back
    const un = await S.call('undo', {}), L1 = lc(S);
    check('#46 the light curve is replaced, not changed in place: the block read before the edit still holds its twelve points, and undo brings them back', L0.time.length === N && L0.flux[1] === ff[1] && un.ok && L1.time.length === N && L1.flux.every((x, i) => x === L0.flux[i]), un.text.slice(0, 80));
  }
  {
    // trim: points 3..8 lie between +25 and +85 min (30, 40, ..., 80 min); as BJD and as days from the time reference
    const { S } = await load(), tRef = S.api.exportSession(false).time_reference, a = T0 + 25 / 1440, b = T0 + 85 / 1440;
    const tr = await S.call('edit_data', { trim: [a, b] }), L = lc(S);
    const { S: S2 } = await load(), tr2 = await S2.call('edit_data', { trim: [a - tRef, b - tRef] }), L2 = lc(S2);
    check('#46 trim to [+25 min, +85 min] keeps exactly the six points at 30 to 80 min, with their flux and errors, given as BJD or as days from the time reference',
      tr.ok && L.time.length === 6 && L.time.every((t, k) => close(t, tt[k + 3], 1e-7) && L.flux[k] === ff[k + 3] && L.flux_err[k] === ee[k + 3]) && /6 points removed, 6 left/.test(tr.data.done.join(' ')) && tr2.ok && Math.abs(tRef) > 1e5 && L2.time.length === 6 && L2.flux.join() === L.flux.join(), tr.ok ? tr.data.done[0] : tr.text);
    const none = await S.call('edit_data', { trim: [T0 + 1, T0 + 2] }), rev = await S.call('edit_data', { trim: [b, a] }), few = await S.call('edit_data', { trim: [T0 + 25 / 1440, T0 + 55 / 1440] }), zero = await S.call('edit_data', { bin_min: 0 });
    check('#46 a window with no point in it is refused with the span of the data; so are reversed times, an edit that would leave fewer than five points and a bin width of zero; the light curve is unchanged by a refused edit',
      !none.ok && /the light curve runs from 2460000\.5/.test(none.text) && !rev.ok && /t0 earlier than t1/.test(rev.text) && !few.ok && /would leave 3 points/.test(few.text) && !zero.ok && /positive number of minutes/.test(zero.text) && lc(S).time.length === 6, none.text.slice(0, 150));
    // several edits in one call, in the stated order: trim to 30..110 min (nine points), then 24-min bins from the first point left: (3,4,5) (6,7) (8,9,10) (11)
    const { S: S3 } = await load(), both = await S3.call('edit_data', { trim: [T0 + 25 / 1440, T0 + 115 / 1440], bin_min: 24 }), L3 = lc(S3);
    check('#46 trim and bin in one call are applied in that order: nine points left, then four bins counted from the first point left', !both.ok && /would leave 4 points/.test(both.text) && L3.time.length === N, both.text.slice(0, 100));
  }
  {
    // clipping against the model: the example's light curve rebuilt as its own model plus residuals of +-100 ppm in turn, so the
    // median residual is 0 and the robust scatter 1.4826 x 100 = 148.26 ppm; two planted points at +1000 ppm (6.7 sigma) and +400 ppm (2.7 sigma)
    const S = fresh(); await S.call('load_example', { id: 'single', fresh: true });
    const doc = S.api.exportSession(false), L = doc.data.light_curve, n = L.time.length - (L.time.length % 2), cut = (a) => (a ? a.slice(0, n) : a);
    doc.data.light_curve = { ...L, time: cut(L.time), flux: cut(L.flux), flux_err: cut(L.flux_err), airmass: cut(L.airmass) };
    const sp = specFromSession(doc), det = buildProblem({ ...sp, free: [] }).detail([]), model = (i) => (det.base && det.transit ? det.base[i] * det.transit[i] : det.model[i]), base = (i) => (det.base ? det.base[i] : 1);
    const big = 40, small = 100, res = Array.from({ length: n }, (_, i) => (i === big ? 1000e-6 : i === small ? 400e-6 : i % 2 ? -100e-6 : 100e-6));
    doc.data.light_curve.flux = Array.from({ length: n }, (_, i) => model(i) + res[i] * base(i));
    const kept = doc.data.light_curve.flux.slice(), c5 = editData(doc, { clip_sigma: 5 }), t5 = c5.doc.data.light_curve.time, c2 = editData(doc, { clip_sigma: 2.5 }), t2 = c2.doc.data.light_curve.time;
    check('#46 clip_sigma=5 against the current model removes the planted +1000 ppm point (6.7σ of the 148 ppm robust scatter) and no other; 2.5 also removes the +400 ppm one (2.7σ); the session given is not changed',
      n > 150 && t5.length === n - 1 && !t5.includes(L.time[big]) && t5.includes(L.time[small]) && /robust scatter 148 ppm\): 1 point removed/.test(c5.done.join(' ')) && t2.length === n - 2 && !t2.includes(L.time[big]) && !t2.includes(L.time[small])
      && doc.data.light_curve.flux.length === n && doc.data.light_curve.flux.every((x, i) => x === kept[i]), c5.done.join(' | '));
    // the same through the tool, on the session of the server
    S.api.importSession(doc); const before = lc(S).time.length, viaTool = await S.call('edit_data', { clip_sigma: 5 });
    check('#46 the same clip through the tool edit_data', before === n ? viaTool.ok && lc(S).time.length === n - 1 && /1 point removed/.test(viaTool.data.done.join(' ')) : false, viaTool.ok ? viaTool.data.done.join(' | ') : `${before} points after importSession; ${viaTool.text}`);
  }
  const noLc = await fresh().call('edit_data', { bin_min: 10 });
  check('#46 with no light curve loaded the error says what to load', !noLc.ok && /load_light_curve/.test(noLc.text), noLc.text.slice(0, 100));
}

// ---- #54: timing_periodogram: cheap by default, a bootstrap that ends ---------------------------------------------------
{
  const spec = TOOL_SPECS.find((t) => t.name === 'timing_periodogram'), S = fresh();
  await S.call('lookup_planet', { name: 'WASP-12 b' }); S.files.add('times.csv', pub('examples/ephemeris/wasp12_decay_times.csv')); await S.call('set_timings', { file: 'times.csv' });
  let t0 = performance.now(); const plain = await S.call('timing_periodogram', {}), tPlain = (performance.now() - t0) / 1e3;
  check('#54 the description says what the call costs with and without a bootstrap; without one the 457 times of WASP-12 b are answered from the analytic false-alarm probability, with no bootstrap block',
    /about a second/.test(spec.description) && /0\.5 s per resampling/.test(spec.description) && /about 20 s/.test(spec.description) && spec.parameters.properties.bootstrap.default === undefined && lintSpecs().length === 0
    && plain.ok && plain.data.times === 457 && plain.data.bootstrap === undefined && plain.data.peaks[0].false_alarm_bootstrap === undefined && plain.data.peaks[0].false_alarm_probability >= 0 && tPlain < 10, `${tPlain.toFixed(1)} s`);
  // the issue's call: 200 resamplings of 457 times took 46 s. The cap is 20 s / (50 ns x times x frequencies), worked out here
  // from the numbers in the result: 20 / (50e-9 x 457 x 25195) = 34.7, so 34 resamplings.
  t0 = performance.now(); const boot = await S.call('timing_periodogram', { bootstrap: 200 }), tBoot = (performance.now() - t0) / 1e3, b = boot.ok ? boot.data.bootstrap : {};
  check('#54 bootstrap=200 on 457 times is cut to the 34 resamplings that fit about 20 s and the result says so, with the floor of the probability; the peaks, their analytic probabilities and the model adopted are those of the plain call',
    boot.ok && b.asked === 200 && b.capped === true && b.frequencies === 25195 && b.used === Math.floor(20 / (50e-9 * 457 * b.frequencies)) && b.used === 34 && b.used === bootstrapCap(457, b.frequencies) && /cut from 200 to 34 resamplings/.test(b.note) && /below 0\.029/.test(b.note)
    && boot.data.peaks[0].false_alarm_bootstrap >= 0 && boot.data.peaks[0].false_alarm_bootstrap <= 1 && boot.data.peaks[0].period_days === plain.data.peaks[0].period_days && boot.data.peaks[0].false_alarm_probability === plain.data.peaks[0].false_alarm_probability && boot.data.significant === plain.data.significant && boot.data.recommended === plain.data.recommended && /bootstrap: below 2\.9%/.test(boot.data.verdict) && /cannot confirm/.test(b.note) && tBoot < 45,
    boot.ok ? `${tBoot.toFixed(1)} s for ${b.used} resamplings (${b.frequencies} frequencies); ${b.note.slice(0, 110)}` : boot.text);
  // a short list: 20 of the times. 50 resamplings fit (the cap is 20 / (50e-9 x 20 x frequencies), several hundred) and all are run
  const rows = pub('examples/ephemeris/wasp12_decay_times.csv').split('\n').filter((l) => /^\s*\d/.test(l)), few = rows.filter((_, i) => i % 23 === 0).slice(0, 20);
  const S2 = fresh(); await S2.call('lookup_planet', { name: 'WASP-12 b' }); S2.files.add('few.csv', few.join('\n') + '\n'); const set = await S2.call('set_timings', { file: 'few.csv' });
  t0 = performance.now(); const small = await S2.call('timing_periodogram', { bootstrap: 50 }), tSmall = (performance.now() - t0) / 1e3, sb = small.ok ? small.data.bootstrap : {};
  check('#54 a bootstrap that fits is run whole: 50 resamplings of 20 times, not cut, with the bootstrap false-alarm probability beside the analytic one',
    set.ok && small.ok && small.data.times === 20 && sb.asked === 50 && sb.used === 50 && sb.capped === false && bootstrapCap(20, sb.frequencies) > 50 && !/cut from/.test(sb.note) && /below 0\.02/.test(sb.note) && small.data.peaks.every((p) => p.false_alarm_bootstrap >= 0 && p.false_alarm_bootstrap <= 1 && Math.round(p.false_alarm_bootstrap * 50) === Number((p.false_alarm_bootstrap * 50).toFixed(6))) && tSmall < 20,
    small.ok ? `${tSmall.toFixed(1)} s; cap ${bootstrapCap(20, sb.frequencies)}; peak FAP analytic ${small.data.peaks[0].false_alarm_probability}, bootstrap ${small.data.peaks[0].false_alarm_bootstrap}` : small.text);
}

// ---- #52: noise_report on the loaded light curve -----------------------------------------------------------------------
{
  // 2000 points 1 min apart, a day after mid-transit of a 3-day orbit (so the model is flat), Gaussian noise of 1000 ppm from a
  // seeded generator, error bars 1000 ppm; then the same with a sinusoid of 500 ppm and a 200-min period (ten whole periods) added
  let seed = 12345; const uni = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; }, gauss = () => Math.sqrt(-2 * Math.log(uni())) * Math.cos(2 * Math.PI * uni());
  const n = 2000, sg = 1000e-6, A = 500e-6, P = 200, tRef = 2460000, noise = Array.from({ length: n }, gauss);
  const docOf = (amp) => { const d = blankSession('Noise'); d.time_reference = tRef; d.planets[0].parameters.per = 3; d.planets[0].parameters.tmid = tRef;
    d.data.light_curve = { name: 'lc', time: Array.from({ length: n }, (_, i) => tRef + 1 + i / 1440), flux: Array.from({ length: n }, (_, i) => 1 + sg * noise[i] + amp * Math.sin(2 * Math.PI * i / P)), flux_err: new Array(n).fill(sg), airmass: null, epoch: null, epochs: [], exposure_min: 1, notes: [] };
    d.fit.use = { ...(d.fit.use || {}), lc: true }; return d; };
  const S = fresh(); S.api.importSession(docOf(0));
  const w = await S.call('noise_report', {}), e = w.ok ? w.data.epochs[0] : {}, at = (r, m) => (r.beta || []).find((x) => x.bin_min === m) || {};
  // white noise: rms and point-to-point scatter both 1000 ppm (sampling error 1/sqrt(2n) = 1.6 %; the MAD estimate about twice that),
  // ratio to the error bars 1, beta = 1 within three of its errors at every bin duration
  check('#52 noise_report on 2000 points of white noise of 1000 ppm: rms and point-to-point scatter 1000 ppm, error ratio 1, beta 1 at every bin duration within three of its errors, no red noise called',
    w.ok && w.data.points === n && Math.abs(e.rms_ppm - 1000) < 50 && Math.abs(e.white_ppm - 1000) < 100 && e.median_error_ppm === 1000 && Math.abs(e.error_ratio - 1) < 0.05 && e.cadence_min === 1 && e.beta.length >= 5 && e.beta.every((x) => x.bins >= 10 && Math.abs(x.beta - 1) < 3 * x.beta_err)
    && w.data.red_noise === false && /No correlated noise/.test(w.data.verdict) && /agree with the scatter/.test(w.data.verdict), w.ok ? `rms ${e.rms_ppm}, white ${e.white_ppm} ppm; beta ${e.beta.map((x) => `${x.beta}±${x.beta_err} (${x.bin_min} min)`).join(', ')}` : w.text);
  S.api.importSession(docOf(A));
  const r = await S.call('noise_report', {}), q = r.ok ? r.data.epochs[0] : {}, b20 = at(q, 20), b10 = at(q, 10);
  // by hand: the mean of N points of a sinusoid of period P is the sinusoid times sinc(pi N / P), so the bin means have variance
  // A^2/2 sinc^2 + sg^2/N; the white expectation is (sg^2 + A^2/2)/N x M/(M-1). N = 20, M = 100: rms 413 ppm over 238 ppm = 1.73;
  // N = 10, M = 200: sqrt(0.125 x 0.9918 + 0.1) / sqrt(1.125/10 x 200/199) = 0.4733 / 0.3362 = 1.41
  const want = (N) => { const x = Math.PI * N / P, M = n / N; return Math.sqrt(A * A / 2 * (Math.sin(x) / x) ** 2 + sg * sg / N) / Math.sqrt((sg * sg + A * A / 2) / N * M / (M - 1)); };
  check('#52 with a 500 ppm sinusoid of 200 min added: beta at 20-min bins is the 1.73 worked out by hand (1.41 at 10 min) within two of its errors, the point-to-point scatter stays 1000 ppm while the rms rises to 1061 ppm, and red noise is called',
    r.ok && Math.abs(want(20) - 1.73) < 0.01 && Math.abs(want(10) - 1.41) < 0.01 && b20.bins === 100 && Math.abs(b20.beta - want(20)) < 2 * b20.beta_err && b10.bins === 200 && Math.abs(b10.beta - want(10)) < 2 * b10.beta_err && Math.abs(q.white_ppm - 1000) < 100 && Math.abs(q.rms_ppm - 1061) < 50
    && r.data.red_noise === true && /Correlated \(red\) noise/.test(r.data.verdict) && q.beta_max.beta >= b20.beta, r.ok ? `beta ${b20.beta}±${b20.beta_err} at 20 min (by hand ${want(20).toFixed(3)}), ${b10.beta}±${b10.beta_err} at 10 min (${want(10).toFixed(3)}); largest ${q.beta_max.beta} at ${q.beta_max.bin_min} min; rms ${q.rms_ppm}, white ${q.white_ppm} ppm` : r.text);
  const spec = TOOL_SPECS.find((t) => t.name === 'noise_report'), none = await fresh().call('noise_report', {}), same = S.api.exportSession(false).data.light_curve;
  check('#52 noise_report is listed as a read-only tool, changes nothing, and with no light curve says what to load', !!spec && spec.readOnly === true && lintSpecs().length === 0 && same.time.length === n && !none.ok && /load_light_curve/.test(none.text), none.text.slice(0, 90));
}

process.exit(ok ? 0 : 1);
