// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// TESS Objects of Interest for the ESL TESS timing survey (tools/tess/tess_times.mjs --toi).
//
// ExoFOP's TOI table (https://exofop.ipac.caltech.edu/tess/download_toi.php?sort=toi&output=csv, cached as
// data-src/tess/toi/toi.csv) lists every TOI with its ephemeris (Epoch (BJD) is BJD_TDB), duration and depth, and
// the host's TIC parameters. Kept: the open candidates (TFOPWG disposition PC, APC or none) with a period, an epoch and
// a duration. Left out: KP and CP (confirmed: in the NASA archive under their published names, measured as such), FP
// and FA (false positives and alarms), single transits (no period), and a candidate whose period is within 0.5% of a
// confirmed planet of the same TIC (the same planet, not yet marked). A candidate around a host of the archive joins
// that host, so the confirmed planets' transits are masked when it is flattened, and the other way round.
import { parseCSV } from '../../src/core/rvsources.js';
import { fillGeometry } from '../../src/core/tesstimes.js';

export const TOI_URL = 'https://exofop.ipac.caltech.edu/tess/download_toi.php?sort=toi&output=csv';
export const OPEN = new Set(['PC', 'APC', '']);

/** TOI number "1234.01" -> the planet's name "TOI-1234.01" and its host "TOI-1234". */
export const toiName = (toi) => { const s = String(toi).trim(); return { name: `TOI-${s}`, host: `TOI-${s.split('.')[0]}` }; };

/**
 * The open candidates of the TOI table: [{ name, host, tic, disposition, per, tmid, ephErr, t14, depth, star }],
 * and what was left out, by reason. `confirmed`: Map tic -> [periods] of the archive's planets (for the period match).
 */
export function toiCandidates(text, confirmed = new Map()) {
  const { columns, rows } = parseCSV(text), c = (n) => { const i = columns.indexOf(n); if (i < 0) throw new Error(`the TOI table has no column "${n}"`); return i; };
  const num = (r, n) => { const x = Number(r[c(n)]); return r[c(n)] !== '' && Number.isFinite(x) ? x : null; };
  const out = [], left = { confirmed: 0, false_positive: 0, no_ephemeris: 0, same_as_confirmed: 0 };
  for (const r of rows) {
    const disp = (r[c('TFOPWG Disposition')] || '').trim();
    if (disp === 'KP' || disp === 'CP') { left.confirmed++; continue; }
    if (!OPEN.has(disp)) { left.false_positive++; continue; }
    const per = num(r, 'Period (days)'), tmid = num(r, 'Epoch (BJD)'), dur = num(r, 'Duration (hours)');
    if (!(per > 0 && tmid > 2450000 && dur > 0)) { left.no_ephemeris++; continue; }
    const tic = String(r[c('TIC ID')]).trim();
    if ((confirmed.get(tic) || []).some((p) => Math.abs(p / per - 1) < 0.005)) { left.same_as_confirmed++; continue; }
    const { name, host } = toiName(r[c('TOI')]), dep = num(r, 'Depth (ppm)');
    out.push({
      name, host, tic, disposition: disp || null, per, tmid, t14: dur / 24, depth: dep > 0 ? dep / 1e6 : null,
      ephErr: { per: num(r, 'Period (days) err') || 0, tmid: num(r, 'Epoch (BJD) err') || 0 },
      star: { teff: num(r, 'Stellar Eff Temp (K)'), logg: num(r, 'Stellar log(g) (cm/s^2)'), feh: num(r, 'Stellar Metallicity'), mass: num(r, 'Stellar Mass (M_Sun)'), rad: num(r, 'Stellar Radius (R_Sun)') },
    });
  }
  return { candidates: out, left };
}

/**
 * Put the candidates on the pipeline's hosts (Map host -> { host, tic, teff, logg, feh, mass, rad, planets }): on the
 * archive's host of the same TIC when there is one, else on a new host named after the TOI. Returns the hosts that got
 * a candidate. The planets get the geometry the pipeline needs (fillGeometry: Rp/R★ from the depth, a/R★ from Kepler's
 * law or the duration) and candidate: true.
 */
export function addCandidates(byHost, candidates) {
  const byTic = new Map([...byHost.values()].filter((h) => h.tic).map((h) => [h.tic, h])), touched = new Set();
  for (const k of candidates) {
    let h = byTic.get(k.tic);
    if (!h) { h = { host: k.host, tic: k.tic, ...k.star, planets: [] }; byHost.set(k.host, h); byTic.set(k.tic, h); }
    const g = fillGeometry({ per: k.per, t14: k.t14, depth: k.depth }, { mass: h.mass, rad: h.rad });
    h.planets.push({ name: k.name, per: k.per, tmid: k.tmid, ephErr: k.ephErr, t14: k.t14, rprs: g.rprs, ars: g.ars, inc: g.inc, derived: g.derived, ecc: 0, omega: 90, candidate: true, disposition: k.disposition });
    touched.add(h.host);
  }
  return touched;
}
