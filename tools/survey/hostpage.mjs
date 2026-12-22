// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A host's page file: what the survey page (survey/?system=<host>) shows for a star of systems/<host>/.
//
//   node tools/survey/hostpage.mjs --dir data-src/systems/Kepler-9      one packed host folder
//   node tools/survey/hostpage.mjs --all [--store data-src/systems] [--redo]   every packed host without one
//
// Writes <dir>/page.json.gz: the same record compile.mjs writes for the pilot (planets with timing, fit and its folded
// light curve, the star, the joint fit, the long baseline, the search with the known planets subtracted), built by
// compile.mjs itself from this folder's files, so the page and the pilot share one mapping. A host has several
// missions and the page shows one: the mission with the most timed transits (`mission` in the record; the others are
// in the host's report.md and system.json). The long baseline carries every mission's times. Nothing is fitted here.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { planetFile } from '../../src/core/tessproducts.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, KEY = { TESS: 'tess', Kepler: 'kepler', K2: 'k2' };

/** The mission the page shows: the most timed transits, then the most transits, among the missions with files in the folder. */
export function pageMission(S, dir) {
  const score = new Map();
  for (const P of S.planets || []) for (const m of P.missions || []) { const k = KEY[m.mission]; if (!k || !existsSync(join(dir, k))) continue; const s = score.get(k) || { timed: 0, transits: 0, fits: 0 }; s.timed += m.timed || 0; s.transits += m.transits || 0; s.fits += m.fit && m.fit.status === 'ok' ? 1 : 0; score.set(k, s); }
  return [...score.entries()].sort((a, b) => b[1].timed - a[1].timed || b[1].fits - a[1].fits || b[1].transits - a[1].transits)[0]?.[0] || null;
}

/** The fold of a report's figure (its CSV: hours from mid-transit, flux, error, the fit's model in the same bins) in globalFold's shape. */
export function reportFold(file, fit) {
  if (!existsSync(file)) return null;
  const rows = readFileSync(file, 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map(Number)).filter((r) => r.length >= 4 && r.every(Number.isFinite)); if (rows.length < 5) return null;
  const hours = rows.map((r) => r[0]), flux = rows.map((r) => r[1]), err = rows.map((r) => r[2]), model = rows.map((r) => r[3]), res = flux.map((v, i) => v - model[i]);
  return { hours, flux, err, n: hours.map(() => null), binned_model: model, model: { hours, flux: model }, rms_ppm: +(1e6 * Math.sqrt(res.reduce((a, v) => a + v * v, 0) / res.length)).toFixed(1), half_hours: Math.max(...hours.map(Math.abs)), windows: Number.isFinite(fit.windows) ? fit.windows : (fit.windows && fit.windows.fitted) || null, from_report: true };
}

/** Build <dir>/page.json.gz. Returns { ok, bytes, mission } or { ok: false, why }. */
export function buildHostPage(dir) {
  const S = read(join(dir, 'system.json')); if (!S || !S.tic) return { ok: false, why: 'no system.json with a TIC' };
  const m = pageMission(S, dir); if (!m) return { ok: false, why: 'no mission folder' };
  const T = mkdtempSync(join(tmpdir(), 'esl-hostpage-')), md = join(dir, m);
  try {
    // the stage layout compile.mjs reads: that mission's timing, fits, shallow records and residual search; the host's star, joint fits, fits of several missions and baseline
    for (const d of ['timing', 'fit', 'shallow']) if (existsSync(join(md, d))) cpSync(join(md, d), join(T, d), { recursive: true });
    for (const d of ['stars', 'joint', 'baseline', 'multi']) if (existsSync(join(dir, d))) cpSync(join(dir, d), join(T, d), { recursive: true });
    // a planet timed in two missions or more (Kepler and TESS): the O − C, ephemeris, flags and period search of all its
    // times on one line (the host's timing/, mergeProducts), each row of the page's mission keeping its product epoch (the fold's shifts)
    if (existsSync(join(dir, 'timing')) && existsSync(join(T, 'timing'))) for (const f of readdirSync(join(dir, 'timing')).filter((x) => x.endsWith('.json'))) {
      const J = read(join(dir, 'timing', f)), own = read(join(T, 'timing', f)); if (!J || !own || !(J.missions || []).length || J.missions.length < 2 || J.status !== 'ok') continue;
      const pe = new Map((own.oc || []).map((r) => [r.t.toFixed(7), r.product_epoch ?? r.epoch])), { format, ...rest } = J;
      writeFileSync(join(T, 'timing', f), JSON.stringify({ ...own, ...rest, product: own.product, candidate_of_tess: own.candidate_of_tess, oc_own: own.oc, oc: (J.oc || []).map((r) => ({ ...r, product_epoch: pe.has(r.t.toFixed(7)) ? pe.get(r.t.toFixed(7)) : null })) })); }
    // the fit of every planet of the star in the page's mission (sysfit.mjs writes one file per mission)
    if (existsSync(join(dir, 'system_fit', `${m}.json`))) { mkdirSync(join(T, 'system_fit'), { recursive: true }); cpSync(join(dir, 'system_fit', `${m}.json`), join(T, 'system_fit', `${m}.json`)); }
    // the residual search: over all the host's missions as one light curve where there is one (combined/), else the page mission's
    { const rf = existsSync(join(dir, 'combined', 'residual.json')) ? join(dir, 'combined', 'residual.json') : join(md, 'residual.json'); if (existsSync(rf)) { mkdirSync(join(T, 'residual'), { recursive: true }); cpSync(rf, join(T, 'residual', `${S.tic}.json`)); } }
    // the stacked windows of shallow planets, where the folder keeps them (gzipped)
    if (existsSync(join(T, 'shallow', 'products'))) for (const f of readdirSync(join(T, 'shallow', 'products')).filter((x) => x.endsWith('.json.gz'))) { writeFileSync(join(T, 'shallow', 'products', f.replace(/\.gz$/, '')), gunzipSync(readFileSync(join(T, 'shallow', 'products', f)))); rmSync(join(T, 'shallow', 'products', f)); }
    mkdirSync(join(T, 'products'), { recursive: true });
    for (const f of existsSync(join(md, 'products')) ? readdirSync(join(md, 'products')).filter((x) => x.endsWith('.json.gz')) : []) writeFileSync(join(T, 'products', f.replace(/\.gz$/, '')), gunzipSync(readFileSync(join(md, 'products', f))));
    const r = spawnSync(process.execPath, [join(REPO, 'tools/survey/compile.mjs'), '--from', T, '--to', join(T, 'site'), '--products', join(T, 'products'), '--tics', String(S.tic)], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 });
    const page = read(join(T, 'site', 'systems', `${S.tic}.json`));
    if (r.status !== 0 || !page) return { ok: false, why: (r.stderr || r.stdout || 'compile wrote nothing').trim().split('\n').pop().slice(0, 200) };
    // the host's own name and built date; which mission the cards show and which others the host has
    const others = (S.data || []).map((x) => x.mission).filter((x) => KEY[x] !== m), name = Object.keys(KEY).find((k) => KEY[k] === m);
    const out = { ...page, host: S.host, built: S.built, version: S.version, source: 'systems', folder: basename(dir), mission: name, other_missions: others, rotation: S.rotation || null,
      // which planets are TESS candidates, from the host's record
      planets: page.planets.map((P) => { const q = (S.planets || []).find((x) => x.planet === P.name); P = q && q.candidate ? { ...P, candidate_of_tess: true } : P;
        // a shallow planet of a folder packed without its stacked windows: the fold the host's report drew from them (figures/<planet>_<mission>_fold.csv),
        // never the windows of the few transits that could be timed (those are the deepest ones: Kepler-1388 b's seven gave twice the fitted depth)
        if (P.fit && P.fit.status === 'ok' && !P.fit.fold) { const F = reportFold(join(dir, 'figures', planetFile(P.name).replace(/\.json$/, `_${m}_fold.csv`)), P.fit); if (F) P = { ...P, fit: { ...P.fit, fold: F } }; }
        return P; }) };
    const gz = gzipSync(Buffer.from(JSON.stringify(out)), { level: 9 }); writeFileSync(join(dir, 'page.json.gz'), gz);
    return { ok: true, bytes: gz.length, mission: name, planets: out.planets.length };
  } finally { rmSync(T, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (arg('--dir')) { const r = buildHostPage(arg('--dir')); console.log(r.ok ? `page.json.gz: ${(r.bytes / 1e3).toFixed(1)} kB, ${r.planets} planets, ${r.mission}` : `no page: ${r.why}`); process.exit(r.ok ? 0 : 1); }
  if (!has('--all')) { console.error('--dir <host folder> or --all'); process.exit(2); }
  const STORE = arg('--store', join(REPO, 'data-src/systems')); let n = 0, bad = 0, bytes = 0, skipped = 0;
  for (const d of readdirSync(STORE).sort()) { const dir = join(STORE, d); if (!existsSync(join(dir, 'system.json'))) continue; if (!has('--redo') && existsSync(join(dir, 'page.json.gz'))) { skipped++; continue; }
    const r = buildHostPage(dir); if (r.ok) { n++; bytes += r.bytes; } else { bad++; console.log(`${d}: no page (${r.why})`); } if ((n + bad) % 100 === 0) console.log(`${n + bad} hosts…`); }
  console.log(`${n} pages written (${(bytes / 1e6).toFixed(1)} MB), ${bad} without, ${skipped} already there`);
}
