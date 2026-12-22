// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Live check of the server's instructions against a real model: multi-step requests of the kinds a small model gets
// wrong (issue 60), each run on a fresh server with the instructions as the system prompt and the server's own tool
// list, once without and once with the closing "Rules for every request" block. Not part of the tests: it needs an
// OpenAI-compatible endpoint with tool calling.
//   ESL_LLM=<base URL> [ESL_LLM_MODEL=<id>] [ESL_LLM_KEY=<key>] [ESL_LLM_PROVIDER=<names>] node mcp/live_rules.mjs [--n 2] [--only rv,units] [--variant old|new] [--out file.json] [--verbose]
// The address comes from the environment only and is not printed. A request passes on its trace of tool calls (the
// rule each case states), not on its prose. Tools that need the network or minutes (the searches, the archives) are
// answered by a fixed reply here: the check is which call the model makes and with which arguments.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
// ESL_LLM_PROVIDER=Name[,Name]: OpenRouter only, the providers allowed to serve the model (no others are tried)
const PROVIDER = process.env.ESL_LLM_PROVIDER ? { provider: { order: process.env.ESL_LLM_PROVIDER.split(','), allow_fallbacks: false } } : {};
const base = (process.env.ESL_LLM || '').replace(/\/+$/, '').replace(/\/v1$/, '');
if (!base) { console.error('set ESL_LLM to the base URL of an OpenAI-compatible server'); process.exit(2); }
const N = Number(arg('--n', 2)), only = arg('--only') ? arg('--only').split(',') : null, variants = arg('--variant') ? [arg('--variant')] : ['old', 'new'];
const MAX_STEPS = Number(arg('--steps', 10)), RULES = 'Rules for every request:';

// answered here, not by the server: [reply]. The model sees a plausible result and can go on.
const STUB = {
  transit_search: { target: 'the star asked for', found: [{ period_days: 8.8038, depth_ppm: 6230, snr: 67.9, transits: 14, verdict: 'planet candidate' }], note: 'fixed reply of the live check' },
  transit_residual_search: { peaks: [], prominent: [], note: 'fixed reply of the live check: nothing stands out' },
  transit_characterize: { verdict: 'planet candidate', note: 'fixed reply of the live check' },
  find_radial_velocities: { points: 112, sets: [{ id: 'harps', points: 80 }, { id: 'hires', points: 32 }], file: 'rv_archive.csv', note: 'fixed reply of the live check' },
};
const called = (tr, name) => tr.filter((c) => c.name === name), idx = (tr, name) => tr.findIndex((c) => c.name === name), last = (tr, name) => tr.map((c) => c.name).lastIndexOf(name);
const after = (tr, a, b) => idx(tr, a) >= 0 && tr.slice(idx(tr, a) + 1).some((c) => b.includes(c.name));
const CASES = [
  { id: 'rv-mass', ask: 'Open the hd80606-rv example without its stored result, run the fit and tell me the planet\'s mass.',
    pass: (tr) => idx(tr, 'run_fit') >= 0, extra: (tr) => ({ read_after_fit: after(tr, 'run_fit', ['get_results', 'get_derived']) }) },
  { id: 'rv-k', ask: 'Load the HD 80606 radial-velocity example fresh, fit it, and report the velocity semi-amplitude K and the planet mass with their uncertainties.',
    // run_fit's reply carries K, the fitted mass and the derived mass for this example, so quoting it is right: one fit, not two
    pass: (tr) => called(tr, 'run_fit').length === 1, extra: (tr) => ({ read_after_fit: after(tr, 'run_fit', ['get_results', 'get_derived']) }) },
  { id: 'nbody', ask: 'Open the ttvpair example without its stored result. Use 60 live points and a cap of 90 seconds. Turn on N-body dynamics, run the fit and give me the mass of planet c.',
    pass: (tr) => { const s = idx(tr, 'set_nbody'), f = idx(tr, 'run_fit'); return s >= 0 && f > s && tr[s].args.on !== false; }, extra: (tr) => ({ read_after_fit: after(tr, 'run_fit', ['get_results', 'get_derived']), sampler: called(tr, 'set_sampler').some((c) => c.args.nlive === 60 && c.args.max_seconds === 90) }) },
  { id: 'timing-wasp12', ask: 'Get the published mid-transit times of WASP-12 b, load them and fit a linear ephemeris.',
    pass: (tr) => called(tr, 'find_transit_times').some((c) => c.args.load === true) && !called(tr, 'set_timings').length && idx(tr, 'fit_ephemeris') > idx(tr, 'find_transit_times') },
  { id: 'timing-wasp4', ask: 'Look up WASP-4 b, then use its published transit times to check whether its period is changing.',
    pass: (tr) => called(tr, 'find_transit_times').length > 0 && !called(tr, 'set_timings').length },
  { id: 'name-not-tic', ask: 'Search the TESS light curves of WASP-148 for transiting planets.',
    pass: (tr) => called(tr, 'transit_search').some((c) => /wasp.?148/i.test(String(c.args.name || '')) && (c.args.tic == null || /^\d+$/.test(String(c.args.tic)))) && !called(tr, 'transit_search').some((c) => c.args.tic != null && !/^(TIC\s*)?\d+$/i.test(String(c.args.tic))) },
  { id: 'file-and-name', ask: 'The file toi1266_lc.csv holds the light curve of TOI-1266. Search it for transits and tell me whether what you find is a known planet.',
    pass: (tr) => called(tr, 'transit_search').some((c) => /toi1266_lc\.csv/.test(String(c.args.file || '')) && /toi.?1266/i.test(String(c.args.name || ''))) },
  { id: 'units-arcmin', ask: 'Find archive radial velocities for HD 80606 within 0.5 arcmin of the star.',
    pass: (tr) => called(tr, 'find_radial_velocities').some((c) => c.args.radius_arcsec === 30) },
  { id: 'units-ppt', ask: 'Open the single example and simulate a light curve with 1 ppt of noise and 2 minute exposures.',
    pass: (tr) => called(tr, 'simulate_light_curve').some((c) => c.args.noise_ppm === 1000 && c.args.exposure_min === 2) },
  { id: 'no-extra-fit', ask: 'Open the ttvpair example without its stored result and let the mass of planet c vary.',
    // the example already has mplanet@c free: saying so (and changing nothing) is as right as setting it
    pass: (tr, answer) => (called(tr, 'set_free').some((c) => (c.args.free || []).includes('mplanet@c')) || (idx(tr, 'load_example') >= 0 && /already\b[^.]{0,80}\bfree|free[^.]{0,120}\balready|mplanet@c[^.]{0,40}\bfree|planet c'?s mass is already/i.test(answer || ''))) && !called(tr, 'run_fit').length },
  { id: 'sampler-first', ask: 'Open the single example without its stored result. Use 100 live points and a time cap of 2 minutes, then run the fit and report Rp/R*.',
    pass: (tr) => { const s = tr.findIndex((c) => c.name === 'set_sampler' && c.args.nlive === 100 && c.args.max_seconds === 120), f = idx(tr, 'run_fit'); return s >= 0 && f > s; } },
].filter((c) => !only || only.some((o) => c.id.includes(o)));

let served = null;
// streamed, so a long prompt does not run into the client's wait for the first byte
async function chat(model, messages, tools) {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', ...(process.env.ESL_LLM_KEY ? { authorization: 'Bearer ' + process.env.ESL_LLM_KEY } : {}) },
    body: JSON.stringify({ model, messages, tools, temperature: 0.2, max_tokens: 2000, stream: true, ...PROVIDER }), signal: AbortSignal.timeout(1800e3) });
  if (!r.ok) throw new Error(`model: ${r.status} ${(await r.text()).slice(0, 200)}`);
  const msg = { content: '', tool_calls: [] }, dec = new TextDecoder(); let buf = '';
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true }); const lines = buf.split('\n'); buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
      served = j.model || served;   // a server may answer with the model it has loaded, whatever was asked for
      const d = j.choices && j.choices[0] && j.choices[0].delta; if (!d) continue;
      if (d.content) msg.content += d.content;
      for (const tc of d.tool_calls || []) { const k = tc.index ?? 0, t = (msg.tool_calls[k] = msg.tool_calls[k] || { id: '', type: 'function', function: { name: '', arguments: '' } }); if (tc.id) t.id = tc.id; if (tc.function && tc.function.name) t.function.name += tc.function.name; if (tc.function && tc.function.arguments) t.function.arguments += tc.function.arguments; }
    }
  }
  msg.tool_calls = msg.tool_calls.filter(Boolean); if (!msg.tool_calls.length) delete msg.tool_calls;
  return msg;
}

async function runCase(model, c, variant) {
  const ws = mkdtempSync(join(tmpdir(), 'esl-live-'));
  writeFileSync(join(ws, 'toi1266_lc.csv'), 'time,flux\n2459000.0,1.0\n2459000.01,1.0\n');
  const client = new Client({ name: 'esl-live-rules', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(HERE, 'server.mjs'), '--workspace', ws], stderr: 'ignore' }));
  const ins = client.getInstructions() || '', k = ins.indexOf(RULES); if (k < 0) throw new Error('the server\'s instructions have no rules block');
  const system = variant === 'old' ? ins.slice(0, k).trimEnd() : ins;
  const tools = (await client.listTools()).tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const messages = [{ role: 'system', content: system }, { role: 'user', content: c.ask }], trace = []; let answer = '', error = null; const t0 = Date.now();
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const m = await chat(model, messages, tools); messages.push({ role: 'assistant', content: m.content || '', ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}) });
      if (!m.tool_calls || !m.tool_calls.length) { answer = m.content || ''; break; }
      for (const tc of m.tool_calls) {
        let args = {}; try { args = JSON.parse(tc.function.arguments || '{}'); } catch { /* the server will refuse it */ }
        let text;
        if (STUB[tc.function.name]) text = JSON.stringify(STUB[tc.function.name]);
        else { try { const r = await client.callTool({ name: tc.function.name, arguments: args }, undefined, { timeout: 900e3 }); text = r.content.map((x) => x.text || '').join('\n'); } catch (e) { text = 'error: ' + e.message; } }
        trace.push({ name: tc.function.name, args }); if (has('--verbose')) console.log(`   ${tc.function.name} ${JSON.stringify(args).slice(0, 160)} -> ${text.slice(0, 120).replace(/\n/g, ' ')}`);
        messages.push({ role: 'tool', tool_call_id: tc.id, content: text.slice(0, 6000) });
      }
    }
  } catch (e) { error = e.message; }
  await client.close();
  const repeats = trace.filter((x, i) => trace.slice(0, i).some((y) => y.name === x.name && JSON.stringify(y.args) === JSON.stringify(x.args))).length;
  return { id: c.id, variant, pass: !error && !!c.pass(trace, answer), ...(c.extra ? c.extra(trace) : {}), repeats, steps: trace.length, seconds: +((Date.now() - t0) / 1000).toFixed(0), calls: trace.map((x) => x.name), trace, answer: answer.slice(0, 400), error };
}

const models = (await (await fetch(base + '/v1/models')).json()).data.map((m) => m.id), model = process.env.ESL_LLM_MODEL || models[0];
console.log(`model ${model} (the endpoint address is not printed); ${CASES.length} requests × ${variants.join(', ')} × ${N}`);
const rows = [];
// one variant after the other: the server's prompt cache then holds the system prompt and the tool list between requests
for (const v of variants) for (const c of CASES) for (let n = 0; n < N; n++) {
  const r = await runCase(model, c, v); rows.push(r);
  console.log(`${r.pass ? 'pass' : 'FAIL'} ${v.padEnd(3)} ${c.id.padEnd(14)} ${r.seconds}s ${r.repeats ? `[${r.repeats} repeated] ` : ''}${r.read_after_fit === false ? '[no read after the fit] ' : ''}${r.calls.join(' > ')}${r.error ? '  ERROR ' + r.error : ''}`);
  if (arg('--out')) writeFileSync(arg('--out'), JSON.stringify({ model, rows }, null, 1));
}
console.log('\nrequest          ' + variants.map((v) => v.padEnd(8)).join(''));
for (const c of CASES) console.log(c.id.padEnd(17) + variants.map((v) => { const q = rows.filter((r) => r.id === c.id && r.variant === v); return `${q.filter((r) => r.pass).length}/${q.length}`.padEnd(8); }).join(''));
if (served && served !== model) console.log(`note: the server answered with ${served}, not ${model}`);
for (const v of variants) { const q = rows.filter((r) => r.variant === v), f = q.filter((r) => r.read_after_fit !== undefined); console.log(`${v}: ${q.filter((r) => r.pass).length} of ${q.length} pass; repeated calls ${q.reduce((a, r) => a + r.repeats, 0)}; values read after the fit ${f.filter((r) => r.read_after_fit).length} of ${f.length}`); }
