// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The ESL survey's packed hosts in the data repository (systems/<folder>/, tools/survey/publish_systems.mjs): where
// pages read them, and one host's small files. `?systemsbase=/path/` reads another copy on this site first (a path of
// this origin only: the dev server's /data-src/systems/ before a batch is published).
import { fetchOr } from './net.js';
import { TESS_DATA_REPO, gunzipText } from '../core/tessproducts.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_]+/g, '');
export function systemsBases() {
  const b = new URLSearchParams(location.search).get('systemsbase');
  return [...(b && /^\/[\w./-]*\/$/.test(b) && !b.includes('..') ? [b] : []), `https://raw.githubusercontent.com/${TESS_DATA_REPO}/main/systems/`, `https://cdn.jsdelivr.net/gh/${TESS_DATA_REPO}@main/systems/`];
}
/** The index entry of a host (by name, planet name or TIC id) in systems/index.json. */
export function systemsEntry(I, want) { const w = String(want).replace(/^TIC\s*/i, ''); return ((I && I.systems) || []).find((s) => String(s.tic) === w || norm(s.host) === norm(want) || (s.planets || []).some((p) => norm(p.name || p) === norm(want))) || null; }

let indexP = null;
/** { base, index } of the first address that answers, or null; asked once per page. */
export function systemsIndex() {
  return (indexP ??= (async () => { for (const base of systemsBases()) { const I = await fetchOr(`${base}index.json`, { what: 'the ESL data repository (GitHub)', as: 'json', fallback: null }).catch(() => null); if (I && I.systems) return { base, index: I }; } return null; })());
}
/** A host's file from the data repository (text; .gz opened), or null when the host or the file is not there. */
export async function systemsFile(want, file) {
  const X = await systemsIndex(); if (!X) return null; const e = systemsEntry(X.index, want); if (!e) return null;
  const buf = await fetchOr(`${X.base}${encodeURIComponent(e.folder)}/${file}`, { what: 'the ESL data repository (GitHub)', as: 'arrayBuffer', timeout: 60000, fallback: null, quiet404: true }).catch(() => null);
  if (!buf) return null;
  // a server that sends the file with Content-Encoding: gzip has already opened it
  const u = new Uint8Array(buf); return { entry: e, text: u[0] === 0x1f && u[1] === 0x8b ? await gunzipText(u) : new TextDecoder().decode(u) };
}
