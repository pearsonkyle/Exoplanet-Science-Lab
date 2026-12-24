// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Documentation site (VitePress). Built into dist/docs/ next to the web app, so the docs and the app share one
// origin on GitHub Pages: the Browser API playground drives the real analyzer in an iframe.
//   DOCS_BASE  the docs' path on the host: '/Exoplanet-Science-Lab/docs/' on github.io, '/docs/' on a custom domain
//   SITE_URL   the web app's address, for the "Open the app" links
import { defineConfig } from 'vitepress';

const base = process.env.DOCS_BASE || '/docs/';
const site = process.env.SITE_URL || base.replace(/docs\/$/, '');
const appRoot = base.replace(/docs\/$/, '');   // the app's root path on the host, where sw.js is
const repo = 'https://github.com/pearsonkyle/Exoplanet-Science-Lab';

export default defineConfig({
  title: 'Exoplanet Science Lab',
  description: 'Plan, observe, reduce and fit exoplanet observations in the browser, from Python, or through MCP.',
  base,
  cleanUrls: false,
  lastUpdated: true,
  srcExclude: ['**/references.bib', 'IMPROVEMENT_PLAN.md', 'ROADMAP.md', 'ARCHIVE.md', 'REFLECTED_LIGHT.md'],
  ignoreDeadLinks: [/^https?:\/\/localhost/, /^\.\.\//, /^\/(plan|observe|analyze|search|methods)\//],
  head: [['link', { rel: 'icon', href: base + 'favicon.svg' }], ['meta', { name: 'theme-color', content: '#0b0f18' }],
    // built docs only: the app's service worker (dist/sw.js, tools/sw/) also keeps the docs for offline reading
    ...(process.argv.includes('build') ? [['script', {}, `if('serviceWorker'in navigator&&(location.protocol==='https:'||/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname))&&!/[?&]nosw/.test(location.search))addEventListener('load',function(){navigator.serviceWorker.register(${JSON.stringify(appRoot + 'sw.js')},{scope:${JSON.stringify(appRoot)}}).catch(function(){})})`]] : [])],
  appearance: 'dark',
  markdown: { math: true, lineNumbers: false },
  vite: { define: { __SITE_URL__: JSON.stringify(site) } },
  themeConfig: {
    logo: '/favicon.svg',
    siteTitle: 'ESL Docs',
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'Python labs', link: '/labs/', activeMatch: '/labs/' },
      { text: 'Reference', items: [
        { text: 'Browser API (playground)', link: '/reference/browser-api' },
        { text: 'MCP tools', link: '/reference/mcp-tools' },
        { text: 'Python package', link: '/reference/python' },
        { text: 'JavaScript core', link: '/reference/core/' },
        { text: 'Session format', link: '/FORMAT' },
      ] },
      { text: 'Methods', link: '/METHODS' },
      { text: 'Open the app ↗', link: site },
    ],
    sidebar: {
      '/': [
        { text: 'Start here', items: [
          { text: 'Getting started', link: '/guide/getting-started' },
          { text: 'A tour of the site', link: '/guide/site' },
          { text: 'Worked examples', link: '/guide/examples' },
        ] },
        { text: 'Python labs', collapsed: false, items: [
          { text: 'Overview', link: '/labs/' },
          { text: '1 · First transit fit', link: '/labs/lab01_first_transit' },
          { text: '2 · A real TESS transit', link: '/labs/lab02_tess_transit' },
          { text: '3 · Radial velocities', link: '/labs/lab03_radial_velocities' },
          { text: '4 · Joint fit', link: '/labs/lab04_joint_fit' },
          { text: '5 · Ephemerides and decay', link: '/labs/lab05_ephemeris' },
          { text: '6 · Hidden planet from TTVs', link: '/labs/lab06_ttv' },
        ] },
        { text: 'Run it yourself', items: [
          { text: 'Atmospheres: a walk-through', link: '/guide/atmosphere' },
          { text: 'Retrieval: an atmosphere from its spectrum', link: '/guide/retrieval' },
          { text: 'A star from its light', link: '/guide/star' },
          { text: 'Transit search: cleaning, vetting, alias network', link: '/guide/transit-search' },
          { text: 'A companion from timing: table, then N-body', link: '/guide/ttv-table' },
          { text: 'Observing: time, cameras, live reduction', link: '/guide/observing' },
          { text: 'Weather and climate at an observatory', link: '/guide/weather' },
          { text: 'Python package', link: '/guide/python' },
          { text: 'MCP server', link: '/guide/mcp' },
          { text: 'Assistant and your own LLM', link: '/guide/assistant' },
          { text: 'Hosting and custom domain', link: '/guide/hosting' },
          { text: 'Development and tests', link: '/guide/development' },
          { text: 'Licences and crawlers', link: '/guide/licences' },
          { text: 'Style guide: interface and figures', link: '/guide/style' },
        ] },
        { text: 'Reference', items: [
          { text: 'Browser API', link: '/reference/browser-api' },
          { text: 'MCP and assistant tools', link: '/reference/mcp-tools' },
          { text: 'Python package', link: '/reference/python' },
          { text: 'JavaScript core', link: '/reference/core/' },
          { text: 'Session format', link: '/FORMAT' },
          { text: 'Architecture', link: '/ARCHITECTURE' },
        ] },
        { text: 'Science', items: [
          { text: 'Methods', link: '/METHODS' },
          { text: 'Validation notes', link: '/guide/validation' },
        ] },
      ],
    },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: repo + '/edit/main/docs/:path', text: 'Edit this page on GitHub' },
    search: { provider: 'local' },
    outline: { level: [2, 3] },
    footer: { message: `MIT with <a href="${base}guide/licences.html#required-attribution">required attribution</a> · Kyle A. Pearson and contributors · <a href="${base}guide/licences.html">Licences</a> · Need it in bulk? Please <a href="${repo}">clone the repository</a> instead of crawling the site`, copyright: 'Everything runs in your browser: nothing you load is uploaded.' },
  },
});
