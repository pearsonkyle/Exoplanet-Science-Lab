// The session tools as the MCP server builds them (createTools on createDocApi, src/assistant), offline: what a model
// that calls them gets back in the cases of issues #40, #44, #45, #46, #47, #52, #53 and #54. A wrong answer has to be
// impossible, or the error has to say what to call next.   node test/mcpsession.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTools, memoryFiles } from '../src/assistant/tools.js';
import { createDocApi, blankSession } from '../src/assistant/docApi.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const pub = (p) => readFileSync(fileURLToPath(new URL('../public/' + p, import.meta.url)), 'utf8');
const fetchText = async (p) => pub(p), fetchJson = async (n) => JSON.parse(pub('catalog/' + n));
/** A fresh session with its tools, as mcp/server.mjs makes them. */
const fresh = () => { const api = createDocApi({ fetchText, fetchJson }), files = memoryFiles(), T = createTools({ api, files, fetchJson, where: 'mcp', blankSession }); return { api, files, T, call: (n, a = {}) => T.call(n, a) }; };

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

process.exit(ok ? 0 : 1);
