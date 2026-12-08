// The MCP tools transit_search and transit_characterize (src/core/searchapi.js): a light curve from the session, a
// workspace file or MAST's TESS light curves of a star; the search or one ephemeris vetted; results written to the
// workspace (JSON, CSV of the spectrum and the folds, the prepared light curve) and summarised in the reply.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fetchRetry, askAgain } from '../src/core/retry.js';
import { searchLightCurveAsync, characterizeSignal, prepareForSearch, knownTransits, mastRequests, singleSector, pickLightCurves, tessPartFromFits, MAST_INVOKE } from '../src/core/searchapi.js';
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
    signals: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, period: { type: 'number' }, t0: { type: 'number' }, duration_hours: { type: 'number' } }, required: ['period', 't0'] }, description: 'Other ephemerides to refit and vet as the known ones are (t0 in the light curve\'s times: BJD_TDB for TESS).' },
    network: { type: 'boolean', description: 'Use the neural networks (public/ml/*.eslm): the period is checked against its aliases (P/2, P/3, 2P, 3P) by a network after the rules, and every transit of a signal gets a score between 0 and 1 (ml.median_score, ml.under_half; ml.scorable false: one transit has SNR under 4, so low scores are expected and say nothing against the signal). The verdict stays with the rules. Default false.' },
    event_model: { type: 'string', description: 'A model file (.eslm) in the workspace to score the transits with instead of the site\'s event network: one written by classifier_train or saved from the Classifier page. Implies network.' },
    load: { type: 'boolean', description: 'Also load the prepared light curve into the session. Default false.' } } },
};
export const CHARACTERIZE_TOOL = {
  name: 'transit_characterize', readOnly: false,
  description: 'Vet one transit signal (a candidate, a TOI, a planet) at its ephemeris in a light curve: refined from there (period, mid-time, duration), its depth and signal-to-noise (white and correlated noise), the robust signal-to-noise (its strongest transit left out), each transit\'s depth, the odd/even test of an eclipsing binary (odd and even transits fitted apart: depths and mid-times, in σ), a secondary eclipse at any phase (as a fraction of the transit: over 20% is a star), and a verdict. The star\'s other known planets and TOIs (with name) are masked. The same light-curve sources as transit_search; period and t0 from the arguments or, with name and no period, the catalogue\'s first match (a TOI by "TOI-2302.01"). Writes search/<target>/characterize_<name>.json and its fold CSV.',
  parameters: { type: 'object', properties: { ...SRC,
    network: { type: 'boolean', description: 'Also score every transit with the event network (public/ml/event.eslm): signal.ml. Default false.' },
    event_model: { type: 'string', description: 'A model file (.eslm) in the workspace to score the transits with instead of the site\'s event network: one written by classifier_train or saved from the Classifier page. Implies network.' },
    period: { type: 'number', description: 'Period (days).' }, t0: { type: 'number', description: 'A mid-transit time in the light curve\'s times (BJD_TDB for TESS).' }, duration_hours: { type: 'number', description: 'Transit duration (hours; default from the period and the stellar density).' },
    signal: { type: 'string', description: 'Which known planet or TOI of the star to vet (its name, e.g. "TOI-2302.01"), instead of period and t0.' } } },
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
  if (!args.network && !args.event_model) return undefined;
  nets ??= { event: new Uint8Array(readFileSync(resolve(pub, 'ml/event.eslm'))), alias: new Uint8Array(readFileSync(resolve(pub, 'ml/alias.eslm'))) };
  if (!args.event_model) return nets;
  // a model of the user's (classifier_train, or saved from the Classifier page) in place of the site's event network
  const p = files.inside(args.event_model); if (!existsSync(p)) throw new Error(`there is no file "${args.event_model}" in the workspace`);
  return { alias: nets.alias, event: new Uint8Array(readFileSync(p)) };
}

/** The search: light curve, prepare, search, write, summarise. */
export async function transitSearchTool(args, { files, api, tools, pub, log = () => {} }) {
  const S = await source(args, { files, api, pub, log });
  const rho = args.rho > 0 ? args.rho : S.cat.rho || 1, known = [...S.cat.known, ...(args.signals || []).map((s) => ({ name: s.name || null, kind: 'given', ...s }))];
  const res = await searchLightCurveAsync(S.parts ? { parts: S.parts } : S.lc, { pmin: args.pmin, pmax: args.pmax, rho, max_planets: args.max_planets, snr_min: args.snr_min, known, flatten: args.flat ? false : undefined, classifier: classifier(args, pub, files) });
  const dir = `search/${slug(S.target)}`;
  await files.write(`${dir}/result.json`, JSON.stringify({ target: S.target, from: S.from, catalogue: S.cat, ...res }));
  if (res.spectrum) await files.write(`${dir}/spectrum.csv`, csv('period_days,snr,sde,snr_without_aliases', [res.spectrum.periods, res.spectrum.snr, res.spectrum.sde, res.spectrum.snr_clean]));
  const foldFiles = [];
  for (const [k, F] of (res.folds || []).entries()) { const n = `${dir}/fold_${k + 1}.csv`; await files.write(n, `# signal ${k + 1}: P ${res.found[k].period} d, T0 ${res.found[k].t0}\n` + csv('hours_from_mid_transit,flux,err,points,model', [F.transit.hours, F.transit.flux, F.transit.err, F.transit.n, F.transit.model])); foldFiles.push(n); }
  const lcName = `${dir}/light_curve.csv`, P = prepareForSearch(S.parts || [{ name: 'light curve', t: S.lc.t, f: S.lc.f, e: S.lc.e }], { pmax: args.pmax, rho, signals: res.found.map((s) => ({ per: s.period, t0: s.t0, dur: s.duration_hours / 24 })) });
  await files.write(lcName, `# ${S.target}: flattened for the transit search (${S.from}); found transits masked from the trend\ntime_bjd_tdb,flux,flux_err\n` + Array.from(P.t, (x, i) => `${x.toFixed(7)},${P.f[i].toFixed(7)},${Number.isFinite(P.e[i]) ? P.e[i].toPrecision(4) : ''}`).join('\n') + '\n');
  const out = {
    target: S.target, light_curve: S.from, points: res.points, span_days: res.span_days, noise: res.noise, rho, mode: res.mode, trial_periods: res.trial_periods, seconds: Math.round(res.ms / 100) / 10,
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
  const c = characterizeSignal(S.parts ? { parts: S.parts } : S.lc, sig, { rho: args.rho > 0 ? args.rho : S.cat.rho || 1, flatten: args.flat ? false : undefined, others, classifier: classifier(args, pub, files) });
  if (!c.signal) throw new Error(`no transit of ${sig.name || 'the signal'} falls in the light curve (${S.from})`);
  const dir = `search/${slug(S.target)}`, base = `${dir}/characterize_${slug(sig.name || 'signal')}`;
  await files.write(`${base}.json`, JSON.stringify({ target: S.target, from: S.from, given: sig, ...c }));
  const F = c.fold.transit; await files.write(`${base}_fold.csv`, csv('hours_from_mid_transit,flux,err,points,model', [F.hours, F.flux, F.err, F.n, F.model]));
  return { target: S.target, light_curve: S.from, given: sig, ...c.signal, per_transit: undefined, transits_measured: c.signal.per_transit.length, files: { result: `${base}.json`, fold: `${base}_fold.csv` } };
}
