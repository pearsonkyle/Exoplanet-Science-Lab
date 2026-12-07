# Exoplanet Science Lab

Browser app for modelling and fitting exoplanet light curves. Vite + three.js, plain ES modules, no framework.
Read `HANDOFF.md` first: it has the current state, what has never been run, and the roadmap.

## Commands
- `npm install` then `npm run dev` (Vite) · `npm run build` · `npm test` (98 Node suites, about 27 min) · `npm run test:stress` (sampler, all problems)
- Reference scripts (`test/make_*.py`) run with `.venv/bin/python` (numpy, scipy); other references have their own `.venv-*` (HANDOFF.md, Environments)
- Docs (VitePress, `docs/`): `npm run docs:dev`; `npm run pages:build` builds app + docs into `dist/` as GitHub Pages serves them (`.github/workflows/pages.yml`). Reference pages are generated from the code (`tools/docs/`), not edited.
- `npm run build:python` rebuilds the Python package's bundle (committed: pip installs from git); `cd python && ../.venv-py/bin/pytest` · `cd mcp && node test.mjs`
- Browser checks need Python + Playwright + Chrome and the dev server (they import source modules, so a built copy will not do):
  `npm run dev`, then `ESL_BASE=http://localhost:5173 .venv/bin/python test/features_check.py /tmp/esl` and the same with `test/export_check.py`
- Opacity tables (`public/opacity/*.eslo`, twelve gases and five CIA pairs, 25 MB): `.venv-rt/bin/python tools/opacity/build_opacity.py` (`--cia N2-N2 N2-CH4 N2-H2` adds CIA pairs without rebuilding the gases) from the ExoMolOP and HITRAN files in `data-src/` (ignored; URLs, the `.venv-rt` set-up and the petitRADTRANS reference in `tools/opacity/README.md`). The molecular tables are CC BY-SA 4.0 (ExoMol); the code stays MIT.
- Mixing kernel (`public/wasm/mix.wasm`, committed): `sh tools/wasm/build.sh` (rustc with the wasm32-unknown-unknown target); the JavaScript loop in `src/core/opacity.js` is the reference and must stay equal to it (`test/opacity.test.mjs`). Aerosol optical constants (`src/core/optical.js`): `.venv/bin/python -I tools/opacity/build_optical.py data-src/tholin/Titan_tholin.dat`.
- Stellar flux grid (`public/stellar/phoenix.esls`, 0.5 MB): `.venv-rt/bin/python tools/stellar/build_spectra.py` from the PHOENIX files in LDTK's cache (`~/.ldtk`, fetched by `tools/build_ld_table.py`); read by `src/core/stellarspec.js`.
- Passbands (`src/core/passbands.js`): `.venv/bin/python -I tools/stellar/build_passbands.py data-src/svo` from the SVO Filter Profile Service's VOTables (URLs in the script). SED references: `.venv-sed/bin/python test/make_sed_reference.py` (dust_extinction); `test/sed_benchmarks.json` and `src/star/examples.js` hold catalogue photometry of six stars.
- Gaia XP spectra in the SED fit (`src/core/xp.js`, `fitSed`'s `xp`): sampling table `public/stellar/xp_dr3_sampling.json` from `node tools/stellar/build_xp_sampling.mjs` (VizieR I/355/xpsamp, xpmerge in `data-src/xp/`); the line-spread widths and systematics constants in `xp.js` are measured by `.venv-sed/bin/python -I test/make_xp_reference.py` on CALSPEC files in `data-src/calspec/` (fetches and caches each star's XP spectrum) and must equal `test/xp_reference.json` (`test/xp.test.mjs`). The browser gets VizieR's diagonal errors; the exact covariance comes from the archive's DataLink (Node, Python, MCP).
- Chemistry table (`public/chem/equilibrium.eslc`, 4.9 MB): `.venv-rt/bin/python tools/chem/build_chem.py` (FastChem; about 15 min; `tools/chem/README.md`), then `test/make_chem_reference.py`.
- Radial-velocity bundles (`public/rv/<id>/`: DACE, CARMENES, Gaia DR4, NASA archive curves): `node tools/rv/build_<id>.mjs` from `data-src/` (`tools/rv/README.md`); DACE's clone `.venv-dace/bin/python -I tools/dace/clone_dace.py all` (about a day, resumable).
- Data repository (`pearsonkyle/Exoplanet-Science-Lab-data`, `tools/data/README.md`): the archive copies in Git LFS, refreshed by `.github/workflows/archives.yml` monthly (`tools/rv/refresh.mjs`); the build tools' source files (`data-src/`, `~/.ldtk`, `test/data/jwst`) as release assets: `node tools/data/sources.mjs fetch [id ...]` gets them, `publish` after one changes. A new source goes into `tools/data/sources.json` with its licence.
- Offline: the build writes `dist/sw.js` (`tools/sw/`, a service worker caching the whole site, versioned by content); `.venv/bin/python test/offline_check.py --serve dist` checks every page with the server stopped. `?nosw` removes the worker. External services go through `fetchOr` / `siteJson` in `src/site/net.js`, which show a notice instead of failing.

## Site
- Pages are folders with their own `index.html`: `plan/`, `observe/`, `analyze/`, `analyze/photometry/`,
  `analyze/spectroscopy/`, `analyze/atmosphere/` (forward model of a spectrum, docs/guide/validation.md "Atmosphere"), `analyze/retrieval/` (a model atmosphere fitted to spectra: table, corner plot, evidence; `src/retrieval/`, docs/guide/retrieval.md), `analyze/star/` (SED fit of the host star, `src/star/`, `src/core/sed.js`), `search/`, `observe/run/` (observing sequences, docs/guide/observing.md), `methods/` (tabs: Methods, Validation, Reproducibility, References, How to cite).
  Each has `<meta name="esl-root">` and mounts `src/site/nav.js`; the six Analyze pages also mount `src/site/subnav.js`.
  New pages go in `vite.config.js` inputs. `observe/photometry/`, `observe/spectroscopy/` and `validation/` are redirect
  stubs; validation anchors on `methods/` are prefixed `val-` (`src/validation/anchors.js`).
- Page code lives in `src/<page>/`; the analyzer is `src/main.js` + `src/ui/` + `src/viz/`.
- UI audit at phone, tablet and desktop sizes (screenshots plus a report of sideways scroll, controls off the screen, fields that make iOS zoom, small tap targets): `node tools/uiaudit.mjs /tmp/ui [--sizes iphone,iphone-land,ipad] [--only analyze]` with the dev server running; `test/layout_check.py` stays the pass/fail check.
- Check pages headlessly: `.venv/bin/python tools/shot.py 'analyze/?skipintro' /tmp/x.png --eval "<js>"`, then read the PNG.

## Rules for this repo
- `src/core/` is science code: no DOM, no three.js, runnable in Node. Every new model gets a test in `test/`
  against an independent reference (analytic limit, scipy quadrature, a published value) before any UI is built on it.
- Report numbers with their check. If something could not be run or compared, say so in its section of `docs/guide/validation.md` (the detailed notes; README.md stays short).
- a/R★ is never a sampled parameter (degenerate with inclination): it is fixed or follows from Kepler's law.
- The likelihood is assembled in one place, `buildProblem` in `src/core/model.js`. Extend it; do not fork it.
- State lives in the single `S` object in `src/main.js`; anything a user can change must go through `pushUndo()` first.
- Data and fit results are replaced, never mutated in place (undo holds them by reference).
- Plots are pure render functions taking a theme (`renderLightCurve`, `drawCorner`) so screen, export and movie share code.
- Several planets: key suffix `@c`, first planet unscoped; RV datasets `jit@rv2`. Use `planetValues()` in main.js, never `S.values.per` directly.
- EXOTIC references: `test/make_exotic_reference.py` and `test/make_exotic_fits.py` run with `/Users/kpearson/miniconda3/envs/exotic/bin/python`.
- The page opens on the start page; append `?skipintro` to the URL for tests and automation.
- Several epochs: `data.epoch` (index per point) and `data.segments`; per-epoch parameters use keys `name@n` (`a2@2`).
- Retrieval: `runRetrieval` in `src/core/retrieval.js` (priors of `priors.js`, MiniNest); the end-to-end example `node tools/examples/ariel_retrieval.mjs clear|hazy` (1 to 2 hours each; all six fits converge) writes `tools/examples/ariel_retrieval_*.json`, which `test/retrieval.test.mjs` checks. Ariel's instrument numbers (`TELESCOPES.Ariel`) are ArielRad's published ones; change them only with the source.
- Retrieval outside a script: `retrieveAtmosphere` in `src/core/atmoapi.js` (checks the data, default priors, cuts the tables to the data; `retrievalSetup` is the shared part) is what the MCP tool `atmosphere_retrieve` and Python's `esl.retrieve_atmosphere` call; the Retrieval page and the Atmosphere page's `atmosphere_fit_spectrum` use `retrievalSetup` in one worker, `src/retrieval/retrieval.worker.js`, through `src/retrieval/client.js` (stopping a fit ends the worker). Browser check with scripted dialogues: `ESL_BASE=http://localhost:5173 .venv/bin/python test/retrieval_check.py /tmp/esl-retrieval` (dev server; about 5 min). Joined opacity bins (`merge`) cost accuracy: keep three model bins to one data bin.
- Published mid-transit times: `tools/timing/build_timing.mjs` (VizieR catalogues of `TIMING_SOURCES` and the NASA archive's `pl_tranmid`, cached in `data-src/timing/`, `--offline`) writes `public/timing/` (index + shards); `src/core/timesources.js` converts time systems and counts each transit once (same TESS/Kepler data or same paper). The Timing tab's Published times, the example `decay-archive`, the MCP tool `find_transit_times` and Python's `esl.find_transit_times` read it. Test: `test/timing.test.mjs` (astropy reference `test/make_timing_reference.py`, `.venv-sed`).
- Archive tally (what the archives hold per planet: RV per archive, mid-transit times, published spectra): `tools/archive/build_tally.mjs` (inputs cached in `data-src/tally/`, `--offline`) writes `public/archive/tally.json`, read by `src/core/archivetally.js` for the Search page, the MCP tool `archive_holdings` and Python's `esl.archive_holdings`; rebuilt monthly with the catalogues by `tools/rv/refresh.mjs`. Plan for more kinds and the ESL survey: `docs/ARCHIVE.md`.
- Star lookup: `src/core/starcat.js` builds the VizieR queries; test fixtures in `test/fixtures/vizier/`.
- Archive radial velocities: one search, `findRadialVelocities` (`src/core/rvsources.js`; repeats in `rvunique.js`), wrapped for scripts by `src/core/rvarchive.js`, which the page, the MCP tool `find_radial_velocities` and Python's `esl.find_radial_velocities` share. Pass the proper motion (fast stars are otherwise missed). Batch example: `python/examples/08_archive_batch.py`.
- Atmosphere model outside the page (Python, MCP, scripts): `runAtmosphere` in `src/core/atmoapi.js`; preset worlds in `src/core/worlds.js`. A new model option goes into `atmosphereOf` / `forwardModel`, then the page, then is reachable there without more work.
- Atmosphere model: one entry point, `forwardModel` in `src/core/rtmodel.js`; opacity only through `gasExtinction` (`src/core/opacity.js`). Scattering enters transmission, never emission. petitRADTRANS and other GPL codes are references to run, not code to port.
- Optional models: a planet has its own light when `fpfs` is set, a moon when `rmoon` is; `S.nbody` switches times, RVs and light curves to N-body; `data.regressors` / `data.kernel` carry detrending. All go through `buildProblem`.
- Plot views go through `plotFor(view)`; never draw a view only for the screen.
- Long headless runs use a built copy on :8899 (`ESL_BASE`), not the dev server: it reloads when files change.
- After changing a test's printed numbers: `node tools/validation/project_reference.mjs <topic>` (the Validation tab of Methods quotes them).
- Never write into the EXOTIC repository or the `exotic` conda environment. No API key ships in the repo. The assistant's only built-in endpoint is the LM Studio preset (localhost:1234) in `src/assistant/presets.js`; the owner removed the VPN preset before going public, so other servers are entered as Custom.
- "Now" is `clock.now()` (`src/site/clock.js`), never `Date.now()`, wherever the present is shown or stamped; time scales and leap seconds only from `src/core/timescale.js`. Frames we write get `frameHeader` (`src/core/fitsheader.js`).
- Interface and figures follow `docs/guide/style.md` (screen sizes, touch, forms, tokens; a saved figure is on white, titled with the object, axes as "Quantity (unit)" through `axisLabel` in `src/ui/figstyle.js`, with a legend, at 1800 px or more, and its numbers as CSV beside it). A new page goes through its checklist.
- Conventions: sky plane X, Y in stellar radii, +Z toward the observer; mid-transit = inferior conjunction;
  Claret law `I = 1 - sum a_n (1 - mu^(n/2))`; times stored relative to `data.tRef`.
