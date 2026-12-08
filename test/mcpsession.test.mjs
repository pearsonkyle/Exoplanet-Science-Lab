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
  check('#40 set_timings with no planet loaded says so and points at lookup_planet; fit_ephemeris and timing_periodogram refuse instead of counting orbits with the placeholder\'s 3 days',
    set.ok && /no planet is loaded/.test(set.data.no_planet_loaded) && /lookup_planet/.test(set.data.next) && !eph.ok && /no planet is loaded/.test(eph.text) && /lookup_planet/.test(eph.text) && /period/.test(eph.text) && !/period_d/.test(eph.text) && !pg.ok && /no planet is loaded/.test(pg.text), eph.text.slice(0, 150));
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
  const S3 = fresh(); await S3.call('new_session', { name: 'My planet' }); await S3.call('set_parameters', { values: { per: 1.0914 } }); S3.files.add('times.csv', times);
  const set3 = await S3.call('set_timings', { file: 'times.csv' }), eph3 = await S3.call('fit_ephemeris', {});
  check('#40 a new session whose period was set is not a placeholder: set_timings and fit_ephemeris work as before', set3.ok && set3.data.no_planet_loaded === undefined && eph3.ok && Math.abs(per(eph3) - 1.09142) < 2e-5);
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

process.exit(ok ? 0 : 1);
