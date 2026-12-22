// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Clear Sky Charts (cleardarksky.com) for the planner's observatories in North America: public/observatories/csc.json.
// For each site in the charts' region, cleardarksky.com's own finder lists the charts within 100 km; the nearest is
// taken if its key page puts it within MAX_KM of the observatory (the page's own coordinates, great circle). The
// image is the one its "May I put the Chart on my web page?" snippet gives (allowed on a site with no ads, no
// admission and nothing for sale), shown linked to its key page as the snippet does. One request every 2 s,
// with the same User-Agent as tools/crawl_observatories.py.
//
//   node tools/weather/build_csc.mjs            (about 3 minutes)
import { readFileSync, writeFileSync } from 'node:fs';
import { fetchRetry } from '../../src/core/retry.js';

const UA = 'ExoplanetScienceLab-ObservatoryResources/1.0 (+https://exoplanet.science/plan/; looks once for the Clear Sky Chart of each observatory of the planner)';
const MAX_KM = 15, BASE = 'https://www.cleardarksky.com';
const sites = JSON.parse(readFileSync('public/observatories/sites.json', 'utf8')).sites;
export const inRegion = (s) => s.lat > 14 && s.lat < 72 && s.lon > -170 && s.lon < -50;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (url) => { await sleep(2000); const r = await fetchRetry(url, { headers: { 'User-Agent': UA } }); if (!r.ok) throw new Error(`${r.status} ${url}`); return new TextDecoder('latin1').decode(await r.arrayBuffer()); };
const km = (a, b) => { const R = 6371, d = Math.PI / 180, x = Math.sin((b.lat - a.lat) * d / 2) ** 2 + Math.cos(a.lat * d) * Math.cos(b.lat * d) * Math.sin((b.lon - a.lon) * d / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
const dm = (x) => { const a = Math.abs(x), D = Math.floor(a), m = Math.round((a - D) * 60); return [Math.sign(x) * (m === 60 ? D + 1 : D), m === 60 ? 0 : m]; };

const out = { v: 1, date: new Date().toISOString().slice(0, 10), about: 'The Clear Sky Chart nearest each observatory of the planner in North America (tools/weather/build_csc.mjs), with the image its own snippet gives; only charts within ' + MAX_KM + ' km.', source: BASE, terms: BASE + '/csk/admin.html#terms', sites: {} }, log = [];
for (const s of sites.filter(inRegion)) {
  const [ad, am] = dm(s.lat), [od, om] = dm(s.lon);
  const html = await get(`${BASE}/cgi-bin/find_chart.py?type=llmap&Mn=astronomy&olat=${s.lat}&olong=${s.lon}&olatd=${ad}&olatm=${am}&olongd=${od}&olongm=${om}&unit=0`);
  const unent = (x) => x.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  const rows = [...html.matchAll(/<td align=right[^>]*>(\d+)<\/td>[\s\S]*?<a href=\.\.\/c\/([A-Za-z0-9]+)key\.html[^>]*>([^<]+)<\/a>/g)].map((m) => ({ km: +m[1], key: m[2], name: unent(m[3].trim()) }));
  const near = rows.sort((a, b) => a.km - b.km).slice(0, 3);
  let chosen = null;
  for (const r of near) {
    if (r.km > MAX_KM + 10) break;
    const page = await get(`${BASE}/c/${r.key}key.html`);
    const ll = page.match(/lat=(-?[\d.]+)&lng=(-?[\d.]+)/), img = page.match(/<xmp><a href=(https:\/\/www\.cleardarksky\.com\/c\/[A-Za-z0-9]+key\.html)>\s*<img src="(https:\/\/www\.cleardarksky\.com\/c\/[A-Za-z0-9]+csk\.gif[^"]*)"/);
    if (!ll || !img) continue;
    const d = km(s, { lat: +ll[1], lon: +ll[2] });
    if (d <= MAX_KM && (!chosen || d < chosen.km)) chosen = { key: r.key, name: r.name, km: Math.round(d * 10) / 10, lat: +ll[1], lon: +ll[2], page: img[1], image: img[2] };
  }
  if (chosen) out.sites[s.id] = chosen;
  log.push(`${s.name}: ${chosen ? `${chosen.name} (${chosen.key}), ${chosen.km} km` : `none within ${MAX_KM} km (nearest listed: ${near.map((r) => `${r.name} ${r.km} km`).join(', ') || 'none'})`}`);
  console.log(log[log.length - 1]);
}
out.n = Object.keys(out.sites).length; out.looked = sites.filter(inRegion).length;
writeFileSync('public/observatories/csc.json', JSON.stringify(out, null, 1) + '\n');
console.log(`csc.json: ${out.n} of ${out.looked} North American observatories have a chart within ${MAX_KM} km`);
