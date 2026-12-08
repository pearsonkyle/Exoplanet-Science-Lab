// One page per surveyed system in the built site, for search engines and for links: dist/survey/<slug>/index.html.
// Each is the built survey page with its own title, description and a plain summary of the results in the markup
// (the planets, our ephemeris, the transits timed, flags; what the follow-up search flagged), and names its system in
// <meta name="esl-system">, which src/survey/main.js opens when the address has no ?system=. The page's script then
// draws the full page over the summary. tools/docs/assemble.mjs calls this before the sitemap is written
// (tools/seo/build.mjs), so every system page is in sitemap.xml with a canonical address.
//
//   node tools/seo/survey_pages.mjs [dist]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fin = Number.isFinite;

import { systemSlug, planetSlug } from '../../src/site/slugs.js';
/** The folder name of a system's page: "WASP-148" → "wasp-148", "TOI-1408" → "toi-1408"; no host: "tic-<n>" (src/site/slugs.js). */
export { systemSlug };

/** What a crawler reads of one system: { title, description, html }. */
export function systemSummary(S) {
  const name = S.host || `TIC ${S.tic}`, planets = S.planets || [], rows = [];
  for (const P of planets) {
    const t = P.timing || {}, e = t.ephemeris, f = (P.fit && P.fit.parameters) || null;
    rows.push(`<tr><td><a href="../../planet/${planetSlug(P.name)}/" title="The planet: catalogue values, published times, next transits">${esc(P.name)}</a>${P.candidate_of_tess ? ' (TESS candidate)' : ''}</td><td>${e && fin(e.per) ? `${e.per.toFixed(7)} ± ${fin(e.per_err) ? e.per_err.toFixed(7) : '?'}` : '—'}</td><td>${e && fin(e.t0) ? `${e.t0.toFixed(5)} ± ${fin(e.t0_err) ? e.t0_err.toFixed(5) : '?'}` : '—'}</td><td>${t.n ?? '—'}</td><td>${fin(t.span_days) ? t.span_days.toFixed(0) : '—'}</td><td>${esc((t.flags || []).join(', ') || '—')}</td></tr>`);
  }
  const R = S.followup && S.followup.residual, cands = R ? R.peaks.filter((p) => p.flag === 'candidate') : [], over = R ? R.peaks.filter((p) => p.flag === 'threshold') : [];
  const follow = R ? `<p>Search with the known transits subtracted: ${over.length ? `${over.length} signal${over.length > 1 ? 's' : ''} above the search's threshold (SNR 7.1 with SDE 7)` : 'no signal reaches the search\'s threshold (SNR 7.1 with SDE 7)'}; ${cands.length} dip${cands.length === 1 ? '' : 's'} flagged from SNR ${(R.threshold && R.threshold.flag_snr) || 4} as candidates to look at${cands.filter((p) => p.repeats).length ? `, ${cands.filter((p) => p.repeats).length} of them repeating in every TESS season (${cands.filter((p) => p.repeats).map((p) => `${p.per.toFixed(3)} d`).join(', ')})` : ''}. A flag is a reason to look, not a detection.</p>` : '';
  const found = S.search && S.search.found ? `<p>Transit search of ${S.search.sectors ? S.search.sectors.length : 'the'} TESS sectors: ${S.search.found.length} periodic signal${S.search.found.length === 1 ? '' : 's'} found.</p>` : '';
  const pl = planets.map((p) => p.name).join(', ');
  const title = `${name}: TESS transit times, ephemeris and transit search · ESL survey`;
  const description = `${name}${pl ? ` (${pl})` : ''}: transit mid-times measured in TESS light curves by the Exoplanet Science Lab survey, the ephemeris through them, timing residuals, a fit of all transits, the star from its magnitudes and a search for other transit signals.`.slice(0, 300);
  const html = `<section id="static-summary"><h2>${esc(name)}${S.tic ? ` (TIC ${S.tic})` : ''}</h2>`
    + (rows.length ? `<div class="scroll xscroll"><table><thead><tr><th>Planet</th><th>Period (d)</th><th>T0 (BJD_TDB)</th><th>Transits timed</th><th>Span (d)</th><th>Flags</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` : '')
    + (planets.length ? `<p>The planet${planets.length > 1 ? 's' : ''} themselves (catalogue values, published transit times, the next transits from any observatory): ${planets.map((p) => `<a href="../../planet/${planetSlug(p.name)}/">${esc(p.name)}</a>`).join(', ')}.</p>` : '')
    + found + follow + `<p class="hint">Built ${esc(S.built || '')} (${esc(S.version || '')}). The figures and the full tables load with the page.</p></section>`;
  return { title, description, html };
}

/** Write the pages; returns their slugs. Nothing is written when the built survey page or its index is missing. */
export function buildSurveyPages(dist = 'dist') {
  const shell = join(dist, 'survey/index.html'), idx = join(dist, 'survey/index.json');
  if (!existsSync(shell) || !existsSync(idx)) { console.log('survey pages: no built survey page or index, none written'); return []; }
  const base = readFileSync(shell, 'utf8'), I = JSON.parse(readFileSync(idx, 'utf8')), slugs = [], seen = new Set();
  for (const s of I.systems) {
    const f = join(dist, 'survey/systems', `${s.tic}.json`); if (!existsSync(f)) continue;
    const S = JSON.parse(readFileSync(f, 'utf8')), slug = systemSlug(S); if (seen.has(slug) || ['systems', 'assets'].includes(slug)) continue; seen.add(slug);
    const { title, description, html } = systemSummary(S);
    let page = base
      .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
      .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(description)}">`)
      .replace('<meta name="esl-root" content="../">', `<meta name="esl-root" content="../../">\n<meta name="esl-system" content="${esc(S.host || S.tic)}">`)
      .replace(/((?:src|href)=")\.\.\//g, '$1../../')
      .replace('<div id="app"></div>', `<div id="app">${html}</div>`);
    if (!page.includes('esl-system') || !page.includes('static-summary')) throw new Error(`survey pages: the built survey page changed shape (${slug})`);
    mkdirSync(join(dist, 'survey', slug), { recursive: true }); writeFileSync(join(dist, 'survey', slug, 'index.html'), page); slugs.push(slug);
  }
  console.log(`survey pages: ${slugs.length} system pages in ${dist}/survey/<system>/`);
  return slugs;
}

if (import.meta.url === `file://${process.argv[1]}`) buildSurveyPages(process.argv[2] || 'dist');
