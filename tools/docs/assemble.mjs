// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Puts the built docs (docs/.vitepress/dist) under dist/docs/ next to the built app, as GitHub Pages serves them,
// adds what search engines read (tools/seo/build.mjs) and .nojekyll (no Jekyll processing of folders that start with an underscore).
import { cpSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { buildServiceWorker } from '../sw/build.mjs';
import { buildSeo } from '../seo/build.mjs';
import { buildNotices } from '../seo/crawlers.mjs';
import { buildSurveyPages } from '../seo/survey_pages.mjs';
import { buildPlanetPages } from '../seo/planets.mjs';
import { buildObservatoryPages } from '../seo/observatories.mjs';
const from = 'docs/.vitepress/dist', to = 'dist/docs';
if (!existsSync(from)) { console.error('build the docs first (npm run docs:build)'); process.exit(1); }
rmSync(to, { recursive: true, force: true }); cpSync(from, to, { recursive: true });
writeFileSync('dist/.nojekyll', '');
buildSurveyPages('dist');   // a page per surveyed system (before the sitemap lists the pages)
await buildPlanetPages('dist');        // a page per planet (vite build wrote them already; again here so the order is plain: pages, sitemap, worker)
await buildObservatoryPages('dist');   // a page per observatory of the planner
buildNotices('dist');        // the note to crawlers and AI systems, the licence (after every page is written, before the worker hashes them)
buildSeo('dist');            // canonical URLs, link previews, sitemap.xml, robots.txt (before the worker hashes the pages)
buildServiceWorker('dist');   // the offline manifest, now with the docs
console.log('dist/: the app at /, the docs at /docs/');
