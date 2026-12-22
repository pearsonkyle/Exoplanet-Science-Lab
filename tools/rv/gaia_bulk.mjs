// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Gaia DR4 epoch radial velocities from the bulk-download repository instead of DataLink (tools/rv/build_gaia.mjs).
//
// DataLink (gea.esac.esa.int/data-server) answered every request with 503 from 2026-12-06 on, while the bulk files
// stayed up. The epoch velocities are not in any TAP table, so an asynchronous TAP job cannot reach them either. The bulk
// repository has the whole table rvs_epoch_parameters_single (323 GB, 2160 VOParquet files, one row group each, sorted
// by source_id), split by sky region: a region is a HEALPix cell, named by its base pixel (hex 0-B) and then one digit
// 0-3 per level, and a source_id carries its level-12 nested HEALPix index (source_id >> 35). The files are read
// in place over HTTP range requests (hyparquet): the footer, the source_id column, then only the pages of the five
// needed columns that hold our rows (the page index), a few MB per file instead of the whole file.
//
// Writes CSV with DataLink's column names, so build_gaia.mjs's parseEpochs reads both alike.
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects, parquetRead } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

export const BULK = 'https://gaia-dr4.eu-1.cdn77-storage.com/Gaia/gdr4/Spectroscopy/RvsEpochParametersSingle/';
export const BULK_COLUMNS = ['source_id', 'transit_id', 'obs_time_rv', 'radial_velocity', 'radial_velocity_error', 'raw_radial_velocity_error', 'rv_invalid_reason', 'grvs_mag', 'rv_systematic_corr'];

export { regionPath } from '../../src/core/rotation.js';   // the same region scheme as the epoch photometry
import { regionPath } from '../../src/core/rotation.js';

/** The repository's file list (_data_file_sizes.txt) -> Map region -> [{ path, bytes }]. */
export function readFileList(text) {
  const regions = new Map();
  for (const line of text.trim().split('\n')) {
    const [p, b] = line.split('\t'), m = p && p.match(/region=([0-9A-F]+)\//);
    if (!m) continue;
    if (!regions.has(m[1])) regions.set(m[1], []);
    regions.get(m[1]).push({ path: p.replace(/^\.\//, ''), bytes: Number(b) });
  }
  return regions;
}

/** The region of a source: the one region whose name begins its path (regions do not nest). */
export function regionOf(regions, sourceId) {
  const p = regionPath(sourceId);
  for (let n = 1; n <= p.length; n++) if (regions.has(p.slice(0, n))) return p.slice(0, n);
  return null;
}

const csvCell = (v) => (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? '' : typeof v === 'bigint' ? v.toString() : String(v));

/**
 * The epochs of the given sources in one bulk file: CSV text (BULK_COLUMNS) and the ids found. `want` is a Set of
 * source_id strings. stats.bytes counts the bytes fetched.
 */
export async function epochsFromFile(file, want, stats = { bytes: 0 }) {
  const f0 = globalThis.fetch;
  const counted = async (u, o) => { const r = await f0(u, o); const cr = r.headers.get('content-range'), m = cr && cr.match(/bytes (\d+)-(\d+)/); if (m) stats.bytes += Number(m[2]) - Number(m[1]) + 1; return r; };
  const buf = await asyncBufferFromUrl({ url: BULK + file.path, byteLength: file.bytes, fetch: counted });
  const metadata = await parquetMetadataAsync(buf);
  let ids = null;
  await parquetRead({ file: buf, metadata, columns: ['source_id'], compressors, onComplete: (rows) => { ids = rows.map((r) => r[0].toString()); } });
  // rows of each wanted source (contiguous: the file is sorted by source_id)
  const ranges = [];
  for (let i = 0; i < ids.length; i++) {
    if (!want.has(ids[i])) continue;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === i) last[1] = i + 1; else ranges.push([i, i + 1]);
  }
  const rows = [], found = new Set();
  for (const [rowStart, rowEnd] of ranges) {
    const got = await parquetReadObjects({ file: buf, metadata, columns: BULK_COLUMNS, rowStart, rowEnd, useOffsetIndex: true, compressors });
    for (const r of got) { found.add(r.source_id.toString()); rows.push(BULK_COLUMNS.map((c) => csvCell(r[c])).join(',')); }
  }
  return { csv: BULK_COLUMNS.join(',') + '\n' + rows.join('\n') + (rows.length ? '\n' : ''), found, rows: rows.length, fileRows: ids.length };
}
