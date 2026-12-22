// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The planner's settings and its list of events, shared by the Plan page (src/plan/main.js), the planet pages
// (src/planet/live.js) and the observatory pages (src/observatory/main.js), so that a time on any of them is the
// planner's time for the same site and night. Everything is computed with src/core/observability.js; nothing here
// predicts a time of its own. No DOM: test/observing_pages.test.mjs compares the three in Node.
//
// The static pages carry the planner's targets (src/plan/targets.js makeTargets, built from the catalogue snapshot by
// tools/seo/) packed as arrays: packTarget / unpackTarget keep every field the predictions use, at full precision.
import * as O from '../core/observability.js';
import { FALLBACK_SITE } from './sites.js';
import { GROUP_IDS } from '../sky/discovery.js';

/** Where the Plan page keeps its settings (localStorage), and the earlier version's key. */
export const PLAN_STORE = 'esl.plan.v3', PLAN_STORE_OLD = 'esl.plan.v2';

// The defaults the owner asked for: altitude 30 deg, one hour of baseline each side, the Sun below -18 deg.
// For small telescopes (2026-11-15): a week of nights (3 nights listed 11 observable transits from Kitt Peak; a
// week 18 of confirmed planets alone), depth from 2 ppt (2.2 mmag: what a 20-40 cm telescope reaches on a V 12-13
// star in a transit's duration; 5 ppt left out 70% of the planets brighter than V 13) and the TESS candidates
// included, marked as candidates (most targets of small-telescope follow-up are TOIs). test/plan_targets.test.mjs
// counts what each filter leaves.
export const PLAN_DEFAULTS = { obs: FALLBACK_SITE.id, lat: FALLBACK_SITE.lat, lon: FALLBACK_SITE.lon, elev: FALLBACK_SITE.elev, tz: 'site', date: 'auto', nights: 7, minAlt: 30, sun: -18, base: 1, show: 'transit',
  magMin: null, magMax: 13, depth: 2, src: { nea: true, toi: true, eu: false }, eph: 'best', name: '', sort: 'time', view: 'list', chosen: false, disc: GROUP_IDS, terrain: false,
  events: ['transit'], phSpan: 0.5, phCenter: 'eclipse', phMaxPer: 3, cFrom: 0.4, cTo: 0.6, scale: 'site' };

/** The options of findObservableEvents for the planner's settings P over [jd0, jd1] (UTC JD). */
export function eventOptions(P, jd0, jd1, kinds = P.events) {
  return { jd0, jd1, minAlt: P.minAlt, sunLimit: P.sun, baseline: (P.base || 0) / 24, include: P.show, kinds, padSigma: true,
    phase: { span: P.phSpan, center: P.phCenter, maxPer: P.phMaxPer }, custom: { from: P.cFrom, to: P.cTo } };
}

/**
 * The planner's list for `nights` nights from the local noon before nowJd (the Plan page with its date on "auto"):
 * { jd0, jd1, events } (events of findObservableEvents, sorted by time). P: the planner's settings (defaults).
 */
export function nightsAhead(targets, site, nowJd, nights = PLAN_DEFAULTS.nights, P = PLAN_DEFAULTS) {
  const jd0 = O.noonBefore(nowJd, site.lon), jd1 = jd0 + nights;
  return { jd0, jd1, events: O.findObservableEvents(targets, site, eventOptions(P, jd0, jd1)) };
}

/**
 * The next events of one planet, wherever they can be seen from: [{ kind, epoch, bjd, mid, ingress, egress, sigma,
 * assumed }] in UTC JD (bjd in BJD_TDB), sorted by time, the first `count` that end after fromJd and start within
 * `days`. The centre, the contacts and sigma are eventGeometry's and bjdTdbToJdUtc's, as in findObservableEvents.
 */
export function upcomingEvents(tg, fromJd, { count = 10, days = 400, kinds = ['transit', 'eclipse'] } = {}) {
  const out = [];
  if (!(tg.per > 0) || !Number.isFinite(tg.tmid) || !(tg.t14 > 0)) return out;
  for (const kind of kinds) {
    const g = O.eventGeometry(tg, kind); if (!g) continue;
    const shift = g.phase * tg.per + g.offset;
    for (let n = Math.ceil((fromJd - 0.02 - g.after - tg.tmid - shift) / tg.per), k = 0; k < count; n++) {
      const bjd = tg.tmid + shift + n * tg.per, mid = O.bjdTdbToJdUtc(bjd, tg.ra, tg.dec), ingress = mid - g.before, egress = mid + g.after;
      if (egress < fromJd) continue;
      if (ingress > fromJd + days) break;
      out.push({ kind, epoch: n, bjd, mid, ingress, egress, sigma: g.sigma(n), assumed: g.assumed }); k++;
    }
  }
  return out.sort((a, b) => a.mid - b.mid).slice(0, count);
}

/**
 * The events of upcomingEvents seen from a site, with the planner's limits P: each gets `seen`, the planner's own
 * event (findObservableEvents with include 'partial') when the planner would list any part of it, else null, and
 * alt (degrees at ingress, mid, egress) and sun (the Sun's altitude at mid). verdict: 'full' (the event and its
 * baseline are dark and above the altitude limit: what the planner lists by default as observable in full), 'event'
 * (the event itself, its baseline cut short), 'partial', 'day' (the Sun is above the limit at mid) or 'low' (the
 * star is below the altitude limit at mid), 'none' otherwise.
 */
export function atSite(tg, events, site, P = PLAN_DEFAULTS) {
  if (!events.length) return [];
  const jd0 = Math.min(...events.map((e) => e.ingress)) - 0.5, jd1 = Math.max(...events.map((e) => e.egress)) + 0.5;
  const kinds = [...new Set(events.map((e) => e.kind))];
  const seen = O.findObservableEvents([tg], site, { ...eventOptions(P, jd0, jd1, kinds), include: 'partial', minCoverage: 0 });
  return events.map((e) => {
    const s = seen.find((x) => x.kind === e.kind && x.epoch === e.epoch) || null;
    const alt = s ? [s.altIngress, s.altMid, s.altEgress] : [e.ingress, e.mid, e.egress].map((t) => O.altAz(tg.ra, tg.dec, t, site).alt);
    const sun = O.sunAltAz(e.mid, site).alt;
    const verdict = s ? (s.full ? 'full' : s.transitFull ? 'event' : 'partial') : sun > P.sun ? 'day' : alt[1] < P.minAlt ? 'low' : 'none';
    return { ...e, seen: s, alt, sun, verdict };
  });
}

/** Times in a zone: day and hour:minute, to the nearest minute (as the planner rounds them). */
export function clockIn(tz) {
  const mk = (o) => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...o }); } catch { return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }); } };
  const hm = mk({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), day = mk({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const rd = (jd) => new Date(Math.round((jd - 2440587.5) * 1440) * 60000);
  return { hm: (jd) => hm.format(rd(jd)), day: (jd) => day.format(rd(jd)) };
}

/** Latitudes from which a star at declination dec rises above minAlt: [south, north] (degrees), or null. */
export function latitudesFor(dec, minAlt = PLAN_DEFAULTS.minAlt) {
  const lo = Math.max(-90, dec - (90 - minAlt)), hi = Math.min(90, dec + (90 - minAlt));
  return lo <= hi ? [lo, hi] : null;
}

// ---- the targets in a static page --------------------------------------------------------------------------------------
/** The fields of a planner target that its predictions, filters and scores read (observability.js, targets.js). */
export const TARGET_KEYS = ['name', 'cat', 'candidate', 'group', 'method', 'ra', 'dec', 'per', 'tmid', 'perErr', 'tmidErr', 'ttvErr', 'hasErr', 't14', 'depth', 'mag', 'band', 'key',
  'ecc', 'eccErr', 'omega', 'omegaErr', 'ars', 'inc', 'rprs', 'a', 'teq'];
const TEXT = new Set(['name', 'cat', 'candidate', 'group', 'method', 'hasErr', 'band', 'key']);
/** A target as an array (JSON has no NaN: a number that is not finite is written null and read back as NaN). */
export function packTarget(t) {
  return [...TARGET_KEYS.map((k) => { const v = t[k]; return TEXT.has(k) ? v ?? null : Number.isFinite(v) ? v : null; }), t.eph ? t.eph.ref || '' : ''];
}
export function unpackTarget(a) {
  const t = {}; TARGET_KEYS.forEach((k, i) => { t[k] = TEXT.has(k) ? a[i] : a[i] === null ? NaN : a[i]; });
  t.eph = { ref: a[TARGET_KEYS.length] || '' };
  return t;
}

/** The visitor's site as the Plan page saved it: { id, lat, lon, elev, tz? } (id 'custom' for typed coordinates), or null when none was chosen. */
export function savedPlanSite(storage, byId) {
  try {
    const p = JSON.parse(storage.getItem(PLAN_STORE) || 'null');
    if (!p || !p.chosen) return null;
    if (p.obs && p.obs !== 'custom' && byId.has(p.obs)) return byId.get(p.obs);
    if (Number.isFinite(p.lat) && Number.isFinite(p.lon)) return { id: 'custom', name: 'Your site', lat: p.lat, lon: p.lon, elev: p.elev || 0 };
  } catch { /* no storage */ }
  return null;
}
