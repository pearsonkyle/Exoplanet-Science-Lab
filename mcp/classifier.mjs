// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The MCP tool classifier_train: trains the event network (the transit / no transit classifier of the transit search)
// on one thread, validates it on light curves the training never saw, and writes the model and the validation into
// the workspace. The same core as the site's Classifier page (src/core/vettrain.js).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { trainEventModel, decodeCarriers, validationCsv, SNR_NOTE } from '../src/core/vettrain.js';

export const CLASSIFIER_TOOL = {
  name: 'classifier_train', readOnly: false,
  description: 'Train the neural network that tells a transit from noise (the event network of transit_search\'s `network` option) and validate it. Transits are injected into light curves (simulated noise, or the site\'s 24 real TESS light curves), cut by gaps and rebinned to other cadences; the network learns from them; then it is scored on new examples from light curves kept out of the training (with TESS: 6 other stars; with simulated noise: new noise), and the fraction of transits recovered at 1% false alarms is reported against the SNR of one transit with 95% intervals. SNR of one transit = depth × √(points in transit with data) ÷ (σ × β): σ the white noise of one point, β the excess of correlated noise over one transit duration. Writes into the workspace: the model (.eslm, usable as transit_search\'s `event_model`), validation.csv and result.json. Simulated noise: about 1,000 examples a second (600 steps of 64 in under a minute); TESS: about 100 a second (600 steps take several minutes).',
  parameters: { type: 'object', properties: {
    light_curves: { type: 'string', enum: ['simulated', 'tess'], description: 'What the transits are injected into: simulated noise (default), or the site\'s real TESS light curves (public/ml/carriers.*: 18 for training, 6 other stars for validation).' },
    steps: { type: 'integer', description: 'Steps of the optimiser, each on one batch (default 600; 1 to 200000).' },
    batch: { type: 'integer', description: 'Examples a step (default 64).' },
    validate: { type: 'integer', description: 'Examples of the validation (default 4000; half have a transit).' },
    seed: { type: 'integer', description: 'Seed of the weights and the examples (default 1).' },
    out: { type: 'string', description: 'Folder in the workspace for the files (default "classifier").' },
  } },
};

export async function classifierTrainTool(args, { files, pub, log = () => {} }) {
  const real = args.light_curves === 'tess', dir = String(args.out || 'classifier').replace(/\/+$/, '');
  const carriers = real ? decodeCarriers(JSON.parse(readFileSync(resolve(pub, 'ml/carriers.json'), 'utf8')), new Uint8Array(readFileSync(resolve(pub, 'ml/carriers.bin')))) : null;
  const r = await trainEventModel({ carriers, steps: args.steps ?? 600, batch: args.batch ?? 64, validate: args.validate ?? 4000, seed: args.seed ?? 1, built: new Date().toISOString().slice(0, 10), onStep: (s) => { if (s.step % 100 === 0) log(`step ${s.step}: loss ${s.loss.toFixed(3)}`); } });
  const V = r.validation, pct = (v) => (Number.isFinite(v) ? Math.round(1000 * v) / 10 : null);
  const model = await files.write(`${dir}/event-model.eslm`, new Blob([r.bytes])), csv = await files.write(`${dir}/validation.csv`, validationCsv(V));
  const out = {
    trained_on: V.trained_on, validated_on: V.on, steps: r.steps, examples: r.examples, loss: Math.round(1000 * r.loss) / 1000, parameters: r.parameters, seconds: Math.round(r.seconds * 10) / 10,
    validation: { examples: V.examples, with_transit: V.positives, without: V.negatives, threshold: Math.round(1e4 * V.threshold) / 1e4, false_alarms_percent: pct(V.false_alarms),
      recovery_by_snr: V.bins.map((b) => ({ snr: b.label, transits: b.n, recovered_percent: pct(b.recall), interval95_percent: b.n ? [pct(b.lo), pct(b.hi)] : null })) },
    snr: SNR_NOTE,
    files: { model: model.name, validation: csv.name, result: `${dir}/result.json` },
    next: `transit_search with event_model: "${model.name}" scores every transit of every signal with this model.`,
  };
  await files.write(out.files.result, JSON.stringify({ ...out, meta: r.meta }, null, 1));
  return out;
}
