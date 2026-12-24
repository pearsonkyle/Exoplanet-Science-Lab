// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The MCP tools transit_search, transit_characterize and transit_residual_search (src/core/searchapi.js): a light curve from the session, a
// workspace file or MAST's TESS light curves of a star; the search or one ephemeris vetted; results written to the
// workspace (JSON, CSV of the spectrum and the folds, the prepared light curve) and summarised in the reply.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fetchRetry, askAgain } from '../src/core/retry.js';
import { searchLightCurveAsync, characterizeSignal, residualSearch, isProminent, SET_ASIDE, listedDips, prepareForSearch, knownTransits, mastRequests, singleSector, pickLightCurves, tessPartFromFits, MAST_INVOKE } from '../src/core/searchapi.js';
import { parseLightCurve } from '../src/core/data.js';

const SRC = {
  tic: { type: 'string', description: 'TIC id of a star ("259377017" or "TIC 259377017"): its TESS light curves are downloaded from MAST (one per sector: SPOC 2 min, else 20 s, else TESS-SPOC, else QLP; network, about 2 MB a sector).' },
  name: { type: 'string', description: 'A host or planet name in the catalogue (or a TOI, "TOI-2302"): its TIC id (when tic is not given), its stellar density and its known planets and TOIs (refitted and vetted at their own ephemerides, and matched to what is found).' },
  sectors: { type: 'array', items: { type: 'integer' }, description: 'Only these TESS sectors (with tic or name).' },
  file: { type: 'string', description: 'A light-curve file in the workspace (CSV: time, flux[, error]; times BJD_TDB or any days), instead of TESS.' },
  flat: { type: 'boolean', description: 'The light curve is flattened already (no trend removal). Default false: a biweight trend of three transit durations is divided out, then again with the found transits masked.' },
  rho: { type: 'number', description: 'Stellar density in solar units, for the trial durations (default from the catalogue, else 1).' },
};
export const SEARCH_TOOL = {
  name: 'transit_search', readOnly: false,
  description: 'Search a light curve for transiting planets: a periodogram of a limb-darkened transit template with a signal-to-noise that holds up on real data (correlated noise measured on the light curve; single events and inconsistent depths flagged; aliases resolved), then every signal found vetted for an eclipsing binary (the odd and even transits fitted apart: depths and mid-times compared; a secondary eclipse at any phase) and given a verdict: planet candidate, eclipsing binary?, single event or too few transits. The light curve: TESS from MAST by tic or name (network), a workspace file, or else the session\'s. Known planets and TOIs of the star (with name) are refitted at their own ephemerides and matched to what is found. Writes search/<target>/ in the workspace: result.json (everything), spectrum.csv (period, snr, sde), fold_<k>.csv per signal, light_curve.csv (the prepared light curve, loadable with load_light_curve). A search of several TESS sectors takes seconds to a few minutes. Then transit_characterize for one signal, or load the light curve and fit it.',
  parameters: { type: 'object', properties: { ...SRC,
    pmin: { type: 'number', description: 'Shortest period searched (days; default 0.5).' }, pmax: { type: 'number', description: 'Longest period (days; default half the span, at most 100).' },
    max_planets: { type: 'integer', description: 'Stop after this many signals (default 5).' }, snr_min: { type: 'number', description: 'Detection threshold on the signal-to-noise (default 7.1, as SPOC\'s).' },
    sde_min: { type: 'number', description: 'Detection threshold on the signal detection efficiency of the periodogram peak (default 7).' }, min_transits: { type: 'integer', description: 'Fewest transits a signal needs to be reported as more than a single event (default 2; 3 is stricter against chance alignments).', minimum: 1 },
    oversample: { type: 'number', description: 'Density of the period grid (default 1; 2 or 3 searches a finer grid, slower, for short or shallow transits in long light curves).', minimum: 0.5, maximum: 5 },
    signals: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, period: { type: 'number' }, t0: { type: 'number' }, duration_hours: { type: 'number' } }, required: ['period', 't0'] }, description: 'Other ephemerides to refit and vet as the known ones are (t0 in the light curve\'s times: BJD_TDB for TESS).' },
    network: { type: 'boolean', description: 'Use the neural networks (public/ml/*.eslm): the period is checked against its aliases (P/2, P/3, 2P, 3P) by a network after the rules, and every transit of a signal gets a score between 0 and 1 (ml.median_score, ml.under_half; ml.scorable false: one transit has SNR under 4, so low scores are expected and say nothing against the signal). The verdict stays with the rules. Default false.' },
    event_model: { type: 'string', description: 'A model file (.eslm) in the workspace to score the transits with instead of the site\'s event network: one written by classifier_train or saved from the Classifier page. Implies network.' },
    alias_model: { type: 'string', description: 'The same for the alias network: an alias model (.eslm) saved from the Classifier page. Implies network.' },
    load: { type: 'boolean', description: 'Also load the prepared light curve into the session. Default false.' } } },
};
export const CHARACTERIZE_TOOL = {
  name: 'transit_characterize', readOnly: false,
  description: 'Vet one transit signal (a candidate, a TOI, a planet) at its ephemeris in a light curve: refined from there (period, mid-time, duration), its depth and signal-to-noise (white and correlated noise), the robust signal-to-noise (its strongest transit left out), each transit\'s depth, the odd/even test of an eclipsing binary (odd and even transits fitted apart: depths and mid-times, in σ), a secondary eclipse at any phase (as a fraction of the transit: over 20% is a star), and a verdict. The star\'s other known planets and TOIs (with name) are masked. The same light-curve sources as transit_search; period and t0 from the arguments or, with name and no period, the catalogue\'s first match (a TOI by "TOI-2302.01"). Writes search/<target>/characterize_<name>.json and its fold CSV.',
  parameters: { type: 'object', properties: { ...SRC,
    network: { type: 'boolean', description: 'Also score every transit with the event network (public/ml/event.eslm): signal.ml. Default false.' },
    event_model: { type: 'string', description: 'A model file (.eslm) in the workspace to score the transits with instead of the site\'s event network: one written by classifier_train or saved from the Classifier page. Implies network.' },
    alias_model: { type: 'string', description: 'The same for the alias network: an alias model (.eslm) saved from the Classifier page. Implies network.' },
    period: { type: 'number', description: 'Period (days).' }, t0: { type: 'number', description: 'A mid-transit time in the light curve\'s times (BJD_TDB for TESS).' }, duration_hours: { type: 'number', description: 'Transit duration (hours; default from the period and the stellar density).' },
    signal: { type: 'string', description: 'Which known planet or TOI of the star to vet (its name, e.g. "TOI-2302.01"), instead of period and t0.' } } },
};
export const RESIDUAL_TOOL = {
  name: 'transit_residual_search', readOnly: false,
  description: 'Is there another transiting planet? Call it for a star with a known transiting planet or candidate when the question is what else its light curve holds, or to follow up a planet with timing variations. Step by step: each known planet\'s own mean transit is subtracted from every one of its transits at the mid-time MEASURED for that transit (the ESL TESS survey\'s product of the planet; a transit without a measured time is timed here), so the planet\'s timing variations go out with it and no points are lost; then the periodogram of the rest; then its strongest dip is subtracted and the periodogram taken once more (steps). The strongest dips are refined and vetted (odd/even, secondary eclipse, depth in each season, near_ratio: a period ratio near a known planet\'s), and read by the neural networks (network.period_read_as: P, or 2P, 3P, P/2, P/3 when the dip is an alias; network.transit_score). flag: "threshold" (SNR 7.1 with SDE 7, the search\'s own level), "candidate" (SNR 4 or more with two transits: a reason to look, never a planet), "alias" (the same dips counted at another period), "unstable" (closer to a known planet than Hill stability allows, 2√3 Hill radii: left out of the anti-aliased periodogram), "untested" (a period the data show twice for under half the mid-transit phases: `coverage`), isolation: the SNR above the level of the periodogram near the period (a dip that stands alone has 2 or more; most peaks of a flat periodogram are under 1 and are noise); "residue" (inside a known planet\'s Hill sphere in period, where no second planet stays and the anti-aliased periodogram is left empty, or with its signal in the transits that fall on those of a planet the subtraction left behind: what the subtraction missed, never a new dip), or null; repeats: the depth is 2σ or more in every season. noise_floor_snr is the SNR the best box reaches at a period with no signal: compare a dip\'s SNR with it before making anything of a flag. limits: the depth a transit would need at a few periods. Light-curve sources as transit_search; known planets and TOIs from the catalogue (name or tic) plus `signals`. Writes search/<target>/residual.json (everything, per transit too) and residual_spectrum.csv (one column per step, with snr_anti_aliased: without the aliases of what was subtracted); a prominent dip (prominent: above the threshold also without its strongest transit, or a candidate in every season that is not an alias; and above noise_floor_snr) gets a fold, residual_fold_<P>d.csv. Seconds to a minute.',
  parameters: { type: 'object', properties: { ...SRC,
    pmin: { type: 'number', description: 'Shortest period searched (days; default 0.5).' }, pmax: { type: 'number', description: 'Longest period (days; default the longest period the data would show twice for half the possible mid-transit times, at most 100).' },
    peaks: { type: 'integer', description: 'How many of the strongest peaks to refine (default 8; as many again inside the innermost known planet\'s orbit).' },
    flag_snr: { type: 'number', description: 'SNR from which a dip is flagged a candidate (default 4).' }, null_test: { type: 'boolean', description: 'Also run the whole search on the light curve upside down (doubles the time). No planet shows there, so its strongest dip is what the noise of this star gives; each peak then carries above_null, and `listed` needs 2 or more. Use it before calling a dip a candidate.' }, iterations: { type: 'integer', description: 'How many of the strongest dips are subtracted in turn after the known planets, the periodogram taken again after each (default 1).', minimum: 0, maximum: 5 },
    remove: { type: 'string', enum: ['subtract', 'mask'], description: 'subtract (default): the known planets\' transits are modelled and subtracted, the points stay. mask: those points are cut out instead.' },
    network: { type: 'boolean', description: 'Read every dip with the neural networks (alias and event; default true).' },
    ttv_max_min: { type: 'number', description: 'How far (minutes) a known planet\'s transits may lie from its linear ephemeris. Needed only when no measured times are to be had and its timing variations exceed about 50 min: the tool then times each transit within this range. masked[].left_behind true means this was too small.', minimum: 0, maximum: 600 },
    signals: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, period: { type: 'number' }, t0: { type: 'number' }, duration_hours: { type: 'number' }, times: { type: 'array', items: { type: 'number' }, description: 'Measured mid-transit times (the light curve\'s times: BJD_TDB for TESS).' } }, required: ['period', 't0'] }, description: 'Other transiting signals to take out (t0 in the light curve\'s times), each with its measured mid-transit times when there are any.' } } },
};

const slug = (s) => String(s || 'target').toLowerCase().replace(/[^a-z0-9.+-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'target';
const csv = (head, cols) => head + '\n' + cols[0].map((_, i) => cols.map((c) => (c[i] == null ? '' : c[i])).join(',')).join('\n') + '\n';
let tables = null;
const catalogue = (pub) => (tables ??= { nea: JSON.parse(readFileSync(resolve(pub, 'catalog-table/nea.json'), 'utf8')), toi: JSON.parse(readFileSync(resolve(pub, 'catalog-table/toi.json'), 'utf8')) });

// MAST's query service now and then answers "ERROR Request failed" or "EXECUTING" in a 200, drops the connection,
// or gives a 404 for a file that is there: each request is asked again up to three times (src/core/retry.js).
const MAST_TRIES = { tries: 3, also: [404], what: 'MAST' };
async function mast(req) {
  const j = await askAgain(async () => {
    const r = await fetchRetry(MAST_INVOKE, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'esl-mcp' }, body: 'request=' + encodeURIComponent(JSON.stringify(req)) }, { ...MAST_TRIES, timeout: 60e3 });
    if (!r.ok) throw new Error(`MAST: HTTP ${r.status}`);
    return r.json();
  }, { tries: 3, done: (v) => v && v.status === 'COMPLETE' });
  if (!j || j.status !== 'COMPLETE') throw new Error(`MAST: ${(j && j.status) || 'no answer'} ${(j && j.msg) || ''}`.trim());
  return j.data || [];
}
/** A star's TESS light curves from MAST as parts. */
export async function tessParts(tic, sectors, log = () => {}) {
  const obs = singleSector(await mast(mastRequests.observations(tic)));
  if (!obs.length) throw new Error(`MAST has no TESS light curve of TIC ${tic} (SPOC, TESS-SPOC or QLP)`);
  const picks = pickLightCurves(await mast(mastRequests.products(obs.map((o) => o.obsid))), { sectors });
  if (!picks.length) throw new Error(`no TESS light curve of TIC ${tic}${sectors ? ` in sectors ${sectors.join(', ')}` : ''}`);
  const parts = [];
  for (const p of picks) {
    log(`sector ${p.sector} (${p.author})`);
    const r = await fetchRetry(p.url, { headers: { 'User-Agent': 'esl-mcp' } }, { ...MAST_TRIES, timeout: 120e3 });
    if (!r.ok) throw new Error(`MAST download of ${p.name}: HTTP ${r.status}`);
    try { parts.push(await tessPartFromFits(new Uint8Array(await r.arrayBuffer()), p.name)); } catch (e) { log(`sector ${p.sector} left out: ${e.message}`); }
  }
  return { parts, picks };
}

/** The light curve a tool works on, with what is known at the star. */
async function source(args, { files, api, pub, log }) {
  const cat = args.name || args.tic ? knownTransits(catalogue(pub), { tic: args.tic ?? null, host: args.name ? String(args.name).replace(/\s+[b-z]$|\.\d+$/i, '') : null }) : { host: null, tic: null, rho: null, known: [] };
  const target = cat.host || (args.tic ? `TIC ${args.tic}` : null);
  if (args.file) {
    const L = parseLightCurve(await files.readText(args.file), args.file);
    const t0 = L.tRef || 0;
    return { lc: { t: Array.from(L.t, (x) => x + t0), f: Array.from(L.f), e: L.e ? Array.from(L.e) : null }, from: `file ${args.file}`, cat, target: target || args.file.replace(/\.[^.]+$/, ''), parts: null };
  }
  const tic = args.tic ?? cat.tic;
  if (tic) {
    const { parts, picks } = await tessParts(tic, args.sectors && args.sectors.length ? args.sectors.map(Number) : null, log);
    if (!parts.length) throw new Error(`none of TIC ${tic}'s TESS light curves could be read`);
    return { parts, from: `TESS (MAST): ${picks.map((p) => `S${p.sector} ${p.author} ${p.cadence} s`).join(', ')}`, cat, target: target || `TIC ${tic}` };
  }
  if (args.name && !cat.tic) throw new Error(`${args.name} has no TIC id in the catalogue tables: give tic, or a file`);
  const d = api.exportSession(false), L = d.data && d.data.light_curve;
  if (!L || !L.time || !L.time.length) throw new Error('no light curve: give tic or name (TESS from MAST), a file, or load one into the session first');
  const ref = d.time_reference || 0;
  return { lc: { t: L.time.map((x) => x + ref), f: L.flux, e: L.err || null }, from: `the session's light curve (${L.name || 'unnamed'})`, cat, target: d.name || L.name || 'session' };
}

// the networks' files, read once (the core takes their bytes)
let nets = null;
function classifier(args, pub, files) {
  if (!args.network && !args.event_model && !args.alias_model) return undefined;
  nets ??= { event: new Uint8Array(readFileSync(resolve(pub, 'ml/event.eslm'))), alias: new Uint8Array(readFileSync(resolve(pub, 'ml/alias.eslm'))) };
  // a model of the user's (classifier_train, or saved from the Classifier page) in place of the site's network
  const own = (name, site) => { if (!name) return site; const p = files.inside(name); if (!existsSync(p)) throw new Error(`there is no file "${name}" in the workspace`); return new Uint8Array(readFileSync(p)); };
  return args.event_model || args.alias_model ? { alias: own(args.alias_model, nets.alias), event: own(args.event_model, nets.event) } : nets;
}

/** The search: light curve, prepare, search, write, summarise. */
export async function transitSearchTool(args, { files, api, tools, pub, log = () => {} }) {
  const S = await source(args, { files, api, pub, log });
  const rhoK = args.rho > 0 ? args.rho : S.cat.rho || null, rho = rhoK || 1, known = [...S.cat.known, ...(args.signals || []).map((s) => ({ name: s.name || null, kind: 'given', ...s }))];
  const res = await searchLightCurveAsync(S.parts ? { parts: S.parts } : S.lc, { pmin: args.pmin, pmax: args.pmax, rho, rho_known: !!rhoK, max_planets: args.max_planets, snr_min: args.snr_min, sde_min: args.sde_min, min_transits: args.min_transits, oversample: args.oversample, known, flatten: args.flat ? false : undefined, classifier: classifier(args, pub, files) });
  const dir = `search/${slug(S.target)}`;
  await files.write(`${dir}/result.json`, JSON.stringify({ target: S.target, from: S.from, catalogue: S.cat, ...res }));
  if (res.spectrum) await files.write(`${dir}/spectrum.csv`, csv('period_days,snr,sde,snr_without_aliases', [res.spectrum.periods, res.spectrum.snr, res.spectrum.sde, res.spectrum.snr_clean]));
  const foldFiles = [];
  for (const [k, F] of (res.folds || []).entries()) { const n = `${dir}/fold_${k + 1}.csv`; await files.write(n, `# signal ${k + 1}: P ${res.found[k].period} d, T0 ${res.found[k].t0}\n` + csv('hours_from_mid_transit,flux,err,points,model', [F.transit.hours, F.transit.flux, F.transit.err, F.transit.n, F.transit.model])); foldFiles.push(n); }
  const lcName = `${dir}/light_curve.csv`, P = prepareForSearch(S.parts || [{ name: 'light curve', t: S.lc.t, f: S.lc.f, e: S.lc.e }], { pmax: args.pmax, rho, signals: res.found.map((s) => ({ per: s.period, t0: s.t0, dur: s.duration_hours / 24 })) });
  await files.write(lcName, `# ${S.target}: flattened for the transit search (${S.from}); found transits masked from the trend\ntime_bjd_tdb,flux,flux_err\n` + Array.from(P.t, (x, i) => `${x.toFixed(7)},${P.f[i].toFixed(7)},${Number.isFinite(P.e[i]) ? P.e[i].toPrecision(4) : ''}`).join('\n') + '\n');
  const out = {
    target: S.target, light_curve: S.from, points: res.points, span_days: res.span_days, noise: res.noise, rho, rho_known: !!rhoK, mode: res.mode, trial_periods: res.trial_periods, seconds: Math.round(res.ms / 100) / 10,
    found: res.found.map((s) => ({ ...s, per_transit: undefined, transits_measured: s.per_transit.length, ml: s.ml && { model: s.ml.model, median_score: s.ml.median, transits_scored: s.ml.transits.length, under_half: s.ml.doubtful, one_transit_snr: s.ml.transit_snr, scorable: s.ml.scorable, alias: s.ml.alias } })),
    // the periodogram's peaks: which are the signals, which their aliases (taken out in spectrum.csv's last column), and the rest
    periodogram: res.spectrum && { aliases_removed: res.spectrum.aliases.length, method: res.spectrum.clean_method, strongest_left_snr: res.spectrum.snr_clean.reduce((m, v, i) => (res.found.some((s) => Math.abs(res.spectrum.periods[i] / s.period - 1) < 0.02) ? m : Math.max(m, v)), 0), peaks: res.spectrum.peaks },
    known: res.known.map((k) => ({ name: k.name, period: k.period, snr: k.snr, depth_ppm: k.depth_ppm, verdict: k.verdict, eclipsing_binary: k.eclipsing_binary, odd_even: k.odd_even && { depth_sigma: k.odd_even.depth_sigma, dt_sigma: k.odd_even.dt_sigma }, flags: k.flags })),
    files: { result: `${dir}/result.json`, spectrum: `${dir}/spectrum.csv`, folds: foldFiles, light_curve: lcName },
    reading: res.found.length ? `${res.found.length} signal${res.found.length > 1 ? 's' : ''}: ${res.found.map((s) => `P ${s.period.toFixed(5)} d, ${s.depth_ppm} ppm, SNR ${s.snr} — ${s.verdict}${s.known ? ` (${s.known.ratio === '1' ? '' : s.known.ratio + ' of '}${s.known.name})` : ''}`).join('; ')}` : 'nothing above the threshold',
  };
  if (args.load) { const r = await tools.call('load_light_curve', { file: lcName }); out.load_result = r.ok ? JSON.parse(r.text) : { error: r.text }; }
  return out;
}

/** One ephemeris vetted. */
export async function transitCharacterizeTool(args, { files, api, pub, log = () => {} }) {
  const S = await source(args, { files, api, pub, log });
  let sig = args.period > 0 && Number.isFinite(args.t0) ? { name: args.signal || 'signal', period: args.period, t0: args.t0, duration_hours: args.duration_hours } : null;
  if (!sig) {
    const want = String(args.signal || args.name || '').toLowerCase().replace(/\s+/g, '');
    sig = S.cat.known.find((k) => k.name.toLowerCase().replace(/\s+/g, '') === want) || (S.cat.known.length === 1 ? S.cat.known[0] : null);
    if (!sig) throw new Error(`give period and t0, or signal: one of ${S.cat.known.map((k) => k.name).join(', ') || '(no known planet or TOI here)'}`);
  }
  const others = S.cat.known.filter((k) => Math.abs(k.period / sig.period - 1) > 2e-3);
  const c = characterizeSignal(S.parts ? { parts: S.parts } : S.lc, sig, { rho: args.rho > 0 ? args.rho : S.cat.rho || undefined, flatten: args.flat ? false : undefined, others, classifier: classifier(args, pub, files) });
  if (!c.signal) throw new Error(`no transit of ${sig.name || 'the signal'} falls in the light curve (${S.from})`);
  const dir = `search/${slug(S.target)}`, base = `${dir}/characterize_${slug(sig.name || 'signal')}`;
  await files.write(`${base}.json`, JSON.stringify({ target: S.target, from: S.from, given: sig, ...c }));
  const F = c.fold.transit; await files.write(`${base}_fold.csv`, csv('hours_from_mid_transit,flux,err,points,model', [F.hours, F.flux, F.err, F.n, F.model]));
  return { target: S.target, light_curve: S.from, given: sig, ...c.signal, per_transit: undefined, transits_measured: c.signal.per_transit.length, files: { result: `${base}.json`, fold: `${base}_fold.csv` } };
}

/** What is left once the known planets are taken out at their measured times. ctx.tessProduct(names) -> the ESL TESS
 * survey's product of a planet ({ planet, times: [{ bjd_tdb }] }), null when it has none; it throws when unreachable. */
export async function transitResidualTool(args, { files, api, pub, tessProduct, log = () => {} }) {
  const S = await source(args, { files, api, pub, log });
  const rhoK = args.rho > 0 ? args.rho : S.cat.rho || null, rho = rhoK || 1, known = [], from = [];
  for (const k of [...S.cat.known, ...(args.signals || []).map((s) => ({ name: s.name || null, kind: 'given', ...s }))]) {
    if (!(k.period > 0) || !Number.isFinite(k.t0)) continue;
    let times = Array.isArray(k.times) ? k.times.map(Number).filter(Number.isFinite) : null, how = times ? 'given' : null, note = null;
    if (!times && k.kind !== 'given' && k.name && tessProduct) {
      try {
        const prod = await tessProduct([k.name]);
        if (prod) { times = prod.times.map((x) => x.bjd_tdb).filter(Number.isFinite); how = `ESL TESS survey (product of ${prod.planet}, built ${prod.built})`; } else note = 'the ESL TESS survey has no product of this planet: each transit is timed here before it is subtracted';
      } catch (e) { note = `the ESL TESS survey's product could not be fetched (${String((e && e.message) || e).slice(0, 160)}): each transit is timed here before it is subtracted`; }
    } else if (!times) note = 'no measured times given: each transit is timed here before it is subtracted';
    known.push({ name: k.name || `P ${k.period} d`, period: k.period, t0: k.t0, duration_hours: k.duration_hours > 0 ? k.duration_hours : null, times: times || [] }); from.push({ kind: k.kind || null, times_from: times && times.length ? how : null, note: times && !times.length ? 'no measured time: each transit is timed here before it is subtracted' : note });
  }
  const R = residualSearch(S.parts ? { parts: S.parts } : S.lc, known, { pmin: args.pmin, pmax: args.pmax, rho, rho_known: !!rhoK, peaks: args.peaks, flag_snr: args.flag_snr, iterations: args.iterations, remove: args.remove, ttv_max_min: args.ttv_max_min, null_test: !!args.null_test, flatten: args.flat ? false : undefined, classifier: classifier({ ...args, network: args.network !== false }, pub, files) });
  const masked = R.masked.map((m, i) => ({ ...m, kind: from[i].kind, times_from: m.measured_times ? from[i].times_from : null, ...(from[i].note ? { note: from[i].note } : {}) }));
  const dir = `search/${slug(S.target)}`, r = (x, d) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null), TH = R.threshold;
  await files.write(`${dir}/residual.json`, JSON.stringify({ format: 'esl-residual-search', target: S.target, from: S.from, catalogue: S.cat, sectors: S.parts ? S.parts.map((p) => p.sector ?? null) : null, ...R, masked }));
  const sameGrid = R.iterations.filter((x) => !x.periods && x.step !== 1);
  const it0 = R.iterations.find((x) => x.step === 0 && !x.periods && x.snr_clean);
  await files.write(`${dir}/residual_spectrum.csv`, csv(['period_days', 'snr', 'sde', ...sameGrid.map((x) => `snr_step_${x.step}`), 'snr_anti_aliased', ...(it0 ? ['snr_step_0_anti_aliased'] : [])].join(','), [R.spectrum.periods, R.spectrum.snr, R.spectrum.sde, ...sameGrid.map((x) => x.snr), R.spectrum.snr_clean, ...(it0 ? [it0.snr_clean] : [])]));
  // a prominent dip's fold (above the threshold, or a candidate in every season that is not an alias)
  const foldFiles = [];
  for (const p of R.peaks.filter((q) => q.fold && q.fold.orbit)) { const n = `${dir}/residual_fold_${p.per.toFixed(4)}d.csv`, F = p.fold.transit; await files.write(n, `# P ${p.per} d, T0 ${p.t0}, known planets subtracted\n` + csv('hours_from_mid_transit,flux,err,points,model', [F.hours, F.flux, F.err, F.n, F.model])); foldFiles.push(n); }
  const L = listedDips(R);
  const peaks = R.peaks.map((p) => ({ period_days: r(p.per, 6), t0: r(p.t0, 5), duration_hours: r(p.dur * 24, 2), depth_ppm: r(p.depth * 1e6, 0), depth_err_ppm: r(p.err * 1e6, 0), snr: r(p.snr, 2), snr_robust: r(p.snr_robust, 2), sde: r(p.sde, 2), above_threshold: p.snr >= TH.snr && p.sde >= TH.sde, flag: p.flag, repeats: p.repeats, prominent: isProminent(p, R.floor_snr), snr_anti_aliased: p.clean ? r(p.clean.snr, 2) : null, isolation: p.isolation ?? null, ...(R.null ? { above_null: p.null_excess ?? null } : {}), listed: L.listed.includes(p), ...(p.same_events_as ? { same_transits_as_period_days: r(p.same_events_as, 4) } : {}), ...(p.same_events ? { also_fits_periods_days: p.same_events } : {}), coverage: p.coverage ?? null, step: p.step, ...(p.ml ? { network: { period_read_as: p.ml.alias ? p.ml.alias.true_period : null, probability: p.ml.alias ? p.ml.alias.p : null, transit_score: p.ml.median_score, scorable: p.ml.scorable } } : {}),
    transits: p.transits, odd_even_sigma: r(p.odd_even_sigma, 2), secondary: p.secondary && { phase: r(p.secondary.phase, 3), depth_ppm: r(p.secondary.depth * 1e6, 0), snr: r(p.secondary.snr, 2) }, seasons: p.seasons.map((s) => ({ depth_ppm: r(s.depth * 1e6, 0), err_ppm: r(s.err * 1e6, 0) })), seasons_positive: p.seasons_positive, near_ratio: p.near_ratio, flags: p.flags }));
  // a weaker peak at 2, 3, 1/2 or 1/3 of a stronger one's period (within 1%) is most likely the same dips counted at another period
  peaks.forEach((p, i) => { const q = peaks.slice(0, i).find((z) => [2, 3, 1 / 2, 1 / 3].some((k) => Math.abs(p.period_days / (z.period_days * k) - 1) < 0.01)); if (q) p.same_dips_as = `${p.period_days > q.period_days ? Math.round(p.period_days / q.period_days) + ' ×' : '1/' + Math.round(q.period_days / p.period_days) + ' of'} the ${q.period_days} d peak's period`; });
  const over = peaks.filter((p) => p.above_threshold && p.flag !== 'alias' && !SET_ASIDE.includes(p.flag)), top = peaks[0], cands = peaks.filter((p) => p.flag === 'candidate'), al = peaks.filter((p) => p.flag === 'alias'), rep = cands.filter((p) => p.repeats);
  const how = masked.map((m) => (m.removed === 'subtracted' ? `${m.name}: its mean transit (${r(m.depth * 1e6, 0)} ppm) subtracted from ${m.transits} transits, ${m.measured_times} at their measured times${m.fitted_times ? `, ${m.fitted_times} timed here` : ''}; scatter left in those windows ${r(m.rms_in * 1e6, 0)} ppm against ${r(m.rms_out * 1e6, 0)} ppm outside` : `${m.name}: cut out (${m.transits} transits; too few to model, or remove "mask")`)).join('. ');
  const reading = (over.length
    ? `${over.length} peak${over.length > 1 ? 's reach' : ' reaches'} the search's threshold (SNR ${TH.snr} with SDE ${TH.sde}) once the known planets are out: ${over.map((p) => `P ${p.period_days} d, ${p.depth_ppm} ± ${p.depth_err_ppm} ppm, SNR ${p.snr}, SDE ${p.sde}${p.near_ratio ? ` (${p.near_ratio})` : ''}${p.same_dips_as ? ` (${p.same_dips_as}: likely the same dips)` : ''}`).join('; ')}. Vet ${over.length > 1 ? 'each' : 'it'} (transit_characterize; its flags, its depth in each season) before calling it a planet candidate.`
    : `Nothing left reaches the search's threshold (SNR ${TH.snr} with SDE ${TH.sde}) once the known planets are out${top ? `: the strongest dip has SNR ${top.snr} and SDE ${top.sde} at ${top.period_days} d` : ''}.`)
    + ` ${cands.length ? `${cands.length} dip${cands.length > 1 ? 's are' : ' is'} flagged from SNR ${TH.flag_snr} (a flag is a reason to look, nothing more: the best box at a period without a signal already has SNR ${r(R.floor_snr, 1)} here); ${rep.length ? `${rep.length} repeat${rep.length > 1 ? '' : 's'} in every season (${rep.map((p) => `${p.period_days} d`).join(', ')})` : 'none repeats in every season'}.` : `No other dip is flagged (SNR ${TH.flag_snr}; the best box at a period without a signal has SNR ${r(R.floor_snr, 1)} here).`}`
    + (al.length ? ` ${al.length} set aside as aliases (the same dips at another period).` : '')
    + (R.null ? ` Null test (the same search on the light curve upside down, where no planet can show): its strongest dip has SNR ${r(Math.max(R.null.grid || 0, R.null.pairs || 0), 1)}; ${L.listed.length ? `${L.listed.length} dip${L.listed.length > 1 ? 's stand' : ' stands'} 2 or more above it and above the periodogram around (${L.listed.map((p) => `${r(p.per, 4)} d`).join(', ')})` : 'no dip stands 2 or more above it and above the periodogram around'}${L.matched.length ? `; ${L.matched.map((p) => `${r(p.per, 2)} d`).join(', ')} ${L.matched.length > 1 ? 'are' : 'is'} isolated but no stronger than that noise` : ''}.` : ' No null test was run (null_test: true runs the search on the inverted light curve too, to see what noise alone gives on this star).')
    + (how ? ` Known planets: ${how}.` : '')
    + (masked.some((m) => m.left_behind) ? ` Not fully removed: ${masked.filter((m) => m.left_behind).map((m) => m.name).join(', ')} (the scatter in its transit windows is still above the rest, so the strongest peaks may be its leftovers: give its measured times in signals[].times, or a larger ttv_max_min).` : '')
    + (masked.some((m) => !m.measured_times && !m.fitted_times) ? ` No measured or fitted times for: ${masked.filter((m) => !m.measured_times && !m.fitted_times).map((m) => m.name).join(', ')} (taken out at the linear ephemeris).` : '');
  return { target: S.target, light_curve: S.from, points: R.points, span_days: r(R.span, 2), white_noise_ppm: r(R.white * 1e6, 0), rho, pmin: R.pmin, pmax: R.pmax, mode: R.mode, trial_periods: R.trial_periods, threshold: TH,
    noise_floor_snr: r(R.floor_snr, 2), ...(R.null ? { null_test: { method: R.null.method, strongest_snr_grid: R.null.grid, strongest_snr_pairs: R.null.pairs, dips: R.null.dips.map((d) => ({ period_days: r(d.per, 4), snr: r(d.snr, 2), transits: d.transits, ...(d.score != null ? { transit_score: d.score } : {}) })) } } : {}), masked, steps: R.iterations.map((x) => ({ step: x.step, label: x.label, removed: x.removed && { period_days: r(x.removed.per, 6), depth_ppm: r(x.removed.depth * 1e6, 0), snr: r(x.removed.snr, 2) }, strongest_peak: x.top && { period_days: r(x.top.per, 6), snr: r(x.top.snr, 2) } })), peaks,
    limits_7_1_sigma: R.limits.map((l) => ({ period_days: l.per, depth_ppm: r(l.depth_7_1 * 1e6, 0) })), limits_flag: R.limits.map((l) => ({ period_days: l.per, depth_ppm: r(l.depth_flag * 1e6, 0) })), files: { result: `${dir}/residual.json`, spectrum: `${dir}/residual_spectrum.csv`, ...(foldFiles.length ? { folds: foldFiles } : {}) }, reading };
}
