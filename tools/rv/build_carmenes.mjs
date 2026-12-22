// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// CARMENES survey, first data release (Ribas et al. 2023, A&A 670, A139): the visible-channel velocities of 362 M
// dwarfs, 2016-2020, as a bundle kept with the site: public/rv/carmenes/. The archive at CAB (CSIC-INTA) sends no CORS
// header, so the page cannot ask it; the copy is how the page uses them.
//
//   1. the star list: VizieR J/A+A/670/A139/table1 (Karmn, Name, _RA, _DE) into data-src/carmenes/table1.tsv; one
//      file per star, http://carmenes.cab.inta-csic.es/gto/getDR1DataPublic.action?id=<Karmn>_SERVAL%2BRACOON.csv, into
//      data-src/carmenes/csv/<Karmn>.csv;
//   2. node tools/rv/build_carmenes.mjs; python3 -I tools/rv/gaia_pm.py data-src/carmenes/stars.csv
//      data-src/carmenes/gaia.csv; node tools/rv/build_carmenes.mjs again (Gaia positions and proper motions).
//
// What the files hold and what is done with them (Ribas et al. 2023, sect. 3; the archive's column notes):
//   BJD: barycentric, TDB (SERVAL): kept.
//   AVC, E_AVC: the SERVAL velocity corrected for the instrument drift and the star's secular acceleration, with the
//     nightly zero point of the whole survey taken out (its uncertainty added to the error). The recommended velocity,
//     used here. Rows without AVC (no drift measured) are left out.
//   FLAG: a bit field (32 S/N too low, 64 S/N too high, 128 twilight, 256 Moon too close, 512 LED on); flagged rows are
//     left out and their times kept as rejected, so another archive's copy of the exposure does not come back.
//   One zero point per star: no instrument changes in DR1 (the NZPs absorb the drifts).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBundle, withGaia } from './bundle.mjs';
import { parseCSV } from '../../src/core/rvsources.js';

const SRC = fileURLToPath(new URL('../../data-src/carmenes/', import.meta.url));
export const REFERENCE = 'Ribas, I., Reiners, A., Zechmeister, M., et al. 2023, A&A, 670, A139', BIBCODE = '2023A&A...670A.139R', DOI = '10.1051/0004-6361/202244879';
export const CREDIT = 'Based on data from the CARMENES data archive at CAB (CSIC-INTA). The CARMENES archive is part of the Spanish Virtual Observatory project (http://svo.cab.inta-csic.es), funded by MCIN/AEI/10.13039/501100011033 through grant PID2023-146210NB-I00.';
const FLAGS = { 32: 'S/N too low', 64: 'S/N too high', 128: 'twilight', 256: 'Moon too close', 512: 'LED on' };

/** One star's DR1 file -> { t, v, e, rejectedT, blank, flagged: { reason: n } }. */
export function parseDR1(text) {
  const { columns, rows } = parseCSV(text), c = (n) => columns.indexOf(n);
  for (const n of ['BJD', 'AVC', 'E_AVC', 'FLAG']) if (c(n) < 0) throw new Error(`no ${n} column`);
  const t = [], v = [], e = [], rejectedT = [], flagged = {}; let blank = 0;
  for (const r of rows) {
    const bjd = Number(r[c('BJD')]), avc = r[c('AVC')], err = Number(r[c('E_AVC')]), flag = Number(r[c('FLAG')] || 0);
    if (!Number.isFinite(bjd)) continue;
    if (avc === undefined || avc.trim() === '' || !Number.isFinite(Number(avc)) || !(err > 0)) { blank++; continue; }
    if (flag) {
      rejectedT.push(bjd);
      for (const [bit, why] of Object.entries(FLAGS)) if (flag & Number(bit)) flagged[why] = (flagged[why] || 0) + 1;
      continue;
    }
    t.push(bjd); v.push(Number(avc)); e.push(err);
  }
  return { t, v, e, rejectedT, blank, flagged };
}

export function build({ quiet = false } = {}) {
  const lines = readFileSync(join(SRC, 'table1.tsv'), 'utf8').split(/\r?\n/).filter((l) => /^\d/.test(l)), stars = [], skipped = [];
  const files = new Set(existsSync(join(SRC, 'csv')) ? readdirSync(join(SRC, 'csv')) : []);
  for (const l of lines) {
    const [ra, dec, karmn, name] = l.split('\t').map((x) => x.trim());   // -out=Karmn,Name with _RA,_DE first
    if (!files.has(`${karmn}.csv`)) { skipped.push(`${karmn}: no file`); continue; }
    const d = parseDR1(readFileSync(join(SRC, 'csv', `${karmn}.csv`), 'utf8'));
    if (!d.t.length) { skipped.push(`${karmn}: no unflagged velocity`); continue; }
    const notes = ['times BJD_TDB as published; velocities AVC: drift, secular acceleration and the nightly zero point already taken out'];
    if (d.blank) notes.push(`${d.blank} row${d.blank > 1 ? 's' : ''} without AVC (no drift measured) left out`);
    const nf = Object.values(d.flagged).length ? d.rejectedT.length : 0;
    if (nf) notes.push(`${nf} flagged point${nf > 1 ? 's' : ''} left out (${Object.entries(d.flagged).map(([k, n]) => `${k} ${n}`).join(', ')})`);
    stars.push({ name: name || karmn, karmn, ra: Number(ra), dec: Number(dec), sets: [{ name: 'CARMENES VIS', instrument: 'CARMENES-VIS', family: 'CARMENES-VIS', reference: REFERENCE, bibcode: BIBCODE, doi: DOI, notes, t: d.t, v: d.v, e: d.e, rejectedT: d.rejectedT }] });
  }
  const nPm = withGaia(stars, SRC);
  const out = writeBundle('carmenes', stars, { about: { title: 'CARMENES survey data release 1 (visible channel)', url: 'http://carmenes.cab.inta-csic.es/gto/jsp/dr1Public.jsp', reference: REFERENCE, doi: DOI, credit: CREDIT, stars: lines.length, skipped: skipped.length } });
  if (!quiet) { console.log(`carmenes: ${out.stars} stars (${nPm} with Gaia DR3 proper motions), ${out.sets} sets, ${out.points} velocities, ${out.shards} shards, ${(out.bytes / 1e6).toFixed(2)} MB`); for (const s of skipped) console.log('  skipped ' + s); }
  return { ...out, skipped };
}

if (import.meta.url === `file://${process.argv[1]}`) build();
