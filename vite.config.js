// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { buildServiceWorker } from './tools/sw/build.mjs';
import { readFileSync } from 'node:fs';
import { buildPlanetPages, planetSite, readSiteData } from './tools/seo/planets.mjs';
import { buildObservatoryPages, observatorySite, readObservatoryData } from './tools/seo/observatories.mjs';

// Relative base so the built site can be dropped into any sub-path.
// Dev only: the docs are a separate VitePress site (built into dist/docs for Pages). The dev server sends /docs/... to
// `npm run docs:dev` on :5174 when it runs, and otherwise says how to start it.
const DOCS_DEV = 'http://localhost:5174';
const docsInDev = {
  name: 'esl-docs-in-dev',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!/^\/docs(\/|$)/.test(req.url)) return next();
      const up = await fetch(DOCS_DEV + '/docs/', { signal: AbortSignal.timeout(400) }).then((r) => r.ok, () => false);
      if (up) { res.statusCode = 302; res.setHeader('Location', DOCS_DEV + req.url); return res.end(); }
      res.statusCode = 404; res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><meta charset="utf-8"><title>Docs</title><body style="font:15px system-ui;background:#0b0f18;color:#dfe6f3;padding:40px;max-width:640px">
<h2>The docs are not served by this dev server</h2><p>Start them in another terminal with <code>npm run docs:dev</code> (port 5174) and reload,
or read the <a style="color:#5fd4ff" href="https://exoplanet.science/docs/">published docs</a>.</p>
<p><a style="color:#5fd4ff" href="/">Back to the app</a></p>`);
    });
  },
};

// Dev only: the planet pages (planet/, planet/<slug>/ and their CSV files) and the observatory pages (observatory/,
// observatory/<slug>/, observatory/targets.json) rendered on request from their templates and public/, as the build
// writes them, so the layout checks and the UI audit see them on the dev server. The data are read once (restart the
// server after rebuilding them); the templates on every request.
let planetData = null, obsData = null;
const planetPagesInDev = {
  name: 'esl-planet-pages-in-dev',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const m = /^\/planet\/(?:([a-z0-9+-]+)\/([a-z_]+\.csv)?)?(?:index\.html)?(?:\?.*)?$/.exec(req.url);
      if (!m) return next();
      try {
        planetData = planetData || await readSiteData('public');
        const site = planetSite(readFileSync('planet/index.html', 'utf8'), planetData);
        const page = m[1] ? site.page(m[1]) : null;
        if (m[1] && !page) return next();
        if (m[2]) { if (!page.files[m[2]]) return next(); res.setHeader('Content-Type', 'text/csv; charset=utf-8'); return res.end(page.files[m[2]]); }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(await server.transformIndexHtml(req.url, page ? page.html : site.hub()));
      } catch (err) { next(err); }
    });
    server.middlewares.use(async (req, res, next) => {
      const m = /^\/observatory\/(?:([a-z0-9+-]+)\/|(targets\.json))?(?:index\.html)?(?:\?.*)?$/.exec(req.url);
      if (!m) return next();
      try {
        planetData = planetData || await readSiteData('public');
        obsData = obsData || await readObservatoryData('public', new Set(planetSite('', planetData).entries.map((e) => e.slug)));
        const site = observatorySite(readFileSync('observatory/index.html', 'utf8'), obsData);
        if (m[2]) { res.setHeader('Content-Type', 'application/json'); return res.end(site.targetsJson); }
        const page = m[1] ? site.page(m[1]) : null;
        if (m[1] && !page) return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(await server.transformIndexHtml(req.url, page || site.hub()));
      } catch (err) { next(err); }
    });
  },
};

// Build only: the static page of each planet (planet/<slug>/, tools/seo/planets.mjs, from the built template
// planet/index.html) and of each observatory (observatory/<slug>/, tools/seo/observatories.mjs), then dist/sw.js, the offline copy of the site (tools/sw/). Written after the bundle;
// tools/docs/assemble.mjs writes sw.js again once the docs are in dist/docs, so the manifest always lists exactly what was built.
let outDir = 'dist';
const serviceWorker = {
  name: 'esl-service-worker',
  apply: 'build',
  configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
  async closeBundle() { await buildPlanetPages(outDir); await buildObservatoryPages(outDir); buildServiceWorker(outDir); },
};

export default defineConfig({
  base: './',
  // real folders, no single-page fallback: an unknown address is a 404, not the home page at the wrong depth
  // (its relative links would then nest: /docs/plan/plan/...)
  appType: 'mpa',
  plugins: [docsInDev, planetPagesInDev, serviceWorker],
  worker: { format: 'es' },
  // one HTML entry per section: real folders, so the site needs no rewrite rules on a static host
  build: { target: 'es2022', rollupOptions: { input: Object.fromEntries(['index', 'plan/index', 'observe/index', 'analyze/index', 'analyze/photometry/index', 'analyze/spectroscopy/index', 'analyze/atmosphere/index', 'analyze/retrieval/index', 'analyze/classifier/index', 'analyze/star/index', 'search/index', 'survey/index', 'planet/index', 'observatory/index', 'methods/index', 'observe/run/index',
    // redirects from the old addresses: photometry and spectroscopy moved under analyze/, validation into methods/
    'observe/photometry/index', 'observe/spectroscopy/index', 'validation/index'].map((p) => [p.replace('/index', '').replace('/', '-') || 'index', p + '.html'])) } },
  // Dev only: the NASA Exoplanet Archive sends no CORS headers, so a live query from the page goes through
  // /nea/TAP/sync?query=...&format=json. The deployed site uses the static snapshot in public/catalog instead
  // (tools/build_catalog.py).
  server: { proxy: { '/nea': { target: 'https://exoplanetarchive.ipac.caltech.edu', changeOrigin: true, rewrite: (p) => p.replace(/^\/nea/, '') } } },
});
