// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The transit search for scripts (src/core/searchapi.js), shared by the MCP tools transit_search and
// transit_characterize, Python's esl.transit_search and the Photometry page: preparation (trend out, transits kept),
// the depth measured again with the transits masked from the trend, the JSON it returns, the verdicts, the choice of
// TESS light curves on MAST and a FITS file read from base64 (as Python hands it over).
import { readFileSync } from 'node:fs';
import { prepareForSearch, searchLightCurve, characterizeSignal, signalSummary, thinSpectrum, pickLightCurves, mastRequests, base64Bytes, tessPartFromFits, searchWindow, cleanSpectrum, residualClean } from '../src/core/searchapi.js';
import { centralDuration, characterize } from '../src/core/transitsearch.js';
import { synth } from './transitsearch_data.mjs';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const S = [[0, 27], [27.5, 54]], P1 = { per: 4.31, t0: 1.9, depth: 1200e-6, dur: centralDuration(4.31) * 0.9 };

// ---- preparation: a stellar trend out, the transit kept ----
{
  const { t, f } = synth({ seed: 51, sectors: S, planets: [P1] }), trended = Float64Array.from(f, (v, i) => 1000 * v * (1 + 0.004 * Math.sin(t[i] / 1.3)));
  const flat = characterize(t, f, { per: P1.per, t0: P1.t0, dur: P1.dur }), r = characterizeSignal({ t, f: trended }, { period: P1.per, t0: P1.t0 });
  check('prepare: a 0.4% stellar trend (8-d period) on flux of any scale is taken out; the depth found with the transits masked from the trend is within 6% of the depth in the light curve without a trend',
    Math.abs(r.signal.depth_ppm / (flat.depth * 1e6) - 1) < 0.06, `${r.signal.depth_ppm} ppm against ${(flat.depth * 1e6).toFixed(1)} (injected 1200 ppm, template fit); window ${r.window_days} d`);
  // a 2% eclipse is a dip, not an outlier; a 2% spike is
  const T = Float64Array.from({ length: 20000 }, (_, i) => i * (2 / 1440)), F = Float64Array.from(T, (x) => 1 + (Math.abs(x - 10) < 0.05 ? -0.02 : 0) + (Math.abs(x - 15) < 0.003 ? 0.02 : 0));
  const L = prepareForSearch([{ t: T, f: F }], { window: 0.75 }), at = (x) => L.t.findIndex((y) => Math.abs(y - x) < 1e-6);
  check('prepare: upward outliers clipped, dips kept (a 2% eclipse is not clipped, a 2% spike is)', at(10) >= 0 && at(15) < 0, `${L.parts[0].clipped} clipped`);
}

// ---- the search: two planets matched to their known ephemerides; JSON ----
{
  const P2 = { per: 9.12, t0: 3.3, depth: 1800e-6, dur: centralDuration(9.12) * 0.9 };
  const { t, f } = synth({ seed: 52, sectors: S, planets: [P1, P2] });
  const r = searchLightCurve({ t, f }, { known: [{ name: 'X b', period: 4.31, t0: 1.9 }, { name: 'X c', period: 9.12, t0: 3.3, duration_hours: P2.dur * 24 }] });
  const txt = JSON.stringify(r), back = JSON.parse(txt);
  check('search: both planets found, each matched to its known ephemeris, both planet candidates; the known ones refitted there',
    r.found.length === 2 && r.found.every((s) => s.known && s.verdict === 'planet candidate') && new Set(r.found.map((s) => s.known.name)).size === 2 && r.known.every((k) => k.snr > 10),
    r.found.map((s) => `${s.known && s.known.name}: P ${s.period} SNR ${s.snr} ${s.depth_ppm} ppm (${s.verdict})`).join('; ') + `; ${(r.ms / 1000).toFixed(1)} s`);
  check('search: the result is plain JSON (no typed arrays, no NaN), with a thinned spectrum and a fold per signal', back.found.length === 2 && !/NaN|Infinity/.test(txt) && Array.isArray(back.spectrum.periods) && back.spectrum.periods.length <= 1500 && back.folds.length === 2 && back.folds[0].transit.hours.length > 20,
    `${(txt.length / 1024).toFixed(0)} kB; spectrum ${back.spectrum.periods.length} of ${r.trial_periods} periods`);
  { // the periodogram without the aliases: the search's last spectrum (both planets' transits out), the two peaks kept
    const sp = r.spectrum, near = (i) => r.found.some((s) => Math.abs(sp.periods[i] / s.period - 1) < 0.02), mx = (y, own) => y.reduce((m, v, i) => (near(i) === own ? Math.max(m, v) : m), 0);
    const med = (y) => { const v = y.filter((_, i) => !near(i)).sort((a, b) => a - b); return v[v.length >> 1]; }, strong = sp.aliases.filter((a) => a.snr > 10);
    check('periodogram without aliases: the peaks at simple ratios of the two periods are listed and gone, the planets\' own peaks stay, the rest falls to the noise',
      sp.clean_method === 'residual' && strong.length >= 4 && mx(sp.snr, false) > 15 && mx(sp.snr_clean, false) < 7.1 && mx(sp.snr_clean, true) === mx(sp.snr, true) && med(sp.snr_clean) < 0.6 * med(sp.snr) && sp.snr_clean.length === sp.snr.length,
      `${sp.aliases.length} alias peaks (${strong.length} above SNR 10: ${strong.slice(0, 4).map((a) => `${a.period.toFixed(3)} d = ${a.ratio} of signal ${a.signal + 1}, SNR ${a.snr}`).join('; ')}); strongest peak away from the planets ${mx(sp.snr, false).toFixed(1)} → ${mx(sp.snr_clean, false).toFixed(1)}; median ${med(sp.snr).toFixed(1)} → ${med(sp.snr_clean).toFixed(1)}`);
    const comb = cleanSpectrum({ periods: sp.periods, snr: sp.snr }, r.found, r.span_days);
    check('the same from the comb alone (no second spectrum): every listed alias is lowered, nothing else is touched', comb.clean_method === 'comb' && comb.aliases.length === sp.aliases.length && comb.snr_clean.every((v, i) => v <= sp.snr[i]) && comb.snr_clean.filter((v, i) => v < sp.snr[i]).length < 0.5 * sp.snr.length && mx(comb.snr_clean, true) === mx(sp.snr, true),
      `${comb.snr_clean.filter((v, i) => v < sp.snr[i]).length} of ${sp.snr.length} points lowered`);
  }
  const th = thinSpectrum({ periods: Float64Array.from({ length: 10000 }, (_, i) => 1 + i / 1000), snr: Float64Array.from({ length: 10000 }, (_, i) => (i === 4321 ? 50 : 1)), sde: new Float64Array(10000) }, 500);
  check('thinSpectrum: at most n points, the highest in each bin (a one-period peak survives)', th.periods.length <= 500 && th.snr.includes(50), `${th.periods.length} points`);
}

// ---- verdicts ----
{
  const D = centralDuration(5.6) * 0.8, { t, f } = synth({ seed: 81, sectors: S, planets: [{ per: 5.6, t0: 1, depth: 3000e-6, dur: D }, { per: 5.6, t0: 3.8, depth: 1800e-6, dur: D }] });
  const r = searchLightCurve({ t, f }, { max_planets: 1, flatten: false }), s = r.found[0];
  const one = signalSummary({ per: 3, t0: 0, dur: 0.1, depth: 1e-3, err: 1e-4, snr: 10, snr_robust: 1, beta: 1, transits: 2, flags: ['single event: one transit carries 98% of the SNR²'], per_transit: [] });
  check('verdicts: an eclipsing binary found at half its period is \'eclipsing binary?\' with the odd/even reason; a single event is \'single event\'', s && s.verdict === 'eclipsing binary?' && s.reasons.some((x) => /odd\/even/.test(x)) && one.verdict === 'single event',
    `${s && s.verdict} (${s && s.reasons[0]})`);
}

// ---- TESS light curves on MAST: the requests, the choice of one per sector; a FITS file from base64 ----
{
  const rows = [
    { productFilename: 'tess2019006130736-s0007-0000000259377017-0131-s_lc.fits', dataURI: 'mast:TESS/a', size: 2e6 },
    { productFilename: 'hlsp_qlp_tess_ffi_s0007-0000000259377017_tess_v01_llc.fits', dataURI: 'mast:HLSP/b', size: 1e5 },
    { productFilename: 'hlsp_qlp_tess_ffi_s0034-0000000259377017_tess_v01_llc.fits', dataURI: 'mast:HLSP/c', size: 1e5 },
    { productFilename: 'hlsp_tess-spoc_tess_phot_0000000259377017-s0034_tess_v1_lc.fits', dataURI: 'mast:HLSP/d', size: 3e5 },
    { productFilename: 'tess2019006130736-s0007-0000000259377017-0131-s_tp.fits', dataURI: 'mast:TESS/e', size: 9e7 },
  ];
  const p = pickLightCurves(rows), q = pickLightCurves(rows, { sectors: [34] });
  check('MAST: one light curve per sector, SPOC 2 min over QLP and TESS-SPOC over QLP; pixel files left out; sectors chosen; the TIC id without its prefix',
    p.length === 2 && p[0].author === 'SPOC' && p[1].author === 'TESS-SPOC' && q.length === 1 && q[0].sector === 34 && mastRequests.observations('TIC 259377017').params.filters[0].values[0] === '259377017',
    p.map((x) => `S${x.sector} ${x.author} ${x.cadence} s`).join(', '));
  const buf = readFileSync(new URL('./data/lc_tess_small.fits', import.meta.url)), b64 = buf.toString('base64');
  const same = base64Bytes(b64), eq = same.length === buf.length && same.every((v, i) => v === buf[i]);
  const part = await tessPartFromFits(b64, 'tess2019198215352-s0014-0000000025155310-0150-s_lc.fits');
  check('base64 decoded as Node decodes it; a TESS light-curve FITS read from base64 (as Python hands it over): BJD_TDB times, flux, the sector', eq && part.t.length > 100 && part.t[0] > 2458000 && part.sector === 14 && part.author === 'SPOC',
    `${part.t.length} points from ${part.t[0].toFixed(3)}, sector ${part.sector} ${part.author}`);
  check('searchWindow: three times the longest transit searched for, 0.5 to 1.5 d', searchWindow(30, 1) <= 1.5 && searchWindow(1, 1) === 0.5 && Math.abs(searchWindow(30, 1) - 3 * centralDuration(30)) < 1e-12 && searchWindow(100, 1) === searchWindow(30, 1), `${searchWindow(30, 1).toFixed(3)} d at 30 d (and beyond), 0.5 d at 1 d`);
}
// ---- the residual periodogram without aliases (residualClean) ---------------------------------------------------------------
{
  // a made spectrum: a flat floor, what is left of a known planet at 5 d with its aliases at 2.5, 7.5 and 10 d, a dip at
  // 3.3 d with its alias at 6.6 d, and an unrelated peak at 4.1 d; after the dip is subtracted (step 2) its alias is gone
  const n = 1500, periods = Array.from({ length: n }, (_, i) => 0.5 * (30 / 0.5) ** (i / (n - 1))), bump = (p, h) => (x) => h * Math.exp(-0.5 * ((x / p - 1) / 0.003) ** 2);
  const mk = (list) => periods.map((x) => 3 + list.reduce((s, f) => s + f(x), 0)), at = (snr, p) => { let b = 0; periods.forEach((x, i) => { if (Math.abs(x / p - 1) < Math.abs(periods[b] / p - 1)) b = i; }); return snr[b]; };
  const kn = [bump(5, 5), bump(2.5, 4), bump(7.5, 4), bump(10, 4)], step1 = mk([...kn, bump(3.3, 6), bump(6.6, 4), bump(4.1, 5)]), step2 = mk([...kn, bump(4.1, 5)]);
  const R = { rho: 1, span: 400, masked: [{ name: 'b', period: 5 }], spectrum: { periods, snr: step1 }, iterations: [{ step: 1, label: 'b removed', removed: null, snr: step1 }, { step: 2, label: 'P 3.300 d removed', removed: { per: 3.3, t0: 1, dur: 0.1, depth: 1e-3, snr: 6 }, snr: step2 }] };
  const c = residualClean(R), s = c.snr_clean, kinds = new Set(c.aliases.map((a) => a.kind));
  check('residualClean: the aliases of what is left of a known planet (2.5, 7.5, 10 d of a 5 d planet) and of a subtracted dip (6.6 d of 3.3 d) fall to the floor, the dip\'s own peak, the planet\'s own period and an unrelated peak stay, and the list names both kinds',
    [2.5, 7.5, 10, 6.6].every((p) => at(s, p) < 3.6) && at(s, 3.3) > 8.5 && at(s, 4.1) > 7.5 && at(s, 5) > 7.5 && c.clean_method === 'residual+comb' && kinds.has('known planet') && kinds.has('dip') && c.aliases.some((a) => a.of === 3.3 && a.ratio === '2/1'),
    `at 2.5, 7.5, 10, 6.6 d: ${[2.5, 7.5, 10, 6.6].map((p) => at(s, p).toFixed(1)).join(', ')} (were ${[2.5, 7.5, 10, 6.6].map((p) => at(step1, p).toFixed(1)).join(', ')}); kept 3.3, 4.1, 5 d: ${[3.3, 4.1, 5].map((p) => at(s, p).toFixed(1)).join(', ')}; ${c.clean_method}`);
  const only = residualClean({ ...R, iterations: [R.iterations[0]] });
  check('with no dip subtracted only the comb of the known planets is applied (the dip\'s alias stays); without a spectrum, or with nothing known and nothing subtracted, there is nothing to clean',
    only.clean_method === 'comb' && at(only.snr_clean, 6.6) > 6.5 && at(only.snr_clean, 2.5) < 3.6 && residualClean({}) === null && residualClean({ spectrum: { periods, snr: step1 }, masked: [], iterations: [] }) === null);
}
process.exit(ok ? 0 : 1);
