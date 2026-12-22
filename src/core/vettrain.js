// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Training and validating the event network outside a page's workers (scripts, the MCP tool classifier_train, Python's
// esl.train_classifier), and the pieces the Classifier page shares with them: what the examples are made from, which
// light curves are kept out of the training, and how the validation is counted. No DOM; the host supplies the bytes
// of the real light curves (public/ml/carriers.*).
import { createNet, getVector, encodeModel, paramCount } from './nn.js';
import { trainingWorker, trainParallel } from './nntrain.js';
import { eventSample, syntheticCarrier, EVENT } from './mlsets.js';
import { rng } from './lcprep.js';
import { EVENT_SPEC, recoveryBySnr } from './vetnet.js';
import { base64Bytes } from './searchapi.js';

/** The validation: the SNR of one transit drawn in `snr` (wider than the training's 4 to 30), counted in `edges`. */
export const VALIDATION = Object.freeze({ snr: [2, 40], edges: [2, 3, 4, 5, 6, 7, 8, 10, 12, 16, 24, 1e9], n: 12000 });

/** How the SNR of one transit is calculated, for the reader of a validation. */
export const SNR_NOTE = 'SNR here is that of one transit: depth × √(points in the transit that have data) ÷ (σ × β). σ is the white noise of one point of the flattened light curve (its point-to-point scatter); β ≥ 1 is how much larger the scatter of averages over one transit duration is than white noise alone would give (correlated noise). A transit that lost points to a gap has less SNR; a planet seen N times has √N times this in the search.';

/** The light curves of public/ml/carriers.json (index) and carriers.bin (ArrayBuffer or Uint8Array): [{ t, f, cadence, white }]. */
export function decodeCarriers(index, bin) {
  const buf = bin instanceof ArrayBuffer ? bin : bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);
  return index.sectors.map((s) => ({ t: Float64Array.from(new Float32Array(buf, s.offset, s.n), (v) => v + s.t0), f: Float64Array.from(new Float32Array(buf, s.offset + 4 * s.n, s.n)), cadence: index.cadence_days, white: s.white_ppm * 1e-6 }));
}

/** Every fourth light curve (each another star) is kept out of the training, for the validation: { train, held }. */
export const splitCarriers = (all) => ({ train: all.filter((_, k) => k % 4 !== 3), held: all.filter((_, k) => k % 4 === 3) });

/** eventSample's options for training: real light curves are flattened per example, half the negatives hard. */
export const trainingOptions = (real) => (real ? { window: [0.5, 1.5], hard: 0.5 } : { hard: 0.3 });

/** A maker of examples: from `carriers`, or with none from eight stretches of simulated noise (white 300 to 2,400 ppm,
 * every other one with correlated noise) drawn with `seed`. */
export function exampleMaker(seed, carriers, opts) {
  const rand = rng(seed), C = carriers || Array.from({ length: 8 }, (_, k) => { const white = 3e-4 * 8 ** rand(); return syntheticCarrier(rand, { white, red: k % 2 ? 0.3 * white : 0, tau: 0.08 }); });
  return () => { for (;;) { try { return eventSample(rand, C[Math.floor(rand() * C.length)], opts); } catch { /* another light curve */ } } };
}

/** What a validation's scores (p: n × 2, y, snr) say: recoveryBySnr over VALIDATION.edges, with what it was made from. */
export function validationOf(p, y, snr, { held = null, train = null } = {}) {
  return { ...recoveryBySnr(p, y, snr, 0.01, VALIDATION.edges), examples: y.length, on: held ? `${held} TESS light curves of stars kept out of the training` : 'simulated noise the training never saw', trained_on: train ? `${train} TESS light curves` : 'simulated noise', snr_note: SNR_NOTE };
}

/** A validation as CSV (the header says what it is and how SNR is calculated). */
export function validationCsv(V) {
  const f = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');
  return `# Classifier validation: transits recovered at 1% false alarms against the SNR of one transit\n# ${V.examples} examples from ${V.on}; trained on ${V.trained_on}; threshold ${V.threshold.toFixed(4)}; false alarms ${V.false_alarms.toFixed(4)}\n# ${SNR_NOTE}\nsnr_from,snr_to,snr_median,transits,recovered,recovered_lo95,recovered_hi95\n` +
    V.bins.map((b) => [b.lo_snr, b.hi_snr ?? '', f(b.snr, 2), b.n, f(b.recall, 4), f(b.lo, 4), f(b.hi, 4)].join(',')).join('\n') + '\n';
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Bytes as base64 (for hosts that take JSON only: Python's bridge). */
export function bytesBase64(u8) {
  let out = '';
  for (let i = 0; i < u8.length; i += 3) { const a = u8[i], b = u8[i + 1], c = u8[i + 2], n = (a << 16) | ((b || 0) << 8) | (c || 0); out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < u8.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < u8.length ? B64[n & 63] : '='); }
  return out;
}

/**
 * Train the event network on one thread and validate it. opts: carriers (decodeCarriers' light curves: every fourth is
 * kept for the validation; none: simulated noise), steps (600), batch (64), seed (1), validate (examples; 4000),
 * built (a date for the model's name), onStep ({ step, loss, accuracy }), stop (() => true ends the training early).
 * Returns { bytes (the .eslm file), meta, validation (validationOf), parameters, steps, examples, loss, seconds }.
 * Simulated noise makes about a thousand examples a second; real light curves about a hundred (each is flattened).
 */
export async function trainEventModel(opts = {}) {
  const { carriers = null, steps = 600, batch = 64, seed = 1, validate = 4000, built = null, onStep = null, stop = null } = opts;
  if (!(steps >= 1 && steps <= 200000) || !(batch >= 1 && batch <= 4096) || !(validate >= 200 && validate <= 200000)) throw new Error('steps must be 1 to 200,000, batch 1 to 4,096, validate 200 to 200,000');
  if (carriers && carriers.length < 4) throw new Error('at least four light curves are needed (one in four is kept for the validation)');
  const t0 = (globalThis.performance || Date).now(), S = carriers ? splitCarriers(carriers) : { train: null, held: null }, o = trainingOptions(!!carriers);
  const net = createNet(EVENT_SPEC, { seed }), worker = trainingWorker(EVENT_SPEC, exampleMaker(100 + seed, S.train, o));
  const res = await trainParallel(net, [worker], { steps, batch, every: 25, onStep, stop });
  const r = trainingWorker(EVENT_SPEC, exampleMaker(100 + seed + 7919, S.held, { ...o, snr: VALIDATION.snr })).score(getVector(net), validate);
  const validation = validationOf(r.p, r.y, r.snr, { held: S.held && S.held.length, train: S.train && S.train.length });
  const meta = { task: 'event', name: `event, trained ${built || 'here'}`, classes: ['no transit', 'transit'], input: { bins: EVENT.bins, half: EVENT.half }, trained_on: validation.trained_on + ' with injections', examples: res.examples, validation };
  return { bytes: encodeModel(net, meta), meta, validation, parameters: paramCount(net), steps: res.steps, examples: res.examples, loss: res.loss, seconds: ((globalThis.performance || Date).now() - t0) / 1000 };
}

/** trainEventModel for hosts that take JSON only: carriers as { index, bin (base64) }; the model comes back as base64. */
export async function trainEventModelJson(opts = {}) {
  const c = opts.carriers ? decodeCarriers(opts.carriers.index, base64Bytes(opts.carriers.bin)) : null;
  const r = await trainEventModel({ ...opts, carriers: c });
  return { model: bytesBase64(r.bytes), meta: r.meta, validation: r.validation, validation_csv: validationCsv(r.validation), parameters: r.parameters, steps: r.steps, examples: r.examples, loss: r.loss, seconds: r.seconds };
}
