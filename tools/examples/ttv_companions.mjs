// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A companion from timing on real systems whose companion is known: the look-up tables, then the N-body search with the
// companion on a circular orbit, and with its eccentricity held at the largest eccentric group's value at each
// orientation of the table (ω = 0°, 90°, 180°, 270°). The question it answers: how much does the orientation change
// the solution the search returns (period, mass, χ²), set against the published companion?
//
//   node tools/examples/ttv_companions.mjs ["WASP-148 b" ...] [--out tools/examples/ttv_companions.json]
//
// Times: the site's copy of published mid-transit times (public/timing/; the ESL survey's TESS times where it has
// them, the catalogue's own rows left out). Masses and periods: the NASA Exoplanet Archive snapshot. Everything the
// search returns is a solution that fits, not a measurement (docs/guide/ttv-table.md).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { readTtvTable, ttvEstimate, ttvSearchGrid, ttvFromTable } from '../../src/core/ttvtable.js';
import { readTimingIndex, timingOf } from '../../src/core/timesources.js';
import { companionSearchOf } from '../../src/assistant/ops.js';
import { catalogueSystem } from '../../mcp/followup.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), PUB = join(REPO, 'public'), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const names = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1].startsWith('--')));
// the published companion of each (period d, mass M_Jup, eccentricity, ω°: NASA Exoplanet Archive default rows; the test is against these)
const SYSTEMS = names.length ? names : ['WASP-148 b', 'TOI-2202 b', 'TOI-216.02', 'TOI-270 c', 'HD 191939 c', 'TOI-1266 b'];
const T = readTtvTable(new Uint8Array(readFileSync(join(PUB, 'nbody/ttv_table.eslt')))), TE = existsSync(join(PUB, 'nbody/ttv_table_ecc.eslt')) ? readTtvTable(new Uint8Array(readFileSync(join(PUB, 'nbody/ttv_table_ecc.eslt')))) : null;
const raw = JSON.parse(readFileSync(join(PUB, 'timing/index.json'), 'utf8')), index = readTimingIndex(raw), r3 = (v) => (Number.isFinite(v) ? +v.toPrecision(4) : null);
const out = { built: new Date().toISOString().slice(0, 10), note: 'solutions that fit the times, not measurements', systems: [] };

for (const name of SYSTEMS) {
  const cat = catalogueSystem(PUB, name), e = index.find(name);
  if (!cat || !e) { console.log(`${name}: ${cat ? 'no published times' : 'not in the catalogue'}`); continue; }
  const me = cat.planets.find((p) => p.name.toLowerCase() === name.toLowerCase()), others = cat.planets.filter((p) => p !== me && p.per > me.per);
  let rows = timingOf(raw, JSON.parse(readFileSync(join(PUB, `timing/s${e.shard}.json`), 'utf8')), e.name).filter((r) => r.source !== 'nea-ps');
  const esl = rows.filter((r) => r.source === 'esl-tess'); if (esl.length >= 8) rows = esl;
  const times = rows.map((r) => ({ t: r.t ?? r.bjd_tdb ?? r.time, e: r.e ?? r.err ?? r.err_days })).filter((r) => Number.isFinite(r.t) && r.e > 0).sort((a, b) => a.t - b.t);
  if (times.length < 8 || !(me.mplanet > 0) || !(cat.star.mstar > 0)) { console.log(`${name}: ${times.length} times, mass ${me.mplanet}, M★ ${cat.star.mstar}: not enough to search`); continue; }
  const tRef = Math.floor(times[0].t), E = ttvEstimate(T, { times: times.map((r) => r.t), errs: times.map((r) => r.e), per: me.per, mstar: cat.star.mstar, mIn: me.mplanet }, TE ? { eccentric: TE } : {});
  const doc = { format: 'esl-session', version: 1, star: { mstar: cat.star.mstar, rstar: cat.star.rstar || 1 }, time_reference: tRef,
    planets: [{ letter: me.letter, parameters: { rprs: 0.1, ars: 15, inc: me.inc || 89, per: me.per, tmid: times[0].t, ecc: 0, omega: 0, mplanet: me.mplanet } }],
    data: { timing: times.map((r) => ({ planet: me.letter, kind: 'transit', time: r.t, err: r.e })) }, fit: { use: { lc: false, rv: false, timing: true }, free: [], fixed: {}, priors: {} } };
  const known = others.map((o) => ({ name: o.name, period: o.per, ratio: r3(o.per / me.per), mass: o.mplanet, ecc: o.ecc, omega: o.omega }));
  const rec = { planet: name, host: cat.host, n: times.length, span_days: r3(times[times.length - 1].t - times[0].t), mstar: cat.star.mstar, mass_mjup: me.mplanet, period: me.per,
    measured: { half_amplitude_min: r3(E.half_amplitude_min), rms_line_min: r3(E.rms_line_min), terms: E.terms.map((t) => ({ amp_min: r3(t.amp_min), period_days: r3(t.period_days) })) }, known, searches: [] };
  console.log(`\n${name}: ${times.length} times over ${rec.span_days} d, ±${rec.measured.half_amplitude_min} min, strongest term ${E.terms[0] ? r3(E.terms[0].period_days) : '-'} d; known outer planets: ${known.map((k) => `${k.name} ${r3(k.period)} d ${k.mass ?? '?'} MJ e ${k.ecc}`).join('; ') || 'none'}`);
  // what the known companion would give, from the tables
  for (const k of known) if (k.mass > 0) { const c = ttvFromTable(T, { mstar: cat.star.mstar, per: me.per, mIn: me.mplanet, mOut: k.mass, ratio: k.period / me.per }), x = TE && k.ecc > 0.05 ? ttvFromTable(TE, { mstar: cat.star.mstar, per: me.per, mIn: me.mplanet, mOut: k.mass, ratio: k.period / me.per, ecc: Math.min(k.ecc, 0.4), omega: k.omega }) : null;
    k.table = { circular_min: c.inside && c.stable ? r3(c.amp * 1440) : null, eccentric_min: x && x.inside && x.stable ? r3(x.amp * 1440) : null, range_min: x && x.amp_range ? x.amp_range.map((v) => r3(v * 1440)) : null };
    if (k.table.circular_min !== null) console.log(`  ${k.name} from the tables: ±${k.table.circular_min} min circular${k.table.eccentric_min !== null ? `, ±${k.table.eccentric_min} min at its e and ω${k.table.range_min ? ` (${k.table.range_min.join(' to ')} over the orientations)` : ''}` : ''}`); }
  const run = (label, opts) => { try { const r = companionSearchOf(doc, { ...opts, phases: 8 }); const s = { label, ...(opts.ecc ? { ecc: opts.ecc, omega: opts.omega } : {}), grid: `${opts.ratios.length} × ${opts.masses.length}`, period: r3(r.period), ratio: r3(r.period_ratio), mass: r3(r.mass), chi2: r3(r.chi2), chi2_line: r3(r.chi2_no_companion), seconds: r.seconds }; rec.searches.push(s); console.log(`  ${label}: ${s.period} d (ratio ${s.ratio}), ${s.mass} MJ, χ² ${s.chi2} against ${s.chi2_line} (${s.grid}, ${s.seconds} s)`); } catch (err) { rec.searches.push({ label, error: err.message }); console.log(`  ${label}: ${err.message}`); } };
  const gC = ttvSearchGrid(E.prior, { top: 2, perGroup: 16, nMass: 5 });
  if (gC) run('circular', gC); else console.log('  no circular group');
  const em = E.prior_ecc ? E.prior_ecc.modes.filter((m) => m.ecc > 0) : [];
  if (em.length) {
    // the eccentric group nearest a known companion where there is one, else the largest; then the same grid at each orientation
    const near = known.length ? em.filter((m) => known.some((k) => k.ratio >= m.ratio[0] - 0.08 && k.ratio <= m.ratio[1] + 0.08)) : [], pick = near[0] || em[0];
    const g = ttvSearchGrid({ ...E.prior_ecc, modes: [pick] }, { top: 1, perGroup: 16, nMass: 5 });
    rec.eccentric_group = { ecc: pick.ecc, omega: pick.omega ?? 90, ratio: pick.ratio.map(r3), mass_mjup: pick.mass_mjup.map(r3), holds_known: near.length > 0 };
    for (const om of [0, 90, 180, 270]) run(`e = ${g.ecc}, ω = ${om}°`, { ...g, omega: om });
  } else console.log('  no eccentric group');
  out.systems.push(rec);
  writeFileSync(resolve(REPO, arg('--out', 'tools/examples/ttv_companions.json')), JSON.stringify(out, null, 1));
}
console.log('\nwrote', arg('--out', 'tools/examples/ttv_companions.json'));
