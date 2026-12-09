// Static pages per planet, written into the built site so search engines can index each object (the app's pages
// draw an object only after a query, survey/?system= or search/?planet=):
//   planet/                 every planet page: the survey's planets in a table, the catalogue's by host
//   planet/<slug>/          one planet. Every confirmed planet of the NASA Exoplanet Archive (composite parameters,
//                           catalog-table/nea.json): ephemeris, planet and star with each value's reference, what
//                           the archives hold (published mid-transit times by catalogue, radial velocities by archive,
//                           spectra; archive/tally.json). A transiting planet gets its observing facts (period,
//                           duration, depth, position, the latitudes that see it) and the planner's target (src/plan/
//                           targets.js makeTargets, packed by src/plan/events.js): src/planet/live.js predicts the next
//                           transits and eclipses in the browser with clock.now(), never at build time, and for a site
//                           the altitudes and darkness as the Plan page does. A planet of the ESL survey gets a short
//                           card of our results and a link to its system's page survey/<system>/ (tools/seo/
//                           survey_pages.mjs), which is about our results; this page stays about the planet.
//                           Links into the live app; schema.org Dataset JSON-LD where there are times to download.
//   planet/<slug>/published_times.csv   the published times (timing/, as the Timing tab's "Published times" saves them)
// Read from the built site's data files (or public/ on the dev server), all optional.
// The template is built by Vite like any page (hashed CSS and the site bar's script), so the pages share the site's
// look. Run by vite.config.js after the bundle, before the service worker's manifest; tools/seo/build.mjs then adds
// canonical URLs and the sitemap entries. Plain HTML: the numbers are on the page without JavaScript.
//
//   node tools/seo/planets.mjs [dist]
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nea from '../../src/core/sources/nea.js';
import { readTimingIndex, timingOf, timingCsv, timingSourceById } from '../../src/core/timesources.js';
import { readTally, rvSummary } from '../../src/core/archivetally.js';
import { loadSources, buildTable } from '../../src/core/sources/index.js';
import { makeTargets } from '../../src/plan/targets.js';
import { packTarget, latitudesFor, PLAN_DEFAULTS } from '../../src/plan/events.js';
import { planetSlug, systemSlug } from '../../src/site/slugs.js';
import { hms, dms } from '../../src/search/format.js';

const SITE_NAME = 'Exoplanet Science Lab';
const fin = Number.isFinite;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export { planetSlug, esc };   // src/site/slugs.js: "WASP-12 b" → "wasp-12-b", "TOI-216.01" → "toi-216-01"

/** median +hi −lo with the digits the error asks for (as `pm` in src/survey/main.js, which is DOM code). */
export function pm(p, unit = '') {
  if (!p || !fin(p.median)) return '—';
  const up = p.hi - p.median, dn = p.median - p.lo, e = Math.min(...[up, dn].filter((x) => x > 0));
  if (!fin(e)) return `${+p.median.toPrecision(6)}${unit}`;
  const d = Math.max(0, Math.min(10, 1 - Math.floor(Math.log10(e)))), f = (x) => x.toFixed(d);
  return `${f(p.median)} ${f(up) === f(dn) ? `± ${f(up)}` : `+${f(up)} −${f(dn)}`}${unit}`;
}
const num = (v, d = 2) => (fin(v) ? v.toFixed(d) : '—');
const digits = (err) => Math.max(1, Math.min(10, 1 - Math.floor(Math.log10(err))));
const perText = (e) => `${e.per.toFixed(Math.max(5, Math.min(9, digits(e.per_err))))} ± ${e.per_err.toExponential(1)} d`;
const timed = (P) => !!(P.timing && P.timing.status === 'ok');
const isoDate = (bjd) => new Date((bjd - 2440587.5) * 86400000).toISOString().slice(0, 10);
const appQuery = (v) => encodeURIComponent(v);

// ---- what a page says ------------------------------------------------------------------------------------------------
/** The description of a survey planet the catalogue does not list (search results show about 155 characters). */
export function describe(P, S) {
  const t = timed(P) ? P.timing : null;
  return `${P.name}, a planet candidate of ${S.host}${t ? ` with ${t.n} TESS mid-transit times and a period of ${perText(t.ephemeris)} from the Exoplanet Science Lab survey` : ', in the Exoplanet Science Lab survey of TESS light curves'}. Our full results are on the survey's page of ${S.host}.`;
}

/** [label, value, note, note as HTML (a reference link)] → table rows; null rows and rows without a value are left out. */
function rows(list) {
  return list.filter((r) => r && r[1] != null && r[1] !== '').map(([k, v, note, html]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}${note || html ? `<span class="hint">${note ? esc(note) : ''}${note && html ? ' · ' : ''}${html || ''}</span>` : ''}</td></tr>`).join('\n');
}
const card = (title, body) => `<section class="card"><h2>${esc(title)}</h2>${body}</section>`;
const tableOf = (list) => `<div class="tbl"><table><tbody>\n${rows(list)}\n</tbody></table></div>`;

/** schema.org Dataset for a page with times to download (https://developers.google.com/search/docs/appearance/structured-data/dataset). */
export function datasetLd({ name, description, url, identifier, keywords, dateModified, temporalCoverage, files, technique }) {
  const ld = {
    '@context': 'https://schema.org', '@type': 'Dataset', name, description, url, identifier, keywords,
    creator: { '@type': 'Organization', name: SITE_NAME, url: url.replace(/planet\/[^/]+\/$/, '') },
    isAccessibleForFree: true, measurementTechnique: technique,
    variableMeasured: ['mid-transit time (BJD_TDB)', 'uncertainty of the mid-transit time (days)'],
    dateModified,
    ...(temporalCoverage ? { temporalCoverage } : {}),
    distribution: files.map((f) => ({ '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: url + f })),
  };
  return `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
}

// ---- the catalogue's values ---------------------------------------------------------------------------------------------
const RJ_RE = 11.209, MJ_ME = 317.83;
/** A catalogue value with its errors (rec.e[k] = [below, above]) as text; scale converts the unit. */
function qv(rec, k, unit = '', scale = 1) {
  const v = rec.v[k]; if (!fin(v)) return null;
  const e = rec.e[k];
  if (e && fin(e[0]) && fin(e[1]) && (e[0] > 0 || e[1] > 0)) return pm({ median: v * scale, lo: (v - e[0]) * scale, hi: (v + e[1]) * scale }, unit);
  return `${+(v * scale).toPrecision(5)}${unit}`;
}
/** The reference of a catalogue value, linked to its paper. */
function refOf(rec, k) {
  const r = rec.ref[k]; if (!r) return '';
  const u = rec.refUrl && rec.refUrl[k];
  return u ? `<a href="${esc(u)}" rel="nofollow noopener">${esc(r)}</a>` : esc(r);
}
const qrow = (rec, label, k, unit = '', scale = 1, note = '') => { const v = qv(rec, k, unit, scale); return v ? [label, v, note, refOf(rec, k)] : null; };
const small = (rec) => (fin(rec.v.rp) ? rec.v.rp < 0.4 : fin(rec.v.mass) && rec.v.mass < 0.06);
const year = (jd) => (fin(jd) ? isoDate(jd).slice(0, 4) : '');
const span = (a, b) => (year(a) && year(b) ? (year(a) === year(b) ? year(a) : `${year(a)}–${year(b)}`) : '');
const count = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** Everything a page knows of a planet: { slug, name, host, survey: { P, S } | null, rec (NEA record) | null, tt, rv, sp, timing, target }. */
function facts(entry, D) {
  const name = entry.name, host = entry.host;
  const timing = D.timing ? D.timing.idx.find(name) : null;
  const tt = D.tally ? D.tally.T.timesOf(name) : null;
  const rvBy = D.tally && host ? D.tally.T.rvOf(host) : null;
  const rv = rvBy ? rvSummary(rvBy, D.tally.families) : null;
  const sp = D.tally ? D.tally.T.spectraOf(name) : null;
  const target = D.targets ? D.targets.get(name) || null : null;   // the planner's target: a planet seen to transit, with an ephemeris and a position
  return { ...entry, timing, tt, rvBy, rv: rv && rv.listed ? rv : null, sp, target };
}

/** Title and description of a page. */
export function headOf(F) {
  const P = F.survey && F.survey.P, rec = F.rec;
  // a survey planet is titled as the planet (the survey's page of its system is titled by our results: survey_pages.mjs)
  if (!rec) return { title: `${F.name}: Planet Candidate and Host Star`, desc: describe(P, F.survey.S) };
  const v = rec.v, tr = !!v.transit, times = F.tt && F.tt.unique;
  const title = tr ? (times ? `${F.name}: Transit Times, Ephemeris and Parameters` : `${F.name}: Ephemeris and Parameters`) : (F.rv ? `${F.name}: Orbit, Mass and Radial Velocities` : `${F.name}: Orbit and Parameters`);
  const star = [v.sptype, fin(v.vmag) && `V = ${v.vmag.toFixed(1)}`, fin(v.dist) && `${v.dist < 100 ? v.dist.toFixed(1) : Math.round(v.dist)} pc`].filter(Boolean).join(', ');
  const s = small(rec), size = [fin(v.rp) && (s ? `${(v.rp * RJ_RE).toFixed(2)} R⊕` : `${v.rp.toFixed(2)} RJ`), fin(v.mass) && `${s ? `${(v.mass * MJ_ME).toFixed(1)} M⊕` : `${v.mass.toFixed(2)} MJ`}${/sin/i.test(v.massKind || '') ? ' (M sin i)' : ''}`].filter(Boolean).join(', ');
  const parts = [`${F.name}: ${tr ? 'a transiting planet' : 'a planet'} of ${F.host}${star ? ` (${star})` : ''}${fin(v.per) ? `, P = ${+v.per.toPrecision(8)} d` : ''}${size ? `, ${size}` : ''}${v.method ? `; found by ${v.method.toLowerCase()}${fin(v.year) ? ` in ${v.year}` : ''}` : ''}.`];
  const data = [times && `${count(times, 'published mid-transit time')}${F.tt.tess ? ` (TESS ${F.tt.tess.toLocaleString('en')})` : ''}`, F.rv && `${count(F.rv.distinct, 'radial velocity', 'radial velocities')} in ${count(F.rv.archives, 'archive')}`, F.sp && `${count(F.sp.transmission + F.sp.emission + F.sp.other, 'published spectrum', 'published spectra')}`].filter(Boolean);
  parts.push(data.length ? `${data.join(', ')}. Each value with its reference${times ? '; times as CSV' : ''}.` : 'Each value with its reference.');
  if (F.target) parts.push('Next transits from any observatory.');
  return { title, desc: parts.join(' ') };
}

// The transit-search periodograms of the host as an inline figure: as observed and, where the survey has subtracted the
// known planets' transits at their own mid-times (tools/survey/residual.mjs), what is left; in each the grey line is
// the spectrum and the green one the same without aliases (cleanSpectrum, residualClean). Drawn here so the page shows
// it without a script; the survey's page of the system has the figure with its numbers.
function periodogramFigure(S) {
  const A = S.search && S.search.spectrum, R = S.followup && S.followup.residual, B = R && R.spectrum && R.spectrum.periods ? R.spectrum : null;
  if (!A || !A.periods) return '';
  const pw = 460, H = 210, m = { l: 40, r: 8, t: 22, b: 34 };   // one panel per drawing, one under the other: the card is half a page wide, a phone narrower
  const panel = (sp, clean, x0, title, marks, thr) => {
    const P = sp.periods, lo = Math.log10(Math.min(P[0], P[P.length - 1])), hi = Math.log10(Math.max(P[0], P[P.length - 1])), ys = sp.snr.filter(fin), top = Math.max(8, ...ys) * 1.05;
    const X = (p) => x0 + m.l + ((Math.log10(p) - lo) / (hi - lo)) * (pw - m.l - m.r), Y = (v) => m.t + (1 - Math.max(0, Math.min(v, top)) / top) * (H - m.t - m.b);
    const step = Math.max(1, Math.floor(P.length / 500)), path = (y) => { let d = '', pen = false; for (let i = 0; i < P.length; i += step) { let v = -Infinity; for (let j = i; j < Math.min(P.length, i + step); j++) if (fin(y[j]) && y[j] > v) v = y[j]; if (!fin(v)) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${X(P[i]).toFixed(1)} ${Y(v).toFixed(1)}`; pen = true; } return d; };
    const ticks = [0.5, 1, 2, 5, 10, 20, 30].filter((p) => Math.log10(p) >= lo - 1e-9 && Math.log10(p) <= hi + 1e-9), yt = [0, top / 2 / 1.05, top / 1.05].map((v) => Math.round(v));
    return `<text x="${(x0 + m.l).toFixed(0)}" y="13" font-weight="600">${esc(title)}</text><rect class="ax" x="${(x0 + m.l).toFixed(1)}" y="${m.t}" width="${(pw - m.l - m.r).toFixed(1)}" height="${H - m.t - m.b}"/>`
      + marks.filter((p) => p > 0 && Math.log10(p) >= lo && Math.log10(p) <= hi).map((p) => `<line class="mk" x1="${X(p).toFixed(1)}" x2="${X(p).toFixed(1)}" y1="${m.t}" y2="${H - m.b}"/>`).join('')
      + (thr && thr < top ? `<line class="thr" x1="${(x0 + m.l).toFixed(1)}" x2="${(x0 + pw - m.r).toFixed(1)}" y1="${Y(thr).toFixed(1)}" y2="${Y(thr).toFixed(1)}"/>` : '')
      + `<path class="raw" d="${path(sp.snr)}"/>` + (clean ? `<path class="cln" d="${path(clean)}"/>` : '')
      + ticks.map((p) => `<text x="${X(p).toFixed(1)}" y="${H - m.b + 14}" text-anchor="middle">${p}</text>`).join('') + yt.map((v) => `<text x="${(x0 + m.l - 5).toFixed(1)}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`).join('')
      + `<text x="${(x0 + m.l + (pw - m.l - m.r) / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">Period (d)</text><text transform="translate(${(x0 + 11).toFixed(0)} ${((m.t + H - m.b) / 2).toFixed(0)}) rotate(-90)" text-anchor="middle">SNR</text>`;
  };
  const cleanA = A.snr_clean && A.clean_method ? A.snr_clean : null, known = B ? R.masked.map((k) => k.period) : (S.search.found || []).map((f) => f.per);
  const svg = (inner, label) => `<svg class="oc pg" viewBox="0 0 ${pw} ${H}" role="img" aria-label="${label}">${inner}</svg>`;
  const body = svg(panel(A, cleanA, 0, 'As observed', (S.search.found || []).map((f) => f.per), 0), `Transit-search periodogram of ${esc(S.host)} as observed`) + (B ? svg(panel(B, B.snr_clean || null, 0, 'Known planets subtracted', known, 7.1), `Transit-search periodogram of ${esc(S.host)} with the known planets subtracted`) : '');
  const what = B ? `Top: the periodogram of the TESS light curve of ${esc(S.host)} as observed. Bottom: the same after the transits of ${esc(R.masked.map((k) => k.name || `P ${k.period} d`).join(', ') || 'the known planets')} were subtracted, each at its own measured mid-time; the horizontal line is the search's threshold (SNR 7.1).`
    : `The periodogram of the TESS light curve of ${esc(S.host)} as observed. The known planets' transits have not been subtracted for this star yet.`;
  return `<figure>${body}<figcaption>${what} Grey: the spectrum (signal-to-noise of the best box at each trial period); green: the same without aliases of the signals found; vertical lines: the known periods. What is left after the planets are gone is a list of candidates, not detections.</figcaption></figure>`;
}

// ---- the survey's card: a summary and the way to its system's page ------------------------------------------------------
function surveyCard(P, S, root) {
  const t = timed(P) ? P.timing : null, f = P.fit && P.fit.status === 'ok' ? P.fit.parameters : null;
  const page = `${root}survey/${systemSlug(S)}/`;
  return card('Our TESS results (ESL survey)', `<p class="note">The Exoplanet Science Lab survey times every TESS transit of ${esc(S.host)} on its own and fits them together. The O−C diagram, every time, the fit, the host star's SED and the search for other planets are on <a href="${page}">the survey's page of ${esc(S.host)}</a>.</p>` + tableOf([
    t ? ['Period', perText(t.ephemeris), `${t.n} TESS transits over ${num(t.span_days, 0)} days`] : ['TESS transits timed', String(P.timing ? P.timing.n : 0), 'too few for an ephemeris of our own'],
    t && (Number.isFinite(t.ephemeris.t0_last) ? ['Mid-transit T0 (latest transit)', `${t.ephemeris.t0_last.toFixed(Math.max(5, digits(t.ephemeris.t0_last_err)))} ± ${t.ephemeris.t0_last_err.toFixed(Math.max(5, digits(t.ephemeris.t0_last_err)))} BJD_TDB`]
      : ['Mid-transit T0', `${t.ephemeris.t0.toFixed(Math.max(5, digits(t.ephemeris.t0_err)))} ± ${t.ephemeris.t0_err.toFixed(Math.max(5, digits(t.ephemeris.t0_err)))} BJD_TDB`]),
    f && ['Rp/R★', pm(f.rprs), 'all transits in one fit'],
    t && t.flags && t.flags.length && ['Timing flags', t.flags.join('; '), 'a reason to look, not a detection'],
  ]) + periodogramFigure(S) + `<p><a class="btn" href="${page}">All our results for ${esc(S.host)}</a></p>`);
}

// ---- observing: what does not go stale on the page, the rest computed in the browser (src/planet/live.js) ------------------
const latText = (x) => `${Math.abs(x).toFixed(0)}° ${x >= 0 ? 'N' : 'S'}`;
function observingSection(F, tg, root) {
  const lat = latitudesFor(tg.dec, PLAN_DEFAULTS.minAlt), q = appQuery(F.name);
  const facts = [
    ['Period', `${+tg.per.toPrecision(9)} d`], fin(tg.t14) && ['Duration T14', `${(tg.t14 * 24).toFixed(2)} h`],
    fin(tg.depth) && ['Depth', `${(tg.depth * 1000).toPrecision(3)} ppt`, `${(tg.depth * 1e6).toFixed(0)} ppm`],
    ['Host star (J2000)', `RA ${hms(tg.ra)}, Dec ${dms(tg.dec)}`, `${tg.ra.toFixed(5)}°, ${tg.dec.toFixed(5)}°`],
    fin(tg.mag) && ['Brightness', `${tg.band} = ${tg.mag.toFixed(2)}`],
    ['Seen above 30° from', lat ? `latitudes ${latText(lat[0])} to ${latText(lat[1])}` : 'nowhere', 'where the star culminates at least 30° above the horizon, the planner\'s limit'],
  ];
  const data = JSON.stringify({ target: packTarget(tg), name: F.name }).replace(/</g, '\\u003c');
  return `<section id="observing" class="card"><h2>Observing ${esc(F.name)}</h2>${tableOf(facts)}`
    + `<p class="note">Upcoming transits${tg.t14 > 0 ? ' and secondary eclipses' : ''} are computed in your browser from this ephemeris and the time now, with the planner's code; choose a site for the altitudes and darkness (Sun below −${-PLAN_DEFAULTS.sun}°, star above ${PLAN_DEFAULTS.minAlt}°, ${PLAN_DEFAULTS.base} h of baseline).</p>`
    + `<div class="obs-controls"><label>Site <select id="obs-site" aria-label="Observatory for the altitudes and darkness"><option value="">No site: times only</option></select></label>`
    + `<a class="btn" id="obs-plan" href="${root}plan/?planet=${q}">Open in Plan</a><a class="btn" id="obs-sitepage" href="${root}observatory/" hidden>Tonight from this site</a></div>`
    + `<div id="obs-live" aria-live="polite"><p class="note">Needs JavaScript: or open <a href="${root}plan/?planet=${q}">the planner</a>.</p></div>`
    + `<script type="application/json" id="esl-target">${data}</script></section>`;
}

// ---- the catalogue's sections ---------------------------------------------------------------------------------------------
function catalogueCards(rec, withStar) {
  const v = rec.v, tr = !!v.transit, s = small(rec), cards = [], eph = rec.info.ephemerides && rec.info.ephemerides.best;
  if (fin(v.per)) cards.push(card(tr ? 'Ephemeris and transit' : 'Orbit', (eph && rec.info.ephemerisPaired ? `<p class="note">The period and ${tr ? 'mid-transit time' : 'time of conjunction'} of one paper: the pair with the smallest predicted timing error today, of ${count(rec.info.nEphemerisRefs || 1, 'reference')}.</p>` : '') + tableOf([
    qrow(rec, 'Period', 'per', ' d'),
    qrow(rec, tr ? 'Mid-transit T0' : 'Time of conjunction', 'tmid', ' BJD', 1, [fin(v.tmid) && isoDate(v.tmid), rec.info.tsys].filter(Boolean).join(', ')),
    tr && qrow(rec, 'Duration T14', 't14', ' h', 24), tr && qrow(rec, 'Depth', 'depth', ' %', 100), tr && qrow(rec, 'Rp/R★', 'rprs'),
    qrow(rec, 'a/R★', 'ars'), tr && qrow(rec, 'Impact parameter', 'b'), qrow(rec, 'Inclination', 'inc', '°'),
  ])));
  cards.push(card('Planet', tableOf([
    s ? qrow(rec, 'Radius', 'rp', ' R⊕', RJ_RE) : qrow(rec, 'Radius', 'rp', ' RJ'),
    s ? qrow(rec, /sin/i.test(v.massKind || '') ? 'M sin i' : 'Mass', 'mass', ' M⊕', MJ_ME) : qrow(rec, /sin/i.test(v.massKind || '') ? 'M sin i' : 'Mass', 'mass', ' MJ'),
    qrow(rec, 'Eccentricity', 'ecc'), qrow(rec, 'Argument of periastron ω', 'omega', '°'), qrow(rec, 'RV semi-amplitude K', 'K', ' m/s'),
    qrow(rec, 'Semi-major axis', 'a', ' au'), qrow(rec, 'Equilibrium temperature', 'teq', ' K'), qrow(rec, 'Insolation', 'insol', ' S⊕'),
    ['Discovered', [v.year, v.method, v.facility].filter(Boolean).join(', ')], v.status !== 'Confirmed' && ['Status', v.status],
  ])));
  if (withStar) {
    const ids = rec.hostAliases || [];
    cards.push(card(`Host star: ${rec.host}`, tableOf([
      qrow(rec, 'Effective temperature', 'teff', ' K'), qrow(rec, 'Radius', 'rstar', ' R☉'), qrow(rec, 'Mass', 'mstar', ' M☉'), qrow(rec, 'log g', 'logg'), qrow(rec, '[Fe/H]', 'feh'),
      fin(v.lum) && ['Luminosity', `${+v.lum.toPrecision(3)} L☉`, '', refOf(rec, 'lum')], v.sptype && ['Spectral type', v.sptype],
      fin(v.dist) && ['Distance', `${+v.dist.toPrecision(4)} pc`], ['Magnitudes', [['V', v.vmag], ['G', v.gmag], ['T', v.tmag], ['J', v.jmag], ['K', v.kmag]].filter(([, m]) => fin(m)).map(([b, m]) => `${b} ${m.toFixed(2)}`).join(', ')],
      fin(v.ra) && ['RA, Dec (J2000)', `${v.ra.toFixed(5)}°, ${v.dec >= 0 ? '+' : '−'}${Math.abs(v.dec).toFixed(5)}°`], ids.length && ['Also known as', ids.join(', ')],
    ])));
  }
  return cards;
}
function archiveSection(F, D, root) {
  const out = [], q = appQuery(F.name);
  if (F.timing && F.tt && F.tt.unique) {
    const labels = Object.entries(F.timing.sources).sort((a, b) => b[1] - a[1]).map(([id, n]) => { const s = timingSourceById(id); return `<tr><td>${esc(s ? s.label : id)}</td><td class="n">${n.toLocaleString('en')}</td></tr>`; });
    out.push(`<h2>Published mid-transit times</h2><p>${count(F.tt.unique, 'transit')} with a published time${F.tt.tess != null ? ` (${[['TESS', F.tt.tess], ['Kepler', F.tt.kepler], ['literature', F.tt.literature]].filter(([, n]) => n).map(([k, n]) => `${k} ${n.toLocaleString('en')}`).join(', ')}${F.tt.papers ? `; and ${count(F.tt.papers, 'paper’s reference epoch', 'papers’ reference epochs')}` : ''})` : ''}, ${span(F.tt.first, F.tt.last)}, each transit counted once. <a href="published_times.csv" download>All of them as CSV</a> (BJD_TDB, error, catalogue and paper) · <a href="${root}analyze/?planet=${q}&amp;tt=find">fit them on the Timing tab</a>.</p>`
      + `<div class="tbl"><table><thead><tr><th scope="col">Catalogue</th><th scope="col" class="n">Times listed</th></tr></thead><tbody>${labels.join('')}</tbody></table></div>`);
    if (F.timing.oddEven) { const o = F.timing.oddEven; out.push(`<p class="note">Odd and even transits in our TESS times: depths differ by ${num(Math.abs(o.depth_sigma), 1)}σ, times by ${num(Math.abs(o.dt_sigma), 1)}σ (${o.odd} odd, ${o.even} even windows)${o.flagged ? ': over 3σ, which an eclipsing binary at twice the period would give' : ''}.</p>`); }
  }
  if (F.rv) {
    const labels = D.tally.labels, tr = Object.entries(F.rvBy).sort((a, b) => b[1].n - a[1].n).map(([id, r]) => `<tr><td>${esc(labels[id] || id)}</td><td class="n">${r.n.toLocaleString('en')}</td><td>${span(r.first, r.last)}</td></tr>`);
    out.push(`<h2>Radial velocities of ${esc(F.host)}</h2><p>At least ${count(F.rv.distinct, 'distinct velocity', 'distinct velocities')} in ${count(F.rv.archives, 'archive')} (${F.rv.listed.toLocaleString('en')} listed; the same exposure is often in several). <a href="${root}analyze/?planet=${q}&amp;rv=find">Search and load them</a>, each exposure once.</p>`
      + `<div class="tbl"><table><thead><tr><th scope="col">Archive</th><th scope="col" class="n">Velocities</th><th scope="col">Years</th></tr></thead><tbody>${tr.join('')}</tbody></table></div>`);
  }
  if (F.sp) out.push(`<h2>Published spectra</h2><p>${F.sp.transmission} transmission, ${F.sp.emission} emission${F.sp.other ? `, ${F.sp.other} other` : ''} (${F.sp.points.toLocaleString('en')} points, ${count(F.sp.papers, 'paper')}): ${esc(F.sp.instruments.join(', '))}. Listed by the NASA Exoplanet Archive's atmospheric spectroscopy table; <a href="${root}analyze/atmosphere/">model a spectrum</a> or <a href="${root}analyze/retrieval/">fit one</a>.</p>`);
  return out;
}

/** The <main> of one planet's page; links relative to planet/<slug>/. */
export function planetBody(F, D, slugOf) {
  const P = F.survey && F.survey.P, S = F.survey && F.survey.S, rec = F.rec, v = rec ? rec.v : {}, root = '../../', q = appQuery(F.name), out = [];
  const { desc } = headOf(F);
  const tr = rec ? !!v.transit : true, hasTimes = !!(F.tt && F.tt.unique);
  out.push(`<p class="crumbs"><a href="../">Planets</a> › ${esc(F.host)} › ${esc(F.name)}</p>`,
    `<h1>${esc(F.name)}<small>${esc(headOf(F).title.slice(F.name.length + 2))}${P && P.candidate_of_tess ? ' · a TESS candidate, not a confirmed planet' : ''}</small></h1>`,
    `<p class="lead">${esc(desc)}${rec ? ` Catalogue values: the NASA Exoplanet Archive's composite parameters${D.catalogue.date ? ` (snapshot ${esc(D.catalogue.date)})` : ''}, each from the paper named under it.` : ''}</p>`);
  const links = [
    tr && hasTimes ? [`${root}analyze/?planet=${q}&amp;tt=find`, 'Fit it with the published times'] : [`${root}analyze/?planet=${q}`, 'Open it in the analyzer'],
    F.rv && [`${root}analyze/?planet=${q}&amp;rv=find`, 'Radial velocities'],
    [`${root}search/?planet=${q}`, 'Catalogue entry, all references'],
    tr && [`${root}plan/?planet=${q}`, 'Plan its transits'],
    rec && fin(v.ra) && [`${root}observe/?planet=${q}&amp;host=${appQuery(F.host)}&amp;ra=${v.ra.toFixed(5)}&amp;dec=${v.dec.toFixed(5)}`, 'Sky view'],
    hasTimes && ['published_times.csv', 'Published times (CSV)', true],
    S && [`${root}survey/${systemSlug(S)}/`, `Our TESS results for ${S.host}`],
  ].filter(Boolean);
  out.push(`<div class="links">${links.map(([h, t, dl], i) => `<a class="btn${i ? '' : ' primary'}" href="${h}"${dl ? ' download' : ''}>${esc(t)}</a>`).join('')}</div>`);
  const cards = [...(rec ? catalogueCards(rec, true) : []), ...(P ? [surveyCard(P, S, root)] : [])];
  if (cards.length) out.push(`<div class="grid">${cards.join('\n')}</div>`);
  if (F.target) out.push(observingSection(F, F.target, root));
  if (rec) out.push(...archiveSection(F, D, root));
  const others = D.byHost.get(hostKey(F.host)).filter((o) => o.slug !== F.slug);
  if (others.length) out.push(`<h2>Other planets of ${esc(F.host)}</h2><p>${others.map((o) => `<a href="../${o.slug}/">${esc(o.name)}</a>`).join(' · ')}</p>`);
  const built = [S && `survey built ${S.built} (${S.version})`, rec && D.catalogue.date && `catalogue ${D.catalogue.date}`, D.tally && D.tally.T.built && `archive counts ${D.tally.T.built}`, D.timing && hasTimes && `published times ${D.timing.idx.built}`].filter(Boolean);
  out.push(`<p class="note">${built.length ? `Built from: ${built.join('; ')}. ` : ''}<a href="../">All planet pages</a>${rec ? ` · <a href="${esc(nea.planetUrl(rec))}" rel="noopener">${esc(F.name)} at the NASA Exoplanet Archive</a>` : ''}</p>`);
  if (rec) out.push(`<p class="note">${esc(nea.acknowledgement)}</p>`);
  return out.join('\n');
}

/** The <main> of planet/: the survey's planets in a table, then every planet by host. */
export function hubBody(D, entries) {
  const out = [], n = entries.length;
  out.push(`<h1>Planet pages<small>Ephemerides, transit times and parameters of every known exoplanet</small></h1>`,
    `<p class="lead">${n.toLocaleString('en')} planets, one page each: the catalogue's ephemeris, planet and star with each value's reference, the published mid-transit times (as CSV), and what the archives hold of radial velocities and spectra. A transiting planet's page predicts its next transits for any observatory, in your browser; the <a href="../observatory/">observatory pages</a> list tonight's transits from each site. Planets of the ESL survey link to our own TESS results. To search, filter and compare them, use <a href="../search/">Search</a>.</p>`);
  if (D.survey) {
    const tr = D.survey.systems.flatMap((S) => S.planets.map((P) => { const t = timed(P) ? P.timing : null; return `<tr><td><a href="${D.slugOf.get(P.name)}/">${esc(P.name)}</a>${P.candidate_of_tess ? ' <span class="note">(candidate)</span>' : ''}</td><td><a href="../survey/${systemSlug(S)}/">${esc(S.host)}</a></td><td class="n">${t ? t.ephemeris.per.toFixed(6) : '—'}</td><td class="n">${P.timing ? P.timing.n : 0}</td><td>${t && t.flags.length ? esc(t.flags.join('; ')) : '—'}</td></tr>`; }));
    out.push(`<h2>The ESL survey (built ${esc(D.survey.index.built)})</h2><p class="note">Our own TESS transit times, ephemeris, O−C and global fit are on each system's survey page.</p>`,
      `<div class="tbl"><table class="hub"><thead><tr><th scope="col">Planet</th><th scope="col">System (our results)</th><th scope="col" class="n">Period (d)</th><th scope="col" class="n">TESS transits</th><th scope="col">Timing flags</th></tr></thead><tbody>\n${tr.join('\n')}\n</tbody></table></div>`);
  }
  const groups = new Map();
  for (const e of [...entries].sort((a, b) => a.host.localeCompare(b.host, 'en', { numeric: true }) || a.name.localeCompare(b.name, 'en', { numeric: true }))) {
    const c = e.host[0].toUpperCase(), k = /[A-Z]/.test(c) ? c : '0–9';
    if (!groups.has(k)) groups.set(k, new Map());
    const g = groups.get(k); if (!g.has(e.host)) g.set(e.host, []); g.get(e.host).push(e);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === '0–9' ? -1 : b === '0–9' ? 1 : a.localeCompare(b)));
  out.push(`<h2>Every planet, by host star</h2><p class="letters">${keys.map((k) => `<a href="#h-${k === '0–9' ? '0' : k}">${k}</a>`).join(' ')}</p>`);
  for (const k of keys) {
    out.push(`<h3 id="h-${k === '0–9' ? '0' : k}">${k}</h3><ul class="hosts">${[...groups.get(k)].map(([h, list]) => `<li><span>${esc(h)}</span> ${list.map((e) => `<a href="${e.slug}/">${esc(e.name.startsWith(h + ' ') ? e.name.slice(h.length + 1) : e.name)}</a>`).join(' ')}</li>`).join('')}</ul>`);
  }
  return out.join('\n');
}

// ---- the data, and the pages ---------------------------------------------------------------------------------------------
const hostKey = (s) => String(s || '').toLowerCase().replace(/[\s\-_.']/g, '');
const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

/** The survey's results as compile.mjs wrote them, from a folder holding index.json and systems/ (dist/survey or public/survey). */
export function readSurvey(dir) {
  const index = readJson(join(dir, 'index.json'));
  return index ? { index, systems: index.systems.map((e) => readJson(join(dir, 'systems', `${e.tic}.json`))).filter(Boolean) } : null;
}

/**
 * The planner's targets (src/plan/targets.js makeTargets on the archive's and the TESS candidates' snapshots, the
 * best-timed ephemerides, as the Plan page builds them): every target, and those its default filters keep.
 */
export async function readPlanTargets(dir) {
  const ok = ['nea', 'toi'].every((id) => existsSync(join(dir, 'catalog-table', `${id}.json`)));
  if (!ok) return null;
  const loaded = await loadSources(async (f) => JSON.parse(readFileSync(join(dir, f), 'utf8')), ['nea', 'toi']);
  return makeTargets(buildTable(loaded).rows, PLAN_DEFAULTS.eph);
}

/** Every file the pages read, from the built site (dist/) or public/: { survey, catalogue, timing, tally, targets }, each null when absent. */
export async function readSiteData(dir) {
  const neaJson = readJson(join(dir, 'catalog-table', 'nea.json')), tim = readJson(join(dir, 'timing', 'index.json')), tal = readJson(join(dir, 'archive', 'tally.json'));
  const shards = new Map(), plan = await readPlanTargets(dir);
  return {
    planTargets: plan,
    targets: plan ? new Map(plan.filter((t) => t.cat === 'nea').map((t) => [t.name, t])) : null,
    survey: readSurvey(join(dir, 'survey')),
    catalogue: neaJson ? { date: neaJson.date, records: nea.records(neaJson).records } : null,
    timing: tim ? { raw: tim, idx: readTimingIndex(tim), shard: (k) => { if (!shards.has(k)) shards.set(k, readJson(join(dir, 'timing', `s${k}.json`))); return shards.get(k); } } : null,
    tally: tal ? { T: readTally(tal), families: Object.fromEntries(tal.sources.map((x) => [x.id, x.family])), labels: Object.fromEntries(tal.sources.map((x) => [x.id, x.short])) } : null,
  };
}

/**
 * The pages from the template and the data: { entries: [{ slug, name, host }], hub(), page(slug) -> { html, files: { name: text } } | null }.
 * Pages are rendered when asked for (the dev server asks for one at a time).
 */
export function planetSite(tpl, data, siteUrl = '') {
  const site = siteUrl ? (siteUrl.endsWith('/') ? siteUrl : siteUrl + '/') : '';
  const bySlug = new Map(), add = (name, host, kind, val) => {
    const slug = planetSlug(name);
    if (!slug) throw new Error(`planet pages: "${name}" has no address`);
    const e = bySlug.get(slug) || { slug, name, host, survey: null, rec: null };
    if (e[kind]) throw new Error(`planet pages: "${name}" and "${e.name}" share the address planet/${slug}/`);
    e[kind] = val; bySlug.set(slug, e);
  };
  if (data.catalogue) for (const r of data.catalogue.records) add(r.name, r.host, 'rec', r);
  if (data.survey) for (const S of data.survey.systems) for (const P of S.planets) add(P.name, S.host, 'survey', { P, S });
  const entries = [...bySlug.values()], byHost = new Map(), slugOf = new Map(entries.map((e) => [e.name, e.slug]));
  for (const e of entries) { const k = hostKey(e.host); if (!byHost.has(k)) byHost.set(k, []); byHost.get(k).push(e); }
  for (const l of byHost.values()) l.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const D = { ...data, byHost, slugOf };
  const page = (slug) => {
    const e = bySlug.get(slug); if (!e) return null;
    const F = facts(e, D), { title, desc } = headOf(F), url = `${site}planet/${slug}/`, files = {};
    if (F.timing && F.tt && F.tt.unique && data.timing) { const sh = data.timing.shard(F.timing.shard); if (sh) { const times = timingOf(data.timing.raw, sh, F.timing.name); if (times.length) files['published_times.csv'] = timingCsv(F.name, times); } }
    const ids = e.rec ? e.rec.hostAliases || [] : e.survey ? [`TIC ${e.survey.S.tic}`] : [];
    const ld = Object.keys(files).length ? datasetLd({
      name: `${F.name}: published mid-transit times`,
      description: `${desc} The published mid-transit times of each catalogue (TESS, Kepler and the literature), in BJD_TDB with their errors, each transit once, with the catalogue and paper of each time.`,
      url: site ? url : `planet/${slug}/`, identifier: ids, keywords: [F.name, F.host, 'exoplanet', 'transit times', 'ephemeris', 'mid-transit times', 'O-C', 'TESS'],
      dateModified: (data.timing && data.timing.idx.built) || '',
      temporalCoverage: F.tt && fin(F.tt.first) && fin(F.tt.last) ? `${isoDate(F.tt.first)}/${isoDate(F.tt.last)}` : '',
      files: Object.keys(files), technique: 'Transit photometry',
    }) : '';
    const head = [ogTags(site, url, `${title} · ${SITE_NAME}`, desc), ld].filter(Boolean).join('\n');
    return { html: setMain(setHead(deeper(tpl), { title: `${title} · ${SITE_NAME}`, desc, extra: head }), planetBody(F, D, slugOf)), files };
  };
  return { entries, page, hub: () => setMain(tpl, hubBody(D, entries)) };
}

// ---- writing them -----------------------------------------------------------------------------------------------------
export const setHead = (html, { title, desc, extra = '' }) => html
  .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
  .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`)
  .replace('</head>', extra ? extra + '\n</head>' : '</head>');
export const setMain = (html, body) => html.replace(/(<main id="[a-z]+">)[\s\S]*?(<\/main>)/, `$1\n${body}\n$2`);
/** The template one folder deeper: its relative links to the site get one more ../ */
export const deeper = (html) => html.replace(/((?:href|src|content)=")\.\.\//g, '$1../../');

/** Link-preview tags, absolute (only with SITE_URL; tools/seo/build.mjs adds the canonical URL). */
export const ogTags = (site, url, title, desc, image = 'search') => (site ? [`<meta property="og:type" content="website">`, `<meta property="og:site_name" content="${SITE_NAME}">`,
  `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`, `<meta property="og:url" content="${esc(url)}">`,
  `<meta property="og:image" content="${esc(site + `home/${image}.webp`)}">`, `<meta property="og:image:width" content="960">`, `<meta property="og:image:height" content="480">`,
  `<meta name="twitter:card" content="summary_large_image">`].join('\n') : '');

export async function buildPlanetPages(dist = 'dist', siteUrl = process.env.SITE_URL, data = null) {
  const tplFile = join(dist, 'planet', 'index.html');
  if (!existsSync(tplFile)) { console.log('planet pages: no template in ' + dist); return []; }
  const t0 = Date.now(), S = planetSite(readFileSync(tplFile, 'utf8'), data || await readSiteData(dist), siteUrl);
  // a page of a planet no longer listed must not linger (a fresh build starts empty; this is for reruns on dist)
  const keep = new Set(S.entries.map((e) => e.slug));
  for (const d of readdirSync(join(dist, 'planet'), { withFileTypes: true })) if (d.isDirectory() && !keep.has(d.name)) rmSync(join(dist, 'planet', d.name), { recursive: true });
  let bytes = 0, files = 0;
  for (const e of S.entries) {
    const p = S.page(e.slug), dir = join(dist, 'planet', e.slug); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), p.html); bytes += p.html.length;
    for (const [f, text] of Object.entries(p.files)) { writeFileSync(join(dir, f), text); bytes += text.length; files++; }
  }
  writeFileSync(tplFile, S.hub());
  console.log(`planet pages: ${S.entries.length} pages and ${files} CSV files (${(bytes / 1e6).toFixed(1)} MB) in ${dist}/planet/, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return S.entries.map((e) => `planet/${e.slug}/`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildPlanetPages(process.argv[2] || 'dist');
