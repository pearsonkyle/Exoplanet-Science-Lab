// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The archive tally (src/core/archivetally.js): positions put on catalogue hosts along their proper-motion track, and
// the counts summed. References: the haversine separation against a hand computation, the 0.60" of Butler et al. 2017's
// GJ 436 entry from its track (test/rvsources.test.mjs), and the exact unique count of the Analyze page's search.
import { existsSync, readFileSync } from 'node:fs';
import { angSep, movedBy, matchHosts, readTally, rvSummary, nameKey, tallyTable, TALLY_FORMAT, encyclopaediaStar } from '../src/core/archivetally.js';
let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };

// one degree of declination is 3600"; 1 deg of RA at dec 60 is 1800" (small-angle, to 1e-6 relative)
check('angSep: 1 deg in dec, 1 deg of RA at dec 60', Math.abs(angSep(10, 0, 10, 1) - 3600) < 1e-6 && Math.abs(angSep(10, 60, 11, 60) - 1800) / 1800 < 2e-4, `${angSep(10, 60, 11, 60).toFixed(3)}"`);
const m = movedBy(10, 0, 1000, -2000, 10);
check('movedBy: 1000 and -2000 mas/yr over 10 yr at the equator', Math.abs(angSep(10, 0, m.ra, 0) - 10) < 1e-6 && Math.abs((m.dec) * 3600 + 20) < 1e-9);

// GJ 436 (1.2"/yr): Butler et al. 2017 lists HIP 57087 at its J2000 position, 16" from Gaia's 2016 one
const gj436 = { name: 'GJ 436', ra: 175.5505363, dec: 26.7030669, pmra: 895.0, pmdec: -813.5, epoch: 2016 };
const decoy = { name: 'a neighbour 30" away', ra: 175.5505363, dec: 26.7030669 + 30 / 3600, epoch: 2016 };
const butler = { name: 'HIP57087', ra: 175.5462225, dec: 26.7065717 };
check('the J2000 entry is 16" from the 2016 position (a cone at 2016 misses it)', angSep(butler.ra, butler.dec, gj436.ra, gj436.dec) > 15);
const hit = matchHosts([decoy, gj436], [butler]);
check('matchHosts puts it on GJ 436 along the track, not on the neighbour', hit.size === 1 && hit.has(1) && hit.get(1)[0].sep < 1, `${hit.get(1) && hit.get(1)[0].sep.toFixed(2)}"`);
check('a host without proper motion is matched at its position only', matchHosts([{ ...gj436, pmra: null, pmdec: null }], [butler]).size === 0);
check('(0, 0) is no position: such stars and hosts are not matched', matchHosts([{ name: 'Sun', ra: 0, dec: 0 }], [{ ra: 0, dec: 0 }]).size === 0);
check('a star near RA 0 finds a host across the wrap', matchHosts([{ name: 'w', ra: 359.9999, dec: 10 }], [{ ra: 0.0001, dec: 10 }]).size === 1);

// sums: the largest archive per instrument, mixed archives as a floor
const fam = { a: 'HIRES', b: 'HIRES', c: 'HARPS', d: '*' };
const s = rvSummary({ a: { n: 356, first: 2450000, last: 2456000 }, b: { n: 345 }, c: { n: 192, first: 2453000, last: 2459000 }, d: { n: 100 } }, fam);
check('rvSummary: listed adds every archive, distinct the largest per instrument', s.listed === 993 && s.distinct === 548 && s.archives === 4 && s.span_days === 9000, JSON.stringify(s));
check('rvSummary: a mixed archive larger than the rest sets the floor', rvSummary({ a: { n: 10 }, d: { n: 500 } }, fam).distinct === 500);
check('rvSummary: a mixed archive listing one exposure in several sets counts its distinct floor (d), the listed total all', (() => { const x = rvSummary({ a: { n: 356 }, d: { n: 1122, d: 631 } }, fam); return x.listed === 1478 && x.distinct === 631; })());
check('nameKey: spacing and case', nameKey('GJ 436') === nameKey('gj436') && nameKey('HD 189733 b') === nameKey('HD-189733b'));

// the built tally, when present: GJ 436's distinct floor stays under the search's exact count (808 unique on 2026-12-07:
// HIRES, HARPS, CARMENES, DACE's ESPRESSO and SOPHIE, Gaia DR4; docs/guide/validation.md)
const f = new URL('../public/archive/tally.json', import.meta.url);
if (existsSync(f)) {
  const t = readTally(JSON.parse(readFileSync(f, 'utf8'))), fams = Object.fromEntries(t.sources.map((x) => [x.id, x.family]));
  const g = t.rvOf('GJ 436'), sg = rvSummary(g, fams);
  check('tally: GJ 436 is in the HIRES, HARPS and CARMENES archives', g && g['hires-talor2019'] && g['harps-rvbank2024'] && g['carmenes-dr1'], g && Object.keys(g).join(', '));
  check('tally: its distinct floor is at most the search\'s 808 unique (2026-12-07, with DACE and Gaia DR4) and at least the 645 of HIRES, HARPS and CARMENES', sg.distinct >= 645 && sg.distinct <= 808, `${sg.distinct} of ${sg.listed} listed`);
  const w = t.spectraOf('WASP-39 b');
  check('tally: WASP-39 b has published transmission spectra', w && w.transmission > 10 && w.instruments.some((x) => /NIRSpec/.test(x)), w && `${w.transmission} transmission, ${w.emission} emission`);
  const raw = JSON.parse(readFileSync(f, 'utf8')), rows = tallyTable(raw, { minRV: 100, minSpectra: 10 });
  check('tallyTable: planets with 100+ velocities and 10+ spectra include HD 189733 b, sorted by velocities', rows.some((r) => r.planet === 'HD 189733 b') && rows.every((r, i) => !i || rows[i - 1].rv_distinct >= r.rv_distinct) && rows.every((r) => r.rv_distinct >= 100 && r.spectra >= 10), `${rows.length} planets: ${rows.slice(0, 4).map((r) => r.planet).join(', ')}`);
  const one = tallyTable(raw, { names: ['gj436'] });
  check('tallyTable: by host name, any spacing', one.length >= 1 && one[0].host === 'GJ 436' && one[0].rv_distinct === sg.distinct);
  const wt = t.timesOf('WASP-12 b'), tt = tallyTable(raw, { minTimes: 200 });
  check('tally: WASP-12 b\'s mid-transit times, each transit once, from 2008 or earlier', wt && wt.unique >= 189 && wt.listed > wt.unique && wt.by.ivshina2022 > 100 && wt.first < 2454800, wt && `${wt.unique} transits, ${wt.listed} listed (${Object.entries(wt.by).map(([k, n]) => k + ' ' + n).join(', ')})`);
  const w1 = tallyTable(raw, { names: ['WASP-12 b'] })[0];
    // the timing copy's own count of WASP-12 b (189 from the catalogues; 228 with our own TESS times, esl-tess)
  const tc = (JSON.parse(readFileSync(new URL('../public/timing/index.json', import.meta.url), 'utf8')).planets.find((p) => p[0] === 'WASP-12 b') || [])[6] || [];
  check('tally: WASP-12 b counts the transits the decay fit uses (TESS + literature, papers\' epochs apart), as the timing copy does',
    w1.transit_times === tc[0] + tc[1] + tc[2] && w1.transit_times >= 189 && w1.transit_times === w1.transit_times_tess + w1.transit_times_kepler + w1.transit_times_literature && w1.transit_times_kepler === 0 && w1.transit_epochs_papers > 0,
    `${w1.transit_times} transits: TESS ${w1.transit_times_tess}, literature ${w1.transit_times_literature}; ${w1.transit_epochs_papers} papers' epochs`);
  // issue #38: the encyclopaedia's names of planets the archive has (55 Cnc Ab is 55 Cnc b) are not counted twice
  const dup = tallyTable(raw, { names: ['55 Cnc'] }).map((r) => r.planet), allNames = new Set(raw.planets.map((p) => p[0]));
  check('tally: a planet the encyclopaedia names after its star\'s component (55 Cnc Ab, K2-32 Ab, TOI-1203 Ab) is the archive\'s planet, not a second one',
    dup.includes('55 Cnc e') && !dup.some((n) => /^55 Cnc A[b-f]$/.test(n)) && !allNames.has('K2-32 Ab') && !allNames.has('TOI-1203 Ab') && allNames.has('HD 74014 b'), `${raw.planets.length} planets; 55 Cnc: ${dup.join(', ')}`);
  check('tallyTable: minTimes keeps planets with that many timed transits', tt.length > 10 && tt.every((r) => r.transit_times >= 200), `${tt.length} planets with 200 or more`);
} else console.log('skip the built tally: public/archive/tally.json not here');
// a star the NASA snapshot does not hold, or holds under another name, from the Exoplanet Encyclopaedia's copy (issue #38)
{
  const euFile = new URL('../public/catalog-eu/planets.json', import.meta.url);
  if (existsSync(euFile)) {
    const eu = JSON.parse(readFileSync(euFile, 'utf8')), at = (n) => encyclopaediaStar(eu, n);
    const c = at('55 Cnc A'), cb = at('55 Cnc Ab'), rho = at('rho1 Cnc'), h = at('HD 74014'), w = at('WASP-143 b');
    // 55 Cnc: RA 08h52m35.8s, Dec +28°19'51" (SIMBAD, J2000)
    check('encyclopaediaStar: a star, a planet, another name; J2000 position (55 Cnc against SIMBAD within 2"); none for an unknown name',
      c && cb && rho && c.star === '55 Cnc A' && cb.star === c.star && rho.star === c.star && angSep(c.ra, c.dec, 133.1492, 28.3308) < 2 && h && h.star === 'HD 74014' && w && w.planets.includes('WASP-143 b') && at('Not A Star 9') === null,
      `55 Cnc A at ${c && c.ra.toFixed(4)}, ${c && c.dec.toFixed(4)}; HD 74014 at ${h && h.ra.toFixed(3)}, ${h && h.dec.toFixed(3)}`);
  } else console.log('skip encyclopaediaStar: public/catalog-eu/planets.json not here');
}
let threw = false; try { readTally({ format: 'x' }); } catch { threw = true; }
check('readTally refuses other files', threw && TALLY_FORMAT === 'esl-archive-tally');
process.exit(ok ? 0 : 1);
