// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The static planet pages (tools/seo/planets.mjs) rendered from public/ (catalogue, published times, archive tally,
// survey) and the template planet/index.html: one address per planet, no two alike; every confirmed planet of the
// catalogue and every survey planet has a page; titles and descriptions carry the name and the numbers; the
// schema.org Dataset parses and points at the CSV files; each CSV lists what the page says it does (the timing
// index's unique times); a survey planet links to its system's survey page; links stay inside the site except to
// papers and the archive. The observing times: test/observing_pages.test.mjs. Checked
// against the data files themselves (no other reference applies).
import { readFileSync } from 'node:fs';
import { planetSlug, planetSite, readSiteData, pm } from '../tools/seo/planets.mjs';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const root = new URL('../', import.meta.url).pathname;

check('slug: WASP-12 b', planetSlug('WASP-12 b') === 'wasp-12-b');
check('slug: TOI-216.01', planetSlug('TOI-216.01') === 'toi-216-01');
check('slug: HD 191939 b', planetSlug('HD 191939 b') === 'hd-191939-b');
check("slug: Teegarden's Star b", planetSlug("Teegarden's Star b") === 'teegardens-star-b');
check('slug: Kepler-1625 b (spaces, case)', planetSlug('  Kepler-1625  B ') === 'kepler-1625-b');
check('pm: two significant figures of the smaller error', pm({ median: 1.234567, lo: 1.2335, hi: 1.2356 }) === '1.2346 +0.0010 −0.0011', pm({ median: 1.234567, lo: 1.2335, hi: 1.2356 }));

const D = await readSiteData(root + 'public'), tpl = readFileSync(root + 'planet/index.html', 'utf8'), site = 'https://example.org/';
const S = planetSite(tpl, D, site), slugs = new Set(S.entries.map((e) => e.slug));
const surveyPlanets = D.survey.systems.flatMap((Sy) => Sy.planets.map((P) => ({ S: Sy, P })));
check('a page per catalogue planet', D.catalogue.records.every((r) => slugs.has(planetSlug(r.name))), `${D.catalogue.records.length} planets`);
check('a page per survey planet', surveyPlanets.every(({ P }) => slugs.has(planetSlug(P.name))), `${surveyPlanets.length} planets`);
check('addresses are distinct', slugs.size === S.entries.length, `${S.entries.length} pages`);
const hub = S.hub();
check('the list links every page', S.entries.every((e) => hub.includes(`href="${e.slug}/"`)), `${(hub.length / 1e3).toFixed(0)} kB`);
check("the list keeps the template's head", hub.includes('<meta name="esl-root" content="../">'));

// every page: head, paths, links
const EXTERNAL = /^https:\/\/(ui\.adsabs\.harvard\.edu|exoplanetarchive\.ipac\.caltech\.edu|exofop\.ipac\.caltech\.edu|arxiv\.org|doi\.org|www\.|[a-z0-9.-]+\.(edu|org|com|gov|de|fr|it|es|jp|uk|eu|ch|br|cn|au)\/)/;
const bad = new Map(); let csvs = 0;
for (const e of S.entries) {
  const p = S.page(e.slug), h = p.html, why = [];
  const title = (h.match(/<title>([^<]*)<\/title>/) || [])[1] || '', desc = (h.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
  if (!title.startsWith(e.name.replace(/&/g, '&amp;').replace(/'/g, "'") + ': ')) why.push('title');
  if (desc.length < 60) why.push('description');
  if (!h.includes('<meta name="esl-root" content="../../">')) why.push('esl-root');
  if (/(?:href|src)="\.\.\/(?!\.\.\/)(?:src|assets)\//.test(h)) why.push('asset path one level short');
  const body = h.slice(h.indexOf('<main'));
  for (const [, u] of body.matchAll(/href="(https?:[^"]*)"/g)) if (!u.startsWith(site) && !EXTERNAL.test(u.replace(/&amp;/g, '&'))) { why.push('link ' + u.slice(0, 50)); break; }
  const ldm = h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/), files = Object.keys(p.files);
  if (!!ldm !== files.length > 0) why.push('Dataset without files, or files without Dataset');
  if (ldm) { try { const ld = JSON.parse(ldm[1]); if (ld['@type'] !== 'Dataset' || ld.url !== `${site}planet/${e.slug}/` || ld.distribution.length !== files.length || ld.distribution.some((d) => !files.includes(d.contentUrl.slice(ld.url.length))) || ld.description.length < 50) why.push('Dataset'); } catch { why.push('JSON-LD'); } }
  for (const f of files) if (!h.includes(`href="${f}"`)) why.push(`${f} not linked`);
  csvs += files.length;
  if (why.length) bad.set(e.slug, why);
}
check('every page: title, description, paths, links, Dataset', !bad.size, bad.size ? [...bad].slice(0, 5).map(([k, v]) => `${k}: ${v.join(', ')}`).join('; ') : `${S.entries.length} pages, ${csvs} CSV files`);

// the survey's planets: a card of our results, linked to the system's survey page (which holds the times and O−C)
for (const { S: Sy, P } of surveyPlanets) {
  const h = S.page(planetSlug(P.name)).html, t = P.timing && P.timing.status === 'ok' ? P.timing : null, why = [];
  if (!/Our TESS results \(ESL survey\)/.test(h)) why.push('no survey card');
  if (Sy.search && Sy.search.spectrum && !/<svg class="oc pg"[^>]*as observed/.test(h)) why.push('no periodogram of the search');
  if (Sy.followup && Sy.followup.residual && Sy.followup.residual.spectrum && !/known planets subtracted"/.test(h)) why.push('no periodogram with the known planets subtracted');
  if (t && !h.slice(h.indexOf("Our TESS results (ESL")).includes(String(t.ephemeris.per).slice(0, 5))) why.push('our period not shown');
  if (!new RegExp(`href="\\.\\./\\.\\./survey/${Sy.host.toLowerCase().replace(/[^a-z0-9+]+/g, '-')}/"`).test(h)) why.push('no link to survey/<system>/');
  check(`survey planet ${P.name}`, !why.length, why.join(', ') || (t ? `${t.n} times on the survey page` : 'no ephemeris'));
}

// published times: the CSV holds the timing index's unique times of the planet
const csvRows = (text) => text.trim().split('\n').filter((l) => !l.startsWith('#')).length;
for (const name of ['WASP-12 b', 'HD 189733 b', 'Kepler-9 b']) {
  const p = S.page(planetSlug(name)), t = D.timing.idx.find(name), c = p.files['published_times.csv'];
  check(`${name}: published_times.csv has the index's unique times`, c && csvRows(c) === t.unique, `${c ? csvRows(c) : 0} rows, index ${t.unique}`);
}
const peg = S.page('51-peg-b');
check('51 Peg b: not transiting, titled by its orbit and velocities', /<title>51 Peg b: Orbit, Mass and Radial Velocities/.test(peg.html) && /Radial velocities of 51 Peg/.test(peg.html) && !/Plan its transits/.test(peg.html));
check('51 Peg b: values carry their papers', (peg.html.match(/ui\.adsabs\.harvard\.edu/g) || []).length >= 5);

let threw = false; try { planetSite(tpl, { ...D, catalogue: { ...D.catalogue, records: [...D.catalogue.records, D.catalogue.records[0]] } }, site); } catch { threw = true; }
check('two planets at one address stop the build', threw);

console.log(ok ? '\nall ok' : '\nFAILURES'); process.exit(ok ? 0 : 1);
