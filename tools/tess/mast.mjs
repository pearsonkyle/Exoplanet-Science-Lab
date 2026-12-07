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

/** The TESS light-curve products we use, by file name: { author, kind: 'lc' | 'tp' | 'dv' | 'txt', cadence: seconds, sector } or null. */
export function tessFileClass(name) {
  let m;
  if ((m = name.match(/^tess\d+-s(\d{4})-\d{16}-\d{4}-(s|a_fast)[_-](lc|tp)\.fits$/))) return { author: 'SPOC', kind: m[3], cadence: m[2] === 'a_fast' ? 20 : 120, sector: +m[1] };
  if ((m = name.match(/^tess\d+-s(\d{4})-s(\d{4})-\d{16}-.*_dv[tmrs]\.(fits|pdf|xml)$/))) return { author: 'SPOC', kind: 'dv', cadence: 120, sector: +m[1] };
  if ((m = name.match(/^hlsp_tess-spoc_tess_phot_\d{16}-s(\d{4})_tess_v\d+_(lc|tp)\.fits$/))) { const s = +m[1]; return { author: 'TESS-SPOC', kind: m[2], cadence: s <= 26 ? 1800 : s <= 55 ? 600 : 200, sector: s }; }
  if ((m = name.match(/^hlsp_qlp_tess_ffi_s(\d{4})-\d{16}_tess_v\d+_llc\.(fits|txt)$/))) { const s = +m[1]; return { author: 'QLP', kind: m[2] === 'fits' ? 'lc' : 'txt', cadence: s <= 26 ? 1800 : s <= 55 ? 600 : 200, sector: s }; }
  return null;
}

// ---- a host's TESS light curves, one per sector (the ranking of tools/tess/tess_times.mjs) ----
export const lcRank = (p) => (p.author === 'SPOC' && p.cadence === 120 ? 0 : p.author === 'SPOC' ? 1 : p.author === 'TESS-SPOC' ? 2 : 3);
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
