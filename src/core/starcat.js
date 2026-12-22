// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A star's magnitudes and parallax from public catalogues, for the SED fit (src/core/sed.js): the queries to send
// to VizieR (Ochsenbein, Bauer & Marcout 2000) and what to make of the answers. No network here: the page fetches the
// URLs (through fetchOr) and hands the text back; test/sed.test.mjs runs this on stored answers.
//
// Two steps, because stars move. Gaia DR3 is asked at the position the site's own catalogue has for a planet host
// (near Gaia's epoch), or else by name (the server resolves it), and the brightest source within 30 arcsec is taken
// (or the one of the catalogue's G magnitude); its position and proper motion then give where the star was at the epochs of 2MASS (about
// 1999), Tycho-2 (1991.5, catalogued at J2000 with its motion) and AllWISE (2010.5), and those are asked by position.
// What is switched off, with the reason kept: 2MASS bands whose quality flag is not A; WISE W1 brighter than 8.1 and
// W2 brighter than 6.7 (saturated: their catalogue magnitudes run bright), any WISE band whose quality is U (an upper
// limit) or whose contamination flag is set; Gaia with RUWE above 1.4 is kept but remarked on (an unresolved companion).

export const VIZIER = ['https://vizier.cfa.harvard.edu/viz-bin/asu-tsv', 'https://vizier.cds.unistra.fr/viz-bin/asu-tsv'];   // the CfA mirror first (it answers requests from a web page; checked 2026-11-20), then the CDS service
const TABLES = {
  gaia: ['I/355/gaiadr3', 'Source,RA_ICRS,DE_ICRS,pmRA,pmDE,Plx,e_Plx,Gmag,e_Gmag,BPmag,e_BPmag,RPmag,e_RPmag,RUWE,Teff,logg,[Fe/H]'],
  tmass: ['II/246/out', '2MASS,Jmag,e_Jmag,Hmag,e_Hmag,Kmag,e_Kmag,Qflg'],
  wise: ['II/328/allwise', 'AllWISE,W1mag,e_W1mag,W2mag,e_W2mag,W3mag,e_W3mag,W4mag,e_W4mag,qph,ccf'],
  tycho: ['I/259/tyc2', 'TYC1,TYC2,TYC3,BTmag,e_BTmag,VTmag,e_VTmag'],
  // further surveys (columns checked at VizieR on 2026-12-12): APASS DR9, Pan-STARRS1 DR1, GALEX's all-sky survey, and
  // the photometry Gaia DR3 synthesised from its own BP/RP spectra in other systems (GSPC)
  apass: ['II/336/apass9', "nobs,Bmag,e_Bmag,Vmag,e_Vmag,g'mag,e_g'mag,r'mag,e_r'mag,i'mag,e_i'mag"],
  ps1: ['II/349/ps1', 'objID,Qual,gmag,e_gmag,rmag,e_rmag,imag,e_imag,zmag,e_zmag,ymag,e_ymag'],
  galex: ['II/335/galex_ais', 'NUVmag,e_NUVmag,Nafl,Nexf'],
  synt: ['I/360/syntphot', 'Source,FB,e_FB,Bmag,FV,e_FV,Vmag,Fu,e_Fu,umag,Fg,e_Fg,gmag,Fr,e_Fr,rmag,Fi,e_Fi,imag,Fz,e_Fz,zmag'],
};
/** The catalogues beyond Gaia, 2MASS, AllWISE and Tycho-2 that photometryFrom reads. */
export const MORE_CATALOGUES = ['apass', 'ps1', 'galex', 'synt'];
/** Where each of them stops being linear (magnitudes brighter than this are not used), and the smallest error taken. */
export const BRIGHT_LIMITS = { apass: 10, ps1: 13.5, galex: 13.9 }, ERROR_FLOORS = { apass: 0.03, ps1: 0.02, galex: 0.05 };
const EPOCH = { tmass: 1999.5, wise: 2010.5, tycho: 2000.0, apass: 2012.0, ps1: 2012.5, galex: 2007.0, synt: 2016.0 }, GAIA_EPOCH = 2016.0;

/** The query for one catalogue: by name (Gaia) or at a position { ra, dec } in degrees. base: one of VIZIER. */
export function catalogueUrl(base, which, target, radiusArcsec = which === 'gaia' ? 30 : 8) {
  if (!target) throw new Error('no star found to ask the catalogues about');
  const [source, cols] = TABLES[which], c = typeof target === 'string' ? target.trim() : `${target.ra.toFixed(6)} ${target.dec >= 0 ? '+' : ''}${target.dec.toFixed(6)}`;
  return `${base}?-source=${encodeURIComponent(source)}&-c=${encodeURIComponent(c)}&-c.rs=${radiusArcsec}&-out.max=30&-sort=_r&-out=_r,${cols.split(',').map(encodeURIComponent).join(',')}`;
}

/** Rows of a VizieR tab-separated answer as objects (numbers where they parse; '' where empty). */
export function parseTsv(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l && !l.startsWith('#')), i = lines.findIndex((l) => /^-[-\t ]*$/.test(l));
  if (i < 2) return [];
  const head = lines[i - 2].split('\t').map((s) => s.trim());
  return lines.slice(i + 1).filter((l) => l.trim()).map((l) => { const c = l.split('\t'), o = {}; head.forEach((h, k) => { const v = (c[k] ?? '').trim(); o[h] = v !== '' && Number.isFinite(Number(v)) && !/^(Source|2MASS|AllWISE|Qflg|qph|ccf|objID)$/.test(h) ? Number(v) : v; }); return o; });
}

/** The star among Gaia's sources near the position asked: the one closest to a known G magnitude (`gmag`, from a catalogue) when given, else the brightest in G. null if none. */
export function pickGaia(rows, gmag = null) { const ok = rows.filter((r) => Number.isFinite(r.Gmag)); if (!ok.length) return null; return Number.isFinite(gmag) ? ok.reduce((a, b) => (Math.abs(b.Gmag - gmag) < Math.abs(a.Gmag - gmag) ? b : a)) : ok.reduce((a, b) => (b.Gmag < a.Gmag ? b : a)); }

/** Where Gaia's star was at the epoch of another catalogue: { ra, dec } in degrees. */
export function positionAt(gaia, which) {
  const dt = EPOCH[which] - GAIA_EPOCH, pmRa = Number.isFinite(gaia.pmRA) ? gaia.pmRA : 0, pmDe = Number.isFinite(gaia.pmDE) ? gaia.pmDE : 0;
  return { ra: gaia.RA_ICRS + (pmRa * dt) / 3.6e6 / Math.cos((gaia.DE_ICRS * Math.PI) / 180), dec: gaia.DE_ICRS + (pmDe * dt) / 3.6e6 };
}

/**
 * Magnitudes for the fit from the catalogues' rows (each: parseTsv's rows, nearest first; gaia: the row picked).
 * Returns { obs: [{ band, mag, err, use, why? }], plx: [mas, err] | null, gaia: { teff, logg, feh } (Gaia's own
 *           estimates where given, for comparison only), notes: [string], ids: { gaia, tmass, wise, tycho } }.
 * Further catalogues, each optional: apass (B, V, g, r, i; used from two observations on and fainter than 10, where it
 * is linear), ps1 (g to y, fainter than 13.5), galex (NUV, fainter than 13.9) and synt, Gaia's synthetic photometry of
 * the same source (Johnson B, V and SDSS u to z). The synthetic magnitudes are the light of BP and RP counted again,
 * so they are listed as a check and never fitted.
 */
export function photometryFrom({ gaia = null, tmass = [], wise = [], tycho = [], apass = [], ps1 = [], galex = [], synt = [] }) {
  const obs = [], notes = [], ids = {}, num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const add = (band, mag, err, why = null, floor = 0.01) => { if (Number.isFinite(num(mag))) obs.push({ band, mag: num(mag), err: Number.isFinite(num(err)) && num(err) > 0 ? num(err) : floor, use: !why, ...(why ? { why } : {}) }); };
  if (gaia) {
    ids.gaia = String(gaia.Source || ''); add('Gaia BP', gaia.BPmag, gaia.e_BPmag); add('Gaia G', gaia.Gmag, gaia.e_Gmag); add('Gaia RP', gaia.RPmag, gaia.e_RPmag);
    if (num(gaia.RUWE) > 1.4) notes.push(`Gaia's RUWE is ${gaia.RUWE}: the astrometry fits a single star poorly (often an unresolved companion); the parallax and the magnitudes may be affected.`);
    if (num(gaia.Gmag) < 6) notes.push('Brighter than G = 6: Gaia\'s magnitudes need a saturation correction that is not applied here.');
  } else notes.push('No Gaia DR3 source was found for this name.');
  const t = tycho[0]; if (t) { ids.tycho = `TYC ${t.TYC1}-${t.TYC2}-${t.TYC3}`; add('Tycho BT', t.BTmag, t.e_BTmag, num(t.e_BTmag) > 0.15 ? 'too faint for Tycho (error above 0.15 mag)' : null); add('Tycho VT', t.VTmag, t.e_VTmag, num(t.e_VTmag) > 0.15 ? 'too faint for Tycho (error above 0.15 mag)' : null); }
  const m = tmass[0]; if (m) { ids.tmass = String(m['2MASS'] || ''); const q = String(m.Qflg || '   '); ['J', 'H', 'K'].forEach((b, k) => add(`2MASS ${b === 'K' ? 'Ks' : b}`, m[b + 'mag'], m['e_' + b + 'mag'], q[k] === 'A' ? null : `2MASS quality ${q[k] || '?'}${/[CDE]/.test(q[k]) ? ' (saturated or poor)' : ''}`)); }
  const w = wise[0]; if (w) {
    ids.wise = String(w.AllWISE || ''); const q = String(w.qph || '    '), cc = String(w.ccf || '0000'), sat = [8.1, 6.7, 3.8, -0.4];
    [1, 2, 3, 4].forEach((b, k) => { const mag = num(w[`W${b}mag`]); add(`WISE W${b}`, mag, w[`e_W${b}mag`], q[k] === 'U' || q[k] === 'X' ? 'an upper limit' : mag < sat[k] ? `saturated (brighter than ${sat[k]})` : cc[k] && cc[k] !== '0' ? `contamination flag ${cc[k]}` : null); });
  }
  const lim = (k, mag) => (num(mag) < BRIGHT_LIMITS[k] ? `brighter than ${BRIGHT_LIMITS[k]}: not linear in this survey` : null);
  const a = apass && apass[0]; if (a) { const few = num(a.nobs) < 2 ? 'one observation only in APASS' : null;
    for (const [col, band] of [['B', 'APASS B'], ['V', 'APASS V'], ["g'", 'APASS g'], ["r'", 'APASS r'], ["i'", 'APASS i']]) { const e = num(a[`e_${col}mag`]); add(band, a[`${col}mag`], Math.max(e > 0 ? e : 0, ERROR_FLOORS.apass), few || lim('apass', a[`${col}mag`]) || (e > 0.15 ? 'error above 0.15 mag' : null)); } }
  const p1 = ps1 && ps1[0]; if (p1) { ids.ps1 = String(p1.objID || ''); for (const b of ['g', 'r', 'i', 'z', 'y']) { const e = num(p1[`e_${b}mag`]); add(`PS1 ${b}`, p1[`${b}mag`], Math.max(e > 0 ? e : 0, ERROR_FLOORS.ps1), lim('ps1', p1[`${b}mag`])); } }
  const gx = galex && galex[0]; if (gx) { const e = num(gx.e_NUVmag); add('GALEX NUV', gx.NUVmag, Math.max(e > 0 ? e : 0, ERROR_FLOORS.galex), lim('galex', gx.NUVmag) || (num(gx.Nafl) > 0 ? `GALEX artifact flag ${gx.Nafl}` : null) || (e > 0.3 ? 'error above 0.3 mag' : null)); }
  const sy = gaia && synt ? synt.find((r) => String(r.Source) === String(gaia.Source)) : null;
  if (sy) for (const [c, band] of [['B', 'Johnson B'], ['V', 'Johnson V'], ['u', 'SDSS u'], ['g', 'SDSS g'], ['r', 'SDSS r'], ['i', 'SDSS i'], ['z', 'SDSS z']]) { const f = num(sy[`F${c}`]), e = num(sy[`e_F${c}`]);
    add(band, sy[`${c}mag`], f > 0 && e > 0 ? Math.max(1.0857 * e / f, 0.01) : 0.02, 'Gaia\'s synthetic photometry (the light of BP and RP again): a check, not fitted'); }
  const plx = gaia && num(gaia.Plx) > 0 && num(gaia.e_Plx) > 0 ? [gaia.Plx, gaia.e_Plx] : null;
  if (plx) { const d = 1000 / plx[0]; notes.push(`Distance ${d.toFixed(d < 100 ? 1 : 0)} pc: ${d < 70 ? 'inside the local cavity, where there is almost no dust; the extinction is set to zero' : `some dust is likely; extinction up to ${suggestAv(d).toFixed(2)} mag is allowed (about 1 mag per kpc beyond 70 pc; a dust map would do better)`}.`); }
  return { obs, plx, gaia: gaia ? { teff: num(gaia.Teff), logg: num(gaia.logg), feh: num(gaia['[Fe/H]']) } : null, notes, ids };
}

/** A largest extinction worth considering at a distance [pc]: none within 70 pc, then 1 mag per kpc, at most 3. */
export const suggestAv = (dPc) => (dPc <= 70 ? 0 : Math.min(3, Math.round(((dPc - 70) / 1000) * 20) / 20 + 0.05));

/** A VizieR answer that is an error, not a table: a mirror whose database is down answers HTTP 200 with the error in the
 * header lines ("#INFO Error=…", "QUERY_STATUS=ERROR"; the CfA mirror on 2026-12-14: "The database is not currently
 * reachable"). Returns the message, or null for an answer to read. Without this check such an answer parses as an empty
 * table and reads as "no star there". */
export function vizierError(text) {
  if (typeof text !== 'string' || !/QUERY_STATUS=ERROR|^#INFO\s+Error=/m.test(text)) return null;
  const m = text.match(/^#INFO\s+Error=([^\t\n]*\S)/m); return `VizieR: ${m ? m[1].trim() : 'query error'}`;
}
