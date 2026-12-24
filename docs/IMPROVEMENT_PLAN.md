# Improvement plan

Written 2026-12-23 from the working tree on top of `2a5c36e`. It covers trust and reproducibility, the algorithms,
the look of the site and its figures, the code and its API, and the MCP server and assistant. The science roadmap
stays in [ROADMAP.md](ROADMAP.md) and the survey's in [ARCHIVE.md](ARCHIVE.md); this file does not repeat them.

"Measured" means it was counted or run for this plan. "Proposed" means it is a judgement and has not been tried.

## The short version

The foundation is good: one likelihood, science code separate from the page, reference tests, figures that are pure
functions, and a written style guide. What holds the site back is that the same thing is often decided in several
places, and that the guarantees are written down but not enforced.

| Order | Do this | Why it comes here |
|---|---|---|
| 1 | Fix the ten review findings and commit the pending work | Real planets are being hidden by two of the new checks |
| 2 | Separate "unknown" from "assumed", and flags from their reasons | It is the root cause of three of those findings |
| 3 | Put a provenance stamp on everything the site saves | "Reproducible" cannot be checked without it |
| 4 | Make CI run what protects the results | The search tests and the Python bundle are not checked today |
| 5 | One set of tokens, one figure theme, one set of components | Every later page change gets cheaper |
| 6 | Make the MCP server fit a local model, and ship the agent as a command | It is the shortest way to "plug in a model and let it drive" |
| 7 | Split the largest files and publish one tool registry | Safest once 4 is in place |

## 1. Trust and reproducibility

### What was found

- **Saved analyses do not say which code made them.** `src/main.js:829` sets `commit: null`. `exportScript.js`
  can already print a commit, but it never receives one.
- **Saved figures carry no origin.** No PNG writer adds metadata, so a figure separated from its page cannot be traced.
- **The home page overstates privacy.** It says "nothing you load is sent anywhere". Files do stay in the tab. But a
  name lookup goes to outside archives, the weather box sends the site's position to weather services, and the assistant sends
  the conversation and its tool results to the server the user chose.
- **The style guide overstates the PDF.** It says "vector-quality"; `canvasToPDF` embeds the canvas as an image.

### Do

1. **A provenance block**, `src/core/provenance.js`, used by every export:
   version, commit, build date; input files with SHA-256; catalogue and table versions; every setting including the
   seed; which values were measured, taken from a catalogue or assumed; whether the fit converged. Vite supplies the
   commit at build time; the Python package and MCP server supply their own.
2. **Put it everywhere a result leaves**: session JSON, Markdown report, CSV (as `#` lines), PNG (a text chunk), PDF
   and SVG metadata, the Python script.
3. **"How was this computed?" beside each result**, opening a small panel with the inputs, the method section, the
   validation entry and the known limits. The Methods page already has the content; this links to it from the number.
4. **A replay command**: `esl reproduce result.json` runs the saved analysis again and prints old against new, with
   a tolerance per quantity. Run it in CI on two stored examples.
5. **A data-flow table** on the Methods page: each outside service, what is sent, when, and how to avoid it. Change the
   home page's sentence to: "Your files are processed in this browser tab. Looking up a name, the weather or the
   assistant contacts the service it needs."

**Done when** a figure picked at random from a saved folder leads back to the code, data and settings that made it, and
the replay passes in CI.

## 2. Algorithms and data processing

### Fix first

**Done 2026-12-23**, in the working tree: the first two rows (numbers in `docs/guide/validation.md`, "Not a transit's
shape"). The third is only patched: a shape flag can no longer be overwritten, but the single field remains.

| Problem | Evidence | Change |
|---|---|---|
| `phaseCoverage` calls real planets undersampled | 38% of unlocked planets with three 2 h transits at 29.4 min cadence; 10% even with eight | Compare with the coverage expected for that number of points at random phase; flag only when it is improbably low |
| Unknown stellar density is used as solar, as a hard limit | A true 8.3 h transit cut to 4.9 h, SNR 169 down to 152 | Pass `{ value, source }`; use 1 only for the trial grid; no limit without a measured density |
| One `flag` field holds the level, the reason and the alias reading | Later steps overwrite earlier rejections | `level`, `reasons[]` and `alias` as separate fields; one function decides what is listed |

The third is a format change. Read old files through an adapter, so 5,060 stored searches need not be rerun
to be displayed. `variability` and `undersampled` still need a rerun, because they need the light curve.

### Then (proposed, in this order)

1. **A fixed benchmark for the search.** Inject planets into a frozen set of real light curves: 1 to 10 transits, long
   and short cadence, quiet and spotted stars, main-sequence and evolved hosts. Report recovery *and* false alarms by
   transit count and SNR. Every search change shows its before and after. This would have caught both problems above.
2. **A calibrated false-alarm rate.** The null test turns the light curve upside down once. Add season-scrambled
   copies and report the chance of a dip this strong for this star, beside the SNR. Starspots are not symmetric, so
   inversion alone can mislead.
3. **Completeness beside every "nothing found".** Each system page should say what size and period of planet would have
   been seen. `limits` already gives a depth at SNR 7.1; confirm it by injection and draw it as a map.
4. **Finite exposures in the search template.** The light-curve fit averages over the exposure; the search's `refine`
   does not. Check whether it matters for 29.4 min data, where ingress is shorter than one point; adopt it only if the benchmark improves.
5. **Red noise in the search and the fit from one estimate**, tested by whether 68% ranges hold the truth 68% of the time.
6. **Extend the coverage tests to every fit path.** The retrieval has forty simulated spectra behind it; do the same
   for the transit, joint and N-body fits, and publish one table on the Validation tab.

**Done when** the benchmark runs in CI at a small size, in full on demand, and its table is on the Methods page.

## 3. Style guide and theme

### What was found

- **The palette is defined twice.** `src/style.css` and `src/site/site.css` hold the same five lines, identical today.
- **Section titles have two designs.** Star, Photometry, Atmosphere, Retrieval and Spectroscopy use 11 px capitals, as
  the guide says; the Survey and Classifier pages use 15 px sentence case. Page titles are 22, 24, 34 or 44 px. The capitals style is
  written out again in four page stylesheets.
- **Styling lives in scripts.** `src/survey/main.js` has 90 inline styles; Photometry and Atmosphere have 27 each.
- **Figures have several themes**: `LC_THEMES`, `PHOT_THEME`, `PHOT_PRINT`, `PRINT_THEME` (the same colours typed again)
  and the planner's `THEME`. The analyzer prints in a sans-serif with a red model; the other pages in monospace with a blue one.
- **Text under 11 px** breaks the guide's own rule: about 2,100 elements on Plan, 134 on Methods, 63 on Search.
- **The UI audit tool does not run from a fresh install**: `tools/uiaudit.mjs` needs Playwright, which is not in `package.json`.

### Do

1. **`src/site/tokens.css`**, the only place for colour, type, spacing, radius and focus. Both stylesheets import it.
   Type scale (proposed): 12, 13, 15, 18, 24, 34 px. Spacing: 4, 8, 12, 16, 24, 32 px.
2. **`src/site/components.css`**: page header, card, section title, field, button row, result table, status,
   empty state, figure with its save menu. Pick **15 px sentence case** for section titles: it reads better than
   small capitals and leaves capitals to the navigation bar.
3. **A component page**, `docs/guide/components`, showing each part in all four themes, built from the real CSS.
4. **A style check in CI** that fails on a literal colour outside the token file, a font under 11 px, and an inline style
   that is not a computed size. Start it with today's counts as the ceiling, so it can only improve.
5. **Add Playwright as a dev dependency** and keep one layout tool. Port the pass/fail rules of
   `test/layout_check.py` into `uiaudit.mjs`, so page lists are kept once. Today the pass/fail check does not open the
   Star, Atmosphere, Retrieval or Run pages; add them first.

### Page by page

| Page | Change |
|---|---|
| Survey system | Lead with a result strip: period, radius, transits timed, verdict, last updated. The 3D orbit now fills the first screen before any measured number; move it below |
| Plan | List the transits first and fold the site panel to one line once a site is chosen. Draw the list in pages: it is 42,000 px tall on a laptop. Fix the "Weather and satellite" row, which has lost its padding |
| Analyze | Group the toolbar into view, history and file. Label assumed values apart from fitted ones |
| Photometry, Star, Spectroscopy, Retrieval, Atmosphere | One order everywhere: input, settings, run, result, checks, save. The Star page's rotation section becomes its own card |
| Classifier | Show the alias example first; training is the advanced use |
| Methods | 55,000 px and 29,000 words on one page. Give each technique its own address and keep the full page for printing |
| Home | Add three starting points by intent: "I have data", "I want to observe", "Show me a worked result" |

**Accessibility, on every page:** a text summary for each plot, full keyboard use, and a contrast check in all four
themes. On the pages opened here nearly every visible canvas had a name; the analyzer has two without, Atmosphere one.

## 4. Publication-ready figures

1. **One figure theme**, `src/ui/figtheme.js`: `screen`, `print` and `slide`. One font family, one model colour, one
   data colour. Delete the copies. This changes how saved figures look, so compare each one side by side first.
2. **Real vector output.** `render(ctx, …)` functions already take a context, so an SVG-writing context gives SVG, and a
   PDF context gives PDF, from the same code. The survey's figures (`tools/survey/figures.mjs`) already write SVG and
   can move onto it.
3. **Journal sizes**: single column, double column and slide, with type at 8 pt or more at final size.
4. **One `saveFigure()`** for all pages: image, CSV, caption, provenance. Fourteen files write a PNG today.
5. **Captions written from the data**: object, instrument, points, model, what the bands mean, reference.
6. **Fix small inconsistencies**: the Star page's legend writes "gaia", "2mass"; use the catalogues' own names.
   Correct the style guide's "vector-quality" until item 2 is done.
7. **Tables too**: machine-readable (CSV with units and descriptions, VOTable) and LaTeX from one table definition.

**Done when** every plotted view saves as PNG, SVG or PDF and CSV from one menu, and an image test covers each.

## 5. Code and API

### What was found

- `src/main.js` is 3,001 lines and 298 kB. Seven other page or assistant files are over 90 kB.
- Lines are very long: 323 in `src/main.js` and 190 in `src/survey/main.js` are over 200 characters, up to 1,235.
  Reviews and merges are harder than they need to be.
- Small helpers are copied: `h()` in 9 to 12 files, `esc` in 18, `fin` in 33, `sig` in 25, `sg` in 16, `median` in at
  least 12. Rounding a published number should have one definition.
- There is no linter, formatter or type check.
- CI's quick tests leave out the transit search, survey, vetting and joint-fit suites.
- The committed Python bundle is out of date in this working tree, and no test fails for that:
  `test/python_bundle.test.mjs` rebuilds a stale bundle, notes it and passes. In CI the rebuilt copy is thrown away.
- `test/run.mjs` runs 128 suites one after another.
- `CLAUDE.md` is 47 kB, loaded into every agent session. `HANDOFF.md` describes 16 November.

### Do

1. **CI first.** Run suites in parallel up to the number of cores, with timing-sensitive ones alone. On each pull
   request run every suite that imports a changed file; run all of them nightly. In CI, make a stale Python bundle a
   failure and not a note. Run the licence check locally before a commit: it already fails on `src/classifier/alias.js`.
2. **Shared helpers**: `src/site/dom.js` (`h`, `esc`), `src/core/format.js` (significant figures, value with
   uncertainty, units), `src/core/stats.js` (`median`, robust scatter). Move one page at a time.
3. **Formatter, in one commit of its own** with no other change, listed in `.git-blame-ignore-revs`. Do it when no
   other branch is open.
4. **Types without a rewrite**: `jsconfig.json` with `checkJs` on `src/core/`, starting with the shapes that cross
   borders: light curve, planet, signal, fit result, provenance.
5. **Units in names or types.** `dur` is in days and `duration_hours` in hours in the same functions. Keep one unit in the core
   and convert at the edge.
6. **Split `src/main.js`** by responsibility: state and undo, data, fit control, plots, scene, API. Each move
   is separate, with no change in behaviour. Then `searchapi.js`: search, residual search, description and flags.
7. **One public API.** `src/api/index.js`, versioned, with the supported calls. Python, MCP, the assistant and the browser
   API are built from it. Everything else in `src/core/` is internal. Results get a `schema` number and a published
   JSON Schema; an old version stays readable.
8. **Shorten `CLAUDE.md`** to commands, rules and a map (about 8 kB), and move each long entry to a file beside its
   code. Regenerate or retire `HANDOFF.md`.

## 6. MCP server

### What was found

- **The tool list is too big for the models it is recommended for.** Measured: 69 tools, 89,889 characters, about
  22,500 tokens, before the instructions. The guide suggests models with 16k of context. The in-page assistant avoids
  this by showing part of its list and offering `more_tools`; the server does not.
- **Results are text only.** No tool declares an output schema and the server offers no resources or prompts.
- **Figures cannot be requested**: `get_figure` exists only in the page.

### Do

1. **Profiles**: `--profile core|timing|search|star|atmosphere|all`. Core is about 12 tools under 3,000 tokens, plus
   `more_tools`. Default to `all` for one release, then to `core`. Reuse the assistant's tiering code.
2. **Shorter descriptions.** `transit_residual_search` alone is about 1,500 tokens. Say when to use it and what comes
   back; move the rest to `explain_method`. Check with `mcp/live_rules.mjs` before and after.
3. **Structured results** with an output schema: value, uncertainty, unit, source, `converged`, `cautions`. Keep the
   text for older clients.
4. **`render_figure`** in the server through the SVG path of section 4, so a headless run can deliver a paper's figures.
5. **Resources and prompts**: the open session, workspace files and Methods sections as resources; "fit a transit",
   "test for orbital decay" and "vet a candidate" as prompts.
6. **Long work as jobs**: start, status, result, cancel, so a client's time limit does not lose an hour's retrieval.
7. **An installable package**, so set-up is one command and not a clone.

## 7. Assistant and local models

### What was found

- The harness is strong: it falls back when a server lacks streaming or tool calls, keeps a state card, checks numbers
  and asks before destructive steps. `agent.js` has no page code in it.
- **The headless agent already exists as a test**, `test/assistant_live.mjs`: a real endpoint, the same tools, no browser.
- **The Classifier page is unknown to the assistant.** It is missing from `PAGES` in `src/assistant/pages.js` and
  declares no tools.
- The guide still says the chat bubble is at the bottom right; it is now in the site bar.
- Only LM Studio is a preset. Ollama, llama.cpp and vLLM are typed by hand.

### Do

1. **`esl agent`**, the test script made into a command:
   `esl agent --llm http://localhost:11434/v1 --workspace ~/work "Test WASP-12 b for orbital decay"`. It writes the
   report, session, figures and a full log. It refuses destructive steps unless `--yes` names them.
2. **Recipes.** A short file lists the steps, the tool for each, the check that must pass and what to do if it does not.
   The harness walks it, so a small model fills in choices and does not have to plan. Start with five: transit fit,
   ephemeris and decay, companion from timing, candidate vetting, host star. The same recipe runs with no model at all.
3. **Guided set-up in the page**: choose the server program, see its one command, test, and be told whether this model
   can call tools and how much context it has. Finish with a graded trial of three small tasks.
4. **Drive the real page.** `esl agent --browser` opens the site and uses each page's declared tools, so the user
   watches. It should be local only, ask once per session, and have a visible Stop.
5. **Evidence rules enforced by code**, not only by the prompt: no "detection" for a flagged dip, no value from an
   unconverged fit, no number that no tool returned. The number check and survey report already do part of this.
6. **A published scoreboard**: the existing live suites on named models, with pass rate, tokens and time, kept in the
   docs. Users can then choose a model on evidence.
7. **Cover every page**: a test that fails when a page is in `vite.config.js` but not in `PAGES`.

## 8. Being an ethical science tool

These make the claim checkable:

- **State what is not known** as clearly as what is: candidates are never detections, and limits never values.
- **Credit follows the data**: each export lists the papers and archives for what was actually used.
- **AI work is labelled**: a report says which model wrote which sentences, and which numbers were checked.
- **Corrections are public**: a dated list of results that changed, why, and which releases were affected. The two
  search problems in section 2 would be its first entries if any affected result was published.
- **Open to all**: works offline, on a phone, without an account, and without a paid model.
- **Licences are respected**: Gaia DR4 is CC BY-NC, so derived files wait for the owner's decision.

## Order of work

| Stage | Contents | Needs | Check at the end |
|---|---|---|---|
| A. Correct | Review findings; flags and density; small search benchmark | nothing | Benchmark before and after; touched suites; Python and MCP tests |
| B. Guard | CI, bundle check, licence, Playwright | A committed | A deliberately broken search test fails a pull request |
| C. Trace | Provenance, replay, home page wording | B | Two examples replay in CI |
| D. One look | Tokens, components, figure theme, `saveFigure`, SVG | B | Layout check in four themes; image tests |
| E. Pages | Survey system, Plan, then the tool pages | D | Seen at phone, tablet and laptop sizes |
| F. Local models | MCP profiles, `esl agent`, recipes, structured results | B; figures need D | Five recipes finish on a named local model |
| G. Structure | Helpers, formatter, types, split files, public API | B, and no open branches | No change in any stored reference number |

C, D and F can run side by side after B. G touches the most files, so it goes last.

## Decisions for the owner

1. **Section titles**: 15 px sentence case (recommended) or 11 px capitals?
2. **Model colour in print**: blue as on the site (recommended) or red as in EXOTIC's figures?
3. **Local presets**: add Ollama and llama.cpp on `localhost`? Recommended, but LM Studio is the only preset by your
   earlier decision, and a test enforces it.
4. **Stored searches**: rerun all of them for the two new flags after stage A, or only the stars with a listed dip
   (recommended)?

## What this plan does not rest on

- No live language model was run for it. The claim about context size is arithmetic from the tool list, at four
  characters to a token.
- Nothing was tested with users. The page changes in section 3 are a judgement from the pages themselves.
- iOS Safari, a real phone and a screen reader were not tried.
- The full test suite was not run. The layout check was, in Chromium: every check passed on the pages it covers.
