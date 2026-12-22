// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The offline copy: registers the service worker that tools/sw/build.mjs writes into the built site (dist/sw.js),
// offers a reload when a new version has been saved, and saves the whole site when the visitor asks for that
// (saveAllOffline, the site bar's "Save the whole site offline"). Without that choice a visitor downloads the pages
// and scripts (a few MB) and, file by file, the data of the pages they open. Built site only: the Vite dev server has no sw.js (import.meta.env.PROD is false there).
//
// ?nosw on any page removes the worker and its caches (for development and for comparing with the network).

import { notify } from './net.js';

const isLocal = (h) => ['localhost', '127.0.0.1', '[::1]'].includes(h) || h.endsWith('.localhost');

/** The worker's view of the saved copy: { version, have, total, bytes } or null. */
export function offlineStatus() {
  const c = typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!c) return Promise.resolve(null);
  return new Promise((res) => {
    const ch = new MessageChannel(), t = setTimeout(() => res(null), 3000);
    ch.port1.onmessage = (e) => { clearTimeout(t); res(e.data); };
    c.postMessage({ type: 'status' }, [ch.port2]);
  });
}

const ALL_KEY = 'esl.offline.all';
/** Did this visitor choose to keep the whole site offline? */
export const wantsAll = () => { try { return localStorage.getItem(ALL_KEY) === '1'; } catch { return false; } };

/**
 * Save every file of the site now (the visitor's choice, remembered). `onProgress` gets the worker's status about once
 * a second; resolves with the final status ({ have, total, bytes, failed }).
 */
export async function saveAllOffline(onProgress) {
  const c = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!c) throw new Error('the offline copy is not available on this page');
  try { localStorage.setItem(ALL_KEY, '1'); } catch { /* private mode: saved this once */ }
  const tick = setInterval(() => offlineStatus().then((st) => st && onProgress && onProgress(st)), 1000);
  try { return await new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = (e) => res(e.data); c.postMessage({ type: 'warm' }, [ch.port2]); }); }
  finally { clearInterval(tick); }
}

export function registerOffline(root) {
  const env = import.meta.env || {};
  if (!env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator) || window.__eslSW) return;
  window.__eslSW = true;
  if (new URLSearchParams(location.search).has('nosw')) {
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    if (window.caches) caches.keys().then((ks) => ks.filter((k) => k.startsWith('esl-')).forEach((k) => caches.delete(k))).catch(() => {});
    return;
  }
  if (location.protocol !== 'https:' && !isLocal(location.hostname)) return;   // workers need a secure origin
  let asked = false;
  const offerReload = (reg) => {
    if (!reg.waiting || !navigator.serviceWorker.controller) return;
    notify('A new version of the site has been saved.', { sticky: true, action: { label: 'Reload', run: () => { asked = true; reg.waiting && reg.waiting.postMessage({ type: 'skip-waiting' }); } } });
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (asked) location.reload(); });
  navigator.serviceWorker.register(new URL('sw.js', root).href, { scope: root.href }).then((reg) => {
    offerReload(reg);
    reg.addEventListener('updatefound', () => { const w = reg.installing; if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offerReload(reg); }); });
    // the rest of the site (catalogue snapshots, examples, tables, the docs: over 100 MB) is saved as pages ask for
    // it; all of it only for a visitor who chose "Save the whole site offline" (remembered, so a new version of the
    // site is completed again), and not while the browser's Save data is on
    const conn = navigator.connection;
    if (!wantsAll() || (conn && conn.saveData)) return;
    const warm = () => navigator.serviceWorker.ready.then((r) => r.active && r.active.postMessage({ type: 'warm' }));
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1));
    const later = () => setTimeout(() => idle(warm, { timeout: 10000 }), 4000);
    if (document.readyState === 'complete') later(); else window.addEventListener('load', later, { once: true });
  }).catch((err) => console.warn('offline copy unavailable:', err && err.message));
}
