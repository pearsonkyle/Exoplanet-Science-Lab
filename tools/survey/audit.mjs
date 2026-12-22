#!/usr/bin/env node
// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// What the packed hosts hold, counted: nothing is computed, every number is read from system.json and the folder.
//
//   node tools/survey/audit.mjs [--store data-src/systems] [--gaps] [--json]
//
// Per host: the survey version, the files (system.json, report.md, figures, times.csv, page.json.gz), the star's SED
// fit, a treatment per planet (the windows' fit, the shallow treatment, or neither with the reason the record gives),
// the residual search per mission, the joint fit's status, the fit of several missions where two have fits, the long
// baseline. Writes <store>/audit.json (the counts and the gaps) and prints the counts; --gaps lists the hosts with
// something missing. A gap is a thing to look at, not an error: a planet too shallow for the data has no fit.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SURVEY_VERSION } from '../../src/core/survey.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const STORE = arg('--store', join(REPO, 'data-src/systems')), read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/** One host's audit: { host, version, current, missing: [..], planets: [{ planet, treatment, converged, flags, joint, multi, baseline }] }. */
export function auditHost(dir) {
  const S = read(join(dir, 'system.json')); if (!S) return null;
  const missing = [], need = (ok, what) => { if (!ok) missing.push(what); }, current = S.version === SURVEY_VERSION;
  need(existsSync(join(dir, 'report.md')), 'report.md'); need(existsSync(join(dir, 'times.csv')), 'times.csv'); need(existsSync(join(dir, 'page.json.gz')), 'page.json.gz');
  need(existsSync(join(dir, 'figures')) && readdirSync(join(dir, 'figures')).some((f) => f.endsWith('.svg')), 'figures');
  // no star record is a gap (VizieR did not answer); "too few bands" is a result (the star stage writes no record when a catalogue did not answer) and is counted, not rerun
  const starStatus = (S.star && S.star.status) || 'none';
  if (current) need(starStatus !== 'none', 'star (none)');
  const withData = (S.data || []).filter((d) => d.lightcurve && d.lightcurve.points > 0).map((d) => d.mission);
  for (const m of withData) need((S.residual || []).some((r) => r.mission === m), `residual search (${m})`);
  const planets = (S.planets || []).map((p) => {
    const fits = (p.missions || []).filter((m) => m.fit && m.fit.status === 'ok' && !(m.shallow && m.shallow.mode)), sh = (p.missions || []).filter((m) => m.shallow && m.shallow.mode && m.shallow.mode !== 'none');
    const tried = (p.missions || []).some((m) => m.fit || m.shallow);
    const flat = (p.missions || []).some((m) => m.fit && m.fit.status === 'no posterior');
    const treatment = fits.length ? 'windows' : sh.length ? `shallow (${sh[0].shallow.mode})` : flat ? 'no posterior (the fit stopped unsampled)' : tried ? 'not recovered' : 'none';
    if (treatment === 'none') missing.push(`fit (${p.planet})`);
    const twoFits = fits.length > 1;
    if (current && twoFits) need(p.multi && p.multi.status === 'ok', `fit of several missions (${p.planet})`);
    // the velocities join a fit of single transits: without one there is no joint fit to miss
    const joint = p.joint ? p.joint.status.replace(/:.*/, '') : fits.length ? null : 'not fitted';
    if (current) need(!!joint, `joint fit status (${p.planet})`);
    if (current && joint === 'velocity search incomplete') missing.push(`velocity search: an archive did not answer (${p.planet})`);
    const stacked = (p.missions || []).filter((m) => m.fit && m.fit.status === 'ok' && m.shallow && m.shallow.mode && m.shallow.mode !== 'none');
    return { planet: p.planet, stacked_converged: !fits.length && stacked.length ? stacked.every((m) => m.fit.converged) : null, candidate: !!p.candidate, treatment, converged: fits.length ? fits.every((m) => m.fit.converged) : null, flags: (p.timing && p.timing.flags) || [],
      joint, joint_converged: p.joint && p.joint.status === 'ok' ? !!p.joint.converged : null, multi: p.multi ? (p.multi.converged ? 'converged' : 'not converged') : twoFits ? 'missing' : null,
      baseline: p.baseline ? (p.baseline.flags && p.baseline.flags.length ? p.baseline.flags.join(', ') : 'no flag') : null };
  });
  return { host: S.host, version: S.version, current, star: starStatus, missions: withData, missing, planets };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const H = []; for (const d of readdirSync(STORE).sort()) { if (d.startsWith('_')) continue; const a = auditHost(join(STORE, d)); if (a) H.push({ folder: d, ...a }); }
  const P = H.flatMap((h) => h.planets.map((p) => ({ ...p, current: h.current }))), tally = (rows, key) => { const c = {}; for (const r of rows) { const k = key(r); if (k != null) c[k] = (c[k] || 0) + 1; } return c; };
  const logs = existsSync(join(STORE, '_log')) ? readdirSync(join(STORE, '_log')).filter((f) => f.endsWith('.json')).map((f) => read(join(STORE, '_log', f))).filter(Boolean) : [];
  const out = { format: 'esl-systems-audit', version: SURVEY_VERSION, built: new Date().toISOString().slice(0, 10),
    stars: tally(H.filter((h) => h.current), (h) => h.star),
    hosts: { packed: H.length, current: H.filter((h) => h.current).length, older: H.filter((h) => !h.current).length, complete: H.filter((h) => h.current && !h.missing.length).length, not_packed: tally(logs, (l) => l.status) },
    planets: { total: P.length, candidates: P.filter((p) => p.candidate).length, treatment: tally(P, (p) => p.treatment), windows_fit: tally(P.filter((p) => p.converged != null), (p) => (p.converged ? 'converged' : 'not converged')),
      stacked_fit: tally(P.filter((p) => p.stacked_converged != null), (p) => (p.stacked_converged ? 'converged' : 'not converged')),
      timing_flagged: P.filter((p) => p.flags.length).length, timing_flags: tally(P.flatMap((p) => p.flags), (f) => f),
      joint: tally(P.filter((p) => p.current), (p) => p.joint || 'missing'), joint_fit: tally(P.filter((p) => p.joint_converged != null), (p) => (p.joint_converged ? 'converged' : 'not converged')),
      several_missions: tally(P, (p) => p.multi), baseline: tally(P, (p) => p.baseline) },
    gaps: H.filter((h) => h.missing.length).map((h) => ({ host: h.host, version: h.version, missing: h.missing })),
    failed: logs.filter((l) => l.status !== 'no data').map((l) => ({ host: l.host, status: l.status, tail: l.tail })) };
  writeFileSync(join(STORE, 'audit.json'), JSON.stringify(out, null, 1));
  if (has('--json')) console.log(JSON.stringify(out, null, 1));
  else { const { gaps, failed, ...counts } = out; console.log(JSON.stringify(counts, null, 1)); console.log(`${gaps.length} hosts with something missing, ${failed.length} failed`);
    if (has('--gaps')) { for (const g of gaps) console.log(`${g.host}\t${g.version}\t${g.missing.join('; ')}`); for (const f of failed) console.log(`${f.host}\tFAILED\t${f.tail}`); } }
}
