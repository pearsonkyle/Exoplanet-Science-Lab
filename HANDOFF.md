# Handoff: Exoplanet Science Lab

Paste the block below into a new Claude Code session opened in this folder. The rest of this file is the detail it
refers to. State as of 2026-11-16, end of the seventh working round.

---

## Prompt to start with

> You are continuing work on **Exoplanet Science Lab**, a static site (Vite + three.js, plain ES modules) for
> planning, observing, reducing and fitting exoplanet observations entirely in the browser, with a Python package
> and an MCP server on the same core. It will be hosted at exoplanet.science. Read `HANDOFF.md`, `CLAUDE.md`,
> `docs/ARCHITECTURE.md` and `docs/ROADMAP.md` before changing anything; `README.md` and `docs/METHODS.md` have
> every number with its check.
>
> 1. `npm install`, `npm test` (98 Node suites, about 27 minutes), `npm run build`.
> 2. The site has been verified with headless Chromium only (`tools/shot.py`, `test/layout_check.py`,
>    `test/xr_check.py` with an emulated headset). The list under "Not verified" is what a person with a real
>    browser, phone and headset should try first.
> 3. Then follow `docs/ROADMAP.md`. Every new model needs a Node test against an independent reference before UI
>    is built on it. The owner's EXOTIC repository is the reference for fitting conventions; never write into it.
>    Community features (accounts, shared results) are deliberately postponed.

---

## What exists

**Science core** (`src/core/`, no DOM, runs in Node; every file has a test in `test/`)
- `transit.js`, `kepler.js`, `rv.js`: Claret limb-darkened transit by a line integral, Kepler solver, RVs.
- `model.js`: the one likelihood, `buildProblem`. Light curves (several epochs, per-epoch baseline and linear
  regressors integrated out, nearest-neighbour kernel systematics, per-epoch exposure), velocities (zero points
  integrated out, jitter), mid-transit and mid-eclipse times, several planets (`per@c`), Kepler-tied a/R★ (never
  sampled), √e cos ω / √e sin ω, and three optional models: the planet's own light (`phasecurve.js`), a moon
  (`exomoon.js`), N-body dynamics for times, velocities and light curves (`nbody.js`, with MEGNO and
  mean-ephemeris elements).
- `nested.js`, `fitRunner.js`: MLFriends nested sampler with whitening, an ellipsoid check, slice fallback,
  warnings, a call budget.
- `session.js`, `exportScript.js`, `methodsText.js`, `docs/FORMAT.md`: the session document, headless `runSession`,
  exports (Python, Markdown, LaTeX) and the methods paragraph with BibTeX.
- `detrend.js` (regressors, PLD, kernel, comparison ensemble), `aavso.js` (Exoplanet Watch report), `fits.js`,
  `photometry.js`, `gp.js`, `psd.js`: images to light curves and their diagnostics.
- `imexam.js`: image inspection (radial profile, curve of growth, half-flux diameter, line cut, region statistics,
  pixel table, saturation level, focus map across the field, comparison-star ranking); `lcfits.js`: TESS / Kepler /
  K2 FITS light-curve tables to the analyzer.
- `spectroscopy.js`, `missionbands.js`: JWST/Ariel time-series spectroscopy and a simple simulator.
- `atmosphere.js`, `continuum.js`, `opacity.js`, `transmission.js`, `emission.js`, `rtmodel.js`, `colour.js`: the
  atmosphere forward model (layers, T-P profiles, k-tables of twelve gases interpolated in (log P, 1/T) and mixed
  by random overlap, CIA, Rayleigh, cloud deck, hazes, a particle layer, patchy cover; transmission and emission
  spectra; spectrum to sRGB, in true colour or with any wavelength range laid over the visible). `chemistry.js` reads a FastChem equilibrium grid
  (`public/chem/`, built by `tools/chem/`); `climate.js` solves a temperature profile from the gas (a grey closure on the model's own opacities, energy-balanced; not radiative-convective equilibrium); `escape.js` and `ionization.js` are estimates of mass loss, fractionation
  and sodium ionization (walk-through: `docs/guide/atmosphere.md`). The page's 3D
  "Planet" view is a ray-marched single-scattering render (`atmoPlanetFrag`, inputs from `src/viz/atmoview.js`). Tables in
  `public/opacity/` (25 MB, ESLO format, each gas fetched when first switched on, built by
  `tools/opacity/`); `climate.js` (profile from the gases, inversions), `condensation.js` (rain-out, cloud bases),
  `mie.js` + `optical.js` (tholin haze), `worlds.js` (WASP-39 b, WASP-121 b's day side, Jupiter, Titan), `atmoapi.js`
  (one JSON call: `esl.atmosphere()` in Python, `atmosphere_spectrum` in the MCP server), the WebAssembly mixing
  kernel (`tools/wasm/`, `public/wasm/mix.wasm`); page `/analyze/atmosphere/` (`src/atmosphere/`, 3D helpers in `src/viz/atmoview.js`).
- `retrieval.js`: the forward model fitted to spectra with MiniNest (`runRetrieval`, `posteriorBand`, `simulateSpectrum`);
  one call for hosts in `atmoapi.js` (`retrieveAtmosphere`). Page `/analyze/retrieval/` (`src/retrieval/`: a worker
  of its own that Stop ends, a client both this page and the Atmosphere page's fit use; walk-through
  `docs/guide/retrieval.md`; browser check with scripted dialogues `test/retrieval_check.py`).
- `rvsources.js`: radial velocities from archives, calibrated on load (times to BJD_TDB, one set per zero point): VizieR
  (HIRES: Butler 2017, Tal-Or 2019, the CLS with APF and Lick; HARPS RVBank 2020 and 2024; Lick: Fischer 2014), ESO's
  HARPS catalogue (TAP), and bundles kept with the site in `public/rv/<id>/` (DACE, CARMENES DR1, Gaia DR4 epochs, the
  NASA archive's published curves), built by `tools/rv/build_*.mjs` from `data-src/` (DACE: `tools/dace/clone_dace.py`).
  `rvunique.js` finds the same exposure in several archives (clock offset measured, then one-to-one pairing) and keeps
  it once, from the better-ranked reduction. Bundle positions are Gaia DR3 at 2016.0 with proper motions
  (`tools/rv/gaia_pm.py`); the cone follows each star's track 1990-2035. VizieR and ESO lists are asked along the
  host's 1990-2030 track too, when the catalogue gives a proper motion (GJ 436: 156 -> 667 unique velocities).
  `rvarchive.js` (`archiveVelocities`, `pickSets`, `velocityCsv`) is that search as plain JSON for scripts: the
  page, the MCP tool `find_radial_velocities` and Python's `esl.find_radial_velocities` (batch example
  `python/examples/08_archive_batch.py`, checks `python/tests/test_archive_rv.py`) share it.
  `archivetally.js` reads `public/archive/tally.json` (`tools/archive/build_tally.mjs`, monthly): per catalogue planet the
  host's velocities per archive and the planet's published spectra, for the Search page's *RV obs.* and *Spectra*
  columns, the MCP tool `archive_holdings` and `esl.archive_holdings`. Plan for more kinds: `docs/ARCHIVE.md`.
  `timesources.js` (published mid-transit times: Ivshina & Winn 2022, Wang et al. 2024, Holczer et al. 2016, the NASA
  archive's per-paper epochs; `public/timing/` from `tools/timing/build_timing.mjs`) feeds the Timing tab's Published
  times, `find_transit_times` (MCP, Python) and the tally's *Times* column.
- `ephemeris.js`, `periodogram.js`, `ldest.js`, `ldspec.js`, `derive.js`, `catalog.js`, `sources/`, `relations.js`,
  `astro.js`, `observability.js`, `horizon.js`, `data.js` (with time-standard conversion), `pyentry.js`, `pyshim.js`.

**Pages**: `/plan/`, `/observe/` (with WebXR), `/analyze/`, `/analyze/photometry/`, `/analyze/spectroscopy/`, `/analyze/atmosphere/`, `/analyze/retrieval/`, `/analyze/star/`,
`/search/`, `/methods/` (methods, validation, reproducibility, references, how to cite), and the landing page.
Old `/observe/photometry/`, `/observe/spectroscopy/`, `/validation/` redirect. README "The site" describes each.

**Site-wide**: the navigation bar (`src/site/nav.js`, folds into a menu on phones), tap-for-tooltip
(`src/site/tips.js`), the Analyze sub-bar (`subnav.js`), the observing-project checklist (`project.js`,
`window.__esl.project`), and the assistant's chat bubble (`src/assistant/`, lazy-loaded). Each page exposes
`window.__esl.<page>` tools; the analyzer's scripted surface is `src/ui/api.js` (`describe()` lists it).

**Outside the site**: `python/` (the `esl` package: the same core run from Python), `mcp/` (MCP server over session
documents).

**Observing (2026-11-18)**: `observe/run/` runs a sequence (`src/core/sequence.js`) on a camera
(`src/observe/run/cameras.js`): the local helper `python -m esl.bridge` (ASCOM Alpaca; ZWO through zwoasi, Alpaca
pass-through, a simulator), any CORS-enabled Alpaca device, or a simulated sky in the page (`src/core/simsky.js`,
tracking errors, real planets' transits on a rehearsal clock: `src/core/rehearsal.js`). Frames get
`src/core/fitsheader.js` headers; lights are reduced live by `src/core/reduce.js` (runStack's per-frame body).
"Now" on Plan, Observe and Run is `src/site/clock.js` (the site's Date header, the helper's NTP/gpsd, Web Serial GPS;
`src/core/clocksync.js`), shown in the scales of `src/core/timeformat.js`; the one leap-second table is
`src/core/timescale.js`. Python: `esl.time`, `esl.bridge`, `esl.cameras`, `esl.observe`. Guide: docs/guide/observing.md.
Next: a real ZWO run, plate solving in Run, mount and filter-wheel control (Alpaca telescope/filterwheel), INDI.

**Neural vetting** (plan, state and findings: `docs/ML.md`; numbers: docs/guide/validation.md "Neural vetting"). A
network trained by core code (`src/core/nn.js`, `nntrain.js`, `mlsets.js`; no ML dependency) scores single transits
(`public/ml/event.eslm`) and reads a period against its aliases (`alias.eslm`); `src/core/vetnet.js` puts both into
the search (`opts.classifier`; the search card's switch, MCP `network`, Python `network=True`), and the periodogram is
shown without the aliases of what was found (`cleanSpectrum`). The Classifier page trains the event network in the
browser. Python examples 11 to 13 teach the search in three steps. Training light curves: source `ml-tess-lc` of the
data repository (release `sources-2026-12-08`). Next: negatives (eclipsing binaries, systematics) so that a score
separates a planet from a deep dip, solo events (`findSingleEvents`), the blind search's acceptance for sectors years
apart (it missed TOIs at SNR 8 to 11 at their ephemerides), the labelled and blind surveys.

## Not verified

- Neural vetting: `tools/uiaudit.mjs` not run on the Classifier page (Node Playwright missing); the offline check
  does not list the page; training was only run in the Browser pane's Chromium and in Node; the Validation tab does
  not quote its numbers (no topic in `tools/validation/project_reference.mjs`); `npm test` as a whole was not rerun
  after these changes (the suites touched were: nn, mlsets, vetnet, searchapi, transitsearch, python_bundle).
- Data repository (`tools/data/README.md`): `sources.mjs` publish and fetch were tested against a local stand-in
  for GitHub (packing, SHA-256, retry, skip when unchanged, repair of a corrupted file, byte-identical result), and
  `init_data_repo.sh` against a local bare repository. The source releases exist (`sources-2026-12-06`, `sources-2026-12-08`); `.github/workflows/archives.yml` has never run on GitHub (it was invalid YAML until 2026-12-06). Still to
  decide: whether HITRAN CIA, Verner's `phfit2.f` and the PHOENIX spectra may be published (`redistribute: check`).
- ESL survey (`tools/survey/`, `src/core/survey.js`, `src/core/surveyfit.js`, page `survey/`; 2026-12-08): the
  timing stage ran on all 9,505 products (275 flagged; none looked at by a person). The star, global-fit and search
  stages and the system page ran on a pilot only (158 stars, 8 planets, 9 stars; nine systems in `public/survey/`).
  Never run: those stages on the whole list (about 1, 2 and 6 days; `docs/ARCHIVE.md` has the table), a TOI host
  through the star stage, the survey's results in the data repository (the page reads `survey/` of the site), the
  survey as a catalogue on the Search page. The one unmatched signal of the pilot (TOI-1408, 2.381 d) is still there
  at SNR 10.0 with c subtracted at sector-wise times (`tools/survey/shallow.mjs`, 2026-12-09), so it is not c's
  transits; it sits where an orbit beside c is not Hill-stable and is unexplained. A photodynamical model of b and c
  has not been run. `shallow.mjs` (2026-12-10: one period first, sectors only where the fold is smeared, nothing written when neither is a detection) has been run on the twelve shallow planets whose light curves were on disk: nine folded, HR 858 c and TOI-1408 c by sectors, TOI-1136 b not recovered. The stage honours the residual search's mask of a neighbour it cannot subtract (TOI-201 c's single transit). Not run: the other 1,448 of `shallow.mjs --list` (1,460 today); `shallow.mjs --all [--fit] [--threads 3] [--drop-lc] [--shard k/n]` is the batch (resumable, tried offline on three stars), and its light curves have to come from MAST again: part of the survey run. Planets with a dot in their name (TOI-216.01, every TOI candidate) were never found by the fit, residual, dynamics and compile stages until `planetFile` (2026-12-10): the residual batch of 1,209 hosts predates that and subtracted TOI candidates at their ephemerides; TOI-216 was searched again and the result was not usable (4 of 29 and 12 of 55 transits timed); with the timing of wandering transits (2026-12-10: `ocTable`, `seasonEphemeris`, the refitted line; validation.md "Transits days from their ephemeris") 26 of 29 and 40 of 53 are timed in a trial folder and the residual search lists nothing, but the published products and the page still hold the earlier ones: re-time TOI-216 in `data-src/tess` (`tess_times.mjs --toi --planets "TOI-216.01,TOI-216.02" --redo`), then residual, compile. The batch has to be rerun for hosts with TOI candidates after the re-timing. `tess_times.mjs` takes MAST's list and downloads from `tools/tess/mast.mjs`; run since on TOI-411 b from MAST (identical to the stored product) in a trial folder (`ESL_TESS_DIR=<dir>` puts its `lc/`, `out/` and CSV there). `fitMidTime` now looks through the whole window when its first grid (an hour) ends at the edge, so planets with timing variations of hours are timed (HD 28109 c: 20 of 22 times in the trial, 1 of 22 in the stored product). To do in the survey run: re-time the 235 products with three or more clear transits flagged only for the grid's edge (198 are TOI candidates; list them with the rule in docs/guide/validation.md, "Transits far from their ephemeris"), then vet, pack, `build_timing.mjs` and the survey's timing stage for them.
  docs/guide/validation.md, "The survey".
- Every mission of a host in one folder (2026-12-10; `tools/survey/system.mjs`, the batch `tools/survey/systems.mjs`,
  `tess_times.mjs --mission kepler|k2`, `missionLightCurves`, `mergeProducts`, `k2RollCorrect`, `figures.mjs`): six
  hosts run in full (HAT-P-7, WASP-47, Kepler-9, K2-141, Kepler-17, K2-18; numbers in docs/guide/validation.md, "Kepler
  and K2 through the same tools" and the paragraphs after it). The batch over all 3,703 hosts of transiting planets
  was started on 2026-12-10 into `data-src/systems/` (the data repository's checkout). Stored as the owner chose (2026-12-10): small files
  in plain git, large ones as release assets, by `tools/survey/publish_systems.mjs`, to be run again as the batch
  goes on (`systems.mjs --list` says where it is; `--all` again resumes it). Published on 2026-12-23: 3,003 hosts in the
  data repository's `systems/index.json` (4,057 planets; 2,997 release archives); 700 hosts (769 planets) still to do;
  866 published hosts are of `esl-survey 0.1` and 1,201 of 0.2, for the `--stale` pass. Known to be wrong or untried: K2's residual search where a roll excursion falls inside a known transit
  (WASP-47); `shallow.mjs`'s control search at periods under about half a day, where the "other phases" overlap the
  transit itself (K2-141 b in K2 long cadence: fold SNR 46 called not a detection; the system tool avoids it only
  because that planet's transits are timed); TESS light curves of faint Kepler-field stars carry neighbours' eclipses
  (Kepler-17: a 2.04 d dip of 1.2% listed in TESS, not in Kepler: a blend until shown otherwise); fits are per
  mission, not joint; TOI candidates are not in the batch (confirmed planets only); the published TOI-216 products
  are the earlier ones.
- Survey follow-up and planning (2026-12-08; `tools/survey/residual.mjs`, `dynamics.mjs`, `src/core/followup.js`,
  `residualSearch`, `planningEntry`): written for WASP-148; the residual search for every host of a known planet
  (`followup.mjs --all --planets-only --threads 3 --drop-lc`, resumable, about 5 min a star) ran over all 1,209 on
  2026-12-08/09 and is compiled and published. 238 hosts have a residual dip above the threshold, about half of
  them plainly systematics (SNR in the hundreds at 13 to 30 d: single deep events and sector edges folded into a
  period): the batch predates the follow-up rules of 2026-12-09 (unstable and once-seen periods out, isolated dips,
  periods past 30 d) and has to be run again under them before anyone reads the list (docs/guide/validation.md). Never run: the MAST download inside the MCP tool
  `transit_residual_search` and a product fetched from the published data repository (the tests use a local
  folder), `system_dynamics` with `grid` through MCP or Python, the planner's survey ephemerides against a transit
  observed after the survey's last one (the allowance is calibrated on an N-body simulation only), `papers` with a
  second table. `residualSearch` prepares the light curve as the survey does (`prepareParts`), not as
  `searchLightCurve` does: the two work on slightly different light curves.
- TTV look-up table (2026-12-08; `src/core/ttvtable.js`, `public/nbody/ttv_table.eslt`, docs/guide/ttv-table.md):
  circular, coplanar outer companions only. Run on TOI-2202 b, TOI-216.02, TOI-1136 d and WASP-148 b; it misleads
  on WASP-148 (the signal comes from c's eccentricity). A second table, `public/nbody/ttv_table_ecc.eslt` (12.6 MB), holds
  the companion at e = 0 to 0.4 on a coarser grid at four orientations (ω = 0, 90, 180, 270°; `axes.omegaOut`);
  cells match within a factor 2. The orientation is not a shift along the epochs, and between two tabulated
  orientations the table is a guide only (docs/guide/ttv-table.md). The layers are no longer on disk (`/tmp`): a
  rebuild is one `--ecc E --omega O` run per layer, then `--stack`. Six known systems through it: `tools/examples/ttv_companions.mjs`; the orientation changes the period
  found by up to 9% and the mass tenfold while χ² barely tells them apart, and the transiting planet's own
  eccentricity (not in any cell) matters as much: e and ω of both planets belong to the N-body fit. Next: inner
  companions. Never run:
  the Dynamics block's "Quick estimate" under a scripted browser test; the assistant's survey write-up
  (`survey_report`) on a model's abstract with wrong numbers in a browser; qwen4 to the end of a run (LM Studio
  unloaded it for another client; gemma4-31b completed the analysis).
- Importance sampling (2026-12-08; `src/core/adaptis.js`, `sampler.method: 'importance'`, the Sampler block's
  method): adaptive importance sampling from the current values with a coverage test; 7 to 9 times fewer likelihood
  calls than the nested sampler on two N-body timing fits with the same posterior, refused on Kepler-88 (curved
  posterior, 8 free). Local: it describes the peak it starts on. Never run: on the WASP-148 example; with
  `sampler.starts` from several search solutions (the code path exists and is tested on two Gaussians only);
  through the MCP session tools or Python (the session field is the same, no test calls it there).
- Survey in the data repository (2026-12-08): `survey/site/` holds 5,010 compiled stars (a snapshot; the star, fit,
  search and follow-up batches were still running). The survey page opens any of them by name, with a notice that
  the result is unreviewed. Static pages (SEO) exist only for the nine systems in `public/survey/`: to index more,
  review a system, compile it with `--tics ... --to public/survey`, rebuild. 111 of 195 search results predate the
  clipping fix (`data-src/survey/search_redo.txt`): delete those files and resume `tools/survey/search.mjs`.
- ESL TESS timing survey (`tools/tess/`, `src/core/tesstimes.js`, 2026-12-06): run on four planets only (WASP-12 b,
  HAT-P-7 b, TrES-2 b, TOI-519 b; docs/guide/validation.md "Our own TESS times"). Never run: the full batch (`--all`,
  about 5 hours; plan and sizes in docs/ARCHIVE.md), a QLP light curve, a host whose planets' windows overlap, 20-s
  data. `data-src/tess/esl_tess_times.csv` is not in the data repository yet, so the monthly refresh would rebuild
  `public/timing/` without `esl-tess`. The MAST size inventory measured 9,000 of 60,387 observations' files; the rest
  are estimated by class (rerun `tools/tess/mast_inventory.mjs` to finish; it resumes).
- Retrieval page: no conversation with a real language model on its tools (the dialogues in
  `test/retrieval_check.py` are scripted), eclipse and night-side spectra were not driven through the page's
  controls, no published spectrum was fitted, and at a phone's width it was only looked at once (375 px: nothing overflows the
  page; the parameter table scrolls sideways in its card).
- Observing: no real camera, mount, USB GPS or gpsd has been connected; the ZWO backend was tested against a fake
  SDK only. No Analyze fit of a Run light curve was run (the hand-off was).
- Any real device: phones (layouts, pinch, AR), a WebXR headset (Quest checklist below), Safari and Firefox.
  Everything was checked in headless Chromium at 390, 768 and 1440 px.
- A real https deployment: the assistant's VPN preset is plain http and is blocked from https pages (mixed
  content); LM Studio on localhost needs "Enable CORS" and Chrome's local-network permission. Only emulated.
- The interactive file paths: folder picker and drag-and-drop on the photometry, spectroscopy and assistant
  panels, clipboard, save dialogs; dropping a FITS light-curve table on the analyzer (the file input was tested).
- The image tools with real fingers: one-finger drag draws a cut or box, two fingers pan (only mouse drags were
  driven headlessly); the focus map on a full-size frame (tested on 320 × 240 and 152 × 166 px frames).
- Photometry: the live view mid-run, the folder picker and real drag-and-drop of zips (file input and a synthetic drop
  were driven), the analyzer reading the per-transit window index of a prepared hand-off (it loads the windows as one
  curve), an `fpack` file, real frames beyond EXOTIC's
  HAT-P-32 sample set. Spectroscopy: gzipped FITS, NIRSpec PRISM, the hand-off arrival in Analyze.
- The mean-ephemeris N-body fit in the browser (Node only, 367 s); photodynamics with a phase curve or moon planet.
- The Python package on Linux, Windows, or Python other than 3.12. Detrending in `runSession` and Python is checked
  in Node and pytest only, not with a session exported by a real browser from the photometry page.
- The assistant with any model other than the owner's gemma4-e4b (vLLM); the MCP server inside a desktop client.
- `tools/build_esl_catalog.py` with downloads (only `--no-download`).
- Gaia XP in the SED fit (`src/core/xp.js`): the archive path (DataLink XP_CONTINUOUS, the exact covariance) was never
  run live: DataLink answered 503 on 2026-12-06. VizieR's path ran live (page, MCP, Python). When DataLink answers, run
  `node -e "import('./src/core/xp.js').then(async X=>console.log(await X.fetchXp({source_id:'1779546757669063552'},{fetch,sampling:require('./public/stellar/xp_dr3_sampling.json')})))"`
  and check `covariance: 'exact'` and that the flux equals `test/data/xp/bench_hd209458.tsv`; if DataLink zips the
  answer or names columns differently, `parseCsvRows` and Python's `gaia_xp` need the change.

**Quest checklist** (Observe → VR, https or localhost): menu readable below the horizon; point at a bright star, the
name appears, trigger opens its card; thumbstick left/right runs time, up/down changes the star limit, click pauses;
grip + sweep turns the sky, B then grip scrubs time; A twice brings the menu in front; pick a transit from the menu
and check the track, window and 30° ring; put the controllers down and pinch; Passthrough: "On: Moon" → "Point &
set" → point at the real Moon. **Phone**: 390 px portrait has no sideways scroll; Tonight → tap a transit; AR chip
follows the phone; Android Chrome Passthrough chip.

## Known issues and open questions

- **Spectroscopy**: on WASP-39 b G395H the spectrum's shape matches Alderson et al. 2023 (correlation 0.974) but
  lies 202 ppm low on average; not explained (geometry, fixed limb darkening, standard-pipeline extraction).
  Band limits are top-hats; the JWST/Ariel limits were entered from the mission documents and should be checked
  against the current instrument tables.
- **Sampler**: one seed of the full stress suite misses three of 47 problems (20-D ρ = 0.999 Gaussian at its
  budget, 5-D banana widths 23%, 8-D narrow peak +0.80 unflagged; over 32 seeds the last is 0.085 ± 0.076). The
  funnel keeps −0.045 ± 0.026. `f-ldwalls` (free quadratic limb darkening) is +0.14 ± 0.05 against its grid.
- **Assistant**: a 4B model completes the full plan → simulate → fit → report session in about one run in four;
  it skips steps, picks TESS candidates and has once reported another planet's numbers under a candidate's name.
  The number check catches dropped uncertainties, not wrong units or conclusions. Try a larger model.
- **N-body**: planets one at a time in the light curve (no mutual events); the companion search's mask uses the
  analytic super-period, not the simulated O − C periodicity; mean elements fail inside resonances.
- **Phase curves**: Y1,−1 is unconstrained in both map examples unless `phase.positive_map` is on (then ±0.06 for
  WASP-43 b; README "The planet's own light"); data are pre-detrended. The stored WASP-43 b eclipse map (y10 0.693) is a
  degree-1 map negative on 8.4% of the sphere; a positive one needs degree 2 (refit numbers in README).
  **For the examples agent**: the stored results in `public/examples/results/` were NOT regenerated with `positive_map`;
  if an example should use it, set `"positive_map": true` in its `phase` block (and `lmax` 2 with y20, y21, y22 free
  for WASP-43 b) and rerun it; a degree-1 positive refit loses 11.6 in ln Z.
- **Catalogue**: the archive's best-timed ephemeris is wrong for 61 planets (another planet's period) and is now
  ignored; `sy_jmag` is not in the snapshot, so TSM needs a J magnitude typed in. exoplanet.eu's epoch errors
  carried the Kepler offset for 117 planets (fixed in `sources/eu.js`); its own period errors are still poor for
  some KOIs. Plan's Ephemeris menu does not yet offer exoplanet.eu (`chooseEphemeris` in `sources/index.js` is ready).
- **Image tools**: comparison stars are ranked on the first frame only (no variability, colour or catalogue of
  variables); saturation is known only from SATURATE/DATAMAX or the integer format; the focus verdict thresholds
  were chosen on synthetic fields. Darks are not scaled by exposure.
- **Photometry**: no plate solving or VSX/VSP queries (EXOTIC uses nova.astrometry.net with a key), no dark
  rejection; at EXOTIC's own aperture cell this code is worse (0.599% against 0.573%), reason unknown.
- **Observe**: in headless SwiftShader the Ground and Atmosphere layers sometimes log four shader
  `VALIDATE_STATUS` errors (and fail `layout_check` at 390 px); the page renders. Not seen on a GPU (not tried).
- **Eclipse duration** for HD 80606 b: 0.0835 d (contacts 1–4), 0.0682 d (2–3), 0.0759 d (centre on the limb);
  the paper's 0.0717 d is reproduced by none.
- The bundled TESS light curve of HD 80606 is diluted by HD 80607; the dilution term `dil` exists but the HD 80607
  flux ratio in the TESS band is not in the repository, so the stored example is fitted without it.
- Rossiter–McLaughlin (`src/core/rm.js`): first moment by default; a CCF (Gaussian-fit) form, exposure averaging and the
  spectrograph's limb darkening are options (`"rm"` block, docs/FORMAT.md), for the whole fit, not per dataset. HD 80606 b
  check fit (`test/hd80606rm.test.mjs`): v sin i = 1.47 +0.22 −0.17 km/s, λ = 58 +16 −12° against Hébrard et al. 2010
  42 ± 8°; it needs Rp/R★ ≈ 0.10 (the joint example's 0.0725 is TESS diluted by HD 80607) and uses both partial
  transits in the file (SOPHIE 2009 Feb 14, 28 points in transit; HIRES 2009 Jun 5, 8). The hd80606-rm example row in
  `src/methods/content.js` mentions only the HIRES points and the TESS limb darkening (the examples agent's entry).
  Light-curve jitter is white (no correlated noise).
- Physical priors (`"physical"` block: crossing, Hill, Hill spacing, AMD, Roche, MEGNO) and period aliases (categorical
  `nalias`, `src/core/aliases.js`) exist in the core and sessions only; no UI. Hill/AMD assume coplanar orbits.
- `node tools/build_methods_md.mjs` stopped at "example toi1873: no stored result" while the examples agent was adding
  that example, so docs/METHODS.md was not regenerated after the Methods text for these options was added: rerun it
  (and `--check`) once `public/examples/results/toi1873.json` exists.
- `src/main.js` is about 2,500 lines; only the API has been split out (`docs/ARCHITECTURE.md` says how to go on).
- `src/core/astro.js` and `observability.js` duplicate Sun, Moon and alt-az code.
- No licence file yet (the owner's decision). Methods' References tab and the Methods agent's notes list the
  third-party data and their terms; the EXOTIC sample frames (`test/data/hatp32_exotic_sample.fits`) state no
  licence and are committed for a test: decide before the repository goes public.
- Decide whether to commit the generated Python bundle (`python/esl/_core/*.js`, currently ignored).

- Analyzer layout (round 8): the plot / 3D view / panel grips and the adaptive figure layouts were checked only in
  headless Chromium (screenshots of every example at four plot shapes); not with real touch. `test/export_check.py`
  imports `./src/ui/export.js` relative to `/analyze/`, which no longer resolves; it passes with `../src/` against a
  static server on the repository root. The 3D planet shows the map of the current values, not a posterior median map.

## Environments (all ignored by git)

`.venv` (numpy, scipy, playwright), `.venv-sky`, `.venv-plan`, `.venv-phot` (photutils, mc3, astropy),
`.venv-validation` (batman, pyaneti, …), `.venv-nest` (UltraNest with numpy 1.26), `.venv-moon` (Pandora),
`.venv-phase` (starry, jaxoplanet, batman), `.venv-nbody` (REBOUND 5.2.2, TTVFast), `.venv-lk` (lightkurve 2.6, wotan 2.1, patsy, fbpca: TPF and
light-curve references; downloads cached in ~/.cache/esl-lk), `.venv-terrain` (numpy,
pyproj, Pillow), `.venv-py` (the Python package and pytest), `.venv-rt` (petitRADTRANS 3.4.0, exo_k, pyfastchem, colour-science, h5py: the atmosphere references and
the opacity build; set-up in `tools/opacity/README.md`; source files, about 10 GB with the study's, in `data-src/`, ignored), `.venv-dace` (requests: the DACE clone, `tools/dace/README.md`; the copy, about 0.5 GB, in `data-src/dace/`), and the owner's conda environment
`/Users/kpearson/miniconda3/envs/exotic` (EXOTIC 4.3.1; read only, nothing installed). The JWST test files
(207 MB) go in `test/data/jwst/` (ignored; URLs in `test/make_spectroscopy_reference.py`). Long headless runs
should use a built copy (`npx vite build --outDir /tmp/esl-dist`, `python3 -m http.server 8899 -d /tmp/esl-dist`,
`ESL_BASE=http://localhost:8899`) because the dev server reloads when files change.

## Things found in EXOTIC and the owner's codes (not fixed there)

1. `exotic/api/gael_ld.py`, `ldx`: `gamma4` tied to `1 - gamma1 - gamma2 - gamma3` (zero intensity at the limb).
2. `exotic/api/multi_fitter.py`, `phasecurve`: keys `u1..u4`, four Claret coefficients with `method='quad'`; its
   eclipse ingress is that of a body of radius `rprs·√fpfs`.
3. `exotic/api/elca.py`: `bic = k ln(n) - 2 ln(chi2)`; in least-squares mode it minimises the fourth power.
4. `exotic.py` photometry: centroid is a flux-weighted mean of a 31 × 31 box with the sky in; sky is the mode of a
   box including the star; `hdr_time == 'MJD_OBS'` can never match; gain assumed 1; "Airmass" column holds the model.
5. `nbody.py`: RV along a sky axis (committed copy); transit times interpolated linearly between hourly outputs;
   `ttv_grid.fits` missing; `stability()` applies the mutual Hill radius to star-planet pairs (a hot Jupiter with an
   outer giant stops at t = 0); RVs off by up to 38 m/s at HD 80606 b's periastron; `estimate_prior` axis spacing
   N/(N−1)·CDELT and a transposed RV grid; `nbody_fitter` uses priors only as cuts.
6. K uses Mp/M★ instead of the two-body expression (0.38% in mass for HD 80606 b).
7. `exomoon2.py`: 4π for 4π² in Kepler's law (separations 1.46× too large). Nbody-AI: RV along a sky axis.

## References used

- Pearson et al. 2022, arXiv:2208.14520 (HD 80606 b; Table 7 is the model for the system table)
- EXOTIC: https://github.com/rzellem/EXOTIC · pylightcurve: https://github.com/ucl-exoplanets/pylightcurve
- UltraNest, REBOUND, https://github.com/pearsonkyle/Exoplanet-Mapping, https://github.com/pearsonkyle/Nbody-AI
- The Methods page's References tab (`src/validation/refs.js`, `docs/references.bib`) has all 98 with DOIs.
