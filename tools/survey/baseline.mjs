// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's long-baseline timing: each planet's TESS times of the timing stage together with Kepler's and the
// literature's (public/timing/, each transit once: src/core/timesources.js) on one O-C diagram, a constant period
// against a changing one (baselineAnalysis of src/core/survey.js), and what a shrinking period would mean for the
// star's tidal quality factor (tidalQuality; the planet's mass from the joint fit, else the catalogue's).
//
//   node tools/survey/baseline.mjs [--only "WASP-12 b,WASP-4 b"] [--out data-src/survey]
//     [--timing DIR] [--fit DIR] [--joint DIR] [--to DIR]   a host's own folders (tools/survey/system.mjs): the timing
//     records there hold every mission's times (each row with its `mission`), so only the literature's times of other
//     data are added
//
// Writes <out>/baseline/<planet file>.json and <out>/baseline.csv. Pure computation on stored files; about a minute.
// A flag is a candidate: a period change has other causes than decay (apsidal precession, a companion's pull, the
// star's acceleration along the line of sight), which the times alone do not tell apart.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baselineAnalysis, tidalQuality, SURVEY_VERSION, BASELINE_LIMITS } from '../../src/core/survey.js';
import { readTimingIndex, timingOf } from '../../src/core/timesources.js';
import { planetFile } from '../../src/core/tessproducts.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const abs = (p) => (p.startsWith('/') ? p : join(REPO, p)), out = abs(arg('--out', 'data-src/survey')), only = arg('--only', null), want = only ? new Set(only.split(',').map((s) => planetFile(s.trim()))) : null;
const dirT = abs(arg('--timing', join(out, 'timing'))), dirF = abs(arg('--fit', join(out, 'fit'))), dirJ = abs(arg('--joint', join(out, 'joint'))), to = abs(arg('--to', out));
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
mkdirSync(join(to, 'baseline'), { recursive: true });
const index = readTimingIndex(read(join(REPO, 'public/timing/index.json'))), shards = new Map(), shard = (k) => { if (!shards.has(k)) shards.set(k, read(join(REPO, `public/timing/s${k}.json`))); return shards.get(k); };
// the catalogue's planet masses and star masses, for the tidal quality factor when there is no joint fit
const cat = new Map();
{ const t = read(join(REPO, 'public/catalog-table/nea.json')), C = t.columns.map((c) => c[0]), cell = (x) => (Array.isArray(x) ? x[0] : x), num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  for (const r of t.rows) cat.set(String(cell(r[C.indexOf('pl_name')])), { mass: num(cell(r[C.indexOf('pl_bmassj')])), mstar: num(cell(r[C.indexOf('st_mass')])), ars: num(cell(r[C.indexOf('pl_ratdor')])) }); }

const t0 = Date.now(), q = (v, p = 7) => (v == null || !Number.isFinite(v) ? '' : String(+v.toPrecision(p))), sq = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const rows = ['planet,host,tic,candidate_of_tess,n,n_tess,n_kepler,n_literature,n_clipped,span_years,t0_bjd_tdb,t0_err,period_days,period_err,chi2r,dpdt_ms_yr,dpdt_err_ms_yr,dpdt_sigma,quad_d_bic,sigma_without_one,timescale_myr,q_star,q_star_lower95,flags,notes'];
let n = 0, withOther = 0; const flagged = [];
for (const f of readdirSync(dirT).filter((x) => x.endsWith('.json') && (!want || want.has(x))).sort()) {
  const T = read(join(dirT, f)); if (!T || !T.ephemeris || !T.oc) continue;
  const times = T.oc.map((r) => ({ t: r.t, err: r.err_min / 1440, data: r.mission || 'TESS', ref: `ESL ${r.mission || 'TESS'} survey` })), own = new Set(times.map((r) => r.data));
  const e = index.find(T.planet); let other = [];
  if (e && !e.candidate) { try { other = timingOf(index, shard(e.shard), e.name).filter((r) => r.unique && !r.flag && !own.has(r.data) && r.e > 0).map((r) => ({ t: r.t, err: r.e, data: r.data, ref: r.data === 'literature' ? r.paper || r.ref || r.source : r.source })); } catch { /* no shard */ } }
  if (other.length) withOther++;
  const B = baselineAnalysis(times.concat(other), { t0: T.ephemeris.t0, per: T.ephemeris.per }); if (B.status !== 'ok') continue;
  // the tidal quality factor a shrinking period means, and the lower limit when none is seen
  const J = read(join(dirJ, f)), F = read(join(dirF, f)), c = cat.get(T.planet) || {}, yr = 365.25 * 86400e3;
  const mp = J && J.status === 'ok' && J.rv && J.rv.detected ? J.parameters.mplanet.median : c.mass, ms = F && F.status === 'ok' ? F.parameters.mstar.median : c.mstar, ars = F && F.status === 'ok' ? F.parameters.ars.median : c.ars;
  let tide = null;
  // only where decay is what a shrinking period would be read as (BASELINE_LIMITS.decayMaxPeriod)
  if (B.quadratic && mp > 0 && ms > 0 && ars > 1 && B.linear.per < BASELINE_LIMITS.decayMaxPeriod) { const qm = mp * 9.5458e-4 / ms, d = B.quadratic.dPdt_ms_yr / yr, s = B.quadratic.err_ms_yr / yr;
    tide = { mass_ratio: qm, ars, mass_from: J && J.status === 'ok' && J.rv && J.rv.detected ? 'joint fit' : 'catalogue', q_star: B.flags.includes('decay candidate') ? tidalQuality(d, qm, ars) : null, q_star_lower95: tidalQuality(Math.min(d - 1.645 * s, -1e-30), qm, ars) }; }
  const rec = { format: 'esl-survey-baseline', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10), planet: T.planet, host: T.host, tic: T.tic, toi: !!T.toi, limits: BASELINE_LIMITS, ...B, tide };
  writeFileSync(join(to, 'baseline', f), JSON.stringify(rec)); n++;
  const Q = B.quadratic || {}, g = B.groups;
  if (B.flags.length) flagged.push(`${T.planet} (${B.flags.join(', ')}: ${Q.dPdt_ms_yr.toFixed(1)} ± ${Q.err_ms_yr.toFixed(1)} ms/yr over ${B.span_years.toFixed(1)} yr, ${B.n} times)`);
  rows.push([sq(T.planet), sq(T.host), T.tic ?? '', T.toi ? 1 : 0, B.n, g.TESS || 0, g.Kepler || 0, g.literature || 0, B.n_clipped, q(B.span_years, 4), q(B.linear.t0, 13), q(B.linear.t0_err, 3), q(B.linear.per, 11), q(B.linear.per_err, 3), q(B.linear.chi2r, 4),
    q(Q.dPdt_ms_yr, 5), q(Q.err_ms_yr, 3), q(Q.sigma, 3), q(Q.d_bic, 4), q(Q.sigma_min, 3), q(Q.timescale_myr, 3), q(tide && tide.q_star, 3), q(tide && tide.q_star_lower95, 3), sq(B.flags.join('; ')), sq(B.notes.join(' | '))].join(','));
}
if (!want) writeFileSync(join(to, 'baseline.csv'), rows.join('\n') + '\n');
console.log(`${n} planets, ${withOther} with times beyond TESS; ${flagged.length} flagged; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
for (const s of flagged.slice(0, 60)) console.log('  ' + s);
