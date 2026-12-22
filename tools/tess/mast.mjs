// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// MAST's portal API from Node (the ESL TESS timing survey, tools/tess/). The browser cannot call it (no CORS header;
// src/photometry/mast.js uses the AWS bucket instead); scripts can, and one Mast.Caom.Filtered request answers for
// hundreds of TIC ids at once, where the bucket needs three listings per sector per star.
export const MAST_API = 'https://mast.stsci.edu/api/v0/invoke';
const UA = { 'User-Agent': 'esl-tess (Exoplanet Science Lab)', 'Content-Type': 'application/x-www-form-urlencoded' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One MAST API request (all pages). Returns the rows. */
export async function mastInvoke(service, params, { pagesize = 50000, tries = 5 } = {}) {
  const out = [];
  for (let page = 1; ; page++) {
    let j = null, last = null;
    for (let k = 0; k < tries && !j; k++) {
      try {
        const r = await fetch(MAST_API, { method: 'POST', headers: UA, signal: AbortSignal.timeout(300e3), body: 'request=' + encodeURIComponent(JSON.stringify({ service, format: 'json', pagesize, page, params })) });
        const x = await r.json(); if (r.ok && x.status === 'COMPLETE') j = x; else last = new Error(`HTTP ${r.status} ${x.status} ${x.msg || ''}`);
      } catch (e) { last = e; }
      if (!j) await sleep(3000 * (k + 1));
    }
    if (!j) throw new Error(`${service}: ${last && last.message}`);
    out.push(...(j.data || []));
    const total = j.paging ? j.paging.rowsTotal : out.length;
    if (out.length >= total || !(j.data || []).length) break;
  }
  return out;
}

// the file classes and the preference are the core's (src/core/searchapi.js), shared with the MCP server and Python
import { tessFileClass, lcRank, singleSector } from '../../src/core/searchapi.js';
import { classifyKey, keplerQuarter } from '../../src/photometry/mast.js';
export { tessFileClass, lcRank };
/** MAST's light curves of a TIC id: one per sector, SPOC 2 min > SPOC 20 s > TESS-SPOC > QLP. [{ sector, author, cadence, name, uri, bytes }] */
export async function hostLightCurves(tic) {
  const obs = await mastInvoke('Mast.Caom.Filtered', { columns: 'obsid,obs_id,provenance_name,sequence_number', filters: [
    { paramName: 'target_name', values: [String(tic)] }, { paramName: 'obs_collection', values: ['TESS', 'HLSP'] }, { paramName: 'provenance_name', values: ['SPOC', 'TESS-SPOC', 'QLP'] }, { paramName: 'dataproduct_type', values: ['timeseries'] }] });
  const single = singleSector(obs);
  const prods = single.length ? await mastInvoke('Mast.Caom.Products', { obsid: single.map((o) => o.obsid).join(',') }) : [];
  const by = new Map();
  for (const d of prods) { const k = tessFileClass(d.productFilename); if (!k || k.kind !== 'lc') continue; const p = { ...k, name: d.productFilename, uri: d.dataURI, bytes: Number(d.size) }; const cur = by.get(k.sector); if (!cur || lcRank(p) < lcRank(cur)) by.set(k.sector, p); }
  return [...by.values()].sort((a, b) => a.sector - b.sector);
}
/**
 * MAST's Kepler or K2 light curves of the star at a position (the archive's PDCSAP files; the star is found by
 * position, since the catalogue carries no KIC or EPIC id for most hosts): the target nearest to (ra, dec) within
 * `radius` arcsec, one product per quarter or campaign: short cadence (1 min; a Kepler quarter has three monthly
 * files) where it exists, else long (30 min). mission: 'kepler' | 'k2'.
 * Returns [{ mission: 'Kepler' | 'K2', target ('kplr…' / 'ktwo…'), sector (the quarter or campaign), author, cadence [s],
 * name, uri, bytes }] in time order; empty when the star was not observed.
 */
/** A TIC star's position at epoch 2000 (TIC v8's ra, dec; RA_orig is Gaia's) and its KIC number, or null. */
export async function ticPosition(tic) {
  if (!tic) return null;
  const r = (await mastInvoke('Mast.Catalogs.Filtered.Tic', { columns: 'ID,ra,dec,KIC', filters: [{ paramName: 'ID', values: [String(tic)] }] }))[0];
  return r && Number.isFinite(r.ra) && Number.isFinite(r.dec) ? { ra: r.ra, dec: r.dec, kic: r.KIC || null } : null;
}

export async function missionLightCurves(mission, { ra, dec, radius = 6, kic = null } = {}) {
  const coll = mission === 'k2' ? 'K2' : 'Kepler', r = radius / 3600, cd = Math.cos((dec * Math.PI) / 180);
  if (!(Number.isFinite(ra) && Number.isFinite(dec))) return [];
  const obs = await mastInvoke('Mast.Caom.Filtered', { columns: 'obsid,obs_id,target_name,s_ra,s_dec,t_exptime', filters: [
    { paramName: 'obs_collection', values: [coll] }, { paramName: 'dataproduct_type', values: ['timeseries'] }, { paramName: 'provenance_name', values: [coll] },
    { paramName: 's_ra', values: [{ min: ra - r / cd, max: ra + r / cd }] }, { paramName: 's_dec', values: [{ min: dec - r, max: dec + r }] }] });
  if (!obs.length) return [];
  // the KIC's own target where the search holds it (a close neighbour can sit nearer the position), else the nearest
  const kicName = kic ? `kplr${String(kic).padStart(9, '0')}` : null;
  const sep = (o) => Math.hypot((o.s_ra - ra) * cd, o.s_dec - dec), target = kicName && obs.some((o) => o.target_name === kicName) ? kicName : obs.reduce((a, b) => (sep(b) < sep(a) ? b : a)).target_name, mine = obs.filter((o) => o.target_name === target);
  const prods = await mastInvoke('Mast.Caom.Products', { obsid: mine.map((o) => o.obsid).join(',') }), by = new Map(), seen = new Set();
  for (const d of prods) { const k = classifyKey(d.productFilename); if (!k || k.kind !== 'lc' || seen.has(d.productFilename)) continue; seen.add(d.productFilename);
    const group = k.mission === 'Kepler' ? keplerQuarter(k.quarterDate) : k.campaign, p = { mission: k.mission, target, sector: group, author: k.author, cadence: Math.round(k.exptime), name: d.productFilename, uri: d.dataURI, bytes: Number(d.size) };
    if (!by.has(group)) by.set(group, []); by.get(group).push(p); }
  const out = []; for (const list of by.values()) { const c = Math.min(...list.map((p) => p.cadence)); out.push(...list.filter((p) => p.cadence === c)); }
  return out.sort((a, b) => a.sector - b.sector || a.name.localeCompare(b.name));
}
/** One light curve's bytes (four tries; the size checked). */
export async function downloadLightCurve(p, { headers = { 'User-Agent': 'esl-tess (Exoplanet Science Lab)' } } = {}) {
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(`https://mast.stsci.edu/api/v0.1/Download/file?uri=${encodeURIComponent(p.uri)}`, { headers, signal: AbortSignal.timeout(300e3) });
      if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length === p.bytes || !p.bytes) return b; }
    } catch { /* retry */ }
    await new Promise((res) => setTimeout(res, 3000 * (k + 1)));
  }
  throw new Error(`could not download ${p.name}`);
}
