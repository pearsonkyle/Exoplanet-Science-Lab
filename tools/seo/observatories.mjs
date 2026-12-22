// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A page per observatory of the planner (public/observatories/sites.json), written into the built site:
//   observatory/                every site, by region, with its latitude and the planner link
//   observatory/<slug>/         one site: where it is, its time zone, its public archive, all-sky camera and weather
//                               links (resources.json), a link to Plan with the site chosen, and the best transiting
//                               planets from its latitude (static, for crawlers: what does not go stale). Tonight's
//                               and the next nights' observable transits are computed in the browser with clock.now()
//                               by src/observatory/main.js, the planner's list for that site (src/plan/events.js).
//   observatory/targets.json    the planner's targets that its default filters keep (src/plan/targets.js), packed
//                               (src/plan/events.js packTarget), with the address of each planet's page
// From the template observatory/index.html (built by Vite like the planet pages' template). vite.config.js and
// tools/docs/assemble.mjs run it before the sitemap (tools/seo/build.mjs) and the service worker.
//
//   node tools/seo/observatories.mjs [dist]
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, setHead, setMain, deeper, ogTags, readPlanTargets, planetSlug } from './planets.mjs';
import { filterTargets } from '../../src/plan/targets.js';
import { packTarget, TARGET_KEYS, PLAN_DEFAULTS } from '../../src/plan/events.js';
import { KIND_LABEL, groupSites } from '../../src/plan/sites.js';
import { siteSlug } from '../../src/site/slugs.js';
import { transitSnr } from '../../src/core/observability.js';
import { weatherLinks, satelliteFor } from '../../src/plan/weather.js';

const SITE_NAME = 'Exoplanet Science Lab';
const fin = Number.isFinite;
const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

/** Which planets the static list of a site holds: confirmed, culminating at least this high, this deep, this bright; ranked by the planner's S/N of one transit. */
export const BEST = { minCulmination: 50, minDepth: 0.005, maxMag: 12, count: 40 };

const latText = (x) => `${Math.abs(x).toFixed(4)}° ${x >= 0 ? 'N' : 'S'}`, lonText = (x) => `${Math.abs(x).toFixed(4)}° ${x >= 0 ? 'E' : 'W'}`;

/** The best transiting planets seen from latitude lat (BEST), from the planner's targets: [{ t, culm, snr }]. */
export function bestTargets(targets, lat) {
  return targets.filter((t) => t.cat === 'nea' && t.t14 > 0 && t.depth >= BEST.minDepth && t.mag <= BEST.maxMag && 90 - Math.abs(lat - t.dec) >= BEST.minCulmination)
    .map((t) => ({ t, culm: 90 - Math.abs(lat - t.dec), snr: transitSnr(t.depth, t.mag, t.t14) }))
    .sort((a, b) => b.snr - a.snr || a.t.name.localeCompare(b.t.name)).slice(0, BEST.count);
}

function headOf(s) {
  return {
    title: `Exoplanet Transits Tonight from ${s.name}`,
    desc: `Which exoplanet transits can be observed tonight from ${s.name} (${latText(s.lat)}, ${lonText(s.lon)}, ${s.elev} m), with the weather now, the satellite loop and the night's cloud forecast, the site's cloudy and clear seasons, and the best transiting planets from its latitude.`,
  };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pc = (x) => (x === null || x === undefined || !fin(x) ? '—' : `${Math.round(100 * x)}%`);
/** The cloud climate of the site (public/climate/<id>.json): words and a month table for everyone, the chart drawn in the browser (src/observatory/climate.js). */
export function climateSection(s, C) {
  if (!C || !C.sources || !C.sources[C.primary]) return '';
  const P = C.sources[C.primary], okey = Object.keys(C.sources).find((k) => k !== C.primary), Q = okey ? C.sources[okey] : null;
  const list = (ix) => ix.map((i) => `${MONTHS[i]} (${pc(P.months[i].clear)} clear)`).join(', ');
  const A = C.agreement;
  return `<section id="climate"><h2>Clear and cloudy seasons</h2>`
    + `<p>Over ${P.years[0]}–${P.years[1]}, ${pc(P.all.clear)} of nights at ${esc(s.name)} were clear (mean cloud under ${C.clearBelow}% over the hours with the Sun below −${-C.sunLimit}°) and ${pc(P.all.usable)} under ${C.usableBelow}%. The clearest months are ${list(C.clearest)}; the cloudiest ${list(C.cloudiest)}.</p>`
    + `<div id="clim-chart" class="clim"><p class="note">The chart of every night by day of the year is drawn in your browser.</p></div><p class="note" id="clim-week"></p><div id="clim-cal" class="cal"></div>`
    + `<div class="tbl"><table class="hub sortable clim-months"><thead><tr><th scope="col">Month</th><th scope="col" class="n">Clear nights</th><th scope="col" class="n">Under ${C.usableBelow}%</th><th scope="col" class="n">Median cloud</th><th scope="col" class="n">Middle half</th>${P.months.some((m) => m.rainy !== null) ? '<th scope="col" class="n">Nights with rain</th>' : ''}${Q ? `<th scope="col" class="n">Clear, ${esc(Q.short)}</th>` : ''}</tr></thead><tbody>`
    + P.months.map((m, i) => `<tr><td data-sort="${i}">${MONTHS[i]}</td><td class="n">${pc(m.clear)}</td><td class="n">${pc(m.usable)}</td><td class="n">${m.median === null ? '—' : `${Math.round(m.median)}%`}</td><td class="n" data-sort="${m.q25 ?? ''}">${m.q25 === null ? '—' : `${Math.round(m.q25)}–${Math.round(m.q75)}%`}</td>${P.months.some((x) => x.rainy !== null) ? `<td class="n">${pc(m.rainy)}</td>` : ''}${Q ? `<td class="n">${pc(Q.months[i].clear)}</td>` : ''}</tr>`).join('') + '</tbody></table></div>'
    + `<p class="note">From ${P.nights} nights of ${esc(P.label)}${P.cloudIs && P.cloudIs !== 'total' ? `, counting the ${esc(P.cloudIs)}` : ''}; ${esc(P.credit)}.${Q ? ` Beside it ${esc(Q.label)} (${esc(Q.credit)})${A ? `: night by night r = ${A.r}, the same verdict clear or not on ${pc(A.sameClear)} of nights` : ''}.` : ''} What is usual, not a forecast; how it is computed: <a href="${'../../'}docs/guide/weather.html">Weather and climate</a>.</p></section>`;
}

function siteBody(s, best, res, slugs, root, extra = {}) {
  const out = [], plan = `${root}plan/?site=${encodeURIComponent(s.id)}`, { title } = headOf(s);
  out.push(`<p class="crumbs"><a href="../">Observatories</a> › ${esc(s.name)}</p>`,
    `<h1>${esc(s.name)}<small>${esc(title.replace(` from ${s.name}`, ''))}</small></h1>`,
    `<p class="lead">The weather at ${esc(s.name)} and the transits of known exoplanets and TESS candidates that can be watched in full from it tonight, with the Plan page's rules: the star above ${PLAN_DEFAULTS.minAlt}°, the Sun below −${-PLAN_DEFAULTS.sun}°, ${PLAN_DEFAULTS.base} h of baseline on each side, host brighter than V = ${PLAN_DEFAULTS.magMax} and depth from ${PLAN_DEFAULTS.depth} ppt.</p>`,
    `<div class="links"><a class="btn primary" href="${plan}">Open in Plan with this site</a><a class="btn" href="${root}observe/">Sky view</a><a class="btn" href="../">Other observatories</a></div>`);
  const facts = [
    ['Location', `${latText(s.lat)}, ${lonText(s.lon)}`], ['Elevation', `${s.elev} m`], ['Time zone', s.tz || '—'],
    ['Kind', KIND_LABEL[s.kind] || s.kind || '—', s.nets ? `networks: ${s.nets.join(', ')}` : ''],
    ['Coordinates from', s.src === 'mpc' ? `Minor Planet Center, code ${s.key}` : `astropy site registry (${s.key})`, s.listed ? `listed as ${s.listed}` : ''],
  ];
  const links = res ? ['archive', 'allsky', 'weather'].flatMap((k) => (res[k] || []).slice(0, 4).map((l) => [k, l])) : [];
  const names = { archive: 'Archive', allsky: 'All-sky camera', weather: 'Weather' };
  out.push(`<div class="grid"><section class="card"><h2>The site</h2><div class="tbl"><table><tbody>${facts.map(([k, v, n]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}${n ? `<span class="hint">${esc(n)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`
    + (links.length ? `<section class="card"><h2>Links</h2><ul class="plain">${links.map(([k, l]) => `<li>${names[k]}: <a href="${esc(l.url)}" rel="nofollow noopener">${esc(l.label || l.url)}</a></li>`).join('')}</ul></section>` : '') + '</div>');
  const wl = weatherLinks(s);
  out.push(`<section id="weather"><h2>Weather now and tonight</h2><p class="note">The conditions now, the infrared satellite loop of the last hours from ${esc(satelliteFor(s.lon).name.split(',')[0])} around the site, the cloud, humidity and wind forecast for each night's dark hours (Open-Meteo)${extra.csc ? ', the site\'s Clear Sky Chart' : ''}${extra.cam ? ', the all-sky camera' : ''} and 7Timer!'s seeing and transparency, loaded in your browser.</p>`
    + `<div id="wx"><ul class="plain">${wl.map((l) => `<li><a href="${esc(l.url)}" rel="nofollow noopener">${esc(l.label)}</a>: ${esc(l.note)}</li>`).join('')}</ul></div><div id="wx-mg" class="mg"></div></section>`);
  out.push(climateSection(s, extra.climate));
  out.push(`<section id="tonight"><h2>Observable transits tonight</h2>`
    + `<p class="note" id="obs-when">Tonight's transits are computed in your browser from the time now, with the planner's code and catalogue.</p>`
    + `<div id="obs-live" aria-live="polite"><p class="note">Needs JavaScript: or <a href="${plan}">open the planner</a> for this site and the coming nights.</p></div></section>`);
  out.push(`<h2>The best transiting planets from ${latText(s.lat).replace(/\.\d+/, '')}</h2>`
    + `<p class="note">Confirmed planets whose host culminates at least ${BEST.minCulmination}° high here, with a transit at least ${BEST.minDepth * 1000} ppt deep and a host brighter than magnitude ${BEST.maxMag}, ranked by the expected signal-to-noise of one transit (the planner's: photon noise of a small telescope and a floor of 400 ppm per minute). Each one's next transits are on its page; click a column's title to sort.</p>`
    + `<div class="tbl"><table class="hub sortable"><thead><tr><th scope="col">Planet</th><th scope="col" class="n">Period (d)</th><th scope="col" class="n">Depth (ppt)</th><th scope="col" class="n">Duration (h)</th><th scope="col" class="n">Mag</th><th scope="col" class="n">Highest (°)</th><th scope="col" class="n">S/N</th></tr></thead><tbody>\n`
    + best.map(({ t, culm, snr }) => `<tr><td>${slugs.has(planetSlug(t.name)) ? `<a href="${root}planet/${planetSlug(t.name)}/">${esc(t.name)}</a>` : esc(t.name)}</td><td class="n">${t.per.toFixed(4)}</td><td class="n">${(t.depth * 1000).toFixed(1)}</td><td class="n">${(t.t14 * 24).toFixed(2)}</td><td class="n" data-sort="${t.mag.toFixed(2)}">${t.band} ${t.mag.toFixed(1)}</td><td class="n">${culm.toFixed(0)}</td><td class="n">${snr.toFixed(0)}</td></tr>`).join('\n')
    + '\n</tbody></table></div>');
  out.push(`<p class="note">Coordinates: ${esc(s.src === 'mpc' ? 'the Minor Planet Center\'s list of observatory codes' : 'the astropy site registry')}, as the planner uses them; time zone from timezonefinder. <a href="../">All observatories</a> · <a href="${root}planet/">all planet pages</a></p>`);
  out.push(`<script type="application/json" id="esl-site">${JSON.stringify({ site: { id: s.id, name: s.name, lat: s.lat, lon: s.lon, elev: s.elev, tz: s.tz }, csc: extra.csc || null, cam: extra.cam || null, climate: extra.climate ? `climate/${s.id}.json` : null }).replace(/</g, '\\u003c')}</script>`);
  return out.join('\n');
}

function hubBody(sites, date, climate = null) {
  const out = [`<h1>Observatories<small>Exoplanet transits tonight from ${sites.length} sites</small></h1>`,
    `<p class="lead">The sites of the <a href="../plan/">planner</a>, one page each: the weather now and tonight, the clear and cloudy seasons, tonight's observable exoplanet transits computed in your browser, and the best transiting planets from each site's latitude. For any other place, open the planner and type its coordinates.</p>`];
  for (const [label, list] of groupSites(sites)) {
    const C = (s) => (climate ? climate(s.id) : null), has = list.some((s) => C(s));
    const clim = (s) => { const c = C(s), P = c && c.sources[c.primary]; return P ? `<td class="n" data-sort="${P.all.clear}">${pc(P.all.clear)}</td><td>${c.clearest.map((i) => MONTHS[i].slice(0, 3)).join(', ')}</td>` : '<td class="n">—</td><td></td>'; };
    out.push(`<h2>${esc(label)}</h2><div class="tbl"><table class="hub sortable"><thead><tr><th scope="col">Observatory</th><th scope="col" class="n">Latitude</th><th scope="col" class="n">Longitude</th><th scope="col" class="n">Elevation (m)</th>${has ? '<th scope="col" class="n">Clear nights</th><th scope="col">Clearest months</th>' : ''}<th scope="col">Time zone</th></tr></thead><tbody>`
      + list.map((s) => `<tr><td><a href="${siteSlug(s)}/">${esc(s.name)}</a></td><td class="n" data-sort="${s.lat}">${latText(s.lat).replace(/(\.\d\d)\d\d/, '$1')}</td><td class="n" data-sort="${s.lon}">${lonText(s.lon).replace(/(\.\d\d)\d\d/, '$1')}</td><td class="n">${s.elev}</td>${has ? clim(s) : ''}<td>${esc(s.tz || '')}</td></tr>`).join('') + '</tbody></table></div>');
  }
  if (climate) out.push(`<p class="note">Clear nights: the share of nights 2016–2025 with mean cloud under 20% over the dark hours (ERA5; at sites from 2000 m, the cloud above the low layer); method in <a href="../docs/guide/weather.html">Weather and climate</a>. Click a column's title to sort.</p>`);
  out.push(`<p class="note">Sites as of ${esc(date || '')}: the astropy site registry and the Minor Planet Center's observatory codes (tools/build_observatories.py).</p>`);
  return out.join('\n');
}

/** The pages: { entries: [{ slug, site }], page(slug) → html | null, hub(), targetsJson }. data: { sites, meta, resources, targets (every planner target), planetSlugs (Set) }. */
export function observatorySite(tpl, data, siteUrl = '') {
  const site = siteUrl ? (siteUrl.endsWith('/') ? siteUrl : siteUrl + '/') : '';
  const entries = [], seen = new Map();
  for (const s of data.sites) {
    const slug = siteSlug(s);
    if (!slug || seen.has(slug)) throw new Error(`observatory pages: "${s.name}" and "${seen.get(slug)}" share the address observatory/${slug}/`);
    seen.set(slug, s.name); entries.push({ slug, site: s });
  }
  const kept = data.targets ? filterTargets(data.targets, PLAN_DEFAULTS).targets : [];
  const page = (slug) => {
    const e = entries.find((x) => x.slug === slug); if (!e) return null;
    const s = e.site, { title, desc } = headOf(s), url = `${site}observatory/${slug}/`;
    const res = data.resources && data.resources.sites ? data.resources.sites[s.id] : null;
    const cam = res && (res.allsky || []).map((e) => (e.image && e.image.embed ? { url: e.image.url, page: e.url, terms: e.image.terms } : null)).find(Boolean);
    const extra = { csc: data.csc && data.csc.sites ? data.csc.sites[s.id] || null : null, cam: cam || null, climate: data.climate ? data.climate(s.id) : null };
    return setMain(setHead(deeper(tpl), { title: `${title} · ${SITE_NAME}`, desc, extra: ogTags(site, url, `${title} · ${SITE_NAME}`, desc, 'plan') }), siteBody(s, bestTargets(kept, s.lat), res, data.planetSlugs || new Set(), '../../', extra));
  };
  const targetsJson = JSON.stringify({
    about: 'The Plan page\'s targets that its default filters keep (src/plan/targets.js makeTargets and filterTargets on the catalogue snapshots), packed by src/plan/events.js packTarget; slug: the planet\'s page, or null.',
    catalogue: data.catalogueDate || '', keys: [...TARGET_KEYS, 'ref'], targets: kept.map(packTarget), slugs: kept.map((t) => (data.planetSlugs && data.planetSlugs.has(planetSlug(t.name)) ? planetSlug(t.name) : null)),
  });
  return { entries, page, hub: () => setMain(tpl, hubBody(data.sites, data.meta && data.meta.date, data.climate)), targetsJson };
}

/** The data of the pages from a built site (dist/) or public/. */
export async function readObservatoryData(dir, planetSlugs = null) {
  const sites = readJson(join(dir, 'observatories', 'sites.json'));
  if (!sites) return null;
  const nea = readJson(join(dir, 'catalog-table', 'nea.json'));
  return { sites: sites.sites, meta: sites, resources: readJson(join(dir, 'observatories', 'resources.json')), csc: readJson(join(dir, 'observatories', 'csc.json')),
    climate: (id) => readJson(join(dir, 'climate', `${id}.json`)), targets: await readPlanTargets(dir), planetSlugs, catalogueDate: nea ? nea.date : '' };
}

export async function buildObservatoryPages(dist = 'dist', siteUrl = process.env.SITE_URL, planetSlugs = null) {
  const tplFile = join(dist, 'observatory', 'index.html');
  if (!existsSync(tplFile)) { console.log('observatory pages: no template in ' + dist); return []; }
  if (!planetSlugs && existsSync(join(dist, 'planet'))) planetSlugs = new Set(readdirSync(join(dist, 'planet'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name));
  const data = await readObservatoryData(dist, planetSlugs);
  if (!data) { console.log('observatory pages: no observatories/sites.json in ' + dist); return []; }
  const O = observatorySite(readFileSync(tplFile, 'utf8'), data, siteUrl), keep = new Set(O.entries.map((e) => e.slug));
  for (const d of readdirSync(join(dist, 'observatory'), { withFileTypes: true })) if (d.isDirectory() && !keep.has(d.name)) rmSync(join(dist, 'observatory', d.name), { recursive: true });
  for (const e of O.entries) { mkdirSync(join(dist, 'observatory', e.slug), { recursive: true }); writeFileSync(join(dist, 'observatory', e.slug, 'index.html'), O.page(e.slug)); }
  writeFileSync(join(dist, 'observatory', 'targets.json'), O.targetsJson);
  writeFileSync(tplFile, O.hub());
  console.log(`observatory pages: ${O.entries.length} pages and targets.json (${(O.targetsJson.length / 1e6).toFixed(2)} MB) in ${dist}/observatory/`);
  return O.entries.map((e) => `observatory/${e.slug}/`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await buildObservatoryPages(process.argv[2] || 'dist');
