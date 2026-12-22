// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL survey as one table: a row per planet from every host's record (system.json of tools/survey/system.mjs).
//
// Nothing is computed here: each cell is a number the host's record already holds, and the columns say which stage it
// comes from. Intervals are the 16th and 84th percentiles (lo, hi). A quantity that is not measured is left empty and
// its 95% upper limit is given instead (K, mass and eccentricity when the velocities do not show the planet). Flags are
// candidates to look at, never detections; a TESS candidate (TOI) is marked and is not a confirmed planet.

const fin = Number.isFinite;

/** The columns, in order: [key, unit, what it is]. */
export const CATALOGUE_COLUMNS = [
  ['host', '', 'Host star, the name the record is filed under'],
  ['tic', '', 'TESS Input Catalog number of the host'],
  ['planet', '', 'Planet or candidate'],
  ['candidate', '', '1: a TESS Object of Interest still open at ExoFOP, not a confirmed planet'],
  ['missions', '', 'Missions with a light curve of the star in which the planet was looked for (TESS, Kepler, K2)'],
  ['transits', '', 'Transits in the data, all missions'],
  ['timed', '', 'Transits with a mid-time of their own, all missions'],
  ['t0_bjd_tdb', 'BJD_TDB', 'Reference mid-transit time of the linear ephemeris'],
  ['t0_err', 'd', 'Its 1σ error'],
  ['period', 'd', 'Orbital period of the linear ephemeris'],
  ['period_err', 'd', 'Its 1σ error'],
  ['ephemeris_from', '', 'times: a line through the measured mid-times of all missions; <mission> times: one mission\'s; <mission> fold: one period through all the data of a planet too shallow to time (timing variations not measured); <mission> sectors: sector by sector'],
  ['oc_rms', 'min', 'Scatter of the mid-times about the line'],
  ['timing_flags', '', 'Flags of the timing analysis (candidates, not detections), separated by ;'],
  ['fit_mission', '', 'Mission whose global fit of all transits is quoted: the one with the narrowest Rp/R★ interval; "K2+TESS": the transits of both in one fit, limb darkening per band'],
  ['rprs', '', 'Planet-to-star radius ratio'], ['rprs_lo', '', ''], ['rprs_hi', '', ''],
  ['inc', 'deg', 'Orbital inclination'], ['inc_lo', 'deg', ''], ['inc_hi', 'deg', ''],
  ['b', '', 'Impact parameter'], ['b_lo', '', ''], ['b_hi', '', ''],
  ['ars', '', 'a/R★, from Kepler\'s law with the star\'s mass and radius (never sampled)'], ['ars_lo', '', ''], ['ars_hi', '', ''],
  ['t14', 'h', 'Transit duration, first to fourth contact'], ['t14_lo', 'h', ''], ['t14_hi', 'h', ''],
  ['depth', 'ppm', 'Transit depth in that mission\'s band'], ['depth_lo', 'ppm', ''], ['depth_hi', 'ppm', ''],
  ['fit_converged', '', '1: the sampler converged; 0: it stopped at its budget and the intervals are approximate'],
  ['star_teff', 'K', 'Effective temperature of the host from the survey\'s SED fit'], ['star_teff_lo', 'K', ''], ['star_teff_hi', 'K', ''],
  ['star_radius', 'R_Sun', 'Radius of the host from the SED fit'], ['star_radius_lo', 'R_Sun', ''], ['star_radius_hi', 'R_Sun', ''],
  ['star_scatter', 'mag', 'Median scatter of the fitted magnitudes about the SED model (the fits use the radius only under 0.05)'],
  ['star_prot', 'd', 'Rotation period of the host: a reliable TESS period (two sectors agreeing, no caution), else a reliable ZTF one (two seasons); empty when neither'],
  ['star_prot_source', '', 'Where star_prot comes from: TESS, ZTF g or ZTF r'],
  ['star_prot_tess', 'd', 'Period from the TESS sectors (PDCSAP, transits masked), reliable or not'], ['star_prot_tess_sectors', '', 'Sectors that found it, of those used ("2/3")'],
  ['star_prot_tess_caution', '', 'Why a TESS period may be off (over 10 d on a star fainter than V 12; over 13 d)'],
  ['rv_status', '', 'ok: transits and archive velocities fitted together; otherwise why not'],
  ['rv_points', '', 'Velocities in that fit'],
  ['rv_detected', '', '1: the velocity amplitude is measured at 3σ or more'],
  ['rv_converged', '', '1: the sampler converged'],
  ['k', 'm/s', 'Velocity semi-amplitude (empty when not measured)'], ['k_lo', 'm/s', ''], ['k_hi', 'm/s', ''], ['k_upper95', 'm/s', '95% upper limit'],
  ['mass', 'M_Jup', 'Planet mass (empty when not measured)'], ['mass_lo', 'M_Jup', ''], ['mass_hi', 'M_Jup', ''], ['mass_upper95', 'M_Jup', '95% upper limit'],
  ['ecc', '', 'Eccentricity (empty when consistent with zero)'], ['ecc_lo', '', ''], ['ecc_hi', '', ''], ['ecc_upper95', '', '95% upper limit'],
  ['omega', 'deg', 'Argument of periastron, 0 to 360 (empty when the eccentricity is consistent with zero)'],
  ['baseline_n', '', 'Mid-times of all missions and of the literature together'],
  ['baseline_years', 'yr', 'Their span'],
  ['dpdt', 'ms/yr', 'Change of the period from those times'], ['dpdt_err', 'ms/yr', ''],
  ['baseline_flags', '', 'Flags of the long baseline (candidates, not detections)'],
  ['residual_listed', '', 'Dips the search with the known planets subtracted lists for this star (candidates to look at, never detections)'],
  ['version', '', 'Version of the survey\'s tools'],
  ['built', '', 'Date the host\'s record was built'],
];

const iv = (o, k, v) => { if (v && fin(v.value)) { o[k] = v.value; o[`${k}_lo`] = fin(v.lo) ? v.lo : null; o[`${k}_hi`] = fin(v.hi) ? v.hi : null; } };
const width = (v) => (v && fin(v.value) && fin(v.lo) && fin(v.hi) && v.value > 0 ? (v.hi - v.lo) / v.value : Infinity);

/** The mission whose global fit is quoted: status ok, the narrowest fractional Rp/R★ interval (the joint fit's rule). */
export function bestFit(missions) {
  let best = null;
  for (const m of missions || []) { const f = m.fit; if (!f || f.status !== 'ok' || !f.rprs) continue; if (!best || width(f.rprs) < width(best.fit.rprs)) best = m; }
  return best;
}

/** The rows of one host's record (system.json): one per planet, keys of CATALOGUE_COLUMNS, null where there is nothing. */
export function catalogueRows(S) {
  const listed = (S.residual || []).reduce((a, r) => a + (r.listed || []).length, 0), star = S.star && S.star.status === 'ok' ? S.star : null;
  return (S.planets || []).map((P) => {
    const o = Object.fromEntries(CATALOGUE_COLUMNS.map(([k]) => [k, null])), M = P.missions || [];
    o.host = S.host; o.tic = S.tic ?? null; o.planet = P.planet; o.candidate = P.candidate ? 1 : 0; o.missions = M.map((m) => m.mission).join(';');
    o.transits = M.reduce((a, m) => a + (m.transits || 0), 0); o.timed = M.reduce((a, m) => a + (m.timed || 0), 0);
    // the ephemeris: the line through all missions' times, else one mission's, else the fold of a shallow planet
    const T = P.timing && fin(P.timing.per) && fin(P.timing.t0) ? P.timing : null, one = M.find((m) => m.ephemeris && fin(m.ephemeris.per)), sh = M.filter((m) => m.shallow && m.shallow.ephemeris && fin(m.shallow.ephemeris.per)).sort((a, b) => (a.shallow.ephemeris.per_err || Infinity) - (b.shallow.ephemeris.per_err || Infinity))[0];
    const E = T ? { e: T, from: 'times' } : one ? { e: one.ephemeris, from: `${one.mission} times` } : sh ? { e: sh.shallow.ephemeris, from: `${sh.mission} ${sh.shallow.mode === 'sectors' ? 'sectors' : 'fold'}` } : null;
    if (E) { o.t0_bjd_tdb = E.e.t0; o.t0_err = E.e.t0_err ?? null; o.period = E.e.per; o.period_err = E.e.per_err ?? null; o.ephemeris_from = E.from; o.oc_rms = E.e.rms_min ?? null; }
    o.timing_flags = ((T && T.flags) || (one && one.ephemeris.flags) || []).join(';');
    // the fit of several missions together (tools/survey/multifit.mjs) stands beside the missions' own, named "K2+TESS"
    const B = bestFit([...M, ...(P.multi && P.multi.status === 'ok' ? [{ mission: P.multi.missions.join('+'), fit: P.multi }] : [])]);
    if (B) { const f = B.fit; o.fit_mission = B.mission; iv(o, 'rprs', f.rprs); iv(o, 'inc', f.inc); iv(o, 'b', f.b); iv(o, 'ars', f.ars); iv(o, 't14', f.t14_h); iv(o, 'depth', f.depth_ppm); o.fit_converged = f.converged ? 1 : 0; }
    if (star) { iv(o, 'star_teff', star.teff); iv(o, 'star_radius', star.rstar); o.star_scatter = star.scatter_mag ?? null; }
    const RT = S.rotation;
    if (RT) { if (RT.best) { o.star_prot = RT.best.period; o.star_prot_source = RT.best.source; }
      if (RT.tess) { o.star_prot_tess = RT.tess.period ?? null; o.star_prot_tess_sectors = `${RT.tess.detected}/${RT.tess.sectors}`; o.star_prot_tess_caution = RT.tess.caution || null; } }
    const J = P.joint;
    // a fit of sets too coarse for the planet (limit_only) gives upper limits only, whatever K comes out at
    if (J) { o.rv_status = J.status === 'ok' && J.limit_only ? 'upper limit only' : J.status; const det = J.detected && !J.limit_only;
      if (J.status === 'ok') { o.rv_points = J.velocities ?? null; o.rv_detected = det ? 1 : 0; o.rv_converged = J.converged ? 1 : 0;
        if (det) { iv(o, 'k', J.k_ms); iv(o, 'mass', J.mplanet); }
        o.k_upper95 = J.k_ms ? J.k_ms.upper95 ?? null : null; o.mass_upper95 = J.mplanet ? J.mplanet.upper95 ?? null : null;
        // an eccentricity is quoted when it is 2.45 of its own errors from zero (the fit's rule for "consistent with zero")
        const e = J.ecc, eOk = J.detected && e && fin(e.value) && e.value >= 2.45 * 0.5 * (e.hi - e.lo);
        if (eOk) { iv(o, 'ecc', e); if (J.omega && fin(J.omega.value)) o.omega = ((J.omega.value % 360) + 360) % 360; }
        o.ecc_upper95 = e ? e.upper95 ?? null : null; } }
    const L = P.baseline;
    if (L && L.quadratic) { o.baseline_n = L.n; o.baseline_years = L.span_years; o.dpdt = L.quadratic.dPdt_ms_yr; o.dpdt_err = L.quadratic.err_ms_yr; o.baseline_flags = (L.flags || []).join(';'); }
    o.residual_listed = listed; o.version = S.version || null; o.built = S.built || null;
    return o;
  });
}

const cellOf = (v) => (v === null || v === undefined || (typeof v === 'number' && !fin(v)) ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** The rows as CSV, the header first. */
export function catalogueCsv(rows) {
  const keys = CATALOGUE_COLUMNS.map(([k]) => k);
  return [keys.join(','), ...rows.map((r) => keys.map((k) => cellOf(r[k])).join(','))].join('\n') + '\n';
}

/** A README of the columns in Markdown (the table that goes beside the CSV). */
export function catalogueReadme() {
  const rows = CATALOGUE_COLUMNS.map(([k, u, d]) => `| \`${k}\` | ${u} | ${d || (k.endsWith('_lo') ? '16th percentile' : k.endsWith('_hi') ? '84th percentile' : k.endsWith('_err') ? '1σ error' : '')} |`);
  return ['| Column | Unit | Meaning |', '|---|---|---|', ...rows].join('\n') + '\n';
}

/** The key a planet is found by: its name without regard to case and spacing. */
export const catalogueKey = (name) => String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** catalogue.json read for look-ups: { built, planets, of(name) → the planet's row as an object keyed by column, or null }.
 * An empty cell stays null: not measured is never a value. */
export function readCatalogue(c) {
  if (!c || c.format !== 'esl-survey-catalogue' || !Array.isArray(c.rows) || !Array.isArray(c.columns)) return null;
  const keys = c.columns.map((x) => x.key), by = new Map();
  for (const r of c.rows) { const o = Object.fromEntries(keys.map((k, i) => [k, r[i] === '' ? null : r[i] ?? null])); if (o.planet) by.set(catalogueKey(o.planet), o); }
  return { built: c.built || null, planets: by.size, of: (name) => by.get(catalogueKey(name)) || null };
}
/** A value with its error at the error's two leading digits ("0.73654645 ± 0.00000014"); with lo and hi, the two sides. */
export function valueWithError(v, a, b) {
  if (!Number.isFinite(v)) return '';
  const two = b !== undefined && Number.isFinite(a) && Number.isFinite(b), up = two ? b - v : a, dn = two ? v - a : a;
  if (!(up > 0) || !(dn > 0)) return String(+v.toPrecision(6));
  const d = Math.min(12, Math.max(0, 1 - Math.floor(Math.log10(Math.min(up, dn))))), U = up.toFixed(d), D = dn.toFixed(d);
  return U === D ? `${v.toFixed(d)} ± ${U}` : `${v.toFixed(d)} +${U} −${D}`;
}
/** What the survey measured for one planet, as rows { label, text, note } for a short table: copied from the catalogue's
 * row, nothing derived. Flags are candidates, never detections; an upper limit is given as one. */
export function catalogueSummary(o) {
  if (!o) return []; const rows = [], add = (label, text, note = '') => { if (text) rows.push({ label, text, note }); };
  add('Transits', o.transits != null ? `${o.timed ?? 0} of ${o.transits} timed` : '', String(o.missions || '').replace(/;/g, ', '));
  add('Period (d)', valueWithError(o.period, o.period_err), o.ephemeris_from ? `from ${o.ephemeris_from}` : '');
  add('Mid-transit (BJD_TDB)', valueWithError(o.t0_bjd_tdb, o.t0_err));
  add('Rp/R★', valueWithError(o.rprs, o.rprs_lo, o.rprs_hi), [o.fit_mission, o.fit_converged === 0 ? 'the sampler did not converge: uncertainties approximate' : ''].filter(Boolean).join('; '));
  add('Inclination (°)', valueWithError(o.inc, o.inc_lo, o.inc_hi));
  add('Duration (h)', valueWithError(o.t14, o.t14_lo, o.t14_hi));
  if (o.rv_detected) { add('Velocity amplitude K (m/s)', valueWithError(o.k, o.k_lo, o.k_hi), `${o.rv_points} archive velocities`); add('Mass (MJ)', valueWithError(o.mass, o.mass_lo, o.mass_hi)); }
  else if (Number.isFinite(o.k_upper95)) { add('Velocity amplitude K (m/s)', `< ${+o.k_upper95.toPrecision(3)} (95%)`, `${o.rv_points} archive velocities: not detected`); if (Number.isFinite(o.mass_upper95)) add('Mass (MJ)', `< ${+o.mass_upper95.toPrecision(3)} (95%)`); }
  if (Number.isFinite(o.dpdt)) add('Period change (ms/yr)', valueWithError(o.dpdt, o.dpdt_err), `${o.baseline_n} times over ${o.baseline_years} yr${o.baseline_flags ? `; ${o.baseline_flags}: a candidate, not a detection` : ''}`);
  if (o.timing_flags) add('Timing flags', String(o.timing_flags).replace(/;/g, ', '), 'candidates, not detections');
  return rows;
}
