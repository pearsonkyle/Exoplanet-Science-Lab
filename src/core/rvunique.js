// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Which velocities are the same observation published twice. Archives overlap: every HARPS spectrum is in ESO's
// catalogue, in the HARPS RVBank (re-reduced with SERVAL) and on DACE; the Keck/HIRES survey is in Butler et al. 2017,
// its correction by Tal-Or et al. 2019 and the California Legacy Survey; literature compilations repeat them again.
// A fit that takes one exposure twice counts its photons twice. Pure: no DOM, no fetch.
//
// Two velocities are one observation when they come from the same instrument (`family`) at the same moment. "The same
// moment" is measured, not assumed: archives stamp an exposure in different time scales (ESO's pipeline gives BJD in
// UTC, SERVAL in TDB: 67-69 s apart since 2009) and a few use the start rather than the middle of the exposure. So for
// each pair of sets the constant offset between their clocks is found first (the median of nearest-neighbour time
// differences within OFFSET_WINDOW, the cluster holding most of them), and exposures are then paired one to one
// within MATCH of that offset, closest first. One to one matters: HIRES exposures of bright stars come 64 s apart, so
// "anything within two minutes" would swallow a neighbour.
//
// The set of the better-ranked source (lower `rank`) keeps an exposure; the other set loses it. What is left of a set
// is its unique observations, which keep the zero point of the reduction they came from. A set whose instrument is not
// known (family '*', a literature table that does not say) is checked against the better sets of every instrument.

export const OFFSET_WINDOW = 300 / 86400;   // look this far for a pair when measuring the clock offset (days)
export const PEAK = 5 / 86400;              // nearest-neighbour differences this close to the median make a clear offset
export const MATCH = 10 / 86400;            // after the offset, exposures always pair within this (days)
export const MATCH_MAX = 600 / 86400;       // ... and isolated exposures within up to this (start vs middle of a long one)
export const SPACING = 0.4;                 // the window is at most this fraction of the gap to the nearest neighbour
export const NIGHT = 0.2;                   // a paper's velocity within this of an archive exposure is that night's data (days)

const lowerBound = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };
const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), n = s.length; return n % 2 ? s[n >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2]); };

/**
 * The clock offset of set b against set a, in days (b − a). Every difference between an exposure of b and one of a
 * within OFFSET_WINDOW is a candidate; candidates within PEAK of each other form a cluster, and the cluster holding the
 * most pairs wins (a tie: the smaller offset). All pairs, not only nearest neighbours: in a 64-s sequence offset by 67 s
 * the nearest neighbour is 3 s away, and only the count tells 67 from 3. { offset, n (pairs in the cluster), clear } —
 * `clear` when the cluster has at least 3 pairs and holds more than half of b's exposures that have any candidate;
 * otherwise offset 0 (the sets share no exposures, or too few to tell).
 */
export function clockOffset(ta, tb) {
  const sa = Float64Array.from(ta).sort(), d = []; let withAny = 0;
  for (const t of tb) {
    let any = false;
    for (let j = lowerBound(sa, t - OFFSET_WINDOW); j < sa.length && sa[j] <= t + OFFSET_WINDOW; j++) { d.push(t - sa[j]); any = true; }
    if (any) withAny++;
  }
  if (d.length < 3) return { offset: 0, n: d.length, clear: false };
  d.sort((x, y) => x - y);
  let best = null;
  for (let i = 0, j = 0; i < d.length; i++) {            // the window [d[i], d[i] + 2 PEAK] holding most differences
    while (j < d.length && d[j] <= d[i] + 2 * PEAK) j++;
    const n = j - i, c = median(d.slice(i, j));
    if (!best || n > best.n || (n === best.n && Math.abs(c) < Math.abs(best.offset))) best = { n, offset: c };
  }
  return best.n >= 3 && best.n * 2 > withAny ? { offset: best.offset, n: best.n, clear: true } : { offset: 0, n: best.n, clear: false };
}

/** For each time, the gap to its nearest neighbour in the same list (Infinity when alone). */
function gaps(t) {
  const idx = Array.from({ length: t.length }, (_, i) => i).sort((x, y) => t[x] - t[y]), g = new Float64Array(t.length).fill(Infinity);
  for (let k = 0; k < idx.length; k++) {
    if (k > 0) g[idx[k]] = Math.min(g[idx[k]], t[idx[k]] - t[idx[k - 1]]);
    if (k + 1 < idx.length) g[idx[k]] = Math.min(g[idx[k]], t[idx[k + 1]] - t[idx[k]]);
  }
  return g;
}

/**
 * Pair the exposures of b with those of a, one to one, closest first, after taking out the clock offset. The window
 * of a pair is SPACING × the smaller gap to a neighbour (in either list), clamped to [MATCH, MATCH_MAX]: 64-s HIRES
 * sequences pair within 25 s, an isolated 15-min M-dwarf exposure stamped at its start in one archive and at its
 * middle in another within 7.5 min. Returns { pairs: [[ib, ia], ...], offset, clear }.
 */
export function matchExposures(ta, tb, { tol = MATCH, tolMax = MATCH_MAX } = {}) {
  const { offset, clear } = clockOffset(ta, tb);
  const ia = Array.from({ length: ta.length }, (_, i) => i).sort((x, y) => ta[x] - ta[y]), sa = Float64Array.from(ia, (i) => ta[i]);
  const ga = gaps(ta), gb = gaps(tb), cand = [];
  for (let k = 0; k < tb.length; k++) {
    const t = tb[k] - offset;
    for (let j = lowerBound(sa, t - tolMax); j < sa.length && sa[j] <= t + tolMax; j++) {
      const w = Math.min(tolMax, Math.max(tol, SPACING * Math.min(ga[ia[j]], gb[k]))), d = Math.abs(sa[j] - t);
      if (d <= w) cand.push([d / w, k, ia[j]]);
    }
  }
  cand.sort((x, y) => x[0] - y[0]);
  const usedA = new Set(), usedB = new Set(), pairs = [];
  for (const [, k, j] of cand) { if (usedA.has(j) || usedB.has(k)) continue; usedA.add(j); usedB.add(k); pairs.push([k, j]); }
  return { pairs, offset, clear };
}

/**
 * The points of b on a night a holds: within NIGHT of an exposure of a, after the clock offset; many to one. For the
 * velocities of papers, which bin a night's exposures, give the time of the first, or a geocentric "JD" (up to ±8 min
 * off): none of those pairs one to one with the archive's exposures, but all are the archive's photons.
 */
export function matchNights(ta, tb, { night = NIGHT } = {}) {
  const { offset, clear } = clockOffset(ta, tb), sa = Float64Array.from(ta).sort(), pairs = [];
  for (let k = 0; k < tb.length; k++) {
    const t = tb[k] - offset, j = lowerBound(sa, t - night);
    if (j < sa.length && sa[j] <= t + night) pairs.push([k, j]);
  }
  return { pairs, offset, clear };
}

/**
 * Mark the repeated observations among sets. `sets`: [{ key, family, rank, source, t, rejectedT?, loose? }] (t absolute
 * days; rejectedT: times of exposures the reduction threw out; loose: a paper's table, matched by night, matchNights). Sets of the
 * same family are taken best rank first (ties: more points first); each set's exposures that pair with an exposure of
 * an earlier set of another source are marked repeated. Returns a Map key -> { dup: Uint8Array (1 = repeated), nDup,
 * nUnique, dupOf: { key: count }, offsets: { key: seconds } } (offsets: the measured clock offsets, b − a, for pairs
 * that share exposures).
 */
export function markRepeats(sets) {
  const out = new Map(), byFam = new Map();
  for (const s of sets) { out.set(s.key, { dup: new Uint8Array(s.t.length), nDup: 0, nUnique: s.t.length, dupOf: {}, offsets: {} }); if (!byFam.has(s.family)) byFam.set(s.family, []); byFam.get(s.family).push(s); }
  for (const fam of byFam.values()) {
    fam.sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9) || b.t.length - a.t.length);
    for (let i = 1; i < fam.length; i++) {
      const b = fam[i], ob = out.get(b.key);
      for (let j = 0; j < i; j++) {
        const a = fam[j]; if (a.source === b.source) continue;   // one source's eras do not overlap in time
        // a's rejected exposures count as a's: another archive's copy of an exposure a reduction threw out stays out
        const ta = a.rejectedT && a.rejectedT.length ? Float64Array.from([...a.t, ...a.rejectedT]) : a.t;
        const m = b.loose ? matchNights(ta, b.t) : matchExposures(ta, b.t);
        if (!m.pairs.length) continue;
        let n = 0; for (const [k] of m.pairs) if (!ob.dup[k]) { ob.dup[k] = 1; n++; }
        if (n) { ob.dupOf[a.key] = n; ob.offsets[a.key] = Math.round(m.offset * 86400 * 10) / 10; }
      }
      ob.nDup = ob.dup.reduce((x, y) => x + y, 0); ob.nUnique = b.t.length - ob.nDup;
    }
  }
  // sets of unknown instrument (family '*': literature tables that do not say) are checked against every better set
  const any = byFam.get('*') || [], order = (a, b) => (a.rank ?? 9) - (b.rank ?? 9) || b.t.length - a.t.length;
  for (const b of any) {
    const ob = out.get(b.key);
    for (const a of sets) {
      if (a === b || a.source === b.source || order(a, b) >= 0 || (a.family === '*' && any.indexOf(a) > any.indexOf(b))) continue;
      const ta = a.rejectedT && a.rejectedT.length ? Float64Array.from([...a.t, ...a.rejectedT]) : a.t;
      const m = matchExposures(ta, b.t);
      let n = 0; for (const [k] of m.pairs) if (!ob.dup[k]) { ob.dup[k] = 1; n++; }
      if (n) { ob.dupOf[a.key] = (ob.dupOf[a.key] || 0) + n; ob.offsets[a.key] = Math.round(m.offset * 86400 * 10) / 10; }
    }
    ob.nDup = ob.dup.reduce((x, y) => x + y, 0); ob.nUnique = b.t.length - ob.nDup;
  }
  return out;
}

/** The points of a set whose mask entry is 0: { t, v, e } as Float64Arrays. */
export function keepUnmarked({ t, v, e }, dup) {
  const idx = []; for (let i = 0; i < t.length; i++) if (!dup || !dup[i]) idx.push(i);
  return { t: Float64Array.from(idx, (i) => t[i]), v: Float64Array.from(idx, (i) => v[i]), e: Float64Array.from(idx, (i) => e[i]) };
}
