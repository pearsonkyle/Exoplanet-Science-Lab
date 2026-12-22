// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Whether a new record of a survey host replaces the packed one (src/core/surveycompare.js).
// Reference: records written by hand, each with the decision stated here: a converged fit lost to a shorter time
// limit (HAT-P-7 once) is held, a fit gained replaces, an unchanged rerun of the same version is not written again.
import { compareSystems, systemExtent, versionOf, choosePage } from '../src/core/surveycompare.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const fit = (converged = true) => ({ status: 'ok', converged });
const host = (version, planets, extra = {}) => ({ version, star: { status: 'ok' }, data: [{ mission: 'TESS' }], residual: [{ listed: [] }], planets, ...extra });
const pl = (name, missions, more = {}) => ({ planet: name, missions, ...more });
const base = host('esl-survey 0.2', [pl('X b', [{ mission: 'TESS', timed: 40, fit: fit(true) }], { timing: { per: 3 }, joint: { status: 'no velocities' } }), pl('X c', [{ mission: 'TESS', timed: 0, shallow: { mode: 'folded', ephemeris: { per: 7 } }, fit: fit(true) }], { joint: { status: 'no useful velocities' } })]);
const clone = (x) => JSON.parse(JSON.stringify(x));

check('versions compare as numbers', versionOf('esl-survey 0.10')[1] === 10 && compareSystems(host('esl-survey 0.9', []), host('esl-survey 0.10', [])).better.length === 1);
check('no earlier record: written', compareSystems(null, base).replace);
const same = compareSystems(base, clone(base));
check('the same analysis again: not written (nothing gained)', !same.replace && !same.better.length && !same.worse.length);
const lost = clone(base); lost.version = 'esl-survey 0.3'; lost.planets[0].missions[0].fit = { status: 'no posterior' };
const L = compareSystems(base, lost);
check('a newer version that loses a converged fit is held', !L.replace && L.worse.some((w) => /X b: fit converged → no posterior/.test(w)) && L.better.some((w) => /version/.test(w)), L.worse.join('; '));
const joint = clone(base); joint.planets[1].joint = { status: 'ok', converged: true, limit_only: true };
const J = compareSystems(base, joint);
check('a velocity limit where there was none: written', J.replace && J.better.some((w) => /X c: velocities no useful velocities → upper limit/.test(w)), J.better.join('; '));
const timed = clone(base); timed.planets[0].missions[0].timed = 38;
check('two transits fewer timed is chance, not a loss', !compareSystems(base, timed).worse.length);
timed.planets[0].missions[0].timed = 30;
check('a quarter fewer timed is a loss', compareSystems(base, timed).worse.length === 1);
const newer = clone(base); newer.version = 'esl-survey 0.3';
check('a newer version with nothing lost: written', compareSystems(base, newer).replace);
const sys = clone(base); sys.planets[0].system_fit = { converged: true }; sys.planets[1].system_fit = { converged: true };
check('a fit of the whole system: written', compareSystems(base, sys).replace && systemExtent(sys).planets['X b'].system_fit === 2);
const gone = clone(newer); gone.planets.pop();
check('a planet missing is a loss, whatever the version', !compareSystems(base, gone).replace);

// the page of a system the site carries: its own file or the batch's
const pg = (version, planets, extra = {}) => ({ version, built: '2026-12-10', star: { status: 'ok' }, planets, ...extra });
const tm = (n) => ({ status: 'ok', oc: Array(n).fill({}), ephemeris: { per: 10 }, flags: [] }), wf = (windows, converged = true) => ({ status: 'ok', converged, windows });
const site = pg('esl-survey 0.1', [{ name: 'Y b', timing: tm(19), fit: wf(19) }, { name: 'Y c', timing: tm(8), fit: wf(8) }], { search: { found: [] }, followup: { residual: {}, dynamics: { built: 'x' } } });
const pack = (f) => { const S = { ...clone(site), version: 'esl-survey 0.3', search: undefined, followup: { residual: { points: 2 } } }; f(S); return S; };
const C1 = choosePage(site, pack(() => {}));
check('page: a newer version with nothing lost is shown, the site\'s search and dynamics carried over', C1.packed && C1.page.version === 'esl-survey 0.3' && C1.page.search && C1.page.followup.residual.points === 2 && C1.page.followup.dynamics.built === 'x' && C1.carried.join() === 'search,dynamics');
const P0 = pack((S) => { S.planets[1].fit = wf(11); S.planets[1].shallow = { mode: 'folded' }; }), before = JSON.stringify([site, P0]); choosePage(site, P0);
check('page: the inputs are not changed', JSON.stringify([site, P0]) === before);
check('page: a planet whose times and fit are gone keeps the site\'s page', !choosePage(site, pack((S) => { S.planets[1] = { name: 'Y c', shallow: { mode: 'none' } }; })).packed);
check('page: a fit that no longer has a posterior keeps the site\'s page', !choosePage(site, pack((S) => { S.planets[0].fit = { status: 'no posterior', converged: false }; })).packed);
check('page: a stacked fit of more windows with the times kept is no loss', choosePage(site, pack((S) => { S.planets[1].fit = wf(11); S.planets[1].shallow = { mode: 'folded', ephemeris: { per: 10 } }; })).packed);
check('page: a stacked fit of fewer windows is', !choosePage(site, pack((S) => { S.planets[1].fit = wf(5); S.planets[1].shallow = { mode: 'folded', ephemeris: { per: 10 } }; })).packed);
check('page: a stacked fit without the times is', !choosePage(site, pack((S) => { S.planets[1].fit = wf(11); S.planets[1].timing = null; S.planets[1].shallow = { mode: 'folded', ephemeris: { per: 10 } }; })).packed);
check('page: the same version, or none in the batch: the site\'s page', !choosePage(site, clone(site)).packed && choosePage(site, null).page === site);

console.log(ok ? '\nall passed' : '\nFAILED'); process.exit(ok ? 0 : 1);
