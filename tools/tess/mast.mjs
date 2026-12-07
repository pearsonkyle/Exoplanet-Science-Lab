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
export { tessFileClass, lcRank } from '../../src/core/searchapi.js';
import { tessFileClass, lcRank } from '../../src/core/searchapi.js';
/** MAST's light curves of a TIC id: one per sector, SPOC 2 min > SPOC 20 s > TESS-SPOC > QLP. [{ sector, author, cadence, name, uri, bytes }] */
export async function hostLightCurves(tic) {
  const obs = await mastInvoke('Mast.Caom.Filtered', { columns: 'obsid,obs_id,provenance_name,sequence_number', filters: [
    { paramName: 'target_name', values: [String(tic)] }, { paramName: 'obs_collection', values: ['TESS', 'HLSP'] }, { paramName: 'provenance_name', values: ['SPOC', 'TESS-SPOC', 'QLP'] }, { paramName: 'dataproduct_type', values: ['timeseries'] }] });
  const single = obs.filter((o) => !/-s\d{4}-s\d{4}-/.test(o.obs_id));
  const prods = single.length ? await mastInvoke('Mast.Caom.Products', { obsid: single.map((o) => o.obsid).join(',') }) : [];
  const by = new Map();
  for (const d of prods) { const k = tessFileClass(d.productFilename); if (!k || k.kind !== 'lc') continue; const p = { ...k, name: d.productFilename, uri: d.dataURI, bytes: Number(d.size) }; const cur = by.get(k.sector); if (!cur || lcRank(p) < lcRank(cur)) by.set(k.sector, p); }
  return [...by.values()].sort((a, b) => a.sector - b.sector);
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
