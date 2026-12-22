// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The live part of a planet's static page (planet/<slug>/, written by tools/seo/planets.mjs): its next transits and
// secondary eclipses from the time now (clock.now()), never from the build, and for a chosen observatory the
// altitudes, the Sun and whether the whole event can be observed, all with the planner's code (src/plan/events.js on
// src/core/observability.js) and the planner's target, which the page carries (#esl-target). The site defaults to
// the one the visitor chose on the Plan page; nothing is saved from here.
import clock from '../site/clock.js';
import { siteRoot } from '../site/nav.js';
import { siteJson } from '../site/net.js';
import * as O from '../core/observability.js';
import * as E from '../plan/events.js';
import { groupSites } from '../plan/sites.js';
import { siteSlug } from '../site/slugs.js';
import { esc, minutes } from '../search/format.js';

const $ = (id) => document.getElementById(id);
const data = $('esl-target');
if (data) start(JSON.parse(data.textContent)).catch((err) => { $('obs-live').innerHTML = `<p class="note" role="alert">Could not compute the transits: ${esc(err.message || err)}</p>`; });

const VERDICT = { full: ['Yes', 'with its baseline: dark and above the limit throughout'], event: ['Yes', 'the event itself; the baseline is cut short'], partial: ['Partly', ''], day: ['No', 'daylight'], low: ['No', 'below the altitude limit'], none: ['No', 'neither contact can be seen'] };

async function start({ target, name }) {
  const tg = E.unpackTarget(target), sel = $('obs-site'), root = siteRoot();
  let sites = [];
  try { sites = (await siteJson(new URL('observatories/sites.json', root), 'The list of observatories')).sites || []; } catch { /* times only */ }
  const byId = new Map(sites.map((s) => [s.id, s])), saved = E.savedPlanSite(localStorage, byId);
  if (saved && saved.id === 'custom') byId.set('custom', saved);
  sel.insertAdjacentHTML('beforeend', (saved && saved.id === 'custom' ? `<option value="custom">Your site on the Plan page (${saved.lat.toFixed(2)}°, ${saved.lon.toFixed(2)}°)</option>` : '')
    + groupSites(sites).map(([label, list]) => `<optgroup label="${esc(label)}">${list.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</optgroup>`).join(''));
  sel.value = saved ? saved.id : '';
  const draw = () => render(tg, name, byId.get(sel.value) || null, root);
  sel.addEventListener('change', draw);
  draw(); setInterval(draw, 5 * 60 * 1000);
}

function render(tg, name, site, root) {
  const now = O.jdFromDate(clock.now()), events = E.upcomingEvents(tg, now, { count: 12 });
  const rows = site ? E.atSite(tg, events, site) : events, tz = site && site.tz ? site.tz : 'UTC', F = E.clockIn(tz), U = E.clockIn('UTC');
  const plan = $('obs-plan'), page = $('obs-sitepage');
  plan.href = new URL(`plan/?planet=${encodeURIComponent(name)}${site && site.id !== 'custom' ? `&site=${encodeURIComponent(site.id)}` : ''}`, root).href;
  if (site && site.id !== 'custom') { page.hidden = false; page.href = new URL(`observatory/${siteSlug(site)}/`, root).href; page.textContent = `Tonight from ${site.name}`; } else page.hidden = true;
  if (!rows.length) { $('obs-live').innerHTML = '<p class="note">No transit in the next 400 days: the ephemeris has no duration or period.</p>'; return; }
  const deg = (x) => `${Math.round(x) < 0 ? '−' : ''}${Math.abs(Math.round(x))}°`, sky = (x) => (x <= -18 ? 'night' : x <= -0.833 ? 'twilight' : 'day'), sig = (e) => (tg.hasErr && Number.isFinite(e.sigma) ? `± ${minutes(e.sigma * 1440)}` : 'unknown');
  const head = `<tr><th scope="col">Event</th><th scope="col">${site ? 'Night of' : 'Date'} (${esc(tz === 'UTC' ? 'UTC' : tz.replace(/_/g, ' '))})</th><th scope="col" class="n">Ingress</th><th scope="col" class="n">Mid</th><th scope="col" class="n">Egress</th><th scope="col" class="n">±1σ</th>`
    + (site ? '<th scope="col" class="n">Altitude</th><th scope="col" class="n">Sun at mid</th><th scope="col">Observable</th>' : '') + '</tr>';
  const body = rows.map((e) => {
    const kind = e.kind === 'eclipse' ? `<span title="${esc(e.assumed || 'secondary eclipse: the planet behind the star')}">Eclipse${e.assumed ? '*' : ''}</span>` : 'Transit';
    let tail = '';
    if (site) {
      const [word, why] = VERDICT[e.verdict], cov = e.verdict === 'partial' && e.seen ? `${Math.round(100 * e.seen.coverage)}% of it` : why;
      tail = `<td class="n">${e.alt.map(deg).join(' → ')}</td><td class="n">${deg(e.sun)} <span class="hint inline">${sky(e.sun)}</span></td><td class="obs-${e.verdict}"><b>${word}</b>${cov ? `<span class="hint">${esc(cov)}</span>` : ''}</td>`;
    }
    return `<tr><td>${kind}</td><td>${esc(F.day(site ? O.noonBefore(e.mid, site.lon) : e.mid))}</td><td class="n">${F.hm(e.ingress)}</td><td class="n">${F.hm(e.mid)}</td><td class="n">${F.hm(e.egress)}</td><td class="n">${sig(e)}</td>${tail}</tr>`;
  }).join('');
  const assumed = rows.find((e) => e.assumed);
  $('obs-live').innerHTML = `<div class="tbl"><table class="obs"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
    + `<p class="note">Computed in your browser at ${U.hm(now)} UTC, ${esc(U.day(now))}${site ? `, for ${esc(site.name)} (${site.lat.toFixed(3)}°, ${site.lon.toFixed(3)}°, ${Math.round(site.elev || 0)} m); altitude at ingress → mid → egress` : ''}. ±1σ is the uncertainty of the predicted time from the ephemeris's errors${tg.eph.ref ? ` (${esc(tg.eph.ref)})` : ''}, the same for each contact.${assumed ? ` *${esc(assumed.assumed)}.` : ''}</p>`;
}
