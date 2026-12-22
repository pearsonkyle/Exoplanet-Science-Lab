// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Archive radial velocities for scripts: the search of src/core/rvsources.js (every VizieR and TAP archive and the
// bundles kept with the site), reduced to plain JSON sets of unique observations, ready to fit, save or batch.
// The page (src/main.js), the MCP server's find_radial_velocities and Python's esl.find_radial_velocities share it,
// so an exposure several archives publish is counted once everywhere. Pure: the caller passes the readers.
//
//   archiveVelocities({ ra, dec, pmra, pmdec, fetchText, fetchSite, radius, sources, now }) -> { ra, dec, retrieved, sets, sources, notes }
//   pickSets(found, { ids, minPoints, whole })                                 -> sets to use, each { name, time, velocity, velocity_err, source }
//   velocityCsv(found, picked)                                                 -> CSV text (provenance and credits as # lines)
//
// Times are BJD_TDB (absolute days), velocities and errors m/s, as every source's calibration leaves them.
import { RV_SOURCES, findRadialVelocities, uniqueOf } from './rvsources.js';

const r6 = (x) => (Number.isFinite(x) ? Number(x.toFixed(6)) : null);
const arr = (a) => Array.from(a || []);
export const setId = (src, set) => `${src.id}:${set.name}`;

/**
 * Search every archive at (ra, dec) degrees (epoch about 2016, as the catalogue gives it; pmra, pmdec in mas/yr move it
 * to each archive's epoch: a fast-moving star is otherwise missed). fetchText(url) -> text for VizieR and TAP; fetchSite(path) -> text for the
 * site's own files ('rv/dace/index.json'), or null to leave the bundles out. sources: ids to ask (default all).
 * Never rejects because one archive fails: its entry in `sources` says so.
 */
export async function archiveVelocities({ ra, dec, pmra = null, pmdec = null, epoch = 2016.0, fetchText, fetchSite = null, radius = 10, sources = null, now = () => new Date().toISOString(), retryWait } = {}) {
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) throw new Error('ra and dec (degrees) are needed');
  let list = RV_SOURCES;
  if (sources && sources.length) {
    const bad = sources.filter((id) => !RV_SOURCES.some((s) => s.id === id));
    if (bad.length) throw new Error(`unknown archive ${bad.join(', ')}; the archives are ${RV_SOURCES.map((s) => s.id).join(', ')}`);
    list = RV_SOURCES.filter((s) => sources.includes(s.id));
  }
  if (!fetchSite) list = list.filter((s) => s.kind !== 'bundle');
  const retrieved = now();
  const results = await findRadialVelocities({ ra, dec, pmra, pmdec, epoch, fetchText, fetchSite, sources: list, radius, now, ...(retryWait !== undefined ? { retryWait } : {}) });
  const sets = results.flatMap((r) => r.sets.map((x) => {
    const u = uniqueOf(x);
    return {
      id: setId(r.source, x), source: r.source.id, label: r.source.label, short: r.source.short || r.source.id, instrument: x.instrument, family: x.family || r.source.family || x.instrument,
      set: x.name, star: r.star || null, separation_arcsec: r6(r.sep), points: x.t.length, unique: u.t.length,
      repeated_in: x.repeat ? x.repeat.dupOf.map((d) => ({ id: `${d.source}:${d.set}`, points: d.n, clock_offset_s: d.offset_s })) : [],
      first: r6(x.t0 ?? x.t[0]), last: r6(x.t1 ?? x.t[x.t.length - 1]), span_days: r6(x.span), median_error: r6(x.medErr),
      reference: (x.ref && x.ref.reference) || r.source.reference || null, bibcode: (x.ref && x.ref.bibcode) || r.source.bibcode || null, doi: r.source.doi || null,
      ...(r.source.credit ? { credit: r.source.credit } : {}),
      provenance: x.provenance || null,
      all: { time: arr(x.t), velocity: arr(x.v), velocity_err: arr(x.e) },
      unique_points: { time: arr(u.t), velocity: arr(u.v), velocity_err: arr(u.e) },
    };
  }));
  return {
    ra, dec, ...(Number.isFinite(pmra) && Number.isFinite(pmdec) ? { pmra, pmdec } : {}), radius_arcsec: radius, retrieved, sets,
    sources: results.map((r) => ({ source: r.source.id, label: r.source.label, status: r.status, star: r.star || null, sets: r.sets.length, message: r.message || '', notes: r.notes || [], ...(r.source.credit ? { credit: r.source.credit } : {}) })),
  };
}

/**
 * The sets to fit: by id (default every set), with at least minPoints unique observations (default 2). whole: every
 * point, also those a better-ranked archive holds (a fit then counts those exposures twice). Each set is in the
 * session format, its provenance under `source` (what the page saves too).
 */
export function pickSets(found, { ids = null, minPoints = 2, whole = false } = {}) {
  const want = ids && [].concat(ids);
  if (want) { const missing = want.filter((id) => !found.sets.some((s) => s.id === id)); if (missing.length) throw new Error(`no set ${missing.join(', ')} in this search; the sets are ${found.sets.map((s) => s.id).join(', ') || 'none'}`); }
  const out = [], taken = new Set();
  for (const s of found.sets) {
    if (want && !want.includes(s.id)) continue;
    const p = whole ? s.all : s.unique_points;
    if (p.time.length < minPoints) continue;
    const cut = !whole && s.unique < s.points;
    // a set cut to its unique exposures is named after its source as well (as on the page); no commas (CSV)
    let name = (cut ? `${s.set} · ${s.short}` : s.set).replace(/[,;\t|]/g, ' ').trim(), k = 2;
    while (taken.has(name)) name = `${s.set} · ${s.short} ${k++}`;
    taken.add(name);
    out.push({ name, time: p.time, velocity: p.velocity, velocity_err: p.velocity_err,
      source: { ...(s.provenance || { source: s.source, set: s.set }), id: s.id, n: p.time.length, repeats_left_out: s.points - p.time.length, ...(cut ? { unique_only: true } : {}) } });
  }
  return out;
}

/** CSV of picked sets: bjd_tdb, rv_ms, err_ms, instrument; what each set is, its paper and the credits as # lines. */
export function velocityCsv(found, picked) {
  const lines = [`# Radial velocities found at RA ${found.ra} deg, Dec ${found.dec} deg (radius ${found.radius_arcsec}") on ${found.retrieved} by Exoplanet Science Lab (src/core/rvarchive.js)`,
    '# Times BJD_TDB; velocities and errors m/s; one zero point per instrument column value. Exposures that several archives publish appear once.'];
  for (const p of picked) {
    const s = p.source;
    lines.push(`# ${p.name}: ${s.n} points from ${s.source}${s.catalog ? ` (${s.catalog})` : ''}${s.reference ? `, ${s.reference}` : ''}${s.bibcode ? ` [${s.bibcode}]` : ''}${s.repeats_left_out ? `; ${s.repeats_left_out} held by a better-ranked archive left out` : ''}`);
  }
  const credits = [...new Set(found.sets.filter((s) => picked.some((p) => p.source.id === s.id) && s.credit).map((s) => s.credit))];
  for (const c of credits) lines.push(`# Credit: ${c}`);
  lines.push('bjd_tdb,rv_ms,err_ms,instrument');
  const rows = picked.flatMap((p) => p.time.map((t, i) => [t, p.velocity[i], p.velocity_err[i], p.name])).sort((a, b) => a[0] - b[0]);
  for (const [t, v, e, n] of rows) lines.push(`${t.toFixed(6)},${+v.toFixed(4)},${+e.toFixed(4)},${n}`);
  return lines.join('\n') + '\n';
}
