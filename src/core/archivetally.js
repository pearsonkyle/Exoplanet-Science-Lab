// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What the public archives hold for each planet and its star: the tally the Search page, the MCP server and Python
// show next to the catalogues (public/archive/tally.json, built monthly by tools/archive/build_tally.mjs).
//
// Kinds counted so far:
//   rv       radial velocities of the host, per archive (VizieR, ESO, and the site's own copies)
//   spectra  published transmission and emission spectra of the planet (NASA Exoplanet Archive, `spectra` table)
//   times    published mid-transit times of the planet (public/timing/, src/core/timesources.js), each transit once
// A count is what an archive lists, not what a fit would use: the same exposure is in several archives (HIRES in
// Butler 2017, Tal-Or 2019 and the CLS; every HARPS spectrum in the RVBank, ESO's catalogue and DACE). rvDistinct()
// gives a lower bound on the distinct exposures (the largest archive of each instrument); the Analyze page's search
// counts them exactly.
//
// Pure: no DOM, no network. matchHosts() is what the builder uses to put archive stars on catalogue hosts.

export const TALLY_FORMAT = 'esl-archive-tally';
export const TALLY_VERSION = 1;

const DEG = Math.PI / 180;
/** Arcseconds between two positions (degrees). */
export function angSep(ra1, de1, ra2, de2) {
  const s = Math.sin(((de2 - de1) * DEG) / 2) ** 2 + Math.cos(de1 * DEG) * Math.cos(de2 * DEG) * Math.sin(((ra2 - ra1) * DEG) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(s)))) / DEG * 3600;
}
/** A position moved by its proper motion (mas/yr) over dt years. */
export function movedBy(ra, dec, pmra, pmdec, dt) {
  const c = Math.max(Math.cos(dec * DEG), 1e-6);
  return { ra: (((ra + (pmra * dt) / 3.6e6 / c) % 360) + 360) % 360, dec: dec + (pmdec * dt) / 3.6e6 };
}

export const TRACK_YEARS = [1990, 2030];
/**
 * Put archive stars on catalogue hosts. hosts: [{ name, ra, dec, pmra?, pmdec?, epoch (default 2016) }];
 * stars: [{ ra, dec, ... }]. A star belongs to the host whose track (its position moved by the proper motion over
 * TRACK_YEARS, as the Analyze page's search follows it) passes nearest, within `radius` arcseconds: archives label
 * positions "J2000" that are often of another epoch (Gaia's). A host takes every star within reach (an archive may
 * list one star under two names). Returns Map hostIndex -> [{ star, sep }].
 */
export function matchHosts(hosts, stars, { radius = 10 } = {}) {
  const CELL = 0.25, key = (ra, dec) => `${Math.floor(dec / CELL)}:${Math.floor(ra / CELL)}`, grid = new Map();
  // (0, 0) is how several tables write a missing position (exoplanet.eu's "Sun", the host of its interstellar objects)
  const placed = (x) => Number.isFinite(x.ra) && Number.isFinite(x.dec) && !(x.ra === 0 && x.dec === 0);
  hosts.forEach((h, i) => { if (!placed(h)) return; const k = key(h.ra, h.dec); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
  const out = new Map();
  for (const st of stars) {
    if (!placed(st)) continue;
    const di = Math.floor(st.dec / CELL), rw = Math.ceil(1 / Math.max(Math.cos(Math.min(89, Math.abs(st.dec)) * DEG), 0.02));
    let best = null;
    for (let a = -1; a <= 1; a++) for (let b = -rw; b <= rw; b++) {
      const cell = grid.get(`${di + a}:${(((Math.floor(st.ra / CELL) + b) % 1440) + 1440) % 1440}`); if (!cell) continue;
      for (const i of cell) {
        const h = hosts[i], pm = Number.isFinite(h.pmra) && Number.isFinite(h.pmdec);
        let sep = angSep(st.ra, st.dec, h.ra, h.dec);
        if (pm) for (let y = TRACK_YEARS[0]; y <= TRACK_YEARS[1]; y++) { const p = movedBy(h.ra, h.dec, h.pmra, h.pmdec, y - (h.epoch ?? 2016)); sep = Math.min(sep, angSep(st.ra, st.dec, p.ra, p.dec)); }
        if (sep <= radius && (!best || sep < best.sep)) best = { i, sep };
      }
    }
    if (best) { if (!out.has(best.i)) out.set(best.i, []); out.get(best.i).push({ star: st, sep: best.sep }); }
  }
  return out;
}

/** Host and planet names compared without case, spaces, dashes, underscores, dots or apostrophes ("GJ 436" = "gj436"). */
/**
 * A star in the Exoplanet Encyclopaedia's table (public/catalog-eu/planets.json: { columns, rows }), by a planet's
 * name, the star's name or one of its other names ("55 Cnc A", "55 Cnc Ab", "rho1 Cnc", "HD 9578 A"): { star, ra, dec
 * (degrees, J2000; the table has no proper motions), planets: [names], aliases } or null. For stars the NASA archive's
 * snapshot does not hold, or holds under another name: the tally counts them, so the archive search must find them.
 */
export function encyclopaediaStar(eu, name) {
  if (!eu || !eu.columns || !name) return null;
  const c = (n) => eu.columns.findIndex((x) => (Array.isArray(x) ? x[0] : x) === n), [iN, iS, iR, iD, iA] = ['name', 'star_name', 'ra', 'dec', 'star_alternate_names'].map(c);
  const want = nameKey(name), wantHost = nameKey(String(name).replace(/\s*[A-C]?\s*[b-z]$/, ''));
  const alts = (r) => String(r[iA] || '').split(',').map((x) => x.trim()).filter((x) => x && x !== 'null');
  // a planet's own name first, then the star's names (and the planet's host part: "55 Cnc Ab" is star "55 Cnc A")
  let hit = eu.rows.find((r) => nameKey(r[iN]) === want);
  if (!hit) hit = eu.rows.find((r) => [r[iS], ...alts(r)].some((n) => { const k = nameKey(n); return k === want || k === wantHost || k === nameKey(String(name).replace(/\s*[b-z]$/, '')); }));
  if (!hit || !Number.isFinite(Number(hit[iR])) || !Number.isFinite(Number(hit[iD])) || hit[iR] === null) return null;
  const star = hit[iS];
  return { star, ra: Number(hit[iR]), dec: Number(hit[iD]), planets: eu.rows.filter((r) => r[iS] === star).map((r) => r[iN]), aliases: alts(hit) };
}

export const nameKey = (s) => String(s || '').toLowerCase().replace(/[\s\-_.']/g, '');

/**
 * Read a tally file: { built, sources, rvOf(host) -> { [sourceId]: { n, first, last, star, d? } } | null,
 * spectraOf(planet) -> { transmission, emission, other, points, instruments, papers } | null, timesOf(planet) -> { unique
 * (transits with an individual time, each once), listed, by: { catalogue: n }, first, last, tess, kepler, literature,
 * papers (reference epochs of papers on transits with no other time) } | null, hosts, planets }.
 */
export function readTally(t) {
  if (!t || t.format !== TALLY_FORMAT) throw new Error('not an archive tally file');
  const src = t.sources.map((s) => s.id), H = new Map(), P = new Map();
  for (const [name, rv] of t.hosts) H.set(nameKey(name), { name, rv: Object.fromEntries(rv.map(([k, n, first, last, star, d]) => [src[k], { n, first, last, star, ...(Number.isFinite(d) ? { d } : {}) }])) });
  for (const [name, host, sp, tt] of t.planets) P.set(nameKey(name), { name, host, spectra: sp ? { transmission: sp[0], emission: sp[1], other: sp[2], points: sp[3], instruments: sp[4], papers: sp[5] } : null,
    times: tt ? { unique: tt[0], listed: tt[1], by: Object.fromEntries(tt[2].map(([k, n]) => [src[k].replace(/^times:/, ''), n])), first: tt[3], last: tt[4],
      ...(tt[5] ? { tess: tt[5][0], kepler: tt[5][1], literature: tt[5][2], papers: tt[5][3] } : {}) } : null });
  const planetOf = (n) => P.get(nameKey(n)) || null;
  return {
    built: t.built, sources: t.sources, about: t.about,
    rvOf: (host) => (H.get(nameKey(host)) || {}).rv || null,
    spectraOf: (planet) => (planetOf(planet) || {}).spectra || null,
    timesOf: (planet) => (planetOf(planet) || {}).times || null,
    hostOf: (planet) => (planetOf(planet) || {}).host || null,
    hosts: () => [...H.values()], planets: () => [...P.values()],
  };
}

/**
 * Radial velocities of a host summed up: { archives, listed (every archive's count added), distinct (at least: the
 * largest archive of each instrument family, plus the mixed archives), span_days }. families: sourceId -> family
 * ('*' for archives of several instruments, counted in full).
 */
export function rvSummary(rv, families) {
  if (!rv) return { archives: 0, listed: 0, distinct: 0, span_days: 0 };
  const byFam = new Map(); let listed = 0, mixed = 0, t0 = Infinity, t1 = -Infinity;
  for (const [id, r] of Object.entries(rv)) {
    // d: the distinct velocities of an archive that lists the same exposures in several sets (DACE: a pipeline and the
    // papers), when the tally knows them; otherwise all it lists
    listed += r.n; const f = families[id] || id, d = Number.isFinite(r.d) ? r.d : r.n;
    if (f === '*') mixed = Math.max(mixed, d); else byFam.set(f, Math.max(byFam.get(f) || 0, d));
    if (Number.isFinite(r.first)) t0 = Math.min(t0, r.first); if (Number.isFinite(r.last)) t1 = Math.max(t1, r.last);
  }
  const fam = [...byFam.values()].reduce((a, b) => a + b, 0);
  return { archives: Object.keys(rv).length, listed, distinct: Math.max(fam, mixed), span_days: t1 > t0 ? t1 - t0 : 0 };
}

/**
 * One row per catalogue planet from a tally file (the raw JSON): { planet, host, rv_distinct, rv_listed, rv_archives,
 * rv_span_days, rv: { sourceId: n }, spectra (all kinds), transmission, emission, spectra_points, spectra_papers, instruments, transit_times (each
 * transit with an individual time once), transit_times_tess, transit_times_kepler, transit_times_literature (its split),
 * transit_epochs_papers (papers' reference epochs on transits with no other time), transit_times_listed,
 * transit_times_by, transit_times_span_days }. Filters:
 * names (planets or hosts, any spelling of spacing and case), minRV (distinct velocities), minSpectra (spectra of
 * every kind), minTimes (unique mid-transit times); sorted by distinct velocities, then spectra. For scripts and the MCP server.
 */
export function tallyTable(raw, { names = null, minRV = 0, minSpectra = 0, minTimes = 0, limit = Infinity } = {}) {
  const t = readTally(raw), fam = Object.fromEntries(raw.sources.map((s) => [s.id, s.family]));
  const want = names && names.length ? new Set([].concat(names).map(nameKey)) : null;
  const rows = [];
  for (const p of t.planets()) {
    if (want && !want.has(nameKey(p.name)) && !want.has(nameKey(p.host))) continue;
    const rv = p.host ? t.rvOf(p.host) : null, s = rvSummary(rv, fam), sp = p.spectra;
    const nsp = sp ? sp.transmission + sp.emission + sp.other : 0;
    const tt = p.times;
    if (s.distinct < minRV || nsp < minSpectra || (tt ? tt.unique : 0) < minTimes) continue;
    rows.push({ planet: p.name, host: p.host, rv_distinct: s.distinct, rv_listed: s.listed, rv_archives: s.archives, rv_span_days: Math.round(s.span_days),
      rv: rv ? Object.fromEntries(Object.entries(rv).map(([k, v]) => [k, v.n])) : {},
      spectra: nsp, transmission: sp ? sp.transmission : 0, emission: sp ? sp.emission : 0, spectra_points: sp ? sp.points : 0, spectra_papers: sp ? sp.papers : 0, instruments: sp ? sp.instruments : [],
      transit_times: tt ? tt.unique : 0, transit_times_listed: tt ? tt.listed : 0, transit_times_by: tt ? tt.by : {}, transit_times_span_days: tt ? Math.round(tt.last - tt.first) : 0,
      transit_times_tess: tt ? tt.tess || 0 : 0, transit_times_kepler: tt ? tt.kepler || 0 : 0, transit_times_literature: tt ? tt.literature || 0 : 0, transit_epochs_papers: tt ? tt.papers || 0 : 0 });
  }
  rows.sort((a, b) => b.rv_distinct - a.rv_distinct || b.spectra - a.spectra || a.planet.localeCompare(b.planet));
  return rows.slice(0, limit);
}
