// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Site-wide navigation bar, shared by every page.
//
// A page declares where the site root is, relative to itself, with
//   <meta name="esl-root" content="../">
// and has <header id="sitebar" data-active="plan"></header>; mountNav() fills it in.
// Paths are real folders (plan/, observe/, analyze/, analyze/photometry/, search/, methods/), each with its own
// index.html, so the site works from any static host with no rewrite rules.

import { mountTips } from './tips.js';
import { THEMES, getTheme, setTheme, applyStoredTheme } from './theme.js';
import { mountNet } from './net.js';
import { registerOffline, offlineStatus, saveAllOffline } from './offline.js';

applyStoredTheme();   // the inline script in each page's <head> normally did this already, before first paint

export const TAGLINE = 'scientific modeling and uncertainty quantification in your browser';

export const SECTIONS = [
  { id: 'plan', label: 'Plan', href: 'plan/', blurb: 'Which transits can you see tonight, from where you are, and for how long.', hint: 'Transits you can see from your site' },
  { id: 'observe', label: 'Observe', href: 'observe/', blurb: 'A view of your sky from where you are, at any time.', hint: 'Your sky, now or at any time' },
  { id: 'analyze', label: 'Analyze', href: 'analyze/', blurb: 'Light curves from images, spectra over time, and fits of transits, radial velocities and timing.', hint: 'Fit light curves, RVs and timing' },
  { id: 'search', label: 'Search', href: 'search/', blurb: 'Browse known planets and candidates, with where every number comes from.', hint: 'Known planets and candidates' },
  { id: 'methods', label: 'Methods', href: 'methods/', blurb: 'Methods, validation and references: the equations and limits, how the models compare with other codes and published results, and what to cite.', hint: 'Equations, validation, how to cite' },
  { id: 'docs', label: 'Docs', href: 'docs/', blurb: 'Guides, Python labs, and the API references for the browser, the Python package and the MCP server.', hint: 'Guides, labs and APIs' },
];

/** The site root as a URL, from the page's esl-root meta tag (the page's own folder when absent). */
export function siteRoot() {
  const m = document.querySelector('meta[name=esl-root]');
  return new URL((m && m.content) || './', document.baseURI);
}

/** Fill a header element with the brand, the tagline and the section links. `active` defaults to data-active. */
export function mountNav(el, active) {
  if (!el) return;
  const root = siteRoot(), cur = active || el.dataset.active || '';
  el.classList.add('sitebar');
  el.innerHTML = '';
  const a = (href, cls, html, title) => { const x = document.createElement('a'); x.href = new URL(href, root).href; x.className = cls; x.innerHTML = html; if (title) x.title = title; return x; };
  el.append(a('./', 'sitebrand', '<span class="brand-mark"></span><b><span class="full">Exoplanet Science Lab</span><span class="short" aria-hidden="true">ESL</span></b>', 'Exoplanet Science Lab: home'));
  const tag = document.createElement('span'); tag.className = 'sitetag'; tag.textContent = TAGLINE; el.append(tag);
  const nav = document.createElement('nav'); nav.setAttribute('aria-label', 'Sections');
  // the one-line hint shows only in the folded menu (a phone), where there is no hover to read the title
  for (const s of SECTIONS) { const x = a(s.href, 'sitelink' + (s.id === cur ? ' on' : ''), `<span class="sl-name">${s.label}</span><small class="sl-hint">${s.hint}</small>`, s.blurb); if (s.id === cur) x.setAttribute('aria-current', 'page'); nav.append(x); }
  // the menu button stands in for the row of links when they do not fit (see fitNav)
  const menu = document.createElement('button'); menu.type = 'button'; menu.className = 'sitemenu'; menu.innerHTML = '<i aria-hidden="true"></i>';
  nav.id = 'sitenav'; menu.setAttribute('aria-label', 'Sections menu'); menu.setAttribute('aria-controls', 'sitenav'); menu.setAttribute('aria-expanded', 'false');
  // the theme: an icon button with a menu on a wide bar; in the folded menu, a row of choices under the links
  const tbtn = document.createElement('button'); tbtn.type = 'button'; tbtn.className = 'sitetheme'; tbtn.id = 'sitetheme';
  tbtn.title = 'Theme'; tbtn.setAttribute('aria-label', 'Theme'); tbtn.setAttribute('aria-haspopup', 'menu'); tbtn.setAttribute('aria-expanded', 'false'); tbtn.setAttribute('aria-controls', 'sitethemes');
  tbtn.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/></svg>';
  const tmenu = document.createElement('div'); tmenu.className = 'sitethemes'; tmenu.id = 'sitethemes'; tmenu.setAttribute('role', 'menu'); tmenu.setAttribute('aria-label', 'Theme'); tmenu.hidden = true;
  const trow = document.createElement('div'); trow.className = 'sitethemerow'; trow.setAttribute('role', 'group'); trow.setAttribute('aria-label', 'Theme');
  trow.innerHTML = '<span class="st-label">Theme</span>';
  const item = (t, inRow) => {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.theme = t.id; b.title = t.hint;
    b.innerHTML = `<i class="st-swatch st-${t.id}" aria-hidden="true"></i><span>${t.label}</span>`;
    if (!inRow) b.setAttribute('role', 'menuitemradio');
    b.addEventListener('click', () => { setTheme(t.id); if (!inRow) closeT(true); });
    return b;
  };
  for (const t of THEMES) { tmenu.append(item(t, false)); trow.append(item(t, true)); }
  // the offline copy: pages are kept as they are opened; this saves everything (shown only where a worker runs)
  const offs = [false, true].map((inRow) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'st-offline'; b.hidden = true; if (!inRow) b.setAttribute('role', 'menuitem'); b.innerHTML = '<i class="st-swatch st-save" aria-hidden="true"></i><span></span>'; return b; });
  let saving = false;
  const showOff = (st) => { for (const b of offs) {
    b.hidden = !st; if (!st) continue;
    const done = st.have >= st.total;
    b.querySelector('span').textContent = done ? 'Whole site saved offline' : saving ? `Saving: ${st.have} of ${st.total} files` : `Save the whole site offline (${Math.round(st.bytes / 1e6)} MB)`;
    b.disabled = done || saving; b.classList.toggle('on', done);
    b.title = done ? 'Every page, catalogue, example, table and the docs are on this device; new versions of the site are saved too. Open any page with ?nosw to remove the copy.' : 'Pages you open are kept for use without a connection as you go. This saves everything now: catalogues, examples, tables and the docs.';
  } };
  const refreshOff = () => offlineStatus().then(showOff).catch(() => {});
  for (const b of offs) b.addEventListener('click', () => { if (saving) return; saving = true; refreshOff(); saveAllOffline(showOff).catch(() => {}).finally(() => { saving = false; refreshOff(); }); });
  tmenu.append(offs[0]); trow.append(offs[1]);
  setTimeout(refreshOff, 3000); menu.addEventListener('click', refreshOff);
  const sync = () => { const cur = getTheme(); for (const b of [...tmenu.querySelectorAll('button[data-theme]'), ...trow.querySelectorAll('button[data-theme]')]) { const on = b.dataset.theme === cur; b.classList.toggle('on', on); b.setAttribute(b.getAttribute('role') === 'menuitemradio' ? 'aria-checked' : 'aria-pressed', String(on)); } };
  const openT = () => { refreshOff(); tmenu.hidden = false; tbtn.setAttribute('aria-expanded', 'true'); el.classList.add('themes-open'); sync(); (tmenu.querySelector('.on') || tmenu.firstChild).focus(); };
  const closeT = (focus) => { if (tmenu.hidden) return; tmenu.hidden = true; tbtn.setAttribute('aria-expanded', 'false'); el.classList.remove('themes-open'); if (focus) tbtn.focus(); };
  tbtn.addEventListener('click', () => (tmenu.hidden ? openT() : closeT(false)));
  tmenu.addEventListener('keydown', (e) => {
    const items = [...tmenu.children].filter((b) => !b.hidden && !b.disabled), i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
    else if (e.key === 'Escape') { e.stopPropagation(); closeT(true); }
    else if (e.key === 'Tab') closeT(false);
  });
  document.addEventListener('pointerdown', (e) => { if (!tmenu.hidden && !tmenu.contains(e.target) && !tbtn.contains(e.target)) closeT(false); });
  window.addEventListener('esl-theme', sync);
  sync();
  nav.append(trow);
  el.append(menu, nav, tbtn, tmenu);   // the theme at the far right, after the links (Docs)
  placeAssistant();   // before the bar is measured: the button is part of the row
  compactNav(el, menu, nav);
  if (window.__eslNet) mountNet();   // a rebuilt bar keeps its network indicator
}

/**
 * Keep the bar on one row whatever the width and the number of sections: when the links do not fit beside the brand
 * (or the window is phone-sized) the bar gets the class `compact`, which turns the links into a menu under a button.
 */
function compactNav(el, menu, nav) {
  const phone = typeof matchMedia === 'function' ? matchMedia('(max-width: 640px)') : { matches: false };
  const open = (on) => { el.classList.toggle('open', on); menu.setAttribute('aria-expanded', String(on)); };
  const fit = () => {
    const was = el.classList.contains('open');
    el.classList.remove('compact', 'open');                                  // measure the row as it would be
    const compact = phone.matches || nav.scrollWidth > nav.clientWidth + 1;
    el.classList.toggle('compact', compact);
    open(compact && was);
  };
  menu.addEventListener('click', () => open(!el.classList.contains('open')));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && el.classList.contains('open')) { open(false); menu.focus(); } });
  document.addEventListener('pointerdown', (e) => { if (el.classList.contains('open') && !menu.contains(e.target) && !nav.contains(e.target)) open(false); });
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) open(false); });
  let raf = 0; window.addEventListener('resize', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  fit();
}

/**
 * The assistant's button, in the site bar of every page. Only this button is part of the page: the assistant itself
 * (src/assistant/main.js) is fetched the first time the bubble is pressed, or at once when a conversation is
 * waiting to continue on this page (the assistant changed page mid-request) or its panel was left open.
 */
let assistantButton = null;
/**
 * Where the assistant's button lives: in the site bar, after the section links (an icon on a wide bar, a row of the
 * folded menu on a phone). It used to float over the bottom right corner of every page, where it lay over values,
 * buttons and plots. A page without the bar keeps the floating button.
 */
function placeAssistant() {
  const b = assistantButton; if (!b) return;
  const nav = document.querySelector('.sitebar nav');
  if (nav) { b.classList.remove('floating'); nav.insertBefore(b, nav.querySelector('.sitethemerow')); }
  else if (b.parentNode !== document.body) { b.classList.add('floating'); document.body.append(b); }
}
export function mountAssistant() {
  if (document.getElementById('esl-ai-launch') || new URLSearchParams(location.search).has('noassistant')) return;
  const b = document.createElement('button');
  b.id = 'esl-ai-launch'; b.type = 'button'; b.title = 'Assistant: ask it to set this page up or run an experiment';
  b.setAttribute('aria-label', 'Open the assistant'); b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
  b.className = 'siteai';
  b.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M8 10h8M8 13h5"/></svg><span class="sl-name">Assistant</span><small class="sl-hint">Ask it to set a page up, run a fit or write the report</small>';
  let mod = null;
  const open = async (auto) => {
    try { mod = mod || await import('../assistant/main.js'); mod.mountPanel({ root: siteRoot(), launcher: b, auto }); }
    catch (err) { b.title = 'The assistant could not be loaded: ' + ((err && err.message) || err); console.error(err); }
  };
  b.addEventListener('click', () => { const bar = b.closest('.sitebar'); if (bar && bar.classList.contains('open')) bar.querySelector('.sitemenu')?.click(); open(false); });
  assistantButton = b; placeAssistant();
  window.dispatchEvent(new Event('resize'));   // the bar measures its row again, now with the button in it
  try { const c = JSON.parse(localStorage.getItem('esl.assistant.chat.v1') || 'null'); if (c && ((c.pending && Date.now() - c.pending.at < 180000) || c.open)) open(true); } catch { /* storage unavailable: the bubble still works */ }
}

// pages that only need the bar can load this module directly
if (typeof document !== 'undefined') {
  const boot = () => { const el = document.getElementById('sitebar'); if (el && !el.classList.contains('sitebar')) mountNav(el); mountNet(); registerOffline(siteRoot()); mountTips(); mountAssistant(); import('./project.js').then((m) => m.mountProject()).catch((err) => console.warn('project checklist unavailable:', err)); import('./welcome.js').then((m) => m.mountWelcome()).catch((err) => console.warn('welcome card unavailable:', err)); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}
