// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Names across the tools (issue #38 and its audit). Every planet the archive tally lists (archive_holdings, the Search
// page) must be reachable by the next tool a user calls: the catalogue or the Exoplanet Encyclopaedia (a position, a
// session), the timing index (find_transit_times, with a period), the ESL TESS survey's products (tess_windows), the
// catalogue tables (transit_search's known planets). tools/audit/name_sweep.mjs is the sweep; mcp/sweep.mjs runs the
// MCP tools themselves on every planet. Plus the Encyclopaedia's systems as sessions, checked by hand-computed values.
import { readFileSync, existsSync } from 'node:fs';
import { loadIndex, systemFromRows, encyclopaediaRows } from '../src/core/catalog.js';
import EU from '../src/core/sources/eu.js';
import { sessionFromEncyclopaedia } from '../src/ui/intro.js';
import { sweep } from '../tools/audit/name_sweep.mjs';
import { readTessIndex } from '../src/core/tessproducts.js';
import { fitEphemeris } from '../src/core/ephemeris.js';
let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const J = (p) => JSON.parse(readFileSync(new URL('../public/' + p, import.meta.url), 'utf8'));
const catalog = await loadIndex(async (n) => J('catalog/' + n)), euJ = J('catalog-eu/planets.json'), R = EU.records(euJ).records;

// 1. the sweep: no tallied planet that a tool cannot take
const prodPath = new URL('../data-src/tess/products/index.json', import.meta.url);
const products = existsSync(prodPath) ? readTessIndex(JSON.parse(readFileSync(prodPath, 'utf8'))) : null;
const sw = await sweep({ tally: J('archive/tally.json'), catalog, timing: J('timing/index.json'), eu: euJ, products, tables: { nea: J('catalog-table/nea.json'), toi: J('catalog-table/toi.json') } });
check('every tallied planet is reachable by name: catalogue or Encyclopaedia position, its times with a period, its TESS product, its host\'s known transits',
  sw.problems.length === 0 && sw.planets > 8000, `${sw.planets} planets; ${JSON.stringify(sw.counts)}${products ? '' : ' (products index not in this checkout: not checked)'}; problems ${JSON.stringify(sw.byKind)} ${sw.problems.slice(0, 3).map((p) => p.planet + ': ' + p.detail).join('; ')}`);
check('the tally does not count an Encyclopaedia entry named as an archive host or "X b" for the archive\'s "X B b" twice (Kepler-1751, TOI-7394 b)',
  !J('archive/tally.json').planets.some((p) => ['Kepler-1751', 'TOI-7394 b', 'Luhman 16 A'].includes(p[0])));

// 2. an Encyclopaedia system in the archive's columns. Reference: HD 31221 b (exoplanet.eu: Rp 1.32 R_Jup, R* 1.55 R_Sun,
// a 0.0618 au, i 84.86 deg): Rp/R* = 1.32 x 71492 / (1.55 x 695700) = 0.087514; a/R* = 0.0618 x 149597870.7 / (1.55 x 695700) = 8.5735
const L = encyclopaediaRows(R, 'HD 31221 b'), sys = systemFromRows(L.rows.filter((r) => r.pl_name === L.planet)), v = sys.planets[0].values;
check('encyclopaediaRows: HD 31221 b as an archive row; systemFromRows derives Rp/R* and a/R* (hand values 0.087514, 8.5735)',
  L.host === 'HD 31221' && Math.abs(v.rprs.value - 0.087514) < 2e-5 && Math.abs(v.ars.value - 8.5735) < 2e-3 && v.inc.value === 84.86 && Math.abs(L.system.ra - 73.704) < 1e-3, `rprs ${v.rprs.value.toFixed(6)}, ars ${v.ars.value.toFixed(4)}`);
const byAlias = encyclopaediaRows(R, 'TOI-4597 b'), host = encyclopaediaRows(R, '55 Cnc A');
check('encyclopaediaRows: found by another name (TOI-4597 b) and by the star (55 Cnc A: five planets); unknown names give null',
  byAlias && byAlias.planet === 'HD 31221 b' && host && host.planet === null && host.planets.length === 5 && encyclopaediaRows(R, 'Nowhere-9 b') === null && encyclopaediaRows(R, '') === null);
const s = sessionFromEncyclopaedia(R, 'HD 31221 b', euJ.date);
check('sessionFromEncyclopaedia: a page session that says where it came from and that the epoch is missing',
  s && s.name === 'HD 31221' && s.sources.catalogue === 'exoplanet.eu' && /Exoplanet Encyclopaedia/.test(s.note) && /no mid-transit time/.test(s.note) && Math.abs(s.planets[0].values.rprs - 0.087514) < 2e-5 && Math.abs(s.star.ra - 73.704) < 1e-3, s && s.note.slice(0, 100));

// 3. a host with no stellar reference (directly imaged: G 196-3 b) still gives a system with a star
const G = (await import('../src/core/catalog.js')).lookupHost, g = await G(catalog, 'G 196-3 b', async (n) => J('catalog/' + n)), gs = systemFromRows(g.rows);
check('systemFromRows: a host whose rows name no stellar reference gets a star object (values from the planet\'s solution or none), not null',
  gs.star && typeof gs.star.values === 'object' && /no stellar reference/.test(gs.star.how), gs.star && gs.star.how);

// 4. times of a single transit (papers' reference epochs): the ephemeris says why it cannot fit
let msg = ''; try { fitEphemeris([0, 0], [2456985.6641, 2456985.66694], [0.00455, 0.00464]); } catch (e) { msg = e.message; }
check('fitEphemeris: two times of one transit are refused with the reason', /2 times are of one transit/.test(msg), msg);
process.exit(ok ? 0 : 1);
