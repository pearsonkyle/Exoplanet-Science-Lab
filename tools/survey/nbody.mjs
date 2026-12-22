#!/usr/bin/env node
// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// An N-body fit of one star, kept with the survey: a fitted session document (the analyzer's "Save", exportSession) turned
// into the record the survey's system page shows on its Follow-up card (compile.mjs: followup.nbody), next to a link that
// opens the same analysis in the analyzer (a worked example, analyze/?example=<id>, whose stored result is that session).
//
//   node tools/survey/nbody.mjs --session public/examples/results/toi2202.json --tic 358107516 --example toi2202 \
//     [--label "..."] [--published '{"reference":"...","per":24.6744,"mplanet":0.369,"ecc":0.0622}'] [--to data-src/survey/nbody]
//
// Several fits of a star go in one file (one per --label; the same label replaces its fit). Everything in a fit is ours;
// a published solution appears only under `published`, named so.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const file = arg('--session'), tic = Number(arg('--tic')), example = arg('--example'), to = arg('--to', 'data-src/survey/nbody');
if (!file || !(tic > 0)) { console.error('usage: node tools/survey/nbody.mjs --session <file> --tic <TIC> [--example id] [--label text] [--published json]'); process.exit(1); }

/** The survey's record of one fitted session: data, model, priors, posterior (median and interval), evidence. */
export function nbodyFit(doc, { label, example = null, published = null } = {}) {
  const R = doc.result; if (!R) throw new Error(`${doc.name}: the session has no result`);
  if (!doc.nbody) throw new Error(`${doc.name}: not an N-body session`);
  const use = doc.fit.use || {}, iv = (p) => ({ median: p.median, plus: p.plus, minus: p.minus });
  const timing = use.timing ? (doc.data.timing || []) : [], rv = use.rv ? (doc.data.radial_velocity || []) : [];
  return {
    label: label || `${doc.title || doc.name}: N-body fit`, built: new Date().toISOString().slice(0, 10), example,
    data: {
      times: timing.length ? { n: timing.length, planets: [...new Set(timing.map((r) => r.planet))], first: Math.min(...timing.map((r) => r.time)), last: Math.max(...timing.map((r) => r.time)), sources: [...new Set(timing.map((r) => r.source).filter(Boolean))] } : null,
      rv: rv.map((r) => ({ name: r.name, points: r.time.length, reference: r.source ? r.source.reference : null, bibcode: r.source ? r.source.bibcode : null, catalog: r.source ? r.source.catalog : null })),
      light_curve: !!use.lc,
    },
    model: { nbody: { ...doc.nbody },   // its epoch is absolute (BJD_TDB) in a session document
       planets: doc.planets.map((p) => p.letter), kepler: !!doc.kepler, star: { mstar: doc.star.mstar, rstar: doc.star.rstar } },
    free: doc.fit.free.map((f) => ({ key: f.key, label: f.label, unit: f.unit, prior: f.prior })),
    parameters: Object.fromEntries(R.parameters.map((p) => [p.key, { label: p.label, unit: p.unit, ...iv(p) }])),
    derived: Object.fromEntries(Object.entries(R.derived || {}).filter(([k]) => /^(mplanet|K|ecc|omega|per|ars|teq)(@|$)/.test(k)).map(([k, q]) => [k, iv(q)])),
    rv_zero_points: R.rv_zero_points || [],
    evidence: { lnZ: R.logZ, err: R.logZerr }, chi2: R.chi2, chi2_parts: R.chi2_parts, n_data: R.n_data, converged: R.converged, warnings: R.warnings || [], ncalls: R.ncalls,
    published,
  };
}

const doc = JSON.parse(readFileSync(file, 'utf8')), fit = nbodyFit(doc, { label: arg('--label'), example, published: arg('--published') ? JSON.parse(arg('--published')) : null });
mkdirSync(to, { recursive: true });
const out = join(to, `${tic}.json`), old = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
const fits = [...((old && old.fits) || []).filter((f) => f.label !== fit.label), fit];
writeFileSync(out, JSON.stringify({ format: 'esl-survey-nbody', version: SURVEY_VERSION, built: fit.built, host: doc.name, tic, fits }, null, 1));
console.log(`${out}: ${fits.length} fit${fits.length > 1 ? 's' : ''}; ${fit.label}: ln Z ${fit.evidence.lnZ.toFixed(2)} ± ${fit.evidence.err.toFixed(2)}, chi2 ${fit.chi2.toFixed(1)} for ${fit.n_data} points`);
