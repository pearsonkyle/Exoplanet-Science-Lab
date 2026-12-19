// Whether a new record of a survey host replaces the packed one (src/core/surveycompare.js).
// Reference: records written by hand, each with the decision stated here: a converged fit lost to a shorter time
// limit (HAT-P-7 once) is held, a fit gained replaces, an unchanged rerun of the same version is not written again.
import { compareSystems, systemExtent, versionOf } from '../src/core/surveycompare.js';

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

console.log(ok ? '\nall passed' : '\nFAILED'); process.exit(ok ? 0 : 1);
