// The Star page's card "Rotation from TESS": the star's SPOC and TESS-SPOC light curves read from MAST's bucket when
// asked (PDCSAP, one file per sector), the planets' transits masked, and the rotation of each sector
// (src/core/rotation.js tessRotation: Lomb-Scargle with an autocorrelation check, a period only where two sectors
// agree). ZTF, the other source the survey reads, sends no CORS header, so it is shown only from the survey's record.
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

/**
 * Mounts the card into `host`. h: the page's element helper. hostInfo(name): the catalogue's planets and V magnitude of
 * a planet host ({ host, vmag, planets: [{ name, per, tmid, t14, rprs, ars, inc }] }) or null.
 * Returns { setStar({ name }), read, state }.
 */
export function mountTessRotation(host, h, { hostInfo = async () => null } = {}) {
  const R = { name: '', tic: null, info: null, parts: null, res: null, segs: null, busy: false, seq: 0 };
  const el = {
    read: h('button', { class: 'btn', id: 'bTessRot', disabled: true, onclick: () => read() }, 'Read the TESS light curves'),
    status: h('div', { class: 'status', id: 'stTessRot' }),
    cv: h('canvas', { id: 'cvTessRot', role: 'img', 'aria-label': 'TESS light curve of each sector with the transits masked, and the sectors folded at the rotation period' }),
    table: h('div', { id: 'tessRotTable' }),
  };
  host.append(
    h('div', { class: 'bar' }, el.read, h('button', { class: 'btn sm', onclick: () => savePng() }, 'Save figure'), h('button', { class: 'btn sm', onclick: () => saveCsv() }, 'Save CSV')),
    el.status,
    h('div', { class: 'card pad6', id: 'tessRotFigure', style: 'display:none' }, el.cv),
    el.table,
    h('details', { class: 'card how' }, h('summary', {}, 'What this is, and how far to trust it'),
      h('p', {}, 'The page reads the star\'s TESS light curves from MAST (SPOC at 2 minutes, else TESS-SPOC from the full frames; about 2 MB a sector), masks the known planets\' transits, bins each sector to 30 minutes, clips flares against a running median, and looks for a period in each sector with the Lomb-Scargle periodogram, checked by the autocorrelation. A sector counts as a detection when the periodogram\'s peak power is at least 0.4 and the autocorrelation agrees; the star\'s period is the median of the detections, and it is a measurement only when two sectors agree within 10 %.'),
      h('p', {}, 'The light curves are the pipeline\'s PDCSAP flux, not the survey\'s flattened one (that keeps nothing longer than hours). On eight stars with published periods the page finds six within 5 %; quiet stars give no detection rather than a wrong one, and with the transits left in, a planet\'s orbit can pass for a rotation. One sector lasts 27 days in two orbits of 13.7 days: periods over about 10 days are partly taken out by the pipeline on fainter stars, and over 13 days a sector cannot show a period twice. Injected spots of 0.5 ppt are found at 1 to 11 days, not at 16 or 20. Details: Methods, Validation, "Stellar rotation".'),
      h('p', {}, 'ZTF (Zwicky Transient Facility) photometry from the ground reaches periods TESS cannot, for stars fainter than about V 12 north of −31°. IRSA, which serves it, does not allow a page to read it, so ZTF\'s periods are only on the ESL survey\'s page of a planet host.'),
      h('p', {}, 'Data: TESS mission (NASA), from MAST; SPOC and TESS-SPOC light curves.')));

  function setStar({ name }) {
    ++R.seq; Object.assign(R, { name, tic: null, info: null, parts: null, res: null, segs: null });
    el.table.innerHTML = ''; el.status.textContent = name ? '' : 'Look a star up, or pick an example.'; el.status.className = 'status';
    host.querySelector('#tessRotFigure').style.display = 'none'; el.read.disabled = !name;
  }

  async function read() {
    if (!R.name || R.busy) return; R.busy = true; el.read.disabled = true; const seq = R.seq;
    const st = (t, c = '') => { if (seq !== R.seq) return; el.status.textContent = t; el.status.className = 'status' + (c ? ' ' + c : ''); };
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
  addEventListener('resize', () => draw());
  return { setStar, read, state: R };
}
