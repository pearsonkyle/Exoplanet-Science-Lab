// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Live check of the assistant's harness against a real OpenAI-compatible endpoint, without a browser: the
// same tools on a session document (src/assistant/docApi.js). Not part of `npm test`.
//   ESL_LLM=<base URL of your server> node test/assistant_live.mjs ["a request" ...]      (ESL_LLM_MODEL, ESL_LLM_KEY, ESL_STEPS optional; ESL_WHERE=browser adds the page's tools that need no page, such as find_transit_times)
// The address comes from the environment only: it is not written in this repository and not printed.
// Prints every tool call with its result, the final answer and the verdict of the number check, then steps and seconds per request.
import { readFileSync } from 'node:fs';
import { createTools, memoryFiles } from '../src/assistant/tools.js';
import { createDocApi } from '../src/assistant/docApi.js';
import { createAgent, listModels, normalizeBase } from '../src/assistant/agent.js';
const base = normalizeBase(process.env.ESL_LLM || '');
if (!base) { console.error('set ESL_LLM to the base URL of an OpenAI-compatible server'); process.exit(2); }
const pub = (p) => new URL('../public/' + p, import.meta.url);
const api = createDocApi({ fetchText: async (p) => readFileSync(pub(p), 'utf8'), fetchJson: async (n) => JSON.parse(readFileSync(pub('catalog/' + n), 'utf8')) });
const files = memoryFiles(), tools = createTools({ api, files, fetchJson: async (n) => JSON.parse(readFileSync(pub('catalog/' + n), 'utf8')), where: process.env.ESL_WHERE || 'mcp', siteBytes: async (p) => new Uint8Array(readFileSync(pub(p))), siteJson: async (p) => JSON.parse(readFileSync(pub(p), 'utf8')) });
for (const a of (process.env.ESL_ATTACH || '').split(',').filter(Boolean)) files.add(a.split('/').pop(), readFileSync(a, 'utf8'));
const models = await listModels(base, { apiKey: process.env.ESL_LLM_KEY }), model = models.find((m) => m.id === process.env.ESL_LLM_MODEL) || models[0];
// LM Studio gives the context of a loaded model only on its own list (the chat panel reads it the same way, in presets.js)
if (!model.context) { try { const j = await (await fetch(base.replace(/\/v1$/, '') + '/api/v0/models')).json(); const x = (j.data || []).find((m) => m.id === model.id && m.state === 'loaded'); if (x) model.context = x.loaded_context_length; } catch { /* not LM Studio */ } }
console.log(`model ${model.id} · context ${model.context ?? 'unknown'} (the endpoint address is not printed)`);
const agent = createAgent({ base, model: model.id, apiKey: process.env.ESL_LLM_KEY, contextLimit: process.env.ESL_CTX ? Number(process.env.ESL_CTX) : model.context, tools, maxSteps: Number(process.env.ESL_STEPS || 12), protocol: process.env.ESL_PROTOCOL || 'auto', stream: process.env.ESL_STREAM !== '0',
  confirm: async ({ name, reason }) => { console.log(`   [confirm] ${name}: ${reason} -> yes`); return true; },
  onEvent(ev) {
    if (ev.type === 'tool_start') console.log(` -> ${ev.name} ${JSON.stringify(ev.args)}`);
    else if (ev.type === 'tool_end') console.log(`    ${ev.ok ? 'ok' : 'FAILED'} (${ev.ms} ms) ${ev.text.slice(0, 400)}${ev.text.length > 400 ? '…' : ''}`);
    else if (ev.type === 'assistant') console.log(`${ev.final ? '\nANSWER' : ' ..'} ${ev.text}`);
    else if (ev.type === 'note' || ev.type === 'error') console.log(` [${ev.type}] ${ev.text || ev.message}`);
    else if (ev.type === 'context' && ev.trimmed) console.log(` [context] ${ev.tokens} of ${ev.limit} tokens: ${ev.trimmed}`);
    else if (ev.type === 'cap') console.log(` [cap] ${ev.steps} steps: continuing would need the user's click`);
    else if (ev.type === 'done') console.log(`\n== ${ev.reason}: ${ev.steps} model steps, ${ev.seconds.toFixed(1)} s ==`);
  } });
const asks = process.argv.slice(2).length ? process.argv.slice(2) : ['Load the single-transit example, free the eccentricity, run the fit and tell me Rp/R*.'];
for (const q of asks) { console.log(`\nUSER ${q}`); await agent.send(q); const c = agent.turns.at(-1).check; console.log(`number check: ${!c ? 'not made (no answer)' : c.ok ? 'passed' : `FAILED (not in any tool result: ${c.unsupported.join(', ') || 'none'}; without uncertainty: ${c.bare.join('; ') || 'none'}) -> table appended`}`); }
console.log(JSON.stringify(agent.info()));
