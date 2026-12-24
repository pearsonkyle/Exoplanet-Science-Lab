// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A system of the ESL survey (the file tools/survey/compile.mjs writes, shown by the page survey/) as text: the facts
// the page presents, one per line (what a language model summarising the page is given, and what its numbers are
// checked against), and a short report in Markdown with the sections of a paper. No DOM, no network.
//
// Nothing is computed here: every number is one the survey's stages wrote. Flags and matching table cells are
// candidates for follow-up and are written as such.

import { prominentDips, shapeSetAside } from './survey.js';
const fin = Number.isFinite;
const sg = (v, n = 3) => (fin(v) ? String(+Number(v).toPrecision(n)) : '?');
/** "0.0850 +0.0012 −0.0011" from { median, lo, hi } (two significant figures of the smaller error). */
export function pmText(q, unit = '') {
  if (!q || !fin(q.median)) return '?';
  const up = q.hi - q.median, dn = q.median - q.lo, e = Math.min(Math.abs(up) || Infinity, Math.abs(dn) || Infinity);
  if (!fin(e) || e <= 0) return sg(q.median, 6) + unit;
  const d = Math.max(0, Math.min(9, 1 - Math.floor(Math.log10(e)))), f = (x) => x.toFixed(d);
  return (f(up) === f(dn) ? `${f(q.median)} ± ${f(up)}` : `${f(q.median)} +${f(up)} −${f(dn)}`) + unit;
}
/** pmText with a dash where there is no value (tables on the pages). */
export const pm = (q, unit = '') => (q && fin(q.median) ? pmText(q, unit) : '—');
const rng = (a, n = 3) => (sg(a[0], n) === sg(a[1], n) ? sg(a[0], n) : `${sg(a[0], n)} to ${sg(a[1], n)}`);
const okFit = (P) => (P.fit && P.fit.status === 'ok' ? P.fit : null), okTiming = (P) => (P.timing && P.timing.status === 'ok' ? P.timing : null);

/** The facts of a system, grouped: { star: [..], planets: [{ name, lines }], search: [..], followup: [..] }. */
export function systemFacts(S) {
  const star = [], planets = [], search = [], followup = [], sp = S.star && S.star.parameters;
  if (sp) {
    star.push(`Effective temperature ${pmText(sp.teff, ' K')}, radius ${pmText(sp.rstar, ' R☉')}, luminosity ${pmText(sp.lum, ' L☉')}, distance ${pmText(sp.dist_pc, ' pc')} (fit of ${(S.star.bands || []).length} magnitudes to PHOENIX models with the Gaia parallax; χ² ${sg(S.star.chi2)})`);
    const c = S.star.catalogue; if (c && fin(c.teff)) star.push(`Catalogue values for comparison: ${sg(c.teff, 4)} K, ${sg(c.rad, 3)} R☉`);
  }
  for (const P of S.planets || []) {
    const L = [], f = okFit(P), t = okTiming(P);
    if (P.candidate_of_tess) L.push('A TESS candidate (TOI), not a confirmed planet');
    if (f) {
      const p = f.parameters;
      L.push(`Fit of ${f.windows} transits (${f.points} points) together: Rp/R★ ${pmText(p.rprs)}, depth ${pmText(p.depth_ppm, ' ppm')}, inclination ${pmText(p.inc, '°')}, impact parameter ${pmText(p.b)}, duration ${pmText(p.t14_h, ' h')}, a/R★ ${pmText(p.ars)} (from Kepler's law, not fitted)`);
      L.push(`Period ${pmText(p.per, ' d')}, mid-transit ${p.t0_last ? `of the latest transit ${pmText(p.t0_last, ' BJD_TDB')}` : pmText(p.t0, ' BJD_TDB')}${f.converged === false ? '; the sampler did not converge' : ''}`);
      const I = f.individual && f.individual.status === 'ok' && f.individual.n >= 2 ? f.individual.parameters : null, ms = (q, u = '') => (q && Number.isFinite(q.median) ? `${sg(q.median)} (scatter ${sg(q.scatter)})${u}` : '—');
      if (I) L.push(`Each of ${f.individual.n} transits fitted on its own, median of the fits: Rp/R★ ${ms(I.rprs)}, depth ${ms(I.depth_ppm, ' ppm')}, inclination ${ms(I.inc, '°')}, impact parameter ${ms(I.b)}, duration ${ms(I.t14_h, ' h')}`);
    }
    if (t) {
      const e = t.ephemeris;
      L.push(`${t.n} transit times in ${t.sectors} TESS sector${t.sectors > 1 ? 's' : ''} over ${sg(t.span_days, 4)} d: period ${e.per.toFixed(7)} ± ${e.per_err.toExponential(1)} d, ${Number.isFinite(e.t0_last) ? `T0 of the latest transit (epoch 0) ${e.t0_last.toFixed(5)} ± ${e.t0_last_err.toFixed(5)}` : `T0 ${e.t0.toFixed(5)} ± ${e.t0_err.toFixed(5)}`} BJD_TDB, O−C scatter ${sg(t.rms_min)} min against a median error of ${sg(t.median_err_min)} min (reduced χ² ${sg(e.chi2r)})`);
      if (t.quadratic) L.push(`Period change ${sg(t.quadratic.dPdt_ms_yr)} ± ${sg(t.quadratic.err_ms_yr)} ms/yr (ΔBIC ${sg(t.quadratic.d_bic)} against a constant period)`);
      if (t.periodic) L.push(`Strongest period in O−C: ${sg(t.periodic.period_days, 4)} d, ${sg(t.periodic.amp_min)} ± ${sg(t.periodic.amp_err_min)} min, false-alarm probability ${sg(t.periodic.fap, 2)}${t.periodic.alias_risk ? ' (near the spacing of the sectors: may be an alias)' : ''}`);
      if ((t.flags || []).length) L.push(`Timing flags: ${t.flags.join('; ')} (candidates for follow-up, not detections)`);
    } else if (P.timing) L.push(`${P.timing.n} transit time${P.timing.n === 1 ? '' : 's'}: too few for an ephemeris`);
    const sh = P.shallow && P.shallow.mode ? P.shallow : null, F = sh && sh.fold;
    if (F) L.push(`Too shallow to time one transit. Folded at one period (${F.per.toFixed(6)} d): ${sg(F.depth * 1e6)} ± ${sg(F.err * 1e6, 2)} ppm, SNR ${sg(F.snr)} over ${F.transits} transits; the same search at other phases reaches SNR ${sg(F.control_snr)}`);
    if (sh && sh.mode === 'sectors' && sh.ephemeris) {
      const e = sh.ephemeris, per = sh.sectors.map((r) => r.per);
      L.push(`Its transits do not keep one period: each of ${sh.n_sectors} TESS sectors searched for its own period and phase near the catalogue's, ${sh.detected} above the same search at neighbouring periods (largest SNR there ${sg(sh.threshold)}); local periods ${Math.min(...per).toFixed(3)} to ${Math.max(...per).toFixed(3)} d`);
      L.push(`Mean period through ${e.n} sectors' mid-times ${e.per.toFixed(6)} ± ${e.per_err.toFixed(6)} d${e.ttv ? `, with O−C following a sinusoid of ${sg(e.ttv.period_days, 4)} d (${e.ttv.from}) of half-amplitude ${sg(e.ttv.amp_min)} min and a scatter of ${sg(e.rms_min)} min about it` : `, O−C scatter ${sg(e.rms_min)} min`}${e.ambiguous ? '; the number of orbits across the gaps between seasons is not settled' : ''}`);
      if (f && f.stacked) L.push('The fit above is of the transits stacked at those local times, which are chosen on the same data: its depth is biased high');
    } else if (sh && sh.mode === 'folded') L.push(`The fit${f && f.stacked ? ' above' : ''} is of all transits at that one period (${sh.detected} of ${sh.n_sectors} sectors searched on their own are above their control); timing variations are not measured`);
    else if (sh) L.push(`Not recovered: neither the fold nor the sectors searched on their own (${sh.detected} of ${sh.n_sectors} above their control) are detections, and nothing of our own is fitted`);
    const c = P.companion_estimate;
    if (c) {
      if (c.terms[0]) L.push(`O−C fitted by ±${sg(c.terms[0].amp_min)} min every ${sg(c.terms[0].period_days, 4)} d${c.terms[1] ? ` and ±${sg(c.terms[1].amp_min)} min every ${sg(c.terms[1].period_days, 4)} d` : ''}; scatter ${sg(c.rms_line_min)} min before, ${sg(c.rms_fit_min)} min after`);
      L.push(c.cells ? `Outer companions on circular orbits that would give that amplitude and period (table of three-body simulations, ${c.cells} cells in ${c.groups} group${c.groups > 1 ? 's' : ''}; starting bounds, not a measurement): ${c.modes.map((m) => `period ${rng(m.period_days, 4)} d (ratio ${rng(m.ratio, 4)}), ${rng(m.mass_mjup)} M_Jup`).join('; ')}`
        : `No outer companion on a circular orbit at period ratios ${c.covers.ratio[0]} to ${c.covers.ratio[1]} gives that amplitude and period`);
    }
    if (c && c.known && c.known.length) L.push(`Known planets of the system against that timing: ${c.known.map((o) => `${o.name} at ${sg(o.period_days, 4)} d (ratio ${sg(o.ratio, 3)})${o.inner ? ', inner' : o.circular_amp_min !== undefined ? `, ±${sg(o.circular_amp_min)} min if its orbit were circular${o.eccentric_amp_min !== undefined ? ` and ±${sg(o.eccentric_amp_min)} min with its eccentricity (e = ${o.ecc}; table of eccentric companions, one orientation)` : o.ecc > 0.05 ? ` (it is eccentric, e = ${o.ecc})` : ''}` : ''}`).join('; ')}`);
    planets.push({ name: P.name, lines: L });
  }
  const s = S.search;
  if (s) {
    search.push(`Transit search of ${s.points} points in sectors ${s.sectors.join(', ')}: ${s.found.length} signal${s.found.length === 1 ? '' : 's'} above the threshold (SNR 7.1), ${s.new.length} not matched to a known planet or candidate`);
    for (const x of s.new.map((i) => (typeof i === 'number' ? s.found[i] : i)).filter(Boolean)) search.push(`Unmatched signal: period ${sg(x.per, 6)} d, depth ${sg(x.depth * 1e6)} ppm, SNR ${sg(x.snr)}${x.verdict ? `, ${x.verdict}` : ''} (a candidate, not vetted)`);
  }
  const fu = S.followup, r = fu && fu.residual, d = fu && fu.dynamics;
  if (r) {
    const shaped = (r.peaks || []).filter((p) => !shapeSetAside(p, r)), flagged = shaped.filter((p) => p.flag === 'candidate'), thr = shaped.filter((p) => p.flag === 'threshold'), rep = flagged.filter((p) => p.repeats);
    followup.push(`Residual search with ${(r.masked || []).map((m) => m.name).join(', ') || 'no planet'} subtracted at each transit's own mid-time: ${thr.length} dip${thr.length === 1 ? '' : 's'} at the threshold, ${flagged.length} flagged from SNR ${r.threshold ? r.threshold.flag_snr : 4} (the periodogram's noise floor is SNR ${sg(r.floor_snr)}), ${rep.length} of them seen in two seasons or more`);
    for (const p of prominentDips(r).slice(0, 2)) followup.push(`Prominent dip at ${sg(p.per, 5)} d (mid-transit ${sg(p.t0, 10)} BJD_TDB, duration ${sg(p.dur * 24)} h): to follow up with its transits, an ephemeris, a global fit and an N-body analysis (a candidate, not a detection)`);
    for (const p of [...thr, ...rep].slice(0, 4)) followup.push(`Dip at ${sg(p.per, 5)} d: depth ${sg(p.depth * 1e6)} ppm, SNR ${sg(p.snr)}, ${p.flag === 'threshold' ? 'at the threshold' : 'flagged, inside the noise floor'} (not a detection)`);
  }
  if (d) {
    for (const x of d.ttv || []) if (x.status === 'ok') followup.push(`${x.planet}: the catalogue's planets integrated as an N-body system give timing variations of ±${sg(x.simulated.half_amplitude_min)} min; measured ±${sg(x.measured.half_amplitude_min)} min (${x.measured.n} times)`);
    if (d.rv && d.rv.points) followup.push(`Archive radial velocities: ${d.rv.points} points over ${sg(d.rv.span_days, 4)} d`);
    if (d.stability && d.stability.known) followup.push(`The catalogued system is ${d.stability.known.stable === true ? 'stable' : d.stability.known.stable === false ? 'unstable' : 'undecided'} by the criteria applied`);
  }
  return { star, planets, search, followup };
}

/** The same facts as one text block (for a language model, and for checking the numbers of its answer). */
export function factsText(S) {
  const F = systemFacts(S), L = [`SYSTEM ${S.host} (TIC ${S.tic}); ESL survey ${S.version || ''}, built ${S.built || '?'}`];
  if (F.star.length) L.push('STAR', ...F.star.map((x) => '- ' + x));
  for (const P of F.planets) L.push(`PLANET ${P.name}`, ...P.lines.map((x) => '- ' + x));
  if (F.search.length) L.push('TRANSIT SEARCH', ...F.search.map((x) => '- ' + x));
  if (F.followup.length) L.push('FOLLOW-UP', ...F.followup.map((x) => '- ' + x));
  return L.join('\n');
}

const mdTable = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/**
 * The system as a short paper in Markdown. opt: { date (ISO, for the title block), site (the site's address, for
 * links), summary (an abstract written elsewhere, e.g. by a language model; else one is assembled from the facts),
 * summaryBy (who wrote it, named in the text) }.
 */
export function systemReport(S, opt = {}) {
  const F = systemFacts(S), site = (opt.site || 'https://exoplanet.science/').replace(/\/?$/, '/'), P = S.planets || [], out = [];
  const flagged = P.filter((p) => okTiming(p) && (p.timing.flags || []).length), fits = P.filter(okFit), nTimes = P.reduce((n, p) => n + ((p.timing && p.timing.n) || 0), 0);
  out.push(`# ${S.host}: transit photometry, timing and follow-up from the ESL survey`, '', `TIC ${S.tic} · Exoplanet Science Lab survey ${S.version || ''} · results built ${S.built || '?'}${opt.date ? ` · written ${opt.date}` : ''}`, '');
  const auto = `We present the Exoplanet Science Lab survey's results for ${S.host}: ${P.length} planet${P.length === 1 ? '' : 's'} or candidate${P.length === 1 ? '' : 's'} (${P.map((p) => p.name).join(', ')}) with ${nTimes} transit times measured in TESS light curves`
    + `${fits.length ? `, ${fits.length} global fit${fits.length > 1 ? 's' : ''} of all transits` : ''}${F.star.length ? ', the host star from its spectral energy distribution' : ''}${S.search ? ', a transit search of the whole light curve' : ''}${S.followup ? ' and a follow-up of the residuals and dynamics' : ''}. `
    + (flagged.length ? `${flagged.map((p) => p.name).join(', ')} ${flagged.length > 1 ? 'have' : 'has'} flagged timing (${[...new Set(flagged.flatMap((p) => p.timing.flags))].join('; ')}): ${flagged.length > 1 ? 'candidates' : 'a candidate'} for follow-up, not a detection of a companion. ` : 'No planet has flagged timing. ')
    + (S.search ? `The search finds ${S.search.new.length} signal${S.search.new.length === 1 ? '' : 's'} not matched to a known planet or candidate.` : '');
  out.push('## Abstract', '', opt.summary ? String(opt.summary).trim() : auto, '');
  if (opt.summary) out.push(`*Abstract written by ${opt.summaryBy || 'a language model'} from the numbers below; numbers in it that are not in this report are listed at the end.*`, '');
  out.push('## 1. Data', '', `TESS light curves of TIC ${S.tic} from MAST${S.search ? ` (sectors ${S.search.sectors.join(', ')}; ${S.search.points.toLocaleString('en')} points)` : ''}; magnitudes from Gaia DR3, 2MASS and AllWISE through VizieR; published elements from the NASA Exoplanet Archive${S.followup && S.followup.dynamics && S.followup.dynamics.rv && S.followup.dynamics.rv.points ? '; radial velocities from the public archives' : ''}.`, '');
  out.push('## 2. Methods', '', [
    'Each transit is timed on its own with the transit\'s shape held fixed; a straight line in epoch gives the ephemeris, and the residuals are searched for a period change and a periodic term.',
    'All transits of a planet are then fitted together by nested sampling, with a/R★ from Kepler\'s law and the star\'s mass and radius under priors.',
    'The star comes from a fit of its magnitudes to PHOENIX model spectra with the Gaia parallax.',
    'The light curve is searched for periodic transits (a periodogram of transit signal-to-noise with red noise, vetting rules and a neural network that reads period aliases).',
    'For the follow-up, each known planet\'s mean transit is subtracted at every transit\'s own mid-time and the search is repeated; the catalogue\'s planets are integrated as an N-body system and compared with the measured timing.',
    'For flagged timing, the O−C is reduced to two sinusoids and looked up in a table of 219,504 three-body simulations, which gives the outer companions that could cause it: starting bounds for a fit.',
  ].join(' '), '', `Details and validation: ${site}docs/guide/validation, ${site}docs/guide/transit-search, ${site}docs/guide/ttv-table.`, '');
  out.push('## 3. Results', '');
  if (F.star.length) out.push('### Host star', '', ...F.star.map((x) => `- ${x}`), '');
  if (fits.length) out.push('### Planets', '', mdTable(['Planet', 'Rp/R★', 'Depth (ppm)', 'Inclination (°)', 'b', 'T14 (h)', 'a/R★', 'Period (d)'], fits.map((p) => { const q = p.fit.parameters; return [p.name, pmText(q.rprs), pmText(q.depth_ppm), pmText(q.inc), pmText(q.b), pmText(q.t14_h), pmText(q.ars), pmText(q.per)]; })), '');
  const timed = P.filter(okTiming);
  if (timed.length) out.push('### Transit timing', '', mdTable(['Planet', 'Transits', 'Period (d)', 'T0, latest transit (BJD_TDB)', 'O−C scatter (min)', 'Median error (min)', 'Flags'], timed.map((p) => { const t = p.timing, e = t.ephemeris; return [p.name, t.n, `${e.per.toFixed(7)} ± ${e.per_err.toExponential(1)}`, Number.isFinite(e.t0_last) ? `${e.t0_last.toFixed(5)} ± ${e.t0_last_err.toFixed(5)}` : `${e.t0.toFixed(5)} ± ${e.t0_err.toFixed(5)}`, sg(t.rms_min), sg(t.median_err_min), (t.flags || []).join('; ') || 'none']; })), '');
  for (const p of P) { const c = p.companion_estimate; if (!c || !c.cells) continue;
    out.push(`### A companion that would give ${p.name}'s timing`, '', `O−C: ${c.terms.map((t) => `±${sg(t.amp_min)} min every ${sg(t.period_days, 4)} d`).join(' and ')}. Outer companions on circular orbits with that amplitude and period:`, '', mdTable(['Period ratio', 'Period (d)', 'Mass (M_Jup)', 'Mass (M⊕)'], c.modes.map((m) => [rng(m.ratio, 4), rng(m.period_days, 4), rng(m.mass_mjup), rng(m.mass_mearth)])), '', 'These are where to start an N-body fit, not a measurement, and do not show that a companion exists.', ''); }
  if (F.search.length) out.push('### Transit search', '', ...F.search.map((x) => `- ${x}`), '');
  if (F.followup.length) out.push('### Follow-up', '', ...F.followup.map((x) => `- ${x}`), '');
  out.push('## 4. Caveats', '', '- Timing flags, dips under the detection threshold and companions from the look-up table are candidates for follow-up, not detections.', '- TESS seasons are years apart: a period in O−C near their spacing can be an alias.', '- The look-up table holds one outer companion on a circular, coplanar orbit; an eccentric, inner or second companion is not in it.', '- Errors are formal; where the reduced χ² of an ephemeris is above 1 its errors were scaled.', '');
  const slug = String(S.host).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), first = P[0] ? P[0].name : S.host;
  out.push('## 5. Reproduce', '', `- This page: ${site}survey/${slug}/`, `- Times: \`node tools/tess/tess_times.mjs --planets "${first}"\`, then \`node tools/survey/timing.mjs\`; fit: \`node tools/survey/fit.mjs\`; search and follow-up: \`node tools/survey/search.mjs\`, \`node tools/survey/followup.mjs\`; this file's source: \`node tools/survey/compile.mjs\`.`,
    `- MCP: \`tess_windows\`, \`find_transit_times\`, \`ttv_companion_estimate {"name": "${first}"}\`, \`transit_residual_search\`, \`system_dynamics\`.`, `- Python: \`esl.tess_product("${first}")\`, \`t, err, _ = esl.find_transit_times("${first}").pick()\`, \`esl.ttv_companion_estimate(t, err, per=..., mstar=...)\`.`, '');
  out.push('## References', '', 'Work that uses these results must cite the three papers by Pearson below (a condition of the project\'s licence). BibTeX: https://exoplanet.science/attribution/all.bib', '', '- Ricker, G. R., et al. 2015, JATIS 1, 014003 (TESS)', '- Gaia Collaboration 2023, A&A 674, A1 (Gaia DR3)', '- Husser, T.-O., et al. 2013, A&A 553, A6 (PHOENIX)', '- Lithwick, Y., Xie, J., & Wu, Y. 2012, ApJ 761, 122 (timing variations near resonance)', '- Pearson, K. A., Palafox, L., & Griffith, C. A. 2018, MNRAS 474, 478 (transits found with neural networks)', '- Pearson, K. A. 2019, AJ 158, 243 (companions from timing with N-body simulations)', '- Pearson, K. A., et al. 2022, AJ 164, 178 (ephemerides from joint fits)', `- Exoplanet Science Lab, ${site}`, '');
  return out.join('\n');
}
