// Static pages per planet, written into the built site so search engines can index each object (the app's pages
// draw an object only after a query, survey/?system= or search/?planet=):
//   planet/                 every planet page: the survey's planets in a table, the catalogue's by host
//   planet/<slug>/          one planet. Every confirmed planet of the NASA Exoplanet Archive (composite parameters,
//                           catalog-table/nea.json): ephemeris, planet and star with each value's reference, what
//                           the archives hold (published mid-transit times by catalogue, radial velocities by archive,
//                           spectra; archive/tally.json). A planet of the ESL survey (survey/) adds our TESS
//                           ephemeris, global fit, SED fit of the star, O−C figure (inline SVG) and every time.
//                           Links into the live app; schema.org Dataset JSON-LD where there are times to download.
//   planet/<slug>/published_times.csv   the published times (timing/, as the Timing tab's "Published times" saves them)
//   planet/<slug>/transit_times.csv     the survey's own times and O−C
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

const SITE_NAME = 'Exoplanet Science Lab';
const fin = Number.isFinite;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The address of a planet's page: "WASP-12 b" → "wasp-12-b", "TOI-216.01" → "toi-216-01". */
export const planetSlug = (name) => String(name).toLowerCase().normalize('NFKD').replace(/['’]/g, '').replace(/[^a-z0-9+]+/g, '-').replace(/^-+|-+$/g, '');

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
/** The page's description (search results show about 155 characters). */
export function describe(P, S) {
  const t = P.timing && P.timing.status === 'ok' ? P.timing : null, f = P.fit && P.fit.status === 'ok' ? P.fit : null;
  const parts = [];
  if (t) parts.push(`${t.n} TESS mid-transit times of ${P.name} (${t.sectors} sector${t.sectors > 1 ? 's' : ''}, ${isoDate(t.oc[0].t).slice(0, 4)}–${isoDate(t.oc[t.oc.length - 1].t).slice(0, 4)}) and the ephemeris through them: P = ${perText(t.ephemeris)}`);
  else return `${P.name}, a planet of ${S.host}, in the Exoplanet Science Lab survey of TESS light curves: ${P.timing ? `${P.timing.n} TESS transit time${P.timing.n === 1 ? '' : 's'}, too few for an ephemeris` : 'no TESS transit times yet'}; the host star from its magnitudes.`;
  parts.push(f ? `O−C, a global transit fit (Rp/R★ ${pm(f.parameters.rprs)}) and the host star` : 'O−C diagram and the host star');
  return parts.join('; ') + '. Times as CSV.';
}

/** [label, value, note, note as HTML (a reference link)] → table rows; null rows and rows without a value are left out. */
function rows(list) {
  return list.filter((r) => r && r[1] != null && r[1] !== '').map(([k, v, note, html]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}${note || html ? `<span class="hint">${note ? esc(note) : ''}${note && html ? ' · ' : ''}${html || ''}</span>` : ''}</td></tr>`).join('\n');
}
const card = (title, body) => `<section class="card"><h2>${esc(title)}</h2>${body}</section>`;
const tableOf = (list) => `<div class="tbl"><table><tbody>\n${rows(list)}\n</tbody></table></div>`;

/** O−C against the linear ephemeris as an inline SVG (colours from the site's tokens through planet.css). */
export function ocSvg(oc, name) {
  const W = 720, H = 300, L = 62, R = 14, T = 14, B = 42, x = oc.map((r) => r.t - 2457000);
  const lo = Math.min(...oc.map((r) => r.oc_min - r.err_min)), hi = Math.max(...oc.map((r) => r.oc_min + r.err_min));
  const pad = (hi - lo) * 0.08 || 1, y0 = Math.min(lo - pad, -pad), y1 = Math.max(hi + pad, pad);
  const xa = Math.min(...x), xb = Math.max(...x), xs = (xb - xa) * 0.04 || 1, x0 = xa - xs, x1 = xb + xs;
  const X = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R), Y = (v) => T + ((y1 - v) / (y1 - y0)) * (H - T - B);
  const ticks = (a, b, n) => { const s = 10 ** Math.floor(Math.log10((b - a) / n)), m = [1, 2, 5, 10].find((k) => (b - a) / (k * s) <= n) * s, out = []; for (let v = Math.ceil(a / m) * m; v <= b; v += m) out.push(+v.toPrecision(12)); return out; };
  const f = (v) => v.toFixed(1);
  const g = [`<svg class="oc" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Observed minus calculated mid-transit times of ${name} against the linear ephemeris, from TESS`)}" xmlns="http://www.w3.org/2000/svg">`,
    `<rect class="ax" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/>`, `<line class="zero" x1="${L}" x2="${W - R}" y1="${f(Y(0))}" y2="${f(Y(0))}"/>`];
  for (const v of ticks(x0, x1, 6)) g.push(`<text x="${f(X(v))}" y="${H - B + 16}" text-anchor="middle">${v}</text>`);
  for (const v of ticks(y0, y1, 5)) g.push(`<text x="${L - 6}" y="${f(Y(v) + 4)}" text-anchor="end">${v}</text>`);
  g.push(`<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">Time (BJD_TDB − 2457000)</text>`, `<text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">O−C (min)</text>`);
  oc.forEach((r, i) => g.push(`<line class="eb" x1="${f(X(x[i]))}" x2="${f(X(x[i]))}" y1="${f(Y(r.oc_min - r.err_min))}" y2="${f(Y(r.oc_min + r.err_min))}"/><circle class="pt" cx="${f(X(x[i]))}" cy="${f(Y(r.oc_min))}" r="2.6"/>`));
  return g.join('\n') + '\n</svg>';
}

/** CSV of the transit times on a page. */
export function timesCsv(P) {
  const t = P.timing, e = t.ephemeris;
  return `# ${P.name}: mid-transit times from TESS light curves, Exoplanet Science Lab survey (built ${t.built})\n`
    + `# linear ephemeris: T0 = ${e.t0} +- ${e.t0_err} BJD_TDB, P = ${e.per} +- ${e.per_err} d; O-C against it\n`
    + 'epoch,bjd_tdb,err_min,oc_min,sector\n' + t.oc.map((r) => [r.epoch, r.t, r.err_min, r.oc_min, r.sector].join(',')).join('\n') + '\n';
}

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

/** Everything a page knows of a planet: { slug, name, host, survey: { P, S } | null, rec (NEA record) | null, tt, rv, sp, timing }. */
function facts(entry, D) {
  const name = entry.name, host = entry.host;
  const timing = D.timing ? D.timing.idx.find(name) : null;
  const tt = D.tally ? D.tally.T.timesOf(name) : null;
  const rvBy = D.tally && host ? D.tally.T.rvOf(host) : null;
  const rv = rvBy ? rvSummary(rvBy, D.tally.families) : null;
  const sp = D.tally ? D.tally.T.spectraOf(name) : null;
  return { ...entry, timing, tt, rvBy, rv: rv && rv.listed ? rv : null, sp };
}

/** Title and description of a page. */
export function headOf(F) {
  const P = F.survey && F.survey.P, rec = F.rec;
  if (P && timed(P)) return { title: `${F.name}: Transit Times, Ephemeris and Fit`, desc: describe(P, F.survey.S) };
  if (!rec) return { title: `${F.name}: TESS Transits and Host Star`, desc: describe(P, F.survey.S) };
  const v = rec.v, tr = !!v.transit, times = F.tt && F.tt.unique;
  const title = tr ? (times ? `${F.name}: Transit Times, Ephemeris and Parameters` : `${F.name}: Ephemeris and Parameters`) : (F.rv ? `${F.name}: Orbit, Mass and Radial Velocities` : `${F.name}: Orbit and Parameters`);
  const star = [v.sptype, fin(v.vmag) && `V = ${v.vmag.toFixed(1)}`, fin(v.dist) && `${v.dist < 100 ? v.dist.toFixed(1) : Math.round(v.dist)} pc`].filter(Boolean).join(', ');
  const s = small(rec), size = [fin(v.rp) && (s ? `${(v.rp * RJ_RE).toFixed(2)} R⊕` : `${v.rp.toFixed(2)} RJ`), fin(v.mass) && `${s ? `${(v.mass * MJ_ME).toFixed(1)} M⊕` : `${v.mass.toFixed(2)} MJ`}${/sin/i.test(v.massKind || '') ? ' (M sin i)' : ''}`].filter(Boolean).join(', ');
  const parts = [`${F.name}: ${tr ? 'a transiting planet' : 'a planet'} of ${F.host}${star ? ` (${star})` : ''}${fin(v.per) ? `, P = ${+v.per.toPrecision(8)} d` : ''}${size ? `, ${size}` : ''}${v.method ? `; found by ${v.method.toLowerCase()}${fin(v.year) ? ` in ${v.year}` : ''}` : ''}.`];
  const data = [times && `${count(times, 'published mid-transit time')}${F.tt.tess ? ` (TESS ${F.tt.tess.toLocaleString('en')})` : ''}`, F.rv && `${count(F.rv.distinct, 'radial velocity', 'radial velocities')} in ${count(F.rv.archives, 'archive')}`, F.sp && `${count(F.sp.transmission + F.sp.emission + F.sp.other, 'published spectrum', 'published spectra')}`].filter(Boolean);
  parts.push(data.length ? `${data.join(', ')}. Each value with its reference${times ? '; times as CSV' : ''}.` : 'Each value with its reference.');
  return { title, desc: parts.join(' ') };
}

// ---- the survey's sections ------------------------------------------------------------------------------------------------
function surveyCards(P, S) {
  const t = timed(P) ? P.timing : null, f = P.fit && P.fit.status === 'ok' ? P.fit : null, s = S.star && S.star.status === 'ok' ? S.star : null, cards = [];
  if (t) {
    const e = t.ephemeris, qd = t.quadratic, pr = t.periodic;
    cards.push(card('Ephemeris from TESS (ESL survey)', `<p class="note">${t.n} transits in ${t.sectors} sector${t.sectors > 1 ? 's' : ''} over ${num(t.span_days, 0)} days, each timed on its own with the transit's shape held fixed.</p>` + tableOf([
      ['Period', perText(e), t.catalogue && fin(t.catalogue.d_per_sigma) ? `${Math.abs(t.catalogue.d_per_sigma).toFixed(1)}σ from the catalogue's` : ''],
      ['Mid-transit T0', `${e.t0.toFixed(Math.max(5, digits(e.t0_err)))} ± ${e.t0_err.toFixed(Math.max(5, digits(e.t0_err)))} BJD_TDB`, `${isoDate(e.t0)}, at the weighted mean epoch`],
      ['χ² per degree of freedom', num(e.chi2r, 2), e.scaled ? 'the ephemeris errors are scaled by its square root' : ''],
      ['Scatter of O−C', `${num(t.rms_min, 2)} min`, `median error ${num(t.median_err_min, 2)} min`],
      qd && ['Change of period', `${num(qd.dPdt_ms_yr, 1)} ± ${num(qd.err_ms_yr, 1)} ms/yr`, `ΔBIC ${num(qd.d_bic, 1)} against a constant period`],
      pr && ['Strongest period in O−C', `${num(pr.period_days, 1)} d, ${num(pr.amp_min, 2)} ± ${num(pr.amp_err_min, 2)} min`, `false-alarm probability ${pr.fap < 1e-3 ? pr.fap.toExponential(0) : num(pr.fap, 3)}${pr.alias_risk ? '; may be an alias of the sectors' : ''}`],
    ])));
  } else if (P.timing) cards.push(card('Ephemeris from TESS (ESL survey)', `<p class="note">${P.timing.n} transit time${P.timing.n === 1 ? '' : 's'} kept: too few for an ephemeris of our own.</p>`));
  if (f) {
    const p = f.parameters;
    cards.push(card('All transits in one fit (ESL survey)', `<p class="note">${f.windows} transits, ${f.points.toLocaleString('en')} points. a/R★ is not fitted: it follows from Kepler's law with the star's mass and radius.${f.converged ? '' : ' The sampler did not converge: the uncertainties are approximate.'}</p>` + tableOf([
      ['Rp/R★', pm(p.rprs)], ['Transit depth', pm(p.depth_ppm, ' ppm'), '(Rp/R★)²'], ['Inclination', pm(p.inc, '°')], ['Impact parameter', pm(p.b)],
      ['a/R★', pm(p.ars), "from Kepler's law"], ['Duration T14', pm(p.t14_h, ' h')], ['Stellar density', pm(p.rho_star, ' g cm⁻³')],
    ])));
  }
  if (s) {
    const p = s.parameters, c = s.catalogue || {};
    cards.push(card(`Host star: ${S.host} (ESL survey)`, `<p class="note">Fitted to ${s.bands.length} catalogue magnitudes with PHOENIX model atmospheres and Gaia's parallax.</p>` + tableOf([
      ['Effective temperature', pm(p.teff, ' K'), fin(c.teff) ? `catalogue ${c.teff} K` : ''], p.rstar && ['Radius', pm(p.rstar, ' R☉'), fin(c.rad) ? `catalogue ${c.rad} R☉` : ''],
      p.dist_pc && ['Distance', pm(p.dist_pc, ' pc'), "from Gaia's parallax"], ['TESS Input Catalog', `TIC ${S.tic}`], s.ids && s.ids.gaia && ['Gaia DR3', s.ids.gaia],
    ])));
  }
  return cards;
}
function surveyTimes(P, S, root) {
  const t = P.timing;
  return [`<h2>O−C diagram (ESL survey)</h2><figure>${ocSvg(t.oc, P.name)}<figcaption>Each TESS transit's measured mid-time minus the survey's linear ephemeris, with its 1σ error. <a href="${root}survey/?system=${appQuery(S.host)}">On the survey page</a> each point opens the photometry it was measured from.</figcaption></figure>`,
    `<h2>Mid-transit times from TESS (ESL survey)</h2><p class="note">${t.n} times in BJD_TDB (<a href="transit_times.csv" download>CSV</a>); O−C against the survey's ephemeris.</p>`,
    `<div class="times"><table><thead><tr><th scope="col" class="n">Epoch</th><th scope="col" class="n">Mid-transit (BJD_TDB)</th><th scope="col" class="n">Error (min)</th><th scope="col" class="n">O−C (min)</th><th scope="col" class="n">Sector</th></tr></thead><tbody>\n`
    + t.oc.map((r) => `<tr><td class="n">${r.epoch}</td><td class="n">${r.t.toFixed(5)}</td><td class="n">${r.err_min.toFixed(2)}</td><td class="n">${r.oc_min.toFixed(2)}</td><td class="n">${r.sector}</td></tr>`).join('\n') + '\n</tbody></table></div>'];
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
  const st = timed(P || {}), { desc } = headOf(F);
  const tr = rec ? !!v.transit : true, hasTimes = !!(F.tt && F.tt.unique);
  out.push(S ? `<p class="crumbs"><a href="${root}survey/">Survey</a> › <a href="${root}survey/?system=${appQuery(S.host)}">${esc(S.host)}</a> › ${esc(F.name)}</p>` : `<p class="crumbs"><a href="../">Planets</a> › ${esc(F.host)} › ${esc(F.name)}</p>`,
    `<h1>${esc(F.name)}<small>${esc(headOf(F).title.slice(F.name.length + 2))}${P && P.candidate_of_tess ? ' · a TESS candidate, not a confirmed planet' : ''}</small></h1>`,
    `<p class="lead">${esc(desc)} ${S ? `Our own results come from the <a href="${root}survey/">${SITE_NAME} survey</a>, the same way for every star with transits in TESS.` : ''}${rec ? ` Catalogue values: the NASA Exoplanet Archive's composite parameters${D.catalogue.date ? ` (snapshot ${esc(D.catalogue.date)})` : ''}, each from the paper named under it.` : ''}</p>`);
  const links = [
    S && [`${root}survey/?system=${appQuery(S.host)}`, "Survey: interactive figures and each transit's photometry"],
    tr && hasTimes ? [`${root}analyze/?planet=${q}&amp;tt=find`, 'Fit it with the published times'] : [`${root}analyze/?planet=${q}`, 'Open it in the analyzer'],
    F.rv && [`${root}analyze/?planet=${q}&amp;rv=find`, 'Radial velocities'],
    [`${root}search/?planet=${q}`, 'Catalogue entry, all references'],
    tr && [`${root}plan/?planet=${q}`, 'Plan its transits'],
    rec && fin(v.ra) && [`${root}observe/?planet=${q}&amp;host=${appQuery(F.host)}&amp;ra=${v.ra.toFixed(5)}&amp;dec=${v.dec.toFixed(5)}`, 'Sky view'],
    st && ['transit_times.csv', 'Survey times (CSV)', true], hasTimes && ['published_times.csv', 'Published times (CSV)', true],
  ].filter(Boolean);
  out.push(`<div class="links">${links.map(([h, t, dl], i) => `<a class="btn${i ? '' : ' primary'}" href="${h}"${dl ? ' download' : ''}>${esc(t)}</a>`).join('')}</div>`);
  if (st && P.timing.flags && P.timing.flags.length) out.push(`<p class="flag">Timing: ${esc(P.timing.flags.join('; '))}. A candidate for follow-up, not a detection of a companion: no dynamical model has been fitted.</p>`);
  const surveyStar = S && S.star && S.star.status === 'ok';
  const cards = [...(P ? surveyCards(P, S) : []), ...(rec ? catalogueCards(rec, !surveyStar) : [])];
  if (cards.length) out.push(`<div class="grid">${cards.join('\n')}</div>`);
  if (rec) out.push(...archiveSection(F, D, root));
  if (st) out.push(...surveyTimes(P, S, root));
  const others = D.byHost.get(hostKey(F.host)).filter((o) => o.slug !== F.slug);
  if (others.length) out.push(`<h2>Other planets of ${esc(F.host)}</h2><p>${others.map((o) => `<a href="../${o.slug}/">${esc(o.name)}</a>`).join(' · ')}</p>`);
  const built = [S && `survey built ${S.built} (${S.version}; <a href="${root}docs/guide/validation.html#the-survey-our-own-ephemerides-stars-global-fits-and-search">how it is checked</a>)`, rec && D.catalogue.date && `catalogue ${D.catalogue.date}`, D.tally && D.tally.T.built && `archive counts ${D.tally.T.built}`, D.timing && hasTimes && `published times ${D.timing.idx.built}`].filter(Boolean);
  out.push(`<p class="note">${built.length ? `Built from: ${built.join('; ')}. ` : ''}<a href="../">All planet pages</a>${rec ? ` · <a href="${esc(nea.planetUrl(rec))}" rel="noopener">${esc(F.name)} at the NASA Exoplanet Archive</a>` : ''}</p>`);
  if (rec) out.push(`<p class="note">${esc(nea.acknowledgement)}</p>`);
  return out.join('\n');
}

/** The <main> of planet/: the survey's planets in a table, then every planet by host. */
export function hubBody(D, entries) {
  const out = [], n = entries.length;
  out.push(`<h1>Planet pages<small>Ephemerides, transit times and parameters of every known exoplanet</small></h1>`,
    `<p class="lead">${n.toLocaleString('en')} planets, one page each: the catalogue's ephemeris, planet and star with each value's reference, the published mid-transit times (as CSV), and what the archives hold of radial velocities and spectra. Planets of the ESL survey add our own TESS ephemeris, O−C and fit. To search, filter and compare them, use <a href="../search/">Search</a>.</p>`);
  if (D.survey) {
    const tr = D.survey.systems.flatMap((S) => S.planets.map((P) => { const t = timed(P) ? P.timing : null; return `<tr><td><a href="${D.slugOf.get(P.name)}/">${esc(P.name)}</a>${P.candidate_of_tess ? ' <span class="note">(candidate)</span>' : ''}</td><td>${esc(S.host)}</td><td class="n">${t ? t.ephemeris.per.toFixed(6) : '—'}</td><td class="n">${P.timing ? P.timing.n : 0}</td><td>${t && t.flags.length ? esc(t.flags.join('; ')) : '—'}</td></tr>`; }));
    out.push(`<h2>The ESL survey (built ${esc(D.survey.index.built)})</h2><p class="note">Our own TESS transit times, ephemeris, O−C and global fit; interactive on the <a href="../survey/">Survey</a> page.</p>`,
      `<div class="tbl"><table class="hub"><thead><tr><th scope="col">Planet</th><th scope="col">Star</th><th scope="col" class="n">Period (d)</th><th scope="col" class="n">TESS transits</th><th scope="col">Timing flags</th></tr></thead><tbody>\n${tr.join('\n')}\n</tbody></table></div>`);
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

/** Every file the pages read, from the built site (dist/) or public/: { survey, catalogue, timing, tally }, each null when absent. */
export function readSiteData(dir) {
  const neaJson = readJson(join(dir, 'catalog-table', 'nea.json')), tim = readJson(join(dir, 'timing', 'index.json')), tal = readJson(join(dir, 'archive', 'tally.json'));
  const shards = new Map();
  return {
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
    const P = e.survey && e.survey.P;
    if (P && timed(P)) files['transit_times.csv'] = timesCsv(P);
    if (F.timing && F.tt && F.tt.unique && data.timing) { const sh = data.timing.shard(F.timing.shard); if (sh) { const times = timingOf(data.timing.raw, sh, F.timing.name); if (times.length) files['published_times.csv'] = timingCsv(F.name, times); } }
    const ids = e.rec ? e.rec.hostAliases || [] : e.survey ? [`TIC ${e.survey.S.tic}`] : [];
    const ld = Object.keys(files).length ? datasetLd({
      name: `${F.name}: mid-transit times${files['transit_times.csv'] ? ' and ephemeris from TESS' : ''}`,
      description: `${desc} ${files['published_times.csv'] ? 'The published mid-transit times of each catalogue (TESS, Kepler and the literature), in BJD_TDB with their errors, each transit once, with the catalogue and paper of each time. ' : ''}${files['transit_times.csv'] ? 'The Exoplanet Science Lab survey\'s own TESS mid-transit times with their O−C against its linear ephemeris.' : ''}`.trim(),
      url: site ? url : `planet/${slug}/`, identifier: ids, keywords: [F.name, F.host, 'exoplanet', 'transit times', 'ephemeris', 'mid-transit times', 'O-C', 'TESS'],
      dateModified: (P && P.timing && P.timing.built) || (data.timing && data.timing.idx.built) || '',
      temporalCoverage: F.tt && fin(F.tt.first) && fin(F.tt.last) ? `${isoDate(F.tt.first)}/${isoDate(F.tt.last)}` : P && timed(P) ? `${isoDate(P.timing.oc[0].t)}/${isoDate(P.timing.oc[P.timing.oc.length - 1].t)}` : '',
      files: Object.keys(files), technique: 'Transit photometry',
    }) : '';
    const head = [ogTags(site, url, `${title} · ${SITE_NAME}`, desc), ld].filter(Boolean).join('\n');
    return { html: setMain(setHead(deeper(tpl), { title: `${title} · ${SITE_NAME}`, desc, extra: head }), planetBody(F, D, slugOf)), files };
  };
  return { entries, page, hub: () => setMain(tpl, hubBody(D, entries)) };
}

// ---- writing them -----------------------------------------------------------------------------------------------------
const setHead = (html, { title, desc, extra = '' }) => html
  .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
  .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`)
  .replace('</head>', extra ? extra + '\n</head>' : '</head>');
const setMain = (html, body) => html.replace(/(<main id="planets">)[\s\S]*?(<\/main>)/, `$1\n${body}\n$2`);
/** The template one folder deeper: its relative links to the site get one more ../ */
const deeper = (html) => html.replace(/((?:href|src|content)=")\.\.\//g, '$1../../');

/** Link-preview tags, absolute (only with SITE_URL; tools/seo/build.mjs adds the canonical URL). */
const ogTags = (site, url, title, desc) => (site ? [`<meta property="og:type" content="website">`, `<meta property="og:site_name" content="${SITE_NAME}">`,
  `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`, `<meta property="og:url" content="${esc(url)}">`,
  `<meta property="og:image" content="${esc(site + 'home/search.webp')}">`, `<meta property="og:image:width" content="960">`, `<meta property="og:image:height" content="480">`,
  `<meta name="twitter:card" content="summary_large_image">`].join('\n') : '');

export function buildPlanetPages(dist = 'dist', siteUrl = process.env.SITE_URL) {
  const tplFile = join(dist, 'planet', 'index.html');
  if (!existsSync(tplFile)) { console.log('planet pages: no template in ' + dist); return []; }
  const t0 = Date.now(), S = planetSite(readFileSync(tplFile, 'utf8'), readSiteData(dist), siteUrl);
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
