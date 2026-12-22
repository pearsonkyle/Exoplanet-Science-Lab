// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Is a new record of a survey host more extensive than the one already there? (tools/survey/system.mjs --pack asks
// before it replaces a packed host; the data repository and the survey page read the packed copy.)
// A record is replaced only when nothing it held is lost and something is gained: a planet more, a fit that converged
// where there was none or one that did not, a joint fit with velocities, a star, more transits timed, a residual search,
// a newer survey version. A record that gains one thing and loses another is held aside, never written over the old.
// No DOM, no network.

const RANK_FIT = { converged: 4, 'not converged': 3, 'stacked converged': 3, 'stacked not converged': 2, 'no posterior': 1, 'not recovered': 0, none: 0 };
const RANK_JOINT = { 'ok converged': 4, ok: 3, 'upper limit': 2, 'no useful velocities': 1, 'no velocities': 1 };

/** The version as numbers ("esl-survey 0.2" → [0, 2]); compared element by element. */
export const versionOf = (s) => String(s || '').replace(/^[^\d]*/, '').split('.').map((x) => +x || 0);
const cmpVersion = (a, b) => { const x = versionOf(a), y = versionOf(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); } return 0; };

/** What a host's record holds, item by item: { star, residual, planets: { name: { fit, joint, timed, timing, shallow_ephemeris, multi, system_fit } } }. */
export function systemExtent(S) {
  const P = {};
  for (const p of (S && S.planets) || []) {
    let fit = 'none';
    for (const m of p.missions || []) {
      const f = m.fit, st = m.shallow && m.shallow.mode, k = f && f.status === 'ok' ? (st && st !== 'none' ? `stacked ${f.converged ? 'converged' : 'not converged'}` : f.converged ? 'converged' : 'not converged') : f && f.status === 'no posterior' ? 'no posterior' : st === 'none' ? 'not recovered' : 'none';
      if (RANK_FIT[k] > RANK_FIT[fit]) fit = k;
    }
    const j = p.joint, js = !j ? null : j.status === 'ok' ? (j.limit_only ? 'upper limit' : j.converged ? 'ok converged' : 'ok') : j.status.replace(/:.*/, '');
    P[p.planet] = { fit, joint: js, timed: (p.missions || []).reduce((a, m) => a + (m.timed || 0), 0), timing: !!(p.timing && p.timing.per),
      shallow_ephemeris: (p.missions || []).some((m) => m.shallow && m.shallow.ephemeris), multi: p.multi ? (p.multi.converged ? 2 : 1) : 0, system_fit: p.system_fit ? (p.system_fit.converged ? 2 : 1) : 0, periodic: !!(p.timing && p.timing.periodic) || !!p.sector_oc };
  }
  return { version: S && S.version, star: !!(S && S.star && S.star.status === 'ok'), missions: ((S && S.data) || []).length, residual: ((S && S.residual) || []).filter((r) => !r.status).length, planets: P };
}

/**
 * The new record against the old. Returns { replace, better: [reasons], worse: [reasons] }: replace when nothing is
 * worse and something is better (a newer version counts as better). The number of timed transits moves by chance
 * between runs: only a change of over a tenth (and two transits) counts.
 */
export function compareSystems(oldS, newS) {
  if (!oldS) return { replace: true, better: ['no earlier record'], worse: [] };
  const a = systemExtent(oldS), b = systemExtent(newS), better = [], worse = [], side = (d, txt) => (d > 0 ? better : d < 0 ? worse : null)?.push(txt);
  const v = cmpVersion(b.version, a.version); side(v, `version ${a.version} → ${b.version}`);
  side(+b.star - +a.star, b.star ? 'star fitted' : 'star lost');
  side(Math.sign(b.missions - a.missions), `missions ${a.missions} → ${b.missions}`);
  side(Math.sign(b.residual - a.residual), `residual searches ${a.residual} → ${b.residual}`);
  for (const name of new Set([...Object.keys(a.planets), ...Object.keys(b.planets)])) {
    const x = a.planets[name], y = b.planets[name];
    if (!x) { better.push(`${name}: new planet`); continue; }
    if (!y) { worse.push(`${name}: planet missing`); continue; }
    side(Math.sign(RANK_FIT[y.fit] - RANK_FIT[x.fit]), `${name}: fit ${x.fit} → ${y.fit}`);
    side(Math.sign((RANK_JOINT[y.joint] || 0) - (RANK_JOINT[x.joint] || 0)), `${name}: velocities ${x.joint || 'none'} → ${y.joint || 'none'}`);
    const dt = y.timed - x.timed; if (Math.abs(dt) > Math.max(2, 0.1 * x.timed)) side(Math.sign(dt), `${name}: timed ${x.timed} → ${y.timed}`);
    for (const k of ['timing', 'shallow_ephemeris', 'periodic']) side(+y[k] - +x[k], `${name}: ${k.replace(/_/g, ' ')} ${y[k] ? 'added' : 'lost'}`);
    for (const k of ['multi', 'system_fit']) side(Math.sign(y[k] - x[k]), `${name}: ${k.replace(/_/g, ' ')} ${['none', 'not converged', 'converged'][x[k]]} → ${['none', 'not converged', 'converged'][y[k]]}`);
  }
  return { replace: !worse.length && better.length > 0, better, worse };
}

/** A survey page's record (tools/survey/compile.mjs) in the shape compareSystems reads. */
const pageRecord = (S) => ({ version: S.version, star: S.star, data: [1], residual: S.followup && S.followup.residual ? [{}] : [],
  planets: (S.planets || []).map((p) => ({ planet: p.name, joint: p.joint, system_fit: p.system_fit,
    // the flags of the timing (periodic among them) are readings of the same times, not work that can be lost
    timing: p.timing && p.timing.status === 'ok' ? { per: p.timing.ephemeris && p.timing.ephemeris.per } : null,
    missions: [{ timed: ((p.timing && p.timing.oc) || []).length, fit: p.fit, shallow: p.shallow }] })) });

/**
 * The page of a system: the site's own file (`site`, looked at by hand) or the batch's (`packed`)? The packed one when
 * its version is newer and nothing the site's page shows is lost. A stacked fit is no loss against a fit of single
 * windows when it converged, uses at least as many windows and the planet's transit times are still there. What only the
 * site's file has (the search of the whole light curve, the dynamics) is carried over and named in `carried`.
 * Returns { page, packed: boolean, worse: [reasons], carried: [names] }.
 */
export function choosePage(site, packed) {
  if (!packed) return { page: site, packed: false, worse: [], carried: [] };
  const a = pageRecord(site), b = pageRecord(packed), n = (p) => (p && p.fit && p.fit.windows) || 0;
  for (const y of b.planets) {
    const x = a.planets.find((p) => p.planet === y.planet), m = y.missions[0], o = x && x.missions[0];
    if (x && m.shallow && m.fit && m.fit.converged && n(m) >= n(o) && x.timing && y.timing && !(o.shallow && o.shallow.mode !== 'none')) m.shallow = null;
  }
  const { worse } = compareSystems(a, b);
  if (cmpVersion(packed.version, site.version) <= 0 || worse.length) return { page: site, packed: false, worse, carried: [] };
  const page = { ...packed }, carried = [];
  if (!page.search && site.search) { page.search = site.search; carried.push('search'); }
  if (site.followup && site.followup.dynamics && !(page.followup && page.followup.dynamics)) { page.followup = { ...page.followup, dynamics: site.followup.dynamics }; carried.push('dynamics'); }
  return { page, packed: true, worse: [], carried };
}
