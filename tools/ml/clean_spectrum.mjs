// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Does taking the aliases of the signals found out of the periodogram leave a cleaner one (cleanSpectrum and the alias
// network's reading of the peaks left, src/core/searchapi.js)? Every sector of the held-out stars is searched; the
// periodogram's peaks above SNR 7.1 (local maxima 1% apart) are counted before and after, and what is left is compared
// with what is known at the star.
//   node tools/ml/clean_spectrum.mjs [--threads 12]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { searchLightCurve } from '../../src/core/searchapi.js';
import { REPO, loadStars, isTest } from './lib.mjs';

const peaksOf = (P, y, min = 7.1) => { const out = []; for (let i = 1; i + 1 < P.length; i++) if (y[i] >= min && y[i] >= y[i - 1] && y[i] >= y[i + 1]) { const last = out[out.length - 1]; if (last && Math.abs(Math.log(P[i] / last.per)) < 0.01) { if (y[i] > last.snr) { last.per = P[i]; last.snr = y[i]; } } else out.push({ per: P[i], snr: y[i] }); } return out; };
function work({ lo, hi }) {
  const cl = { alias: new Uint8Array(readFileSync(join(REPO, 'public/ml/alias.eslm'))), event: new Uint8Array(readFileSync(join(REPO, 'public/ml/event.eslm'))) }, rows = [];
  for (const st of loadStars().filter(isTest).slice(lo, hi)) for (const sec of st.sectors) {
    const t = Array.from(sec.t), f = Array.from(sec.f), R = searchLightCurve({ t, f }, { max_planets: 4, folds: false, classifier: cl }), sp = R.spectrum; if (!sp || !R.found.length) continue;
    const isKnown = (per) => st.planets.some((p) => Math.abs(per / p.per - 1) < 0.01), isFound = (per) => R.found.some((s) => Math.abs(per / s.period - 1) < 0.01);
    const raw = peaksOf(sp.periods, sp.snr).filter((p) => !isFound(p.per)), clean = peaksOf(sp.periods, sp.snr_clean).filter((p) => !isFound(p.per));
    rows.push({ host: st.host, sector: sec.sector, found: R.found.length, method: sp.clean_method, aliases: sp.aliases.length, top_raw: Math.max(0, ...raw.map((p) => p.snr)), top_clean: Math.max(0, ...clean.map((p) => p.snr)), raw: raw.length, clean: clean.length, clean_known: clean.filter((p) => isKnown(p.per)).length, raw_known: raw.filter((p) => isKnown(p.per)).length,
      own: R.found.filter((s) => peaksOf(sp.periods, sp.snr_clean, 0).some((p) => Math.abs(p.per / s.period - 1) < 0.01)).length,
      net: (sp.peaks || []).filter((q) => q.is === 'unexplained' && q.network).map((q) => ({ period: q.period, says: q.network.true_period, p: q.network.p, to: q.network.period, known: isKnown(q.network.period), self_known: isKnown(q.period) })) });
  }
  return rows;
}
if (!isMainThread) parentPort.postMessage(work(workerData));
else {
  const i = process.argv.indexOf('--threads'), threads = i > 0 ? Number(process.argv[i + 1]) : 12, n = loadStars().filter(isTest).length;
  const rows = (await Promise.all(Array.from({ length: threads }, (_, k) => new Promise((ok, bad) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { lo: Math.floor((k * n) / threads), hi: Math.floor(((k + 1) * n) / threads) } }); w.once('message', ok); w.once('error', bad); })))).flat();
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0), net = rows.flatMap((r) => r.net);
  const med = (k) => { const v = rows.map((x) => x[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const out = { built: new Date().toISOString().slice(0, 10), sectors: rows.length, by_method: { residual: rows.filter((x) => x.method === 'residual').length, comb: rows.filter((x) => x.method === 'comb').length }, comb_alias_peaks: sum('aliases'), sectors_with_a_peak_left: { before: rows.filter((x) => x.raw).length, after: rows.filter((x) => x.clean).length }, median_strongest_other_peak: { before: med('top_raw'), after: med('top_clean') }, signals_found: sum('found'), peaks_above_7_1_not_a_signal: { before: sum('raw'), after: sum('clean'), before_at_a_known_period: sum('raw_known'), after_at_a_known_period: sum('clean_known') }, signals_still_a_peak: sum('own'),
    network_on_unexplained_peaks: { n: net.length, called_alias: net.filter((q) => q.says !== 'P').length, alias_pointing_at_a_known_period: net.filter((q) => q.says !== 'P' && q.known).length, called_own_period: net.filter((q) => q.says === 'P').length, own_period_and_known: net.filter((q) => q.says === 'P' && q.self_known).length } };
  console.log(JSON.stringify(out, null, 1));
  writeFileSync(join(REPO, 'tools/ml/clean_spectrum.json'), JSON.stringify({ ...out, rows }, null, 1));
}
