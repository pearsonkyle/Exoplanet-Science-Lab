// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A look-up table of transit timing variations: what an outer companion does to the transit times of an inner
// planet, simulated once on a grid and read back in microseconds.
//
// The gravitational problem has no scale of its own: with masses as fractions of the star's mass and times in units
// of the inner planet's period, one simulation stands for every star and every period. The grid is therefore
//   ratio  = P_out / P_in                (1.2 to 2.5: compact pairs, where the variations are largest)
//   q_out  = m_out / M_star              (0.25 Earth masses around 1.5 Suns up to 1.5 Jupiters around 0.2 Suns)
//   q_in   = m_in / M_star               (a few values: the inner planet's mass matters little away from resonance)
// on circular, coplanar orbits. Each cell holds the inner planet's O - C (its transit times minus the straight line
// through them) reduced to two sinusoids: O - C(E) ≈ P_in [a1 sin(2π E / p1 + φ1) + a2 sin(2π E / p2 + φ2)], E the
// transit number. Two terms because that is what such a pair shows: the slow term near a resonance (the
// super-period) and the fast "chopping" at the synodic period.
//
// Use: twoTermFit() reduces a measured O - C the same way; ttvPrior() finds the cells whose amplitude and period match
// it, which bounds the companion's mass and period before an N-body fit; ttvFromTable() gives the two terms for any
// companion on the grid (a fast stand-in for the integration while sampling). After the idea and the first grid in
// EXOTIC's nbody branch (exotic/api/nbody.py: estimate_prior), rewritten here on our own integrator.
//
// What the table is not: eccentric or inclined orbits (an eccentricity of a few percent changes the resonant term by
// factors, Lithwick, Xie & Wu 2012), or more than one companion. It gives where to start.
//
// An inner companion has its own table (public/nbody/ttv_table_inner.eslt, header `companion: 'inner'`): the planet
// whose transits are timed is the outer body and the perturber is inside it. The layout and the names of the axes are
// the same and keep their meaning by role, not by place:
//   ratio  = P_companion / P_transiting   (below 1 in the inner table: 0.238 to 0.834, the outer range inverted)
//   qOut   = m_companion / M_star         (the perturber, wherever it is)
//   qIn    = m_transiting / M_star        (the planet whose O - C the cell holds)
// and times stay in units of the transiting planet's period, epochs in its transits. Every reader below takes either
// table and reads the meaning from the header; what comes from an inner table is tagged `inner: true`.
import { nbody, lithwickTTV } from './nbody.js';
import { lombScargle, fitSinusoids } from './periodogram.js';

export const TTV_TABLE_FORMAT = 'esl-ttv-table', TTV_TABLE_VERSION = 1;
const MSUN_MJUP = 1047.5655, MJUP_MEARTH = 317.828, fin = Number.isFinite;

/** Weighted straight line y = a + b x: { a, b, res }. */
function line(x, y, w) {
  let s = 0, sx = 0, sy = 0, sxx = 0, sxy = 0; const n = x.length;
  for (let i = 0; i < n; i++) { const wi = w ? w[i] : 1; s += wi; sx += wi * x[i]; sy += wi * y[i]; sxx += wi * x[i] * x[i]; sxy += wi * x[i] * y[i]; }
  const d = s * sxx - sx * sx, b = (s * sxy - sx * sy) / d, a = (sy - b * sx) / s;
  return { a, b, res: Float64Array.from(y, (v, i) => v - a - b * x[i]) };
}

/**
 * A timing series reduced to a straight line and two sinusoids.
 * epochs: transit numbers (integers, gaps allowed); times: mid-transit times; errs: 1σ or null (equal weights).
 * The line is removed, the Lomb-Scargle periodogram of the rest gives the first period, that sinusoid is fitted and
 * removed, the periodogram of what is left gives the second; then line and both sinusoids are fitted together by
 * linear least squares with the periods refined (periodogram.fitSinusoids).
 * opt: { terms: 2 (or 1), minPeriod (epochs; default 2, the Nyquist period of one transit per orbit), maxPeriod
 *        (default 2 × the span), oversample: 12 }
 * Returns { n, t0, per (the line), rms0 (of O - C about the line), rms (after the terms), amplitude (half the
 *   peak-to-peak of O - C), terms: [{ period (epochs), amp, phase (radians, at epoch 0: amp sin(2π E / period +
 *   phase)), sin, cos, power }] (by amplitude), explained (1 - rms²/rms0²), oc: Float64Array, model(E) }.
 * Periods under 2 epochs cannot be told from their aliases: a chopping period of 1.7 epochs appears at
 * 1 / (1 - 1/1.7) = 2.4.
 */
export function twoTermFit(epochs, times, errs = null, opt = {}) {
  const n = epochs.length, nT = opt.terms ?? 2; if (n < 2 * nT + 4) throw new Error(`twoTermFit needs at least ${2 * nT + 4} times, got ${n}`);
  const E = Float64Array.from(epochs), T = Float64Array.from(times), w = errs ? Float64Array.from(errs, (e) => 1 / (e * e)) : null, dy = errs ? Float64Array.from(errs) : null;
  const L = line(E, T, w), oc = L.res, span = E[n - 1] - E[0];
  const rmsOf = (r) => { let s = 0, sw = 0; for (let i = 0; i < n; i++) { const wi = w ? w[i] : 1; s += wi * r[i] * r[i]; sw += wi; } return Math.sqrt(s / sw); };
  const rms0 = rmsOf(oc); let lo = Infinity, hi = -Infinity; for (const v of oc) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const fLo = 1 / (opt.maxPeriod ?? 2 * span), fHi = 1 / (opt.minPeriod ?? 2), nf = Math.max(50, Math.ceil((fHi - fLo) * span * (opt.oversample ?? 12))), freqs = Float64Array.from({ length: nf }, (_, i) => fLo + ((fHi - fLo) * i) / (nf - 1));
  const peak = (r) => { const p = lombScargle(E, r, dy, freqs); let k = 0; for (let i = 1; i < nf; i++) if (p[i] > p[k]) k = i; return { period: 1 / freqs[k], power: p[k] }; };
  const periods = [], powers = []; let res = oc, fit = null;
  for (let k = 0; k < nT; k++) {
    const pk = peak(res);
    // a second peak at the first one's period: nothing else is there
    if (periods.some((q) => Math.abs(q / pk.period - 1) < 1 / (span / Math.min(q, pk.period)) / 2 || Math.abs(q / pk.period - 1) < 0.01)) break;
    let f; try { f = fitSinusoids(E, T, dy, [...periods, pk.period], { order: 1 }); } catch { break; }
    periods.push(pk.period); powers.push(pk.power); fit = f; res = Float64Array.from(T, (v, i) => v - f.model(E[i]));
  }
  const terms = fit ? fit.terms.map((t, i) => ({ period: t.period, amp: t.amp, phase: Math.atan2(t.cos, t.sin), sin: t.sin, cos: t.cos, power: powers[i] })).sort((a, b) => b.amp - a.amp) : [];
  const rms = fit ? rmsOf(res) : rms0;
  return { n, t0: fit ? fit.poly[0] : L.a, per: fit ? fit.poly[1] : L.b, rms0, rms, amplitude: 0.5 * (hi - lo), terms, explained: rms0 > 0 ? 1 - (rms * rms) / (rms0 * rms0) : 0, oc,
    model: (e) => terms.reduce((s, t) => s + t.amp * Math.sin((2 * Math.PI * e) / t.period + t.phase), 0) };
}

/**
 * One cell: an inner planet (mass ratio qIn, period 1) with an outer companion (qOut, period `ratio`), both circular,
 * coplanar and edge-on, integrated over `orbits` orbits of the inner planet, its transit times reduced by twoTermFit.
 * The outer planet starts `phase` of its orbit after the inner planet's first transit (0.25 by default).
 * Times are in units of the inner period. Returns { status (0 ok, 1 close encounter or unbound: the pair does not
 * stay, 2 no result), amp, rms (of O - C), p1, a1, ph1, p2, a2, ph2 (the two terms, by amplitude), explained,
 * ratioMean (the ratio of the mean periods measured in the simulation), minSepHill, transits }.
 * An inner companion is the same call with ratio < 1: "the inner planet" above is then the transiting planet (period
 * 1, mass ratio qIn, `orbits` of it integrated, its O - C kept) and the companion (qOut) is inside it; the step is a
 * 20th of the shorter period.
 */
export function ttvCell(qIn, qOut, ratio, opt = {}) {
  const orbits = opt.orbits ?? 400, P = 10, mstar = 1, t0 = 5, bad = (status, extra = {}) => ({ status, amp: NaN, rms: NaN, p1: NaN, a1: NaN, ph1: NaN, p2: NaN, a2: NaN, ph2: NaN, explained: NaN, ratioMean: NaN, minSepHill: NaN, transits: 0, ...extra });
  let sim;
  try {
    sim = nbody({ mstar, rstar: 1, planets: [{ per: P, tmid: t0, ecc: opt.eIn ?? 0, omega: opt.omegaIn ?? 90, inc: 90, mplanet: qIn * MSUN_MJUP }, { per: P * ratio, tmid: t0 + (opt.phase ?? 0.25) * P * ratio, ecc: opt.eOut ?? 0, omega: opt.omegaOut ?? 90, inc: 90, mplanet: qOut * MSUN_MJUP }] },
      { tEnd: t0 + (orbits + 0.5) * P, transits: true, stepsPerOrbit: opt.stepsPerOrbit ?? 20, exactSync: false });
  } catch { return bad(2); }
  if (!sim.ok) return bad(sim.status === 'close encounter' || sim.status === 'unbound' ? 1 : 2, { minSepHill: sim.minSepHill });
  const tr = sim.transits[0], n = tr.n; if (n < 0.9 * orbits) return bad(1, { minSepHill: sim.minSepHill });
  const E = Float64Array.from({ length: n }, (_, i) => i), T = Float64Array.from(tr.t.subarray(0, n), (v) => v / P);
  // transit numbers must be consecutive: a planet thrown onto another orbit skips or doubles them
  for (let i = 1; i < n; i++) if (Math.abs(T[i] - T[i - 1] - 1) > 0.2) return bad(1, { minSepHill: sim.minSepHill });
  let F; try { F = twoTermFit(E, T, null, opt.fit); } catch { return bad(2); }
  const o = sim.transits[1], perOut = o && o.n > 2 ? line(Float64Array.from({ length: o.n }, (_, i) => i), Float64Array.from(o.t.subarray(0, o.n)), null).b : NaN;
  const a = F.terms[0] || {}, b = F.terms[1] || {};
  return { status: 0, amp: F.amplitude, rms: F.rms0, p1: a.period ?? NaN, a1: a.amp ?? 0, ph1: a.phase ?? NaN, p2: b.period ?? NaN, a2: b.amp ?? 0, ph2: b.phase ?? NaN, explained: F.explained, ratioMean: perOut / (F.per * P), minSepHill: sim.minSepHill, transits: n };
}

const FIELDS = ['amp', 'rms', 'p1', 'a1', 'p2', 'a2', 'explained'];
const logspace = (a, b, n) => Array.from({ length: n }, (_, i) => a * (b / a) ** (i / (n - 1)));
const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));

/** The grid's axes from a specification: { ratio: [min, max, n] or several such segments [[1.2, 2.5, 651], [2.5,
 * 4.2, 426]] (finer where the resonances are close together), qOut: [min, max, n] (logarithmic), qIn: [values] }. */
export const TTV_DEFAULT_GRID = { ratio: [[1.2, 2.5, 651], [2.5, 4.2, 426]], qOut: [5e-7, 7.2e-3, 51], qIn: [3e-6, 3e-5, 3e-4, 3e-3] };
/** The inner-companion table's grid (spec.companion: 'inner'): ratio = P_companion / P_transiting from 1/4.2 to 1/1.2,
 * in steps of 0.0005 from 0.44 to 0.70 (the 1:2, 3:5 and 2:3 commensurabilities: 0.0005 at 0.5 is the outer table's
 * 0.002 at 2) and of 0.001 outside; the masses as in the outer table. */
export const TTV_INNER_GRID = { ratio: [[0.238, 0.44, 203], [0.44, 0.70, 521], [0.70, 0.834, 135]], qOut: TTV_DEFAULT_GRID.qOut, qIn: TTV_DEFAULT_GRID.qIn };
const isInner = (T) => T.companion === 'inner';
export function ttvAxes(spec = {}) {
  const r = spec.ratio || (spec.companion === 'inner' ? TTV_INNER_GRID : TTV_DEFAULT_GRID).ratio, q = spec.qOut || TTV_DEFAULT_GRID.qOut, ratio = [];
  for (const seg of Array.isArray(r[0]) ? r : [r]) for (const v of linspace(...seg)) if (!ratio.length || v > ratio[ratio.length - 1] + 1e-9) ratio.push(v);
  return { ratio, qOut: logspace(...q), qIn: spec.qIn || TTV_DEFAULT_GRID.qIn };
}

/**
 * Build the table (or a part of it: rows `from` ≤ index < `to` of the ratio axis, for workers).
 * Returns { format, version, built?, axes: { ratio, qOut, qIn }, orbits, phase, stepsPerOrbit, fields, status:
 *   Uint8Array, data: { field: Float32Array } }, the cells in the order [qIn][ratio][qOut].
 */
export function buildTtvTable(spec = {}, opt = {}) {
  const ax = ttvAxes(spec), nR = ax.ratio.length, nQ = ax.qOut.length, nI = ax.qIn.length, N = nI * nR * nQ, from = opt.from ?? 0, to = opt.to ?? nR;
  const status = new Uint8Array(N).fill(255), data = Object.fromEntries(FIELDS.map((f) => [f, new Float32Array(N).fill(NaN)]));
  const cellOpt = { orbits: spec.orbits ?? 400, phase: spec.phase ?? 0.25, stepsPerOrbit: spec.stepsPerOrbit ?? 20, eOut: spec.eOut ?? 0, omegaOut: spec.omegaOut ?? 90 };
  for (let i = 0; i < nI; i++) for (let r = from; r < to; r++) for (let q = 0; q < nQ; q++) {
    const c = ttvCell(ax.qIn[i], ax.qOut[q], ax.ratio[r], cellOpt), k = (i * nR + r) * nQ + q;
    status[k] = c.status; for (const f of FIELDS) data[f][k] = c[f];
    if (opt.onCell) opt.onCell(k, N);
  }
  if (spec.companion === 'inner' && !(ax.ratio[nR - 1] < 1)) throw new Error('buildTtvTable: an inner companion has period ratios below 1');
  return { format: TTV_TABLE_FORMAT, version: TTV_TABLE_VERSION, ...(spec.companion === 'inner' ? { companion: 'inner' } : {}), axes: ax, ...cellOpt, fields: FIELDS, status, data };
}

/** The table as JSON-ready (numbers to 4 significant figures, null where there is none) and back. */
export function packTtvTable(T, meta = {}) {
  const q = (v) => (fin(v) ? +v.toPrecision(4) : null);
  return { format: T.format, version: T.version, ...(T.companion ? { companion: T.companion } : {}), ...meta, axes: { ratio: T.axes.ratio.map((v) => +v.toFixed(5)), qOut: T.axes.qOut.map((v) => +v.toPrecision(5)), qIn: T.axes.qIn, ...(T.axes.eOut ? { eOut: T.axes.eOut } : {}), ...(T.axes.omegaOut ? { omegaOut: T.axes.omegaOut } : {}) }, orbits: T.orbits, phase: T.phase, stepsPerOrbit: T.stepsPerOrbit, eOut: T.eOut ?? 0, omegaOut: T.omegaOut ?? 90, fields: T.fields,
    status: Array.from(T.status), data: Object.fromEntries(T.fields.map((f) => [f, Array.from(T.data[f], q)])) };
}
export function readTtvTable(J) {
  if (typeof J === 'string') { const bin = atob(J), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); J = u; }
  if (J instanceof ArrayBuffer) J = new Uint8Array(J);
  if (J instanceof Uint8Array) return decodeTtvTable(J);
  if (!J || J.format !== TTV_TABLE_FORMAT) throw new Error('not a TTV table');
  return { ...J, status: Uint8Array.from(J.status), data: Object.fromEntries(J.fields.map((f) => [f, Float32Array.from(J.data[f], (v) => (v == null ? NaN : v))])) };
}

// The file public/nbody/ttv_table.eslt: 'ESLT', the header's length (uint32, little-endian), the header (JSON: axes,
// fields, how the table was made), the status bytes, then each field as int16: round(2000 log10 v) (0.12% steps;
// -32768 where there is no value), `explained` as round(10000 v).
const ESLT = [0x45, 0x53, 0x4c, 0x54], LOGQ = 2000, LINQ = 10000, NONE = -32768;
export function encodeTtvTable(T, meta = {}) {
  const head = new TextEncoder().encode(JSON.stringify({ format: T.format, version: T.version, ...(T.companion ? { companion: T.companion } : {}), ...meta, axes: { ratio: T.axes.ratio.map((v) => +v.toFixed(5)), qOut: T.axes.qOut.map((v) => +v.toPrecision(6)), qIn: T.axes.qIn, ...(T.axes.eOut ? { eOut: T.axes.eOut } : {}), ...(T.axes.omegaOut ? { omegaOut: T.axes.omegaOut } : {}) }, orbits: T.orbits, phase: T.phase, stepsPerOrbit: T.stepsPerOrbit, eOut: T.eOut ?? 0, omegaOut: T.omegaOut ?? 90, fields: T.fields })), N = T.status.length;
  const pad = (4 - ((8 + head.length + N) % 2)) % 2, out = new Uint8Array(8 + head.length + N + pad + 2 * N * T.fields.length), dv = new DataView(out.buffer);
  out.set(ESLT, 0); dv.setUint32(4, head.length, true); out.set(head, 8); out.set(T.status, 8 + head.length);
  let o = 8 + head.length + N + pad;
  for (const f of T.fields) for (let i = 0; i < N; i++, o += 2) { const v = T.data[f][i]; dv.setInt16(o, !fin(v) ? NONE : f === 'explained' ? Math.max(-32767, Math.min(32767, Math.round(LINQ * v))) : v > 0 ? Math.max(-32767, Math.min(32767, Math.round(LOGQ * Math.log10(v)))) : NONE, true); }
  return out;
}
function decodeTtvTable(u) {
  if (u.length < 8 || ESLT.some((c, i) => u[i] !== c)) throw new Error('not a TTV table');
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength), nh = dv.getUint32(4, true), H = JSON.parse(new TextDecoder().decode(u.subarray(8, 8 + nh)));
  if (H.format !== TTV_TABLE_FORMAT) throw new Error('not a TTV table');
  const N = H.axes.ratio.length * H.axes.qOut.length * H.axes.qIn.length * (H.axes.eOut ? H.axes.eOut.length : 1) * (H.axes.omegaOut ? H.axes.omegaOut.length : 1), status = u.slice(8 + nh, 8 + nh + N); let o = 8 + nh + N + ((8 + nh + N) % 2);
  if (u.length < o + 2 * N * H.fields.length) throw new Error('the TTV table is cut short');
  const data = {};
  for (const f of H.fields) { const a = new Float32Array(N); for (let i = 0; i < N; i++, o += 2) { const q = dv.getInt16(o, true); a[i] = q === NONE ? NaN : f === 'explained' ? q / LINQ : 10 ** (q / LOGQ); } data[f] = a; }
  return { ...H, status, data };
}

/**
 * Tables with an eccentric companion. Each is built like the circular one with the companion's eccentricity eOut (its
 * periastron at omegaOut, 90°: toward the observer, as nbody() counts it) and they are stacked along a new axis:
 * axes.eOut, the cells in the order [eOut][qIn][ratio][qOut]. Tables at several orientations of the companion's orbit
 * add a second axis, axes.omegaOut (degrees), outside the first: [omegaOut][eOut][qIn][ratio][qOut]; the circular
 * table, which has no orientation, is repeated under each. ttvLayer(T, k, j) gives one eccentricity (k) at one
 * orientation (j; default: 90° where the axis holds it) back as a table of the circular kind (views, nothing
 * copied); ttvSubTable keeps the given axis values of a table (the circular layer of the eccentric file is the
 * circular table thinned to the eccentric grid).
 */
export function stackTtvTables(tables) {
  const A = tables[0], same = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1e-6 * Math.abs(v));
  for (const T of tables) if (!['ratio', 'qOut', 'qIn'].every((k) => same(A.axes[k], T.axes[k]))) throw new Error('stackTtvTables: the tables are on different grids');
  const eOf = (T) => T.eOut ?? 0, oOf = (T) => T.omegaOut ?? 90, num = (a, b) => a - b;
  const es = [...new Set(tables.map(eOf))].sort(num), os = [...new Set(tables.filter((T) => eOf(T) > 0).map(oOf))].sort(num), multi = os.length > 1;
  const pick = (e, o) => tables.find((T) => eOf(T) === e && (e === 0 || !multi || oOf(T) === o));
  const layers = (multi ? os : [os[0]]).flatMap((o) => es.map((e) => { const T = pick(e, o); if (!T) throw new Error(`stackTtvTables: no table for e = ${e}${multi ? ` at ω = ${o}°` : ''}`); return T; }));
  const n = A.status.length, status = new Uint8Array(n * layers.length), data = Object.fromEntries(A.fields.map((f) => [f, new Float32Array(n * layers.length)]));
  layers.forEach((T, k) => { status.set(T.status, k * n); for (const f of A.fields) data[f].set(T.data[f], k * n); });
  return { ...A, version: TTV_TABLE_VERSION, axes: { ratio: A.axes.ratio, qOut: A.axes.qOut, qIn: A.axes.qIn, eOut: es, ...(multi ? { omegaOut: os } : {}) }, eOut: null, omegaOut: multi ? null : (os[0] ?? 90), status, data };
}
export function ttvLayer(T, k, j) {
  if (!T.axes.eOut) return T;
  const n = T.axes.ratio.length * T.axes.qOut.length * T.axes.qIn.length, { eOut, omegaOut, ...axes } = T.axes;
  const jo = omegaOut ? (j ?? Math.max(0, omegaOut.indexOf(90))) : 0, s = (jo * eOut.length + k) * n;
  return { ...T, axes, eOut: eOut[k], omegaOut: omegaOut ? omegaOut[jo] : (T.omegaOut ?? 90), status: T.status.subarray(s, s + n), data: Object.fromEntries(T.fields.map((f) => [f, T.data[f].subarray(s, s + n)])) };
}
export function ttvSubTable(T, keep) {
  const pick = (ax, want) => (want ? want.map((v) => { const i = ax.findIndex((a) => Math.abs(a - v) <= 2e-5 * Math.abs(v)); if (i < 0) throw new Error(`ttvSubTable: ${v} is not on the table's axis`); return i; }) : ax.map((_, i) => i));
  const iI = pick(T.axes.qIn, keep.qIn), iR = pick(T.axes.ratio, keep.ratio), iQ = pick(T.axes.qOut, keep.qOut), nR = T.axes.ratio.length, nQ = T.axes.qOut.length, N = iI.length * iR.length * iQ.length;
  const status = new Uint8Array(N), data = Object.fromEntries(T.fields.map((f) => [f, new Float32Array(N)])); let k = 0;
  for (const i of iI) for (const r of iR) for (const q of iQ) { const s = (i * nR + r) * nQ + q; status[k] = T.status[s]; for (const f of T.fields) data[f][k] = T.data[f][s]; k++; }
  return { ...T, axes: { ratio: iR.map((i) => T.axes.ratio[i]), qOut: iQ.map((i) => T.axes.qOut[i]), qIn: iI.map((i) => T.axes.qIn[i]) }, status, data };
}

/**
 * What a companion of the table would do to measured transit times: the O − C curve to draw over the measured one.
 * The table holds the two terms' periods and amplitudes of a cell, not their phases (those follow from where the
 * companion is on its orbit, which the table does not know): the companion is the centre of a group (mode of
 * ttvPrior: the middle of its period ratios, the geometric mean of its masses, its ecc and omega when it has them),
 * its terms come from ttvFromTable, and their two phases are fitted to the measured O − C on a 5° grid, together
 * with a line (a companion changes the mean period too).
 * T: the table the group came from (the eccentric one for a group with ecc > 0); sys: { mstar, per (days), mIn [M_Jup]
 * or qIn (the layer ttvPrior used) }; epochs, oc (minutes), errs (minutes or null).
 * Returns { mass_mjup, period_days, ratio, ecc, omega (as given), terms: [{ period_epochs, amp_min, phase (radians at
 *   epoch 0: amp sin(2π E / period + phase)) }], offset_min, slope_min (per epoch), rms_min (of the measured O − C
 *   about the curve), rms_line_min (about a line alone) } or null when the table does not hold the companion.
 * A drawing of what the table says, not a fit of a companion: amplitudes and periods are not adjusted.
 * A group of the inner-companion table (mode.inner) needs that table as T; sys.per and sys.mIn stay the transiting
 * planet's, and the result carries inner: true with the companion's own period (shorter than sys.per).
 */
export function ttvModeCurve(T, sys, mode, epochs, oc, errs = null) {
  const mOut = Math.sqrt(mode.mass_mjup[0] * mode.mass_mjup[1]), ratio = 0.5 * (mode.ratio[0] + mode.ratio[1]), mIn = sys.mIn ?? (sys.qIn > 0 ? sys.qIn * sys.mstar * MSUN_MJUP : 0);
  const N = ttvFromTable(T, { mstar: sys.mstar, per: sys.per, mIn, mOut, ratio, ...(mode.ecc > 0 ? { ecc: mode.ecc, omega: mode.omega } : T.axes.eOut ? { ecc: 0 } : {}) });
  if (!N.inside || !N.terms || !N.terms.length) return null;
  const terms = N.terms.filter((t) => t.amp > 0 && t.period_epochs > 0).slice(0, 2); if (!terms.length) return null;
  const n = epochs.length, w = Float64Array.from({ length: n }, (_, i) => (errs && errs[i] > 0 ? 1 / (errs[i] * errs[i]) : 1));
  let sw = 0, sx = 0, sxx = 0; for (let i = 0; i < n; i++) { sw += w[i]; sx += w[i] * epochs[i]; sxx += w[i] * epochs[i] * epochs[i]; }
  const det = sw * sxx - sx * sx;
  // the weighted line through r, and the sum of squares about it
  const lineOf = (r) => { let sy = 0, sxy = 0; for (let i = 0; i < n; i++) { sy += w[i] * r[i]; sxy += w[i] * epochs[i] * r[i]; } const b = det > 0 ? (sw * sxy - sx * sy) / det : 0, a0 = (sy - b * sx) / sw; let c = 0, q = 0; for (let i = 0; i < n; i++) { const d = r[i] - a0 - b * epochs[i]; c += w[i] * d * d; q += d * d; } return { a: a0, b, chi2: c, rms: Math.sqrt(q / n) }; };
  const A = terms.map((t) => t.amp * 1440), th = terms.map((t) => Float64Array.from(epochs, (e) => (2 * Math.PI * e) / t.period_epochs)), step = Math.PI / 36, r = new Float64Array(n);
  let best = null;
  for (let i1 = 0; i1 < 72; i1++) for (let i2 = 0; i2 < (terms.length > 1 ? 72 : 1); i2++) {
    const p1 = i1 * step, p2 = i2 * step;
    for (let i = 0; i < n; i++) r[i] = oc[i] - A[0] * Math.sin(th[0][i] + p1) - (terms.length > 1 ? A[1] * Math.sin(th[1][i] + p2) : 0);
    const L = lineOf(r); if (!best || L.chi2 < best.chi2) best = { ...L, ph: [p1, p2] };
  }
  const r3 = (v) => +v.toPrecision(3), r4 = (v) => +v.toPrecision(4);
  return { mass_mjup: r3(mOut), period_days: r4(ratio * sys.per), ratio: r4(ratio), ...(isInner(T) ? { inner: true } : {}), ...(mode.ecc > 0 ? { ecc: mode.ecc, ...(mode.omega !== undefined ? { omega: mode.omega } : {}) } : {}),
    terms: terms.map((t, k) => ({ period_epochs: r4(t.period_epochs), amp_min: r3(A[k]), phase: +best.ph[k].toFixed(4) })), offset_min: r4(best.a), slope_min: +best.b.toPrecision(4), rms_min: r3(best.rms), rms_line_min: r3(lineOf(Float64Array.from(oc)).rms) };
}
/** The curve of ttvModeCurve at epochs E (minutes). */
export const ttvCurveAt = (c, E) => c.offset_min + c.slope_min * E + c.terms.reduce((s, t) => s + t.amp_min * Math.sin((2 * Math.PI * E) / t.period_epochs + t.phase), 0);

const bracket = (ax, v, log = false) => { const n = ax.length; if (!(v >= ax[0] && v <= ax[n - 1])) return null; let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (ax[m] <= v) a = m; else b = m; } const u = log ? Math.log(v / ax[a]) / Math.log(ax[b] / ax[a]) : (v - ax[a]) / (ax[b] - ax[a]); return { a, b, u }; };

/**
 * The two terms an outer companion gives an inner planet, from the table.
 * p: { mstar [M_sun], per (inner period, days), mIn, mOut [M_Jup], perOut (days) or ratio }.
 * Amplitudes are interpolated linearly in log q_out and in the period ratio between the four nearest cells of the
 * nearest q_in layer (in log); periods are taken from the nearest cell (they jump across a resonance, so they are not
 * interpolated). Returns { inside (the grid holds the point), stable (none of the four cells failed), amp, rms, terms:
 *   [{ period_epochs, period_days, amp }] (days), explained, ratio, qOut, qIn (the layer used), cell: [iIn, iRatio,
 *   iQ] } or { inside: false }.
 * With the inner-companion table the same call describes a companion inside the transiting planet: per and mIn (or
 * mPlanet) are the transiting planet's, mOut (or mCompanion) and perOut (or perCompanion; or ratio =
 * P_companion / P_transiting < 1) the companion's; the terms are those of the transiting (outer) planet's O − C and
 * the result carries inner: true; a term with a period beyond twice the integration (800 transits) is left out.
 */
export function ttvFromTable(T, p) {
  if (T.axes.eOut) {   // an eccentric companion: the two nearest eccentricities, amplitudes interpolated in log
    const E = bracket(T.axes.eOut, p.ecc ?? 0); if (!E) return { inside: false, ecc: p.ecc };
    const mixU = (u) => (a, b) => (fin(a) && fin(b) && a > 0 && b > 0 ? Math.exp((1 - u) * Math.log(a) + u * Math.log(b)) : u < 0.5 ? a : b), mixE = mixU(E.u);
    const at = (j) => { const A = ttvFromTable(ttvLayer(T, E.a, j), p), B = ttvFromTable(ttvLayer(T, E.b, j), p); if (!A.inside || !B.inside) return null; return { ...(E.u < 0.5 ? A : B), stable: A.stable && B.stable, amp: mixE(A.amp, B.amp), rms: mixE(A.rms, B.rms) }; };
    const om = T.axes.omegaOut && T.axes.omegaOut.length > 1 ? T.axes.omegaOut : null, done = (N, more = {}) => ({ ...N, ecc: p.ecc ?? 0, layers: [T.axes.eOut[E.a], T.axes.eOut[E.b]], ...more });
    if (!om) { const N = at(undefined); return N ? done(N) : { inside: false, ecc: p.ecc }; }
    // several orientations: the range over them, and the amplitude at p.omega between its two neighbours (periodic).
    // The amplitude is not smooth in the orientation (a 45° step changes the strongest period in about 3 cases of
    // 10): between two layers the value is a guide, and amp_range says how far the orientations differ.
    const all = om.map((_, j) => at(j)); if (all.some((x) => !x)) return { inside: false, ecc: p.ecc };
    const amps = all.filter((x) => x.stable && fin(x.amp)).map((x) => x.amp), range = amps.length ? { amp_range: [Math.min(...amps), Math.max(...amps)] } : {};
    if (!fin(p.omega)) return done(all[Math.max(0, om.indexOf(90))], { ...range, omega: null });
    const w = ((p.omega % 360) + 360) % 360; let a = om.length - 1; for (let j = 0; j < om.length; j++) if (om[j] <= w) a = j; if (w < om[0]) a = om.length - 1;
    const b = (a + 1) % om.length, gap = (((om[b] - om[a]) % 360) + 360) % 360 || 360, u = ((((w - om[a]) % 360) + 360) % 360) / gap, mx = mixU(u), N = u < 0.5 ? all[a] : all[b];
    return done(N, { stable: all[a].stable && all[b].stable, amp: mx(all[a].amp, all[b].amp), rms: mx(all[a].rms, all[b].rms), ...range, omega: p.omega, omega_layers: [om[a], om[b]] });
  }
  const inner = isInner(T) ? { inner: true } : {};
  const ratio = p.ratio ?? (p.perOut ?? p.perCompanion) / p.per, qOut = (p.mOut ?? p.mCompanion) / (p.mstar * MSUN_MJUP), qInWant = Math.max(p.mIn ?? p.mPlanet ?? 0, 1e-9) / (p.mstar * MSUN_MJUP), ax = T.axes;
  const R = bracket(ax.ratio, ratio), Q = bracket(ax.qOut, qOut, true); if (!R || !Q) return { inside: false, ratio, qOut, ...inner };
  let iIn = 0; for (let i = 1; i < ax.qIn.length; i++) if (Math.abs(Math.log(ax.qIn[i] / qInWant)) < Math.abs(Math.log(ax.qIn[iIn] / qInWant))) iIn = i;
  const nR = ax.ratio.length, nQ = ax.qOut.length, at = (r, q) => (iIn * nR + r) * nQ + q, ks = [at(R.a, Q.a), at(R.a, Q.b), at(R.b, Q.a), at(R.b, Q.b)], ws = [(1 - R.u) * (1 - Q.u), (1 - R.u) * Q.u, R.u * (1 - Q.u), R.u * Q.u];
  const stable = ks.every((k) => T.status[k] === 0), near = ks[ws.indexOf(Math.max(...ws))];
  const mix = (f) => { let s = 0, sw = 0; ks.forEach((k, i) => { const v = T.data[f][k]; if (T.status[k] === 0 && fin(v) && v > 0) { s += ws[i] * Math.log(v); sw += ws[i]; } }); return sw > 0 ? Math.exp(s / sw) : NaN; };
  // A term whose refined period is beyond twice the integration (twoTermFit's own search limit) is the curvature of a
  // slower variation, degenerate with the line, and its amplitude means nothing (it can be many times the O − C's):
  // the inner table does not return it. (The outer tables have such cells too, 1.2% of them, and return them as before.)
  const longest = 2 * (T.orbits ?? 400);
  const P = p.per ?? 1, term = (pf, af) => ({ period_epochs: T.data[pf][near], period_days: T.data[pf][near] * P, amp: mix(af) * P });
  return { inside: true, stable, amp: mix('amp') * P, rms: mix('rms') * P, terms: [term('p1', 'a1'), term('p2', 'a2')].filter((t) => fin(t.amp) && fin(t.period_epochs) && (!isInner(T) || t.period_epochs <= longest)), explained: T.data.explained[near], ratio, qOut, qIn: ax.qIn[iIn], cell: [iIn, R.u < 0.5 ? R.a : R.b, Q.u < 0.5 ? Q.a : Q.b], ...inner };
}

/**
 * Which companions would give the timing variations measured? The cells whose amplitude and period match.
 * obs: { per (the transiting planet's period, days), mstar [M_sun], amp (half the peak-to-peak of O - C, days; or
 *   rms with useRms), period_days (the O - C's period, e.g. twoTermFit's first term) or period_epochs, mIn [M_Jup]
 *   (default: the middle q_in layer) }.
 * opt: { ampFactor: 2 (a cell matches when its amplitude is within this factor), periodFactor: 1.3 (and one of its
 *   two periods within this factor), useRms: false }.
 * Returns { cells (matching), layer (q_in used), modes: [{ ratio: [lo, hi], period_days: [lo, hi], mass_mjup: [lo,
 *   hi], mass_mearth: [lo, hi], cells }] (connected groups on the grid, largest first), mass_mjup: [lo, hi] and
 *   period_days: [lo, hi] over all matches (bounds for a prior), unstable (cells that matched nothing because the
 *   pair does not stay), map: Uint8Array [ratio][qOut] (1 where it matches) }.
 * With a grid on circular orbits this is where to start a fit, not a measurement: an eccentric companion gives the
 * same variations with less mass. A table with an eccentricity axis returns the groups of every eccentricity (modes
 * tagged ecc, by_ecc); its eccentric layers hold one orientation of the companion's orbit and match within a factor 3
 * (ampFactor), which covers 89% of the other orientations tried (test/ttvtable.test.mjs).
 * With the inner-companion table the groups are companions inside the transiting planet: each carries inner: true,
 * ratio below 1 and period_days shorter than obs.per (the result too has inner: true); obs is unchanged (per, mIn and
 * the O − C are the transiting planet's).
 */
export function ttvPrior(T, obs, opt = {}) {
  if (T.axes.eOut) {   // every eccentricity (and orientation) of the table: the groups of each, tagged with it
    const om = T.axes.omegaOut && T.axes.omegaOut.length > 1 ? T.axes.omegaOut : null, per = [];
    (om || [null]).forEach((o, j) => T.axes.eOut.forEach((e, k) => {
      if (om && e === 0 && j > 0) return;   // the circular layer has no orientation: once
      per.push({ ecc: e, omega: e > 0 ? (om ? o : (T.omegaOut ?? 90)) : null, ...ttvPrior(ttvLayer(T, k, om ? j : undefined), obs, { ...opt, ampFactor: opt.ampFactor ?? (e > 0 && !om ? 3 : 2) }) });
    }));
    const modes = per.flatMap((p) => p.modes.map((m) => ({ ...m, ecc: p.ecc, ...(p.omega !== null ? { omega: p.omega } : {}) }))).sort((a, b) => b.cells - a.cells);
    const span = (list, key) => { const v = list.filter((x) => x[key]); return v.length ? [Math.min(...v.map((x) => x[key][0])), Math.max(...v.map((x) => x[key][1]))] : null; };
    return { cells: per.reduce((s, p) => s + p.cells, 0), layer: per[0].layer, modes, mass_mjup: span(modes, 'mass_mjup'), period_days: span(modes, 'period_days'), unstable: per.reduce((s, p) => s + p.unstable, 0),
      by_ecc: T.axes.eOut.map((e) => { const g = per.filter((p) => p.ecc === e); return { ecc: e, cells: g.reduce((s, p) => s + p.cells, 0), groups: g.reduce((s, p) => s + p.modes.length, 0), mass_mjup: span(g, 'mass_mjup'), period_days: span(g, 'period_days') }; }),
      ...(om ? { omegas: om, by_layer: per.map((p) => ({ ecc: p.ecc, omega: p.omega, cells: p.cells, groups: p.modes.length })) } : {}) };
  }
  const ax = T.axes, nR = ax.ratio.length, nQ = ax.qOut.length, fa = opt.ampFactor ?? 2, fp = opt.periodFactor ?? 1.3, P = obs.per, M = obs.mstar * MSUN_MJUP;
  const pe = obs.period_epochs ?? obs.period_days / P, amp = obs.amp / P, f = opt.useRms ? 'rms' : 'amp';
  const qInWant = obs.mIn > 0 ? obs.mIn / M : ax.qIn[ax.qIn.length >> 1]; let iIn = 0; for (let i = 1; i < ax.qIn.length; i++) if (Math.abs(Math.log(ax.qIn[i] / qInWant)) < Math.abs(Math.log(ax.qIn[iIn] / qInWant))) iIn = i;
  const map = new Uint8Array(nR * nQ), okP = (v) => fin(v) && v / pe < fp && pe / v < fp; let unstable = 0, cells = 0;
  for (let r = 0; r < nR; r++) for (let q = 0; q < nQ; q++) {
    const k = (iIn * nR + r) * nQ + q; if (T.status[k] !== 0) { unstable++; continue; }
    const a = T.data[f][k]; if (a / amp < fa && amp / a < fa && (!fin(pe) || okP(T.data.p1[k]) || okP(T.data.p2[k]))) { map[r * nQ + q] = 1; cells++; }
  }
  // connected groups (4-neighbours)
  const seen = new Uint8Array(nR * nQ), modes = [];
  for (let s = 0; s < nR * nQ; s++) {
    if (!map[s] || seen[s]) continue;
    const stack = [s], g = { r0: Infinity, r1: -Infinity, q0: Infinity, q1: -Infinity, cells: 0 }; seen[s] = 1;
    while (stack.length) { const c = stack.pop(), r = (c / nQ) | 0, q = c % nQ; g.cells++; g.r0 = Math.min(g.r0, r); g.r1 = Math.max(g.r1, r); g.q0 = Math.min(g.q0, q); g.q1 = Math.max(g.q1, q);
      for (const [dr, dq] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const rr = r + dr, qq = q + dq; if (rr < 0 || rr >= nR || qq < 0 || qq >= nQ) continue; const d = rr * nQ + qq; if (map[d] && !seen[d]) { seen[d] = 1; stack.push(d); } } }
    const m = [ax.qOut[g.q0] * M, ax.qOut[g.q1] * M];
    modes.push({ ratio: [ax.ratio[g.r0], ax.ratio[g.r1]], period_days: [ax.ratio[g.r0] * P, ax.ratio[g.r1] * P], mass_mjup: m, mass_mearth: m.map((v) => v * MJUP_MEARTH), cells: g.cells, ...(isInner(T) ? { inner: true } : {}) });
  }
  modes.sort((a, b) => b.cells - a.cells);
  const all = (key) => (modes.length ? [Math.min(...modes.map((m) => m[key][0])), Math.max(...modes.map((m) => m[key][1]))] : null);
  return { cells, layer: ax.qIn[iIn], modes, mass_mjup: all('mass_mjup'), period_days: all('period_days'), unstable, map, ...(isInner(T) ? { inner: true } : {}) };
}

/** The analytic near-resonant amplitude of the inner planet (Lithwick, Xie & Wu 2012) in units of its period, for a
 * circular pair: the independent check of the table (test/ttvtable.test.mjs). */
export function lithwickInner(qIn, qOut, ratio) {
  const L = lithwickTTV({ mstar: 1, P1: 1, P2: ratio, m1: qIn * MSUN_MJUP, m2: qOut * MSUN_MJUP });
  return { amp: L.amp1, superPeriod: L.superPeriod, j: L.j, delta: L.delta, valid: L.valid };
}

/** The same for the outer planet of a pair (their V2), in units of ITS period: the check of the inner-companion table.
 * qOuter: the transiting (outer) planet's mass ratio, qInner: the inner companion's, ratio = P_inner / P_outer < 1
 * (the mean periods). Returns { amp, superPeriod (in the outer planet's periods: its transits), j, delta, valid }. */
export function lithwickOuter(qOuter, qInner, ratio) {
  const L = lithwickTTV({ mstar: 1, P1: ratio, P2: 1, m1: qInner * MSUN_MJUP, m2: qOuter * MSUN_MJUP });
  return { amp: L.amp2, superPeriod: L.superPeriod, j: L.j, delta: L.delta, valid: L.valid };
}

/**
 * From measured mid-transit times to the companions that could cause them, in one call: the two-term fit of O - C,
 * then the table's matching cells. Milliseconds, so it comes before any N-body fit and gives that fit its bounds.
 * T: the table (readTtvTable's result, or the JSON as packed).
 * obs: { times (BJD), errs (days, optional), epochs (optional: else round((t - tmid) / per) with tmid = the first
 *   time), per (days, the catalogue's: for the epochs; the fitted one is returned), tmid, mstar [M_sun], mIn [M_Jup] }.
 * opt: ttvPrior's (ampFactor, periodFactor) and twoTermFit's (maxPeriod, minPeriod: in transits), map: false.
 * Returns { n, ephemeris: { per, t0 }, oc_min: [..], rms_line_min, rms_fit_min, chi2_line, chi2_fit (with errs),
 *   beyond_errors (reduced chi2 of the line above 2; null without errs), half_amplitude_min (of the fitted two terms
 *   at the measured epochs), terms: [{ period_epochs, period_days, amp_min, phase }], explained,
 *   prior: { cells, layer, modes, mass_mjup, mass_mearth, period_days, ratio, unstable } (ttvPrior; null when the fit
 *   found no term), grid: { ratio: [lo, hi], mass_mjup: [lo, hi] } (what the table covers for this star) }.
 * A circular, coplanar, outer companion is assumed: the matching cells are where to start a fit, not a measurement,
 * and no cell matching does not rule a companion out (an eccentric, inner or more distant one is not in the table).
 * Inner companions: opt.inner = the inner-companion table (ttv_table_inner.eslt) adds prior_inner, the same look-up
 * there (groups tagged inner: true, ratio < 1; ratio and grid_inner say what that table covers). T may also be the
 * inner table itself: `prior` then holds the inner groups and has inner: true.
 */
export function ttvEstimate(T, obs, opt = {}) {
  if (!(T.status instanceof Uint8Array)) T = readTtvTable(T);
  const times = Array.from(obs.times || []), n = times.length, errs = obs.errs && obs.errs.length === n ? Array.from(obs.errs) : null;
  if (!(obs.per > 0)) throw new Error('ttvEstimate needs the period (per, days)');
  if (!(obs.mstar > 0)) throw new Error('ttvEstimate needs the stellar mass (mstar, solar)');
  if (n < 8) throw new Error(`ttvEstimate needs at least 8 mid-transit times, got ${n}`);
  if (errs && errs.some((e) => !(e > 0))) throw new Error('ttvEstimate: every error must be positive');
  const t0 = fin(obs.tmid) ? obs.tmid : Math.min(...times), E = obs.epochs && obs.epochs.length === n ? Array.from(obs.epochs) : times.map((t) => Math.round((t - t0) / obs.per));
  const ord = E.map((_, i) => i).sort((a, b) => E[a] - E[b]), Es = ord.map((i) => E[i]), Ts = ord.map((i) => times[i]), es = errs ? ord.map((i) => errs[i]) : null;
  if (Es.some((e, i) => i && e === Es[i - 1])) throw new Error('ttvEstimate: two times fall on the same transit (check the period, or give epochs)');
  const F = twoTermFit(Es, Ts, es, { maxPeriod: opt.maxPeriod, minPeriod: opt.minPeriod }), DAY = 1440;
  const mod = Es.map((e) => F.model(e)), half = F.terms.length ? 0.5 * (Math.max(...mod) - Math.min(...mod)) : 0;
  const chi = (r) => (es ? r.reduce((s, v, i) => s + (v / es[i]) ** 2, 0) : null), resid = Array.from(F.oc, (v, i) => Ts[i] - (F.t0 + F.per * Es[i]) - mod[i]);
  const cLine = chi(Array.from(F.oc)), cFit = chi(resid), M = obs.mstar * MSUN_MJUP, ax = T.axes;
  let prior = null, priorEcc = null;
  if (F.terms.length && half > 0) {
    const p = ttvPrior(T, { per: F.per, mstar: obs.mstar, amp: half, period_epochs: F.terms[0].period, mIn: obs.mIn }, opt);
    prior = { cells: p.cells, layer: p.layer, modes: p.modes, mass_mjup: p.mass_mjup, mass_mearth: p.mass_mjup ? p.mass_mjup.map((v) => v * MJUP_MEARTH) : null, period_days: p.period_days, ratio: p.period_days ? p.period_days.map((v) => v / F.per) : null, unstable: p.unstable, ...(opt.map ? { map: Array.from(p.map) } : {}), ...(p.inner ? { inner: true } : {}) };
  }
  if (F.terms.length && half > 0 && opt.eccentric) {   // the same look-up in the table of eccentric companions (ttv_table_ecc.eslt)
    const TE = opt.eccentric.status instanceof Uint8Array ? opt.eccentric : readTtvTable(opt.eccentric), p = ttvPrior(TE, { per: F.per, mstar: obs.mstar, amp: half, period_epochs: F.terms[0].period, mIn: obs.mIn }, opt);
    priorEcc = { cells: p.cells, layer: p.layer, modes: p.modes, by_ecc: p.by_ecc, ...(p.by_layer ? { by_layer: p.by_layer, omegas: p.omegas } : {}), mass_mjup: p.mass_mjup, mass_mearth: p.mass_mjup ? p.mass_mjup.map((v) => v * MJUP_MEARTH) : null, period_days: p.period_days, ratio: p.period_days ? p.period_days.map((v) => v / F.per) : null, unstable: p.unstable, omega_deg: p.omegas ? null : (TE.omegaOut ?? 90) };
  }
  let priorInner = null, gridInner = null;
  if (opt.inner) {   // and in the table of inner companions (ttv_table_inner.eslt)
    const TI = opt.inner.status instanceof Uint8Array ? opt.inner : readTtvTable(opt.inner), ai = TI.axes;
    gridInner = { ratio: [ai.ratio[0], ai.ratio[ai.ratio.length - 1]], mass_mjup: [ai.qOut[0] * M, ai.qOut[ai.qOut.length - 1] * M] };
    if (F.terms.length && half > 0) { const p = ttvPrior(TI, { per: F.per, mstar: obs.mstar, amp: half, period_epochs: F.terms[0].period, mIn: obs.mIn }, opt);
      priorInner = { inner: true, cells: p.cells, layer: p.layer, modes: p.modes, mass_mjup: p.mass_mjup, mass_mearth: p.mass_mjup ? p.mass_mjup.map((v) => v * MJUP_MEARTH) : null, period_days: p.period_days, ratio: p.period_days ? p.period_days.map((v) => v / F.per) : null, unstable: p.unstable }; }
  }
  return { n, epochs: Es, ephemeris: { per: F.per, t0: F.t0 }, oc_min: Array.from(F.oc, (v) => v * DAY), rms_line_min: F.rms0 * DAY, rms_fit_min: F.rms * DAY, chi2_line: cLine, chi2_fit: cFit,
    beyond_errors: es ? cLine / (n - 2) > 2 : null, half_amplitude_min: half * DAY,
    terms: F.terms.map((t) => ({ period_epochs: t.period, period_days: t.period * F.per, amp_min: t.amp * DAY, phase: t.phase })), explained: F.explained, prior, ...(opt.eccentric ? { prior_ecc: priorEcc } : {}), ...(opt.inner ? { prior_inner: priorInner, grid_inner: gridInner } : {}),
    grid: { ratio: [ax.ratio[0], ax.ratio[ax.ratio.length - 1]], mass_mjup: [ax.qOut[0] * M, ax.qOut[ax.qOut.length - 1] * M] } };
}

/**
 * The grid an N-body search should cover, from ttvEstimate's (or ttvPrior's) matching groups: the period ratios of
 * the `top` largest groups, each widened by `pad` (0.05: a real pair inside a resonance, or on eccentric orbits, sits
 * a few hundredths from where the circular table puts it; see docs/guide/ttv-table.md, TOI-2202 and TOI-216) in at
 * most `perGroup` steps, and `nMass` masses [M_Jup] across their bounds widened by 1.5.
 * Returns { ratios, masses } (companionSearch's options; with ecc and omega for groups of the eccentric table) or null when nothing matched.
 * Groups of the inner-companion table (inner: true) give ratios below 1 (P_companion / P_transiting, at most 1/1.15)
 * and inner: true; the padding and the step are a quarter of the outer ones (0.0125, 0.0015: the same at 1:2 as 0.05
 * and 0.006 at 2:1). Inner and outer groups are not mixed: the kind is that of the largest group.
 */
export function ttvSearchGrid(prior, opt = {}) {
  if (!prior || !prior.modes || !prior.modes.length) return null;
  // groups of the eccentric table: the search runs at one eccentricity, that of the largest group (opt.ecc picks another)
  const eccOf = prior.modes[0].ecc !== undefined ? (opt.ecc ?? prior.modes[0].ecc) : null, byE = eccOf === null ? prior.modes : prior.modes.filter((m) => m.ecc === eccOf);
  // and at one orientation where the table has several: that of the largest group at this eccentricity (opt.omega picks another)
  const omOf = byE.length && byE[0].omega !== undefined ? (opt.omega ?? byE[0].omega) : null, pool = omOf === null ? byE : byE.filter((m) => m.omega === omOf);
  if (!pool.length) return null;
  const inner = !!prior.modes[0].inner, kind = inner ? pool.filter((m) => m.inner) : pool.some((m) => m.inner) ? pool.filter((m) => !m.inner) : pool;
  const top = kind.slice(0, opt.top ?? 3), per = opt.perGroup ?? 24, nM = opt.nMass ?? 6, pad = opt.pad ?? (inner ? 0.0125 : 0.05), ratios = [], r5 = (v) => +v.toPrecision(5);
  for (const m of top) { const lo = inner ? Math.max(0.05, m.ratio[0] - pad) : Math.max(1.15, m.ratio[0] - pad), hi = inner ? Math.min(1 / 1.15, m.ratio[1] + pad) : m.ratio[1] + pad, n = Math.max(3, Math.min(per, Math.round((hi - lo) / (inner ? 0.0015 : 0.006)) + 1)); for (let i = 0; i < n; i++) ratios.push(r5(lo + ((hi - lo) * i) / (n - 1))); }
  const lo = Math.min(...top.map((m) => m.mass_mjup[0])) / 1.5, hi = Math.max(...top.map((m) => m.mass_mjup[1])) * 1.5;
  return { ratios: [...new Set(ratios)].sort((a, b) => a - b), masses: Array.from({ length: nM }, (_, k) => +(lo * (hi / lo) ** (k / (nM - 1))).toPrecision(3)), ...(eccOf > 0 ? { ecc: eccOf, omega: omOf ?? prior.omega_deg ?? 90 } : {}), ...(inner ? { inner: true } : {}) };
}
