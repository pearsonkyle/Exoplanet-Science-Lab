// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Every transit of a planet as rows of one picture: a row per transit, all missions in order of time, the flux in bins
// of the time from mid-transit (the survey page's "Every transit"). Nothing is fitted but each row's own straight
// baseline outside the transit. No DOM, no network.

const fin = Number.isFinite, med = (a) => { const s = a.filter(fin).sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[n >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2])) : NaN; };
/** Times in the products' windows are BJD_TDB − 2457000. */
const BASE = 2457000;

/** Least squares line through (x, y) with weights w: [level at 0, slope]; a constant when the points do not hold a slope. */
function line(x, y, w, slope) {
  let a = 0, b = 0, c = 0, u = 0, v = 0; for (let i = 0; i < x.length; i++) { a += w[i]; b += w[i] * x[i]; c += w[i] * x[i] * x[i]; u += w[i] * y[i]; v += w[i] * x[i] * y[i]; }
  const d = a * c - b * b; return slope && d > 1e-12 * a * c ? [(u * c - v * b) / d, (a * v - b * u) / d] : [u / a, 0];
}

/**
 * parts: [{ mission, line: { t0 (BJD_TDB), per (d) }, windows: [{ epoch, sector, t (BJD_TDB − 2457000), f, e }],
 *   times: [{ epoch, sector, bjd_tdb, bad: [] }], shifts: Map(epoch → days) | null, expect: { t0, per } | null, depth_ppm }]
 *   (a survey product with the line its times are counted on; shifts: where the transits are when no time of its own is kept;
 *   expect: the ephemeris the mission's windows were cut on, where a transit is looked for that has no timed one near it)
 * t14_h: the transit's duration. columns: bins across a row. maxRows: rows per mission.
 * A mission with more transits than rows, or whose bins are noisier than half the depth, has neighbouring transits
 * averaged, `per_row` to a row (never to fewer than `minRows` rows).
 * Returns null without data, else { half_hours, columns, align, depth_ppm, per_row: { mission: k }, transits: { mission: n },
 *   rows: [{ m, s, e, t, n, oc, noise, f: [ppm or null] }] }: m mission, s sector (quarter, campaign), e orbit number on
 * the line, t mid-time (BJD_TDB − 2457000, on the line), n transits in the row, oc measured O − C in minutes (null when
 * the transit has no time of its own, or several share the row), noise ppm per bin, f flux − 1.
 * align 'line': the columns are hours from the linear ephemeris, so timing variations show as a shift of the dark band.
 * align 'measured': they are larger than the window; each row is centred on its own time (or its neighbours', interpolated).
 * apart: 'measured' only because a mission without timed transits was cut on an ephemeris far from the line.
 */
export function transitMap(parts, { t14_h, columns = 48, maxRows = 800, minRows = 12 } = {}) {
  const T14 = t14_h / 24, all = [];
  for (const p of parts) {
    if (!p || !p.line || !(p.line.per > 0) || !(p.windows || []).length) continue;
    const t0 = p.line.t0 - BASE, per = p.line.per, tm = new Map((p.times || []).map((r) => [`${r.epoch}|${r.sector}`, r]));
    for (const w of p.windows) {
      const n = w.t.length; if (n < 3) continue; const r = tm.get(`${w.epoch}|${w.sector}`), good = r && fin(r.bjd_tdb) && !(r.bad || []).length, sh = p.shifts && p.shifts.get(w.epoch);
      const at = good ? r.bjd_tdb - BASE : null, E = Math.round(((at ?? 0.5 * (w.t[0] + w.t[n - 1])) - t0) / per), tl = t0 + E * per;
      all.push({ p, w, E, tl, oc: good ? at - tl : null, known: good || fin(sh), off: good ? at - tl : fin(sh) ? sh : null, len: w.t[n - 1] - w.t[0] });
    }
  }
  if (!all.length) return null;
  all.sort((a, b) => a.tl - b.tl);
  // where a transit without a time of its own is expected: between its timed neighbours in the same mission; past the
  // last of them the same offset; in a mission with none timed, where its own ephemeris put the window
  const timed = new Map(parts.map((p) => [p, all.filter((a) => a.p === p && a.oc != null)])), ends = [];
  for (const a of all) if (a.off == null) {
    const B = timed.get(a.p), lo = B.filter((b) => b.tl <= a.tl).pop() || null, hi = B.find((b) => b.tl > a.tl) || null, x = a.p.expect;
    if (lo && hi) a.off = lo.oc + ((hi.oc - lo.oc) * (a.tl - lo.tl)) / (hi.tl - lo.tl);
    else if (lo || hi) { a.off = (lo || hi).oc; ends.push([a, lo ? B.slice(-4) : B.slice(0, 4)]); }
    else { const c = 0.5 * (a.w.t[0] + a.w.t[a.w.t.length - 1]), t0 = x && x.per > 0 ? x.t0 - BASE : NaN; a.off = (fin(t0) ? t0 + Math.round((c - t0) / x.per) * x.per : c) - a.tl; }
  }
  const full = 0.5 * med(all.map((a) => a.len)), far = Math.max(...all.map((a) => Math.abs(a.off))), align = far > 0.35 * full ? 'measured' : 'line';
  // why the rows are not on the line: the measured times leave it, or only a mission without timed transits was looked for off it
  const apart = align === 'measured' && !all.some((a) => a.known && Math.abs(a.off) > 0.35 * full);
  // variations larger than the window: the trend of the last timed transits goes on for up to five orbits past them
  if (align === 'measured') for (const [a, B] of ends) if (B.length >= 2) { const near = a.tl > B[0].tl ? B[B.length - 1] : B[0], gap = a.E - near.E; if (Math.abs(gap) > 5) continue; const [c0, c1] = line(B.map((b) => b.E - near.E), B.map((b) => b.oc - near.oc), B.map(() => 1), true); a.off = near.oc + c0 + c1 * gap; }
  // an expected time outside the window's own data is no use: its middle
  for (const a of all) if (a.oc == null) { const t = a.w.t, n = t.length; if (a.tl + a.off < t[0] || a.tl + a.off > t[n - 1]) a.off = 0.5 * (t[0] + t[n - 1]) - a.tl; }
  // two durations to each side of the transit, wherever the timing variations put it; never beyond the windows
  const half = Math.min(full, Math.max(2.5 * T14, 1.5 / 24) + (align === 'line' ? far : 0)), dx = (2 * half) / columns;
  const depth = med(parts.filter((p) => p && p.depth_ppm > 0).map((p) => p.depth_ppm));
  for (const a of all) {
    const { t, f, e } = a.w, tc = a.tl + a.off, zero = align === 'line' ? a.tl : tc, X = [], Y = [], W = []; let before = 0, after = 0;
    for (let i = 0; i < t.length; i++) { const d = t[i] - tc; if (!fin(f[i]) || Math.abs(d) < 0.6 * T14 || Math.abs(t[i] - zero) > 1.3 * half) continue; X.push(d); Y.push(f[i]); W.push(e && e[i] > 0 ? 1 / (e[i] * e[i]) : 1); if (d < 0) before++; else after++; }
    const [c0, c1] = X.length >= 3 ? line(X, Y, W, before >= 3 && after >= 3) : [med(Array.from(f)), 0];
    const s = new Float64Array(columns), q = new Float64Array(columns), b = [];
    for (let i = 0; i < t.length; i++) { const k = Math.floor((t[i] - zero + half) / dx), base = c0 + c1 * (t[i] - tc); if (k < 0 || k >= columns || !fin(f[i]) || !(base > 0)) continue; const v = e && e[i] > 0 ? 1 / (e[i] * e[i]) : 1; s[k] += v * (f[i] / base - 1); q[k] += v; }
    for (let k = 0; k < columns; k++) if (q[k] > 0 && Math.abs(-half + (k + 0.5) * dx + zero - tc) > 0.6 * T14) b.push(1e6 * s[k] / q[k]);
    a.s = s; a.q = q; a.noise = b.length >= 3 ? 1.4826 * med(b.map((v) => Math.abs(v - med(b)))) : NaN;
  }
  const rows = [], per_row = {}, transits = {};
  for (const m of new Set(all.map((a) => a.p.mission))) {
    const A = all.filter((a) => a.p.mission === m), sg = med(A.map((a) => a.noise)), N = A.length;
    const k = Math.max(1, Math.ceil(N / maxRows), Math.min(Math.floor(N / minRows), depth > 0 && fin(sg) ? Math.ceil((sg / (0.5 * depth)) ** 2) : 1));
    per_row[m] = k; transits[m] = N;
    for (let i = 0; i < N; i += k) {
      const G = A.slice(i, i + k), S = new Float64Array(columns), Q = new Float64Array(columns); for (const a of G) for (let j = 0; j < columns; j++) { S[j] += a.s[j]; Q[j] += a.q[j]; }
      const one = G.length === 1 ? G[0] : null, mid = G[G.length >> 1];
      if (!Q.some((v) => v > 0)) continue;   // a gap in the data where the row would be
      rows.push({ m, s: mid.w.sector ?? null, e: mid.E, t: +mid.tl.toFixed(5), n: G.length, oc: one && one.oc != null ? +(one.oc * 1440).toFixed(2) : null, noise: fin(sg) ? Math.round(sg / Math.sqrt(G.length)) : null, f: Array.from(S, (v, j) => (Q[j] > 0 ? Math.round((1e6 * v) / Q[j]) : null)) });
    }
  }
  rows.sort((a, b) => a.t - b.t);
  return { half_hours: +(half * 24).toFixed(4), columns, align, ...(apart ? { apart } : {}), depth_ppm: fin(depth) ? Math.round(depth) : null, per_row, transits, rows };
}
