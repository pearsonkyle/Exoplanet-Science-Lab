// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Keplerian orbit geometry for transit modelling.
//
// Frame (same physical convention as pylightcurve.planet_orbit, relabelled):
//   X, Y  : plane of the sky, in units of the stellar radius
//   Z     : toward the observer. Z > 0 means the planet is in front of the star.
// Mid-transit (inferior conjunction) is where  omega + nu = pi/2.

const TWO_PI = 2 * Math.PI;
const DEG = Math.PI / 180;

/**
 * Solve Kepler's equation  E - e sin E = M  for the eccentric anomaly.
 *
 * pylightcurve iterates plain Newton from E0 = M to |dE| < 1e-7 on the whole
 * array. That start is poor for e > ~0.8 (HD 80606 b, e = 0.93) and the loose
 * tolerance leaves ~1e-7 rad of phase error. Here: Danby's starter and a
 * quartic (Halley+1) update, iterated to machine precision. Converges in
 * 2-4 iterations for every e < 1.
 */
export function solveKepler(M, e) {
  // reduce to [-pi, pi]
  M = M - TWO_PI * Math.floor((M + Math.PI) / TWO_PI);
  if (e === 0) return M;
  const s = Math.sin(M);
  let E = M + 0.85 * e * (s < 0 ? -1 : 1);
  for (let it = 0; it < 30; it++) {
    const sE = Math.sin(E), cE = Math.cos(E);
    const f = E - e * sE - M;
    const f1 = 1 - e * cE;
    const f2 = e * sE;
    const f3 = e * cE;
    const d1 = -f / f1;
    const d2 = -f / (f1 + 0.5 * d1 * f2);
    const d3 = -f / (f1 + 0.5 * d2 * f2 + d2 * d2 * f3 / 6);
    E += d3;
    if (Math.abs(d3) < 1e-15 * Math.max(1, Math.abs(E))) break;
  }
  return E;
}

/** True anomaly from eccentric anomaly (atan2 form, safe near E = pi). */
export function trueAnomaly(E, e) {
  return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
}

/** Mean anomaly at inferior conjunction (mid-transit) for given e, omega [rad]. */
export function meanAnomalyAtTransit(e, omega) {
  if (e === 0) return Math.PI / 2 - omega;
  const nu = Math.PI / 2 - omega;
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  return E - e * Math.sin(E);
}

/**
 * Precompute everything that does not depend on time.
 * p: { per, tmid, ars, inc (deg), ecc, omega (deg) }
 */
export function orbitElements(p) {
  const e = Math.min(Math.max(p.ecc || 0, 0), 0.999);
  const w = (p.omega || 0) * DEG;
  const inc = p.inc * DEG;
  const M0 = meanAnomalyAtTransit(e, w);
  return {
    per: p.per, tmid: p.tmid, ars: p.ars, e, w, inc,
    sinI: Math.sin(inc), cosI: Math.cos(inc),
    M0, n: TWO_PI / p.per,
    tperi: p.tmid - (M0 / TWO_PI) * p.per,
  };
}

/** Position at time t. Writes [X, Y, Z] (stellar radii) into out. */
export function orbitPosition(el, t, out) {
  let u; // omega + nu
  let r;
  if (el.e === 0) {
    u = Math.PI / 2 + el.n * (t - el.tmid);
    r = el.ars;
  } else {
    const M = el.M0 + el.n * (t - el.tmid);
    const E = solveKepler(M, el.e);
    const nu = trueAnomaly(E, el.e);
    u = el.w + nu;
    r = el.ars * (1 - el.e * Math.cos(E));
  }
  const cu = Math.cos(u), su = Math.sin(u);
  out[0] = -r * cu;
  out[1] = -r * su * el.cosI;
  out[2] = r * su * el.sinI;
  return out;
}

/** Sample the full orbit as n points (for drawing). Returns Float32Array(3n). */
export function orbitPath(el, n = 512) {
  const out = new Float32Array(3 * n);
  const v = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    // uniform in eccentric anomaly gives even spacing along the ellipse
    const E = (TWO_PI * i) / n;
    const nu = trueAnomaly(E, el.e);
    const r = el.ars * (1 - el.e * Math.cos(E));
    const u = el.w + nu;
    v[0] = -r * Math.cos(u);
    v[1] = -r * Math.sin(u) * el.cosI;
    v[2] = r * Math.sin(u) * el.sinI;
    out.set(v, 3 * i);
  }
  return out;
}

/** Derived transit quantities (Winn 2010, eqs. 7, 14-16). Durations in days. */
export function derived(p) {
  const e = p.ecc || 0, w = (p.omega || 0) * DEG, inc = p.inc * DEG;
  const k = p.rprs;
  const rho = (1 - e * e) / (1 + e * Math.sin(w)); // r/a at conjunction
  const b = p.ars * Math.cos(inc) * rho;
  const fac = (p.per / Math.PI) * Math.sqrt(1 - e * e) / (1 + e * Math.sin(w));
  const arg = (x) => {
    const v = (Math.sqrt(Math.max((1 + x) ** 2 - b * b, 0)) / p.ars) / Math.sin(inc);
    return Math.asin(Math.min(1, v));
  };
  const t14 = b < 1 + k ? fac * arg(k) : 0;
  const t23 = b < 1 - k ? fac * arg(-k) : 0;
  // mean stellar density from a/Rs and P (circular-equivalent), g/cm^3
  const G = 6.6743e-8, day = 86400;
  const rhoStar = (3 * Math.PI * p.ars ** 3) / (G * (p.per * day) ** 2);
  return { b, t14, t23, depth: k * k, rhoStar, grazing: b > 1 - k && b < 1 + k, transits: b < 1 + k };
}

// ---- event times and durations ------------------------------------------------

/** Projected star-planet separation (stellar radii) and whether the planet is in front. */
export function separation(el, t, tmp = [0, 0, 0]) {
  orbitPosition(el, t, tmp);
  return { d: Math.hypot(tmp[0], tmp[1]), front: tmp[2] > 0 };
}

/**
 * Contact-to-contact duration of an occultation centred near tc, found
 * numerically from the orbit (bisection on separation = limit). Exact for any
 * eccentricity, unlike the closed-form approximations. Returns 0 if the discs
 * never reach `limit` at tc.
 */
export function contactDuration(el, limit, tc) {
  const tmp = [0, 0, 0];
  const sep = (t) => { orbitPosition(el, t, tmp); return Math.hypot(tmp[0], tmp[1]); };
  if (!(sep(tc) < limit)) return 0;
  const edge = (dir) => {
    let h = el.per * 1e-5, a = tc, b = tc + dir * h;
    while (sep(b) < limit) { a = b; h *= 2; b = tc + dir * h; if (h > el.per / 2) return dir * el.per / 2; }
    for (let i = 0; i < 60; i++) { const m = 0.5 * (a + b); if (sep(m) < limit) a = m; else b = m; }
    return 0.5 * (a + b) - tc;
  };
  return edge(1) - edge(-1);
}

/** Time of superior conjunction (mid-eclipse) nearest to tmid, from precomputed elements. */
export function eclipseTime(el) {
  const nuE = -Math.PI / 2 - el.w;
  const Ee = 2 * Math.atan2(Math.sqrt(1 - el.e) * Math.sin(nuE / 2), Math.sqrt(1 + el.e) * Math.cos(nuE / 2));
  const t = el.tmid + (Ee - el.e * Math.sin(Ee) - el.M0) / el.n;
  return t - el.per * Math.round((t - el.tmid) / el.per);
}

/**
 * Time of periastron (the passage preceding this transit) and of superior conjunction (the mid-eclipse nearest to
 * this transit, except that an eclipse more than 0.4 P away is taken after it, so a near-circular orbit gives
 * tmid + P/2 rather than flipping between tmid - P/2 and tmid + P/2), plus exact transit and eclipse durations.
 * Either epoch repeats every period: summarise posterior draws of them with derive.js summarizeEpoch, which does
 * not split a posterior that straddles the branch (periastron near the transit, omega near 90 deg).
 */
export function eventTimes(p) {
  const el = orbitElements(p), k = Math.abs(p.rprs);
  const pick = (t) => { const d = t - el.tmid - el.per * Math.round((t - el.tmid) / el.per); return el.tmid + (Math.abs(d) > 0.4 * el.per ? ((d % el.per) + el.per) % el.per : d); };
  let tperi = el.tmid - el.M0 / el.n;
  if (tperi > el.tmid) tperi -= el.per;                 // the periastron passage preceding this transit
  const nuE = -Math.PI / 2 - el.w;
  const Ee = 2 * Math.atan2(Math.sqrt(1 - el.e) * Math.sin(nuE / 2), Math.sqrt(1 + el.e) * Math.cos(nuE / 2));
  const tecl = pick(el.tmid + (Ee - el.e * Math.sin(Ee) - el.M0) / el.n);
  return {
    tperi, tecl,
    t14: contactDuration(el, 1 + k, el.tmid), t23: contactDuration(el, 1 - k, el.tmid),
    e14: contactDuration(el, 1 + k, tecl), e23: contactDuration(el, 1 - k, tecl),
  };
}

// ---- named points on the orbit ------------------------------------------------

/**
 * True anomaly [rad] of a named orbit event, from precomputed elements:
 *   'transit'    mid-transit, inferior conjunction      omega + nu = +pi/2
 *   'eclipse'    mid-eclipse, superior conjunction      omega + nu = -pi/2
 *   'periastron' nu = 0            'apastron' nu = pi
 *   'ascending'  omega + nu = 0: the node at which the planet crosses the plane of
 *                the sky coming toward the observer (Z = 0, dZ/dt > 0, X = -r), a
 *                quarter of an orbit before mid-transit when e = 0. The star is then
 *                receding fastest, so a circular orbit has its radial-velocity maximum here.
 * Returns NaN for an unknown kind.
 */
export function eventAnomaly(el, kind) {
  switch (kind) {
    case 'transit': return Math.PI / 2 - el.w;
    case 'eclipse': return -Math.PI / 2 - el.w;
    case 'periastron': return 0;
    case 'apastron': return Math.PI;
    case 'ascending': return -el.w;
    default: return NaN;
  }
}

/** Position [X, Y, Z] (stellar radii) of a named orbit event; see eventAnomaly. Writes into out. */
export function eventPosition(el, kind, out = [0, 0, 0]) {
  const nu = eventAnomaly(el, kind);
  const r = (el.ars * (1 - el.e * el.e)) / (1 + el.e * Math.cos(nu)), u = el.w + nu;
  out[0] = -r * Math.cos(u);
  out[1] = -r * Math.sin(u) * el.cosI;
  out[2] = r * Math.sin(u) * el.sinI;
  return out;
}

/** Time of a named orbit event, the occurrence nearest to tmid (within half a period); see eventAnomaly. */
export function eventTime(el, kind) {
  const nu = eventAnomaly(el, kind);
  const E = 2 * Math.atan2(Math.sqrt(1 - el.e) * Math.sin(nu / 2), Math.sqrt(1 + el.e) * Math.cos(nu / 2));
  const t = el.tmid + (E - el.e * Math.sin(E) - el.M0) / el.n;
  return t - el.per * Math.round((t - el.tmid) / el.per);
}

/** Where t is on an orbit, as the 3D view's clock shows it: the time from the nearest mid-transit and the phase (−0.5 to 0.5). */
export function phaseClock(t, tmid, per) {
  const dth = (t - tmid - per * Math.round((t - tmid) / per)) * 24, ph = ((((t - tmid) / per) % 1) + 1.5) % 1 - 0.5;
  return `${dth >= 0 ? '+' : '−'}${Math.abs(dth) < 100 ? Math.abs(dth).toFixed(2) + ' h' : (Math.abs(dth) / 24).toFixed(2) + ' d'}  ·  phase ${ph.toFixed(4)}`;
}
