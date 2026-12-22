// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The site's rules for crawlers (tools/seo/crawlers.mjs), read back with a small robots.txt reader written from RFC 9309:
// the group that names the crawler, else "*"; the longest matching path decides, Allow on a tie. And the pages' notice.
import { readdirSync } from 'node:fs';
import { robotsTxt, llmsTxt, withNotice, AI_CRAWLERS, DATA_PATHS } from '../tools/seo/crawlers.mjs';
import { readFileSync } from 'node:fs';
import { attributionMarkdown } from '../tools/survey/attribution.mjs';
import { ATTRIBUTION, REFS } from '../src/validation/refs.js';
import { withHeader, linesFor, hasHeader } from '../tools/licence/headers.mjs';
let ok = true; const check = (n, c, d = '') => { ok = ok && !!c; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${d !== '' ? `  (${d})` : ''}`); };
const site = 'https://exoplanet.science/', R = robotsTxt(site);
function allowed(txt, agent, path) {
  const groups = []; let g = null, open = false;
  for (const l of txt.split('\n')) { const m = /^([\w-]+)\s*:\s*(.*?)\s*$/.exec(l.replace(/#.*/, '')); if (!m) continue; const k = m[1].toLowerCase();
    if (k === 'user-agent') { if (!open) groups.push(g = { who: [], rules: [] }); g.who.push(m[2].toLowerCase()); open = true; } else if (k === 'allow' || k === 'disallow') { open = false; if (m[2]) g.rules.push([k === 'allow', m[2]]); } }
  const own = groups.filter((x) => x.who.includes(agent.toLowerCase())), use = own.length ? own : groups.filter((x) => x.who.includes('*')); let best = [true, -1];
  for (const [a, p] of use.flatMap((x) => x.rules)) { const re = new RegExp('^' + p.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\?\$$/, '$')); if (re.test(path) && (p.length > best[1] || (p.length === best[1] && a))) best = [a, p.length]; }
  return best[0];
}
const pages = ['/', '/analyze/', '/planet/wasp-12-b/', '/survey/kepler-9/', '/observatory/', '/docs/guide/licences.html', '/observe/', '/assets/index-abc.js', '/sitemap.xml'];
check('search engines may read every page', ['Googlebot', 'Bingbot', 'Applebot', 'DuckDuckBot'].every((a) => pages.every((p) => allowed(R, a, p))));
check('nobody the bulk data', ['Googlebot', 'SomeBot'].every((a) => ['/opacity/h2o.eslo', '/rv/dace/index.json', '/survey/systems/1.json', '/planet/wasp-12-b/times.csv', '/catalog/index.json'].every((p) => !allowed(R, a, p))));
check('AI crawlers no page', AI_CRAWLERS.every((a) => pages.every((p) => !allowed(R, a, p))), `${AI_CRAWLERS.length} names`);
check('but the note and the licence', AI_CRAWLERS.every((a) => allowed(R, a, '/llms.txt') && allowed(R, a, '/LICENSE.txt')));
check('a fetch one person asked for is not in the list', ['ChatGPT-User', 'Claude-User', 'Perplexity-User'].every((a) => allowed(R, a, '/planet/wasp-12-b/')));
{ const pub = readdirSync(new URL('../public/', import.meta.url), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name), open = pub.filter((d) => !DATA_PATHS.some((p) => p.startsWith(`/${d}/`)));
  check('every data folder of public/ is closed (a new one must be decided on)', open.sort().join() === 'attribution,home,observatories,wasm', open.join(', ')); }
check('llms.txt names both repositories and tells an assistant helping a person to carry on', /Exoplanet-Science-Lab\.git/.test(llmsTxt(site)) && /Exoplanet-Science-Lab-data\.git/.test(llmsTxt(site)) && /helping one person[^\n]*carry on/.test(llmsTxt(site)));
{ const page = '<!DOCTYPE html>\n<html lang="en">\n<head><title>x</title></head>\n<body><main>$& $1</main></body>\n</html>', a = withNotice(page, 'planet/x/index.html'), b = withNotice(page, 'analyze/index.html');
  check('a static page gets the request as text, an app page in <noscript>', /<footer class="sitefoot"[^>]*>.*clone the repository/.test(a) && /<noscript>.*clone the repository/.test(b) && a.includes('href="../../llms.txt"') && b.includes('href="../llms.txt"'));
  check('the page itself is unchanged, and a second pass adds nothing', a.includes('<main>$& $1</main>') && withNotice(a, 'planet/x/index.html') === a && a.startsWith('<!DOCTYPE html>')); }
{ const h = (p, t) => withHeader(p, t);
  check('licence lines go under "#!" and the doctype, once', h('a.mjs', '#!/usr/bin/env node\nx').startsWith('#!/usr/bin/env node\n// SPDX-') && h('a.html', '<!DOCTYPE html>\n<html>').startsWith('<!DOCTYPE html>\n<!-- SPDX-') && h('a.py', h('a.py', '"""doc"""')) === h('a.py', '"""doc"""'));
  check('other people\'s numbers are not labelled MIT', !/MIT/.test(linesFor('src/core/optical.js').join()) && hasHeader('src/core/optical.js', h('src/core/optical.js', 'x')) && linesFor('python/esl/_core/esl_core.js') === null); }
{ const at = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8'), where = { LICENSE: at('LICENSE'), 'CITATION.cff': at('CITATION.cff'), 'README.md': at('README.md'), 'python/README.md': at('python/README.md'), 'mcp/README.md': at('mcp/README.md'), 'licences.md': at('docs/guide/licences.md'), 'llms.txt': llmsTxt(site), 'survey results': attributionMarkdown() };
  const miss = Object.entries(where).flatMap(([n, t]) => ATTRIBUTION.filter((k) => !t.includes(REFS[k].doi)).map((k) => `${n}: ${k}`));
  check('the three papers of the attribution condition are named wherever the licence is', ATTRIBUTION.length === 3 && !miss.length, miss.join(', ') || Object.keys(where).join(', '));
  check('the Python package ships the same licence', at('LICENSE') === at('python/LICENSE'));
  const all = at('public/attribution/all.bib');
  check('the BibTeX served for each paper is the one in all.bib and the README, with the DOI', ATTRIBUTION.every((k) => { const b = at(`public/attribution/${k}.bib`); return b.includes(`{${REFS[k].doi}}`) && all.includes(b) && where['README.md'].includes(b); }) && (all.match(/@ARTICLE/g) || []).length === 3);
  const old = '#!/bin/sh\n# SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors\n# SPDX-License-Identifier: MIT\n# x\n', now = withHeader('a.sh', old);
  check('older lines are replaced by today\'s, once', now === '#!/bin/sh\n' + linesFor('a.sh').join('\n') + '\n# x\n' && withHeader('a.sh', now) === now && !hasHeader('a.sh', old) && ATTRIBUTION.every((k) => now.includes(`https://doi.org/${REFS[k].doi}\n`))); }
console.log(ok ? '\nall passed' : '\nFAILED'); process.exit(ok ? 0 : 1);
