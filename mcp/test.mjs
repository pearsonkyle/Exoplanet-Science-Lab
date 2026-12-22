// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Starts the MCP server and drives it through the SDK's client: lists the tools, runs EXOTIC's three-planet
// example as a session end to end (the session is built as in test/session.test.mjs), reads the result files
// back, and checks that no path leaves the workspace.   node mcp/test.mjs   (about a minute)
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parseLightCurve, parseRV, combineEpochs } from '../src/core/data.js';
import { FORMAT } from '../src/core/session.js';
import { toolsFor } from '../src/assistant/toolspec.js';
import { synth } from '../test/transitsearch_data.mjs';
import { centralDuration } from '../src/core/transitsearch.js';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const HERE = dirname(fileURLToPath(import.meta.url)), rd = (p) => readFileSync(join(HERE, '../public/examples', p), 'utf8');
const ws = mkdtempSync(join(tmpdir(), 'esl-mcp-'));
// an ESL TESS product (tools/tess/pack_products.mjs) the server reads instead of the data repository (ESL_TESS_PRODUCTS)
const tessDir = mkdtempSync(join(tmpdir(), 'esl-mcp-tess-'));
{
  const win = (epoch, tc) => { const t = [], f = [], e = []; for (let i = 0; i < 60; i++) { const x = tc - 0.12 + i * 0.004; t.push(x); f.push(Math.abs(x - tc) < 0.05 ? 0.985 : 1); e.push(0.0008); } return { epoch, sector: 20, t, f, e }; };
  mkdirSync(join(tessDir, 'out'));
  writeFileSync(join(tessDir, 'out/WASP-12_b.json'), JSON.stringify({ format: 'esl-tess-times', version: 'esl-tess 0.1', built: '2026-12-07', planet: 'WASP-12 b', host: 'WASP-12', tic: 86396382, method: 'synthetic', shape: { rprs: 0.117 },
    files: [{ sector: 20, author: 'SPOC', cadence: 120, name: 'x.fits' }], times: [0, 1, 2].map((k) => ({ epoch: k, bjd_tdb: 2458850 + 1.0914 * k, err: 0.0005, sector: 20, bad: k === 2 ? ['low signal'] : [] })),
    windows: [0, 1, 2].map((k) => win(k, 1850 + 1.0914 * k)) }));
  // HD 31221 b, measured by the survey as TOI-4597.01 (issue #38)
  writeFileSync(join(tessDir, 'out/TOI-4597.01.json'), JSON.stringify({ format: 'esl-tess-times', version: 'esl-tess 0.1', built: '2026-12-07', planet: 'TOI-4597.01', host: 'TOI-4597', tic: 1, method: 'synthetic', shape: { rprs: 0.05 }, candidate: true,
    files: [{ sector: 43, author: 'SPOC', cadence: 120, name: 'y.fits' }], times: [0, 1].map((k) => ({ epoch: k, bjd_tdb: 2459476.53 + 4.666 * k, err: 0.003, sector: 43, bad: [] })),
    windows: [0, 1].map((k) => win(k, 9476.53 + 4.666 * k)) }));
  execFileSync(process.execPath, [join(HERE, '../tools/tess/pack_products.mjs'), '--src', tessDir], { stdio: 'pipe' });
}

// the three-planet session, as test/session.test.mjs builds it
const sys = JSON.parse(rd('toy1873/multi_system.json')), LD = [0.49387060813646527, -0.07294561715247563, 0.4578497817617948, -0.21582471000247333];
const lc = combineEpochs(['b', 'c', 'd'].map((k) => ({ ...parseLightCurve(rd(`toy1873/tess_${k}.csv`), 'tess_' + k), name: 'tess_' + k })));
const rv = parseRV(rd('toy1873/rv_neid.csv'), 'NEID').sets[0];
const session = {
  format: FORMAT, version: 1, name: 'toy-1873', star: { teff: 5605, rstar: 0.974, mstar: 1.02 },
  limb_darkening: { law: 'nonlinear', mode: 'coeffs', coefficients: LD },
  planets: ['b', 'c', 'd'].map((k) => { const p = sys.planets[k]; return { letter: k, parameters: { rprs: p.rprs, inc: p.inc, per: p.per, tmid: p.tmid, ecc: 0, omega: 0, mplanet: p.mplanet } }; }),
  kepler: true, time_reference: lc.tRef,
  data: { light_curve: { name: 'TESS', time: Array.from(lc.t, (x) => x + lc.tRef), flux: Array.from(lc.f), flux_err: Array.from(lc.e), airmass: null, exposure_min: 0, epoch: Array.from(lc.epoch), epochs: lc.segments.map((s) => ({ name: s.name, airmass: false })) },
    radial_velocity: [{ name: 'NEID', time: Array.from(rv.t), velocity: Array.from(rv.v), velocity_err: Array.from(rv.e) }], timing: [] },
  fit: { use: { lc: true, rv: true, timing: false }, fixed: { rvlin: sys.trend.rv_linear, 'jit@rv1': sys.noise.rv_jitter },
    free: [{ key: 'mplanet', prior: { type: 'uniform', a: 0, b: sys.bounds.b.mplanet[1] } }, { key: 'mplanet@c', prior: { type: 'uniform', a: 0, b: sys.bounds.c.mplanet[1] } }, { key: 'mplanet@d', prior: { type: 'uniform', a: 0, b: sys.bounds.d.mplanet[1] } }],
    sampler: { nlive: 300, seed: 4 } },
  result: null,
};
writeFileSync(join(ws, 'toy1873_session.json'), JSON.stringify(session));
writeFileSync(join(ws, 'times.csv'), rd('ephemeris/wasp12_decay_times.csv'));
writeFileSync(join(tmpdir(), 'esl-mcp-outside.txt'), 'secret');
try { symlinkSync(join(tmpdir(), 'esl-mcp-outside.txt'), join(ws, 'link.txt')); } catch { /* no symlinks here */ }

const client = new Client({ name: 'esl-mcp-test', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(HERE, 'server.mjs'), '--workspace', ws], stderr: 'ignore', env: { ...process.env, ESL_TESS_PRODUCTS: join(tessDir, 'products') } }));
const call = async (name, args = {}, opts) => { const r = await client.callTool({ name, arguments: args }, undefined, opts); const text = r.content[0].text; let data = null; try { data = JSON.parse(text); } catch { /* an error sentence */ } return { text, data, isError: !!r.isError, table: r.content[1] ? r.content[1].text : '' }; };

// tools that need a call only the web page has (figures of the page) are not offered here; the companion search is (the session api has it)
const listed = (await client.listTools()).tools, want = toolsFor('mcp').filter((t) => !t.needs || ['companionSearch', 'addCompanion'].includes(t.needs)).map((t) => t.name);
check('the server lists the tools of the shared table, and its own atmosphere, star and archive tools', listed.length === want.length + 15 && want.every((n) => listed.some((t) => t.name === n)) && ['atmosphere_spectrum', 'atmosphere_retrieve', 'star_fit', 'star_match_spectrum', 'find_radial_velocities', 'archive_holdings', 'find_transit_times', 'tess_windows', 'survey_system', 'transit_search', 'transit_characterize', 'transit_residual_search', 'system_dynamics', 'ttv_companion_estimate'].every((n) => listed.some((t) => t.name === n)), `${listed.length} tools`);
check('every tool has a description, an object schema and hints', listed.every((t) => t.description.length > 30 && t.inputSchema.type === 'object' && t.annotations && typeof t.annotations.readOnlyHint === 'boolean'));
check('the server sends its instructions', /ESL session/.test(client.getInstructions() || ''));
{ // the rules for multi-step requests (issue 60) name only tools and arguments that exist
  const ins = client.getInstructions() || '', rules = ins.slice(ins.indexOf('Rules for every request:')), names = new Set(listed.map((t) => t.name));
  const cited = ['run_fit', 'get_results', 'get_derived', 'search_catalog', 'lookup_planet', 'find_transit_times', 'set_timings', 'set_sampler', 'set_nbody'], prop = (tool, key) => { const t = listed.find((x) => x.name === tool); return !!(t && t.inputSchema.properties && t.inputSchema.properties[key]); };
  check('the instructions end with the rules for multi-step requests, and every tool and argument they name exists', rules.length > 400 && cited.every((n) => rules.includes(n) && names.has(n)) && prop('set_sampler', 'max_seconds') && prop('simulate_light_curve', 'noise_ppm') && prop('transit_search', 'name') && prop('transit_search', 'tic') && prop('find_transit_times', 'load') && prop('get_derived', 'planet') && listed.some((t) => t.inputSchema.properties && t.inputSchema.properties.radius_arcsec),
    cited.filter((n) => !names.has(n)).join(', '));
}

const files = await call('list_files');
check('the workspace is listed with what each file holds', files.data.files.some((f) => f.name === 'toy1873_session.json' && /ESL session/.test(f.about)) && files.data.files.some((f) => f.name === 'times.csv'), files.data.files.map((f) => f.name).join(', '));
const opened = await call('import_session', { file: 'toy1873_session.json' });
check('the three-planet session opens', !opened.isError && opened.data.planets.join() === 'b,c,d' && opened.data.free.join() === 'mplanet,mplanet@c,mplanet@d', opened.text.slice(0, 200));
const st = await call('get_state');
check('its state is described without arrays', st.data.data.length === 2 && st.data.data[0].points === lc.t.length && st.data.kepler_mode === true && st.text.length < 6000, `${st.text.length} characters, light curve ${st.data.data[0].points} points in ${st.data.data[0].epochs} epochs`);

let progress = 0; const t0 = Date.now();
const fit = await call('run_fit', { label: 'masses' }, { onprogress: () => { progress++; }, timeout: 600000, resetTimeoutOnProgress: true });
const truth = { mplanet: sys.planets.b.mplanet, 'mplanet@c': sys.planets.c.mplanet, 'mplanet@d': sys.planets.d.mplanet };
check('run_fit runs the session to convergence', !fit.isError && fit.data.converged === true && Object.keys(fit.data.parameters).length === 3, `${((Date.now() - t0) / 1000).toFixed(0)} s, ln Z ${fit.data && fit.data.evidence ? fit.data.evidence.lnZ : '?'}; ${fit.isError ? fit.text : Object.entries(fit.data.parameters).map(([k, v]) => `${k} = ${v}`).join('; ')}`);
check('progress notifications arrive while it runs', progress >= 1, `${progress} notifications`);

const exp = await call('export_file', { kinds: ['session'], name: 'toy1873_fitted.json' });
check('the fitted session is written into the workspace', !exp.isError && existsSync(join(ws, 'toy1873_fitted.json')), exp.text);
const out = JSON.parse(readFileSync(join(ws, 'toy1873_fitted.json'), 'utf8')), m = Object.fromEntries(out.result.parameters.map((p) => [p.key, p]));
check('the result file holds the injected masses within 3 sigma, derived K per planet and the draws', out.result.converged && Object.keys(truth).every((k) => Math.abs(m[k].median - truth[k]) < 3 * Math.max(m[k].plus, m[k].minus)) && out.result.derived.K && out.result.derived['K@d'] && out.result.samples.values.length >= 200,
  Object.keys(truth).map((k) => `${k} ${m[k].median.toFixed(4)} +${m[k].plus.toFixed(4)} -${m[k].minus.toFixed(4)} (${truth[k]})`).join(', '));
const rep = await call('export_file', { kinds: ['report'] }), back = await call('read_file', { name: rep.data.written[0].file, max_chars: 1500 });
check('a Markdown report is written and read back through the server', !back.isError && /^# /.test(back.data.content) && /toy-1873/.test(back.data.content), `${rep.data.written[0].file}, ${rep.data.written[0].size_bytes} bytes`);
const csvf = await call('export_file', { kinds: ['results_csv'] });
check('a results table is written as CSV', !csvf.isError && /mplanet@c/.test(readFileSync(join(ws, csvf.data.written[0].file), 'utf8')));
const res = await call('get_results', { derived: true }), cmp = await call('compare_runs');
check('results and the comparison come back as summaries', res.data.has_result && Object.keys(res.data.derived).length > 10 && cmp.data.runs.length === 1 && /One run so far/.test(cmp.data.verdict));
const model = await call('compute_model', { file: 'model.csv' });
check('the model curve is computed and written', !model.isError && model.data.planets.c.depth_ppm > 0 && existsSync(join(ws, 'model.csv')), `chi2 ${model.data.chi2} for ${model.data.n_data} points`);

// a new session, the catalogue, timing
const fresh = await call('new_session', { name: 'My target' });
check('a blank session can be started', !fresh.isError && fresh.data.started === 'My target');
{ // issue #40: times set with no planet loaded are not fitted against the placeholder's 3-day period
  const st0 = await call('set_timings', { file: 'times.csv' }), e0 = await call('fit_ephemeris', { upcoming: 5 }), e1 = await call('fit_ephemeris', { period: 1.0914 });
  const P = (r) => Number(String(r.data.linear.period_d).split('±')[0]);
  check('set_timings with no planet loaded says so; fit_ephemeris finds the period from the times (never the placeholder\'s 3 days); with a period it fits',
    !st0.isError && /no planet is loaded/.test(st0.data.no_planet_loaded) && !e0.isError && e0.data.period_source === 'times' && Math.abs(P(e0) - 1.09142) < 2e-5 && !e1.isError && /^1\.09141/.test(e1.data.linear.period_d), e0.isError ? e0.text.slice(0, 120) : e0.data.epoch_note.slice(0, 160));
}
const look = await call('lookup_planet', { name: 'WASP-12 b' });
check('a planet is found in the catalogue snapshot', !look.isError && look.data.loaded === 'WASP-12' && Math.abs(look.data.period_d - 1.0914) < 1e-3, look.text.slice(0, 120));
await call('set_timings', { file: 'times.csv' });
const eph = await call('fit_ephemeris'), pg = await call('timing_periodogram');
check('ephemeris and periodogram work on a timing file from the workspace', !eph.isError && eph.data.times > 400 && /-\d/.test(eph.data.quadratic.dPdt_ms_per_year) && /strongly preferred/.test(eph.data.reading) && !pg.isError && typeof pg.data.verdict === 'string', eph.isError ? eph.text : `dP/dt = ${eph.data.quadratic.dPdt_ms_per_year} ms/yr; ${eph.data.reading}`);

// the capabilities shared with the site's assistant: a queue of variants, optional models, derived values, the run history
check('the newer tools of the shared table are offered, those that need the web page are not', ['set_phase_curve', 'set_moon', 'set_nbody', 'get_derived', 'list_runs', 'run_experiment', 'companion_search', 'add_companion', 'stability_report', 'measure_transit_times'].every((n) => listed.some((t) => t.name === n)) && !['restore_run', 'fit_progress', 'get_figure', 'set_view'].some((n) => listed.some((t) => t.name === n)));
await call('load_example', { id: 'single', fresh: true }); await call('set_sampler', { nlive: 60 });
const queue = await call('run_experiment', { kind: 'custom', report: 'ld_queue.md', variants: [{ name: 'linear law', setup: [{ tool: 'set_limb_darkening', args: { law: 'linear' } }] }, { name: 'quadratic law' }] }, { timeout: 600000 });
check('run_experiment runs a queue of variants with set-up steps and returns the comparison as data and as a table', !queue.isError && queue.data.variants.length === 2 && queue.data.variants.every((v) => v.run) && queue.data.comparison.runs.every((r) => /±/.test(r.lnZ)) && /\| Run \| Free parameters \| ln Z \|/.test(queue.table) && queue.table.includes(queue.data.comparison.verdict) && existsSync(join(ws, 'ld_queue.md')), queue.isError ? queue.text : queue.data.comparison.verdict);
await call('add_planet', { parameters: { per: 9 } });
const withc = await call('run_experiment', { kind: 'companion', report: 'companion.md' }, { timeout: 600000 }), after = await call('get_state');
check('"with and without the companion": both fits run, and the system ends with the companion in place', !withc.isError && withc.data.variants.map((v) => v.name).join() === 'without planet c,with planet c' && withc.data.comparison.runs.length === 2 && after.data.planets.join() === 'b,c', withc.isError ? withc.text : withc.data.comparison.runs.map((r) => `${r.run}: ${r.lnZ}`).join('; '));
const hist = await call('list_runs'), der = await call('get_derived', { planet: 'b' });
check('the run history and the derived quantities come back as the software computed them', !hist.isError && hist.data.runs.length === 5 && hist.data.runs.filter((r) => r.on_current_data).length === 4 && hist.data.runs.every((r) => /±|not converged/.test(r.lnZ)) && !der.isError && Object.keys(der.data.derived || der.data.planets).length > 0, `${hist.data.runs.length} runs`);
const moon = await call('set_moon', { parameters: { rmoon: 0.02, permoon: 0.4 } }), st2 = await call('get_state'), moonOff = await call('set_moon', { on: false }), ph = await call('set_phase_curve', { mode: 'harmonic', parameters: { fpfs: 0.001 } }), st3 = await call('get_state'), nb = await call('set_nbody', { on: true });
check('a moon and the planet\'s own light are switched on the session document; N-body dynamics ask for the masses first, as the page does', !moon.isError && st2.data.parameters.some((p) => p.key === 'rmoon' && p.value === 0.02) && !moonOff.isError && !ph.isError && st3.data.parameters.some((p) => p.key === 'fpfs') && !st3.data.parameters.some((p) => p.key === 'rmoon') && nb.isError && /need a mass before the system can be integrated/.test(nb.text), nb.text.slice(0, 90));

// nothing outside the workspace
const esc = [await call('read_file', { name: '../esl-mcp-outside.txt' }), await call('read_file', { name: '/etc/hosts' }), await call('import_session', { file: '../../etc/passwd' }), await call('write_file', { name: '../evil.txt', content: 'x' }), await call('export_file', { kinds: ['session'], name: '../../evil.json' })];
check('paths outside the workspace are refused (relative, absolute, on read and on write)', esc.every((r) => r.isError) && !existsSync(join(ws, '../evil.txt')), esc.map((r) => r.text.slice(7, 60)).join(' | '));
if (existsSync(join(ws, 'link.txt'))) { const l = await call('read_file', { name: 'link.txt' }); check('a symbolic link that leaves the workspace is refused', l.isError && /outside/.test(l.text), l.text); }
const over = await call('write_file', { name: 'times.csv', content: 'x' });
check('a file the server did not write is not overwritten', over.isError && readFileSync(join(ws, 'times.csv'), 'utf8').length > 100, over.text);
const bad = await call('set_free', { free: ['ars'] }), unknown = await call('no_such_tool', {});
check('a refused call comes back as an error result the client can read', bad.isError && /never fitted/.test(bad.text) && unknown.isError && /no tool/.test(unknown.text));
const titan = await call('atmosphere_spectrum', { world: 'Titan', wl_min: 0.6, wl_max: 5.3, R: 100, save_as: 'titan.csv' }), tcsv = existsSync(join(ws, 'titan.csv')) ? readFileSync(join(ws, 'titan.csv'), 'utf8').trim().split('\n') : [];
check('atmosphere_spectrum: Titan\'s spectrum is written to the workspace and described without arrays', !titan.isError && tcsv.length === titan.data.bins + 1 && titan.data.clouds[0].condensate === 'CH4' && titan.data.mean_molecular_weight > 27 && titan.data.transit_depth_ppm.largest.value > titan.data.transit_depth_ppm.smallest.value && titan.data.collision_induced.includes('N2-N2') && titan.text.length < 1500,
  `${titan.data ? titan.data.bins : 0} bins, depth ${titan.data ? titan.data.transit_depth_ppm.smallest.value + ' to ' + titan.data.transit_depth_ppm.largest.value : '?'} ppm`);
const noWorld = await call('atmosphere_spectrum', { world: 'Pluto' }), outside = await call('atmosphere_spectrum', { world: 'Titan', save_as: '../x.csv' });
check('atmosphere_spectrum refuses an unknown world and a file outside the workspace', noWorld.isError && /no world/.test(noWorld.text) && outside.isError && /outside/.test(outside.text));
const sed = await call('star_fit', { magnitudes: { 'Gaia BP': [7.793284, 0.002848], 'Gaia G': [7.521246, 0.002776], 'Gaia RP': [7.080288, 0.003844], 'Tycho BT': [8.334, 0.017], 'Tycho VT': [7.699, 0.012], '2MASS J': [6.591, 0.02], '2MASS H': [6.366, 0.038], '2MASS Ks': [6.308, 0.026], 'WISE W3': [6.32, 0.016], 'WISE W4': [6.265, 0.053] }, parallax: [20.7694, 0.0266], logg: [4.28, 0.1], feh: [0, 0.1], av_max: 0 });
check('star_fit: HD 209458 from its catalogue magnitudes, against interferometry', !sed.isError && sed.data.converged && Math.abs(sed.data.angular_diameter_mas.value / 0.2254 - 1) < 0.04 && Math.abs(sed.data.teff_K.value - 6092) < 100 && sed.data.radius_Rsun.value > 1.1 && sed.data.radius_Rsun.value < 1.25 && sed.data.bands.length === 10,
  sed.data ? `Teff ${sed.data.teff_K.value} +${sed.data.teff_K.plus} −${sed.data.teff_K.minus} K (6092 ± 103), θ ${sed.data.angular_diameter_mas.value} mas (0.2254 ± 0.0072), R ${sed.data.radius_Rsun.value} R☉` : sed.text);
{ // with its Gaia DR3 id the XP spectrum is fetched (network: the Gaia archive, else VizieR) and fitted; offline, the fit falls back to the magnitudes and says so
  const mags = { 'Gaia BP': [7.793284, 0.002848], 'Gaia G': [7.521246, 0.002776], 'Gaia RP': [7.080288, 0.003844], 'Tycho BT': [8.334, 0.017], 'Tycho VT': [7.699, 0.012], '2MASS J': [6.591, 0.02], '2MASS H': [6.366, 0.038], '2MASS Ks': [6.308, 0.026], 'WISE W3': [6.32, 0.016], 'WISE W4': [6.265, 0.053] };
  const x = await call('star_fit', { magnitudes: mags, parallax: [20.7694, 0.0266], logg: [4.28, 0.1], feh: [0, 0.1], av_max: 0, gaia_dr3_id: '1779546757669063552' }, { timeout: 300000 }), d = x.data || {}, xs = d.xp_spectrum;
  check('star_fit with gaia_dr3_id: the XP spectrum fitted with the magnitudes (or, offline, a note saying it was not)', !x.isError && d.converged && (xs ? xs.points_fitted === 246 && xs.systematics_fraction.value < 0.04 && Math.abs(d.teff_K.value - 6092) < 100 : /could not be fetched/.test(d.note)),
    xs ? `${xs.points_fitted} XP points (${xs.range_nm.join('-')} nm, ${xs.from}, ${xs.covariance}), systematics ${xs.systematics_fraction.value}; Teff ${d.teff_K.value} K, θ ${d.angular_diameter_mas.value} mas` : `offline: ${d.note}`);
}
{ // archive velocities: the bundles kept with the site answer offline; with the network, VizieR and ESO too
  const off = await call('find_radial_velocities', { name: 'GJ 436 b', sources: ['carmenes-dr1', 'nea-literature'], file: 'rv/gj436_bundles.csv' }), d = off.data || {};
  const csv = existsSync(join(ws, 'rv/gj436_bundles.csv')) ? readFileSync(join(ws, 'rv/gj436_bundles.csv'), 'utf8') : '';
  check('find_radial_velocities: GJ 436 from the CARMENES and NASA-archive bundles, unique observations written as CSV with papers and credit', !off.isError && d.sets.some((s) => s.id.startsWith('carmenes-dr1:')) && d.points_written > 100 && /^bjd_tdb,rv_ms,err_ms,instrument$/m.test(csv) && /Ribas|CARMENES/.test(csv) && /# Credit: Based on data from the CARMENES/.test(csv),
    off.isError ? off.text : `${d.sets.length} sets, ${d.sets_written} written with ${d.points_written} points (${d.sets.map((s) => `${s.id} ${s.unique}/${s.points}`).join('; ')})`);
  await call('lookup_planet', { name: 'GJ 436 b', kinds: ['rv'] });
  const ld = await call('find_radial_velocities', { sources: ['carmenes-dr1'], load: true }), st2 = await call('get_state', {});
  check('with load=true the sets go into the session (named after the system in the session) with their provenance', !ld.isError && /rv\/gj-436/.test(ld.data.file) && ld.data.loaded.length >= 1 && st2.data.data.some((x) => /CARMENES/.test(x.name || '')),
    ld.isError ? ld.text : `${ld.data.file}: loaded ${ld.data.loaded.join(', ')}`);
  const exp2 = await call('export_file', { kinds: ['session'], name: 'gj436_session.json' }), sess = existsSync(join(ws, 'gj436_session.json')) ? JSON.parse(readFileSync(join(ws, 'gj436_session.json'), 'utf8')) : null;
  check('the saved session keeps where the archive velocities came from', !exp2.isError && sess && sess.data.radial_velocity.some((r) => r.source && r.source.source === 'carmenes-dr1' && r.source.bibcode), exp2.isError ? exp2.text : '');
  const on = await call('find_radial_velocities', { name: '51 Peg b', file: 'rv/51peg.csv' }), od = on.data || {};
  const online = od.sources && od.sources.some((s) => s.source === 'hires-cls2021' && s.status === 'found');
  check('find_radial_velocities online: 51 Peg from HIRES, HARPS and Lick with every repeated exposure left out (or, offline, the archives say they could not be reached)', !on.isError && (online ? od.sets_written >= 8 && od.points_written > 900 && od.sets.some((s) => s.unique < s.points) : od.sources.filter((s) => s.status === 'error').length >= 5),
    on.isError ? on.text : online ? `${od.sets.length} sets from ${od.sources.filter((s) => s.status === 'found').length} archives; ${od.sets_written} written, ${od.points_written} unique points` : 'offline');
  const bad = await call('find_radial_velocities', { name: 'Not A Star 123' }), bad2 = await call('find_radial_velocities', { ra: 10, dec: 10, sources: ['nope'] });
  check('an unknown star or archive is refused with a reason', bad.isError && /catalogue snapshot/.test(bad.text) && bad2.isError && /unknown archive/.test(bad2.text));
}
{ // one system of the ESL survey (the site's copy in public/survey/): fits side by side, T0 at the latest transit, prominent dips
  const one = await call('survey_system', { name: 'WASP-148 b', oc: false }), d = one.data || {}, P = (d.planets || [])[0] || {};
  const bad = await call('survey_system', { name: 'Not A Star 123' });
  check('survey_system: WASP-148 by its planet, the global fit with Rp/R★, the ephemeris and the follow-up\'s prominent dips with what opens them; an unknown name refused',
    !one.isError && d.host === 'WASP-148' && P.fit && P.fit.all_transits.rprs.value > 0.05 && P.ephemeris && P.ephemeris.per > 8.8 && !P.oc && Array.isArray(d.followup.prominent) && d.followup.prominent.every((x) => x.open.page === 'photometry') && /WASP-148 b/.test(d.facts) && bad.isError && /no system/.test(bad.text),
    one.isError ? one.text : `${d.host}: Rp/R★ ${P.fit.all_transits.rprs.value}, single fits ${P.fit.single_transits ? P.fit.single_transits.n : 'none'}, T0 latest ${P.ephemeris.t0_latest}; prominent ${d.followup.prominent.map((x) => x.period_days).join(', ') || 'none'}`);
}
{ // what the archives hold per planet (public/archive/tally.json, counted monthly)
  const one = await call('archive_holdings', { names: ['gj436b'] }), r = ((one.data || {}).rows || [])[0] || {};
  const rich = await call('archive_holdings', { min_rv: 100, min_spectra: 10, limit: 5 }), rd = rich.data || {};
  const bad = [await call('archive_holdings', { names: ['Not A Planet 9'] }), await call('archive_holdings', { min_rv: -1 })];
  check('archive_holdings: GJ 436 b by any spelling, with its velocities per archive and its spectra; filters and limit; bad input refused', !one.isError && r.planet === 'GJ 436 b' && r.rv_distinct >= 600 && r.rv_listed > r.rv_distinct && r.spectra >= 5 && Object.keys(r.rv).length >= 5 && !rich.isError && rd.shown === 5 && rd.planets_matching >= 5 && rd.rows.every((x) => x.rv_distinct >= 100 && x.spectra >= 10) && bad.every((b) => b.isError) && /not in the catalogue|none of/.test(bad[0].text) && /whole number/.test(bad[1].text),
    one.isError ? one.text : `GJ 436 b: ${r.rv_distinct} distinct of ${r.rv_listed} listed in ${r.rv_archives} archives, ${r.spectra} spectra; ${rd.planets_matching} planets with >= 100 velocities and >= 10 spectra`);
}
{ // mid-transit times from the light curve itself, then the ephemeris (issue #48): a simulated set with a known ephemeris
  const lk = await call('lookup_planet', { name: 'HAT-P-7 b' }), P0 = lk.data.period_d, T0 = lk.data.mid_transit;
  await call('simulate_light_curve', { n_epochs: 6, epoch_step: 3, noise_ppm: 400, exposure_min: 2, seed: 3 });
  const dry = await call('measure_transit_times', {}), st0 = await call('get_state');
  const mt = await call('measure_transit_times', { load: true }), d = mt.data || {}, rows = (d.times || []).filter((r) => r && typeof r === 'object');
  const pull = rows.map((r) => (r.time - (T0 + r.epoch * P0)) / r.err_days), eph = await call('fit_ephemeris', {}), lin = (eph.data || {}).linear || {};
  const [pFit, pErr] = String(lin.period_d || '').split('±').map(Number), csv = d.file && existsSync(join(ws, d.file)) ? readFileSync(join(ws, d.file), 'utf8') : '';
  const pgm = await call('timing_periodogram', {});
  await call('new_session', { name: 'Empty' }); const none = await call('measure_transit_times', {});
  check('measure_transit_times: six simulated transits of HAT-P-7 b give six times within their errors of the injected ephemeris; load=true feeds fit_ephemeris and timing_periodogram',
    !dry.isError && !dry.data.loaded && st0.data.data.every((x) => x.kind !== 'mid-transit times') && !mt.isError && d.transits_measured === 6 && d.good === 6 && rows.length === 6 && rows.map((r) => r.epoch).join() === '0,3,6,9,12,15' && pull.every((z) => Math.abs(z) < 4) && Math.sqrt(pull.reduce((a, z) => a + z * z, 0) / 6) < 2
    && /6 good times/.test(d.loaded) && /^# epoch, time, err_days/m.test(csv) && !eph.isError && eph.data.times === 6 && Math.abs(pFit - P0) < 4 * pErr && pErr < 1e-4 && !pgm.isError && pgm.data.significant === false && none.isError && /no light curve/.test(none.text),
    mt.isError ? mt.text : `pulls ${pull.map((z) => z.toFixed(2)).join(' ')}; P = ${lin.period_d} (injected ${P0}); ${none.text.slice(0, 50)}`);
}
{ // the dynamics tools on the session (issues #49, #50): the page's companion search, the masses N-body needs, stability
  await call('new_session', { name: 'Pair' }); await call('add_planet', { letter: 'c' });
  const noMass = await call('set_nbody', { on: true }), noMass2 = await call('stability_report', {});
  await call('set_parameters', { values: { mplanet: 1, 'mplanet@c': 0.3, mstar: 1 } });
  const on = await call('set_nbody', { on: true, integrator: 'ias15', steps_per_orbit: 40, exact_sync: false }), badInt = await call('set_nbody', { on: true, integrator: 'rk4' });
  const short = await call('companion_search', {});   // no times in this session
  const stab = await call('stability_report', { orbits: 200 }), sp = ((stab.data || {}).pairs || [])[0] || {};
  // the same pair moved to crossing orbits is not stable
  await call('set_parameters', { values: { 'per@c': 3.3, 'ecc@c': 0.4 } }); const cross = await call('stability_report', { orbits: 0 });
  // mutual Hill radii of b (1 M Jup, 3 d) and c (0.3 M Jup, 6 d) around 1 M Sun, by hand (Gladman 1993): a ∝ P^(2/3)
  const a1 = 1, a2 = 2 ** (2 / 3), mu = (1.3 * 9.5458e-4) / 1.0, hill = (a2 - a1) / (Math.cbrt(mu / 3) * (a1 + a2) / 2);
  check('set_nbody refuses planets without a mass and takes the integrator settings; stability_report gives the Hill separation and MEGNO, and calls crossing orbits unstable',
    noMass.isError && /planets b, c need a mass/.test(noMass.text) && noMass2.isError && !on.isError && on.data.integrator === 'ias15' && on.data.steps_per_orbit === 40 && on.data.exact_sync === false && badInt.isError
    && !stab.isError && stab.data.stable === true && Math.abs(sp.separation_mutual_hill_radii / hill - 1) < 0.01 && sp.nearest_resonance === '2:1' && Math.abs(stab.data.integration.megno - 2) < 0.2 && !cross.isError && cross.data.stable === false && cross.data.pairs[0].orbits_cross === true,
    stab.isError ? stab.text : `Δ = ${sp.separation_mutual_hill_radii} mutual Hill radii (by hand ${hill.toFixed(3)}), MEGNO ${stab.data.integration.megno}; crossing: stable ${cross.data && cross.data.stable}`);
  // the nbody example without its companion: a coarse grid around the 2:1 resonance finds the injected planet (0.10 M Jup at 5.34 d)
  await call('load_example', { id: 'nbody', fresh: true }); await call('remove_planet', { letter: 'c' });
  const few = await call('companion_search', { options: { masses: [0.05, 0.1, 0.2], ratios: [1.87, 1.89, 1.91, 1.93, 1.95] } }, { timeout: 300000 }), bc = (few.data || {}).best_companion || {};
  const add = await call('add_companion', {}), st = await call('get_state'), free = ((st.data || {}).parameters || []).filter((p) => p.free).map((p) => p.key);
  check('companion_search finds the injected companion of the nbody example in the times of planet b; add_companion adds it with N-body on and its mass, period and phase free',
    !few.isError && bc.significant === true && bc.delta_chi2 > 200 && Math.abs(bc.mass - 0.1036) < 0.02 && Math.abs(bc.period - 5.3436) < 0.01 && !add.isError && add.data.added === 'c' && free.join() === 'per@c,tmid@c,mplanet@c' && st.data.in_fit.timing === true && st.data.in_fit.light_curve === false && short.isError && /at least eight mid-transit times/.test(short.text),
    few.isError ? few.text : `${bc.mass} M Jup at ${bc.period} d, Δχ² ${bc.delta_chi2}, ${bc.simulations} simulations in ${bc.seconds} s; ${short.text.slice(0, 60)}`);
}
{ // optional keys through set_free (issue #51): Rossiter–McLaughlin, √e cos ω / √e sin ω, light-curve jitter, dilution
  await call('load_example', { id: 'hd80606-rm', fresh: true });
  const rm = await call('set_free', { free: ['lambda', 'vsini'] }), rmFree = ((rm.data || {}).free || []).join(' ');
  await call('load_example', { id: 'hd80606-rv', fresh: true });
  const on = await call('set_free', { free: ['lambda'] }), v = await call('set_parameters', { values: { vsini: 1.7 } }), se = await call('set_free', { free: ['secosw'] }), st = await call('get_state');
  const keys = ((st.data || {}).parameters || []).map((p) => p.key), val = (k) => (((st.data || {}).parameters || []).find((p) => p.key === k) || {}).value;
  await call('load_example', { id: 'single', fresh: true });
  const lcx = await call('set_free', { free: ['jitlc', 'dil'] }), noRV = await call('set_free', { free: ['lambda'] }), bad = await call('set_free', { free: ['lambada'] });
  check('set_free takes lambda and vsini (with velocities), secosw and sesinw as a pair in place of ecc and omega, jitlc and dil (with a light curve); refused where the model has no such term',
    !rm.isError && /lambda ~ uniform\(-180 \.\. 180\)/.test(rmFree) && /vsini ~/.test(rmFree) && !on.isError && /Rossiter/.test((on.data.turned_on || []).join()) && !v.isError && val('vsini') === 1.7 && !se.isError && keys.includes('secosw') && keys.includes('sesinw') && !keys.includes('ecc') && !keys.includes('omega')
    && Math.abs(val('secosw') ** 2 + val('sesinw') ** 2 - 0.93) < 0.01 && !lcx.isError && /jitlc ~/.test(lcx.data.free.join(' ')) && /dil ~/.test(lcx.data.free.join(' ')) && noRV.isError && /needs radial velocities/.test(noRV.text) && bad.isError && /not parameters/.test(bad.text),
    rm.isError ? rm.text : `${(on.data.turned_on || []).join(' ').slice(0, 60)}…; secosw ${val('secosw')}, sesinw ${val('sesinw')}; ${noRV.text.slice(0, 60)}`);
}
{ // issue #47: limb darkening from the star (the bundled table), and a call without "law"
  await call('lookup_planet', { name: 'HD 80606 b' });
  const ld = await call('set_limb_darkening', { follow_star: true, band: 'TESS' }), c = Object.values((ld.data || {}).coefficients || {}), co = await call('set_limb_darkening', { coefficients: [0.4, 0.2] });
  check('set_limb_darkening: follow_star with a band takes the coefficients from the bundled table at the star\'s values; a call without "law" keeps the law',
    !ld.isError && /follow the star/.test(ld.data.mode) && ld.data.band === 'TESS (approx.)' && c.length === 2 && c[0] > 0.2 && c[0] < 0.6 && /PHOENIX table/.test(ld.data.note) && !co.isError && co.data.law === 'quadratic', ld.isError ? ld.text : `${JSON.stringify(ld.data.coefficients)}; ${ld.data.note.slice(0, 80)}`);
}
{ // issue #46: trimming, clipping and binning work on the server
  await call('load_example', { id: 'single', fresh: true });
  const ed = await call('edit_data', { clip_sigma: 6, bin_min: 10 }), steps = ((ed.data || {}).done || []).join(' | ');
  check('edit_data: clip_sigma and bin_min are applied to the session\'s light curve (clip first, then bin), no longer refused as page-only', !ed.isError && /clipped at 6σ/.test(steps) && /binned to 10 min .*: \d+ points became \d+/.test(steps) && steps.indexOf('clipped') < steps.indexOf('binned'), ed.isError ? ed.text : steps.slice(0, 200));
}
{ // published mid-transit times: WASP-12 b's decay from the site's copy
  await call('lookup_planet', { name: 'WASP-12 b' });
  const tt = await call('find_transit_times', { load: true }), d = tt.data || {}, csv = d.file && existsSync(join(ws, d.file)) ? readFileSync(join(ws, d.file), 'utf8') : '';
  const eph = await call('fit_ephemeris', {}), q = (eph.data || {}).quadratic || {};
  const dP = parseFloat(String(q.dPdt_ms_per_year || '').replace('−', '-'));
  const none = await call('find_transit_times', { name: 'Not A Planet 9' }), hold = await call('archive_holdings', { min_times: 300, limit: 3 });
  check('find_transit_times: WASP-12 b\'s published times, each transit once, loaded; fit_ephemeris finds the decay (Wang et al. 2024: -30.19 ± 0.92 ms/yr)', !tt.isError && d.planet === 'WASP-12 b' && d.times_written >= 180 && d.left_out.same_transit_same_data > 30 && /Ivshina/.test(csv) && /^# bjd_tdb,err_days,source$/m.test(csv) && !eph.isError && dP < -25 && dP > -33 && none.isError && !hold.isError && hold.data.rows.every((r) => r.transit_times >= 300),
    tt.isError ? tt.text : `${d.times_written} times (${JSON.stringify(d.by_catalogue_and_data)}); dP/dt ${q.dPdt_ms_per_year} ms/yr`);
  const tw = await call('tess_windows', { name: 'WASP-12 b', load: true }), td = tw.data || {}, tcsv = td.file && existsSync(join(ws, td.file)) ? readFileSync(join(ws, td.file), 'utf8') : '';
  const tnone = await call('tess_windows', { name: 'Not A Planet 9' });
  check('tess_windows: the ESL TESS product of WASP-12 b (checksum checked), the window of a bad time left out, written and loaded as the light curve',
    !tw.isError && td.planet === 'WASP-12 b' && td.windows === 2 && td.left_out_bad === 1 && td.points === 120 && /^time_bjd_tdb,flux,flux_err$/m.test(tcsv) && td.load_result && tnone.isError,
    tw.isError ? tw.text : `${td.points} points in ${td.windows} windows from ${td.source}; loaded: ${JSON.stringify(td.load_result).slice(0, 80)}`);
  check('tess_windows: the result says what comes next, and a long list of times is cut with its count kept', /find_transit_times/.test(td.next || '') && td.times_total >= td.times.filter((x) => typeof x === 'object').length && td.times.length <= 41, `${td.times_total} times, ${td.times.length} rows listed`);
  // a planet the session does not hold: loaded into the placeholder of a new session the windows were read with P = 3 d
  await call('new_session', { name: 'New system' });
  const tn = await call('tess_windows', { name: 'WASP-12 b', load: true }), ts = JSON.parse((await call('get_state', {})).text.split('\n|')[0]);
  check('tess_windows with load=true in a session that does not hold the planet looks it up with the load (the period is the planet\'s, not the placeholder\'s)', !tn.isError && ts.system === 'WASP-12' && Math.abs(ts.parameters.find((q) => q.key === 'per').value - 1.0914) < 0.001, `${ts.system}, P = ${ts.parameters.find((q) => q.key === 'per').value}`);
  const w12 = await call('archive_holdings', { names: ['WASP-12 b'] }), wr = ((w12.data || {}).rows || [])[0] || {};
  check('archive_holdings counts the transits find_transit_times writes, split TESS / Kepler / literature, papers\' epochs apart',
    !w12.isError && wr.transit_times === d.times_written && wr.transit_times === wr.transit_times_tess + wr.transit_times_kepler + wr.transit_times_literature && wr.transit_epochs_papers >= 0,
    w12.isError ? w12.text : `${wr.transit_times} transits: TESS ${wr.transit_times_tess}, Kepler ${wr.transit_times_kepler}, literature ${wr.transit_times_literature}; papers' epochs ${wr.transit_epochs_papers}`);
}
{ // issue #38: names the tally gives that the other tools did not know; times of a planet not in the snapshot; a TESS product under a TOI name
  const hd = await call('archive_holdings', { names: ['HD 31221 b'] }), hr = ((hd.data || {}).rows || [])[0] || {};
  const tw = await call('tess_windows', { name: 'HD 31221 b' }), td = tw.data || {};
  check('tess_windows finds a product the survey holds under the planet\'s TOI name (HD 31221 b is TOI-4597.01); archive_holdings names it',
    !hd.isError && hr.tess_product === 'TOI-4597.01' && !tw.isError && td.planet === 'TOI-4597.01' && td.windows === 2, tw.isError ? tw.text : `${hr.planet}: tess_product ${hr.tess_product}; ${td.windows} windows of ${td.planet}`);
  await call('lookup_planet', { name: 'WASP-12 b' });
  const w143 = await call('find_transit_times', { name: 'WASP-143 b', load: true }), wd = w143.data || {}, st = await call('get_state'), eph = await call('fit_ephemeris', {}), ed = eph.data || {};
  check('find_transit_times with load for a planet only the Exoplanet Encyclopaedia lists (WASP-143 b): its own session from the Encyclopaedia, not the open one; fit_ephemeris runs',
    !w143.isError && /lookup_planet WASP-143 b/.test(wd.session || '') && st.data && st.data.system === 'WASP-143' && !eph.isError && ed.linear && ed.linear.dof === wd.times_written - 2 && /^3\.7788/.test(ed.linear.period_d),
    w143.isError ? w143.text : `${wd.times_written} times; ${wd.session}; ephemeris ${eph.isError ? eph.text : JSON.stringify(ed.linear || ed).slice(0, 120)}`);
  const toi = await call('find_transit_times', { name: 'TOI-1001.01', load: true }), od = toi.data || {}, st2 = await call('get_state'), eph2 = await call('fit_ephemeris', {});
  check('find_transit_times with load for a TOI the catalogue cannot open: an empty session with the timing catalogue\'s period; fit_ephemeris runs',
    !toi.isError && /empty session/.test(od.session || '') && st2.data && st2.data.system === 'TOI-1001' && !eph2.isError && /^1\.93/.test(((eph2.data || {}).linear || {}).period_d || ''), toi.isError ? toi.text : `${od.session}; ${eph2.text.slice(0, 160)}`);
  const hdl = await call('lookup_planet', { name: 'HD 31221 b' }), hl = hdl.data || {};
  // Rp/R* = 1.32 R_Jup / 1.55 R_Sun = 0.08751 and a/R* = 0.0618 au / 1.55 R_Sun = 8.574 (IAU nominal radii): the Encyclopaedia's values
  const ars = await call('get_state'), arsV = ((ars.data || {}).parameters || []).find((p) => p.key === 'ars');
  check('lookup_planet opens a planet only the Exoplanet Encyclopaedia lists (HD 31221 b), says so, and derives Rp/R* and a/R* from its radii and semi-major axis',
    !hdl.isError && hl.loaded === 'HD 31221' && /Encyclopaedia/.test(hl.note) && Math.abs(hl.rprs - 0.08751) < 2e-4 && arsV && Math.abs(arsV.value - 8.574) < 0.01, hdl.isError ? hdl.text : `rprs ${hl.rprs}, ars ${arsV && arsV.value}; ${hl.note.slice(0, 90)}`);
  const img = await call('lookup_planet', { name: 'G 196-3 b' }), none = await call('lookup_planet', { name: 'Nowhere-9 b' });
  check('lookup_planet: a directly imaged planet with no stellar reference opens (defaults for the star); a name in neither catalogue is refused clearly',
    !img.isError && (img.data || {}).loaded === 'G 196-3' && none.isError && /neither the NASA archive/.test(none.text), img.isError ? img.text : none.text.slice(0, 120));
  const p16 = await call('find_transit_times', { name: '16 Cyg B b' }), p16b = await call('find_transit_times', { name: '16 Cyg B b', include_papers: true, file: 'timing/16cyg.csv' });
  await call('find_transit_times', { name: 'K2-170 c', include_papers: true, load: true }); const k2 = await call('fit_ephemeris', {});
  check('find_transit_times: a planet with only papers\' reference epochs says to use include_papers (16 Cyg B b); two epochs of one transit give a clear ephemeris error (K2-170 c)',
    p16.isError && /include_papers=true/.test(p16.text) && !p16b.isError && p16b.data.times_written === 1 && k2.isError && /of one transit/.test(k2.text), `${p16.text.slice(0, 100)} | ${k2.text.slice(0, 100)}`);
  const cnc = await call('find_radial_velocities', { name: '55 Cnc A', sources: ['nea-literature'], file: 'rv/55cnc.csv' }), cd = cnc.data || {};
  check('find_radial_velocities: a star the snapshot names otherwise (55 Cnc A, as the tally does) is placed from the Exoplanet Encyclopaedia, and says so',
    !cnc.isError && Math.abs(cd.ra - 133.149) < 0.01 && Math.abs(cd.dec - 28.331) < 0.01 && /Encyclopaedia/.test(cd.position || ''), cnc.isError ? cnc.text : `${cd.star} at ${cd.ra}, ${cd.dec}: ${(cd.sets || []).length} sets; ${cd.position}`);
}
{ // every planet through the tools, one in 25 (node mcp/sweep.mjs runs them all, about 90 s)
  const out = execFileSync(process.execPath, [join(HERE, 'sweep.mjs'), '--every', '25'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
  check('sweep: lookup_planet, archive_holdings, find_transit_times and fit_ephemeris on one planet in 25 answer without errors or non-finite numbers', /problems \{\}/.test(out.at(-1) || ''), out.at(-1));
}
{ // a spectrum file: a 5000 K blackbody-like curve would not test the grid, so the fitted model of the star above is not at hand here; write a smooth synthetic file from two magnitudes' worth of points instead
  const lines = ['# wavelength_micron,flux,error']; for (let i = 0; i < 60; i++) { const w = 0.45 * Math.pow(2.3 / 0.45, i / 59), x = 14387.77 / (w * 5600), f = 1e-12 / (w ** 5 * (Math.exp(x) - 1)); lines.push(`${w.toFixed(5)},${f.toExponential(5)},${(0.02 * f).toExponential(3)}`); }
  writeFileSync(join(ws, 'spectrum.csv'), lines.join('\n') + '\n');
  const sm = await call('star_match_spectrum', { file: 'spectrum.csv', degree: 1 }), bad = await call('star_match_spectrum', { file: 'nothing.csv' }), few = await call('star_fit', { magnitudes: { 'Gaia G': [7.5, 0.01] } });
  check('star_match_spectrum reads a spectrum file from the workspace and returns a temperature; bad input is refused', !sm.isError && sm.data.points_read === 60 && sm.data.teff_K.value > 4800 && sm.data.teff_K.value < 6600 && !sm.data.angular_diameter_mas && bad.isError && few.isError && /three/.test(few.text),
    sm.data ? `60 points of a 5600 K blackbody matched with a linear factor: ${sm.data.teff_K.value} +${sm.data.teff_K.plus} −${sm.data.teff_K.minus} K, scatter ${sm.data.scatter_fraction.value} (a blackbody is not a star: the tool is exercised here, the method is tested in test/sed.test.mjs)` : sm.text);
}
{ // a retrieval: a model spectrum from atmosphere_spectrum, given errors and noise, then fitted
  const mdl = { planet: { mplanet: 0.69, rplanet: 1.38, pRef: 0.01 }, star: { rstar: 1.19, teff: 6091 }, tp: { kind: 'isothermal', t: 1300 }, vmr: { H2O: 5e-4, CO2: 1e-12, CO: 1e-12, CH4: 1e-12 } };
  const made = await call('atmosphere_spectrum', { model: mdl, wl_min: 1, wl_max: 5, R: 40, save_as: 'truth.csv' });
  const rows = existsSync(join(ws, 'truth.csv')) ? readFileSync(join(ws, 'truth.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map(Number)) : [];
  let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; }, gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  writeFileSync(join(ws, 'obs.csv'), '# wavelength_micron, lo, hi, depth_ppm, error_ppm\n' + rows.map((x) => [x[0], x[1], x[2], (1e6 * x[3] + 60 * gauss()).toFixed(2), 60].join(',')).join('\n') + '\n');
  const fit = await call('atmosphere_retrieve', { model: mdl, gases: ['H2O'], data: [{ file: 'obs.csv', kind: 'transit', unit: 'ppm' }], free: ['t', 'logX_H2O', 'rplanet'], priors: { t: [600, 2200], rplanet: [1.25, 1.5] }, max_models: 15000, save_as: 'fit' }, { timeout: 600000 }), P = fit.data && fit.data.parameters;
  const z = (k, v) => Math.abs(P[k].value - v) / (0.5 * (P[k].plus + P[k].minus)), saved = existsSync(join(ws, 'fit.json')) && existsSync(join(ws, 'fit_best.csv')) ? readFileSync(join(ws, 'fit_best.csv'), 'utf8').trim().split('\n').length - 1 : 0;
  const short = await call('atmosphere_retrieve', { model: mdl, gases: ['H2O'], data: [{ file: 'obs.csv', kind: 'transit', unit: 'ppm' }], free: ['t', 'logX_H2O', 'rplanet'], max_models: 300, live_points: 40, save_as: 'short' });
  const bad = [await call('atmosphere_retrieve', { model: mdl, data: [{ file: 'nothing.csv', kind: 'transit' }], free: ['t'] }), await call('atmosphere_retrieve', { model: mdl, data: [{ file: 'obs.csv', kind: 'transit', unit: 'ppm' }], free: ['banana'] }), await call('atmosphere_retrieve', { model: mdl, data: [{ file: 'times.csv', kind: 'transit' }], free: ['t'] }), await call('atmosphere_retrieve', { model: mdl, data: [{ file: 'obs.csv', kind: 'transit', unit: 'ppm' }], free: ['t'], save_as: '../out' })];
  check('atmosphere_retrieve: a noisy model spectrum in a workspace file is fitted and what was put in comes back', !made.isError && rows.length > 30 && !fit.isError && fit.data.converged && z('t', 1300) < 3 && z('logX_H2O', Math.log10(5e-4)) < 3 && z('rplanet', 1.38) < 3 && fit.data.chi2 < 1.6 * fit.data.data_points && saved === rows.length && P.logX_H2O.prior_given === false && P.logX_H2O.prior[0] === -10,
    P ? `${fit.data.data_points} points at 60 ppm, ${fit.data.models_computed} models in ${fit.data.seconds} s: T ${P.t.value} +${P.t.plus} −${P.t.minus} K (1300), log H2O ${P.logX_H2O.value} +${P.logX_H2O.plus} −${P.logX_H2O.minus} (${Math.log10(5e-4).toFixed(2)}), radius ${P.rplanet.value} +${P.rplanet.plus} −${P.rplanet.minus} (1.38); χ² ${fit.data.chi2}; ln Z ${fit.data.ln_Z.value} ± ${fit.data.ln_Z.error}; each within 3σ` : fit.text);
  check('atmosphere_retrieve says when it has not converged, and refuses a missing file, an unknown parameter, a file that is not a spectrum and a path outside the workspace', !short.isError && short.data.converged === false && /NOT converged/.test(short.data.warning) && bad.every((r) => r.isError) && /no file/.test(bad[0].text) && /no retrieval parameter/.test(bad[1].text) && /outside/.test(bad[3].text),
    `${short.data ? short.data.models_computed : '?'} models allowed: converged ${short.data ? short.data.converged : '?'}; ${bad.map((r) => r.text.slice(10, 60)).join(' | ')}`);
}
{ // the transit search on a light curve in the workspace: a planet, then an eclipsing binary at half its period
  const toCsv = ({ t, f }) => '# time_bjd_tdb,flux,flux_err\n' + Array.from(t, (x, i) => `${(2459000 + x).toFixed(6)},${f[i].toFixed(6)},0.001`).join('\n') + '\n';
  const S2 = [[0, 27], [27.5, 54]], P = { per: 4.31, t0: 1.9, depth: 1500e-6, dur: centralDuration(4.31) * 0.9 };
  writeFileSync(join(ws, 'planet_lc.csv'), toCsv(synth({ seed: 61, sectors: S2, planets: [P] })));
  const D = centralDuration(5.6) * 0.8;
  writeFileSync(join(ws, 'eb_lc.csv'), toCsv(synth({ seed: 81, sectors: S2, planets: [{ per: 5.6, t0: 1, depth: 3000e-6, dur: D }, { per: 5.6, t0: 3.8, depth: 1800e-6, dur: D }] })));
  const s1 = await call('transit_search', { file: 'planet_lc.csv', max_planets: 2 }, { timeout: 600000 }), d1 = s1.data || {}, f1 = (d1.found || [])[0] || {};
  const fold = d1.files && existsSync(join(ws, d1.files.folds[0])) ? readFileSync(join(ws, d1.files.folds[0]), 'utf8').trim().split('\n') : [];
  check('transit_search: a 1500 ppm planet in a workspace file is found at its period, a planet candidate; the spectrum, fold and flattened light curve are written',
    !s1.isError && d1.found.length === 1 && Math.abs(f1.period / P.per - 1) < 1e-3 && f1.verdict === 'planet candidate' && Math.abs(f1.depth_ppm / 1500 - 1) < 0.2 && fold.length > 20 && existsSync(join(ws, d1.files.spectrum)) && existsSync(join(ws, d1.files.light_curve)),
    s1.isError ? s1.text : d1.reading);
  const sn = await call('transit_search', { file: 'planet_lc.csv', max_planets: 2, network: true }, { timeout: 600000 }), dn = sn.data || {}, fn = (dn.found || [])[0] || {};
  const specCols = dn.files && existsSync(join(ws, dn.files.spectrum)) ? readFileSync(join(ws, dn.files.spectrum), 'utf8').split('\n')[0] : '';
  check('transit_search with network: the same planet, every transit scored by the event network, the periodogram\'s peaks named and its aliases taken out',
    !sn.isError && dn.found.length === 1 && Math.abs(fn.period - f1.period) < 1e-6 && fn.verdict === f1.verdict && fn.ml && fn.ml.median_score > 0.8 && fn.ml.transits_scored === fn.transits && !f1.ml && dn.periodogram.peaks.some((q) => q.is === 'signal') && dn.periodogram.aliases_removed >= 1 && /snr_without_aliases/.test(specCols),
    sn.isError ? sn.text : `median score ${fn.ml && fn.ml.median_score} over ${fn.ml && fn.ml.transits_scored} transits; ${dn.periodogram && dn.periodogram.aliases_removed} alias peaks removed; peaks: ${dn.periodogram && dn.periodogram.peaks.map((q) => `${q.period} ${q.is}${q.ratio ? ' ' + q.ratio : ''}`).join(', ')}`);
  { // a classifier trained here, validated, and used by the search in place of the site's
    const tr = await call('classifier_train', { steps: 250, validate: 2000, out: 'clf' }, { timeout: 600000 }), td = tr.data || {}, rec = Object.fromEntries(((td.validation || {}).recovery_by_snr || []).map((b) => [b.snr, b]));
    const csvHead = td.files && existsSync(join(ws, td.files.validation)) ? readFileSync(join(ws, td.files.validation), 'utf8') : '';
    const su = await call('transit_search', { file: 'planet_lc.csv', max_planets: 1, event_model: 'clf/event-model.eslm' }, { timeout: 600000 }), fu = ((su.data || {}).found || [])[0] || {};
    const bad = [await call('classifier_train', { steps: 0 }), await call('transit_search', { file: 'planet_lc.csv', event_model: 'nothing.eslm' }), await call('transit_search', { file: 'planet_lc.csv', event_model: 'planet_lc.csv' })];
    check('classifier_train: a network trained on simulated noise, validated on new noise (recovery rises with the SNR of one transit, 95% intervals, how SNR is calculated), written as .eslm and CSV; transit_search scores with it; bad input refused',
      !tr.isError && existsSync(join(ws, td.files.model)) && /snr_from,snr_to/.test(csvHead) && /depth × √/.test(td.snr) && td.validation.false_alarms_percent <= 1.5 && rec['2–3'].recovered_percent < 40 && rec['16–24'].recovered_percent > 90 && rec['16–24'].interval95_percent[0] <= rec['16–24'].recovered_percent
        && !su.isError && fu.ml && /trained/.test(fu.ml.model) && fu.ml.median_score > 0.8 && bad.every((b) => b.isError),
      tr.isError ? tr.text : `${td.examples} examples in ${td.seconds} s; recovered at SNR 2–3 ${rec['2–3'].recovered_percent}%, 6–7 ${rec['6–7'].recovered_percent}%, 16–24 ${rec['16–24'].recovered_percent}%; search with it: model "${fu.ml && fu.ml.model}", median score ${fu.ml && fu.ml.median_score}; ${bad.map((b) => (b.text || '').slice(0, 50)).join(' | ')}`);
  }
  { // the residual search: a deep planet with timing variations (±150 min) taken out at its measured times; a 700 ppm planet is what is left
    const K = { per: 3.7, t0: 1.3, depth: 8000e-6, dur: centralDuration(3.7) }, W = { per: 5.93, t0: 2.1, depth: 700e-6, dur: centralDuration(5.93) }, tc = (e) => K.t0 + e * K.per + (150 / 1440) * Math.sin(1.1 * e + 0.6), eps = Array.from({ length: 15 }, (_, e) => e);
    // each transit of the known planet as a dip at its own shifted time (template shape), the weak one periodic
    const L = synth({ seed: 23, sectors: S2, sigma: 1e-3, planets: [W], dips: eps.map((e) => ({ t: tc(e), depth: K.depth, dur: K.dur })) });
    writeFileSync(join(ws, 'residual_lc.csv'), toCsv(L));
    const sig = { name: 'Known b', period: K.per, t0: 2459000 + K.t0, duration_hours: K.dur * 24 };
    const r1 = await call('transit_residual_search', { file: 'residual_lc.csv', pmin: 1, pmax: 12, signals: [{ ...sig, times: eps.map((e) => 2459000 + tc(e)) }] }, { timeout: 600000 }), d1r = r1.data || {}, top = (d1r.peaks || [])[0] || {};
    const full = d1r.files && existsSync(join(ws, d1r.files.result)) ? JSON.parse(readFileSync(join(ws, d1r.files.result), 'utf8')) : {}, spec = d1r.files && existsSync(join(ws, d1r.files.spectrum)) ? readFileSync(join(ws, d1r.files.spectrum), 'utf8').split('\n') : [];
    const r0 = await call('transit_residual_search', { file: 'residual_lc.csv', pmin: 1, pmax: 12, signals: [sig] }, { timeout: 600000 }), d0 = r0.data || {};
    const r2 = await call('transit_residual_search', { file: 'residual_lc.csv', pmin: 1, pmax: 12, ttv_max_min: 200, iterations: 0, network: false, signals: [sig] }, { timeout: 600000 }), d2 = r2.data || {};
    check('transit_residual_search: the known planet\'s transits subtracted at their measured times, the weaker planet is the strongest peak left, above the threshold and read by the alias network as its own period; the steps, the record and the spectrum are written',
      !r1.isError && d1r.masked.length === 1 && d1r.masked[0].measured_times === 15 && d1r.masked[0].times_from === 'given' && Math.abs(top.period_days / W.per - 1) < 1e-3 && top.above_threshold && top.snr > 7.1 && !('per_transit' in top) && d1r.peaks.filter((q) => q.above_threshold && !q.same_dips_as).length === 1 && /reach(es)? the search's threshold/.test(d1r.reading) && d1r.limits_7_1_sigma.length > 3
        && full.peaks && full.peaks[0].per_transit.length >= full.peaks[0].transits && full.peaks[0].per_transit[0].length === 3 && Math.abs(full.peaks[0].per - top.period_days) < 1e-5 && full.masked[0].points === d1r.masked[0].points && spec[0].startsWith('period_days,snr,sde,snr_step_') && spec.length > 500 && d1r.masked[0].removed === 'subtracted' && d1r.steps.length === 3 && d1r.steps[0].step === 0 && Math.abs(d1r.steps[0].strongest_peak.period_days / K.per - 1) < 0.01 && top.flag === 'threshold' && top.network && top.network.period_read_as === 'P' && d1r.noise_floor_snr > 0,
      r1.isError ? r1.text : `${d1r.reading.slice(0, 200)} | ${d1r.masked[0].points} points out, largest departure ${d1r.masked[0].largest_departure_min} min`);
    check('transit_residual_search without measured times and timing variations of ±150 min says the planet was not fully removed (left_behind) and what to give; with ttv_max_min 200 every transit is timed and the weaker planet leads',
      !r0.isError && d0.masked[0].measured_times === 0 && d0.masked[0].times_from === null && /timed here/.test(d0.masked[0].note) && d0.masked[0].left_behind === true && /Not fully removed: Known b/.test(d0.reading) && Math.abs(d0.peaks[0].period_days / W.per - 1) > 1e-3
        && !r2.isError && d2.masked[0].fitted_times > 10 && !d2.masked[0].left_behind && Math.abs(d2.peaks[0].period_days / W.per - 1) < 1e-3,
      r0.isError ? r0.text : r2.isError ? r2.text : `top peak ${d0.peaks[0].period_days} d (SNR ${d0.peaks[0].snr}); ${d0.masked[0].note}; with ttv_max_min 200: top peak ${d2.peaks[0].period_days} d, ${d2.masked[0].fitted_times} transits timed`);
    // the survey's product (ESL_TESS_PRODUCTS: a local folder) gives WASP-12 b's measured times; a planet without a product falls back
    const rp = await call('transit_residual_search', { file: 'planet_lc.csv', name: 'WASP-12', pmin: 2, pmax: 10, peaks: 2 }, { timeout: 600000 }), dp = rp.data || {}, mb = (dp.masked || []).find((m) => m.name === 'WASP-12 b') || {};
    const rn = await call('transit_residual_search', { file: 'planet_lc.csv', name: 'HAT-P-7', pmin: 2, pmax: 10, peaks: 2 }, { timeout: 600000 }), dn2 = rn.data || {}, mn = (dn2.masked || [])[0] || {};
    const quiet = await call('transit_residual_search', { file: 'planet_lc.csv', pmin: 2, pmax: 10, peaks: 3, signals: [{ name: 'X b', period: P.per, t0: 2459000 + P.t0, times: Array.from({ length: 13 }, (_, e) => 2459000 + P.t0 + e * P.per) }] }, { timeout: 600000 }), dq = quiet.data || {};
    check('transit_residual_search takes a catalogue planet\'s measured times from the ESL TESS product (WASP-12 b: 3), and times the transits itself, saying so, when the survey has none (HAT-P-7 b)',
      !rp.isError && mb.measured_times === 3 && /ESL TESS survey/.test(mb.times_from) && !rn.isError && mn.measured_times === 0 && /no product of this planet: each transit is timed here/.test(mn.note || ''),
      rp.isError ? rp.text : rn.isError ? rn.text : `${mb.name}: ${mb.measured_times} times from ${mb.times_from}; ${mn.name}: ${mn.note}`);
    check('transit_residual_search with nothing left says so plainly: no peak reaches SNR 7.1 and SDE 7, and a flagged dip is called a reason to look, nothing more',
      !quiet.isError && dq.peaks.length > 0 && dq.peaks.every((q) => !q.above_threshold) && /^Nothing left reaches the search's threshold \(SNR 7\.1 with SDE 7\)/.test(dq.reading) && /reason to look|No other dip is flagged/.test(dq.reading) && !/detection/i.test(dq.reading),
      quiet.isError ? quiet.text : dq.reading);
  }
  { // system_dynamics: WASP-148 (b transits, c does not; both with masses) from the catalogue and the site's published times
    const sd = await call('system_dynamics', { name: 'WASP-148 b', candidates: [{ period: 9.1, depth_ppm: 500, snr: 5.6 }, { period: 2.8, depth_ppm: 300 }] }, { timeout: 600000 }), dd = sd.data || {}, tv = (dd.ttv || [])[0] || {}, cs = ((dd.stability || {}).candidates) || [];
    check('system_dynamics: WASP-148\'s two planets give b timing variations of tens of minutes, as the published times show; a planet 3% outside b cannot stay, one at 2.8 d is not called unstable',
      !sd.isError && dd.host === 'WASP-148' && dd.catalogue_planets.length === 2 && dd.star.mstar > 0.8 && tv.status === 'ok' && tv.simulated.half_amplitude_min > 10 && tv.simulated.half_amplitude_min < 60 && tv.measured.n >= 10 && tv.measured.half_amplitude_min > 5 && dd.timing[0].times >= 10 && /published times/.test(dd.timing[0].from)
        && dd.stability.known.stable !== false && cs.length === 2 && cs[0].stable === false && cs[0].k_ms > 0 && cs[0].radius_earth > 1 && cs[1].stable !== false && cs[1].snr === null && /confirms no planet/.test(dd.reading) && /1 unstable \(9\.1 d\)/.test(dd.reading),
      sd.isError ? sd.text : dd.reading);
    const own = await call('system_dynamics', { mstar: 1, rstar: 1, planets: [{ name: 'S b', per: 10, tmid: 2459001, ecc: 0.02, mplanet: 0.1 }, { name: 'S c', per: 20.4, tmid: 2459004, ecc: 0.03, omega: 40, mplanet: 0.3, transiting: false }],
      times: Array.from({ length: 12 }, (_, e) => ({ planet: 'S b', bjd_tdb: 2459001 + 10 * e + 0.05 * Math.sin(e / 3), err_days: 0.0005 })) }, { timeout: 600000 }), od = own.data || {};
    { // ttv_companion_estimate: times made by the N-body integrator for a known companion, then the table's answer
      const { nbody } = await import('../src/core/nbody.js');
      const MJ = 1047.5655, ms = 0.8, P = 5.2, ratio = 1.53, mOut = 3e-5 * ms * MJ, sim = nbody({ mstar: ms, rstar: 0.8, planets: [{ per: P, tmid: 2459000, ecc: 0, omega: 90, inc: 90, mplanet: 3e-5 * ms * MJ }, { per: P * ratio, tmid: 2459000 + 0.25 * P * ratio, ecc: 0, omega: 90, inc: 90, mplanet: mOut }] }, { tEnd: 2459000 + 150.5 * P, transits: true });
      const tr = sim.transits[0], tt = Array.from(tr.t.subarray(0, tr.n)).filter((_, i) => i % 3 !== 1).map((t) => ({ bjd_tdb: t, err_days: 15 / 86400 }));
      const te = (await call('ttv_companion_estimate', { per: P, mstar: ms, planet_mass_mjup: 3e-5 * ms * MJ, times: tt })).data || {};
      const hit = te.prior && te.prior.modes.find((m) => ratio >= m.ratio[0] - 1e-9 && ratio <= m.ratio[1] + 1e-9 && mOut >= m.mass_mjup[0] && mOut <= m.mass_mjup[1]);
      check('ttv_companion_estimate: times integrated for a 0.8 M☉ star, a 5.2 d planet and a companion of 3e-5 M★ at a period ratio of 1.53: two terms fitted, and a group of matching cells holds the true companion',
        te.terms && te.terms.length === 2 && te.beyond_errors === true && !!hit && te.prior.cells < 0.05 * 1076 * 51 && /not a measurement/.test(te.reading), te.error || String(te.reading || JSON.stringify(te)).slice(0, 330));
      { const { existsSync } = await import('node:fs'), { fileURLToPath } = await import('node:url');
        if (existsSync(fileURLToPath(new URL('../public/nbody/ttv_table_ecc.eslt', import.meta.url)))) {
          const ee = (await call('ttv_companion_estimate', { per: P, mstar: ms, planet_mass_mjup: 3e-5 * ms * MJ, times: tt, eccentric: true })).data || {}, pe = ee.prior_ecc || { modes: [], by_ecc: [] };
          check('ttv_companion_estimate with eccentric: prior_ecc counts the matches of five eccentricities (0 to 0.4, the circular layer among them), lists up to twelve eccentric groups each tagged with its eccentricity, and the circular answer is unchanged',
            pe.by_ecc.length === 5 && pe.by_ecc[0].ecc === 0 && pe.by_ecc[0].cells > 0 && pe.by_ecc[4].ecc === 0.4 && pe.modes.length > 0 && pe.modes.length <= 12 && pe.modes.every((m) => m.ecc > 0 && m.ecc <= 0.4) && ee.prior.cells === te.prior.cells && /eccentric/.test(ee.reading),
            ee.error || pe.by_ecc.map((b) => `e ${b.ecc}: ${b.cells} cells in ${b.groups} groups`).join('; '));
        } else console.log('info  public/nbody/ttv_table_ecc.eslt is not built: the eccentric look-up was not run'); }
      const w = (await call('ttv_companion_estimate', { name: 'WASP-148 b', series: true })).data || {}, none = [await call('ttv_companion_estimate', {}), await call('ttv_companion_estimate', { per: 3, mstar: 1, times: tt.slice(0, 4) })];
      check('ttv_companion_estimate by name (WASP-148 b: the catalogue\'s period and masses, the site\'s published times; its known planet c would give under 3 min on a circular orbit, and the reading says its eccentricity is not in the table); no period and too few times are refused',
        w.planet === 'WASP-148 b' && w.n > 10 && w.rms_line_min > 5 && w.terms.length >= 1 && w.known_planets.length === 1 && w.known_planets[0].name === 'WASP-148 c' && w.known_planets[0].circular_half_amplitude_min < 3 && /eccentric/.test(w.reading) && w.oc_min.length === w.n && te.oc_min === undefined && none.every((x) => x.isError), w.error || String(w.reading || JSON.stringify(w)).slice(0, 300));
      // a companion inside the orbit: TOI-1408 b's known perturber c is at a period ratio of 0.49
      if (existsSync(fileURLToPath(new URL('../public/nbody/ttv_table_inner.eslt', import.meta.url)))) {
        const q = (await call('ttv_companion_estimate', { name: 'TOI-1408 b' })).data || {}, pi = q.prior_inner || { modes: [] }, kc = (q.known_planets || []).find((k) => k.name === 'TOI-1408 c') || {}, off = (await call('ttv_companion_estimate', { name: 'TOI-1408 b', inner: false })).data || {};
        const at12 = pi.modes.find((m) => m.ratio[0] < 0.51 && m.ratio[1] > 0.49);
        check('ttv_companion_estimate looks inside the orbit too (TOI-1408 b: prior_inner holds groups at period ratios below 1, one at 1:2 whose masses include its known inner planet c; c\'s circular amplitude comes from that table; inner: false leaves it out)',
          pi.inner === true && pi.modes.length > 0 && pi.modes.length <= 12 && pi.modes.every((m) => m.inner && m.ratio[1] < 1) && !!at12 && at12.mass_mjup[0] < kc.mass_mjup && at12.mass_mjup[1] > kc.mass_mjup && kc.circular_half_amplitude_min > 0 && /inside the planet/.test(q.reading) && off.prior_inner === undefined,
          q.error || `${pi.modes.length} inner groups; at 1:2: ratio ${at12 ? at12.ratio.join(' to ') : '-'}, ${at12 ? at12.mass_mearth.map((v) => v.toFixed(1)).join(' to ') : '-'} Earth masses (c: ${kc.mass_mjup ? (kc.mass_mjup * 317.83).toFixed(1) : '-'}); c on a circular orbit ±${kc.circular_half_amplitude_min} min against ±${q.half_amplitude_min ? q.half_amplitude_min.toFixed(1) : '-'} min measured`);
      } else console.log('info  public/nbody/ttv_table_inner.eslt is not built: the inner look-up was not run');
    }
    const bad = [await call('system_dynamics', { name: 'Not A Planet 9' }), await call('system_dynamics', {}), await call('system_dynamics', { planets: [{ name: 'q b', per: 3, tmid: 1, mplanet: 1 }] })];
    check('system_dynamics with its own planets and times; an unknown name, no system and no stellar mass are refused',
      !own.isError && od.ttv.length === 1 && od.ttv[0].measured.n === 12 && od.ttv[0].measured.half_amplitude_min > 20 && od.ttv[0].measured.half_amplitude_min < 72 && od.ttv[0].simulated.half_amplitude_min > 1 && od.timing[0].from === 'given' && od.stability.candidates.length === 0 && bad.every((b) => b.isError) && /not a host or a planet/.test(bad[0].text) && /mstar/.test(bad[2].text),
      own.isError ? own.text : `${od.reading.slice(0, 220)} | ${bad.map((b) => b.text.slice(10, 60)).join(' | ')}`);
  }
  const c1 = await call('transit_characterize', { file: 'planet_lc.csv', period: P.per, t0: 2459000 + P.t0, signal: 'X b' }), cd = c1.data || {};
  const s2 = await call('transit_search', { file: 'eb_lc.csv', max_planets: 1, flat: true }, { timeout: 600000 }), f2 = ((s2.data || {}).found || [])[0] || {};
  const c2 = await call('transit_characterize', { file: 'eb_lc.csv', period: 2.8, t0: 2459001, flat: true }), cd2 = c2.data || {};
  const nope = [await call('transit_characterize', { file: 'planet_lc.csv' }), await call('transit_search', { file: 'nothing.csv' }), await call('transit_search', { file: '../x.csv' })];
  check('transit_characterize: the planet passes odd/even and the secondary search; the binary found at half its period is called an eclipsing binary by odd/even; no ephemeris, a missing file and a path outside the workspace are refused',
    !c1.isError && cd.verdict === 'planet candidate' && Math.abs(cd.odd_even.depth_sigma) < 3 && existsSync(join(ws, cd.files.fold)) && f2.verdict === 'eclipsing binary?' && !c2.isError && cd2.verdict === 'eclipsing binary?' && Math.abs(cd2.odd_even.depth_sigma) > 5 && nope.every((r) => r.isError),
    c1.isError ? c1.text : `planet: odd/even depth ${cd.odd_even.depth_sigma}σ, time ${cd.odd_even.dt_sigma}σ; binary: ${f2.verdict}, odd/even depth ${cd2.odd_even && cd2.odd_even.depth_sigma}σ; ${nope.map((r) => r.text.slice(0, 40)).join(' | ')}`);
  if (process.env.ESL_NET) { // MAST: TOI-270's three planets in sectors 3-5
    const live = await call('transit_search', { name: 'TOI-270', sectors: [3, 4, 5] }, { timeout: 900000 }), ld = live.data || {};
    const names = new Set((ld.found || []).filter((s) => s.known).map((s) => s.known.name));
    check('transit_search on MAST (ESL_NET): TOI-270\'s three planets found in sectors 3-5 and matched to the catalogue', !live.isError && ['b', 'c', 'd'].every((k) => [...names].some((n) => new RegExp(`TOI-270 ${k}$`).test(n))), live.isError ? live.text : ld.reading);
  }
}
await client.close();

// streamable HTTP
const port = 18000 + Math.floor(Math.random() * 2000), http = spawn(process.execPath, [join(HERE, 'server.mjs'), '--workspace', ws, '--http', String(port)], { stdio: ['ignore', 'ignore', 'pipe'] });
await new Promise((r) => { http.stderr.on('data', (d) => { if (/ready/.test(String(d))) r(); }); setTimeout(r, 4000); });
try {
  const c2 = new Client({ name: 'esl-mcp-test-http', version: '0' });
  await c2.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  const n = (await c2.listTools()).tools.length, r = await c2.callTool({ name: 'list_examples', arguments: {} });
  check('the same tools are served over streamable HTTP on 127.0.0.1', n === want.length + 15 && /single/.test(r.content[0].text), `${n} tools on port ${port}`);
  const { request } = await import('node:http');
  const wrongHost = await new Promise((r) => { const q = request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { Host: 'evil.example', 'content-type': 'application/json' } }, (x) => { x.resume(); r(x.statusCode); }); q.on('error', () => r(0)); q.end('{}'); });
  check('a request with a foreign Host header is refused', wrongHost === 403, `HTTP ${wrongHost}`);
  await c2.close();
} catch (err) { check('streamable HTTP', false, err.message); }
http.kill();
rmSync(ws, { recursive: true, force: true }); rmSync(join(tmpdir(), 'esl-mcp-outside.txt'), { force: true });
process.exit(ok ? 0 : 1);
