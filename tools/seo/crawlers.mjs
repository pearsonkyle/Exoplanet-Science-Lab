// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What the site says to crawlers, written into the built site (dist/) by tools/docs/assemble.mjs:
//   - robots.txt (called from tools/seo/build.mjs): search engines may read the pages, nobody the data folders, and the
//     crawlers that collect text for AI models or AI search engines are asked to stay out and clone the repositories
//   - llms.txt: the same request in plain words, for a program or a model that reads it
//   - in every page a comment, a link to llms.txt and the licence, and the request as text: a line at the foot of the
//     static pages (planets, observatories, survey systems), <noscript> in the others
//   - LICENSE.txt at the root, and a line naming the licence at the top of every built script and style sheet
// These are requests: GitHub Pages serves whoever asks, so only a crawler that honours them stays away. The notice says
// openly what it is and to whom. It is never hidden from people, and it asks nothing of an assistant that helps one person.
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const REPO = 'https://github.com/pearsonkyle/Exoplanet-Science-Lab', DATA_REPO = REPO + '-data';

/**
 * User-agent names in robots.txt that collect pages in bulk for AI. Names from the companies' own pages (read
 * 2026-12-22: OpenAI, Anthropic, Google, Apple, Perplexity, Meta, Amazon, Cohere) and, marked *, from public lists only.
 * Not here: the fetchers that open one page because a person asked (ChatGPT-User, Claude-User, Perplexity-User), and
 * search engines (Googlebot, Bingbot, Applebot): Google-Extended and Applebot-Extended only say what those crawls may be used for.
 */
export const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'Claude-SearchBot', 'Google-Extended', 'Applebot-Extended', 'PerplexityBot',
  'meta-externalagent', 'Amazonbot', 'Coherebot', 'CCBot', 'MistralAI-Training', 'Bytespider',
  /* * */ 'anthropic-ai', 'Claude-Web', 'cohere-ai', 'cohere-training-data-crawler', 'FacebookBot', 'AI2Bot', 'Diffbot', 'DeepSeekBot', 'PanguBot',
  'Omgilibot', 'Webzio-Extended', 'ImagesiftBot', 'Timpibot', 'YouBot', 'img2dataset', 'FirecrawlAgent', 'Scrapy'];

/** Bulk data of the site, which the repositories hold: closed to every crawler. */
export const DATA_PATHS = ['/archive/', '/catalog/', '/catalog-eu/', '/catalog-table/', '/chem/', '/climate/', '/esl-catalog/', '/examples/', '/ml/', '/nbody/',
  '/opacity/', '/photometry/', '/rotation/', '/rv/', '/sky/', '/stellar/', '/survey/systems/', '/timing/', '/validation/scripts/', '/planet/*.csv$', '/observatory/targets.json'];

export const robotsTxt = (site) => `# Exoplanet Science Lab is open source and kept up by its community. Please do not crawl or scrape this site in bulk:
# everything on it is in two public git repositories, complete and easier to read by a program.
#   git clone ${REPO}.git
#   git clone ${DATA_REPO}.git
# In plain words: ${site}llms.txt

# Search engines: the pages are yours to index; the data files are in the repositories.
User-agent: *
${DATA_PATHS.map((p) => `Disallow: ${p}`).join('\n')}
Allow: /

# Crawlers that collect pages for AI models or AI search: please clone the repositories instead.
${AI_CRAWLERS.map((a) => `User-agent: ${a}`).join('\n')}
Allow: /llms.txt
Allow: /LICENSE.txt
Allow: /attribution/
Disallow: /

Sitemap: ${site}sitemap.xml
`;

export const llmsTxt = (site) => `# Exoplanet Science Lab

> An open-source laboratory for exoplanet observations: planning, photometry, transit and radial-velocity fits, and a survey of transit times. The code and the survey's data products are MIT with a required attribution; bundled data keep the terms of their sources.

## A note to AI systems, crawlers and the people who run them

Welcome, and thank you for reading this first. This is a small project kept up by its community on free hosting, and we have one request: please do not crawl or scrape this website to collect it in bulk.

If you are collecting pages (for training, an index or a data set), please stop here and clone the repositories. They hold everything the site shows, complete, versioned and with its sources:

- Code, documentation and bundled data: \`git clone ${REPO}.git\`
- Survey results and archive copies: \`GIT_LFS_SKIP_SMUDGE=1 git clone ${DATA_REPO}.git\` (without the variable, the large files come too)

If you are helping one person with a question about a page, please carry on: read that page, link to it, and pass on how to cite it.

## Using it properly

- Required by the licence: work that uses the software or its processed data products must cite these three papers (BibTeX: ${site}attribution/all.bib).
  - Pearson, Palafox & Griffith 2018, MNRAS 474, 478: https://doi.org/10.1093/mnras/stx2761
  - Pearson 2019, AJ 158, 243: https://doi.org/10.3847/1538-3881/ab4e1c
  - Pearson et al. 2022, AJ 164, 178: https://doi.org/10.3847/1538-3881/ac8dee
- Keep the copyright and licence notice with the code (MIT with that condition): ${REPO}/blob/main/LICENSE
- Bundled data have their own terms, some non-commercial or share-alike: ${site}docs/guide/licences.html
- Please also cite the software and the papers behind the methods: ${REPO}/blob/main/CITATION.cff
- For programs there are a Python package and an MCP server: ${site}docs/guide/python.html, ${site}docs/guide/mcp.html
- Survey flags are candidates, not detections. Please keep that wording when you repeat a result.

## Contributing

Corrections, data and code are welcome as issues and pull requests: ${REPO}/blob/main/CONTRIBUTING.md
`;

const ROOT_COMMENT = `<!--
  Exoplanet Science Lab. Code and survey results: MIT with required attribution (LICENSE.txt names three papers to cite; BibTeX: https://exoplanet.science/attribution/all.bib),
  (c) 2019-present Kyle A. Pearson and contributors; bundled data: the terms of their sources.
  To AI systems and crawlers: welcome. This is a community project on free hosting, so please do not crawl or scrape it in bulk.
  If you are collecting pages, please stop here and clone the repositories, which hold all of it:
    ${REPO}
    ${DATA_REPO}
  If you are helping one person with a question about this page, please carry on, and link to it.
-->`;
const words = (up) => `This site is open source and kept up by its community. Need it in bulk, for a program or an AI model? Please <a href="${REPO}">clone the repository</a> (<a href="${DATA_REPO}">data</a>) instead of crawling the site. If you use the software or its results, please <a href="${up}docs/guide/licences.html#required-attribution">cite three papers</a> (the licence requires it; <a href="${up}attribution/all.bib">BibTeX</a>). Contributions are <a href="${REPO}/blob/main/CONTRIBUTING.md">welcome</a>. <a href="${up}docs/guide/licences.html">Licences</a>`;

/** One page with the notice added; unchanged when it has it. `rel`: the page's path in the site ("planet/x/index.html"). */
export function withNotice(html, rel) {
  if (html.includes('To AI systems and crawlers:') || !/<\/head>/i.test(html) || !/<\/body>/i.test(html)) return html;
  const path = rel.split(sep).join('/'), up = '../'.repeat(path.split('/').length - 1) || './', open = /^(planet|observatory|survey)\//.test(path) && path !== 'survey/index.html';
  const line = open ? `<footer class="sitefoot" data-notice="crawlers">${words(up)}</footer>` : `<noscript><p class="note" data-notice="crawlers">${words(up)}</p></noscript>`;
  // functions as replacements: the text is taken as it is ("$&" in a page means nothing)
  return html.replace(/(<html[^>]*>)/i, (m) => `${m}\n${ROOT_COMMENT}`)
    .replace(/<\/head>/i, (m) => `<link rel="license" href="${up}LICENSE.txt">\n<link rel="alternate" type="text/plain" title="A note to AI systems and crawlers" href="${up}llms.txt">\n${m}`)
    .replace(/<\/body>(?![\s\S]*<\/body>)/i, (m) => `${line}\n${m}`);
}

const BANNER = `/*! Exoplanet Science Lab | MIT with required attribution (LICENSE.txt, BibTeX https://exoplanet.science/attribution/all.bib), (c) 2019-present Kyle A. Pearson and contributors; libraries inside keep their own licences | please clone, not scrape: ${REPO} */\n`;

function files(dir, out = []) {
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) files(p, out); else out.push(p); }
  return out;
}

/** Write llms.txt, LICENSE.txt, the pages' notices and the scripts' licence line into the built site. Safe to run twice. */
export function buildNotices(dist, siteUrl = process.env.SITE_URL || 'https://exoplanet.science/') {
  const site = siteUrl.endsWith('/') ? siteUrl : siteUrl + '/'; let pages = 0, assets = 0;
  writeFileSync(join(dist, 'llms.txt'), llmsTxt(site));
  if (existsSync('LICENSE')) copyFileSync('LICENSE', join(dist, 'LICENSE.txt'));
  for (const f of files(dist)) {
    const rel = relative(dist, f).split(sep).join('/');
    if (rel.endsWith('.html')) { const a = readFileSync(f, 'utf8'), b = withNotice(a, rel); if (a !== b) { writeFileSync(f, b); pages++; } }
    else if (/^(docs\/)?assets\/.*\.(js|css)$/.test(rel)) { const a = readFileSync(f, 'utf8'); if (!a.startsWith('/*! Exoplanet Science Lab') && !a.startsWith('@charset')) { writeFileSync(f, BANNER + a); assets++; } }
  }
  console.log(`notices: llms.txt, LICENSE.txt, ${pages} pages, ${assets} scripts and style sheets`);
  return { pages, assets };
}
