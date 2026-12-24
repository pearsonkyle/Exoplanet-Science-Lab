// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What system.mjs and recheck.mjs share about a packed host (data-src/systems/<host>/): the work folder rebuilt from
// it, and the record and report section of its residual searches.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { listedDips } from '../../src/core/survey.js';

const q = (v, n = 6) => (Number.isFinite(v) ? +v.toPrecision(n) : null);

/** The work folder `root` rebuilt from the packed copy `src`, laid out as the stages read it. Returns the missions it has. */
export function unpackHost(src, root, packed) {
  rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
  for (const d of ['stars', 'vizier', 'rv', 'joint', 'baseline', 'multi', 'system_fit', 'timing', 'combined']) if (existsSync(join(src, d))) cpSync(join(src, d), join(root, d), { recursive: true });
  const gunz = (from, to) => { if (!existsSync(from)) return; mkdirSync(to, { recursive: true }); for (const f of readdirSync(from)) if (f.endsWith('.json.gz')) writeFileSync(join(to, f.replace(/\.gz$/, '')), gunzipSync(readFileSync(join(from, f)))); };
  const kept = [];
  for (const m of ['tess', 'kepler', 'k2']) { const ms = join(src, m); if (!existsSync(join(ms, 'products'))) continue; kept.push(m); const dir = join(root, m), sv = join(dir, 'survey');
    gunz(join(ms, 'products'), join(dir, 'out'));
    for (const d of ['fit', 'timing']) if (existsSync(join(ms, d))) cpSync(join(ms, d), join(sv, d), { recursive: true });
    if (existsSync(join(ms, 'shallow'))) { mkdirSync(join(sv, 'shallow'), { recursive: true }); for (const f of readdirSync(join(ms, 'shallow'))) if (f.endsWith('.json')) cpSync(join(ms, 'shallow', f), join(sv, 'shallow', f)); gunz(join(ms, 'shallow', 'products'), join(sv, 'shallow', 'products')); }
    if (existsSync(join(ms, 'residual.json')) && packed.tic) { mkdirSync(join(sv, 'residual'), { recursive: true }); cpSync(join(ms, 'residual.json'), join(sv, 'residual', `${packed.tic}.json`)); }
    if (existsSync(join(ms, 'lightcurve.csv.gz'))) { mkdirSync(join(dir, 'lc'), { recursive: true }); cpSync(join(ms, 'lightcurve.csv.gz'), join(dir, 'lc', 'lightcurve.csv.gz')); } }
  return kept;
}

/** What system.json keeps of a residual search `r` (residual.mjs's file); `label`: its mission's name. */
export function residualRecord(r, label, combined = false) {
  // (listed: read as a candidate, or above the search's threshold, with two transits or more in the data; a period the
  // data do not show twice, an alias, a period not stable beside a known planet and a single event stay in the table
  // of the strongest dips with what they were read as)
  const L = listedDips(r).listed.filter((p) => (p.flag === 'candidate' || p.flag === 'threshold') && p.transits >= 2), dip = (p) => ({ per: q(p.per, 7), depth_ppm: q(p.depth * 1e6, 4), dur_h: q(p.dur * 24, 3), snr: q(p.snr, 4), transits: p.transits, flag: p.flag || null, note: (p.flags || []).join('; ') || null });
  return { mission: label, ...(combined ? { combined: true } : {}), points: r.points, span_days: q(r.span, 6), white_ppm: q(r.white * 1e6, 4), floor_snr: q(r.floor_snr, 3), pmin: r.pmin, pmax: q(r.pmax, 5), trial_periods: r.trial_periods, subtracted: (r.masked || []).map((k) => k.name || `P ${k.period} d`),
    strongest: (r.peaks || []).slice(0, 5).map(dip), listed: L.map(dip), limits: r.limits || null };
}

/** The report's section on the residual searches: markdown lines. hasFigure(name): is that file in figures/? */
export function residualReport(R, hasFigure) {
  const L = [];
  L.push('', '## Search with the known planets subtracted', '', 'A dip listed here is a candidate to look at, never a detection: the search\'s threshold is SNR 7.1, and a dip is listed only when it is isolated and above the same search on the light curve upside down.', '');
  for (const r of R) { if (r.status) { L.push(`**${r.mission}:** ${r.status}.`, ''); continue; }
    L.push(`**${r.mission}:** ${r.subtracted.length ? r.subtracted.join(', ') + ' subtracted; ' : ''}${r.points.toLocaleString('en')} points over ${r.span_days} d, white noise ${r.white_ppm} ppm; periods ${r.pmin} to ${r.pmax} d; the periodogram's noise floor is SNR ${r.floor_snr}. ${r.listed.length ? `Listed: ${r.listed.map((d) => `${d.per} d (${d.depth_ppm} ppm, SNR ${d.snr}, ${d.transits} transits)`).join('; ')}.` : 'Nothing is listed.'}`, '');
    if (r.strongest.length) { L.push('| Strongest dips left | Depth (ppm) | Duration (h) | SNR | Transits | Read as |', '|---|---|---|---|---|---|'); for (const d of r.strongest) L.push(`| ${d.per} d | ${d.depth_ppm} | ${d.dur_h} | ${d.snr} | ${d.transits} | ${d.flag || ''}${d.note ? ` (${String(d.note).replace(/\|/g, '/')})` : ''} |`); L.push(''); }
    if (hasFigure(`residual_${r.combined ? 'combined' : r.mission.toLowerCase()}.svg`)) L.push(`![Periodogram, ${r.mission}](figures/residual_${r.combined ? 'combined' : r.mission.toLowerCase()}.svg)`, ''); }
  return L;
}
