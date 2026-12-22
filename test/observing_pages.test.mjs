// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The observing times of the static pages equal the Plan page's for the same site and night:
//   - an observatory page (tools/seo/observatories.mjs: targets.json, read back by src/observatory/main.js through
//     src/plan/events.js nightsAhead) lists exactly the planner's events of its default settings, 7 nights from the
//     local noon, with the same times, uncertainties, altitudes and scores;
//   - a planet page (tools/seo/planets.mjs: the target in #esl-target, read by src/planet/live.js through
//     upcomingEvents and atSite) gives the same mid-times, contacts and uncertainties as the planner's single-planet
//     list (a year ahead), and the planner's verdict for each;
//   - the pages carry what does not go stale and say that the rest is computed in the browser.
// The reference is the planner's own path (src/plan/targets.js makeTargets and filterTargets, then
// observability.js findObservableEvents with the options plan/main.js builds); the pages must not differ from it.
import { readFileSync } from 'node:fs';
import { loadSources, buildTable } from '../src/core/sources/index.js';
import * as O from '../src/core/observability.js';
import * as T from '../src/plan/targets.js';
import * as E from '../src/plan/events.js';
import { planetSite, readSiteData, planetSlug } from '../tools/seo/planets.mjs';
import { observatorySite, readObservatoryData, BEST } from '../tools/seo/observatories.mjs';
import { siteSlug } from '../src/site/slugs.js';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const root = new URL('../', import.meta.url).pathname, pub = (f) => JSON.parse(readFileSync(root + 'public/' + f, 'utf8'));

// the planner's targets, as plan/main.js makes them
const loaded = await loadSources(async (f) => pub(f), ['nea', 'toi']);
const planTargets = T.makeTargets(buildTable(loaded).rows, E.PLAN_DEFAULTS.eph), P = E.PLAN_DEFAULTS;
const planner = (targets, site, jd0, nights, kinds = P.events, extra = {}) => O.findObservableEvents(targets, site, { ...E.eventOptions(P, jd0, jd0 + nights, kinds), dark: O.darkIntervals(jd0 - 1.5, jd0 + nights + 1.5, site, P.sun), ...extra });

// the pages, from the same files
const D = await readSiteData(root + 'public'), PS = planetSite(readFileSync(root + 'planet/index.html', 'utf8'), D, 'https://example.org/');
const OD = await readObservatoryData(root + 'public', new Set(PS.entries.map((e) => e.slug)));
const OS = observatorySite(readFileSync(root + 'observatory/index.html', 'utf8'), OD, 'https://example.org/');
const packed = JSON.parse(OS.targetsJson), pageTargets = packed.targets.map(E.unpackTarget);

check('targets.json: the targets the planner keeps with its defaults, in order', pageTargets.length === T.filterTargets(planTargets, P).targets.length && pageTargets.every((t, i) => t.name === T.filterTargets(planTargets, P).targets[i].name), `${pageTargets.length} targets, ${(OS.targetsJson.length / 1e6).toFixed(2)} MB`);
check('targets.json: valid JSON without NaN', !/NaN|Infinity/.test(OS.targetsJson));

// ---- observatory pages = the planner, several sites and nights (2026-12-08 and two dates a season apart)
const same = (a, b, keys) => keys.every((k) => (Number.isNaN(a[k]) && Number.isNaN(b[k])) || a[k] === b[k] || (LOOSE.has(k) && Math.abs(a[k] - b[k]) < 1e-6));
// the times and altitudes are equal to the last bit; what depends on the edges of the dark intervals (found by
// bisection to 1e-5 d over the window each list is computed for) agrees within 1e-6 (0.1 s, or a fraction)
const LOOSE = new Set(['roiCoverage', 'coverage'])
const KEYS = ['epoch', 'bjd', 'mid', 'ingress', 'egress', 'sigma', 'altIngress', 'altMid', 'altEgress', 'roiCoverage', 'coverage', 'full', 'transitFull'];
const SITES = ['kpno', 'keck', 'paranal', 'lapalma', 'sso'].map((id) => OD.sites.find((s) => s.id === id)).filter(Boolean);
for (const NOW of [2461383.25, 2461475.9, 2461560.6]) {
  for (const s of SITES) {
    const site = { lat: s.lat, lon: s.lon, elev: s.elev }, jd0 = O.noonBefore(NOW, s.lon);
    const ref = planner(T.filterTargets(planTargets, P).targets, site, jd0, P.nights), got = E.nightsAhead(pageTargets, site, NOW).events;
    const bad = ref.length !== got.length ? `count ${got.length} vs ${ref.length}` : ref.findIndex((r, i) => r.target.name !== got[i].target.name || !same(r, got[i], KEYS) || r.score.total !== got[i].score.total);
    check(`observatory page = planner: ${s.name}, nights from JD ${NOW}`, bad === -1, bad === -1 ? `${got.length} transits, first ${got[0] ? got[0].target.name : '—'}` : `differs at ${bad}`);
  }
}

// ---- planet pages = the planner's single-planet list (a year ahead), transits and eclipses
const kp = SITES[0], kpSite = { lat: kp.lat, lon: kp.lon, elev: kp.elev }, NOW = 2461383.25;
for (const name of ['WASP-12 b', 'HD 189733 b', 'HD 80606 b', 'TOI-270 d', 'KELT-9 b', 'TRAPPIST-1 e']) {
  const html = PS.page(planetSlug(name)).html, m = html.match(/<script type="application\/json" id="esl-target">([\s\S]*?)<\/script>/);
  if (!m) { check(`planet page ${name}: carries the planner's target`, false); continue; }
  const tg = E.unpackTarget(JSON.parse(m[1]).target), ref = planTargets.find((t) => t.name === name);
  const fields = E.TARGET_KEYS.filter((k) => !same(tg, ref, [k]) && !(ref[k] == null && Number.isNaN(tg[k])));
  check(`planet page ${name}: its target is the planner's`, !fields.length, fields.join(', ') || `P = ${tg.per} d, T0 = ${tg.tmid}`);
  const ev = E.upcomingEvents(tg, NOW, { count: 12 }), seen = E.atSite(tg, ev, kpSite);
  // the planner over the same span, every event it lists at all (include 'partial'), transits and eclipses
  const jd0 = O.noonBefore(NOW, kp.lon), span = Math.max(...ev.map((e) => e.egress)) - jd0 + 1;
  const pl = planner([ref], kpSite, jd0, span, ['transit', 'eclipse'], { include: 'partial', minCoverage: 0 }).filter((r) => r.egress > NOW && r.ingress <= Math.max(...ev.map((e) => e.ingress)));
  const matched = pl.map((r) => seen.find((e) => e.kind === r.kind && e.epoch === r.epoch));
  const timesOk = pl.every((r, i) => matched[i] && same(r, matched[i], ['bjd', 'mid', 'ingress', 'egress', 'sigma']) && same(r, matched[i].seen, KEYS));
  const listed = planner([ref], kpSite, jd0, span, ['transit', 'eclipse']).filter((r) => r.egress > NOW && r.ingress <= Math.max(...ev.map((e) => e.ingress)));
  const verdicts = listed.every((r) => { const e = seen.find((x) => x.kind === r.kind && x.epoch === r.epoch); return e && (e.verdict === 'full' || e.verdict === 'event'); });
  const nofalse = seen.filter((e) => e.verdict === 'full' || e.verdict === 'event').every((e) => listed.some((r) => r.kind === e.kind && r.epoch === e.epoch));
  const kinds = [...new Set(ev.map((e) => e.kind))].join(' and ');
  check(`planet page ${name}: next ${ev.length} events (${kinds}) at Kitt Peak = the planner's`, pl.length > 0 ? timesOk && verdicts && nofalse : verdicts && nofalse,
    `${pl.length} the planner sees, ${listed.length} it lists as observable; first mid ${new Date((ev[0].mid - 2440587.5) * 864e5).toISOString().slice(0, 16)}Z ± ${(ev[0].sigma * 1440).toFixed(1)} min`);
  // the site-free times: the same epochs one period apart, sigma the planner's formula
  const tr = ev.filter((e) => e.kind === 'transit');
  check(`planet page ${name}: transits one period apart, sigma from the ephemeris`, tr.every((e, i) => !i || Math.abs(e.bjd - tr[i - 1].bjd - (e.epoch - tr[i - 1].epoch) * tg.per) < 1e-9) && tr.every((e) => e.sigma === O.midTimeUncertainty(e.epoch, tg.tmidErr, tg.perErr, tg.ttvErr)));
}

// ---- what the static markup holds
{
  const h = PS.page('wasp-12-b').html;
  check('planet page: the facts that do not go stale and the note on the rest', /Upcoming transits and secondary eclipses are computed in your browser/.test(h) && /Seen above 30° from/.test(h) && /RA 06:30:32/.test(h) && /id="obs-site"/.test(h) && /plan\/\?planet=WASP-12%20b/.test(h));
  check('planet page: no predicted time in the markup (it would go stale)', !/obs-live[^]*?\d\d:\d\d<\/td>/.test(h.slice(h.indexOf('id="obs-live"'), h.indexOf('id="esl-target"'))));
  const peg = PS.page('51-peg-b').html;
  check('a planet not seen to transit has no observing section', !/id="observing"/.test(peg));
}
{
  const titles = new Set(OS.entries.map((e) => (OS.page(e.slug).match(/<title>([^<]*)<\/title>/) || [])[1]));
  check('an observatory page per planner site, distinct addresses and titles', OS.entries.length === OD.sites.length && new Set(OS.entries.map((e) => e.slug)).size === OD.sites.length && titles.size === OD.sites.length, `${OS.entries.length} pages`);
  const mk = OD.sites.find((s) => s.id === 'keck'), h = OS.page(siteSlug(mk));
  check('observatory page: title, site, plan link, live note', /<title>Exoplanet Transits Tonight from Maunakea Observatories, Hawaii · Exoplanet Science Lab<\/title>/.test(h) && /plan\/\?site=keck/.test(h) && /Pacific\/Honolulu/.test(h) && /computed in your browser/.test(h) && /<meta name="esl-root" content="..\/..\/">/.test(h));
  const rows = (h.match(/<tbody>\n([\s\S]*?)\n<\/tbody>/) || ['', ''])[1].split('\n').filter(Boolean);
  check('observatory page: the best planets from its latitude, by the stated limits', rows.length === BEST.count && rows.every((r) => /href="..\/..\/planet\/[a-z0-9+-]+\/"/.test(r)), `${rows.length}: ${rows.slice(0, 3).map((r) => r.match(/">([^<]+)<\/a>/)[1]).join(', ')}, …`);
  const at = (id) => h.indexOf(`id="${id}"`);
  check('observatory page: the weather and the climate above tonight\'s transits, the best planets below; no "checked" note', at('weather') > 0 && at('weather') < at('tonight') && (at('climate') === -1 || (at('weather') < at('climate') && at('climate') < at('tonight'))) && h.indexOf('The best transiting planets') > at('tonight') && !/Checked \d{4}/.test(h) && /class="hub sortable"/.test(h));
  const kp = OS.page(siteSlug(OD.sites.find((s) => s.id === 'kpno'))), site = JSON.parse(kp.match(/<script type="application\/json" id="esl-site">([\s\S]*?)<\/script>/)[1]);
  check('Kitt Peak: its Clear Sky Chart and its all-sky camera (terms allow it) handed to the page; Maunakea: neither', site.csc && site.csc.key === 'KittAZ' && /cleardarksky\.com\/c\/KittAZcsk\.gif/.test(site.csc.image) && site.cam && /kpasca/.test(site.cam.url)
    && (() => { const k = JSON.parse(h.match(/id="esl-site">([\s\S]*?)<\/script>/)[1]); return !k.csc && !k.cam; })());
  if (OD.climate('kpno')) {
    const C = OD.climate('kpno'), months = (kp.match(/<table class="hub sortable clim-months">[\s\S]*?<\/table>/) || [''])[0].match(/<tr><td data-sort/g) || [];
    check('Kitt Peak\'s climate: words naming the clearest month, a row per month, the file named for the page', months.length === 12 && kp.includes(`The clearest months are ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][C.clearest[0]]}`) && site.climate === 'climate/kpno.json');
  }
  const hub = OS.hub();
  check('the list links every observatory page', OS.entries.every((e) => hub.includes(`href="${e.slug}/"`)));
}
// ---- the survey's planets and their systems' pages: linked both ways, not competing
{
  const { systemSummary } = await import('../tools/seo/survey_pages.mjs');
  const { systemSlug } = await import('../src/site/slugs.js');
  let both = true; const why = [];
  for (const S of D.survey.systems) {
    const sum = systemSummary(S);
    for (const Pl of S.planets) {
      const h = PS.page(planetSlug(Pl.name)).html, title = (h.match(/<title>([^<]*)<\/title>/) || [])[1];
      if (!h.includes(`href="../../survey/${systemSlug(S)}/"`)) { both = false; why.push(`${Pl.name}: no link to its survey page`); }
      if (!sum.html.includes(`href="../../planet/${planetSlug(Pl.name)}/"`)) { both = false; why.push(`survey ${S.host}: no link to ${Pl.name}`); }
      if (title === sum.title || /TESS transit times, ephemeris and transit search/i.test(title)) { both = false; why.push(`${Pl.name}: same title as the survey page`); }
      if (/class="oc"|transit_times\.csv/.test(h)) { both = false; why.push(`${Pl.name}: the survey's O−C or times on the planet page`); }
    }
  }
  check("survey planets: planet page and survey page link each other, with titles of their own", both, why.slice(0, 4).join('; ') || `${D.survey.systems.length} systems`);
}

console.log(ok ? '\nall ok' : '\nFAILURES'); process.exit(ok ? 0 : 1);
