// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The analyzer's work kept across page changes: when the visitor (or the assistant) goes to the planner and comes back,
// or reloads, the analysis and its fits are still there. One record per browser tab (its key lives in sessionStorage,
// so a new tab starts clean and a test's fresh page is unaffected), in its own IndexedDB database beside the saved
// analyses of store.js. Nothing is sent anywhere. The record's content is built by main.js (session documents,
// docs/FORMAT.md); this file only decides when to write and keeps the database small.

const DB = 'esl-autosave', STORE = 'tabs', VERSION = 1, KEEP = 6;   // records of the six most recent tabs

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no IndexedDB'));
    const rq = indexedDB.open(DB, VERSION);
    rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' }); };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error || new Error('could not open the autosave database'));
  });
}
const tx = async (mode, fn) => { const db = await open(); return new Promise((resolve, reject) => { const t = db.transaction(STORE, mode), rq = fn(t.objectStore(STORE)); t.oncomplete = () => { db.close(); resolve(rq && rq.result); }; t.onerror = () => { db.close(); reject(t.error); }; }); };

/** This tab's key: made on first use, kept for the tab's life (reloads and page changes included). */
export function tabKey() {
  try {
    let k = sessionStorage.getItem('esl.autosave.tab');
    if (!k) { k = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; sessionStorage.setItem('esl.autosave.tab', k); }
    return k;
  } catch { return null; }   // storage blocked: no autosave
}

// IndexedDB may drop a write started as the page unloads; what was asked for then is also kept in sessionStorage (synchronous,
// per tab), without the runs (they are written when each fit ends), and wins over an older database record on the next load
const PENDING = 'esl.autosave.pending';
const readPending = () => { try { return JSON.parse(sessionStorage.getItem(PENDING) || 'null'); } catch { return null; } };
const dropPending = () => { try { sessionStorage.removeItem(PENDING); } catch { /* storage blocked */ } };
export async function readAutosave(key) {
  if (!key) return null;
  const rec = await tx('readonly', (s) => s.get(key)).catch(() => null), p = readPending();
  if (!p || p.key !== key || (rec && rec.saved > p.saved)) return rec;
  const { runIds, ...rest } = p, ids = new Map(runIds);   // [run id, data id] as the page had them when it went
  return { ...(rec || {}), ...rest, runs: ((rec && rec.runs) || []).filter((r) => ids.has(r.id)).map((r) => ({ ...r, dataId: ids.get(r.id) })) };
}
export const clearAutosave = (key) => (key ? tx('readwrite', (s) => s.delete(key)).catch(() => null) : Promise.resolve(null));

// the writer keeps its connection open, so a write asked for as the page goes (pagehide) starts at once, not after an open
let held = null;
const holdOpen = () => (held = held || open().then((db) => { db.onclose = () => { held = null; }; db.onversionchange = () => { db.close(); held = null; }; return db; }, (err) => { held = null; throw err; }));
function putNow(db, rec) { return new Promise((resolve, reject) => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(rec); t.oncomplete = () => resolve(); t.onerror = () => reject(t.error); }); }
async function write(key, rec, db = null) {
  rec = { ...rec, key, saved: new Date().toISOString() };
  await (db ? putNow(db, rec) : holdOpen().then((d) => putNow(d, rec)));
  const p = readPending(); if (p && p.key === key && p.saved <= rec.saved) dropPending();   // not when an older write ends late
  // other tabs' records: keep the newest few (a tab closed long ago is not coming back)
  const keys = (await tx('readonly', (s) => s.getAllKeys())) || [];
  if (keys.length > KEEP) {
    const all = (await tx('readonly', (s) => s.getAll())) || [];
    const old = all.filter((r) => r.key !== key).sort((a, b) => (a.saved < b.saved ? 1 : -1)).slice(KEEP - 1);
    if (old.length) await tx('readwrite', (s) => { let last; for (const r of old) last = s.delete(r.key); return last; });
  }
}

/**
 * Debounced writer. `collect()` returns the record to keep, or null to skip this time (a fit running). schedule()
 * after any change; flush() writes now (page hidden or left: the write starts before the page goes).
 */
export function createAutosave({ key = tabKey(), collect, delay = 1200, onError = (e) => console.warn('autosave:', e) } = {}) {
  let timer = null, paused = false, ready = null;
  if (key) holdOpen().then((db) => { ready = db; db.addEventListener('close', () => { ready = null; }); }, () => {});
  const flush = (leaving = false) => {
    clearTimeout(timer); timer = null;
    if (!key || paused) return Promise.resolve(false);
    let rec; try { rec = collect(); } catch (err) { onError(err); return Promise.resolve(false); }
    if (!rec) return Promise.resolve(false);
    if (leaving) try { const { runs, ...rest } = rec; sessionStorage.setItem(PENDING, JSON.stringify({ ...rest, key, runIds: (runs || []).map((r) => [r.id, r.dataId]), saved: new Date().toISOString() })); } catch { /* too large for sessionStorage: the database write has to do */ }
    return write(key, rec, ready).then(() => true, (err) => { onError(err); return false; });
  };
  const schedule = () => { if (!key || paused) return; clearTimeout(timer); timer = setTimeout(flush, delay); };
  if (typeof addEventListener === 'function') {
    addEventListener('pagehide', () => { flush(true); });
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
  }
  return { key, schedule, flush, pause: (on = true) => { paused = on; if (on) { clearTimeout(timer); timer = null; } } };
}
