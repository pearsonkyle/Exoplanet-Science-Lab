// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Fetching a large JSON file with a progress report, for the catalogue snapshots (several MB each).
//
// fetchJsonProgress(url, onProgress, what) -> parsed JSON. onProgress({ received, total }) is called as bytes arrive:
// `received` counts decoded bytes; `total` is the file size when the server states it for an uncompressed
// response, otherwise 0 (a compressed response states the compressed size, which cannot be compared).

import { fetchOr } from './net.js';

/** `what` names the file in the notice when it cannot be read (offline and not saved yet, or the server is down). */
export async function fetchJsonProgress(url, onProgress, what = 'A catalogue snapshot') {
  const r = await fetchOr(String(url), { what, timeout: 0 });
  if (!onProgress || !r.body || typeof r.body.getReader !== 'function') return r.json();
  const enc = r.headers.get('content-encoding'), total = !enc || enc === 'identity' ? Number(r.headers.get('content-length')) || 0 : 0;
  const reader = r.body.getReader(), chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); received += value.length;
    onProgress({ received, total });
  }
  const all = new Uint8Array(received);
  let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(all));
}

/** "2.1 of 5.1 MB", or "2.1 MB" when the total is not known. */
export function progressText({ received, total }) {
  const mb = (b) => (b / 1048576).toFixed(1);
  return total ? `${mb(received)} of ${mb(total)} MB` : `${mb(received)} MB`;
}
