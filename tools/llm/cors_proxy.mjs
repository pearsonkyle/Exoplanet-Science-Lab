#!/usr/bin/env node
// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// A CORS front for an OpenAI-compatible model server (vLLM, llama.cpp, ...) so the site's assistant can call it from a
// browser. vLLM's --allowed-origins takes exact origins only; this matches them by pattern: pages served from this
// computer (localhost, 127.x.x.x, [::1]), from a Tailscale address (100.x.x.x), and the site itself.
//
//   node tools/llm/cors_proxy.mjs --target http://127.0.0.1:8000 --port 1234 [--host 0.0.0.0] [--origin <regex>]...
//
// Run the model server on another port (bound to 127.0.0.1 if only this front should reach it) and point clients at
// this one. Requests are passed through unchanged (streaming included) without their Origin header, so the model
// server's own CORS check does not apply; the answer carries Access-Control-Allow-Origin only for an allowed origin.
// No dependency beyond Node 20.
import http from 'node:http';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const all = (k) => argv.flatMap((a, i) => (a === k ? [argv[i + 1]] : []));
const target = new URL(opt('--target', 'http://127.0.0.1:8000')), port = Number(opt('--port', '1234')), host = opt('--host', '0.0.0.0');

export const DEFAULT_ORIGINS = [
  /^https?:\/\/(localhost|127(\.\d{1,3}){3}|\[::1\])(:\d+)?$/,   // a page served on this computer
  /^https?:\/\/100(\.\d{1,3}){3}(:\d+)?$/,                       // a page served from a Tailscale address
  /^https:\/\/exoplanet\.science$/, /^https:\/\/pearsonkyle\.github\.io$/,   // the site
];
const allowed = [...DEFAULT_ORIGINS, ...all('--origin').map((r) => new RegExp(r))];
export const originAllowed = (o, list = DEFAULT_ORIGINS) => !!o && list.some((r) => r.test(o));

const server = http.createServer((req, res) => {
  const origin = req.headers.origin, ok = originAllowed(origin, allowed);
  const cors = ok ? { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-headers': req.headers['access-control-request-headers'] || 'content-type,authorization',
    'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-max-age': '600',
    // Chrome's private network access: a public page calling a private address asks first
    ...(req.headers['access-control-request-private-network'] ? { 'access-control-allow-private-network': 'true' } : {}) } : {};
  if (req.method === 'OPTIONS') { res.writeHead(ok ? 204 : 403, cors); return res.end(ok ? undefined : `origin not allowed: ${origin}`); }
  if (origin && !ok) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end(`origin not allowed: ${origin}`); }
  const headers = { ...req.headers, host: target.host }; delete headers.origin; delete headers.referer;
  const up = http.request({ hostname: target.hostname, port: target.port || 80, path: req.url, method: req.method, headers }, (r) => {
    const h = { ...r.headers }; for (const k of Object.keys(h)) if (k.startsWith('access-control-')) delete h[k];
    res.writeHead(r.statusCode, { ...h, ...cors }); r.pipe(res);
  });
  up.on('error', (e) => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify({ error: { message: `model server: ${e.message}` } })); });
  req.on('aborted', () => up.destroy());
  req.pipe(up);
});
server.listen(port, host, () => console.log(`CORS front on ${host}:${port} -> ${target.origin}; origins: ${allowed.map(String).join(' ')}`));
