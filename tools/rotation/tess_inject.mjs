// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What the TESS rotation of tess_rotation.mjs can recover: sinusoids injected into the real PDCSAP sectors of quiet
// hosts (cached by tess_rotation.mjs: run it with --stars first), transits masked, each sector on its own. Also the
// planets' transits left in on the plain light curve: does the periodogram then find the orbit?
//   node tools/rotation/tess_inject.mjs [--stars "HD 209458,WASP-39"]
// The injection is into PDCSAP, after the pipeline: it measures this method (sector length, masking, noise), not what
// PDC removes from a real star (that needs the raw pixels; compared on real stars by PDCSAP against SAP instead).
// Writes tools/rotation/tess_inject.json.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { partFromLcFits, planetsForMask } from '../../src/photometry/prep.js';
import { transitMask } from '../../src/core/lcprep.js';
import { denseRotation, segmentsFrom } from '../../src/core/rotation.js';
import { makeRng } from '../../src/core/stats.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)), SRC = join(ROOT, 'data-src/rotation-tess');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const STARS = arg('--stars', 'HD 209458,WASP-39').split(',').map((s) => s.trim());
export const PERIODS = [1, 2, 3, 5, 8, 11, 13, 16, 20], AMPS = [0.5e-3, 2e-3], PHASES = 4;

const out = { built: new Date().toISOString().slice(0, 10), periods: PERIODS, amps: AMPS, stars: {} };
const rng = makeRng(20261218);
for (const host of STARS) {
  const pf = join(SRC, `${host.replace(/\W+/g, '_')}.planets.json`); if (!existsSync(pf)) { console.log(`${host}: run tess_rotation.mjs --stars "${host}" first`); continue; }
  const rows = JSON.parse(readFileSync(pf, 'utf8')), tic = rows[0].tic_id.replace(/\D/g, ''), dir = join(SRC, tic);
  const planets = planetsForMask(rows.map((r) => ({ name: r.pl_name, per: r.pl_orbper, tmid: r.pl_tranmid, t14: r.pl_trandur / 24, rprs: r.pl_ratror, ars: r.pl_ratdor, inc: r.pl_orbincl })));
  const parts = []; for (const f of readdirSync(dir).filter((x) => x.endsWith('.fits')).sort()) parts.push(await partFromLcFits(readFileSync(join(dir, f)), f, { flux: 'pdcsap' }));
  const plain = { masked: denseRotation(segmentsFrom(parts.map((P) => ({ ...P, mask: transitMask(P.t, planets, 1.5) })))), transitsIn: denseRotation(segmentsFrom(parts)) };
  const R = { tic, sectors: parts.length, orbit: planets.map((p) => p.per), plain: { masked: plain.masked.segments.map((s) => s.period), transitsIn: plain.transitsIn.segments.map((s) => s.period), range: plain.masked.range }, grid: [] };
  console.log(`\n${host}  TIC ${tic}  ${parts.length} sectors  orbit ${R.orbit.map((p) => p.toFixed(3)).join(', ')} d`);
  console.log(`  no injection, transits masked: ${R.plain.masked.map((p) => p.toFixed(2)).join(', ')} d (range ${(1e3 * R.plain.range).toFixed(2)} ppt)`);
  console.log(`  no injection, transits in:     ${R.plain.transitsIn.map((p) => p.toFixed(2)).join(', ')} d`);
  for (const A of AMPS) {
    const line = [];
    for (const P of PERIODS) {
      let ok = 0, n = 0;
      for (let k = 0; k < PHASES; k++) {
        const ph = 2 * Math.PI * rng.next();
        const inj = parts.map((Q) => ({ ...Q, f: Float64Array.from(Q.f, (v, i) => v * (1 + A * Math.sin((2 * Math.PI * Q.t[i]) / P + ph))), mask: transitMask(Q.t, planets, 1.5) }));
        for (const s of denseRotation(segmentsFrom(inj)).segments) { n++; if (s.detected && Math.abs(s.period / P - 1) <= 0.1) ok++; }
      }
      R.grid.push({ amp: A, period: P, recovered: ok, of: n }); line.push(`${P}: ${ok}/${n}`);
    }
    console.log(`  injected ${(1e3 * A).toFixed(1)} ppt semi-amplitude, sectors detected within 10 %:  ${line.join('  ')}`);
  }
  out.stars[host] = R;
}
writeFileSync(join(ROOT, 'tools/rotation/tess_inject.json'), JSON.stringify(out, null, 1));
