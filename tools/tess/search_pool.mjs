// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Worker threads for src/core/transitsearch.js: transitSearchAsync's `spectrum` computed over spectrumRanges by n
// workers and merged with finishSpectrum (the same spectrum as boxSpectrum, n times faster on n free cores).
//
//   const pool = searchPool(8); const r = await transitSearchAsync(t, f, { ...opts, spectrum: pool.spectrum }); pool.close();
import { Worker } from 'node:worker_threads';
import { cpus } from 'node:os';
import { spectrumRanges, finishSpectrum } from '../../src/core/transitsearch.js';

export function searchPool(n = Math.max(1, Math.min(8, cpus().length - 2))) {
  const workers = Array.from({ length: n }, () => new Worker(new URL('./search_worker.mjs', import.meta.url)));
  let loaded = null, seq = 0;
  const ask = (w, msg) => new Promise((res, rej) => { const id = ++seq; const on = (m) => { if (m.id !== id) return; w.off('message', on); m.error ? rej(new Error(m.error)) : res(m.part); }; w.on('message', on); w.postMessage({ ...msg, id }); });
  return {
    n,
    async spectrum(L, so) {
      // the light curve once per search (the same L object across its iterations), then a range and the mask each time
      if (loaded !== L) { await Promise.all(workers.map((w) => ask(w, { load: { t: L.t, f: L.f, sigma: L.sigma, base: L.base, span: L.span, betas: L.noise.betas, white: L.noise.white } }))); loaded = L; }
      const ranges = spectrumRanges(L, so, n);
      const parts = await Promise.all(ranges.map(([fLo, fHi], k) => ask(workers[k], { run: { ...so, keep: so.keep, fLo, fHi, pairs: k === 0, finish: false } })));
      return finishSpectrum(parts, { peaks: so.peaks || 40 });
    },
    close() { for (const w of workers) w.terminate(); },
  };
}
