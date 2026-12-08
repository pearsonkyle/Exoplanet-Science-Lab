// The survey's results, one file per star: what the stages wrote (timing, search, stars, fit under data-src/survey/)
// joined into <to>/systems/<tic>.json and an index <to>/index.json, which the survey's system page reads
// (survey/?system=<host or TIC>, src/survey/).
//
//   node tools/survey/compile.mjs [--tics a,b] [--to data-src/survey/site]
//
// A system file: { format: 'esl-survey-system', version, built, host, tic, star (the SED fit, or null),
//   planets: [{ name, candidate_of_tess, timing (ephemeris, O-C, flags; null without one), fit (the global fit; null) }],
//   search (the signals found, which are not known, the periodogram; null when the star was not searched) }.
// Everything in it is ours: catalogue values appear only where a stage compared with them, and are named so.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const src = arg('--from', 'data-src/survey'), to = arg('--to', 'data-src/survey/site'), only = arg('--tics') ? new Set(arg('--tics').split(',').map((s) => s.trim())) : null;
mkdirSync(join(to, 'systems'), { recursive: true });
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, ls = (d) => (existsSync(join(src, d)) ? readdirSync(join(src, d)).filter((f) => f.endsWith('.json')) : []);
const sys = new Map(), at = (tic, host) => { const k = String(tic); if (!sys.has(k)) sys.set(k, { host: host || null, tic: +tic, star: null, planets: new Map(), search: null }); const s = sys.get(k); if (!s.host && host) s.host = host; return s; };
const keep = (tic) => tic != null && (!only || only.has(String(tic)));
for (const f of ls('timing')) { const t = read(join(src, 'timing', f)); if (!t || !keep(t.tic)) continue; const { format, version, built, host, tic, product, ...rest } = t; at(tic, host).planets.set(t.planet, { name: t.planet, candidate_of_tess: !!t.candidate_of_tess, timing: { built, ...rest }, fit: null }); }
for (const f of ls('fit')) { const t = read(join(src, 'fit', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, planet, ...rest } = t, s = at(tic, host); if (!s.planets.has(planet)) s.planets.set(planet, { name: planet, candidate_of_tess: /^TOI-\d+\.\d+$/.test(planet), timing: null, fit: null }); s.planets.get(planet).fit = rest; }
for (const f of ls('stars')) { const t = read(join(src, 'stars', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; at(tic, host).star = rest; }
for (const f of ls('search')) { const t = read(join(src, 'search', f)); if (!t || !keep(t.tic)) continue; const { format, version, host, tic, ...rest } = t; at(tic, host).search = rest; }

const index = [], built = new Date().toISOString().slice(0, 10); let bytes = 0;
for (const s of [...sys.values()].sort((a, b) => a.tic - b.tic)) {
  const planets = [...s.planets.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const rec = { format: 'esl-survey-system', version: SURVEY_VERSION, built, host: s.host, tic: s.tic, star: s.star, planets, search: s.search }, txt = JSON.stringify(rec);
  writeFileSync(join(to, 'systems', `${s.tic}.json`), txt); bytes += txt.length;
  const p = s.star && s.star.parameters;
  index.push({ tic: s.tic, host: s.host, planets: planets.map((x) => x.name), times: planets.reduce((n, x) => n + ((x.timing && x.timing.n) || 0), 0), fits: planets.filter((x) => x.fit && x.fit.status === 'ok').length,
    flags: [...new Set(planets.flatMap((x) => (x.timing && x.timing.flags) || []))], star: p ? { teff: Math.round(p.teff.median), rstar: p.rstar ? +p.rstar.median.toFixed(3) : null } : null,
    searched: !!s.search, unknown_signals: s.search ? s.search.new.length : null });
}
writeFileSync(join(to, 'index.json'), JSON.stringify({ format: 'esl-survey-index', version: SURVEY_VERSION, built, systems: index }));
console.log(`${index.length} systems, ${(bytes / 1e6).toFixed(1)} MB (${(bytes / Math.max(1, index.length) / 1e3).toFixed(0)} kB each) in ${to}; ${index.filter((x) => x.star).length} with a star, ${index.reduce((n, x) => n + x.fits, 0)} global fits, ${index.filter((x) => x.searched).length} searched`);
