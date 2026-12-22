// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Builds the WASP-148 example: the timing of b (the ESL survey's TESS times and the published ground-based ones) and
// the SOPHIE radial velocities of the discovery paper, fitted together with an N-body model of b and the
// non-transiting planet c.
//   node public/examples/wasp148/make_example.mjs
// Reads the site's own copies, so every number can be traced:
//   public/timing/  (tools/timing/build_timing.mjs): mid-transit times of WASP-148 b, each transit once: the ESL TESS
//                   survey's (esl-tess) and those of Hébrard et al. 2020 and Maciejewski et al. 2020 as collected by
//                   Ivshina & Winn 2022
//   public/rv/papers/ (tools/rv/build_papers.mjs): VizieR J/A+A/640/A32 table 2, 116 SOPHIE velocities, BJD_TDB
// Writes transit_times.csv, sophie.csv and session.json (timing and velocities both in the fit). Deterministic.
import { readFileSync, writeFileSync } from 'node:fs';
import { readTimingIndex, timingOf } from '../../../src/core/timesources.js';
import { bundleSets, parseBundleIndex } from '../../../src/core/rvsources.js';

const here = (f) => new URL('./' + f, import.meta.url), pub = (f) => JSON.parse(readFileSync(new URL('../../' + f, import.meta.url), 'utf8'));
const idx = readTimingIndex(pub('timing/index.json')), ent = idx.find('WASP-148 b');
const times = timingOf(idx, pub(`timing/s${ent.shard}.json`), 'WASP-148 b').filter((r) => r.unique && !/reference epoch/.test(r.flag)).sort((a, b) => a.t - b.t);   // a paper's reference epoch is a fit to several transits, not a transit
const label = (r) => (r.source === 'esl-tess' ? 'ESL survey (TESS)' : r.source === 'ivshina2022' ? 'Ivshina & Winn 2022 (Hébrard et al. 2020; Maciejewski et al. 2020)' : r.source);
writeFileSync(here('transit_times.csv'), '# Mid-transit times of WASP-148 b, BJD_TDB\nbjd_tdb,err_days,source\n' + times.map((r) => `${r.t.toFixed(6)},${r.e},"${label(r)}"`).join('\n') + '\n');
const bi = parseBundleIndex(pub('rv/papers/index.json')), star = bi.stars.find((s) => s[0] === 'WASP-148'), rv = bundleSets(pub(`rv/papers/s${star[3]}.json`), 'WASP-148', { instrument: 'SOPHIE', family: 'SOPHIE' })[0];
writeFileSync(here('sophie.csv'), '# SOPHIE radial velocities of WASP-148 (Hébrard et al. 2020, A&A 640, A32, table 2), BJD_TDB, m/s\nbjd_tdb,rv_ms,err_ms\n' + Array.from(rv.t, (t, i) => `${t.toFixed(6)},${rv.v[i]},${rv.e[i]}`).join('\n') + '\n');

// Star and starting orbits: the NASA Exoplanet Archive's values in this repository's snapshot (public/catalog-table).
const STAR = { teff: 5460, teffErr: 130, logg: 4.4, loggErr: 0.15, feh: 0.11, fehErr: 0.08, rstar: 0.912, rstarErr: 0.03, mstar: 0.954, mstarErr: 0.07 };
const TREF = 2457000, EPOCH = 2456880;
// b: its transit of 2456883.44 (epoch 0 of the published times); c: the catalogue's conjunction 2457935.6 taken 31 orbits back
const start = { mplanet: 0.287, 'mplanet@c': 0.392, 'per@c': 34.524, 'tmid@c': +(2457935.6 - 31 * 34.524).toFixed(4), secosw: Math.sqrt(0.208) * Math.cos(60.6 * Math.PI / 180), sesinw: Math.sqrt(0.208) * Math.sin(60.6 * Math.PI / 180), 'secosw@c': Math.sqrt(0.1809) * Math.cos(26.1 * Math.PI / 180), 'sesinw@c': Math.sqrt(0.1809) * Math.sin(26.1 * Math.PI / 180) };
for (const k of Object.keys(start)) start[k] = +start[k].toFixed(5);
const planets = [
  { letter: 'b', parameters: { rprs: 0.0861, inc: 89.3, per: 8.80381, tmid: 2456883.44427, ecc: 0.208, omega: 60.6, mplanet: start.mplanet } },
  { letter: 'c', parameters: { rprs: 0.01, inc: 89.3, per: start['per@c'], tmid: start['tmid@c'], ecc: 0.1809, omega: 26.1, mplanet: start['mplanet@c'] } },
];
const U = (a, b) => ({ type: 'uniform', a, b });
const free = [
  { key: 'mplanet', label: 'Mp · b', unit: 'M Jup', prior: U(0.05, 0.8) },
  { key: 'mplanet@c', label: 'Mp · c', unit: 'M Jup', prior: U(0.05, 1.5) },
  { key: 'per@c', label: 'P · c', unit: 'd', prior: U(34.2, 34.85) },
  { key: 'tmid@c', label: 'T mid · c', unit: 'd', prior: U(+(start['tmid@c'] - 4).toFixed(4), +(start['tmid@c'] + 4).toFixed(4)) },
  { key: 'secosw', label: '√e cos ω', unit: '', prior: U(-0.75, 0.75) }, { key: 'sesinw', label: '√e sin ω', unit: '', prior: U(-0.75, 0.75) },
  { key: 'secosw@c', label: '√e cos ω · c', unit: '', prior: U(-0.75, 0.75) }, { key: 'sesinw@c', label: '√e sin ω · c', unit: '', prior: U(-0.75, 0.75) },
  { key: 'jit@rv1', label: 'jitter · SOPHIE', unit: 'm/s', prior: U(0, 40) },
];
export const session = {
  format: 'esl-session', version: 1, software: { name: 'exoplanet-science-lab', version: '0.2.0', commit: null }, created: '2026-12-08T00:00:00Z',
  name: 'WASP-148', title: 'WASP-148: two giant planets weighed by transit timing and radial velocities together', notes: '',
  star: STAR, limb_darkening: { law: 'quadratic', mode: 'coeffs', band: 'TESS (approx.)', coefficients: [0.4, 0.23] },
  planets, kepler: true, time_reference: TREF,
  // the integrator settings of the companion search: transit times good to about 0.1 s, twice as fast as the defaults
  nbody: { epoch: EPOCH, linear: true, stepsPerOrbit: 20, exactSync: false },
  physical: { crossing: true, hill: true },
  data: { light_curve: null,
    radial_velocity: [{ name: 'SOPHIE (Hébrard et al. 2020)', time: Array.from(rv.t, (x) => +x.toFixed(6)), velocity: Array.from(rv.v), velocity_err: Array.from(rv.e) }],
    timing: times.map((r) => ({ planet: 'b', kind: 'transit', time: +r.t.toFixed(6), err: r.e, source: label(r) })) },
  fit: { use: { lc: false, rv: true, timing: true }, free, fixed: { secosw: start.secosw, sesinw: start.sesinw, 'secosw@c': start['secosw@c'], 'sesinw@c': start['sesinw@c'], 'jit@rv1': 0 }, timing_noise: 0,
    sampler: { nlive: 400, fracRemain: 0.01, seed: 42, maxCalls: 1500000 } },
  ui: { tab: 'timing', timing_order: 1 }, result: null,
};
if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(here('session.json'), JSON.stringify(session, null, 1) + '\n');
  console.log(`${times.length} mid-transit times (${times.filter((r) => r.source === 'esl-tess').length} ESL TESS, ${times.filter((r) => r.source !== 'esl-tess').length} published) from ${times[0].t.toFixed(0)} to ${times[times.length - 1].t.toFixed(0)}; ${rv.t.length} SOPHIE velocities from ${rv.t[0].toFixed(0)} to ${rv.t[rv.t.length - 1].toFixed(0)}`);
}
