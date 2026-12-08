// Static pages per planet of the ESL survey, written into the built site so search engines can index each object:
//   planet/                 a list of every planet page (the template, planet/index.html, filled in)
//   planet/<slug>/          one planet: its TESS ephemeris, transit fit, host star, O−C figure (inline SVG), every
//                           mid-transit time as a table, links into the live app, schema.org Dataset JSON-LD
//   planet/<slug>/transit_times.csv   the times the page lists
// Read from what vite copied out of public/survey/ (index.json, systems/<tic>.json; tools/survey/compile.mjs).
// The template is built by Vite like any page (hashed CSS and the site bar's script), so the pages share the site's
// look. Run by vite.config.js after the bundle, before the service worker's manifest; tools/seo/build.mjs then adds
// canonical URLs and the sitemap entries. Plain HTML: the numbers are on the page without JavaScript.
//
//   node tools/seo/planets.mjs [dist]
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_NAME = 'Exoplanet Science Lab';
const fin = Number.isFinite;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The address of a planet's page: "WASP-12 b" → "wasp-12-b", "TOI-216.01" → "toi-216-01". */
export const planetSlug = (name) => String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9+]+/g, '-').replace(/^-+|-+$/g, '');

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

function rows(list) {
  return list.filter(Boolean).map(([k, v, note]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}${note ? `<span class="hint">${esc(note)}</span>` : ''}</td></tr>`).join('\n');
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

/** schema.org Dataset for a planet's page with transit times (https://developers.google.com/search/docs/appearance/structured-data/dataset). */
export function datasetLd(P, S, url, csvUrl) {
  const t = P.timing && P.timing.status === 'ok' ? P.timing : null;
  const ld = {
    '@context': 'https://schema.org', '@type': 'Dataset',
    name: `${P.name}: transit times, ephemeris and transit fit from TESS`,
    description: describe(P, S) + ` Measured by the Exoplanet Science Lab survey, the same way for every star with transits in TESS: each transit timed on its own, a weighted linear ephemeris, tests for a changing period and for periodic timing variations.`,
    url, identifier: [`TIC ${S.tic}`, ...(S.star && S.star.ids && S.star.ids.gaia ? [`Gaia DR3 ${S.star.ids.gaia}`] : [])],
    keywords: [P.name, S.host, 'exoplanet', 'transit times', 'ephemeris', 'O-C', 'transit timing variations', 'TESS', 'light curve'],
    creator: { '@type': 'Organization', name: SITE_NAME, url: url.replace(/planet\/[^/]+\/$/, '') },
    isAccessibleForFree: true, measurementTechnique: 'Transit photometry (TESS)',
    variableMeasured: ['mid-transit time (BJD_TDB)', 'orbital period', 'O−C (min)', 'planet-to-star radius ratio'],
    dateModified: (t && t.built) || S.built,
  };
  if (t) {
    ld.temporalCoverage = `${isoDate(t.oc[0].t)}/${isoDate(t.oc[t.oc.length - 1].t)}`;
    ld.distribution = [{ '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: csvUrl }];
  }
  return `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
}

/** The <main> of one planet's page; links relative to planet/<slug>/. */
export function planetBody(P, S, slugs) {
  const t = P.timing && P.timing.status === 'ok' ? P.timing : null, f = P.fit && P.fit.status === 'ok' ? P.fit : null, s = S.star && S.star.status === 'ok' ? S.star : null;
  const q = appQuery(P.name), root = '../../', out = [];
  out.push(`<p class="crumbs"><a href="${root}survey/">Survey</a> › <a href="${root}survey/?system=${appQuery(S.host)}">${esc(S.host)}</a> › ${esc(P.name)}</p>`,
    `<h1>${esc(P.name)}<small>${t ? 'Transit times, ephemeris and fit from TESS' : 'TESS transits and the host star'}${P.candidate_of_tess ? ' · a TESS candidate, not a confirmed planet' : ''}</small></h1>`,
    `<p class="lead">${esc(describe(P, S))} Computed by the <a href="${root}survey/">${SITE_NAME} survey</a>, the same way for every star with transits in TESS; catalogue values appear only where a result is compared with them.</p>`,
    `<div class="links"><a class="btn primary" href="${root}survey/?system=${appQuery(S.host)}">Interactive figures and each transit's photometry</a><a class="btn" href="${root}analyze/?planet=${q}&amp;tt=find">Fit it with published times</a><a class="btn" href="${root}search/?planet=${q}">Catalogue entry</a><a class="btn" href="${root}plan/?planet=${q}">Plan its transits</a>${t ? '<a class="btn" href="transit_times.csv" download>Transit times (CSV)</a>' : ''}</div>`);
  if (t && t.flags && t.flags.length) out.push(`<p class="flag">Timing: ${esc(t.flags.join('; '))}. A candidate for follow-up, not a detection of a companion: no dynamical model has been fitted.</p>`);
  const cards = [];
  if (t) {
    const e = t.ephemeris, qd = t.quadratic, pr = t.periodic;
    cards.push(card('Ephemeris from TESS', `<p class="note">${t.n} transits in ${t.sectors} sector${t.sectors > 1 ? 's' : ''} over ${num(t.span_days, 0)} days, each timed on its own with the transit's shape held fixed.</p>` + tableOf([
      ['Period', perText(e), t.catalogue && fin(t.catalogue.d_per_sigma) ? `${Math.abs(t.catalogue.d_per_sigma).toFixed(1)}σ from the catalogue's` : ''],
      ['Mid-transit T0', `${e.t0.toFixed(Math.max(5, digits(e.t0_err)))} ± ${e.t0_err.toFixed(Math.max(5, digits(e.t0_err)))} BJD_TDB`, `${isoDate(e.t0)}, at the weighted mean epoch`],
      ['χ² per degree of freedom', num(e.chi2r, 2), e.scaled ? 'the ephemeris errors are scaled by its square root' : ''],
      ['Scatter of O−C', `${num(t.rms_min, 2)} min`, `median error ${num(t.median_err_min, 2)} min`],
      qd && ['Change of period', `${num(qd.dPdt_ms_yr, 1)} ± ${num(qd.err_ms_yr, 1)} ms/yr`, `ΔBIC ${num(qd.d_bic, 1)} against a constant period`],
      pr && ['Strongest period in O−C', `${num(pr.period_days, 1)} d, ${num(pr.amp_min, 2)} ± ${num(pr.amp_err_min, 2)} min`, `false-alarm probability ${pr.fap < 1e-3 ? pr.fap.toExponential(0) : num(pr.fap, 3)}${pr.alias_risk ? '; may be an alias of the sectors' : ''}`],
    ])));
  } else if (P.timing) cards.push(card('Ephemeris from TESS', `<p class="note">${P.timing.n} transit time${P.timing.n === 1 ? '' : 's'} kept: too few for an ephemeris of our own.</p>`));
  if (f) {
    const p = f.parameters;
    cards.push(card('All transits in one fit', `<p class="note">${f.windows} transits, ${f.points.toLocaleString('en')} points. a/R★ is not fitted: it follows from Kepler's law with the star's mass and radius.${f.converged ? '' : ' The sampler did not converge: the uncertainties are approximate.'}</p>` + tableOf([
      ['Rp/R★', pm(p.rprs)], ['Transit depth', pm(p.depth_ppm, ' ppm'), '(Rp/R★)²'], ['Inclination', pm(p.inc, '°')], ['Impact parameter', pm(p.b)],
      ['a/R★', pm(p.ars), "from Kepler's law"], ['Duration T14', pm(p.t14_h, ' h')], ['Stellar density', pm(p.rho_star, ' g cm⁻³')],
    ])));
  }
  if (s) {
    const p = s.parameters, c = s.catalogue || {};
    cards.push(card(`Host star: ${S.host}`, `<p class="note">Fitted to ${s.bands.length} catalogue magnitudes with PHOENIX model atmospheres and Gaia's parallax.</p>` + tableOf([
      ['Effective temperature', pm(p.teff, ' K'), fin(c.teff) ? `catalogue ${c.teff} K` : ''], p.rstar && ['Radius', pm(p.rstar, ' R☉'), fin(c.rad) ? `catalogue ${c.rad} R☉` : ''],
      p.dist_pc && ['Distance', pm(p.dist_pc, ' pc'), "from Gaia's parallax"], ['TESS Input Catalog', `TIC ${S.tic}`], s.ids && s.ids.gaia && ['Gaia DR3', s.ids.gaia],
    ])));
  }
  if (cards.length) out.push(`<div class="grid">${cards.join('\n')}</div>`);
  if (t) {
    out.push(`<h2>O−C diagram</h2><figure>${ocSvg(t.oc, P.name)}<figcaption>Each TESS transit's measured mid-time minus the linear ephemeris above, with its 1σ error. <a href="${root}survey/?system=${appQuery(S.host)}">On the survey page</a> each point opens the photometry it was measured from.</figcaption></figure>`,
      `<h2>Mid-transit times</h2><p class="note">${t.n} times in BJD_TDB (<a href="transit_times.csv" download>CSV</a>); O−C against the ephemeris above.</p>`,
      `<div class="times"><table><thead><tr><th scope="col" class="n">Epoch</th><th scope="col" class="n">Mid-transit (BJD_TDB)</th><th scope="col" class="n">Error (min)</th><th scope="col" class="n">O−C (min)</th><th scope="col" class="n">Sector</th></tr></thead><tbody>\n`
      + t.oc.map((r) => `<tr><td class="n">${r.epoch}</td><td class="n">${r.t.toFixed(5)}</td><td class="n">${r.err_min.toFixed(2)}</td><td class="n">${r.oc_min.toFixed(2)}</td><td class="n">${r.sector}</td></tr>`).join('\n') + '\n</tbody></table></div>');
  }
  const others = S.planets.filter((o) => o !== P);
  if (others.length) out.push(`<h2>Other planets of ${esc(S.host)}</h2><p>${others.map((o) => `<a href="../${slugs.get(o.name)}/">${esc(o.name)}</a>`).join(' · ')}</p>`);
  out.push(`<p class="note">Built ${esc(S.built)} (${esc(S.version)}). <a href="../">All planet pages</a> · <a href="${root}docs/guide/validation.html#the-survey-our-own-ephemerides-stars-global-fits-and-search">How the survey is checked</a></p>`);
  return out.join('\n');
}

/** The <main> of planet/: every planet, by system. */
export function hubBody(systems, slugs, built) {
  const n = systems.reduce((a, S) => a + S.planets.length, 0);
  const tr = systems.flatMap((S) => S.planets.map((P) => { const t = P.timing && P.timing.status === 'ok' ? P.timing : null; return `<tr><td><a href="${slugs.get(P.name)}/">${esc(P.name)}</a>${P.candidate_of_tess ? ' <span class="note">(candidate)</span>' : ''}</td><td>${esc(S.host)}</td><td class="n">${t ? t.ephemeris.per.toFixed(6) : '—'}</td><td class="n">${P.timing ? P.timing.n : 0}</td><td>${t && t.flags.length ? esc(t.flags.join('; ')) : '—'}</td></tr>`; }));
  return `<h1>Planet pages<small>TESS transit times and ephemerides of the survey's planets</small></h1>
<p class="lead">${n} planets of ${systems.length} systems, each with its mid-transit times measured in TESS light curves, the ephemeris through them, the O−C diagram, a global transit fit where one was made, and the host star. Built ${esc(built)}; the <a href="../survey/">Survey</a> has the same results with interactive figures.</p>
<div class="tbl"><table class="hub"><thead><tr><th scope="col">Planet</th><th scope="col">Star</th><th scope="col" class="n">Period (d)</th><th scope="col" class="n">TESS transits</th><th scope="col">Timing flags</th></tr></thead><tbody>
${tr.join('\n')}
</tbody></table></div>`;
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

/** Every page from the template and the survey's results: { hub, pages: [{ slug, name, html, csv }] }. Pure. */
export function renderPlanetPages(tpl, index, systems, siteUrl = '') {
  const site = siteUrl ? (siteUrl.endsWith('/') ? siteUrl : siteUrl + '/') : '';
  const slugs = new Map(), taken = new Map();
  for (const S of systems) for (const P of S.planets) {
    const slug = planetSlug(P.name);
    if (!slug || taken.has(slug)) throw new Error(`planet pages: "${P.name}" and "${taken.get(slug)}" share the address planet/${slug}/`);
    taken.set(slug, P.name); slugs.set(P.name, slug);
  }
  const pages = [];
  for (const S of systems) for (const P of S.planets) {
    const slug = slugs.get(P.name), url = `${site}planet/${slug}/`, title = timed(P) ? `${P.name}: Transit Times, Ephemeris and Fit · ${SITE_NAME}` : `${P.name}: TESS Transits and Host Star · ${SITE_NAME}`, desc = describe(P, S);
    const extra = [ogTags(site, url, title, desc), timed(P) && datasetLd(P, S, site ? url : `planet/${slug}/`, site ? url + 'transit_times.csv' : 'transit_times.csv')].filter(Boolean).join('\n');
    pages.push({ slug, name: P.name, html: setMain(setHead(deeper(tpl), { title, desc, extra }), planetBody(P, S, slugs)), csv: P.timing && P.timing.status === 'ok' ? timesCsv(P) : null });
  }
  return { hub: setMain(tpl, hubBody(systems, slugs, index.built)), pages };
}

/** The survey's results as compile.mjs wrote them, from a folder holding index.json and systems/ (dist/survey or public/survey). */
export function readSurvey(dir) {
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  return { index, systems: index.systems.map((e) => JSON.parse(readFileSync(join(dir, 'systems', `${e.tic}.json`), 'utf8'))) };
}

export function buildPlanetPages(dist = 'dist', siteUrl = process.env.SITE_URL) {
  const tplFile = join(dist, 'planet', 'index.html');
  if (!existsSync(tplFile) || !existsSync(join(dist, 'survey', 'index.json'))) { console.log('planet pages: no template or survey index in ' + dist); return []; }
  const { index, systems } = readSurvey(join(dist, 'survey'));
  const { hub, pages } = renderPlanetPages(readFileSync(tplFile, 'utf8'), index, systems, siteUrl);
  // a page of a planet that left the survey must not linger (a fresh build starts empty; this is for reruns on dist)
  const keep = new Set(pages.map((p) => p.slug));
  for (const d of readdirSync(join(dist, 'planet'), { withFileTypes: true })) if (d.isDirectory() && !keep.has(d.name)) rmSync(join(dist, 'planet', d.name), { recursive: true });
  for (const p of pages) {
    const dir = join(dist, 'planet', p.slug); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), p.html);
    if (p.csv) writeFileSync(join(dir, 'transit_times.csv'), p.csv);
  }
  writeFileSync(tplFile, hub);
  console.log(`planet pages: ${pages.length} planets of ${systems.length} systems in ${dist}/planet/`);
  return pages.map((p) => `planet/${p.slug}/`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildPlanetPages(process.argv[2] || 'dist');
