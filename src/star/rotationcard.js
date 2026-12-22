// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The Star page's card "Rotation and variability (Gaia DR4)": DR4's rotation table for planet hosts (public/rotation/
// hosts.json, tools/rotation/build_rotation.mjs), the epoch photometry read from Gaia's bulk repository when asked (a
// few MB), our period and amplitudes (src/core/rotation.js), the figure (renderRotation) and the switch that adds the
// variability to the other catalogues' errors in the SED fit. The science is in src/core/rotation.js; this is the UI.
import { siteRoot } from '../site/nav.js';
import { siteJson } from '../site/net.js';
import { now } from '../site/clock.js';
import { hostRow, readEpochPhotometry, cleanEpochs, rotationPeriod, variability, variabilityErrors, detrendWindows, sinusoidAt, fold, BANDS, LICENCE } from '../core/rotation.js';
import { magnitudeToFlux } from '../core/sed.js';
import { fitCanvas } from '../photometry/plots.js';
import { saveFile, canvasToPNG } from '../ui/export.js';
import { SPEC_THEME, PRINT_THEME } from '../spectra/plots.js';
import { renderRotation } from './plots.js';

const T_REF = 2457000;
let bundleP = null, indexP = null;
const bundle = () => (bundleP ??= siteJson(new URL('rotation/hosts.json', siteRoot()), 'The Gaia DR4 rotation table (rotation/hosts.json)').catch((e) => { bundleP = null; throw e; }));
const fileIndex = () => (indexP ??= siteJson(new URL('rotation/epoch_files.json', siteRoot()), 'The list of Gaia DR4 epoch files (rotation/epoch_files.json)').catch((e) => { indexP = null; throw e; }));
const fmtP = (r) => `${r.best_rotation_period.toFixed(3)} ± ${(r.best_rotation_period_error ?? NaN).toFixed(3)} d`;

/**
 * Mounts the card into `host`. h: the page's element helper. onUse(): called when the variability switch changes (the
 * page fits again). Returns { setStar({ name, dr3 }), errorsFor(obs) (obs with `var` when the switch is on), state }.
 */
export function mountRotation(host, h, { onUse = () => {} } = {}) {
  const R = { name: '', dr3: null, row: null, dr4: null, lc: null, res: null, vari: null, use: false, busy: false, seq: 0 };
  const el = {
    info: h('p', { class: 'note', id: 'rotInfo' }, 'Look a star up, or pick an example.'),
    read: h('button', { class: 'btn', id: 'bRot', disabled: true, onclick: () => read() }, 'Read the Gaia DR4 light curve'),
    status: h('div', { class: 'status', id: 'stRot' }),
    cv: h('canvas', { id: 'cvRot', role: 'img', 'aria-label': 'Gaia DR4 light curve in G, BP and RP, its periodogram and the fold at the period found' }),
    table: h('div', { id: 'rotTable' }),
    use: h('input', { type: 'checkbox', id: 'rotUse', disabled: true, onchange: (e) => { R.use = e.target.checked; onUse(); } }),
  };
  host.append(
    h('div', { class: 'bar' }, el.read, h('button', { class: 'btn sm', onclick: () => savePng() }, 'Save figure'), h('button', { class: 'btn sm', onclick: () => saveCsv() }, 'Save CSV')),
    el.info, el.status,
    h('div', { class: 'card pad6', id: 'rotFigure', style: 'display:none' }, el.cv),
    el.table,
    h('label', { style: 'display:flex;gap:8px;align-items:flex-start;margin-top:8px' }, el.use, h('span', {}, 'Add this variability to the errors of the magnitudes taken at other epochs (Tycho, 2MASS, WISE and the others; Gaia\'s own means average the same epochs), and fit again')),
    h('details', { class: 'card how' }, h('summary', {}, 'What this is, and how far to trust it'),
      h('p', {}, 'Gaia measured each star 50 to 150 times between July 2014 and January 2020 in G, BP and RP. Spots on a rotating star change its brightness by a few thousandths to a few hundredths of a magnitude. The page reads the star\'s epochs from Gaia DR4\'s bulk files (a few MB), keeps the good ones, takes each 300-day window\'s mean out, and looks for a period with the Lomb-Scargle periodogram of each band, averaged over the three.'),
      h('p', {}, 'The scatter of the epochs beyond their errors (rms) is robust: it is what a single magnitude taken at another time may be off by, and what the switch above adds to the other catalogues\' errors. The period is not: Gaia samples a star in bursts every two months or so, and spots evolve over weeks. On eight hosts with periods measured from dense light curves (Kepler, K2, CoRoT, TESS, ground monitoring), the page finds the published period for three; Gaia DR4\'s own rotation table, from the same epochs, for none. A low false-alarm probability does not make a period right here: two of the eight wrong periods had one below 10⁻⁵. Details: Methods, Validation, "Stellar rotation".'),
      h('p', {}, `Data: Gaia DR4 epoch photometry and the vari_rotation_modulation and vari_classifier_result tables (ESA/Gaia/DPAC), licensed ${LICENCE}: non-commercial use, with credit. The rotation table is shipped for the planet hosts of the NASA Exoplanet Archive; other stars use their DR3 id, which is the DR4 id for 98 % of sources.`)));

  async function setStar({ name, dr3 = null }) {
    const seq = ++R.seq; Object.assign(R, { name, dr3: dr3 ? String(dr3) : null, row: null, dr4: null, lc: null, res: null, vari: null });
    el.table.innerHTML = ''; el.status.textContent = ''; el.status.className = 'status'; el.read.disabled = true; host.querySelector('#rotFigure').style.display = 'none';
    if (R.use) { R.use = false; el.use.checked = false; }
    el.use.disabled = true;
    try {
      const b = await bundle(); if (seq !== R.seq) return;
      R.row = hostRow(b, { host: name, dr3: R.dr3 });
      R.dr4 = R.row?.dr4 ?? R.dr3;
      el.info.textContent = describe();
      el.read.disabled = !R.dr4;
    } catch (e) { el.info.textContent = String(e.message || e); el.read.disabled = !R.dr3; R.dr4 = R.dr3; }
  }
  function describe() {
    const r = R.row;
    if (!r) return R.dr3 ? `Gaia DR3 ${R.dr3} is not a planet host in the shipped table, so DR4's rotation table was not looked at; its light curve can be read under the DR3 id (the same in DR4 for 98 % of sources).` : 'No Gaia id: look the star up first.';
    if (!r.dr4) return `${r.host}: Gaia DR3 ${r.dr3} has no probable match in DR4 (gaiadr4.dr3_neighbourhood).`;
    const rot = r.rotation, cls = (r.classifiers || []).filter((c) => c.best);
    const t = [`${r.host}: Gaia DR4 ${r.dr4}${r.dr4 !== r.dr3 ? ` (DR3 ${r.dr3})` : ''}.`];
    if (!rot) t.push('Not in DR4\'s rotation table (vari_rotation_modulation).');
    else if (!(rot.best_rotation_period > 0)) t.push(`In DR4's rotation table without a period (${rot.num_segments} segments, none valid); largest activity index in G ${(1e3 * (rot.max_activity_index_g ?? NaN)).toFixed(1)} mmag.`);
    else t.push(`DR4's rotation table: ${fmtP(rot)}, FAP ${rot.best_rotation_period_fap.toExponential(1)}, from ${rot.num_valid_segments} of ${rot.num_segments} segments${rot.max_activity_index_g != null ? `; largest activity index in G ${(1e3 * rot.max_activity_index_g).toFixed(1)} mmag` : ''}.`);
    if (cls.length) t.push(`DR4's classifier: ${[...new Set(cls.map((c) => `${c.best.toLowerCase()} (${(100 * c.prob).toFixed(0)} %)`))].join(', ')}.`);
    return t.join(' ');
  }

  async function read() {
    if (!R.dr4 || R.busy) return; R.busy = true; el.read.disabled = true; const seq = R.seq;
    const st = (t, c = '') => { el.status.textContent = t; el.status.className = 'status' + (c ? ' ' + c : ''); };
    try {
      const stats = {}, t0 = performance.now();
      const ep = await readEpochPhotometry(R.dr4, { index: await fileIndex(), stats, onProgress: (t) => st(t + ' …') });
      if (seq !== R.seq) return;
      if (!ep.rows.length) { st(`Gaia DR4 has no epoch photometry under source ${R.dr4}.`, 'warn'); return; }
      R.lc = cleanEpochs(ep.rows);
      await new Promise((r) => setTimeout(r, 20));   // let the status paint before the periodogram (a fraction of a second)
      R.res = rotationPeriod(R.lc); R.vari = variability(R.lc, R.res.period);
      st(`${ep.rows.length} transits read (${(stats.bytes / 1e6).toFixed(1)} MB in ${stats.requests} requests, ${((performance.now() - t0) / 1000).toFixed(1)} s); kept G ${R.lc.G.n}, BP ${R.lc.BP.n}, RP ${R.lc.RP.n}.`, 'ok');
      el.use.disabled = false; host.querySelector('#rotFigure').style.display = ''; draw(); table();
    } catch (e) { st(`The light curve could not be read: ${e.message || e}`, 'err'); }
    finally { R.busy = false; el.read.disabled = !R.dr4; }
  }

  function figData() {
    const L = R.lc, P = R.res.period, t0 = L.G.n ? L.G.t[0] : L.BP.t[0], folded = {}, curves = {}, stats = {};
    for (const B of BANDS) {
      const b = L[B]; if (!b || b.n < 5) continue; const y = detrendWindows(b.t, b.mag, b.err).y, f = fold(b, P, t0);
      folded[B] = { phase: f.phase, dmag: Array.from(y), err: b.err };
      const s = sinusoidAt(b.t, y, b.err, P); curves[B] = { amp: s.amp, phaseFaint: ((((s.tFaint - t0) / P) % 1) + 1) % 1 };
      stats[B] = { n: b.n, rms: R.vari[B].rms };
    }
    const marks = []; const dr4P = R.row?.rotation?.best_rotation_period; if (dr4P > 0) marks.push({ period: dr4P, label: 'DR4 table' });
    return { title: `${R.name}: Gaia DR4 epoch photometry (G, BP, RP)`, tRef: T_REF, bands: L, folded, curves, stats, period: P, marks, spectrum: { period: Array.from(R.res.freqs, (f) => 1 / f), power: Array.from(R.res.powerSpectrum) } };
  }
  function draw() { if (!R.res) return; const { ctx, W, H } = fitCanvas(el.cv, 560); renderRotation(ctx, W, H, figData(), SPEC_THEME); }
  function table() {
    const v = R.vari, r = R.res, mm = (x) => (x == null || !Number.isFinite(x) ? '–' : (1e3 * x).toFixed(1));
    el.table.innerHTML = '';
    el.table.append(h('table', { class: 'src' }, h('tbody', {},
      h('tr', {}, ...['Band', 'Epochs', 'rms beyond errors (mmag)', '5–95 % range (mmag)', `Sinusoid at ${r.period.toFixed(3)} d, peak to peak (mmag)`, 'Median error (mmag)'].map((t) => h('th', {}, t))),
      BANDS.filter((B) => v[B]).map((B) => h('tr', {}, h('td', {}, B), h('td', {}, String(v[B].n)), h('td', {}, mm(v[B].rms)), h('td', {}, mm(v[B].ptp)), h('td', {}, mm(v[B].ptp_fit)), h('td', {}, mm(v[B].mean_err)))))),
    h('p', { class: 'note' + (r.detected ? '' : ' warn') }, `Highest peak ${r.period.toFixed(3)} d (bands' mean), false-alarm probability in G ${r.fap.toExponential(1)}${r.detected ? '' : ': not a detection'}; next peaks ${r.peaks.slice(1).map((p) => p.period.toFixed(2)).join(', ')} d. ${R.row?.rotation?.best_rotation_period > 0 ? `DR4's table: ${fmtP(R.row.rotation)}. ` : ''}Treat the period as a candidate unless a dense light curve (TESS, Kepler) agrees.`));
  }
  async function savePng() { if (!R.res) return; const cv = document.createElement('canvas'); cv.width = 1800; cv.height = 1400; const ctx = cv.getContext('2d'); ctx.scale(2, 2); renderRotation(ctx, 900, 700, figData(), PRINT_THEME); await saveFile(`${R.name.replace(/[^\w.-]+/g, '_')}_gaia_dr4_rotation.png`, await canvasToPNG(cv)); }
  async function saveCsv() {
    if (!R.res) return; const d = figData(), lines = [];
    for (const B of BANDS) { const L = R.lc[B], F = d.folded[B]; if (!F) continue; for (let i = 0; i < L.n; i++) lines.push([B, L.t[i].toFixed(6), L.mag[i].toFixed(5), L.err[i].toFixed(5), F.phase[i].toFixed(5), F.dmag[i].toFixed(5)].join(',')); }
    const v = R.vari, head = `# ${R.name}: Gaia DR4 epoch photometry (source ${R.dr4}), Exoplanet Science Lab (Star page), ${new Date(now()).toISOString()}\n# Gaia DR4 data: ${LICENCE}; ESA/Gaia/DPAC\n# period ${R.res.period.toFixed(5)} d (highest peak of the bands' mean Lomb-Scargle), FAP(G) ${R.res.fap.toExponential(2)}; rms beyond errors G ${v.G?.rms.toFixed(5)}, BP ${v.BP?.rms.toFixed(5)}, RP ${v.RP?.rms.toFixed(5)} mag\n# phase from the first G epoch; dmag: magnitude minus its 300-day window's weighted mean\n`;
    await saveFile(`${R.name.replace(/[^\w.-]+/g, '_')}_gaia_dr4_epochs.csv`, head + 'band,bjd_tdb,mag,mag_err,phase,dmag\n' + lines.join('\n') + '\n');
  }
  /** obs with each band's `var` when the switch is on and a light curve was read. */
  const errorsFor = (obs) => (R.use && R.vari ? variabilityErrors(obs, R.vari, (b) => magnitudeToFlux(b, 0).pivot) : obs);
  addEventListener('resize', () => draw());
  return { setStar, errorsFor, read, state: R };
}
