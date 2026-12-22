// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The addresses of the static pages the build writes (tools/seo/): one rule each, shared by the builders and by the
// pages that link to them. No DOM.
//   planet/<slug>/        planetSlug("WASP-12 b") = "wasp-12-b", "Teegarden's Star b" → "teegardens-star-b"
//   survey/<slug>/        systemSlug({ host: "WASP-148" }) = "wasp-148"; no host: "tic-<n>"
//   observatory/<slug>/   siteSlug({ name: "Maunakea Observatories, Hawaii" }) = "maunakea-observatories-hawaii"

const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/['’]/g, '').replace(/[^a-z0-9+]+/g, '-').replace(/^-+|-+$/g, '');

/** The address of a planet's page. */
export const planetSlug = (name) => slug(name);
/** The address of a surveyed system's page (tools/seo/survey_pages.mjs). */
export const systemSlug = (s) => (s.host || `TIC ${s.tic}`).toLowerCase().replace(/[^a-z0-9+]+/g, '-').replace(/^-|-$/g, '');
/** The address of an observatory's page (a site of public/observatories/sites.json). */
export const siteSlug = (site) => slug(site.name);
