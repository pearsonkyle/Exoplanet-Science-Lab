// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The Star page's card "Rotation from TESS": the star's SPOC and TESS-SPOC light curves read from MAST's bucket when
// asked (PDCSAP, one file per sector), the planets' transits masked, and the rotation of each sector
// (src/core/rotation.js tessRotation: Lomb-Scargle with an autocorrelation check, a period only where two sectors
// agree). ZTF, which IRSA serves without a CORS header, comes from the ESL survey's record of a planet host in the data
// repository (tools/survey/rotation.mjs: rotation.json and ztf_nights.csv.gz, the nights it was measured on).
// What can be trusted: docs/guide/validation.md "Rotation from TESS and ground surveys".
import { siteRoot } from '../site/nav.js';
import { now } from '../site/clock.js';
import { tessRotation, segmentsFrom, TESS_ROTATION_AUTHORS } from '../core/rotation.js';
import { transitMask } from '../core/lcprep.js';
import { planetsForMask, partFromLcFits } from '../photometry/prep.js';
import { resolveTarget, tessProducts, chooseProducts, fetchBytes, BUCKET } from '../photometry/mast.js';
import { fitCanvas } from '../photometry/plots.js';
import { saveFile, canvasToPNG } from '../ui/export.js';
import { SPEC_THEME, PRINT_THEME } from '../spectra/plots.js';
import { renderTessRotation } from './plots.js';
import { systemsFile } from '../site/systems.js';

/**
 * Mounts the card into `host`. h: the page's element helper. hostInfo(name): the catalogue's planets and V magnitude of
 * a planet host ({ host, vmag, planets: [{ name, per, tmid, t14, rprs, ars, inc }] }) or null.
 * Returns { setStar({ name }), read, state }.
 */
export function mountTessRotation(host, h, { hostInfo = async () => null } = {}) {
  const R = { name: '', tic: null, info: null, parts: null, res: null, segs: null, survey: null, busy: false, seq: 0 };
  const el = {
    read: h('button', { class: 'btn', id: 'bTessRot', disabled: true, onclick: () => read() }, 'Read the TESS light curves (and the survey\'s ZTF)'),
    status: h('div', { class: 'status', id: 'stTessRot' }),
    cv: h('canvas', { id: 'cvTessRot', role: 'img', 'aria-label': 'TESS light curve of each sector with the transits masked, and the sectors folded at the rotation period' }),
    table: h('div', { id: 'tessRotTable' }),
    zNote: h('p', { class: 'note', id: 'ztfRotNote' }),
    zcv: h('canvas', { id: 'cvZtfRot', role: 'img', 'aria-label': 'ZTF photometry binned per night, one slot per field and season, and the seasons folded at the period' }),
    zTable: h('div', { id: 'ztfRotTable' }),
  };
  host.append(
    h('div', { class: 'bar' }, el.read, h('button', { class: 'btn sm', onclick: () => savePng() }, 'Save figure'), h('button', { class: 'btn sm', onclick: () => saveCsv() }, 'Save CSV')),
    el.status,
    h('div', { class: 'card pad6', id: 'tessRotFigure', style: 'display:none' }, el.cv),
    el.table,
    h('div', { id: 'ztfRot', style: 'display:none' }, h('h3', {}, 'ZTF, from the ESL survey'),
      h('div', { class: 'bar' }, h('button', { class: 'btn sm', onclick: () => saveZtfPng() }, 'Save ZTF figure'), h('button', { class: 'btn sm', onclick: () => saveZtfCsv() }, 'Save ZTF nights (CSV)')),
      el.zNote, h('div', { class: 'card pad6' }, el.zcv), el.zTable),
    h('details', { class: 'card how' }, h('summary', {}, 'What this is, and how far to trust it'),
      h('p', {}, 'The page reads the star\'s TESS light curves from MAST (SPOC at 2 minutes, else TESS-SPOC from the full frames; about 2 MB a sector), masks the known planets\' transits, bins each sector to 30 minutes, clips flares against a running median, and looks for a period in each sector with the Lomb-Scargle periodogram, checked by the autocorrelation. A sector counts as a detection when the periodogram\'s peak power is at least 0.4 and the autocorrelation agrees; the star\'s period is the median of the detections, and it is a measurement only when two sectors agree within 10 %.'),
      h('p', {}, 'The light curves are the pipeline\'s PDCSAP flux, not the survey\'s flattened one (that keeps nothing longer than hours). On eight stars with published periods the page finds six within 5 %; quiet stars give no detection rather than a wrong one, and with the transits left in, a planet\'s orbit can pass for a rotation. One sector lasts 27 days in two orbits of 13.7 days: periods over about 10 days are partly taken out by the pipeline on fainter stars, and over 13 days a sector cannot show a period twice. Injected spots of 0.5 ppt are found at 1 to 11 days, not at 16 or 20. Details: Methods, Validation, "Stellar rotation".'),
      h('p', {}, 'ZTF (Zwicky Transient Facility) photometry from the ground reaches periods TESS cannot, for stars fainter than about V 12 north of −31°. IRSA, which serves it, does not allow a page to read it, so for a planet host the page shows the ESL survey\'s measurement instead: the periods per band and season and the nights they were measured on (binned per night, transits masked), from the survey\'s data repository. ZTF\'s raw tables stay at IRSA.'),
      h('p', {}, 'Data: TESS mission (NASA), from MAST; SPOC and TESS-SPOC light curves.')));

  function setStar({ name }) {
    ++R.seq; Object.assign(R, { name, tic: null, info: null, parts: null, res: null, segs: null, survey: null });
    host.querySelector('#ztfRot').style.display = 'none';
    el.table.innerHTML = ''; el.status.textContent = name ? '' : 'Look a star up, or pick an example.'; el.status.className = 'status';
    host.querySelector('#tessRotFigure').style.display = 'none'; el.read.disabled = !name;
  }

  async function read() {
    if (!R.name || R.busy) return; R.busy = true; el.read.disabled = true; const seq = R.seq;
    const st = (t, c = '') => { if (seq !== R.seq) return; el.status.textContent = t; el.status.className = 'status' + (c ? ' ' + c : ''); };
    readSurvey(seq);
    try {
      st('Finding the star\'s TIC id …');
      const [target, info] = await Promise.all([resolveTarget(R.name, siteRoot()), hostInfo(R.name).catch(() => null)]);
      if (seq !== R.seq) return;
      if (!target.tic) { st(`No TIC id for "${R.name}": the page knows the TIC ids of planet hosts; type "TIC" and the number for another star.`, 'warn'); return; }
      R.tic = target.tic; R.info = info;
      const all = await tessProducts(R.tic, (k, n) => st(`Listing TIC ${R.tic}'s files at MAST: ${k} of ${n} sectors …`));
      if (seq !== R.seq) return;
      const list = chooseProducts(all.filter((p) => p.exptime >= 100), { kind: 'lc', cadence: 'shortest', authors: TESS_ROTATION_AUTHORS }).chosen;
      if (!list.length) { st(`MAST holds no SPOC or TESS-SPOC light curve of TIC ${R.tic}.`, 'warn'); return; }
      const planets = planetsForMask(info?.planets || []), parts = []; let bytes = 0;
      for (const [k, p] of list.entries()) {
        const buf = await fetchBytes(BUCKET + p.key, (n, tot) => st(`Sector ${p.group} (${k + 1} of ${list.length}): ${(n / 1e6).toFixed(1)}${tot ? ` of ${(tot / 1e6).toFixed(1)}` : ''} MB …`));
        if (seq !== R.seq) return; bytes += buf.byteLength;
        try { const P = await partFromLcFits(buf, `S${p.group}`, { flux: 'pdcsap' }); parts.push({ ...P, name: `S${p.group}`, sector: p.group, author: p.author, mask: transitMask(P.t, planets, 1.5) }); } catch (e) { console.warn(p.id, e.message); }
      }
      await new Promise((r) => setTimeout(r, 20));   // let the status paint before the periodograms
      R.parts = parts; R.res = tessRotation(parts, { vmag: info?.vmag ?? null }); R.segs = segmentsFrom(parts);
      st(`TIC ${R.tic}: ${parts.length} sectors read (${(bytes / 1e6).toFixed(0)} MB); ${planets.length ? `transits of ${planets.map((q) => q.name).join(', ')} masked` : 'no known planet to mask'}.`, 'ok');
      host.querySelector('#tessRotFigure').style.display = ''; draw(); table();
    } catch (e) { st(`The TESS light curves could not be read: ${e.message || e}`, 'err'); }
    finally { R.busy = false; el.read.disabled = !R.name; }
  }

  function figData() {
    const by = new Map(R.res.segments.map((s) => [s.name, s]));
    return { title: `${R.info?.host || R.name}: TESS PDCSAP, transits masked`, sub: `TIC ${R.tic}`, period: R.res.reliable ? R.res.period : null, candidate: R.res.reliable ? null : R.res.period,
      segments: R.segs.map((g) => ({ name: g.name, t: g.t, f: g.f, detected: !!by.get(g.name)?.detected, period: by.get(g.name)?.period ?? null })) };
  }
  function draw() { if (!R.res) return; const { ctx, W, H } = fitCanvas(el.cv, 460); renderTessRotation(ctx, W, H, figData(), SPEC_THEME); }
  function table() {
    const r = R.res, f = (x, d = 2) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(d));
    el.table.innerHTML = '';
    const verdict = r.period == null ? `No period: ${r.detected ? `${r.detected} sector${r.detected > 1 ? 's' : ''} with a detection, not two agreeing` : 'no sector with a detection'} (a quiet star, or a period longer than TESS keeps).`
      : r.reliable ? `Rotation period ${f(r.period)} d: detected in ${r.detected} of ${r.segments.length} sectors, ${r.agree} within 10 % of it; median 5–95 % range of a sector ${f(1e3 * r.range, 1)} ppt.`
      : `Candidate only: ${f(r.period)} d from ${r.detected} sector${r.detected > 1 ? 's' : ''}, ${r.agree} agreeing; a period needs two sectors that agree.`;
    el.table.append(
      h('p', { class: 'note' + (r.reliable && !r.caution ? '' : ' warn') }, verdict + (r.caution ? ` Caution: ${r.caution}.` : '') + (r.left_out.length ? ` Left out: ${r.left_out.join(', ')}.` : '')),
      h('div', { style: 'overflow-x:auto' }, h('table', { class: 'src' }, h('tbody', {},
        h('tr', {}, ...['Sector', 'Light curve', 'Days', 'Periodogram peak (d)', 'Power', 'Autocorrelation (d)', 'Detection', '5–95 % range (ppt)'].map((t) => h('th', {}, t))),
        r.segments.map((s) => h('tr', {}, h('td', {}, s.name), h('td', {}, s.author || '–'), h('td', {}, f(s.span, 1)), h('td', {}, f(s.ls)), h('td', {}, f(s.lsPower)), h('td', {}, f(s.acf)), h('td', {}, s.detected ? `yes, ${f(s.period)} d` : 'no'), h('td', {}, s.range != null ? f(1e3 * s.range, 1) : '–')))))));
  }
  const file = (s) => `${(R.info?.host || R.name).replace(/[^\w.-]+/g, '_')}_tess_rotation.${s}`;
  async function savePng() { if (!R.res) return; const cv = document.createElement('canvas'); cv.width = 1800; cv.height = 1200; const ctx = cv.getContext('2d'); ctx.scale(2, 2); renderTessRotation(ctx, 900, 600, figData(), PRINT_THEME); await saveFile(file('png'), await canvasToPNG(cv)); }
  async function saveCsv() {
    if (!R.res) return; const r = R.res, lines = [];
    for (const g of R.segs) for (let i = 0; i < g.t.length; i++) lines.push([g.name, g.t[i].toFixed(6), g.f[i].toFixed(7)].join(','));
    const head = `# ${R.info?.host || R.name} (TIC ${R.tic}): TESS PDCSAP, transits masked, 30-min bins over each sector's median, flares clipped; Exoplanet Science Lab (Star page), ${new Date(now()).toISOString()}\n# period ${r.period == null ? 'none' : r.period.toFixed(4) + ' d'}${r.reliable ? '' : ' (not reliable: fewer than two sectors agree)'}; detected in ${r.detected} of ${r.segments.length} sectors${r.caution ? `; caution: ${r.caution}` : ''}\n# per sector (LS peak d, power, ACF d, detected): ${r.segments.map((s) => `${s.name} ${s.ls?.toFixed(3) ?? '-'} ${s.lsPower?.toFixed(2) ?? '-'} ${s.acf?.toFixed(3) ?? '-'} ${s.detected ? 'yes' : 'no'}`).join('; ')}\n# Data: TESS mission (NASA), MAST\n`;
    await saveFile(file('csv'), head + 'sector,bjd_tdb,flux_rel\n' + lines.join('\n') + '\n');
  }
  // the survey's record: rotation.json (every segment) and the ZTF nights it measured, from the data repository
  async function readSurvey(seq) {
    try {
      const rot = await systemsFile(R.name, 'rotation.json'); if (seq !== R.seq || !rot) return;
      const J = JSON.parse(rot.text), bands = ['g', 'r'].filter((b) => J.ztf && J.ztf[b]); if (!bands.length) return;
      const nights = J.ztf.nights_file ? await systemsFile(R.name, J.ztf.nights_file) : null; if (seq !== R.seq) return;
      const by = new Map(); for (const l of (nights ? nights.text : '').split('\n')) { if (!l || l[0] === '#' || l.startsWith('band,')) continue; const [b, oid, season, t, f] = l.split(','); const k = `ZTF ${b} ${oid} season ${season}`; if (!by.has(k)) by.set(k, { name: k, t: [], f: [] }); by.get(k).t.push(+t); by.get(k).f.push(+f); }
      // the band shown: the summary's, else the one with more agreeing seasons
      const best = J.summary?.best?.source?.startsWith('ZTF ') ? J.summary.best.source.slice(4) : bands.slice().sort((a, b) => (J.ztf[b].agree || 0) - (J.ztf[a].agree || 0))[0];
      R.survey = { J, bands, by, best, folder: rot.entry.folder };
      host.querySelector('#ztfRot').style.display = ''; drawZtf(); ztfTable();
    } catch (e) { console.warn('survey rotation', e); }
  }
  function ztfData(band) {
    // slots labelled by field (1, 2, … in the order of the record) and season: "1·3"
    const Z = R.survey.J.ztf[band], fields = [...new Set(Z.segments.map((s) => s.name.split(' ')[2]))], short = (n) => { const [, , o, , k] = n.split(' '); return `${fields.indexOf(o) + 1}·${k}`; };
    return { title: `${R.survey.J.host}: ZTF ${band} per night, transits masked (ESL survey)`, slots: `Field·season (${fields.length} field${fields.length > 1 ? 's' : ''}; grey: no period)`, folded: 'seasons with a detection', period: Z.reliable ? Z.period : null, candidate: Z.reliable ? null : Z.period,
      segments: Z.segments.filter((s) => R.survey.by.has(s.name)).map((s) => ({ name: short(s.name), t: R.survey.by.get(s.name).t, f: R.survey.by.get(s.name).f, detected: s.detected, period: s.period })) };
  }
  function drawZtf() { if (!R.survey) return; const { ctx, W, H } = fitCanvas(el.zcv, 460); renderTessRotation(ctx, W, H, ztfData(R.survey.best), SPEC_THEME); }
  function ztfTable() {
    const { J, bands } = R.survey, f = (x, d = 2) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(d)), s = J.summary || {};
    el.zNote.textContent = `The survey's period for this star: ${s.best ? `${f(s.best.period)} d from ${s.best.source}` : 'none'} (${J.built}). ZTF ${bands.map((b) => { const Z = J.ztf[b]; return `${b}: ${Z.period == null ? 'no period' : `${f(Z.period)} d${Z.reliable ? '' : ' (candidate)'}`}, ${Z.agree} of ${Z.segments.length} field seasons agreeing`; }).join('; ')}. Its scatter beyond the errors is an upper bound (ZTF's errors leave out a calibration floor), and a season shuffled over its own nights passes the detection rule up to 16 % of the time, so one season is no evidence. Periods of 26 to 33.5 d are set aside as moonlight (the synodic month is 29.5 d)${(() => { const n = bands.reduce((a, b) => a + J.ztf[b].segments.filter((x) => x.excluded).length, 0); return n ? `: ${n} field season${n > 1 ? 's' : ''} here` : ''; })()}.`;
    el.zTable.innerHTML = '';
    el.zTable.append(h('div', { style: 'overflow-x:auto' }, h('table', { class: 'src' }, h('tbody', {},
      h('tr', {}, ...['Band', 'Points', 'Field seasons', 'Detected', 'Agreeing', 'Period (d)', 'Scatter beyond errors (mmag)', 'Shuffled seasons passing'].map((t) => h('th', {}, t))),
      bands.map((b) => { const Z = J.ztf[b]; return h('tr', {}, h('td', {}, b), h('td', {}, String(Z.n)), h('td', {}, String(Z.segments.length)), h('td', {}, String(Z.detected)), h('td', {}, String(Z.agree)), h('td', {}, Z.period == null ? '–' : `${f(Z.period)}${Z.reliable ? '' : ' (candidate)'}`), h('td', {}, Z.rms > 0 ? f(1e3 * Z.rms, 1) : Z.rms === 0 ? 'within errors' : '–'), h('td', {}, Z.null_rate != null ? `${(100 * Z.null_rate).toFixed(0)} %` : '–')); })))));
  }
  const zfile = (s) => `${R.survey.folder}_ztf_${R.survey.best}_rotation.${s}`;
  async function saveZtfPng() { if (!R.survey) return; const cv = document.createElement('canvas'); cv.width = 1800; cv.height = 1200; const ctx = cv.getContext('2d'); ctx.scale(2, 2); renderTessRotation(ctx, 900, 600, ztfData(R.survey.best), PRINT_THEME); await saveFile(zfile('png'), await canvasToPNG(cv)); }
  async function saveZtfCsv() {
    if (!R.survey) return; const lines = []; for (const g of R.survey.by.values()) { const [, b, oid, k] = g.name.split(/ (?:season )?/); for (let i = 0; i < g.t.length; i++) lines.push([b, oid, k, g.t[i].toFixed(5), g.f[i].toFixed(6)].join(',')); }
    await saveFile(`${R.survey.folder}_ztf_nights.csv`, `# ${R.survey.J.host}: ZTF binned per night, transits masked (ESL survey, ${R.survey.J.built}); saved from the Star page ${new Date(now()).toISOString()}\n# ZTF: Samuel Oschin 48-inch Telescope, Palomar Observatory (NSF, ZTF partners); data from IRSA (NASA/IPAC)\nband,field,season,hjd,flux_rel\n${lines.join('\n')}\n`);
  }
  addEventListener('resize', () => draw());
  addEventListener('resize', () => drawZtf());
  return { setStar, read, state: R };
}
