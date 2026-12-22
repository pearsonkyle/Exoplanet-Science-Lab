// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The transit search (src/core/transitsearch.js) against astropy's BoxLeastSquares and against simulations whose
// truth is known: the depth and its SNR in white noise, the depth's real scatter in correlated noise (what "realistic
// SNR" means), false alarms in noise alone, aliases, a single systematic dip, several planets, seasons years apart,
// and the spectrum split over workers. Real TESS systems: docs/guide/validation.md "Transit search" (tools/tess/search_tess.mjs).
import { readFileSync } from 'node:fs';
import { prepareSearch, boxSpectrum, transitSearch, fitAt, refine, resolveAlias, spectrumRanges, finishSpectrum, centralDuration, vet, characterize } from '../src/core/transitsearch.js';
import { synth, BOX_CASE } from './transitsearch_data.mjs';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const ref = JSON.parse(readFileSync(new URL('./transitsearch_reference.json', import.meta.url), 'utf8'));
const sd = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// ---- 1. a box transit in white noise, against astropy (test/make_transitsearch_reference.py) ----
{
  const { t, f } = synth(BOX_CASE), L = prepareSearch(t, f);
  // astropy's durations (1.5 ... 3.5 h), as factors of the central duration at the true period, so both search the same boxes
  const d0 = centralDuration(3.7), S = boxSpectrum(L, { pmin: 1, pmax: 13, durFactors: [1.5, 2, 2.5, 3, 3.5].map((h) => h / 24 / d0) });
  let i = 0; for (let k = 1; k < S.snr.length; k++) if (S.snr[k] > S.snr[i]) i = k;
  const white = S.snr[i] * L.noise.beta(S.dur[i]), b = ref.best;
  check('box spectrum: the peak at astropy\'s period, depth and white-noise SNR (BoxLeastSquares, same light curve, same durations)', Math.abs(S.periods[i] / b.period - 1) < 5e-4 && Math.abs(S.depth[i] / b.depth - 1) < 0.08 && Math.abs(white / b.depth_snr - 1) < 0.12,
    `P ${S.periods[i].toFixed(4)} (astropy ${b.period.toFixed(4)}), depth ${(S.depth[i] * 1e6).toFixed(0)} ppm (${(b.depth * 1e6).toFixed(0)}), white SNR ${white.toFixed(1)} (${b.depth_snr.toFixed(1)}); ${S.periods.length} periods`);
  const W0 = synth({ ...BOX_CASE, planets: [] }), L0 = prepareSearch(W0.t, W0.f);
  check('noise model: the white sigma from first differences (median of the segments) is the global one given to astropy within 0.5%; β ≈ 1 in white noise (the same noise without the transits; 1, 2, 4, 8 h)', Math.abs(L.noise.white / ref.sigma - 1) < 5e-3 && L0.noise.betas.every(([, x]) => x < 1.15),
    `σ ${(L.noise.white * 1e6).toFixed(1)} ppm, β ${L0.noise.betas.map((x) => x[1].toFixed(2)).join(' ')} (with the seven transits ${L.noise.betas.map((x) => x[1].toFixed(2)).join(' ')})`);
  const r = transitSearch(t, f, { pmin: 1, pmax: 13, max_planets: 2 }), p = r.planets[0];
  check('search: one planet, at astropy\'s period and mid-time; nothing after it', r.planets.length === 1 && Math.abs(p.per / b.period - 1) < 5e-4 && Math.abs(((p.t0 - b.t0) / b.period + 0.5) % 1 - 0.5) * b.period < 0.01,
    `P ${p.per.toFixed(5)}, T0 ${p.t0.toFixed(4)} (astropy ${b.t0.toFixed(4)}), SNR ${p.snr.toFixed(1)}, ${(r.ms / 1000).toFixed(1)} s`);
}

// ---- 2. correlated noise: the predicted error against the real scatter of the depth ----
{
  const per = 3.7, t0 = 1.3, dur = 2.5 / 24, deps = [], errs = [], white = [];
  for (let s = 0; s < 120; s++) {
    const { t, f } = synth({ seed: 1000 + s, sigma: 1e-3, red: 4e-4, tau: 0.08 }), L = prepareSearch(t, f), x = fitAt(L, per, t0, dur);
    deps.push(x.depth); errs.push(x.err); white.push(x.err / x.beta);
  }
  const real = sd(deps), pred = med(errs), w = med(white);
  check('correlated noise (AR(1) 400 ppm, 2 h, on 1000 ppm white; 120 light curves): the predicted depth error (white × β) matches the depths\' real scatter; white noise alone does not',
    real / pred > 0.8 && real / pred < 1.25 && real / w > 1.6, `real ${(real * 1e6).toFixed(0)} ppm, predicted ${(pred * 1e6).toFixed(0)} (white alone ${(w * 1e6).toFixed(0)})`);
  // false alarms: noise alone, the full search
  let fa = 0, faWhite = 0; const N = 12;
  for (let s = 0; s < N; s++) {
    const { t, f } = synth({ seed: 2000 + s, sigma: 1e-3, red: 4e-4, tau: 0.08 }), r = transitSearch(t, f, { pmin: 1, pmax: 13, max_planets: 1 });
    if (r.planets.length) fa++;
    const s0 = r.spectra[0]; let top = 0; for (let k = 0; k < s0.snr.length; k++) top = Math.max(top, s0.snr[k] * r.noise.betas[1][1]);
    if (top >= 7.1) faWhite++;
  }
  check(`noise alone (${N} light curves of the same correlated noise): no planet found; with white-noise SNR the same peaks would pass 7.1`, fa === 0 && faWhite >= N / 2, `${fa} false detections; ${faWhite} of ${N} peaks over 7.1 had their errors been white`);
}

// ---- 3. aliases ----
{
  const P0 = { per: 2.9, t0: 0.6, depth: 1500e-6, dur: centralDuration(2.9) * 0.8 };
  const { t, f } = synth({ seed: 31, sectors: [[0, 27], [27.5, 54]], planets: [P0] }), L = prepareSearch(t, f);
  const at2 = refine(L, 2 * P0.per, P0.t0, P0.dur), half = refine(L, P0.per / 2, P0.t0, P0.dur);
  const a = resolveAlias(L, at2), b = resolveAlias(L, half);
  check('aliases: from 2P the added transits are there (P/2 taken); from P/2 every other dip is empty (2P taken)', Math.abs(a.fit.per / P0.per - 1) < 1e-3 && Math.abs(b.fit.per / P0.per - 1) < 1e-3, `${at2.per.toFixed(3)} → ${a.fit.per.toFixed(4)} (${a.alias}); ${half.per.toFixed(3)} → ${b.fit.per.toFixed(4)} (${b.alias})`);
  const r = transitSearch(t, f, { max_planets: 1 });
  check('aliases: the search itself reports P, not a harmonic', Math.abs(r.planets[0].per / P0.per - 1) < 1e-3, `${r.planets[0].per.toFixed(5)}`);
}

// ---- 4. a single systematic dip ----
{
  const { t, f } = synth({ seed: 41, sigma: 1e-3, dips: [{ t: 9.3, depth: 4e-3, dur: 3 / 24 }] });
  const r = transitSearch(t, f, { pmin: 1, pmax: 13, max_planets: 1 }), s = r.spectra[0], L = prepareSearch(t, f);
  const top = s.peaks[0], x = refine(L, top.per, top.t0, top.dur), v = vet(x);
  check('a single 4 ppt dip (one event, SNR ≈ 35 alone): not reported as a planet; its best period is flagged and its robust SNR is noise', r.planets.length === 0 && v.snrRobust < 4,
    `best peak P ${top.per.toFixed(2)} SNR ${x.snr.toFixed(1)}, robust ${v.snrRobust.toFixed(1)}, flags: ${v.flags.join('; ')}`);
}

// ---- 5. three planets, two sectors ----
{
  const pl = [{ per: 1.73, t0: 0.4, depth: 900e-6 }, { per: 4.31, t0: 1.9, depth: 1200e-6 }, { per: 9.12, t0: 3.3, depth: 1800e-6 }].map((p) => ({ ...p, dur: centralDuration(p.per) * 0.9 }));
  const { t, f } = synth({ seed: 51, sectors: [[0, 27], [27.5, 54]], planets: pl }), r = transitSearch(t, f, { max_planets: 4 });
  const got = pl.map((p) => r.planets.find((q) => Math.abs(q.per / p.per - 1) < 1e-3));
  check('three planets (900, 1200, 1800 ppm; 1.73, 4.31, 9.12 d): all found, in order of SNR, nothing else', got.every(Boolean) && r.planets.length === 3,
    `${r.planets.map((q) => `${q.per.toFixed(4)} d SNR ${q.snr.toFixed(1)}`).join(', ')}; ${(r.ms / 1000).toFixed(1)} s`);
}

// ---- 6. two seasons three years apart: searched season by season, the period then coherent ----
{
  const P0 = { per: 4.2137, t0: 1.1, depth: 1200e-6, dur: centralDuration(4.2137) * 0.9 };
  const { t, f } = synth({ seed: 61, sectors: [[0, 27], [1100, 1127]], planets: [P0] }), r = transitSearch(t, f, { max_planets: 1 }), p = r.planets[0];
  // the period is set to ~1e-5 by 260 cycles between the seasons; the coherent refinement must get the right cycle count
  check('two seasons 1100 d apart: seasonal spectrum, then the coherent period (the right cycle count across the gap)', /seasonal/.test(r.spectra[0].mode) && p && Math.abs(p.per - P0.per) < 3e-5,
    `${r.spectra[0].mode}; P ${p && p.per.toFixed(6)} (true ${P0.per}), ${r.spectra[0].periods.length} periods, ${(r.ms / 1000).toFixed(1)} s`);
  // the neighbouring cycle counts (P ± P²/span) fit worse by Δχ² > 9 here, and with two transits a season 3000 d apart
  // (one cycle apart within each: a neighbouring count shifts them 40 min against each other). With one transit a
  // season any period dividing the gap fits: the best is taken and the others named
  const P1 = { per: 9.137, t0: 2.1, depth: 1500e-6, dur: centralDuration(9.137, 0.3) * 0.9 }, few = synth({ seed: 72, sectors: [[0, 14], [3000, 3014]], planets: [P1] });
  const q = transitSearch(few.t, few.f, { max_planets: 1, rho: 0.3 }).planets[0];
  const one = synth({ seed: 73, sectors: [[0, 9], [3001, 3010]], planets: [P1] }), u = transitSearch(one.t, one.f, { max_planets: 1, rho: 0.3 }).planets[0];
  check('cycle counts across the gap: settled with six transits a season 1100 d apart and with two a season 3000 d apart; with one a season, the best taken and the others named (within Δχ² = 9)',
    p.alternatives.length === 0 && q && Math.abs(q.per - P1.per) < 1e-4 && q.alternatives.length === 0 && u && u.alternatives.length > 0 && u.flags.some((x) => /cycle count/.test(x)),
    `${q ? `P ${q.per.toFixed(5)} (true ${P1.per}) SNR ${q.snr.toFixed(1)}` : 'not found'}; one a season: ${u ? `P ${u.per.toFixed(5)}, also ${u.alternatives.map((x) => x.per.toFixed(5)).join(', ')}` : 'not found'}`);
  // the spectrum computed in four ranges and merged equals the whole
  const L = prepareSearch(t, f), so = { pmin: 0.5, rho: 1, minTransits: 2 }, whole = boxSpectrum(L, so);
  const parts = spectrumRanges(L, so, 4).map(([fLo, fHi], k) => boxSpectrum(L, { ...so, fLo, fHi, pairs: k === 0, finish: false })), merged = finishSpectrum(parts);
  check('the spectrum in four frequency ranges, merged (as workers compute it), is the whole spectrum', merged.periods.length === whole.periods.length && Math.abs(merged.peaks[0].per - whole.peaks[0].per) < 1e-9 && merged.snr.every((x, i) => Math.abs(x - whole.snr[i]) < 1e-12),
    `${merged.periods.length} periods, top peak ${merged.peaks[0].per.toFixed(5)} d`);
}
// ---- 7. eclipsing binaries: the odd/even test and the secondary eclipse ----
{
  const S = [[0, 27], [27.5, 54]], P2 = 5.6, D = centralDuration(P2) * 0.8, run = (planets, seed, o = {}) => transitSearch(...Object.values(synth({ seed, sectors: S, ...o, planets })), { max_planets: 1 }).planets[0];
  const fmt = (p) => p ? `P ${p.per.toFixed(4)}: ${p.flags.filter((x) => /odd\/even|secondary/.test(x)).join('; ') || 'no flag'}` : 'nothing found';
  // two eclipses of 3000 and 1800 ppm half an orbit apart: found at half the binary's period, the depths alternate
  const a = run([{ per: P2, t0: 1, depth: 3000e-6, dur: D }, { per: P2, t0: 1 + P2 / 2, depth: 1800e-6, dur: D }], 81);
  // equal eclipses at phase 0.49 (an eccentric orbit): found at half the period, the times alternate by 81 min
  const b = run([{ per: P2, t0: 1, depth: 2500e-6, dur: D }, { per: P2, t0: 1 + 0.49 * P2, depth: 2500e-6, dur: D }], 86);
  // equal eclipses at phase 0.40: found at the binary's period, the other eclipse a secondary as deep as the transit
  const c = run([{ per: P2, t0: 1, depth: 2000e-6, dur: D }, { per: P2, t0: 1 + 0.40 * P2, depth: 2000e-6, dur: D }], 83);
  check('eclipsing binaries: alternating depths (3000/1800 ppm) flagged by odd/even depth; equal eclipses 0.49 of an orbit apart by odd/even time; 0.40 apart by a secondary as deep as the transit',
    a && Math.abs(a.per - P2 / 2) < 1e-3 && a.eb_like && Math.abs(a.odd_even.depth_sigma) > 5 && b && Math.abs(b.per - P2 / 2) < 1e-2 && b.eb_like && Math.abs(b.odd_even.dt_sigma) > 3 && Math.abs(b.odd_even.dt_min) > 40
    && c && Math.abs(c.per - P2) < 1e-3 && c.eb_like && c.secondary.ratio > 0.5,
    `${fmt(a)} | ${fmt(b)} (Δt ${b && b.odd_even.dt_min.toFixed(0)} min) | ${fmt(c)}`);
  // a hot Jupiter with its dayside (300 ppm at phase 0.5 behind an 8000 ppm transit): the secondary is named, not a binary
  const d = run([{ per: 2.8, t0: 1, depth: 8000e-6, dur: centralDuration(2.8) * 0.8 }, { per: 2.8, t0: 2.4, depth: 300e-6, dur: centralDuration(2.8) * 0.8 }], 85, { sigma: 5e-4 });
  check('a planet\'s secondary eclipse (300 ppm, 4% of the transit): reported as the planet\'s dayside, not an eclipsing binary', d && !d.eb_like && d.secondary && Math.abs(d.secondary.phase - 0.5) < 0.02 && d.flags.some((x) => /dayside/.test(x)),
    d ? `secondary at phase ${d.secondary.phase.toFixed(3)}, ${(d.secondary.depth * 1e6).toFixed(0)} ppm, SNR ${d.secondary.snr.toFixed(1)}` : 'not found');
  // planets: the odd − even depths and times over their errors are unit normal (white noise); nothing flagged
  const dd = [], tt = []; let flagged = 0;
  for (let s = 0; s < 150; s++) {
    const P = 1.5 + (s % 11) * 0.7, dur = centralDuration(P) * (0.6 + 0.04 * (s % 9)), t0 = 0.3 + 0.01 * s;
    const { t, f } = synth({ seed: 5000 + s, sectors: S, planets: [{ per: P, t0, depth: (500 + 40 * (s % 37)) * 1e-6, dur }] }), x = characterize(t, f, { per: P, t0, dur });
    if (x && x.odd_even) { dd.push(x.odd_even.depth_sigma); if (x.odd_even.dt_sigma) tt.push(x.odd_even.dt_sigma); if (x.eb_like) flagged++; }
  }
  const rms = (v) => Math.sqrt(v.reduce((p, q) => p + q * q, 0) / v.length);
  check('planets (150, SNR 10 to 80): (odd − even)/σ of depths and of times have unit scatter; none taken for a binary', dd.length > 140 && Math.abs(rms(dd) - 1) < 0.15 && Math.abs(rms(tt) - 1) < 0.15 && flagged <= 1,
    `depths rms ${rms(dd).toFixed(2)}, times rms ${rms(tt).toFixed(2)} (${tt.length}); ${flagged} flagged`);
}
process.exit(ok ? 0 : 1);
