// Puts the built docs (docs/.vitepress/dist) under dist/docs/ next to the built app, as GitHub Pages serves them,
// adds what search engines read (tools/seo/build.mjs) and .nojekyll (no Jekyll processing of folders that start with an underscore).
import { cpSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { buildServiceWorker } from '../sw/build.mjs';
import { buildSeo } from '../seo/build.mjs';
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
buildSeo('dist');            // canonical URLs, link previews, sitemap.xml, robots.txt (before the worker hashes the pages)
buildServiceWorker('dist');   // the offline manifest, now with the docs
console.log('dist/: the app at /, the docs at /docs/');
