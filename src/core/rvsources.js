// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Radial velocities from public archives: which catalogues hold RV time series that a browser can fetch, how to ask
// them, and how to read what they return. Pure: no DOM, no fetch. The caller passes a `fetchText(url)` function, so the
// same code runs in a page, in Node (tests read saved responses from test/data/rv/) and in a worker.
//
// What a browser can reach (checked 2026-11-16 with curl, Origin header set; see the report in test/rvsources.test.mjs):
//   VizieR ASU (viz-bin/asu-tsv) on the CfA and IDIA mirrors answers with Access-Control-Allow-Origin: *. The CDS
//   main site returned 404 for viz-bin that day and TAPVizieR timed out; both stay in the mirror list as fallbacks.
//   NASA Exoplanet Archive TAP sends no Access-Control-Allow-Origin header and has no RV time-series table.
//   DACE's API host (dace-api.unige.ch) did not resolve; its public RVs are served to its Python client.
//   ESO's catalogue TAP (archive.eso.org/tap_cat, checked 2026-12-06) answers with Access-Control-Allow-Origin: * and
//   holds the HARPS pipeline velocities (safcat.HARPS_RVCAT_V1, Barbieri 2023).
//   The SOPHIE/ELODIE archive (atlas.obs-hp.fr) answered 403 on 2026-12-06 with OHP's notice that it is closed for
//   security repairs until a new archive opens in early 2027.
//
// Two kinds of source. A VizieR catalogue has a star list carrying positions and a table of velocities: a search is
// two requests, the star list by position (cone of a few arcsec around the host), then the velocities by the
// catalogue's own star name. A TAP catalogue (ESO) carries positions on every row: one ADQL cone query. Each
// instrument era with its own zero point (CCD and fibre upgrades, template masks, modes) becomes its own set.
//
// Calibrations applied here, so that what is loaded can be fitted as it is (each is said in the set's notes):
//   - times to BJD_TDB where the source's scale is known to differ (ESO's HARPS pipeline: BJD_UTC, +67-69 s);
//   - km/s to m/s; errors from the pipeline's photon and drift noise;
//   - one set per zero point: instrument eras, the pipeline's template mask and mode;
//   - points the pipeline itself marks as failed, sentinel values and gross outliers left out and counted;
//   - the same exposure from several archives kept once (src/core/rvunique.js): every set has a `family` (the
//     instrument) and a `rank` (whose reduction keeps an exposure when two archives hold it).

import { tdbMinusUtc } from './timescale.js';
import { utcToBjdTdb } from './fits.js';
import { markRepeats, keepUnmarked } from './rvunique.js';
import { vizierError } from './starcat.js';

export const VIZIER_MIRRORS = ['https://vizier.cfa.harvard.edu', 'https://vizier.idia.ac.za', 'https://vizier.cds.unistra.fr'];

/**
 * The catalogues searched. `kind`: 'vizier' (default) or 'tap'. `split` cuts a set at the dates of instrument changes
 * that shift the zero point ({ at: [BJD...], names: [...] }); `group` splits by a column (the Lick dewar), `groups`
 * names each value of it ({ value: { name, instrument } }, for catalogues mixing instruments). `family`: the instrument
 * whose exposures two sources may share; `rank`: whose reduction keeps a shared exposure (lower wins).
 * `sameAs`: a source publishing the same observations (kept for the API; repeated exposures are found by time).
 */
export const HIRES_CCD = { at: [2453225], names: ['HIRES pre-2004', 'HIRES post-2004'], why: 'the HIRES CCD was replaced in August 2004' };
// The HARPS fibre upgrade (end of May 2015): RVBank 2024's per-era zero-point constants (DRVmlc − NZPmlc − DRVmlcnzp,
// constant to 0.003 m/s within an era) change between BJD 2457162.92 and 2457163.70, so the eras split there. ESO's
// pipeline velocities of the commissioning nights after it (2457163-2457173, some still with DRS 3.5) fall in the
// post era and, being of another pipeline version, in a set of their own.
export const HARPS_FIBRE = { at: [2457163.3], names: ['HARPS pre-2015', 'HARPS post-2015'], why: 'the HARPS fibres were replaced in May 2015' };
/**
 * Times of the California Planet Search pipeline (Keck/HIRES and Lick: Butler et al. 2017, Tal-Or et al. 2019,
 * Fischer et al. 2014, the California Legacy Survey) to BJD_TDB. Measured against each other exposure by exposure
 * (41,968 HIRES exposures in both Butler 2017 and the CLS; test/rvsources.test.mjs keeps the 51 Peg part):
 *   - the CLS gives BJD in UTC: Butler's geocentric times below, converted as JD_UTC to BJD_TDB, land a median 66.4 s
 *     (5-95%: 64.3-68.3 s) after the CLS time of the same exposure, which is TDB − UTC of those years;
 *   - Butler 2017 (and Tal-Or 2019, which keeps its times) agree with the CLS to the second until 2008, but on the
 *     nights JD 2454701-2454704 and on every night from JD 2454818 (2008 December 17) on they are geocentric JD_UTC:
 *     they wander ±8 min from the CLS over the year, the barycentric light time.
 * `cpsBjdUtc`: BJD_UTC -> BJD_TDB. `butlerTime`: the geocentric nights through utcToBjdTdb (needs the star's position).
 */
export const BUTLER_GEOCENTRIC = [[2454701, 2454705], [2454818, Infinity]];
export const cpsBjdUtc = (t) => t + tdbMinusUtc(t);
export function butlerTime(t, ra, dec) {
  const geo = BUTLER_GEOCENTRIC.some(([a, b]) => t >= a && t < b);
  if (!geo) return cpsBjdUtc(t);
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) throw new Error('the star’s position is needed to put Butler et al. (2017) times after 2008 on BJD_TDB');
  return utcToBjdTdb(t, ra, dec);
}
// without a position (a parser called on its own) the geocentric nights get TDB − UTC only, and the notes say so
export const TIME_FIX = { 'bjd-utc': (t) => cpsBjdUtc(t), 'cps-bjd-utc': (t) => cpsBjdUtc(t), 'butler-2017': (t, ra, dec) => (Number.isFinite(ra) && Number.isFinite(dec) ? butlerTime(t, ra, dec) : cpsBjdUtc(t)) };
const TIME_FIX_NOTE = {
  'bjd-utc': 'times published as BJD_UTC converted to BJD_TDB (+64-69 s)',
  'cps-bjd-utc': 'California Planet Search times (BJD_UTC) converted to BJD_TDB (+55-69 s)',
  'butler-2017': 'Butler et al. 2017 times converted to BJD_TDB: BJD_UTC until 2008 (+65 s), geocentric JD_UTC on the nights JD 2454701-2454704 and from 2008 December 17 (the barycentric light time, up to ±8.3 min, added)',
};

export const RV_SOURCES = [
  {
    id: 'hires-talor2019', short: 'Tal-Or 2019', label: 'Keck/HIRES, corrected (Tal-Or et al. 2019)', instrument: 'HIRES', family: 'HIRES', rank: 1, catalog: 'J/MNRAS/484/L8',
    list: 'J/MNRAS/484/L8/stars', data: 'J/MNRAS/484/L8/table1', name: 'Name', time: 'BJD', rv: 'RVcor', err: 'e_RVcor',
    timeFix: 'butler-2017', timeStandard: 'BJD_TDB (Butler et al. 2017 times corrected: see butlerTime)', bibcode: '2019MNRAS.484L...8T', doi: '10.1093/mnrasl/sly227', reference: 'Tal-Or, L. et al. 2019, MNRAS, 484, L8',
    split: HIRES_CCD, sameAs: 'hires-butler2017',
    about: 'The velocities of Butler et al. (2017) with small nightly zero-point offsets and a long-term drift removed.',
  },
  {
    id: 'hires-cls2021', short: 'CLS', label: 'Keck/HIRES, APF and Lick (California Legacy Survey, Rosenthal et al. 2021)', instrument: 'HIRES', family: 'HIRES', rank: 2, catalog: 'J/ApJS/255/8',
    list: 'J/ApJS/255/8/table2', data: 'J/ApJS/255/8/table6', name: 'CPS', time: 'BJD', rv: 'RVel', err: 'e_RVel', group: 'Inst',
    groups: { k: { name: 'HIRES pre-2004', instrument: 'HIRES' }, j: { name: 'HIRES post-2004', instrument: 'HIRES' }, apf: { name: 'APF', instrument: 'APF' }, lick: { name: 'Lick (CLS)', instrument: 'Lick' } },
    timeFix: 'cps-bjd-utc', timeStandard: 'BJD_TDB (published BJD_UTC + TDB − UTC)', bibcode: '2021ApJS..255....8R', doi: '10.3847/1538-4365/abe23c', reference: 'Rosenthal, L. J. et al. 2021, ApJS, 255, 8',
    groupNote: { lick: 'Lick velocities of the California Legacy Survey carry no dewar: those not already in Fischer et al. (2014), which splits them by dewar, form one set whose zero point may change with the dewar' },
    about: 'Every velocity of the 719 stars of the California Legacy Survey, 1988-2020: HIRES before and after its 2004 CCD, the Automated Planet Finder, and Lick.',
  },
  {
    id: 'hires-butler2017', short: 'Butler 2017', label: 'Keck/HIRES (Butler et al. 2017)', instrument: 'HIRES', family: 'HIRES', rank: 3, catalog: 'J/AJ/153/208',
    list: 'J/AJ/153/208/targets', data: 'J/AJ/153/208/table1', name: 'Name', time: 'BJD', rv: 'RV', err: 'e_RV',
    timeFix: 'butler-2017', timeStandard: 'BJD_TDB (published times corrected: see butlerTime)', bibcode: '2017AJ....153..208B', doi: '10.3847/1538-3881/aa66ca', reference: 'Butler, R. P. et al. 2017, AJ, 153, 208',
    split: HIRES_CCD, sameAs: 'hires-talor2019',
    about: 'The LCES HIRES/Keck survey, 1996-2014, as published.',
  },
  {
    id: 'harps-rvbank2024', short: 'RVBank 2024', label: 'ESO/HARPS (RVBank 2024, Perdelwitz et al. 2024)', instrument: 'HARPS', family: 'HARPS', rank: 1, catalog: 'J/A+A/683/A125',
    // the star list (table1) has 3,612 of the 5,239 stars: the others are found by a box on the velocity table's own positions
    list: 'J/A+A/683/A125/table1', listBox: { table: 'J/A+A/683/A125/table4', ra: 'RAJ2000', dec: 'DEJ2000' }, data: 'J/A+A/683/A125/table4', name: 'Target', time: 'BJD', rv: 'DRVmlcnzp', err: 'e_DRVmlcnzp', flag: 'Flag',
    // its BJD is the pipeline's BJD_UTC: 0.7 s from ESO's drs_bjd and 67.19 s before the 2020 release's (TDB) for the
    // same 91 exposures of 51 Peg in 2013, where TDB − UTC = 67.18 s (test/rvsources.test.mjs)
    timeFix: 'bjd-utc', timeStandard: 'BJD_TDB (published BJD_UTC + TDB − UTC)', bibcode: '2024A&A...683A.125P', doi: '10.1051/0004-6361/202348263', reference: 'Perdelwitz, V. et al. 2024, A&A, 683, A125',
    split: HARPS_FIBRE,
    about: 'The HARPS RVBank extended to January 2022: 252,615 SERVAL velocities of 5,239 stars, corrected for the nightly zero point (RV_mlc_nzp); each fibre era re-zeroed on its own. Points with a quality flag are left out.',
  },
  {
    id: 'harps-rvbank', short: 'RVBank 2020', label: 'ESO/HARPS (RVBank, Trifonov et al. 2020)', instrument: 'HARPS', family: 'HARPS', rank: 2, catalog: 'J/A+A/636/A74',
    list: 'J/A+A/636/A74/list', data: 'J/A+A/636/A74/rvbank', name: 'Name', time: 'BJD', rv: 'DRVmlcnzp', err: 'e_DRVmlcnzp', flag: 'Flag',
    timeStandard: 'BJD_TDB (SERVAL)', bibcode: '2020A&A...636A..74T', doi: '10.1051/0004-6361/201936686', reference: 'Trifonov, T. et al. 2020, A&A, 636, A74',
    split: HARPS_FIBRE,
    about: 'Every public HARPS spectrum to 2018 re-reduced with SERVAL, corrected for the nightly zero point (RV_mlc_nzp). Points with a SERVAL flag are left out.',
  },
  {
    id: 'harps-eso-rvcat', short: 'ESO', kind: 'tap', label: 'ESO/HARPS pipeline (ESO HARPS RV Catalogue, Barbieri 2023)', instrument: 'HARPS', family: 'HARPS', rank: 3,
    catalog: 'ESO safcat.HARPS_RVCAT_V1', tap: 'https://archive.eso.org/tap_cat', table: 'safcat.HARPS_RVCAT_V1', data: 'safcat.HARPS_RVCAT_V1', rv: 'drs_ccf_rvc',
    timeStandard: 'BJD_TDB (the pipeline’s BJD_UTC + TDB − UTC)', bibcode: '2023arXiv231206586B', doi: '10.18727/archive/33', reference: 'Barbieri, M. 2023, ESO/HARPS Radial Velocities Catalog, arXiv:2312.06586',
    split: HARPS_FIBRE,
    about: 'The HARPS pipeline (DRS) velocities of 289,843 public spectra of 6,488 stars, 2003-2023, as ESO archives them: drift-corrected CCF velocities, one set per fibre era, template mask and mode.',
  },
  {
    id: 'lick-fischer2014', short: 'Fischer 2014', label: 'Lick/Hamilton (Fischer et al. 2014)', instrument: 'Lick', family: 'Lick', rank: 1, catalog: 'J/ApJS/210/5',
    list: 'J/ApJS/210/5/table1', data: 'J/ApJS/210/5/table2', name: 'Name', time: 'JD', timeOffset: 2400000, rv: 'RVel', err: 'e_RVel', group: 'CCD',
    // the column is called JD, but its times equal the California Legacy Survey's BJD (BJD_UTC) of the same exposures
    // to 0.4 s (51 Peg, 340 exposures; test/rvsources.test.mjs): they are barycentric
    timeFix: 'cps-bjd-utc', timeStandard: 'BJD_TDB (published as JD − 2400000, which is BJD_UTC: + TDB − UTC)', bibcode: '2014ApJS..210....5F', doi: '10.1088/0067-0049/210/1/5', reference: 'Fischer, D. A. et al. 2014, ApJS, 210, 5',
    groupName: (g) => `Lick dewar ${g}`, about: 'The 25-year Lick planet search, 1987-2011. Each dewar (CCD) is its own set.',
  },
  {
    id: 'dace', short: 'DACE', kind: 'bundle', bundle: 'rv/dace/', label: 'DACE (Geneva: HARPS, CORALIE, ESPRESSO, SOPHIE, papers)', instrument: 'various', family: '*', rank: 2,
    catalog: 'DACE public radial velocities (site copy)', url: 'https://dace.unige.ch', data: 'rv/dace', rv: 'rv',
    timeStandard: 'BJD_TDB (3.3 pipelines; older pipelines BJD_UTC converted; papers as published, CPS and Butler 2017 converted)', bibcode: null, doi: null,
    reference: 'Data & Analysis Center for Exoplanets (DACE), University of Geneva: cite each set’s paper or instrument',
    credit: 'This publication makes use of The Data & Analysis Center for Exoplanets (DACE), which is a facility based at the University of Geneva (CH) dedicated to extrasolar planets data visualisation, exchange and analysis. DACE is a platform of the Swiss National Centre of Competence in Research (NCCR) PlanetS, federating the Swiss expertise in Exoplanet research. The DACE platform is available at https://dace.unige.ch.',
    about: 'The public velocities DACE serves: HARPS (2003-2015 and after the fibre change), CORALIE (four eras), ESPRESSO (two eras), HARPS-N, SOPHIE, and the velocities of papers it holds. Pipeline velocities rank after the RVBank and before ESO’s catalogue; a paper’s velocities after every archive’s own reduction. Kept with the site as a backup of DACE.',
  },
  {
    id: 'carmenes-dr1', short: 'CARMENES DR1', kind: 'bundle', bundle: 'rv/carmenes/', label: 'CARMENES VIS (survey release 1)', instrument: 'CARMENES-VIS', family: 'CARMENES-VIS', rank: 1,
    catalog: 'CARMENES survey data release 1 (site copy)', url: 'http://carmenes.cab.inta-csic.es/gto/jsp/dr1Public.jsp', data: 'rv/carmenes', rv: 'AVC',
    timeStandard: 'BJD_TDB (SERVAL)', bibcode: '2023A&A...670A.139R', doi: '10.1051/0004-6361/202244879', reference: 'Ribas, I., Reiners, A., Zechmeister, M., et al. 2023, A&A, 670, A139',
    credit: 'Based on data from the CARMENES data archive at CAB (CSIC-INTA). The CARMENES archive is part of the Spanish Virtual Observatory project (http://svo.cab.inta-csic.es), funded by MCIN/AEI/10.13039/501100011033 through grant PID2023-146210NB-I00.',
    about: 'Visible-channel velocities of 362 M dwarfs from Calar Alto, 2016-2020 (SERVAL): drift, secular acceleration and the nightly zero point already taken out (AVC); flagged spectra (twilight, Moon, S/N, LED) left out. Kept with the site because the archive cannot be asked from a browser.',
  },
  {
    id: 'gaia-dr4', short: 'Gaia DR4', kind: 'bundle', bundle: 'rv/gaia/', label: 'Gaia DR4 RVS epochs', instrument: 'Gaia RVS', family: 'Gaia-RVS', rank: 1,
    catalog: 'Gaia DR4 RVS epoch radial velocities (site copy)', url: 'https://gea.esac.esa.int/archive/', data: 'rv/gaia', rv: 'radial_velocity',
    timeStandard: 'BJD_TDB (obs_time_rv, barycentric TCB, converted)', bibcode: null, doi: null, reference: 'Gaia Collaboration 2026, Gaia Data Release 4; Blomme, R., et al. 2026, arXiv:2612.04042',
    credit: 'This work has made use of data from the European Space Agency (ESA) mission Gaia (https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium (DPAC, https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the DPAC has been provided by national institutions, in particular the institutions participating in the Gaia Multilateral Agreement.',
    about: 'Epoch velocities from Gaia’s spectrometer, 2014-2020, for planet hosts and the stars of the other copies with G_RVS < 14: precise to 0.14 km/s at best, enough for massive planets, brown dwarfs and binaries. The pipeline’s zero point and its inflated errors are as published; epochs it flags (rv_invalid_reason) are left out.',
  },
  {
    id: 'nea-literature', short: 'NASA archive', kind: 'bundle', bundle: 'rv/nea/', label: 'Published curves (NASA Exoplanet Archive)', instrument: 'various', family: '*', rank: 8,
    catalog: 'NASA Exoplanet Archive RV time series (site copy)', url: 'https://exoplanetarchive.ipac.caltech.edu/docs/rv.html', data: 'rv/nea', rv: 'Radial_Velocity',
    timeStandard: 'BJD_TDB where the table states its frame (JD-UTC, FCJD, HJD, BJD-UTC converted); “JD” and “BJD” tables as published',
    bibcode: null, doi: null, reference: 'NASA Exoplanet Archive (NExScI), radial-velocity curves from the literature: cite each table’s paper',
    about: 'About 1,070 radial-velocity tables from papers (UCLES, HIRES, Hamilton, HET/HRS, HARPS, CORALIE, ELODIE, MARVELS and others) that the NASA Exoplanet Archive serves; one set per table, credited to its paper. Kept with the site because the archive cannot be asked from a browser.',
  },
  {
    id: 'papers', short: 'Papers', kind: 'bundle', bundle: 'rv/papers/', label: 'Tables of single papers (VizieR)', instrument: 'various', family: '*', rank: 8,
    catalog: 'radial-velocity tables of single papers (site copy)', url: 'https://vizier.cds.unistra.fr', data: 'rv/papers', rv: 'RV',
    timeStandard: 'BJD_TDB (each table\'s frame converted when the copy is built)',
    bibcode: null, doi: null, reference: 'CDS VizieR: cite each table\'s paper',
    about: 'Velocity tables of papers that no archive above holds, added star by star when a follow-up of the ESL survey needs them (tools/rv/build_papers.mjs lists them with their columns, time frames and units).',
  },
];
/** Sources and sets ranked this or worse are papers' tables (DACE's, the NASA archive's): their repeats of an archive's
 * exposures are found by night (rvunique.js matchNights), as papers bin exposures and stamp times their own way. */
export const PAPER_RANK = 7;
export const sourceById = (id) => RV_SOURCES.find((s) => s.id === id) || null;

const enc = (v) => encodeURIComponent(String(v));
/** A VizieR ASU-TSV URL: base + /viz-bin/asu-tsv? + the parameters in order. */
export function asuURL(base, params) {
  return `${base.replace(/\/$/, '')}/viz-bin/asu-tsv?` + params.map(([k, v]) => `${k}=${enc(v)}`).join('&');
}
/** The star list of a source, searched within `radius` arcsec of (ra, dec) degrees J2000, nearest first. */
export function listQuery(src, ra, dec, { radius = 10, base = VIZIER_MIRRORS[0], coords = false } = {}) {
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) throw new Error('the star’s coordinates are needed to search the archives');
  return asuURL(base, [['-source', src.list], ['-c', `${ra.toFixed(6)} ${dec >= 0 ? '+' : ''}${dec.toFixed(6)}`], ['-c.rs', +radius.toFixed(1)], ['-out', src.name], ['-out.add', coords ? '_r,_RAJ,_DEJ' : '_r'], ['-sort', '_r']]);
}
/** A box around (ra, dec) on a table's own position columns, for tables VizieR cannot cone-search. */
export function boxQuery(src, ra, dec, { radius = 10, base = VIZIER_MIRRORS[0] } = {}) {
  const b = src.listBox, dd = radius / 3600, dr = Math.min(180, dd / Math.max(0.01, Math.cos((dec * Math.PI) / 180)));
  return asuURL(base, [['-source', b.table], [b.ra, `${(ra - dr).toFixed(6)}..${(ra + dr).toFixed(6)}`], [b.dec, `${(dec - dd).toFixed(6)}..${(dec + dd).toFixed(6)}`], ['-out', `${src.name},${b.ra},${b.dec}`], ['-out.max', 2000]]);
}
/** Stars of a box response, with their separations from (ra, dec): [{ name, sep }] within radius, nearest first. */
export function parseBoxList(text, src, ra, dec, radius = 10, dist = null) {
  const r = parseASU(text); if (r.status === 'error') throw new Error(r.message);
  const tb = r.tables[0]; if (!tb) return [];
  const iN = col(tb, src.name), iR = col(tb, src.listBox.ra), iD = col(tb, src.listBox.dec), best = new Map();
  for (const row of tb.rows) { const sep = dist ? dist(Number(row[iR]), Number(row[iD])) : angSep(ra, dec, Number(row[iR]), Number(row[iD])); if (sep <= radius && (!best.has(row[iN]) || sep < best.get(row[iN]))) best.set(row[iN], sep); }
  return [...best].map(([name, sep]) => ({ name, sep })).sort((a, b) => a.sep - b.sep);
}
/** Every velocity of one star of a source, by the catalogue's name for it. */
export function dataQuery(src, name, { base = VIZIER_MIRRORS[0] } = {}) {
  const cols = [src.name, src.time, src.rv, src.err, src.flag, src.group].filter(Boolean);
  return asuURL(base, [['-source', src.data], [src.name, name], ['-out', cols.join(',')], ['-out.max', 'unlimited']]);
}

/**
 * Read a VizieR ASU-TSV response. Returns { status, message, tables: [{ name, columns, units, rows }] }:
 * status 'ok' (at least one row), 'empty' (a valid answer with no rows), or 'error' (the server could not answer:
 * a database connection error, an HTML error page, an unknown catalogue).
 */
export function parseASU(text) {
  const s = String(text || '');
  if (/^\s*</.test(s)) return { status: 'error', message: 'the server returned a web page instead of a table (the service may be down)', tables: [] };
  if (/STDB_ERR|No server is available|Postgres connect error|-- no connection|Can't connect to/.test(s)) return { status: 'error', message: 'the VizieR server could not reach its database (a temporary fault: another mirror usually answers)', tables: [] };
  const errLine = s.split('\n').find((l) => /^#\*\*\*|^#\+\+\+\s*Error|Unknown catalog/i.test(l));
  const lines = s.split(/\r?\n/), tables = [];
  let cur = null, stage = 0;   // 0: looking for a table; 1: header next; 2: units next; 3: dashes next; 4: rows
  for (const l of lines) {
    if (l.startsWith('#Table')) { cur = { name: '', columns: [], units: [], rows: [] }; tables.push(cur); stage = 1; continue; }
    if (cur && l.startsWith('#Name:')) { cur.name = l.slice(6).trim(); continue; }
    if (l.startsWith('#')) { if (stage === 4) stage = 0; continue; }
    if (!cur || stage === 0) continue;
    if (!l.trim()) { if (stage === 4) stage = 0; continue; }
    const c = l.split('\t');
    if (stage === 1) { cur.columns = c.map((x) => x.trim()); stage = 2; }
    else if (stage === 2) { cur.units = c.map((x) => x.trim()); stage = 3; }
    else if (stage === 3) { stage = 4; if (!/^-+/.test(l)) cur.rows.push(c.map((x) => x.trim())); }   // the dashed rule under the units
    else cur.rows.push(c.map((x) => x.trim()));
  }
  if (!tables.length && errLine) return { status: 'error', message: errLine.replace(/^#+\s*/, ''), tables: [] };
  const n = tables.reduce((a, t) => a + t.rows.length, 0);
  return { status: n ? 'ok' : 'empty', message: n ? '' : 'no rows', tables };
}
const col = (tb, name) => tb.columns.indexOf(name);

/** Stars of a star-list response: [{ name, sep (arcsec) }], nearest first. */
export function parseStarList(text, src) {
  const r = parseASU(text);
  if (r.status === 'error') throw new Error(r.message);
  const tb = r.tables[0]; if (!tb) return [];
  const iN = col(tb, src.name), iR = col(tb, '_r'), iA = col(tb, '_RAJ2000'), iD = col(tb, '_DEJ2000');
  return tb.rows.map((row) => ({ name: row[iN], sep: iR >= 0 ? Number(row[iR]) : NaN, ...(iA >= 0 && iD >= 0 ? { ra: Number(row[iA]), dec: Number(row[iD]) } : {}) })).filter((x) => x.name).sort((a, b) => (a.sep || 0) - (b.sep || 0));
}

/**
 * Velocities of one star from a data response: { sets: [{ name, instrument, t, v, e, n, span, medErr, era }], notes, dropped }.
 * Times are absolute days (the source's time offset added), velocities and errors in m/s. Rows of other stars, rows
 * without a velocity or a positive error, flagged rows (HARPS RVBank) and gross outliers of a set (robustKeep: failed
 * spectra, such as five HARPS exposures of TOI-2202 in RVBank 2024 with a CCF contrast of 1.5 % and Flag 0, 43 km/s off)
 * are left out and counted.
 */
export function parseRVTable(text, src, starName, { ra, dec } = {}) {
  const r = parseASU(text);
  if (r.status === 'error') throw new Error(r.message);
  const tb = r.tables[0], notes = [], dropped = { other: 0, missing: 0, flagged: 0, outlier: 0 };
  if (!tb) return { sets: [], notes, dropped };
  const iN = col(tb, src.name), iT = col(tb, src.time), iV = col(tb, src.rv), iE = col(tb, src.err), iF = src.flag ? col(tb, src.flag) : -1, iG = src.group ? col(tb, src.group) : -1;
  if (iT < 0 || iV < 0 || iE < 0) throw new Error(`${src.data}: the response has no ${[iT < 0 && src.time, iV < 0 && src.rv, iE < 0 && src.err].filter(Boolean).join(', ')} column`);
  const kms = /km/.test(tb.units[iV] || ''), scale = kms ? 1000 : 1, off = src.timeOffset || 0;
  const groups = new Map();
  for (const row of tb.rows) {
    if (starName && iN >= 0 && row[iN] !== starName) { dropped.other++; continue; }
    const t0 = Number(row[iT]) + off, t = src.timeFix && Number.isFinite(t0) ? TIME_FIX[src.timeFix](t0, ra, dec) : t0, v = Number(row[iV]) * scale, e = Number(row[iE]) * scale;
    if (row[iV] === '' || row[iT] === '' || !Number.isFinite(t) || !Number.isFinite(v) || !(e > 0)) { dropped.missing++; continue; }
    const flagged = iF >= 0 && row[iF] !== '' && Number(row[iF]) !== 0;
    let g = '', inst = src.instrument, raw = '';
    if (iG >= 0) {
      raw = g = row[iG]; if (!g || g === '--') { dropped.missing++; continue; }
      if (src.groups) { const m = src.groups[g]; g = m ? m.name : `${src.instrument} ${g}`; inst = m ? m.instrument : src.instrument; }
      else g = src.groupName ? src.groupName(g) : `${src.instrument} ${g}`;
    } else if (src.split) { let k = 0; while (k < src.split.at.length && t >= src.split.at[k]) k++; g = src.split.names[k]; }
    else g = src.instrument;
    if (!groups.has(g)) groups.set(g, { inst, raw, rows: [], rej: [] });
    if (flagged) { dropped.flagged++; groups.get(g).rej.push(t); continue; }
    groups.get(g).rows.push([t, v, e]);
  }
  const sets = [];
  for (const [g, { inst, raw, rows: all, rej: rejT }] of groups) {
    if (!all.length) continue;
    all.sort((a, b) => a[0] - b[0]);
    // gross outliers (from five points on, where a median means something): kept out, and known by time like flagged rows
    let rows = all;
    if (all.length >= 5) { const keep = new Set(robustKeep(all.map((x) => x[1]), all.map((x) => x[2]))); if (keep.size < all.length) { rows = all.filter((_, i) => keep.has(i)); for (let i = 0; i < all.length; i++) if (!keep.has(i)) rejT.push(all[i][0]); dropped.outlier += all.length - keep.size; } }
    const t = Float64Array.from(rows, (x) => x[0]), v = Float64Array.from(rows, (x) => x[1]), e = Float64Array.from(rows, (x) => x[2]);
    // exposures this reduction rejected stay known by time, so that another archive's copy of them is not let back in
    const rej = Float64Array.from(rejT);
    sets.push({ name: g, instrument: inst, family: inst === src.instrument ? (src.family || inst) : inst, t, v, e, rejectedT: rej, ...summarizeSet({ t, e }) });
    if (src.groupNote && src.groupNote[raw]) notes.push(src.groupNote[raw]);
  }
  sets.sort((a, b) => a.t[0] - b.t[0]);
  if (kms) notes.push('km/s converted to m/s');
  if (src.timeFix && sets.length) notes.push(src.timeFix === 'butler-2017' && !(Number.isFinite(ra) && Number.isFinite(dec)) ? 'times converted from BJD_UTC to BJD_TDB; without the star’s position, the geocentric times after 2008 could not be made barycentric' : TIME_FIX_NOTE[src.timeFix]);
  if (dropped.flagged) notes.push(`${dropped.flagged} flagged point${dropped.flagged > 1 ? 's' : ''} left out`);
  if (dropped.missing) notes.push(`${dropped.missing} row${dropped.missing > 1 ? 's' : ''} without a velocity or error left out`);
  if (dropped.outlier) notes.push(`${dropped.outlier} velocit${dropped.outlier > 1 ? 'ies' : 'y'} far from the rest of ${dropped.outlier > 1 ? 'their' : 'its'} set (failed spectra) left out`);
  if (src.split && sets.length > 1) notes.push(`split in two because ${src.split.why}: each part has its own zero point`);
  return { sets, notes, dropped };
}

/** n, span in days, first and last time, median error. */
export function summarizeSet({ t, e }) {
  const n = t.length, s = Float64Array.from(e).sort();
  return { n, span: n ? t[n - 1] - t[0] : 0, t0: n ? t[0] : NaN, t1: n ? t[n - 1] : NaN, medErr: n ? s[n >> 1] : NaN };
}

// ---- TAP catalogues (ESO) -----------------------------------------------------------------------------------------

/** A synchronous TAP query URL returning CSV. */
export function tapURL(base, adql) {
  return `${base.replace(/\/$/, '')}/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=csv&QUERY=${enc(adql)}`;
}
const ESO_COLS = ['main_id_simbad', 'ra_simbad', 'dec_simbad', 'drs_bjd', 'drs_ccf_rvc', 'drs_ccf_noise', 'drs_drift_noise', 'ins_mode', 'drs_mask', 'drs_version_number', 'raw_dpid'];
/** ESO's HARPS catalogue: every row within `radius` arcsec of (ra, dec), by the SIMBAD position ESO matched it to. */
export function esoQuery(src, ra, dec, { radius = 10 } = {}) {
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) throw new Error('the star’s coordinates are needed to search the archives');
  return tapURL(src.tap, `SELECT ${ESO_COLS.join(', ')} FROM ${src.table} WHERE 1=CONTAINS(POINT('ICRS',ra_simbad,dec_simbad), CIRCLE('ICRS',${ra.toFixed(6)},${dec.toFixed(6)},${(radius / 3600).toFixed(6)}))`);
}

/** CSV (RFC 4180: quoted fields may hold commas, "" is a quote) -> { columns, rows }. A VOTable error -> throws. */
export function parseCSV(text) {
  const s = String(text || '');
  if (/^\s*</.test(s)) {
    const m = s.match(/QUERY_STATUS"\s+value="ERROR"[^>]*>([\s\S]*?)<\/INFO>/);
    throw new Error(m ? 'the archive refused the query: ' + m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim().slice(0, 200) : 'the server returned a web page instead of a table (the service may be down)');
  }
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); f = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const columns = (rows.shift() || []).map((x) => x.trim());
  return { columns, rows };
}

const angSep = (ra1, de1, ra2, de2) => {
  const r = Math.PI / 180, a = Math.sin(((de2 - de1) * r) / 2) ** 2 + Math.cos(de1 * r) * Math.cos(de2 * r) * Math.sin(((ra2 - ra1) * r) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(a)))) / r * 3600;
};
const medianOf = (a) => { const s = Float64Array.from(a).sort(), n = s.length; return n ? (n % 2 ? s[n >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2])) : NaN; };
/**
 * Robust clean of one zero-point set: points further than max(floor, 20 × 1.4826 MAD) from the median velocity, and
 * points whose error exceeds 50 × the set's median error, are bad CCF fits (sign-flipped velocities, 7 km/s errors;
 * seen in tau Ceti's 12,126 rows). Binaries keep their orbit: the cut scales with the scatter. Returns kept indices.
 */
export function robustKeep(v, e, { floor = 1000 } = {}) {
  const mv = medianOf(v), mad = medianOf(Array.from(v, (x) => Math.abs(x - mv))) * 1.4826, me = medianOf(e);
  const cut = Math.max(floor, 20 * mad), out = [];
  for (let i = 0; i < v.length; i++) if (Math.abs(v[i] - mv) <= cut && e[i] <= 50 * me) out.push(i);
  return out;
}

/**
 * ESO HARPS catalogue rows -> { sets, notes, dropped, star, sep }. The star is the SIMBAD object nearest (ra, dec).
 * Velocity drs_ccf_rvc (drift-corrected, km/s -> m/s); error √(ccf_noise² + drift_noise²) (photon noise only: the
 * instrument's ~0.5-1 m/s floor is for the jitter term); time drs_bjd + (TDB − UTC). One set per fibre era, mode
 * (HAM / EGGS), template mask and pipeline version, so each has its own zero point (the G2 and K5 masks differ by 16 m/s
 * on tau Ceti). Left out: rows with no CCF (mask NO), sentinel velocities (|v| > 1000 km/s) and robustKeep's outliers.
 */
export function parseEsoRV(text, src, { ra, dec, dist = null } = {}) {
  const { columns, rows } = parseCSV(text), c = (n) => columns.indexOf(n);
  const need = ['main_id_simbad', 'ra_simbad', 'dec_simbad', 'drs_bjd', 'drs_ccf_rvc', 'drs_ccf_noise'];
  const miss = need.filter((n) => c(n) < 0); if (miss.length) throw new Error(`${src.table}: the response has no ${miss.join(', ')} column`);
  const notes = [], dropped = { other: 0, missing: 0, flagged: 0, gap: 0, outlier: 0 };
  if (!rows.length) return { sets: [], notes, dropped, star: null, sep: NaN };
  // the star: the SIMBAD object nearest the position asked for
  const stars = new Map();
  for (const r of rows) { const id = r[c('main_id_simbad')].replace(/\s+/g, ' ').trim(); if (!stars.has(id)) { const a = Number(r[c('ra_simbad')]), d = Number(r[c('dec_simbad')]); stars.set(id, dist ? dist(a, d) : angSep(ra, dec, a, d)); } }
  const [star, sep] = [...stars].sort((a, b) => a[1] - b[1])[0];
  const groups = new Map(), iD = c('drs_drift_noise'), iM = c('ins_mode'), iK = c('drs_mask'), iV = c('drs_version_number');
  for (const r of rows) {
    if (r[c('main_id_simbad')].replace(/\s+/g, ' ').trim() !== star) { dropped.other++; continue; }
    const bjd = Number(r[c('drs_bjd')]), vk = r[c('drs_ccf_rvc')], nk = r[c('drs_ccf_noise')], mask = iK >= 0 ? r[iK].trim() : '';
    if (vk === '' || nk === '' || !Number.isFinite(bjd) || mask === 'NO' || !Number.isFinite(Number(vk))) { dropped.missing++; continue; }
    const v = Number(vk) * 1000, dn = iD >= 0 && r[iD] !== '' ? Number(r[iD]) : 0, e = Math.hypot(Number(nk) * 1000, Number.isFinite(dn) ? dn : 0);
    if (Math.abs(v) > 1e6 || !(e > 0)) { dropped.flagged++; continue; }
    const t = bjd + tdbMinusUtc(bjd);
    let k = 0; while (k < src.split.at.length && t >= src.split.at[k]) k++;
    const mode = iM >= 0 ? r[iM].trim() : '', ver = iV >= 0 ? r[iV].trim() : '';
    const name = `${src.split.names[k]}${mode && mode !== 'HAM' ? ' ' + mode : ''} DRS ${mask || '?'} mask${ver ? ' v' + ver : ''}`;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push([t, v, e]);
  }
  const sets = [];
  for (const [name, list] of groups) {
    list.sort((a, b) => a[0] - b[0]);
    const keep = robustKeep(list.map((x) => x[1]), list.map((x) => x[2])); dropped.outlier += list.length - keep.length;
    const t = Float64Array.from(keep, (i) => list[i][0]), v = Float64Array.from(keep, (i) => list[i][1]), e = Float64Array.from(keep, (i) => list[i][2]);
    if (t.length) sets.push({ name, instrument: src.instrument, family: src.family, t, v, e, ...summarizeSet({ t, e }) });
  }
  sets.sort((a, b) => a.t[0] - b.t[0]);
  notes.push('ESO pipeline times converted from BJD_UTC to BJD_TDB (+67-69 s)', 'ESO pipeline velocities in km/s converted to m/s; errors are photon and drift noise only');
  if (sets.length > 1) notes.push('ESO pipeline velocities split by fibre era, mode, template mask and pipeline version: each has its own zero point');
  if (dropped.missing) notes.push(`${dropped.missing} ESO row${dropped.missing > 1 ? 's' : ''} without a CCF velocity left out`);
  if (dropped.flagged) notes.push(`${dropped.flagged} ESO row${dropped.flagged > 1 ? 's' : ''} with a sentinel velocity left out`);
  if (dropped.outlier) notes.push(`${dropped.outlier} ESO velocit${dropped.outlier > 1 ? 'ies' : 'y'} far from the rest (failed CCF fits) left out`);
  return { sets, notes, dropped, star, sep };
}

// ---- offline bundles: archives copied into the site (public/rv/<id>/, built by tools/rv/) ---------------------------
//
// index.json  { format: 'esl-rv-bundle', version: 1, id, built, about, stars: [[name, ra, dec, shard, n], ...] }
// s<k>.json   { stars: { name: [ { name, instrument, family, reference?, bibcode?, doi?, notes?, t0, t: [days after t0],
//                v: [m/s], e: [m/s] }, ... ] } }
// Times are BJD_TDB and every calibration is applied when the bundle is built (tools/rv/); the notes of a set say which.
// A bundle answers without the network once the service worker has saved it.

const bundleCache = new Map();   // base -> Promise of the index
export const BUNDLE_FORMAT = 'esl-rv-bundle';
/** Read a bundle index (JSON text or object), checking its format. */
export function parseBundleIndex(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  if (!j || j.format !== BUNDLE_FORMAT || j.version !== 1 || !Array.isArray(j.stars)) throw new Error('not a radial-velocity bundle index (esl-rv-bundle 1)');
  return j;
}
/** Stars of a bundle index within `radius` arcsec of (ra, dec), nearest first: [{ name, sep, shard, n }]. */
// Positions in a bundle are at epoch index.epoch (Gaia's 2016.0 when the builder had proper motions) and a star row may
// carry its proper motion; the position a page asks with may be of any epoch (catalogues give J2000, 2015.5, 2016.0),
// and a nearby M dwarf moves 1-10″ a year. So a star with a proper motion is matched against its track from TRACK[0] to
// TRACK[1], not one point: Barnard's star, 10.4″/yr, is found from its J2000 position as well as from Gaia's.
export const TRACK = [1990, 2035];
export function bundleCone(index, ra, dec, radius = 10) {
  const out = [], cd = Math.cos((dec * Math.PI) / 180), ep = index.epoch || 2016;
  for (const [name, sra, sdec, shard, n, pmra = 0, pmdec = 0] of index.stars) {
    const pm = Math.hypot(pmra, pmdec) / 1000, reach = (radius + pm * Math.max(ep - TRACK[0], TRACK[1] - ep)) / 3600;
    if (Math.abs(sdec - dec) > reach) continue;
    let dra = Math.abs(sra - ra); if (dra > 180) dra = 360 - dra;
    if (dra * cd > reach * 1.01 + 1e-9 && Math.abs(dec) < 89) continue;
    let pra = sra, pdec = sdec;
    if (pm) {                    // the point of the track closest to the asked position (tangent plane, then exact)
      const c0 = Math.cos((sdec * Math.PI) / 180), dx = (((ra - sra + 540) % 360) - 180) * c0 * 3600, dy = (dec - sdec) * 3600;
      const ux = pmra / 1000, uy = pmdec / 1000, yr = Math.min(TRACK[1] - ep, Math.max(TRACK[0] - ep, (dx * ux + dy * uy) / (ux * ux + uy * uy)));
      pdec = sdec + (uy * yr) / 3600; pra = sra + (ux * yr) / 3600 / Math.max(1e-9, c0);
    }
    const sep = angSep(ra, dec, pra, pdec); if (sep <= radius) out.push({ name, sep, shard, n });
  }
  return out.sort((a, b) => a.sep - b.sep);
}
/** The sets of one star from a shard (JSON text or object), as search sets with Float64Arrays and absolute times. */
export function bundleSets(shard, name, src) {
  const j = typeof shard === 'string' ? JSON.parse(shard) : shard, list = j && j.stars && j.stars[name];
  if (!list) return [];
  return list.map((x) => {
    const t = Float64Array.from(x.t, (d) => x.t0 + d), v = Float64Array.from(x.v), e = Float64Array.from(x.e);
    return { name: x.name, instrument: x.instrument || src.instrument, family: x.family || src.family || x.instrument, t, v, e, ...summarizeSet({ t, e }),
      ...(x.rejectedT ? { rejectedT: Float64Array.from(x.rejectedT, (d) => x.t0 + d) } : {}), ...(Number.isFinite(x.rank) ? { rank: x.rank } : {}),
      ref: { reference: x.reference || null, bibcode: x.bibcode || null, doi: x.doi || null }, notes: x.notes || [] };
  });
}
/**
 * A bundle source's search: the index (fetched once per page), the star nearest the position, its shard.
 * `fetchSite(path)` returns the text of a file of the site (in Node: read from public/).
 */
export async function bundleSearch(src, { ra, dec, radius = 10, fetchSite, now = () => new Date().toISOString() }) {
  if (!fetchSite) throw new Error('this source is a copy kept with the site, and needs fetchSite');
  if (!bundleCache.has(src.bundle)) bundleCache.set(src.bundle, fetchSite(`${src.bundle}index.json`).then(parseBundleIndex).catch((err) => { bundleCache.delete(src.bundle); throw err; }));
  let index;
  // a copy of the site built without this bundle (it is made by a script in tools/rv/) answers 404 or the page itself
  try { index = await bundleCache.get(src.bundle); } catch (err) {
    // absent (404, or the 404 page in place of JSON) is an answer: this site has no copy of it yet; anything else is an outage
    const why = describeFailure(err), absent = /404|not found|JSON|Unexpected token/i.test(why + ' ' + ((err && err.message) || ''));
    return { source: src, status: absent ? 'none' : 'error', sets: [], notes: [], message: absent ? `${src.short || src.id}: no copy on this site yet` : `${src.short || src.id} is not in this copy of the site (${why})` };
  }
  const hits = bundleCone(index, ra, dec, radius);
  if (!hits.length) return { source: src, status: 'none', sets: [], notes: [], message: `no star within ${radius}″ in ${src.catalog}` };
  const star = hits[0], path = `${src.bundle}s${star.shard}.json`, sets = bundleSets(await fetchSite(path), star.name, src), retrieved = now();
  const notes = [...new Set(sets.flatMap((x) => x.notes))];
  const out = sets.map((x) => ({ ...x, provenance: { ...provenanceOf(src, x, { star: star.name, url: path, retrieved }), ...Object.fromEntries(Object.entries(x.ref).filter(([, v]) => v)), copy: index.built ? `site copy built ${index.built}` : 'site copy' } }));
  return { source: src, status: out.length ? 'found' : 'none', star: star.name, sep: star.sep, sets: out, notes, url: path, message: out.length ? '' : `${star.name} is listed but has no usable velocities` };
}
/** Forget the bundle indexes read so far (tests; a page after the site was updated). */
export const clearBundleCache = () => bundleCache.clear();

/**
 * Why a request failed, in words: a browser reports a cross-origin refusal and a dead network alike as a TypeError
 * ("Failed to fetch", "NetworkError when attempting to fetch resource", "Load failed"), with no status.
 */
export function describeFailure(err) {
  const m = (err && err.message) || String(err);
  if (/Failed to fetch|NetworkError|Load failed|CORS|cross-origin|ERR_FAILED/i.test(m)) return 'this archive cannot be reached from a browser here (the server refused the cross-origin request, or the network is down)';
  if (/HTTP 404/.test(m)) return 'the archive mirror does not serve this table (HTTP 404)';
  return m;
}

/** Where a set came from, as stored with the dataset in the session. */
export function provenanceOf(src, set, { star, url, retrieved, mirror } = {}) {
  return { source: src.id, catalog: src.catalog, table: src.data, column: src.rv, reference: src.reference, bibcode: src.bibcode, doi: src.doi, instrument: set.instrument, family: set.family || src.family || set.instrument, set: set.name,
    star: star || null, n: set.n ?? set.t.length, time_standard: src.timeStandard, url: url || null, mirror: mirror || null, retrieved: retrieved || null, ...(src.credit ? { credit: src.credit } : {}) };
}

/** A position (degrees) moved by a proper motion (mas/yr; pmra includes cos dec) over dt years: linear, enough for decades. */
export function moved(ra, dec, pmra, pmdec, dt) {
  const d = dec + (pmdec * dt) / 3.6e6, c = Math.cos((dec * Math.PI) / 180);
  return { ra: (((ra + (pmra * dt) / 3.6e6 / Math.max(c, 1e-6)) % 360) + 360) % 360, dec: d };
}

/** TRACK_YEARS: the span of epochs a listed position may come from (catalogues from Hipparcos to Gaia DR4). */
export const TRACK_YEARS = [1990, 2030];
/** Arcseconds from (ra, dec) to the nearest point of a moving star's track over TRACK_YEARS (one-year steps). */
export function trackSep(ra, dec, star, [y0, y1] = TRACK_YEARS) {
  let best = Infinity;
  for (let y = y0; y <= y1; y++) { const p = moved(star.ra, star.dec, star.pmra, star.pmdec, y - star.epoch); best = Math.min(best, angSep(ra, dec, p.ra, p.dec)); }
  return best;
}

/**
 * Ask every source for a star's velocities. ra, dec in degrees (J2000, at `epoch`); pmra, pmdec in mas/yr when known. `fetchText(url)` returns the body as text
 * (or throws); each VizieR source tries the mirrors in turn until one gives a valid answer. Resolves with one entry per
 * source: { source, status: 'found' | 'none' | 'error', star, sep, sets, notes, url, mirror, message }, and never rejects
 * because of one source. Every set then carries `repeat` (annotateRepeats): which of its exposures another, better
 * ranked archive already holds.
 */
export async function findRadialVelocities({ ra, dec, pmra = null, pmdec = null, epoch = 2016.0, fetchText, fetchSite = null, sources = RV_SOURCES, mirrors = VIZIER_MIRRORS, radius = 10, now = () => new Date().toISOString(), retryWait = 1500 }) {
  // a star moves: GJ 436 by 1.2" a year, so its 2016 position misses a J2000 list by 19", and the lists are of every
  // epoch (Hipparcos, J2000, a survey's mean epoch, Gaia). The bundles follow each star's motion themselves (bundleCone),
  // so they get the position as given.
  const given = { ra, dec }, hasPm = Number.isFinite(pmra) && Number.isFinite(pmdec) && Math.hypot(pmra, pmdec) > 0;
  const at = (yr) => (hasPm ? moved(given.ra, given.dec, pmra, pmdec, yr - epoch) : { ...given });
  // with a proper motion: each list is asked around the middle of the track, as far out as the star moves in 20 years,
  // and the listed star nearest to the track (any epoch 1990-2030) is taken when it is within `radius` of it
  const mid = (TRACK_YEARS[0] + TRACK_YEARS[1]) / 2, reach = hasPm ? radius + (Math.hypot(pmra, pmdec) / 1000) * ((TRACK_YEARS[1] - TRACK_YEARS[0]) / 2) + 1 : radius;
  const star = { ...given, pmra, pmdec, epoch };
  const dist = hasPm ? (a, d) => trackSep(a, d, star) : null;
  const near = (list) => (hasPm ? list.map((x) => (Number.isFinite(x.ra) ? { ...x, sep: dist(x.ra, x.dec) } : x)).filter((x) => !(x.sep > radius)).sort((a, b) => a.sep - b.sep) : list);
  ({ ra, dec } = at(hasPm ? mid : epoch));
  // a mirror's error page (HTTP 200, QUERY_STATUS=ERROR) is a failed request: read as a table it would say "no star here"
  const askViz = async (u) => { const t = await fetchText(u), bad = vizierError(t); if (bad) throw new Error(bad); return t; };
  const vizier = async (src) => {
    let lastErr = 'no mirror answered', none = null;
    // every mirror, then the first again after a pause: the CfA mirror answers 404 to a burst now and then (2026-12-06)
    for (const base of [...mirrors, ...(mirrors.length > 1 ? [mirrors[0]] : [])].map((b, i, a) => (i === a.length - 1 && a.length > mirrors.length ? { b, wait: retryWait } : { b, wait: 0 }))) {
      if (base.wait) await new Promise((r) => setTimeout(r, base.wait));
      try {
        const lu = listQuery(src, ra, dec, { radius: reach, base: base.b, coords: hasPm });
        let stars = near(parseStarList(await askViz(lu), src));
        if (!stars.length && src.listBox) stars = parseBoxList(await askViz(boxQuery(src, ra, dec, { radius: reach, base: base.b })), src, ra, dec, radius, dist);
        // "no star here" is asked of a second mirror before it is believed: a mirror whose database is half-down can
        // answer a well-formed empty table (seen on the CfA mirror, 2026-11-16)
        if (!stars.length) { if (none && none.mirror !== base.b) return none; if (none) continue; none = { source: src, status: 'none', sets: [], notes: [], url: lu, mirror: base.b, message: `no star within ${radius}″ in ${src.catalog}` }; continue; }
        const star = stars[0], du = dataQuery(src, star.name, { base: base.b }), r = parseRVTable(await askViz(du), src, star.name, { ra, dec });
        const retrieved = now();
        const sets = r.sets.map((s) => ({ ...s, provenance: provenanceOf(src, s, { star: star.name, url: du, retrieved, mirror: base.b }) }));
        return { source: src, status: sets.length ? 'found' : 'none', star: star.name, sep: star.sep, sets, notes: r.notes, url: du, mirror: base.b, message: sets.length ? '' : `${star.name} is listed but has no usable velocities` };
      } catch (err) { lastErr = describeFailure(err); }
    }
    if (none) return { ...none, message: none.message + ` (one mirror answered; ${lastErr})` };
    return { source: src, status: 'error', sets: [], notes: [], message: lastErr };
  };
  const tap = async (src) => {
    const u = esoQuery(src, ra, dec, { radius: reach });
    try {
      const r = parseEsoRV(await fetchText(u), src, { ra, dec, dist }), retrieved = now();
      if (r.star && r.sep > radius) return { source: src, status: 'none', sets: [], notes: [], url: u, message: `no star within ${radius}″ of the track in ${src.catalog}` };
      if (!r.star) return { source: src, status: 'none', sets: [], notes: [], url: u, message: `no star within ${radius}″ in ${src.catalog}` };
      const sets = r.sets.map((s) => ({ ...s, provenance: provenanceOf(src, s, { star: r.star, url: u, retrieved }) }));
      return { source: src, status: sets.length ? 'found' : 'none', star: r.star, sep: r.sep, sets, notes: r.notes, url: u, message: sets.length ? '' : `${r.star} is listed but has no usable velocities` };
    } catch (err) { return { source: src, status: 'error', sets: [], notes: [], url: u, message: describeFailure(err) }; }
  };
  const custom = async (src, fn) => { try { return await fn(src, { ra: given.ra, dec: given.dec, radius, fetchText, fetchSite, now }); } catch (err) { return { source: src, status: 'error', sets: [], notes: [], message: describeFailure(err) }; } };
  const results = await Promise.all(sources.map((src) => (src.search ? custom(src, (s, o) => s.search(o)) : src.kind === 'bundle' ? custom(src, bundleSearch) : src.kind === 'tap' ? tap(src) : vizier(src))));
  annotateRepeats(results);
  return results;
}

/**
 * Mark, in every set of a search, the exposures another archive of the same instrument holds with a better rank
 * (src/core/rvunique.js). Each set gets repeat = { nDup, nUnique, dupOf: [{ source, set, n, offset_s }] }.
 */
export function annotateRepeats(results) {
  const all = [];
  // a compilation's sets from different papers may repeat each other: they count as different sources
  for (const r of results) for (const s of r.sets) all.push({ key: `${r.source.id}:${s.name}`, family: s.family || r.source.family || s.instrument, rank: s.rank ?? r.source.rank, loose: (s.rank ?? r.source.rank) >= PAPER_RANK && (s.family || r.source.family) !== '*', source: s.ref && s.ref.bibcode ? `${r.source.id}|${s.ref.bibcode}` : r.source.id, t: s.t, rejectedT: s.rejectedT, ref: s });
  const m = markRepeats(all);
  for (const x of all) {
    const o = m.get(x.key);
    x.ref.repeat = { dup: o.dup, nDup: o.nDup, nUnique: o.nUnique, dupOf: Object.entries(o.dupOf).map(([k, n]) => ({ source: k.slice(0, k.indexOf(':')), set: k.slice(k.indexOf(':') + 1), n, offset_s: o.offsets[k] })) };
  }
  return results;
}

/** A set's unique observations ({ t, v, e } without the exposures repeat.dup marks). */
export const uniqueOf = (set) => keepUnmarked(set, set.repeat && set.repeat.dup);
