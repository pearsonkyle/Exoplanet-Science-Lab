// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What search engines and link previews read, written into the built site (dist/) by tools/docs/assemble.mjs:
//   - a canonical URL, Open Graph and Twitter card tags in every page that has none
//   - sitemap.xml: every page except the redirect stubs (robots "noindex")
//   - robots.txt pointing at it, with the rules for crawlers (crawlers.mjs)
// The site's address comes from SITE_URL (set by .github/workflows/pages.yml), so the github.io copy and the
// custom domain each describe themselves. Without SITE_URL nothing is written.
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { robotsTxt } from './crawlers.mjs';

// the preview picture of each part of the site (960 x 480 captures, tools/docs/home_art.py)
const IMAGE = [['docs/', 'docs'], ['plan/', 'plan'], ['observe/', 'observe'], ['search/', 'search'], ['survey/', 'search'], ['planet/', 'search'], ['observatory/', 'plan'],
  ['methods/', 'methods'], ['', 'analyze']];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function htmlFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!name.startsWith('.') && name !== 'assets') htmlFiles(p, out); }
    else if (name.endsWith('.html') && name !== '404.html') out.push(p);
  }
  return out;
}

/** The page's address: folder/index.html → folder/ */
export function pageUrl(site, rel) {
  return site + rel.split(sep).join('/').replace(/(^|\/)index\.html$/, '$1');
}

/** Tags for one page; '' where the page already has them. */
export function headTags(html, url, site) {
  const title = unesc((html.match(/<title>([^<]*)<\/title>/) || [])[1] || 'Exoplanet Science Lab');
  const desc = unesc((html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '');
  const path = url.slice(site.length);
  const image = site + 'home/' + IMAGE.find(([p]) => path.startsWith(p))[1] + '.webp';
  const t = [];
  if (!/rel="canonical"/.test(html)) t.push(`<link rel="canonical" href="${esc(url)}">`);
  if (!/property="og:title"/.test(html)) {
    t.push(`<meta property="og:type" content="website">`, `<meta property="og:site_name" content="Exoplanet Science Lab">`,
      `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:url" content="${esc(url)}">`,
      `<meta property="og:image" content="${esc(image)}">`, `<meta property="og:image:width" content="960">`,
      `<meta property="og:image:height" content="480">`, `<meta name="twitter:card" content="summary_large_image">`);
    if (desc) t.push(`<meta property="og:description" content="${esc(desc)}">`);
  }
  return t.join('\n');
}

export function buildSeo(dist, siteUrl = process.env.SITE_URL) {
  if (!siteUrl) { console.log('seo: SITE_URL not set, no sitemap or canonical URLs written'); return null; }
  const site = siteUrl.endsWith('/') ? siteUrl : siteUrl + '/';
  const urls = [];
  for (const file of htmlFiles(dist)) {
    let html = readFileSync(file, 'utf8');
    if (/<meta name="robots" content="[^"]*noindex/.test(html)) continue;
    const rel = relative(dist, file), url = pageUrl(site, rel);
    const tags = headTags(html, url, site);
    if (tags) { html = html.replace('</head>', tags + '\n</head>'); writeFileSync(file, html); }
    urls.push(url);
  }
  urls.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  writeFileSync(join(dist, 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join('\n') + '\n</urlset>\n');
  writeFileSync(join(dist, 'robots.txt'), robotsTxt(site));
  console.log(`seo: ${urls.length} pages in sitemap.xml, robots.txt for ${site}`);
  return urls;
}

if (import.meta.url === `file://${process.argv[1]}`) buildSeo(process.argv[2] || 'dist');
