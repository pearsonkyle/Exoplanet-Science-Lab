// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's stars: every host's magnitudes from Gaia DR3, 2MASS, AllWISE and Tycho-2 (VizieR, through
// src/core/starcat.js, as the Star page does), a check that they are the star's (against the catalogue's own G, J, Ks),
// an SED fit (src/core/sed.js: Teff, angular diameter, radius and luminosity with Gaia's parallax), and over the
// sample the bands' residuals (is a band off the others' scale?) and our radii and temperatures against the catalogue's.
//
//   node tools/survey/stars.mjs --tics a,b | --all [--every] [--planets-only] [--sample N] [--shard k/n] [--limit N] [--redo] [--holdout]
//        [--more: also APASS, Pan-STARRS1, GALEX and Gaia's synthetic photometry, listed with the model's value] [--fit-more: and fitted]
//
// Writes data-src/survey/stars/<tic>.json, data-src/survey/stars.csv and data-src/survey/stars_calibration.json.
// VizieR's answers are kept in data-src/survey/vizier/<tic>.json, so a second run asks nothing. Resumable.
// --holdout fits Gaia + 2MASS only and predicts the other bands (WISE, Tycho): a check no fit can absorb.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { VIZIER, catalogueUrl, parseTsv, pickGaia, positionAt, photometryFrom, suggestAv, MORE_CATALOGUES, vizierError } from '../../src/core/starcat.js';
import { fitSed, prepareSed, sedMagnitudes } from '../../src/core/sed.js';
import { parseStellar } from '../../src/core/stellarspec.js';
import { PASSBANDS } from '../../src/core/passbands.js';
import { fetchRetry } from '../../src/core/retry.js';
import { SURVEY_VERSION, STAR_LIMITS, bandOffsets, magnitudeCheck, robustStats } from '../../src/core/survey.js';

const has = (k) => process.argv.includes(k), arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const out = arg('--out', 'data-src/survey'), dirS = join(out, 'stars'), dirV = join(out, 'vizier');
mkdirSync(dirS, { recursive: true }); mkdirSync(dirV, { recursive: true });
const cell = (x) => (Array.isArray(x) ? x[0] : x), num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const table = (n) => JSON.parse(readFileSync(`public/catalog-table/${n}.json`, 'utf8'));

// ---- the hosts: the archive's row (position, magnitudes, the star's published values), else the TOI table's --------
const hosts = new Map();
{ const t = table('nea'), C = t.columns.map((c) => c[0]), g = (r, k) => cell(r[C.indexOf(k)]), str = (r, k) => { const v = g(r, k); return typeof v === 'number' && t.strs && C.indexOf(k) < 6 ? v : v; };
  for (const r of t.rows) { const tic = (String(g(r, 'tic_id') || '').match(/\d+/) || [])[0]; if (!tic || hosts.has(tic)) continue;
    hosts.set(tic, { tic, host: str(r, 'hostname'), from: 'archive', ra: num(g(r, 'ra')), dec: num(g(r, 'dec')), gaia_id: (String(g(r, 'gaia_dr3_id') || '').match(/\d{6,}/) || [])[0] || null,
      cat: { 'Gaia G': num(g(r, 'sy_gaiamag')), '2MASS J': num(g(r, 'sy_jmag')), '2MASS Ks': num(g(r, 'sy_kmag')) }, teff: num(g(r, 'st_teff')), rad: num(g(r, 'st_rad')), logg: num(g(r, 'st_logg')), feh: num(g(r, 'st_met')), dist: num(g(r, 'sy_dist')) }); } }
{ const t = table('toi'), C = t.columns.map((c) => c[0]), g = (r, k) => cell(r[C.indexOf(k)]);
  for (const r of t.rows) { const tic = String(g(r, 'tid')); if (hosts.has(tic)) continue;
    hosts.set(tic, { tic, host: `TOI-${Math.floor(g(r, 'toi'))}`, from: 'toi', ra: num(g(r, 'ra')), dec: num(g(r, 'dec')), gaia_id: null, tmag: num(g(r, 'st_tmag')), cat: {}, teff: num(g(r, 'st_teff')), rad: num(g(r, 'st_rad')), logg: num(g(r, 'st_logg')), feh: null, dist: num(g(r, 'st_dist')) }); } }

// ---- which stars -------------------------------------------------------------------------------------------------
let tics;
if (arg('--tics')) tics = arg('--tics').split(',').map((s) => s.trim());
else {
  const seen = new Set(); for (const l of readFileSync(join(out, 'timing.csv'), 'utf8').split('\n').slice(1)) { const m = l.match(/^"[^"]*","[^"]*",(\d+),(\d)/); if (m && !(has('--planets-only') && m[2] === '1')) seen.add(m[1]); }
  // --every: also the hosts whose transits are all too shallow to time alone (a product, but no row in timing.csv):
  // the global fit folds them, and needs their star. By host name through the catalogue tables.
  if (has('--every')) { const byName = new Map([...hosts.values()].map((h) => [h.host, h.tic])), idx = JSON.parse(readFileSync('data-src/tess/products/index.json', 'utf8'));
    for (const [name, host] of idx.planets) { const toi = /^TOI-\d+\.\d+$/.test(name); if (has('--planets-only') && toi) continue; const t = byName.get(host); if (t) seen.add(t); } }
  tics = [...seen].filter((t) => hosts.has(t)).sort((a, b) => a - b);
  if (arg('--sample')) { const n = +arg('--sample'), step = tics.length / n; tics = Array.from({ length: Math.min(n, tics.length) }, (_, k) => tics[Math.floor(k * step)]); }
  if (arg('--shard')) { const [k, n] = arg('--shard').split('/').map(Number); tics = tics.filter((_, i) => i % n === k - 1); }
  if (arg('--limit')) tics = tics.slice(0, +arg('--limit'));
}

// ---- VizieR, kept on disk ------------------------------------------------------------------------------------------
let lastAsk = 0;
async function vizier(which, target, radius) {
  let last = null;
  for (const base of VIZIER) {
    const w = 400 - (Date.now() - lastAsk); if (w > 0) await new Promise((r) => setTimeout(r, w)); lastAsk = Date.now();
    try { const r = await fetchRetry(catalogueUrl(base, which, target, radius), {}, { tries: 2, timeout: 25e3, what: 'VizieR' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); const text = await r.text();
      { const bad = vizierError(text); if (bad) throw new Error(bad); }   // a mirror whose database is down answers 200 with an error page: a failed request, not an empty table
      if (/^-[-\t ]*$/m.test(text)) return parseTsv(text); if (!/<html/i.test(text)) return []; throw new Error('not a table'); } catch (e) { last = e; }
  }
  throw last;
}
async function lookup(h) {
  const f = join(dirV, `${h.tic}.json`);
  // a kept answer from before the further catalogues were asked is topped up (--more; a catalogue that fails stays unasked)
  const more = async (rec) => { if (!has('--more')) return rec; const miss = MORE_CATALOGUES.filter((k) => rec[k] === undefined); if (!miss.length) return rec;
    for (const k of miss) { try { rec[k] = await vizier(k, positionAt(rec.gaia, k)); } catch { /* asked again next time */ } } writeFileSync(f, JSON.stringify(rec)); return rec; };
  // a kept answer in which a main catalogue did not answer (null: the request failed, not "no star there", which is
  // an empty list) asks that catalogue again
  if (existsSync(f)) { const rec = JSON.parse(readFileSync(f, 'utf8')); let again = false;
    for (const k of ['tmass', 'wise', 'tycho']) if (rec[k] == null && rec.gaia) { rec[k] = await vizier(k, positionAt(rec.gaia, k)).catch(() => null); again = true; }
    if (again) writeFileSync(f, JSON.stringify(rec)); return more(rec); }
  if (h.ra == null || h.dec == null) throw new Error('no position');
  const g = await vizier('gaia', { ra: h.ra, dec: h.dec }, 30);
  // the star: the catalogue's Gaia id; else nearest in G to the catalogue's G; for a TOI, within 15" and nearest to T + 0.5
  let gaia = h.gaia_id ? g.find((r) => String(r.Source) === h.gaia_id) : null, how = gaia ? 'the catalogue\'s Gaia DR3 id' : null;
  if (!gaia && h.cat['Gaia G'] != null) { gaia = pickGaia(g, h.cat['Gaia G']); how = 'nearest in G to the catalogue\'s'; }
  if (!gaia && h.tmag != null) { gaia = pickGaia(g.filter((r) => r._r <= 15), h.tmag + 0.5); how = 'within 15", nearest to T + 0.5'; }
  if (!gaia) { gaia = pickGaia(g); how = 'brightest within 30"'; }
  if (!gaia) throw new Error('no Gaia DR3 source');
  const neighbours = g.filter((r) => r !== gaia && Number.isFinite(r.Gmag) && r.Gmag < gaia.Gmag + 4).map((r) => ({ sep: r._r, dG: +(r.Gmag - gaia.Gmag).toFixed(2) }));
  const [tmass, wise, tycho] = await Promise.all(['tmass', 'wise', 'tycho'].map((k) => vizier(k, positionAt(gaia, k)).catch(() => null)));
  const rec = { gaia, how, neighbours, tmass, wise, tycho }; writeFileSync(f, JSON.stringify(rec)); return more(rec);
}

// --ping: does VizieR answer with a table that has the star in it (HAT-P-7's position)? Exit 0 when it does, 3 when no
// mirror does: system.mjs waits on this before it goes on without a star.
if (has('--ping')) { try { const g = await vizier('gaia', { ra: 292.24728, dec: 47.96954 }, 10); if (g.length) { console.log('VizieR answers'); process.exit(0); } console.log('VizieR answers with an empty table'); } catch (e) { console.log(`VizieR does not answer: ${e.message}`); } process.exit(3); }

// ---- one star -------------------------------------------------------------------------------------------------------
const gb = readFileSync('public/stellar/phoenix.esls'), grid = parseStellar(gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength));
const P3 = (p) => (p ? { median: +p.median.toPrecision(6), lo: +p.lo.toPrecision(6), hi: +p.hi.toPrecision(6) } : null);
function fitStar(h, v) {
  const ph = photometryFrom({ gaia: v.gaia, tmass: v.tmass || [], wise: v.wise || [], tycho: v.tycho || [], ...(has('--more') ? Object.fromEntries(MORE_CATALOGUES.map((k) => [k, v[k] || []])) : {}) }), notes = [...ph.notes];
  // the further catalogues are listed with the model's value beside them but fitted only with --fit-more: a band enters
  // the survey's fits after its residuals over the calibration sample are known (bandOffsets, --holdout)
  for (const o of ph.obs) if (o.use && /^(APASS|PS1|GALEX)/.test(o.band) && !has('--fit-more')) { o.use = false; o.why = /^GALEX/.test(o.band) ? 'not fitted: the model atmospheres have no chromosphere, which shines in the near ultraviolet' : 'not fitted until its residuals over the calibration sample are known'; }
  // the survey's rule, from its calibration sample (docs/guide/validation.md, "The survey"): W3 lies 0.04 mag from the models and W4 scatters by 0.2 mag
  for (const o of ph.obs) if (o.use && /^WISE W[34]$/.test(o.band) && !has('--with-w34')) { o.use = false; o.why = 'not fitted in the survey (W3 is 0.04 mag off the models over the calibration sample; W4 scatters by 0.2 mag)'; }
  const check = magnitudeCheck(ph.obs, h.cat);
  const near = v.neighbours.filter((n) => n.sep < 6 && n.dG < 3); if (near.length) notes.push(`${near.length} Gaia source${near.length > 1 ? 's' : ''} within 6" and 3 mag of the star: 2MASS and WISE may include ${near.length > 1 ? 'them' : 'it'}.`);
  const use = ph.obs.filter((o) => o.use), priors = {};
  if (ph.plx) { priors.plx = ph.plx; priors.avMax = suggestAv(1000 / ph.plx[0]); } else priors.avMax = 0.3;
  if (h.logg != null) priors.logg = [h.logg, 0.3]; priors.feh = [h.feh ?? 0, h.feh != null ? 0.2 : 0.3];
  if (use.length < 4) return { status: 'too few bands', obs: ph.obs, notes, check, ids: ph.ids };
  const r = fitSed(grid, use, { priors, nlive: 200 }), p = r.parameters;
  let held = null;
  if (has('--holdout')) {
    const inFit = use.filter((o) => /^(Gaia|2MASS)/.test(o.band)), rest = use.filter((o) => !/^(Gaia|2MASS)/.test(o.band));
    if (inFit.length >= 5 && rest.length) { const b = fitSed(grid, inFit, { priors, nlive: 200 }).parameters, m = sedMagnitudes(prepareSed(grid, rest), { teff: b.teff.best, logg: b.logg.best, feh: b.feh.best, theta: b.theta_mas.best, av: b.av.best }).mags; held = rest.map((o, j) => ({ band: o.band, mag: o.mag, err: o.err, model: +m[j].toFixed(4), residual: +(o.mag - m[j]).toFixed(4) })); }
  }
  // the bands that were not fitted but could be (not saturated, not flagged by their own catalogue), with the fitted model's value: the
  // calibration of a band before it enters a fit, and for the synthetic photometry a check of the fit itself
  let listed = null;
  { const rest = ph.obs.filter((o) => !o.use && PASSBANDS[o.band] && /not fitted|a check/.test(o.why || '') && !/W[34]/.test(o.band));
    if (rest.length) { const m = sedMagnitudes(prepareSed(grid, rest), { teff: p.teff.best, logg: p.logg.best, feh: p.feh.best, theta: p.theta_mas.best, av: p.av.best }).mags; listed = rest.map((o, j) => ({ band: o.band, mag: o.mag, err: o.err, model: +m[j].toFixed(4), residual: +(o.mag - m[j]).toFixed(4) })); } }
  return { status: 'ok', ...(listed ? { listed } : {}), ids: ph.ids, obs: ph.obs, plx: ph.plx, priors, check, notes, warnings: r.warnings.filter((x) => !/not constrained by the data/.test(x)), converged: r.converged, chi2: +r.chi2.toFixed(2),
    parameters: Object.fromEntries(Object.entries(p).map(([k, x]) => [k, P3(x)])), bands: r.bands.map((b) => ({ band: b.band, pivot: b.pivot, mag: b.mag, err: b.err, model: +b.model.toFixed(4), residual: +b.residual.toFixed(4) })), ...(held ? { held_out: held } : {}),
    spectrum: (() => { const k = Math.max(1, Math.ceil(r.spectrum.wl.length / 2500)), wl = [], fl = []; for (let i = 0; i < r.spectrum.wl.length; i += k) { wl.push(+r.spectrum.wl[i].toPrecision(5)); fl.push(+r.spectrum.flux[i].toPrecision(4)); } return { wl, flux: fl }; })(),
    gaia_estimates: ph.gaia, catalogue: { from: h.from, teff: h.teff, rad: h.rad, logg: h.logg, feh: h.feh, dist: h.dist } };
}

const t0 = Date.now(); let done = 0, failed = 0;
for (const [i, tic] of tics.entries()) {
  const f = join(dirS, `${tic}.json`), h = hosts.get(tic);
  if (!h) { console.log(`${tic}: not in the catalogue tables`); failed++; continue; }
  if (existsSync(f) && !has('--redo')) continue;
  try {
    const v = await lookup(h), t1 = Date.now(), s = fitStar(h, v);
    // a catalogue that did not answer is not a star without that photometry: with too few bands left no record is
    // written, so the star is asked again (system.mjs does, twice); a fit that stands without it says so
    const silent = ['tmass', 'wise', 'tycho'].filter((k) => v[k] == null).map((k) => ({ tmass: '2MASS', wise: 'WISE', tycho: 'Tycho-2' })[k]);
    if (silent.length && s.status !== 'ok') throw new Error(`VizieR did not answer for ${silent.join(', ')}: ${s.status} without ${silent.length > 1 ? 'them' : 'it'}`);
    if (silent.length) s.notes = [...(s.notes || []), `VizieR did not answer for ${silent.join(', ')}: fitted without ${silent.length > 1 ? 'them' : 'it'}.`];
    writeFileSync(f, JSON.stringify({ format: 'esl-survey-star', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: h.host, tic: +tic, matched_by: v.how, ...s }));
    done++; const p = s.parameters;
    console.log(`${i + 1}/${tics.length} ${h.host}: ${s.status}${p ? `, Teff ${p.teff.median.toFixed(0)} K (catalogue ${h.teff ?? '-'}), R ${p.rstar ? p.rstar.median.toFixed(3) : '-'} (${h.rad ?? '-'}), ${s.bands.length} bands, scatter ${p.scatter_mag.median.toFixed(3)} mag` : ''}${s.check.ok === false ? '; MAGNITUDES DIFFER FROM THE CATALOGUE' : ''}; ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  } catch (e) { failed++; console.log(`${i + 1}/${tics.length} ${h.host} (TIC ${tic}): ${e.message}`); }
}

// ---- the sample: table and calibration ---------------------------------------------------------------------------------
const all = readdirSync(dirS).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dirS, f), 'utf8'))), ok = all.filter((s) => s.status === 'ok');
const q = (v) => (v == null || !Number.isFinite(v) ? '' : String(+(+v).toPrecision(7))), sq = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const rows = ['host,tic,status,matched_by,bands,teff,teff_lo,teff_hi,rstar,rstar_lo,rstar_hi,lum,theta_mas,av,dist_pc,scatter_mag,chi2,magnitudes_ok,catalogue_teff,catalogue_rad,gaia_teff,warnings'];
for (const s of all.sort((a, b) => a.tic - b.tic)) { const p = s.parameters || {}, m = (k) => p[k]?.median;
  rows.push([sq(s.host), s.tic, s.status, sq(s.matched_by), s.bands?.length ?? '', q(m('teff')), q(p.teff?.lo), q(p.teff?.hi), q(m('rstar')), q(p.rstar?.lo), q(p.rstar?.hi), q(m('lum')), q(m('theta_mas')), q(m('av')), q(m('dist_pc')), q(m('scatter_mag')), q(s.chi2), s.check?.ok == null ? '' : s.check.ok ? 1 : 0, q(s.catalogue?.teff), q(s.catalogue?.rad), q(s.gaia_estimates?.teff), sq([...(s.warnings || []), ...(s.notes || []).filter((n) => /RUWE|within 6"|saturation/.test(n))].join(' | '))].join(',')); }
writeFileSync(join(out, 'stars.csv'), rows.join('\n') + '\n');
const clean = ok.filter((s) => s.check.ok !== false && s.parameters.scatter_mag.median < 0.1 && s.parameters.rstar);
const ratio = (k, c) => robustStats(clean.filter((s) => s.catalogue[c] > 0).map((s) => s.parameters[k].median / s.catalogue[c] - 1));
const magd = {}; for (const s of ok) for (const c of s.check.checks) (magd[c.band] ||= []).push(c.diff);
const cal = { format: 'esl-survey-star-calibration', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), limits: STAR_LIMITS,
  stars: { fitted: ok.length, other: all.length - ok.length, magnitudes_differ: ok.filter((s) => s.check.ok === false).map((s) => ({ host: s.host, tic: s.tic, checks: s.check.checks })), scatter_above_0_1: ok.filter((s) => s.parameters.scatter_mag.median >= 0.1).length, clean: clean.length },
  magnitudes_against_catalogue: Object.fromEntries(Object.entries(magd).map(([b, v]) => [b, { ...robustStats(v), beyond_limit: v.filter((d) => Math.abs(d) > STAR_LIMITS.magDiff).length }])),
  band_residuals: bandOffsets(clean), listed: bandOffsets(clean.filter((s) => s.listed).map((s) => ({ bands: s.listed }))), held_out: bandOffsets(clean.filter((s) => s.held_out).map((s) => ({ bands: s.held_out })), { limit: STAR_LIMITS.heldOut }),
  against_catalogue: { radius: ratio('rstar', 'rad'), teff: ratio('teff', 'teff') },
  against_gaia: { teff: robustStats(clean.filter((s) => s.gaia_estimates?.teff > 0).map((s) => s.parameters.teff.median / s.gaia_estimates.teff - 1)) } };
writeFileSync(join(out, has('--with-w34') ? 'stars_calibration_w34.json' : 'stars_calibration.json'), JSON.stringify(cal, null, 1));
console.log(`${done} fitted now, ${failed} failed; ${ok.length} stars in the table; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
