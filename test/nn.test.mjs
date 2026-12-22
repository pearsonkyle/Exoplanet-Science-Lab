// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The network of src/core/nn.js against an independent numpy implementation (test/make_nn_reference.py: outputs,
// loss, and the loss's derivatives by central differences), on sequences with gaps; the model file's round trip;
// gradients added up over workers; and a training run that must learn a rule which depends on reading the mask.
import { readFileSync } from 'node:fs';
import { createNet, forward, backward, crossEntropy, zeroGrad, accumulate, adam, predict, paramCount, getVector, setVector, addVector, encodeModel, decodeModel } from '../src/core/nn.js';
import { rng } from '../src/core/lcprep.js';
import { trainingWorker, trainParallel } from '../src/core/nntrain.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const refs = JSON.parse(readFileSync(new URL('./nn_reference.json', import.meta.url), 'utf8')).nets, ref = refs[0];
const loadOf = (R, Arr) => { const net = createNet(R.spec, { Arr }); for (const p of net.params) { if (p.shape.join() !== R.params[p.name].shape.join()) throw new Error(`shape of ${p.name}`); p.v.set(R.params[p.name].v); } return net; };
const load = (Arr) => loadOf(ref, Arr);
const sample = (c) => ({ x: Float64Array.from(c.x), m: Uint8Array.from(c.m), s: Float64Array.from(c.s), y: c.y, w: c.w });

// ---- 1. forward pass and loss against numpy, in float64 and float32 (two nets: pooled to a vector; flattened) ----
{
  let d64 = 0, d32 = 0, dl = 0, np = [];
  for (const R of refs) {
    const n64 = loadOf(R, Float64Array), n32 = loadOf(R, Float32Array); np.push(paramCount(n64));
    for (const c of R.cases) {
      const z = Float64Array.from(forward(n64, sample(c))), z32 = forward(n32, sample(c));
      c.logits.forEach((v, i) => { d64 = Math.max(d64, Math.abs(z[i] - v)); d32 = Math.max(d32, Math.abs(z32[i] - v)); });
      dl = Math.max(dl, Math.abs(crossEntropy(z, c.y, c.w).loss - c.loss));
    }
  }
  check(`forward pass equals numpy's on ${ref.cases.length} sequences for each of ${refs.length} nets (no gaps, gaps wider than the kernels, missing ends, one point, no data)`, d64 < 1e-12 && dl < 1e-12 && d32 < 2e-5,
    `largest difference of a logit ${d64.toExponential(1)} (float64), ${d32.toExponential(1)} (float32); of the loss ${dl.toExponential(1)}; ${np.join(' and ')} parameters`);
}

// ---- 2. the gradient against numpy's central differences ----
{
  let worst = 0, scale = 0, n = 0;
  for (const R of refs) {
    const net = loadOf(R, Float64Array);
    for (const c of R.cases) {
      zeroGrad(net); const s = sample(c), ce = crossEntropy(forward(net, s), c.y, c.w); backward(net, ce.dz);
      for (const p of net.params) c.grad[p.name].forEach((g, i) => { worst = Math.max(worst, Math.abs(p.g[i] - g)); scale = Math.max(scale, Math.abs(g)); n++; });
    }
  }
  check('backward pass equals the numerical derivatives of numpy\'s loss (every parameter, every sequence, both nets)', worst < 5e-8 && scale > 0.1, `${n} derivatives, largest ${scale.toFixed(2)}, largest difference ${worst.toExponential(1)}`);
}

// ---- 3. the model file ----
{
  const net = load(Float32Array), bytes = encodeModel(net, { classes: ['a', 'b', 'c', 'd'], note: 'réf' }), back = decodeModel(bytes);
  const same = getVector(net).every((v, i) => v === getVector(back)[i]), z0 = Array.from(forward(net, sample(ref.cases[1]))), z1 = Array.from(forward(back, sample(ref.cases[1])));
  let threw = false; try { decodeModel(bytes.subarray(0, bytes.length - 4)); } catch { threw = true; }
  check('model file: written, read back, the same weights, outputs and meta; a cut file is refused', same && z0.every((v, i) => v === z1[i]) && back.meta.note === 'réf' && back.meta.classes.length === 4 && threw && bytes.length % 4 === 0, `${bytes.length} bytes`);
}

// ---- 4. gradients of two halves of a batch (two workers) add up to the whole batch's ----
{
  const a = load(Float64Array), b = load(Float64Array), c = load(Float64Array), S = ref.cases.map(sample);
  zeroGrad(a); accumulate(a, S);
  zeroGrad(b); accumulate(b, S.slice(0, 2)); zeroGrad(c); accumulate(c, S.slice(2));
  const whole = getVector(a, 'g'); zeroGrad(a); addVector(a, getVector(b, 'g')); addVector(a, getVector(c, 'g'));
  const sum = getVector(a, 'g'); let d = 0; for (let i = 0; i < whole.length; i++) d = Math.max(d, Math.abs(whole[i] - sum[i]));
  setVector(b, getVector(a)); // weights across
  check('gradients of the parts of a batch add up to the batch\'s (as workers return them)', d < 1e-5, `largest difference ${d.toExponential(1)}`);
}

// ---- 5. training: a dip that counts only where there is data ----
// Class 1: a dip of 3σ per point, five points wide, somewhere in the sequence, at least three of its points with data.
// Class 0: noise; or the same dip written into the flux under a gap (the mask says there is no data there), which a net
// that ignored the mask would call a dip. A quarter of all positions are gaps.
{
  const L = 48, rand = rng(7), gauss = () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
  const make = () => {
    const x = new Float32Array(2 * L), m = new Uint8Array(L).fill(1), kind = Math.floor(rand() * 3); // 0 noise, 1 dip, 2 dip under a gap
    for (let i = 0; i < L; i++) x[i] = gauss();
    for (let g = 0; g < 3; g++) { const a = Math.floor(rand() * L), w = 1 + Math.floor(rand() * 7); for (let i = a; i < Math.min(L, a + w); i++) m[i] = 0; }
    const c = 4 + Math.floor(rand() * (L - 8));
    if (kind === 2) for (let i = c - 3; i <= c + 3; i++) m[i] = 0;
    if (kind === 1) { let n = 0; for (let i = c - 2; i <= c + 2; i++) n += m[i]; if (n < 3) for (let i = c - 2; i <= c + 2; i++) m[i] = 1; }
    if (kind) for (let i = c - 2; i <= c + 2; i++) x[i] -= 3;
    for (let i = 0; i < L; i++) x[L + i] = m[i];
    return { x, m, y: kind === 1 ? 1 : 0, kind };
  };
  const net = createNet({ input: { channels: 2, length: L }, layers: [{ type: 'conv', out: 8, k: 5 }, { type: 'relu' }, { type: 'pool', k: 2 }, { type: 'conv', out: 12, k: 5 }, { type: 'relu' }, { type: 'gpool' }, { type: 'dense', out: 16 }, { type: 'relu' }, { type: 'dense', out: 2 }] }, { seed: 3 });
  const opt = adam(net, { lr: 3e-3 }), t0 = performance.now(), B = 32, steps = 700; let first = 0, last = 0;
  for (let k = 0; k < steps; k++) {
    zeroGrad(net); const r = accumulate(net, Array.from({ length: B }, make)); opt.step(1 / B);
    if (k < 20) first += r.loss / B / 20; if (k >= steps - 20) last += r.loss / B / 20;
  }
  const ms = performance.now() - t0, test = Array.from({ length: 3000 }, make), hit = [0, 0, 0], tot = [0, 0, 0];
  for (const s of test) { const p = predict(net, s); tot[s.kind]++; if ((p[1] > 0.5 ? 1 : 0) === s.y) hit[s.kind]++; }
  const acc = hit.map((h, i) => h / tot[i]);
  check('training (Adam, 700 batches of 32): dips with data are found, noise and dips under gaps are not', acc[1] > 0.93 && acc[0] > 0.93 && acc[2] > 0.93 && last < 0.5 * first,
    `correct: noise ${(100 * acc[0]).toFixed(1)}%, dip ${(100 * acc[1]).toFixed(1)}%, dip under a gap ${(100 * acc[2]).toFixed(1)}% (3,000 new sequences); loss ${first.toFixed(3)} → ${last.toFixed(3)}; ` +
    `${paramCount(net)} parameters, ${(steps * B / (ms / 1000)).toFixed(0)} sequences/s on one thread`);
}

// ---- 6. training over workers: three workers sharing each batch learn what one does ----
{
  const L = 32, spec = { input: { channels: 1, length: L }, layers: [{ type: 'conv', out: 6, k: 5 }, { type: 'relu' }, { type: 'gpool' }, { type: 'dense', out: 2 }] };
  const maker = (seed) => { const rand = rng(seed); return () => { const x = new Float32Array(L), y = rand() < 0.5 ? 1 : 0, c = 3 + Math.floor(rand() * (L - 6)); for (let i = 0; i < L; i++) x[i] = 2 * rand() - 1; if (y) for (let i = c - 2; i <= c + 2; i++) x[i] -= 2; return { x, y }; }; };
  const run = async (nw) => { const net = createNet(spec, { seed: 5 }), r = await trainParallel(net, Array.from({ length: nw }, (_, k) => trainingWorker(spec, maker(10 + k))), { steps: 300, batch: 30, lr: 5e-3 }); const sc = trainingWorker(spec, maker(99)).score(getVector(net), 2000); let hit = 0; for (let i = 0; i < 2000; i++) if ((sc.p[2 * i + 1] > 0.5 ? 1 : 0) === sc.y[i]) hit++; return { ...r, acc: hit / 2000 }; };
  const one = await run(1), three = await run(3);
  check('training over workers (gradients summed each step): three workers sharing a batch learn as one does', one.acc > 0.97 && three.acc > 0.97 && three.examples === 9000 && one.examples === 9000, `correct on 2,000 new sequences: ${(100 * one.acc).toFixed(1)}% with one worker, ${(100 * three.acc).toFixed(1)}% with three (9,000 examples each)`);
}

process.exit(ok ? 0 : 1);
