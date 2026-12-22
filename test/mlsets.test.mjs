// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The training sets of the transit classifier (src/core/mlsets.js): the event window against analytic limits (a
// uniform star crossed centrally: depth k², width at half depth P/π asin(1/(a/R★))), its error scale against white
// noise, gaps and cadences; the injected examples; and a network trained on them (src/core/nn.js) from scratch.
import { EVENT, eventWindow, drawTransit, withGeometry, injectTransit, rebin, cutGaps, syntheticCarrier, eventSample } from '../src/core/mlsets.js';
import { createNet, accumulate, zeroGrad, adam, predict, paramCount } from '../src/core/nn.js';
import { rng } from '../src/core/lcprep.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const grid = (days, cad) => Float64Array.from({ length: Math.floor(days / cad) }, (_, i) => i * cad);
const ones = (n) => new Float64Array(n).fill(1);

// a central transit of a uniform star: P 5 d, a/R★ 12, k 0.1
const P0 = withGeometry({ per: 5, rprs: 0.1, b: 0, ars: 12, tmid: 3, ecc: 0, omega: 90, ldLaw: 'uniform', ld: [] });
const half = (P0.per / Math.PI) * Math.asin(1 / P0.ars); // between the two times the planet's centre is on the limb

// ---- 1. the window of a noise-free transit against the analytic depth and width ----
{
  const t = grid(6, 0.5 / 1440), f = injectTransit(t, ones(t.length), P0), W = eventWindow(t, f, 1e-3, P0.tmid, P0.t14);
  const w = (2 * EVENT.half * P0.t14) / EVENT.bins, floor = Math.min(...W.flux), below = W.flux.filter((v) => v < -0.5 * P0.rprs ** 2).length * w;
  const out = W.flux.filter((_, b) => Math.abs((b + 0.5) * w - EVENT.half * P0.t14) > 0.6 * P0.t14);
  check('event window of a central transit of a uniform star: depth k², width at half depth P/π asin(1/(a/R★)), flat outside', Math.abs(floor + P0.rprs ** 2) < 1e-9 && Math.abs(below - half) <= w && out.every((v) => v === 0) && W.m.every((v) => v === 1),
    `depth ${(-floor * 1e6).toFixed(2)} ppm (k² ${(P0.rprs ** 2 * 1e6).toFixed(2)}); width ${(below * 24).toFixed(3)} h (analytic ${(half * 24).toFixed(3)}, bins of ${(w * 24).toFixed(3)} h); T14 ${(P0.t14 * 24).toFixed(3)} h`);
}

// ---- 2. the scale: in white noise the bins are unit normal, whatever the cadence ----
{
  const rand = rng(11), res = [];
  for (const [cad, white] of [[2 / 1440, 1e-3], [20 / 86400, 3e-3], [10 / 1440, 4e-4]]) {
    const c = syntheticCarrier(rand, { days: 27, cadence: cad, white, gaps: [] }), z = [];
    for (let k = 0; k < 150; k++) { const W = eventWindow(c.t, c.f, white, 1 + k * 0.17, 0.12); for (let b = 0; b < EVENT.bins; b++) if (W.m[b] && W.n[b] === Math.round(W.n[b]) && Math.abs(W.x[EVENT.bins + b] - 1) < 0.26) z.push(W.flux[b] / W.scale); }
    const m = z.reduce((a, b) => a + b, 0) / z.length, s = Math.sqrt(z.reduce((a, b) => a + (b - m) ** 2, 0) / z.length);
    res.push({ cad: cad * 1440, s, n: z.length });
  }
  check('event window in white noise: flux over the scale has unit scatter at 20 s, 2 min and 10 min', res.every((r) => Math.abs(r.s - 1) < 0.05), res.map((r) => `${r.cad.toFixed(2)} min: ${r.s.toFixed(3)} (${r.n} bins)`).join(', '));
}

// ---- 3. gaps: the bins without data are masked, the others unchanged; and the same transit at 2 and at 30 min ----
{
  const t = grid(6, 2 / 1440), f = injectTransit(t, ones(t.length), P0, { exptime: 2 / 1440 }), W = eventWindow(t, f, 1e-3, P0.tmid, P0.t14);
  const lo = P0.tmid - 0.1 * P0.t14, hi = P0.tmid + 0.4 * P0.t14, keep = [...t.keys()].filter((i) => t[i] < lo || t[i] >= hi);
  const G = eventWindow(Float64Array.from(keep, (i) => t[i]), Float64Array.from(keep, (i) => f[i]), 1e-3, P0.tmid, P0.t14);
  const w = (2 * EVENT.half * P0.t14) / EVENT.bins, t0 = P0.tmid - EVENT.half * P0.t14; let masked = 0, same = true, wrong = 0;
  for (let b = 0; b < EVENT.bins; b++) {
    const a = t0 + b * w, inside = a >= lo && a + w <= hi, outside = a + w <= lo || a >= hi;
    if (inside) { if (G.m[b]) wrong++; else masked++; }
    if (outside && !(G.m[b] && G.flux[b] === W.flux[b])) same = false;
  }
  // 30-min exposures: fewer points than bins; the bins with a point agree with the 2-min curve averaged over 30 min
  const t30 = grid(6, 30 / 1440).map((v) => v + 0.004), f30 = injectTransit(t30, ones(t30.length), P0, { exptime: 30 / 1440 }), W30 = eventWindow(t30, f30, 1e-3, P0.tmid, P0.t14);
  // the reference: the instantaneous model on a 15-s grid, averaged over the 30 min about each point
  const tf = grid(6, 0.25 / 1440), ff = injectTransit(tf, ones(tf.length), P0), cum = new Float64Array(tf.length + 1); for (let i = 0; i < tf.length; i++) cum[i + 1] = cum[i] + ff[i];
  const lb = (v) => { let a = 0, c = tf.length; while (a < c) { const q = (a + c) >> 1; if (tf[q] < v) a = q + 1; else c = q; } return a; };
  const near = (x) => { let k = 0; for (let i = 1; i < t30.length; i++) if (Math.abs(t30[i] - x) < Math.abs(t30[k] - x)) k = i; const a = lb(t30[k] - 15 / 1440), c = lb(t30[k] + 15 / 1440); return (cum[c] - cum[a]) / (c - a) - 1; };
  let d30 = 0, n30 = 0; for (let b = 0; b < EVENT.bins; b++) if (W30.m[b]) { n30++; d30 = Math.max(d30, Math.abs(W30.flux[b] - near(t0 + (b + 0.5) * w))); }
  check('gaps and cadence: a gap masks its bins and leaves the rest; 30-min exposures fill some bins, equal to the model averaged over 30 min', masked >= 4 && !wrong && same && n30 < EVENT.bins && n30 > 8 && d30 < 0.01 * P0.rprs ** 2,
    `${masked} bins masked by a gap of ${(0.5 * P0.t14 * 24).toFixed(2)} h; at 30 min ${n30} of ${EVENT.bins} bins have data, largest difference from the model averaged over the exposure ${(d30 * 1e6).toFixed(0)} ppm of ${(P0.rprs ** 2 * 1e6).toFixed(0)}`);
}

// ---- 4. injected planets: durations follow the stellar density; one transit injected, the orbit untouched ----
{
  const rand = rng(5); let worst = 0, n = 0;
  for (let k = 0; k < 500; k++) {
    const rho = 0.3 * 10 ** rand(), p = drawTransit(rand, { rho });
    // T14 of a circular orbit from ρ★: (P/π) asin(√((1+k)² − b²) / (a/R★ sin i)), a/R★ = (G ρ P² / 3π)^(1/3)
    const ars = Math.cbrt((6.674e-11 * rho * 1408 * (p.per * 86400) ** 2) / (3 * Math.PI)), sinI = Math.sqrt(1 - (p.b / ars) ** 2), t14 = (p.per / Math.PI) * Math.asin(Math.sqrt((1 + p.rprs) ** 2 - p.b ** 2) / (ars * sinI));
    worst = Math.max(worst, Math.abs(p.t14 / t14 - 1)); n++;
  }
  const t = grid(12, 2 / 1440), p = { ...P0, per: 2.5 }, all = injectTransit(t, ones(t.length), p), one = injectTransit(t, ones(t.length), p, { single: true });
  const dips = (f) => { let c = 0; for (let i = 1; i < f.length; i++) if (f[i] < 1 && f[i - 1] === 1) c++; return c; };
  const i0 = [...t.keys()].filter((i) => Math.abs(t[i] - p.tmid) < p.t14);
  check('injections: T14 follows from the period and the stellar density; `single` puts in one transit of the same shape', worst < 1e-9 && dips(all) === 5 && dips(one) === 1 && i0.every((i) => all[i] === one[i]), `${n} planets, largest T14 difference ${worst.toExponential(1)}; ${dips(all)} transits in 12 d at 2.5 d, 1 with single`);
}

// ---- 5. a network trained from scratch on injected events with gaps and three cadences ----
{
  const rand = rng(2026), carriers = [];
  for (let k = 0; k < 10; k++) { const white = 3e-4 * 8 ** rand(); carriers.push(syntheticCarrier(rand, { white, red: k % 2 ? 0.3 * white : 0, tau: 0.08 })); }
  const make = () => eventSample(rand, carriers[Math.floor(rand() * carriers.length)]);
  const net = createNet({ input: { channels: EVENT.channels, length: EVENT.bins, scalars: EVENT.scalars }, layers: [
    { type: 'conv', out: 16, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 24, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 },
    { type: 'conv', out: 32, k: 3 }, { type: 'relu' }, { type: 'gpool' }, { type: 'scalars' }, { type: 'dense', out: 32 }, { type: 'relu' }, { type: 'dense', out: 2 }] }, { seed: 1 });
  const opt = adam(net, { lr: 2e-3 }), B = 32, steps = 1500; let tGen = 0, tFit = 0;
  for (let k = 0; k < steps; k++) {
    let a = performance.now(); const batch = Array.from({ length: B }, make); tGen += performance.now() - a;
    a = performance.now(); zeroGrad(net); accumulate(net, batch); opt.step(1 / B, 2e-3 * (k < steps * 0.6 ? 1 : k < steps * 0.85 ? 0.3 : 0.1)); tFit += performance.now() - a;
  }
  // the threshold: the score 1% of 3,000 new noise windows exceed; then 6,000 other events
  const cal = []; while (cal.length < 3000) { const s = make(); if (!s.y) cal.push(predict(net, s)[1]); }
  cal.sort((a, b) => a - b); const thr = cal[Math.floor(0.99 * cal.length)];
  const test = Array.from({ length: 6000 }, make), bins = [[2, 4], [4, 6], [6, 8], [8, 12], [12, 30]], hit = bins.map(() => 0), tot = bins.map(() => 0); let fp = 0, neg = 0, gap = 0, gapHit = 0, k15 = 0, k15Hit = 0, red = 0, redHit = 0;
  for (const s of test) {
    const yes = predict(net, s)[1] > thr;
    if (!s.y) { neg++; if (yes) fp++; continue; }
    const b = bins.findIndex(([a, c]) => s.snr >= a && s.snr < c); if (b >= 0) { tot[b]++; if (yes) hit[b]++; }
    if (s.snr >= 8 && s.s[2] < 0.8) { gap++; if (yes) gapHit++; }
    if (s.snr >= 8 && s.truth.k === 15) { k15++; if (yes) k15Hit++; }
    if (s.snr >= 8 && s.truth.beta > 1.5) { red++; if (yes) redHit++; }
  }
  const rec = hit.map((h, i) => h / tot[i]);
  check('a network trained on 48,000 injected events (gaps, 2, 10 and 30 min, correlated noise, trial times and durations off): at 1% false alarms, transits of SNR 8 and more are found', rec[3] > 0.93 && rec[4] > 0.98 && fp / neg < 0.025 && gapHit / gap > 0.93 && k15Hit / k15 > 0.93 && redHit / red > 0.9,
    `threshold ${thr.toFixed(3)}; recovered: ${bins.map(([a, c], i) => `SNR ${a}–${c} ${(100 * rec[i]).toFixed(0)}% (${tot[i]})`).join(', ')}; false alarms ${(100 * fp / neg).toFixed(1)}% of ${neg}; ` +
    `SNR ≥ 8 with over a fifth of the window missing ${(100 * gapHit / gap).toFixed(0)}% (${gap}), at 30 min ${(100 * k15Hit / k15).toFixed(0)}% (${k15}), with β over 1.5 ${(100 * redHit / red).toFixed(0)}% (${red}); ` +
    `${paramCount(net)} parameters; making ${(steps * B / (tGen / 1000)).toFixed(0)} events/s, training ${(steps * B / (tFit / 1000)).toFixed(0)} events/s on one thread`);
}

process.exit(ok ? 0 : 1);
