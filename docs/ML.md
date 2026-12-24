# Neural vetting of transit signals and solo events: plan

A successor to github.com/pearsonkyle/Exoplanet-Artificial-Intelligence (Pearson, Palafox & Griffith 2018) inside this
lab: a small network that scores a dip (one transit) and a periodic signal (planet, eclipsing binary, systematic,
variability), trained **in the browser**, offered as an option of the transit search and used to find solo events in
TESS light curves. State (2026-12-08): the trainer, the training sets, two shipped models (a dip; a period against
its aliases), the Classifier page, the option in the search (page, MCP, Python) and the periodogram without aliases
are built and measured (`docs/guide/validation.md`, "Neural vetting"). Solo events, classes beyond transit / no
transit and the surveys are not.

## Decisions

- **Everything trains in the browser** (owner, 2026-12-07). The trainer is core code (`src/core/nn.js`), so the page's
  workers, Node (tests) and the Python package's engine run the same thing. No PyTorch, no ONNX, no dependency. The
  shipped weights are trained on the page (headless Chrome on a built copy for a repeatable run) and exported.
- **Reference**: an independent numpy implementation (`test/make_nn_reference.py`): forward pass, loss, and
  derivatives by central differences.
- **Gaps and cadence are in the representation.** A dip is binned in units of its trial duration (64 bins over ±3
  durations); a bin without data is masked, and the convolutions are partial (they sum over data only). 20 s, 2 min,
  10 min and 30 min light curves give the same sequence.
- **The rules stay.** `verdictOf` remains rule-based; the network's scores are reported beside it. A gate that lets a
  score demote a signal, or rescue one under SNR 7.1, is opt-in and waits for the survey's numbers.
- **The score is not a planet probability**: no contamination or centroid information unless those channels are given.

## Phases

1. **Core** (done). `src/core/nn.js`: partial convolution, pooling, dense layers, backward pass, Adam, gradient
   vectors for workers, the `.eslm` file. `src/core/mlsets.js`: the event window, injections, augmentations
   (rebinning, gaps), labelled examples. Tests `test/nn.test.mjs`, `test/mlsets.test.mjs`; numbers in
   `docs/guide/validation.md`, "Neural vetting".
2. **Training data the browser can hold.** Windows are made on the fly by injection, never stored; what is fetched is:
   - *Carriers*: stretches of real TESS light curves (raw PDCSAP, quantised) of stars without known signals, a few
     thousand stars, target under 100 MB, from the data repository (`ml/`), kept in the browser's storage (not in the
     service worker's precache). Built by `tools/ml/build_carriers.mjs` from MAST, resumable and sharded as
     `tools/tess/tess_times.mjs`; raw files deleted after use.
   - *Real positives*: windows of the timing survey's transits (`data-src/tess/out/`: 9,505 products, about 443,000
     transits, `bad` flags), for validation and test.
   - *Real negatives*: the TESS eclipsing-binary catalogue (Prša et al. 2022), TOIs dispositioned as binaries or
     false positives, and the matched filter's false alarms on the carriers.
   - *Simulated negatives*: eclipses with secondaries, diluted background binaries, V shapes, quasi-periodic
     variability (`gp.js`), inverted light curves, folds at wrong periods.
   - Splits by star; one camera and a range of sectors held out; Kepler as a test outside the training distribution.
   - Every source in `tools/data/sources.json` with its licence.
3. **Training and evaluation, on a page.** `analyze/classifier/`: load the packs, train in workers (each worker makes
   its own examples and returns a gradient vector; the page sums them and steps Adam), watch loss and recovery
   against SNR, export the `.eslm`. Evaluation repeats the 2018 paper's figures on the same code: ROC, sensitivity
   against SNR, feature loss against the fraction missing, transfer across cadences; the 2018 architecture (fixed
   interpolated input, no mask) trained on the same data as the baseline; scores calibrated (temperature); occlusion
   maps of the bins that decided. The signal model reuses the event encoder on every transit and pools them, with the
   folded views (local, whole orbit, odd, even, secondary) and the numbers `describe()` already gives.
   `tools/examples/ml_vetting.mjs` runs the same end to end in Node and a test checks its JSON.
4. **Search.** `src/core/vetnet.js` (a fitted signal → inputs → scores). `searchLightCurve` / `characterizeSignal`
   take `opts.classifier` (the model's bytes: the host fetches them, core has no network); `signalSummary` gains `ml`
   (class scores, per-transit scores, the model's id and hash). `findSingleEvents`: the matched filter `pairSearch`
   already runs, each dip scored, returned with time, duration, depth, class and a period estimate from ρ★.
5. **Interfaces.** Photometry's search card ("Score with the neural network", a score column, a per-transit strip,
   "Find single events"); MCP `transit_search` with `classifier` and a tool `find_single_events`; the same in Python;
   `python/examples/11_ml_vetting.py`; `docs/guide/ml-vetting.md`; Methods text.
6. **Survey.** Labelled: about 1,000 TOI hosts kept out of training, by disposition: recovery and rejection with and
   without the network. Blind: 2,000 to 5,000 stars with 2-min data and no TOI, periodic signals and solo events,
   with injections on the same stars for completeness. Solo events: published single- and duo-transit candidates as
   a recall check. Products to the data repository's `ml/`, flagged `candidate`.

## What was built, against the phases

- Phase 1: done.
- Phase 2: the carriers are 297 hosts of transiting planets (569 sectors of 2-min PDCSAP, known transits cut), not
  stars without signals: `tools/ml/fetch_lc.mjs` → `data-src/ml/lc` (source `ml-tess-lc` of the data repository,
  64 MB packed). The page's pack is 24 of those sectors (`tools/ml/build_pack.mjs` → `public/ml/carriers.*`, 3.1 MB).
  Real negatives (eclipsing binaries, false-positive TOIs) and the simulated negatives are not built.
- Phase 3: the Classifier page trains the event network or the alias network in workers and shows loss and recovery
  against SNR (the alias network: its answers by presentation); its Period aliases card draws the nine folds of one
  injected planet and the network's answer (shipped or just trained), linked from the survey page's Search card. The
  comparison with the 2018 architectures on the same data is `tools/ml/experiments.mjs`. ROC curves, calibration,
  occlusion maps and the signal-level model are not built.
- Phase 4: `src/core/vetnet.js`, `opts.classifier` in `searchLightCurve` / `characterizeSignal` (`ml` on each
  signal: per-transit scores and the alias network's reading), the alias network after the rules in the search
  (`aliasResolver`: a proposal is taken only if the fit there has a higher SNR). `findSingleEvents` is not built.
- Phase 5: search card switch and score column, MCP `network`, Python `network=True`, examples 11 to 13.
  `docs/guide/ml-vetting.md` and the Methods text are not written.
- Phase 6: not run. A first end-to-end run on open candidates is `tools/ml/toi_e2e.py`.
- Added to the plan: the alias network (the rules have no case for a peak at a third of the period: 0% there, the
  network 98.9%), and the periodogram without aliases (`cleanSpectrum`).

## Findings that change the plan

- Training data matter more than the architecture: networks trained on white noise recover 33 to 38% at SNR 6–8 on
  real light curves, against 86% for the same network trained on real ones.
- Keeping each bin's position (flatten, not global pooling) and the points-per-bin channel are what beat the 2018
  networks; the partial convolution's mask made no measurable difference. With half the bins dropped at random the
  shipped model falls to 56% at SNR 6–8: sparse sampling is still open.
- Making examples (flattening a real light curve per example) is the speed limit in the browser: 60 to 140
  examples a second a thread.
- A whole-light-curve store for every host of a planet or candidate would be 8,331 hosts and 64,746 host-sectors,
  12 GB at most in the compact format (an upper bound: full-frame sectors are smaller). Not started; the timing
  survey's products (windows around transits) are what the data repository holds now.

## Measured early (phase 1)

- One thread trains a 6,698-parameter net at about 3,700 events a second and makes about 2,500 synthetic events a
  second (M4 Max, Node 22).
- Risks that remain: the network learning injection artefacts (the real-transit test set argues against it: 98% at
  SNR 6–8); unknown planets among real false alarms; hosts of known planets are not typical TESS stars.
