// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The climate of a site (src/core/skyclimate.js) on synthetic hourly records whose answers are known: a constant
// sky, a ramp (a night's mean is the mean of the hour numbers inside its dark interval), seasons (clear in June to
// August, overcast otherwise: the fold must give clear fractions of 1 and 0 by month), a record cut at New Year and
// joined again, the quartiles of 0..100, and an exact linear relation for the agreement of two series.
import * as C from '../src/core/skyclimate.js';
import * as O from '../src/core/observability.js';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const KPNO = { lat: 31.9633, lon: -111.6, elev: 2120 }, PARANAL = { lat: -24.6272, lon: -70.4042, elev: 2635 }, NORTH = { lat: 60.2, lon: 24.9, elev: 50 }, LAPALMA = { lat: 28.7606, lon: -17.8816, elev: 2396 };
const year = (y, f, site) => { const t0 = Date.UTC(y, 0, 1) / 1000, n = (Date.UTC(y + 1, 0, 1) / 1000 - t0) / 3600; return { t0, cloud: Array.from({ length: n }, (_, i) => f(t0 + 3600 * i, i)), rh: Array.from({ length: n }, () => 50), rain: Array.from({ length: n }, (_, i) => (i % 48 === 7 ? 1 : 0)) }; };

check('weeks: 1 to 7 January week 1, 8 January week 2, 31 December week 52', C.weekOf(1) === 1 && C.weekOf(7) === 1 && C.weekOf(8) === 2 && C.weekOf(365) === 52 && C.weekOf(366) === 52);
check('calendar day of a JD: 2026-03-01 is day 60, 2024-03-01 day 61 (leap year)', C.calendarDay(O.jdFromDate(Date.UTC(2026, 2, 1, 18))).doy === 60 && C.calendarDay(O.jdFromDate(Date.UTC(2024, 2, 1, 3))).doy === 61);
{
  const site = KPNO, N = C.nightsOf(year(2023, () => 30, site), site);
  const jd0 = O.jdFromDate(Date.UTC(2023, 0, 1)), dark = O.darkIntervals(jd0, jd0 + 365 - 1 / 24, site, C.SUN_LIMIT).filter(([s, e]) => s > jd0 + 1e-9 && e < jd0 + 365 - 1 / 24 - 1e-9);
  check('a constant sky: one night per dark interval inside the year, each 30%', N.length === dark.length && N.every((n) => n.cloud === 30) && N.length >= 362, `${N.length} nights`);
  const evenings = N.map((n) => C.calendarDay(n.evening));
  check('each night dated by its local evening: one a day, the first 31 December (00 UT is 17:00 in Arizona, before dusk)', evenings[0].year === 2022 && evenings[0].doy === 365 && N.every((n, i) => i === 0 || Math.abs(n.evening - N[i - 1].evening - 1) < 1e-9), `${evenings[0].year}-${evenings[0].doy} … ${evenings[evenings.length - 1].doy}`);
  check('rain: the sum inside the night (1 mm every other day at 07 UT, local midnight in Arizona)', N.every((n) => n.rain === 0 || n.rain === 1) && Math.abs(N.filter((n) => n.rain === 1).length - N.length / 2) <= 1);
}
{
  const site = PARANAL, rec = year(2022, (t, i) => i, site), N = C.nightsOf(rec, site), jd0 = rec.t0 / 86400 + 2440587.5;
  const bad = N.filter((n) => { const i0 = Math.ceil((n.start - jd0) * 24), i1 = Math.floor((n.end - jd0) * 24); return Math.abs(n.cloud - (i0 + i1) / 2) > 1e-9 || n.hours !== i1 - i0 + 1; });
  check('a ramp: each night\'s mean is the mean of the hours inside it', !bad.length && N.length > 360, `${N.length} nights, ${bad.length} wrong`);
}
{
  const site = KPNO, f = (t) => { const m = new Date(t * 1000 - 19 * 3600e3).getUTCMonth();  /* the month of the evening: local time − 12 h */ return m >= 5 && m <= 7 ? 0 : 100; };
  const N = [2021, 2022].flatMap((y) => C.nightsOf(year(y, f, site), site)), F = C.fold(N);
  check('seasons: June to August all clear, other months all overcast', F.months.every((m, i) => (i >= 5 && i <= 7 ? m.clear === 1 && m.mean === 0 : m.clear === 0 && m.mean === 100)), F.months.map((m) => m.clear).join(' '));
  check('weeks: 52, each with 13 to 16 nights from two years', F.weeks.length === 52 && F.weeks.every((w) => w.n >= 12 && w.n <= 16), F.weeks.map((w) => w.n).join(','));
  const w = C.weekStats(F, O.jdFromDate(Date.UTC(2026, 6, 15, 6)), site.lon);
  check('the week of a date: 14 July (evening) is week 28, all clear', w.week === 28 && w.clear === 1, `week ${w.week}`);
}
{
  const site = LAPALMA, a = year(2023, () => 40, site), b = year(2024, () => 40, site), J = C.joinRecords([b, a]);   // 00 UT is 23:00 there: New Year cuts a night
  const sep = [...C.nightsOf(a, site), ...C.nightsOf(b, site)], joined = C.nightsOf(J, site);
  check('two years joined: the night across New Year counted once, no others lost', joined.length === sep.length + 1 && J.cloud.length === a.cloud.length + b.cloud.length, `${sep.length} → ${joined.length}`);
  const gap = C.joinRecords([a, { ...b, t0: b.t0 + 48 * 3600, cloud: b.cloud.slice(48), rh: b.rh.slice(48), rain: b.rain.slice(48) }]);
  check('a gap between records filled with null', gap.cloud.length === a.cloud.length + b.cloud.length && gap.cloud[a.cloud.length] === null && gap.cloud[a.cloud.length + 48] === 40);
}
{
  const S = C.stats(Array.from({ length: 101 }, (_, i) => ({ cloud: i, rh: i, rain: i < 30 ? 1 : 0 })));
  check('stats of 0..100: mean 50, quartiles 25 / 50 / 75, clear 20/101, usable 50/101, rainy 30/101', S.n === 101 && S.mean === 50 && S.q25 === 25 && S.median === 50 && S.q75 === 75 && Math.abs(S.clear - 20 / 101) < 1e-12 && Math.abs(S.usable - 50 / 101) < 1e-12 && Math.abs(S.rainy - 30 / 101) < 1e-12);
  check('stats of nothing: n 0 and nulls', C.stats([]).n === 0 && C.stats([{ cloud: null }]).mean === null);
  const A = C.agreement([1, 2, 3, 4, null], [5, 7, 9, 11, 3]);
  check('agreement of y = 2x + 3: r = 1, bias = mean(x) − mean(y), n 4', A.n === 4 && Math.abs(A.r - 1) < 1e-12 && Math.abs(A.bias - (2.5 - 8)) < 1e-12);
}
{
  const N = C.nightsOf(year(2023, () => 10, NORTH), NORTH), months = C.fold(N).months.map((m) => m.n);
  check('60° N: no nautical night in June, nights in January', months[5] === 0 && months[0] >= 30, months.join(' '));
  const D = C.dailyCloud(C.nightsOf(year(2023, () => 10, KPNO), KPNO), O.noonBefore(O.jdFromDate(Date.UTC(2023, 0, 1, 19)), KPNO.lon), 365);
  check('one integer a day from the first evening', D.length === 365 && D[0] === 10 && D.filter((x) => x === 10).length >= 360);
}
{
  const M = [0, 30, 100, 50], H = [0, 40, 20, null];
  check('two layers at random: 1 − (1 − M)(1 − H); clear when both are; overcast when either is; no value when one is missing', C.midHigh(M[0], H[0]) === 0 && Math.abs(C.midHigh(30, 40) - 58) < 1e-9 && C.midHigh(100, 20) === 100 && C.midHigh(50, null) === null);
}
console.log(ok ? '\nall ok' : '\nFAILURES'); process.exit(ok ? 0 : 1);
