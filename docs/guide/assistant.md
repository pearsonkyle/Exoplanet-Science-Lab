# Assistant and your own LLM

Every page has a chat bubble (bottom right). The assistant works the page through the same controls you have: it sets up the planner, reduces images, loads data, sets priors, runs fits and experiments, and writes the report. What it changes is listed under **Actions** and can be undone. Every number it quotes is checked against the tool results.

No model is built in: it talks to a server **you** run or choose, through the OpenAI chat API. Your messages, a summary of the page and tool results go only to that server.

## Choose a model

A model with **tool calling** and **16k tokens of context or more** works best (Qwen 3 / Qwen 2.5 Instruct, Llama 3.1+ Instruct, Mistral Small, Gemma 3/4 and similar; 7B and up is comfortable, 4B works for short tasks). In the panel: cog (**Settings**) → choose the server → **Test connection** → pick the model. **Tools on this page** lists what the assistant may do here, with a switch for each.

## Run a server on your computer

The simplest set-up: the model on the same machine as the browser.

| Server | Start it | Address in Settings |
| --- | --- | --- |
| **LM Studio** | Developer tab → Start server (port 1234); switch on **Enable CORS** in the server settings | preset *LM Studio on this computer* |
| **Ollama** | `OLLAMA_ORIGINS="*" ollama serve`, then `ollama pull qwen2.5:7b-instruct` | Custom: `http://localhost:11434/v1` |
| **llama.cpp** | `llama-server -m model.gguf --jinja -c 16384 --port 8080` | Custom: `http://localhost:8080/v1` |
| **vLLM** | `vllm serve Qwen/Qwen2.5-7B-Instruct --enable-auto-tool-choice --tool-call-parser hermes` | Custom: `http://localhost:8000/v1` |

From an https page, Chrome asks once whether the site may "access devices on your local network": allow it. Safari does not let https pages call `http://localhost`; use Chrome, Edge or Firefox, or run the site locally.

## A model on another machine (a GPU box, a lab server)

Browsers block an https page from calling plain `http://` on another machine (mixed content). Three ways round it:

1. **Give the server https.** With Tailscale on both machines: `tailscale serve --bg --https=443 http://localhost:8000` on the GPU box, then use `https://<box>.<tailnet>.ts.net/v1` as the Custom address. Or put Caddy/nginx with a certificate in front of it. The server must answer CORS: llama.cpp does by default, Ollama needs `OLLAMA_ORIGINS`, vLLM refuses browsers unless started with `--allowed-origins '["https://exoplanet.science"]'` (exact addresses only). To allow pages on this computer, on Tailscale addresses (`100.x.x.x`) and the site at once, run vLLM on another port and put `node tools/llm/cors_proxy.mjs --target http://127.0.0.1:8000 --port 1234` in front of it: it matches origins by pattern and refuses the rest.
2. **Run the site locally** (`npm run dev`, [getting started](./getting-started)): an `http://localhost` page may call `http://` addresses on your network.
3. **Use MCP instead**: a desktop client (Claude Desktop, Claude Code, an IDE agent with your local model) drives the same tools through the [MCP server](./mcp), with no browser limits.

An API key, if your server needs one, is kept for the browser tab only unless you tick "remember".

## What it can do on each page

The full tool list, generated from the code, is in the [tool reference](../reference/mcp-tools). In short: Plan (site, dates, events, limits, list and open transits), Observatory (find a site, the site and its weather links, the weather now and the forecast of each night's dark hours from Open-Meteo, the cloud climate of a week or month, tonight's transits with the cloud over each, open Plan there), Observe (site, time, target, filters, visible list), Photometry (frames, examine a star, focus map, stars, apertures and options, archive sectors, preparation, run, AAVSO report, hand-off), Spectroscopy (load, simulate, bins, fits, spectrum, export), Atmosphere (get, load a world, look up a planet, set, spectrum, fit a spectrum file: a retrieval), Retrieval (get, set what is free and its limits, load a spectrum file, simulate one, run, stop, export: see [Retrieval](./retrieval)), Star (get, look up, set, export), Search (query, planet, open), Survey (list systems, open one, read every number of the open system, follow up a prominent dip of its residual search, save it as a short paper: see below), Methods (find a method with its checks, BibTeX), and the analyzer (about 58 tools, ending with `write_report`, the standard project report with its BibTeX, session and figures).

## What the assistant keeps track of

A small local model forgets, and its context is short, so the harness keeps the record for it. Every step the model
is sent, after the conversation, a state card that the app writes afresh:

| Tracker | What it holds | Why |
|---|---|---|
| Page and system | the page, the system loaded, the star | the model never has to ask what is open |
| Data | each data set with its handle, size and whether it is in the fit | data are named, never sent |
| Parameters and sampler | what is free with its prior, what is fixed, a running fit | no stale values |
| Fit and runs | the headline numbers of the last fit, the runs on this data with ln Z | comparisons survive long chats |
| Found so far | one line per analysis tool: ephemeris, O−C periodogram, companion estimate, companion search, noise, stability, model comparison | results outlive the trimming of old tool output |
| Files | attached and written files with sizes | the model can refer to them by name |

Old tool results are cut to a line and old requests to a summary when the context fills; the "Found so far" lines
are not, so a result from twenty steps ago can still be quoted exactly. The list empties when another system is
loaded. Numbers in an answer are checked against the tool results and the card; one that is in neither is pointed
out under the answer.

**Compaction.** When earlier requests no longer fit the history budget, the model is asked once, in a short extra
request without tools, to summarise them: what was asked, what was done and the results with their numbers. Each
summary is kept with its request (and in the saved conversation), so it is written once; without it, or if the
model's reply is unusable, a request is carried as the list of tools it used and the start of its answer. The tool
results themselves are never thrown away: `read_result` and the number check still see them. Settings, "have the
model summarise them", turns this off. **Compact now** (in the Context view) summarises every finished request at
once and sends them as summaries from then on, to start a long session's next part with a small prompt.

**Context view** (the layers icon in the panel's header): what the next request carries, as a bar against the
model's window and in tokens per part (instructions, tool definitions with how many are shown and how many wait
behind `more_tools`, page state, conversation), the history budget and the room kept for the answer, the
characters per token measured on the server's last reply, and each request of the conversation with how it is
carried (whole, results shortened, a template summary, the model's summary) and, for a summary, its text.
**Save what is sent** writes the exact messages of the next request as JSON.

## A timing analysis, start to finish

Ask: *"Load TOI-2202 b with its published transit times. Is there a periodic timing variation, and what companion
could cause it?"* The assistant calls `lookup_planet`, `find_transit_times` (or `set_timings` with your file),
`fit_ephemeris`, `timing_periodogram`, then `companion_estimate`: the O−C fitted with two sinusoids and looked up
in a table of 219,504 three-body simulations ([how](./ttv-table)); with `eccentric` also in the table of
eccentric companions. It passes the estimate's `search_options` to
`companion_search` (N-body simulations against the times), and on a significant result `add_companion` and
`run_fit` give the masses with uncertainties. The ranges from the table are starting bounds; the assistant is told
to report them as such.

Times alone are enough: with no planet loaded, `fit_ephemeris` finds the period from the times themselves (the
longest period that puts every time on a whole orbit; its fractions fit as well and are named), keeps it, and
`timing_periodogram` follows. A period you give is taken as an approximation: the period within 15% of it that
counts the orbits is used, and the result says so. When the loaded planet's period does not fit the times (another
planet's times), the result gives the period they do follow. The same holds in Python (`esl.fit_ephemeris` with
no period; `refine_period=False` keeps a period as given).

To fit a planet's TESS transits without a file of your own, `load_tess_windows` loads the ESL TESS survey's
windows around every transit it timed (the Timing tab's "Load our TESS transit windows"; MCP: `tess_windows`).

## A system of the survey as a short paper

On a survey system page (`survey/<system>/`), **Report (Markdown)** saves everything the page shows as a short
paper: abstract, data, methods, tables of results, caveats, how to reproduce it, references. **Write-up by the
assistant** has your model read the page's numbers (`survey_system`), write the abstract and save the report
(`survey_report`). Numbers in its abstract that are not on the page are returned to it to correct and are listed
in the file if they remain; an abstract that calls a flag or a table companion a detection is refused. Without a
model the report still has an abstract, assembled from the facts.

When the system's residual search has a prominent dip (above the search's threshold, or a candidate seen in every
season that is not an alias), the Follow-up card shows it folded and a button, **Follow up this candidate**; the
assistant's `survey_follow_up` does the same. It opens Photometry with the star's TESS light curves, its known planets
and the candidate (`analyze/photometry/?tic=…&signal=P,T0,duration_h,name&depth=ppm`), prepares the transit windows,
and "Open the transit windows in Analyze" hands over the candidate's windows alone, with its ephemeris, Rp/R★ from the
depth and a/R★ from a known planet of the star by Kepler's law: from there `fit_ephemeris`, `run_fit` and the N-body
tools. A dip is a candidate, never a detection; the card says when its orbit could not last beside the known planets.

## Equations, the Methods and the code

The chat renders LaTeX: `$...$` inline and `$$...$$` (or `\( \)`, `\[ \]`) on their own line, as MathML in the browser; a dollar amount ("$5") stays text. Ask "how is X computed?" and the assistant reads the [Methods](../METHODS) section that implements it (`explain_method`: the equations as the code evaluates them, assumptions, limits and the checks against other codes) and, when you want the code itself, the exact function (`read_source`, from the published repository). A question only reads: while a request is a question, the tools that change the analysis are refused.

## Dates

The assistant is told today's date with every request. When you plan, a date without a year is its next occurrence ("transits between January and July", asked in November, are next year's), a past date is moved to next year unless you ask about the past on purpose, a month on its own means the whole month, and a range you write ("between February and April") is planned as one span even when the model passes only one end. The planner covers 90 nights at a time; a longer range is cut there and the result says where to continue.

## A whole project from your data

Attach a light curve or radial velocities and ask for the project in one go, for example *"Set up the project: get the system parameters and priors from the catalogue, fit the orbit with a jitter for each instrument, explain the results, search the residuals for another periodic signal, and finish with the standard report."* The assistant loads the file, looks the system up (with velocities only, the orbit is set up for them: mass, period, e, ω, T mid and one jitter per instrument), fits, explains, runs `residual_periodogram` (Lomb–Scargle of the residuals with false-alarm probabilities, known planets, harmonics and 1-day aliases named, and a warning when the residuals exceed their errors) and writes the report with its BibTeX, session and figures. The app checks every number of the answer against the tool results.

## History, export and training data

Every conversation is kept in this browser (the clock icon): open one again, delete it, or export it. **Export** writes JSON Lines, one conversation per line, in the OpenAI chat fine-tuning shape that SFT pipelines read (TRL `SFTTrainer` with tools, axolotl and LLaMA-Factory after a field map):

```json
{"messages": [
   {"role": "system", "content": "<the assistant's primer>"},
   {"role": "user", "content": "CURRENT STATE OF THE APP ...\n\nTHE USER'S REQUEST:\nFit the transit in the file I attached"},
   {"role": "assistant", "content": "", "reasoning_content": "<the model's thinking, when the server streams it>",
    "tool_calls": [{"id": "call_1", "type": "function", "function": {"name": "load_light_curve", "arguments": "{\"file\":\"tess.csv\"}"}}]},
   {"role": "tool", "tool_call_id": "call_1", "name": "load_light_curve", "content": "{\"loaded\": ...}"},
   {"role": "assistant", "content": "Rp/R* = 0.0727 +0.0012 -0.0011 ..."}],
 "tools": [{"type": "function", "function": {"name": "...", "description": "...", "parameters": {"type": "object", ...}}}],
 "metadata": {"format": "esl-assistant-sft-v1", "model": "...", "protocol": "native", "turns": 1, "steps": 10, "tool_calls": 9, "tool_errors": 0, "answers_with_app_table": 0, ...}}
```

The prompt in a record is the one the model saw at each step, without the harness's trimming: every tool result in full, the app's reminders as user messages, and the live state card where the harness put it. Tool arguments are recorded as they ran (after the harness repaired, for example, a list written as one escaped string). A final answer is the model's own words: the table the app appends when numbers do not match is left out and counted in `metadata.answers_with_app_table`, so a filter can drop or keep those examples. **Import** reads such a file back into the history. Scripts can get the open conversation as a record with `window.__eslAssistant.trainingRecord()`; the format is defined and tested in `src/assistant/sft.js` and `test/assistant_sft.test.mjs`.
