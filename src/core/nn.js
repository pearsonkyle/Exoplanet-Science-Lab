// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A small neural network for sequences with gaps: inference and training, in plain typed arrays, so the same code
// trains in a browser worker and runs in Node (tests, MCP) and in the Python package's embedded engine.
//
// The input is a sequence x[channel][position] with a mask m[position] (1 where the position has data). Layers:
//
//   conv     a partial convolution (Liu et al. 2018, "Image inpainting for irregular holes using partial
//            convolutions"): the kernel sums only over positions with data, rescaled by K / (how many it covered), so
//            a gap does not read as a flux of zero; an output is valid when the kernel covered any data, and the
//            sequence's ends count as gaps. With no gaps and away from the ends it is an ordinary convolution.
//   relu     max(0, x)
//   pool     the maximum over each run of k positions, over those with data
//   gpool    the sequence to a vector: per channel the mean and the maximum over positions with data
//   flatten  the sequence to a vector as it is (zero where there is no data): position-dependent, as the networks of
//            Pearson, Palafox & Griffith (2018) were; kept for the comparison with them
//   scalars  appends the sample's scalar features to the vector
//   dense    W x + b
//
// A net is a specification { input: { channels, length, scalars }, layers: [{ type, ... }] } and its parameters.
// backward() is the exact gradient of forward() (test/nn.test.mjs: against numpy's forward pass and its numerical
// derivatives, test/make_nn_reference.py). Not re-entrant: a net holds the buffers of its last forward pass, so each
// worker has its own copy. No DOM.
import { rng } from './lcprep.js';

export const NN_FORMAT = 'esl-model', NN_VERSION = 1;

const gaussian = (rand) => () => { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };

/**
 * A net from its specification, weights drawn as He et al. (2015) (normal, variance 2 / fan-in), biases zero.
 * spec.layers: { type: 'conv', out, k (odd) } | { type: 'relu' } | { type: 'pool', k (2) } | { type: 'gpool' } | { type: 'flatten' } |
 * { type: 'scalars' } | { type: 'dense', out }. opts: seed, Arr (Float32Array; Float64Array for gradient checks).
 */
export function createNet(spec, { seed = 1, Arr = Float32Array } = {}) {
  const g = gaussian(rng(seed)), layers = [], params = [];
  const param = (name, shape, std) => {
    const n = shape.reduce((a, b) => a * b, 1), v = new Arr(n);
    if (std) for (let i = 0; i < n; i++) v[i] = std * g();
    const p = { name, shape, v, g: new Arr(n) }; params.push(p); return p;
  };
  let C = spec.input.channels, L = spec.input.length, V = 0; // V: the vector's length once the sequence is pooled
  const S = spec.input.scalars || 0;
  if (!(C > 0 && L > 0)) throw new Error('nn: input needs channels and length');
  spec.layers.forEach((ls, k) => {
    const id = `${k}.${ls.type}`, seq = () => { if (V) throw new Error(`nn: layer ${id} needs a sequence, but it is pooled already`); };
    if (ls.type === 'conv') {
      seq(); if (!(ls.k % 2) || !(ls.out > 0)) throw new Error(`nn: layer ${id} needs an odd k and out`);
      layers.push({ type: 'conv', C, L, O: ls.out, K: ls.k, W: param(`${id}.W`, [ls.out, C, ls.k], Math.sqrt(2 / (C * ls.k))), b: param(`${id}.b`, [ls.out], 0),
        xm: new Arr(C * L), r: new Arr(L), y: new Arr(ls.out * L), t: new Arr(ls.out * L), m: new Uint8Array(L), dx: new Arr(C * L) });
      C = ls.out;
    } else if (ls.type === 'relu') {
      const n = V || C * L; layers.push({ type: 'relu', n, y: new Arr(n), dx: new Arr(n) });
    } else if (ls.type === 'pool') {
      seq(); const K = ls.k || 2, Lo = Math.ceil(L / K);
      layers.push({ type: 'pool', C, L, K, Lo, y: new Arr(C * Lo), m: new Uint8Array(Lo), arg: new Int32Array(C * Lo), dx: new Arr(C * L) }); L = Lo;
    } else if (ls.type === 'gpool') {
      seq(); layers.push({ type: 'gpool', C, L, y: new Arr(2 * C), arg: new Int32Array(C), dx: new Arr(C * L), n: 0 }); V = 2 * C;
    } else if (ls.type === 'flatten') {
      seq(); layers.push({ type: 'flatten', n: C * L, C, L, y: new Arr(C * L), dx: new Arr(C * L) }); V = C * L;
    } else if (ls.type === 'scalars') {
      if (!V) throw new Error(`nn: layer ${id} needs a vector (after gpool or flatten)`);
      layers.push({ type: 'scalars', V, S, y: new Arr(V + S), dx: new Arr(V) }); V += S;
    } else if (ls.type === 'dense') {
      if (!V) throw new Error(`nn: layer ${id} needs a vector (after gpool or flatten)`);
      layers.push({ type: 'dense', I: V, O: ls.out, W: param(`${id}.W`, [ls.out, V], Math.sqrt(2 / V)), b: param(`${id}.b`, [ls.out], 0), y: new Arr(ls.out), dx: new Arr(V) }); V = ls.out;
    } else throw new Error(`nn: unknown layer type ${ls.type}`);
  });
  if (!V) throw new Error('nn: the net must end in a vector (gpool or flatten, then dense)');
  return { spec, layers, params, Arr, outputs: V, ones: new Uint8Array(spec.input.length).fill(1) };
}

/** The number of parameters. */
export const paramCount = (net) => net.params.reduce((a, p) => a + p.v.length, 0);

/**
 * The net's outputs (logits) for one sample { x (channels × length, channel after channel), m (Uint8Array(length), 1
 * where there is data; all when missing), s (scalars) }. The returned array is the net's buffer: copy it to keep it.
 */
export function forward(net, sample) {
  let x = sample.x, m = sample.m || net.ones;
  if (x.length !== net.spec.input.channels * net.spec.input.length) throw new Error(`nn: x has ${x.length} values, the net takes ${net.spec.input.channels} × ${net.spec.input.length}`);
  for (const l of net.layers) {
    l.x = x; l.min = m;
    if (l.type === 'conv') {
      const { C, L, O, K, xm, r, y } = l, h = K >> 1, W = l.W.v, b = l.b.v;
      for (let c = 0; c < C; c++) for (let i = 0, o = c * L; i < L; i++) xm[o + i] = m[i] ? x[o + i] : 0;
      for (let i = 0; i < L; i++) { let n = 0; for (let p = Math.max(0, i - h), e = Math.min(L - 1, i + h); p <= e; p++) n += m[p]; r[i] = n ? K / n : 0; l.m[i] = n ? 1 : 0; }
      y.fill(0);
      for (let o = 0; o < O; o++) for (let c = 0; c < C; c++) for (let j = 0; j < K; j++) {
        const w = W[(o * C + c) * K + j], d = j - h, yo = o * L, xo = c * L + d;
        for (let i = Math.max(0, -d), e = Math.min(L, L - d); i < e; i++) y[yo + i] += w * xm[xo + i];
      }
      for (let o = 0; o < O; o++) for (let i = 0, yo = o * L; i < L; i++) y[yo + i] = r[i] ? y[yo + i] * r[i] + b[o] : 0;
      x = y; m = l.m;
    } else if (l.type === 'relu') {
      const y = l.y; for (let i = 0; i < l.n; i++) y[i] = x[i] > 0 ? x[i] : 0;
      x = y;
    } else if (l.type === 'pool') {
      const { C, L, K, Lo, y, arg } = l;
      for (let q = 0; q < Lo; q++) { let any = 0; for (let p = q * K, e = Math.min(L, p + K); p < e; p++) any |= m[p]; l.m[q] = any; }
      for (let c = 0; c < C; c++) for (let q = 0; q < Lo; q++) {
        let best = -Infinity, a = -1;
        for (let p = q * K, e = Math.min(L, p + K); p < e; p++) if (m[p] && x[c * L + p] > best) { best = x[c * L + p]; a = c * L + p; }
        y[c * Lo + q] = a < 0 ? 0 : best; arg[c * Lo + q] = a;
      }
      x = y; m = l.m;
    } else if (l.type === 'gpool') {
      const { C, L, y, arg } = l; let n = 0; for (let i = 0; i < L; i++) n += m[i]; l.n = n;
      for (let c = 0; c < C; c++) {
        let s = 0, best = -Infinity, a = -1;
        for (let i = 0, o = c * L; i < L; i++) if (m[i]) { const v = x[o + i]; s += v; if (v > best) { best = v; a = o + i; } }
        y[c] = n ? s / n : 0; y[C + c] = a < 0 ? 0 : best; arg[c] = a;
      }
      x = y; m = null;
    } else if (l.type === 'flatten') {
      const { C, L, y } = l; for (let c = 0; c < C; c++) for (let i = 0, o = c * L; i < L; i++) y[o + i] = m[i] ? x[o + i] : 0;
      x = y; m = null;
    } else if (l.type === 'scalars') {
      const { V, S, y } = l, s = sample.s;
      if (S && !(s && s.length === S)) throw new Error(`nn: the net takes ${S} scalars`);
      for (let i = 0; i < V; i++) y[i] = x[i];
      for (let i = 0; i < S; i++) y[V + i] = s[i];
      x = y;
    } else { // dense
      const { I, O, y } = l, W = l.W.v, b = l.b.v;
      for (let o = 0; o < O; o++) { let s = b[o]; for (let i = 0, wo = o * I; i < I; i++) s += W[wo + i] * x[i]; y[o] = s; }
      x = y;
    }
  }
  return x;
}

/**
 * The gradient of a scalar loss with respect to every parameter, added to the parameters' g, given its gradient
 * `dOut` with respect to the outputs of the forward pass just made.
 */
export function backward(net, dOut) {
  let dy = dOut;
  for (let k = net.layers.length - 1; k >= 0; k--) {
    const l = net.layers[k], x = l.x, m = l.min, dx = l.dx, first = k === 0;
    if (l.type === 'dense') {
      const { I, O } = l, W = l.W.v, gW = l.W.g, gb = l.b.g;
      dx.fill(0);
      for (let o = 0; o < O; o++) { const d = dy[o]; if (!d) continue; gb[o] += d; for (let i = 0, wo = o * I; i < I; i++) { gW[wo + i] += d * x[i]; dx[i] += d * W[wo + i]; } }
    } else if (l.type === 'scalars') {
      for (let i = 0; i < l.V; i++) dx[i] = dy[i];
    } else if (l.type === 'flatten') {
      const { C, L } = l; for (let c = 0; c < C; c++) for (let i = 0, o = c * L; i < L; i++) dx[o + i] = m[i] ? dy[o + i] : 0;
    } else if (l.type === 'gpool') {
      const { C, L, arg, n } = l; dx.fill(0);
      for (let c = 0; c < C; c++) {
        if (n) { const d = dy[c] / n; for (let i = 0, o = c * L; i < L; i++) if (m[i]) dx[o + i] = d; }
        if (arg[c] >= 0) dx[arg[c]] += dy[C + c];
      }
    } else if (l.type === 'pool') {
      dx.fill(0); const arg = l.arg;
      for (let i = 0; i < arg.length; i++) if (arg[i] >= 0) dx[arg[i]] += dy[i];
    } else if (l.type === 'relu') {
      const y = l.y; for (let i = 0; i < l.n; i++) dx[i] = y[i] > 0 ? dy[i] : 0;
    } else { // conv
      const { C, L, O, K, xm, r, t } = l, h = K >> 1, W = l.W.v, gW = l.W.g, gb = l.b.g;
      for (let o = 0; o < O; o++) { let sb = 0; for (let i = 0, yo = o * L; i < L; i++) { if (r[i]) { sb += dy[yo + i]; t[yo + i] = dy[yo + i] * r[i]; } else t[yo + i] = 0; } gb[o] += sb; }
      if (!first) dx.fill(0);
      for (let o = 0; o < O; o++) for (let c = 0; c < C; c++) for (let j = 0; j < K; j++) {
        const idx = (o * C + c) * K + j, w = W[idx], d = j - h, yo = o * L, xo = c * L + d; let s = 0;
        const i0 = Math.max(0, -d), e = Math.min(L, L - d);
        for (let i = i0; i < e; i++) s += t[yo + i] * xm[xo + i];
        gW[idx] += s;
        if (!first) for (let i = i0; i < e; i++) dx[xo + i] += w * t[yo + i];
      }
      if (!first) for (let c = 0; c < C; c++) for (let i = 0, o = c * L; i < L; i++) if (!m[i]) dx[o + i] = 0;
    }
    dy = dx;
  }
}

/** Probabilities of the classes from logits (softmax, stable for large logits). */
export function softmax(z, out = new Float64Array(z.length)) {
  let mx = -Infinity; for (let i = 0; i < z.length; i++) if (z[i] > mx) mx = z[i];
  let s = 0; for (let i = 0; i < z.length; i++) { out[i] = Math.exp(z[i] - mx); s += out[i]; }
  for (let i = 0; i < z.length; i++) out[i] /= s;
  return out;
}

/** Cross-entropy of logits z against the class `label`, times `weight`: { loss, p (probabilities), dz (its gradient) }. */
export function crossEntropy(z, label, weight = 1) {
  const p = softmax(z), dz = new Float64Array(z.length);
  for (let i = 0; i < z.length; i++) dz[i] = weight * (p[i] - (i === label ? 1 : 0));
  return { loss: -weight * Math.log(Math.max(p[label], 1e-300)), p, dz };
}

/** Class probabilities of one sample (a new array). */
export const predict = (net, sample) => softmax(forward(net, sample));

/** Sets every gradient to zero. */
export function zeroGrad(net) { for (const p of net.params) p.g.fill(0); }

/**
 * One batch: the gradients of the summed cross-entropy are added to the net's (zeroGrad first; several batches or
 * several workers may be added up). samples: [{ x, m, s, y (class index), w (weight; 1) }].
 * Returns { loss (sum), correct, n }.
 */
export function accumulate(net, samples) {
  let loss = 0, correct = 0;
  for (const smp of samples) {
    const z = forward(net, smp), ce = crossEntropy(z, smp.y, smp.w ?? 1);
    let best = 0; for (let i = 1; i < z.length; i++) if (z[i] > z[best]) best = i;
    if (best === smp.y) correct++;
    loss += ce.loss; backward(net, ce.dz);
  }
  return { loss, correct, n: samples.length };
}

/** All parameters (which = 'v') or all gradients ('g') as one Float32Array, in the order of net.params: what a worker
 * sends back; setVector / addVector put one in. */
export function getVector(net, which = 'v') { const out = new Float32Array(paramCount(net)); let o = 0; for (const p of net.params) { out.set(p[which], o); o += p.v.length; } return out; }
export function setVector(net, vec, which = 'v') { let o = 0; for (const p of net.params) { p[which].set(vec.subarray(o, o + p.v.length)); o += p.v.length; } }
export function addVector(net, vec, which = 'g') { let o = 0; for (const p of net.params) { const a = p[which]; for (let i = 0; i < a.length; i++) a[i] += vec[o + i]; o += a.length; } }

/**
 * Adam (Kingma & Ba 2015) with decoupled weight decay (Loshchilov & Hutter 2019; on weights, not biases).
 * step(scale, rate) applies the accumulated gradients times `scale` (1 / batch size for a mean) at learning rate
 * `rate` (default lr).
 */
export function adam(net, { lr = 1e-3, b1 = 0.9, b2 = 0.999, eps = 1e-8, decay = 0 } = {}) {
  const st = net.params.map((p) => ({ m: new Float64Array(p.v.length), v: new Float64Array(p.v.length) }));
  let t = 0;
  return {
    get steps() { return t; },
    step(scale = 1, rate = lr) {
      t++; const c1 = 1 - b1 ** t, c2 = 1 - b2 ** t;
      net.params.forEach((p, k) => {
        const { m, v } = st[k], wd = p.shape.length > 1 ? decay : 0;
        for (let i = 0; i < m.length; i++) {
          const g = p.g[i] * scale;
          m[i] = b1 * m[i] + (1 - b1) * g; v[i] = b2 * v[i] + (1 - b2) * g * g;
          p.v[i] -= rate * (m[i] / c1 / (Math.sqrt(v[i] / c2) + eps) + wd * p.v[i]);
        }
      });
    },
  };
}

// ---- files ----------------------------------------------------------------------------------------------------------
// .eslm: 'ESLM', the header's length (uint32, little-endian), the header (JSON, UTF-8, padded with spaces to a
// multiple of four bytes: { format, version, spec, meta, params: [{ name, shape }] }), then every parameter as
// little-endian float32 in the header's order.

/** A net as the bytes of an .eslm file. meta: anything worth keeping with it (classes, the training set, the scores). */
export function encodeModel(net, meta = {}) {
  let head = JSON.stringify({ format: NN_FORMAT, version: NN_VERSION, spec: net.spec, meta, params: net.params.map((p) => ({ name: p.name, shape: p.shape })) });
  let hb = new TextEncoder().encode(head);
  if (hb.length % 4) { head += ' '.repeat(4 - (hb.length % 4)); hb = new TextEncoder().encode(head); }
  const n = paramCount(net), out = new Uint8Array(8 + hb.length + 4 * n), dv = new DataView(out.buffer);
  out.set([0x45, 0x53, 0x4c, 0x4d]); dv.setUint32(4, hb.length, true); out.set(hb, 8);
  let o = 8 + hb.length; for (const p of net.params) for (let i = 0; i < p.v.length; i++, o += 4) dv.setFloat32(o, p.v[i], true);
  return out;
}

/** The net of an .eslm file's bytes (Uint8Array or ArrayBuffer), with its meta as net.meta. */
export function decodeModel(bytes, opts = {}) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  if (u.length < 8 || u[0] !== 0x45 || u[1] !== 0x53 || u[2] !== 0x4c || u[3] !== 0x4d) throw new Error('not a model file (.eslm)');
  const hl = dv.getUint32(4, true), head = JSON.parse(new TextDecoder().decode(u.subarray(8, 8 + hl)));
  if (head.format !== NN_FORMAT || head.version > NN_VERSION) throw new Error(`model file of format ${head.format} version ${head.version}: this code reads ${NN_FORMAT} up to ${NN_VERSION}`);
  const net = createNet(head.spec, opts);
  if (net.params.length !== head.params.length || net.params.some((p, k) => p.name !== head.params[k].name || p.shape.join() !== head.params[k].shape.join())) throw new Error('model file: the parameters do not match the specification');
  if (u.length !== 8 + hl + 4 * paramCount(net)) throw new Error('model file: wrong length');
  let o = 8 + hl; for (const p of net.params) for (let i = 0; i < p.v.length; i++, o += 4) p.v[i] = dv.getFloat32(o, true);
  net.meta = head.meta || {};
  return net;
}
