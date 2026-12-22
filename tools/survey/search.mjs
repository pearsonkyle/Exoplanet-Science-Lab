// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's search stage: our transit search on every star of the TESS timing survey, to find signals that are
// not a known planet or TOI of that star. One star at a time through tools/tess/search_tess.mjs (MAST light curves,
// prepared, searched; each known planet and TOI refitted at its own ephemeris), its output cut down to what the
// survey keeps.
//
//   node tools/survey/search.mjs --tics 259377017,86396382      # these stars
//   node tools/survey/search.mjs --all [--planets-only] [--shard 0/4] [--limit 50] [--threads 4] [--redo]
//
// --all: every star with a product in data-src/tess/out (8,331). Resumable: a star with a file in
// <out>/search/ is skipped unless --redo. About a minute a star with seven sectors on 8 threads (22 s of it the
// download), so the whole list is days: run it in shards. Light curves are not kept (raw photometry stays at MAST).
// Writes <out>/search/<tic>.json: { host, tic, sectors, points, span, noise, found: [signal + verdict + match],
// known, at_known, new: [indices of found with no match], spectrum (thinned to 1,500 periods: snr as searched,
// snr_clean without the aliases of the signals found) }, and after every
// star <out>/search_new.csv, the unmatched signals of all stars so far.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verdictOf, thinSpectrum, thinLike, cleanSpectrum } from '../../src/core/searchapi.js';
import { SURVEY_VERSION, matchByTimes } from '../../src/core/survey.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const dirOut = join(REPO, arg('--out', 'data-src/survey')), dirS = join(dirOut, 'search'); mkdirSync(dirS, { recursive: true });
let tics = arg('--tics') ? arg('--tics').split(',').map((s) => s.trim()) : null;
if (!tics && has('--all')) {
  const set = new Set(), dirP = join(REPO, 'data-src/tess/out');
  for (const f of readdirSync(dirP)) { const m = readFileSync(join(dirP, f), 'utf8').slice(0, 600).match(/"tic":(\d+)/); if (m) set.add(m[1]); }
  tics = [...set].sort((a, b) => a - b);
  // --planets-only: the stars with a known planet (not only TESS candidates), as the timing stage lists them
  if (has('--planets-only')) { const keep = new Set(); for (const l of readFileSync(join(dirOut, 'timing.csv'), 'utf8').split('\n').slice(1)) { const m = l.match(/^"[^"]*","[^"]*",(\d+),(\d)/); if (m && m[2] === '0') keep.add(m[1]); } tics = tics.filter((t) => keep.has(t)); }
}
if (!tics && !has('--rematch')) { console.error('give --tics a,b or --all'); process.exit(2); }
if (!tics) tics = [];
if (arg('--shard')) { const [k, n] = arg('--shard').split('/').map(Number); tics = tics.filter((_, i) => i % n === k); }
if (arg('--limit')) tics = tics.slice(0, Number(arg('--limit')));

// the transits the timing survey measured at each star (data-src/tess/out), to recognise a planet with timing variations
const dirP0 = join(REPO, 'data-src/tess/out'); let measured = null;
const measuredAt = (tic) => {
  if (!measured) { measured = new Map(); for (const f of readdirSync(dirP0)) { const txt = readFileSync(join(dirP0, f), 'utf8'), m = txt.slice(0, 600).match(/"tic":(\d+)/); if (!m) continue; const k = txt.indexOf('"windows"'), p = JSON.parse(k > 0 ? txt.slice(0, k).replace(/,\s*$/, '') + '}' : txt); if (!measured.has(m[1])) measured.set(m[1], []); measured.get(m[1]).push({ name: p.planet, per: p.ephemeris.per, times: (p.times || []).map((x) => x.bjd_tdb) }); } }
  return measured.get(String(tic)) || [];
};
const rematch = (found, tic) => found.map((p) => { if (p.match) return p; const m = matchByTimes({ per: p.per, t0: p.t0, dur: p.dur, epochs: (p.depths || []).map((x) => x[0]), depths: (p.depths || []).map((x) => x[1]), errs: (p.depths || []).map((x) => x[2]) }, measuredAt(tic)); if (m) return { ...p, match: { name: m.name, kind: 'planet', ratio: 'its measured transits', share: m.share, n: m.n } };
  // a period within 1% of a planet's: its transits where the timing survey has no window (variations of days)
  const near = measuredAt(tic).find((k) => Math.abs(p.per / k.per - 1) < 0.01); return near ? { ...p, match: { name: near.name, kind: 'planet', ratio: 'within 1% of its period' } } : p; });
const q = (v, p = 8) => (v == null || !Number.isFinite(v) ? '' : String(+v.toPrecision(p))), s = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
function collate() {
  const rows = ['host,tic,signal,period_days,t0_bjd_tdb,duration_h,depth_ppm,depth_err_ppm,snr,snr_robust,transits,verdict,alias,flags,sectors,known_at_star'];
  for (const f of readdirSync(dirS).filter((x) => x.endsWith('.json')).sort()) {
    const j = JSON.parse(readFileSync(join(dirS, f), 'utf8'));
    for (const i of j.new || []) { const p = j.found[i]; rows.push([s(j.host), j.tic, i + 1, q(p.per), q(p.t0, 12), q(p.dur * 24, 4), q(p.depth * 1e6, 5), q(p.err * 1e6, 3), q(p.snr, 4), q(p.snr_robust, 4), p.transits, s(p.verdict), s(p.alias), s((p.flags || []).join('; ')), j.sectors.length, s((j.known || []).map((k) => k.name).join('; '))].join(',')); }
  }
  writeFileSync(join(dirOut, 'search_new.csv'), rows.join('\n') + '\n');
  return rows.length - 1;
}

if (has('--rematch')) {   // stored results against the measured transits again, without searching
  for (const f of readdirSync(dirS).filter((x) => x.endsWith('.json'))) { const j = JSON.parse(readFileSync(join(dirS, f), 'utf8')); j.found = rematch(j.found.map((p) => (p.match && /measured transits|within 1%/.test(p.match.ratio) ? { ...p, match: null } : p)), j.tic); j.new = j.found.map((p, i) => (p.match ? -1 : i)).filter((i) => i >= 0); writeFileSync(join(dirS, f), JSON.stringify(j)); }
  console.log(`${collate()} unmatched signals after matching by measured transits`); process.exit(0);
}
const tmp = mkdtempSync(join(tmpdir(), 'esl-survey-')); let done = 0, failed = 0;
for (const [n, tic] of tics.entries()) {
  const f = join(dirS, tic + '.json');
  if (existsSync(f) && !has('--redo')) continue;
  const raw = join(tmp, tic + '.json'), t0 = Date.now();
  const r = spawnSync(process.execPath, [join(REPO, 'tools/tess/search_tess.mjs'), '--tic', tic, '--out', raw, ...(arg('--threads') ? ['--threads', arg('--threads')] : []), ...(arg('--pmax') ? ['--pmax', arg('--pmax')] : [])], { cwd: REPO, encoding: 'utf8', timeout: 3600e3, maxBuffer: 64e6 });
  if (r.status !== 0 || !existsSync(raw)) {
    failed++; const why = ((r.stderr || '') + (r.stdout || '')).trim().split('\n').pop() || `exit ${r.status}`;
    writeFileSync(join(dirOut, 'search_failed.log'), `${new Date().toISOString()} ${tic} ${why.slice(0, 300)}\n`, { flag: 'a' });
    console.log(`${n + 1}/${tics.length} TIC ${tic}: failed (${why.slice(0, 120)})`); continue;
  }
  const j = JSON.parse(readFileSync(raw, 'utf8')); rmSync(raw);
  const found = rematch(j.found.map((p) => ({ ...p, verdict: verdictOf(p).verdict, per_transit: undefined, alternatives: undefined, depths: (p.per_transit || []).map((x) => [x.epoch, +(x.depth * 1e6).toFixed(0), +(x.err * 1e6).toFixed(0)]) })), j.tic);
  const rec = { format: 'esl-survey-search', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), host: j.host, tic: j.tic, rho: j.rho, sectors: j.sectors, points: j.points, span: j.span, noise: j.noise,
    found, known: j.known, at_known: j.at_known, new: found.map((p, i) => (p.match ? -1 : i)).filter((i) => i >= 0),
    // the periodogram as searched, and without the aliases of the signals found (snr_clean; clean_method says how)
    spectrum: (() => { const sp = thinSpectrum(j.spectrum, 1500, j.pmax), c = cleanSpectrum(sp, found.map((p) => ({ period: p.per, duration_hours: p.dur * 24 })), j.span, { residual: thinLike(j.spectrum, j.spectrum_left, 1500, j.pmax) }); return { ...sp, snr_clean: c.snr_clean, clean_method: c.clean_method, aliases: c.aliases }; })() };
  writeFileSync(f, JSON.stringify(rec)); done++;
  const nNew = collate();
  console.log(`${n + 1}/${tics.length} ${j.host || 'TIC ' + tic}: ${j.sectors.length} sectors, ${found.length} signals, ${rec.new.length} not known (${rec.new.map((i) => `P ${found[i].per.toFixed(3)} d SNR ${found[i].snr.toFixed(1)} ${found[i].verdict}`).join('; ') || '-'}); ${((Date.now() - t0) / 1000).toFixed(0)} s; ${nNew} unmatched so far`);
}
rmSync(tmp, { recursive: true, force: true });
console.log(`${done} searched, ${failed} failed, ${tics.length - done - failed} already done`);
