// Rotation from ground surveys, for the stars of tess_rotation.mjs: SuperWASP DR1 (2004-2008; NASA Exoplanet Archive,
// table superwasptimeseries, files .../SuperWASP/TBL/DR1/<tile>/<id>_lc.tbl) and ZTF (2018 on; IRSA's light-curve
// service, r and g). Each season (data split at gaps over 30 d; ZTF also per field and CCD, `oid`) is one segment of
// denseRotation (src/core/rotation.js), transits of the archive's planets masked as in tess_rotation.mjs.
// SuperWASP: raw FLUX2 and the archive's detrended TAMFLUX2 (SysRem + TFA), to see what its detrending removes.
//   node tools/rotation/ground_rotation.mjs [--stars "WASP-10"] [--offline]
// Writes tools/rotation/ground_rotation.json (--fixtures: also test/fixtures/dense-rotation/ztf_<band>_<star>.json);
// downloads cached in data-src/rotation-ground/.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchRetry } from '../../src/core/retry.js';
import { planetsForMask } from '../../src/photometry/prep.js';
import { transitMask } from '../../src/core/lcprep.js';
import { denseRotation, segmentsFrom, seasonsOf, rmsBeyond } from '../../src/core/rotation.js';
const median = (a) => { const v = [...a].sort((x, y) => x - y), n = v.length; return n % 2 ? v[n >> 1] : 0.5 * (v[n / 2 - 1] + v[n / 2]); };
import { LITERATURE } from './literature.mjs';
import { makeRng } from '../../src/core/stats.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(ROOT, 'data-src/rotation-ground');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, offline = process.argv.includes('--offline');
const STARS = arg('--stars', Object.keys(LITERATURE).join(',')).split(',').map((s) => s.trim());
const NEA = 'https://exoplanetarchive.ipac.caltech.edu';
mkdirSync(SRC, { recursive: true });

const cached = async (name, make) => { const f = join(SRC, name); if (existsSync(f)) return readFileSync(f, 'utf8'); if (offline) return null; const t = await make(); writeFileSync(f, t); return t; };
const tap = async (q) => (await fetchRetry(`${NEA}/TAP/sync?query=${encodeURIComponent(q)}&format=json`, {}, { what: 'the NASA Exoplanet Archive', timeout: 180e3 })).json();
const slug = (h) => h.replace(/\W+/g, '_');

async function hostOf(host) {
  return JSON.parse(await cached(`${slug(host)}.host.json`, async () => JSON.stringify(await tap(`select pl_name,ra,dec,sy_vmag,pl_orbper,pl_tranmid,pl_trandur,pl_ratror,pl_ratdor,pl_orbincl from pscomppars where hostname='${host}'`))));
}

/** SuperWASP: [{ t (HJD), raw, tam, flag }] from the .tbl file of the source nearest the star (within 15"). */
async function superwasp(host, ra, dec) {
  const d = 15 / 3600, cd = Math.cos((dec * Math.PI) / 180);
  const rows = JSON.parse(await cached(`${slug(host)}.swasp.json`, async () => JSON.stringify(await tap(`select sourceid,tile,ra,dec,npts from superwasptimeseries where ra between ${ra - d / cd} and ${ra + d / cd} and dec between ${dec - d} and ${dec + d}`))) || '[]');
  if (!rows.length) return null;
  const r = rows.reduce((a, b) => (Math.hypot((b.ra - ra) * cd, b.dec - dec) < Math.hypot((a.ra - ra) * cd, a.dec - dec) ? b : a)), id = r.sourceid.replace(' ', '_');
  const text = await cached(`${id}_lc.tbl`, async () => (await fetchRetry(`${NEA}/data/ETSS/SuperWASP/TBL/DR1/${r.tile}/${encodeURIComponent(id)}_lc.tbl`, {}, { what: 'the NASA Exoplanet Archive', timeout: 300e3 })).text());
  const t = [], raw = [], tam = [];
  for (const line of text.split('\n')) { if (!/^\s+\d/.test(line)) continue; const c = line.trim().split(/\s+/); const v = { flux: +c[1], tamflux: +c[3], hjd: +c[9] }; if (v.flux > 0 && v.tamflux > 0 && Number.isFinite(v.hjd)) { t.push(v.hjd); raw.push(v.flux); tam.push(v.tamflux); } }
  return { id: r.sourceid, n: t.length, t, raw, tam };
}

/** ZTF, one band: [{ oid, t (HJD), f }] (catflags under 32768, ZTF's own cut: bit 15 is bad data, bit 12, the moon in
 *  the field, is kept; flux from mag). */
async function ztf(host, ra, dec, band) {
  const text = await cached(`${slug(host)}.ztf_${band}.csv`, async () => (await fetchRetry(`https://irsa.ipac.caltech.edu/cgi-bin/ZTF/nph_light_curves?POS=CIRCLE%20${ra}%20${dec}%200.0006&BANDNAME=${band}&FORMAT=csv`, {}, { what: 'IRSA (ZTF)', timeout: 180e3 })).text());
  const lines = text.trim().split('\n'), h = lines[0].split(','), I = (k) => h.indexOf(k), by = new Map();
  for (const l of lines.slice(1)) { const c = l.split(','); if (+c[I('catflags')] >= 32768) continue; const oid = c[I('oid')], t = +c[I('hjd')], m = +c[I('mag')], e = +c[I('magerr')]; if (!Number.isFinite(t) || !Number.isFinite(m)) continue; if (!by.has(oid)) by.set(oid, { t: [], f: [], mag: [], err: [] }); const o = by.get(oid); o.t.push(t); o.f.push(10 ** (-0.4 * m)); o.mag.push(m); o.err.push(e); }
  return [...by.entries()].map(([oid, v]) => ({ oid, ...v }));
}

// one point per night (bins from noon UT: integer HJD), periods from 2 d: a night's zero point otherwise
// makes the one-day alias the highest peak (SuperWASP at 30-min bins: 1.0 to 1.1 d in most seasons)
const NIGHT = { bin: 1, origin: 0, minBins: 15, clip: Infinity }, NIGHTP = { bin: 1, pmin: 2 };
const FIX = join(ROOT, 'test/fixtures/dense-rotation'), fixtures = process.argv.includes('--fixtures'), round = (a, d) => Array.from(a, (v) => +v.toFixed(d));
const SHUFFLES = 20, rng = makeRng(20261218), shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const out = { built: new Date().toISOString().slice(0, 10), stars: {} };
const fmt = (x) => (x == null ? '    -  ' : x.toFixed(2).padStart(7));
for (const host of STARS) {
  const rows = await hostOf(host); if (!rows.length) continue;
  const { ra, dec, sy_vmag: V } = rows[0];
  const planets = planetsForMask(rows.map((r) => ({ name: r.pl_name, per: r.pl_orbper, tmid: r.pl_tranmid, t14: r.pl_trandur / 24, rprs: r.pl_ratror, ars: r.pl_ratdor, inc: r.pl_orbincl })));
  const R = { literature: LITERATURE[host], V };
  const parts = (name, t0, f0) => { const o = t0.map((_, i) => i).sort((a, b) => t0[a] - t0[b]), t = o.map((i) => t0[i]), f = o.map((i) => f0[i]); return seasonsOf(t).map(([a, b], k) => { const tt = t.slice(a, b), ff = f.slice(a, b); return { name: `${name} season ${k + 1}`, t: tt, f: ff, mask: transitMask(tt, planets, 1.5) }; }); };
  const sw = await superwasp(host, ra, dec);
  if (sw && sw.n > 500) { R.superwasp = { id: sw.id, n: sw.n, raw: denseRotation(segmentsFrom(parts('SuperWASP', sw.t, sw.raw), NIGHT), NIGHTP), tam: denseRotation(segmentsFrom(parts('SuperWASP', sw.t, sw.tam), NIGHT), NIGHTP) }; }
  for (const band of ['r', 'g']) {
    const L = await ztf(host, ra, dec, band); const P = L.flatMap((o) => parts(`ZTF ${band} ${o.oid}`, o.t, o.f));
    const segs = segmentsFrom(P, NIGHT); if (!segs.length) continue;
    // the rms beyond the errors per field and season (as variability() does for Gaia), single exposures, transits out
    const rms = []; for (const o of L) { const ord = o.t.map((_, i) => i).sort((a, b) => o.t[a] - o.t[b]), t = ord.map((i) => o.t[i]); for (const [a, b] of seasonsOf(t)) { const ii = ord.slice(a, b).filter((i) => !transitMask([o.t[i]], planets, 1.5)[0]); if (ii.length < 15) continue; const r = rmsBeyond(ii.map((i) => o.mag[i]), ii.map((i) => o.err[i])); if (Number.isFinite(r)) rms.push(r); } }
    // null test: each season's night values shuffled over its nights (same sampling, no period); how often does the
    // detection rule still fire?
    let fired = 0, tried = 0; for (let k = 0; k < SHUFFLES; k++) for (const g of segs) { const f = shuffle(g.f); tried++; if (denseRotation([{ ...g, f }], NIGHTP).detected) fired++; }
    if (fixtures) { mkdirSync(FIX, { recursive: true }); writeFileSync(join(FIX, `ztf_${band}_${slug(host)}.json`), JSON.stringify({ star: host, source: `ZTF ${band} (IRSA), catflags < 32768, transits masked, one bin per night (segmentsFrom)`, literature: LITERATURE[host] ?? null, segments: segs.map((g) => ({ name: g.name, t: round(g.t, 5), f: round(g.f, 7) })) })); }
    R[`ztf_${band}`] = { n: L.reduce((a, o) => a + o.t.length, 0), rms: rms.length ? median(rms) : null, rmsSeasons: rms.length, nullRate: fired / tried, nullTried: tried, ...denseRotation(segs, NIGHTP) };
  }
  out.stars[host] = R;
  console.log(`\n${host}  V ${V}  literature ${LITERATURE[host]} d`);
  const show = (lab, D) => { if (!D) return; console.log(`  ${lab}: ${fmt(D.period)} d, detected in ${D.detected} of ${D.segments.length} segments, ${D.agree} within 10 %, range ${(1e3 * D.range).toFixed(1)} ppt`); for (const s of D.segments) console.log(`      ${s.name.padEnd(34)} n ${String(s.n).padStart(5)}  span ${s.span.toFixed(0).padStart(4)} d  LS ${fmt(s.ls)} (power ${s.lsPower?.toFixed(2)})  ACF ${fmt(s.acf)}${s.detected ? ' *' : '  '}  range ${(1e3 * s.range).toFixed(1)} ppt`); };
  if (R.superwasp) { show(`SuperWASP raw (${R.superwasp.n} points)`, R.superwasp.raw); show('SuperWASP detrended (TAMFLUX2)', R.superwasp.tam); } else console.log('  SuperWASP: none');
  for (const b of ['r', 'g']) { const D = R[`ztf_${b}`]; show(`ZTF ${b} (${D?.n ?? 0}; rms beyond errors ${D?.rms != null ? (1e3 * D.rms).toFixed(1) : '-'} mmag; shuffled seasons detected ${D ? (100 * D.nullRate).toFixed(0) + ' % of ' + D.nullTried : '-'})`, D); }
}
writeFileSync(join(ROOT, 'tools/rotation/ground_rotation.json'), JSON.stringify(out, null, 1));
