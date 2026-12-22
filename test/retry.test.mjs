// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// src/core/retry.js with a scripted fetch: which failures are asked again, how often, how long it can take.
import { fetchRetry, askAgain, RETRY_MAX } from '../src/core/retry.js';

let ok = true;
const check = (name, cond, info = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info ? '   ' + info : ''}`); if (!cond) ok = false; };
const res = (status, body = '') => new Response(body, { status });
const script = (steps) => { const calls = []; const f = async (url, init) => { calls.push(init); const s = steps[Math.min(calls.length - 1, steps.length - 1)]; if (s instanceof Error) throw s; return typeof s === 'function' ? s(init) : s; }; f.calls = calls; return f; };
const waits = () => { const w = []; const sleep = async (ms) => { w.push(ms); }; sleep.w = w; return sleep; };
const keep = setInterval(() => {}, 20);   // AbortSignal.timeout's timer does not hold Node open
const fails = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

{
  const f = script([res(503), new TypeError('fetch failed'), res(200, 'here')]), s = waits();
  const r = await fetchRetry('https://mast.stsci.edu/x', {}, { fetch: f, sleep: s });
  check('a busy server and a dropped connection are asked again; the third answer is returned', r.status === 200 && (await r.text()) === 'here' && f.calls.length === 3 && s.w.join() === '2000,4000', `${f.calls.length} requests, waits ${s.w.join(' and ')} ms`);
}
{
  const f = script([res(403)]), g = script([res(404)]), h = script([res(404), res(200)]);
  const a = await fetchRetry('https://a/x', {}, { fetch: f, sleep: waits() }), b = await fetchRetry('https://a/x', {}, { fetch: g, sleep: waits() }), c = await fetchRetry('https://a/x', {}, { fetch: h, sleep: waits(), also: [404] });
  check('403 and 404 are final at once; 404 is asked again only where the caller says the service does that', a.status === 403 && f.calls.length === 1 && b.status === 404 && g.calls.length === 1 && c.status === 200 && h.calls.length === 2);
}
{
  const f = script([res(500)]), m = await fails(fetchRetry('https://vizier.cds.unistra.fr/q', {}, { fetch: f, sleep: waits() }));
  const g = script([res(500)]), n = await fails(fetchRetry('https://a/x', {}, { fetch: g, sleep: waits(), tries: 99 }));
  check('a failure that does not pass ends after the limit, naming the service and the last answer; the limit cannot be raised past the cap', f.calls.length === 3 && /vizier\.cds\.unistra\.fr did not answer in 3 tries \(HTTP 500\)/.test(m) && g.calls.length === RETRY_MAX && !!n, m);
}
{
  const hang = (init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
  const f = script([hang]), t0 = performance.now(), m = await fails(fetchRetry('https://a/x', {}, { fetch: f, sleep: waits(), timeout: 60, tries: 2 })), dt = performance.now() - t0;
  check('a server that never answers: each try ends at its timeout, so the call ends', f.calls.length === 2 && /no answer in/.test(m) && dt < 1000, `${dt.toFixed(0)} ms for 2 tries of 60 ms`);
  const ac = new AbortController(); ac.abort();
  const g = script([(init) => { throw init.signal.reason; }]), e = await fails(fetchRetry('https://a/x', { signal: ac.signal }, { fetch: g, sleep: waits(), timeout: 0 }));
  check('a request the caller stopped is not asked again', g.calls.length === 1 && !!e);
}
{
  let n = 0; const s = waits();
  const r = await askAgain(async () => ['ERROR', 'EXECUTING', 'COMPLETE'][n++], { done: (v) => v === 'COMPLETE', sleep: s });
  let k = 0; const last = await askAgain(async () => { k++; return 'ERROR'; }, { done: (v) => v === 'COMPLETE', sleep: waits() });
  let j = 0; const thrown = await fails(askAgain(async () => { j++; throw new Error('down'); }, { sleep: waits(), tries: 50 }));
  check('a query answered "not ready" is asked again up to the limit; the last answer or error comes back', r === 'COMPLETE' && n === 3 && s.w.join() === '3000,6000' && last === 'ERROR' && k === 3 && thrown === 'down' && j === RETRY_MAX);
}
clearInterval(keep);
process.exit(ok ? 0 : 1);
