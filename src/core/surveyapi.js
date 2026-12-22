// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// One system of the ESL survey for scripts: the MCP tool survey_system and Python's esl.survey_system. The system is
// found by host, planet or TIC in the site's index (survey/index.json, the systems looked at by hand), else in the data
// repository's (survey/site/: every system the batch compiled, not looked at by hand). What comes back is the page's
// numbers in a plain shape: each planet's fit of all transits beside the median of its single-transit fits, its
// ephemeris with T0 at the latest transit (epoch 0: earlier transits have negative epochs), the follow-up's prominent
// dips with what opens their follow-up, and the facts as text (surveyreport.js), the same the page's assistant reads.
import { factsText } from './surveyreport.js';
import { prominentDips } from './survey.js';
import { TESS_DATA_REPO } from './tessproducts.js';

export const SURVEY_ARCHIVE_BASES = [`https://raw.githubusercontent.com/${TESS_DATA_REPO}/main/survey/site/`, `https://cdn.jsdelivr.net/gh/${TESS_DATA_REPO}@main/survey/site/`];
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
const fin = Number.isFinite;
const r = (v, n = 6) => (fin(v) ? +v.toPrecision(n) : null);

/** The index entry of a system by host, planet or TIC ("TIC 115524421" or the number), or null. */
export function surveyEntry(index, want) {
  const w = String(want || '').trim().replace(/^TIC\s*/i, '');
  return ((index && index.systems) || []).find((s) => String(s.tic) === w || norm(s.host) === norm(want) || (s.planets || []).some((p) => norm(p) === norm(want))) || null;
}

const pm = (p, n = 6) => (p && fin(p.median) ? { value: r(p.median, n), minus: r(p.median - p.lo, 2), plus: r(p.hi - p.median, 2) } : null);
// each single fit's own 1σ (the median over the windows): above the scatter of the fits, the parameter is the prior's
const singleErr = (I, k) => { const q = I.parameters[k]; if (q && fin(q.single_err)) return q.single_err; const v = (I.windows || []).map((w) => w.errors && w.errors[k]).filter(fin).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : NaN; };
const KEYS = ['rprs', 'depth_ppm', 'inc', 'b', 'ars', 't14_h', 'ld0', 'ld1', 'rho_star'];

/**
 * A compiled system file (survey/systems/<tic>.json) in a plain shape. Returns { host, tic, unreviewed, star,
 * planets: [{ name, candidate_of_tess, fit: { transits, points, converged, all_transits: { key: { value, minus, plus } },
 *   single_transits: { n, key: { median, scatter, single_err (each fit's own 1σ: well above the scatter, the fits return
 *   their prior), n } } | null, period_days, t0_latest_transit }, ephemeris: { per, per_err,
 *   t0_latest, t0_latest_err, epoch_of_latest (in the product's numbering), t0_mean_epoch, t0_mean_epoch_err, chi2r },
 *   oc: [{ epoch (0 = latest), bjd_tdb, oc_min, err_min, sector }], flags }], followup: { floor_snr, prominent: [{ period_days,
 *   t0_bjd_tdb, duration_hours, depth_ppm, depth_err_ppm, snr, snr_robust, transits, flag, open: { page, params } }] } | null,
 *   facts (text) }. With oc false the O−C list is left out.
 */
export function surveySummary(S, { oc = true } = {}) {
  const sp = S.star && S.star.status === 'ok' ? S.star.parameters : null;
  const planets = (S.planets || []).map((P) => {
    const f = P.fit && P.fit.status === 'ok' ? P.fit : null, t = P.timing && P.timing.status === 'ok' ? P.timing : null, e = t && t.ephemeris;
    const I = f && f.individual && f.individual.status === 'ok' ? f.individual : null;
    return { name: P.name, candidate_of_tess: !!P.candidate_of_tess,
      fit: f ? { transits: f.windows, points: f.points, converged: f.converged !== false, all_transits: Object.fromEntries(KEYS.map((k) => [k, pm(f.parameters[k])])),
        single_transits: I ? { n: I.n, ...Object.fromEntries(KEYS.map((k) => [k, I.parameters[k] ? { median: r(I.parameters[k].median), scatter: r(I.parameters[k].scatter, 3), single_err: r(singleErr(I, k), 3), n: I.parameters[k].n } : null])) } : null,
        period_days: pm(f.parameters.per, 10), t0_latest_transit: pm(f.parameters.t0_last || f.parameters.t0, 12) } : null,
      ephemeris: e ? { per: e.per, per_err: e.per_err, t0_latest: e.t0_last ?? null, t0_latest_err: e.t0_last_err ?? null, epoch_of_latest: e.epoch_last ?? null, t0_mean_epoch: e.t0, t0_mean_epoch_err: e.t0_err, chi2r: r(e.chi2r, 4) } : null,
      ...(oc && t ? { oc: t.oc.map((x) => ({ epoch: x.epoch, bjd_tdb: x.t, oc_min: r(x.oc_min, 4), err_min: r(x.err_min, 3), sector: x.sector })) } : {}),
      flags: t ? t.flags || [] : [] };
  });
  const R = S.followup && S.followup.residual;
  const followup = R ? { floor_snr: r(R.floor_snr, 3), known_subtracted: (R.masked || []).map((m) => m.name), prominent: prominentDips(R).map((p) => ({
    period_days: r(p.per, 8), t0_bjd_tdb: r(p.t0, 12), duration_hours: r(p.dur * 24, 4), depth_ppm: Math.round(p.depth * 1e6), depth_err_ppm: Math.round(p.err * 1e6), snr: r(p.snr, 3), snr_robust: r(p.snr_robust, 3), transits: p.transits, flag: p.flag,
    open: { page: 'photometry', params: { tic: String(S.tic), signal: [p.per.toFixed(6), p.t0.toFixed(6), (p.dur * 24).toFixed(3), `${S.host} candidate ${p.per.toFixed(3)} d`].join(','), depth: Math.round(p.depth * 1e6) } } })),
    note: 'Prominent: above the search\'s threshold also without its strongest transit, or a candidate seen in every season that is not an alias; and above the noise floor. Candidates, never detections.' } : null;
  return { host: S.host, tic: S.tic, unreviewed: !!S.unreviewed, star: sp ? { teff: pm(sp.teff, 5), rstar: pm(sp.rstar, 4), mstar: pm(sp.mstar, 4) } : null, planets, followup, facts: factsText(S) };
}

/**
 * Find and read a system. getJson(url) -> parsed JSON or null (the caller's fetch, bounded: retry.js); siteRoots: the
 * site's addresses (their survey/ folder is looked at first); bases: the data repository's survey/site/ copies.
 * Returns surveySummary's shape with `source` (the file's address), or null when no index holds the name.
 */
export async function surveySystem(name, { getJson, siteRoots = [], bases = SURVEY_ARCHIVE_BASES, oc = true } = {}) {
  const tries = [...siteRoots.map((s) => (s.endsWith('/') ? s : s + '/') + 'survey/'), ...bases.map((b) => (b.endsWith('/') ? b : b + '/'))];
  let any = false;
  for (const base of tries) {
    const I = await getJson(base + 'index.json').catch(() => null); if (!I || !I.systems) continue; any = true;
    const e = surveyEntry(I, name); if (!e) continue;
    const S = await getJson(`${base}systems/${e.tic}.json`).catch(() => null); if (!S) continue;
    const unreviewed = !siteRoots.some((s) => base.startsWith(s));
    return { ...surveySummary({ ...S, unreviewed }, { oc }), source: `${base}systems/${e.tic}.json` };
  }
  if (!any) throw new Error('no survey index could be read (the site and the data repository did not answer)');
  return null;
}
