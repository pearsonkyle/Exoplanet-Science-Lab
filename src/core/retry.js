// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Requests to services outside the site (MAST, VizieR, the Gaia archive, the data repository), asked again a limited
// number of times when the failure is the kind that passes: a dropped connection, a timeout, a busy server (408, 429,
// 5xx), and for services known to do it (MAST) a 404 for a file that is there. Anything else (403, 400, a real 404)
// is final at once. No request is tried more than `tries` times, each try has its own timeout, and the waits between
// tries are short and grow (wait, 2 wait, ...), so the longest a call can take is tries x timeout + the waits.
// No DOM: Node, the pages and the Python package's engine use the same function with their own `fetch`.

export const RETRY_STATUS = [408, 425, 429, 500, 502, 503, 504];
export const RETRY_MAX = 5;           // the most tries any caller may ask for

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch with a limit: returns the Response of the first try that answered with a status outside `retryOn`
 * (so the caller still checks r.ok), or throws after `tries` tries with the last failure named.
 * opts: tries (default 3, at most RETRY_MAX), timeout per try in ms (default 60 s; 0 for none), wait before the
 * second try in ms (default 2000), retryOn (statuses tried again; default RETRY_STATUS), also (more statuses, e.g.
 * [404] for MAST), fetch (default the global), sleep (for tests), what (the service's name for the message).
 */
export async function fetchRetry(url, init = {}, opts = {}) {
  const tries = Math.max(1, Math.min(RETRY_MAX, opts.tries ?? 3)), timeout = opts.timeout ?? 60e3, wait = opts.wait ?? 2000;
  const again = new Set([...(opts.retryOn || RETRY_STATUS), ...(opts.also || [])]), f = opts.fetch || globalThis.fetch, sleep = opts.sleep || pause;
  const what = opts.what || (() => { try { return new URL(String(url)).host; } catch { return 'the server'; } })();
  let last = '';
  for (let k = 0; k < tries; k++) {
    if (k) await sleep(wait * k);
    try {
      const r = await f(url, timeout > 0 ? { ...init, signal: AbortSignal.timeout(timeout) } : init);
      if (!again.has(r.status)) return r;
      last = `HTTP ${r.status}`;
      try { await r.arrayBuffer(); } catch { /* the body of a failed answer: dropped */ }
    } catch (e) {
      if (init.signal && init.signal.aborted) throw e;              // the caller stopped it: not a failure to try again
      last = e && e.name === 'TimeoutError' ? `no answer in ${Math.round(timeout / 1000)} s` : String((e && e.message) || e);
    }
  }
  throw new Error(`${what} did not answer in ${tries} ${tries === 1 ? 'try' : 'tries'} (${last})`);
}

/**
 * A function asked again while it throws or its result is not ready: `fn(k)` up to `tries` times, `done(result)`
 * says whether the answer is final (MAST's query service answers "EXECUTING" or "ERROR" in a 200). Returns the last
 * result when none was final, so the caller can name what the service said.
 */
export async function askAgain(fn, { tries = 3, wait = 3000, done = () => true, sleep = pause } = {}) {
  const n = Math.max(1, Math.min(RETRY_MAX, tries)); let out, err = null;
  for (let k = 0; k < n; k++) {
    if (k) await sleep(wait * k);
    try { out = await fn(k); err = null; if (done(out)) return out; } catch (e) { err = e; }
  }
  if (err) throw err;
  return out;
}
