# Transit search: cleaning, periodogram, vetting and the alias network

The lab's transit search takes a light curve (one file, or one per TESS sector) and returns periodic dips with a
signal-to-noise that holds on real data, the tests of an eclipsing binary, and a verdict. The search is
`transitSearch` in `src/core/transitsearch.js`: a limb-darkened transit template fitted by linear least squares
over period, duration and mid-time, after
[Exoplanet-Transit-Periodogram](https://github.com/pearsonkyle/Exoplanet-Transit-Periodogram). Pages, the MCP
server and Python reach it through `src/core/searchapi.js`, so all of them share one preparation, one search and
one summary. This page follows a light curve through it. Measured numbers are quoted from the
[validation notes](./validation) with the section's name; nothing here is a new measurement.

## 1. Preparation and cleaning

A TESS file is read with lightkurve's `default` quality bitmask (17087) and its PDCSAP flux (SAP when there is
none). One light curve per sector is taken from MAST, in this order: SPOC 2 min, SPOC 20 s, TESS-SPOC, QLP. Each
sector (a "part") is cleaned and flattened on its own, then the parts are joined in time order; a point less than
1 s after the one before (the same sector at two cadences) is dropped.

Three functions do this, for three purposes. Their steps are the same; the differences matter for deep transits.

| Step | `prepareForSearch` (blind search, vetting) | `preparedWhole` (residual search) | `prepareParts` (Photometry page, surveys) |
|---|---|---|---|
| Flux kept | finite and positive | finite and positive | finite and positive |
| Trim after gaps | 30 min after every gap over 1 h, 60 min at the start | the same | the same (`trimMinutes`, `gapHours`) |
| Outliers | 4σ from a 30-min smooth, **upward only** | 4σ, both sides; known transits never clipped | 4σ, both sides; known transits (±1.5 × T14/2) never clipped |
| Normalisation | divided by the part's median | by the median when joined | by the median when joined |
| Trend | biweight, window below, broken at gaps over 0.5 d | biweight, same window, broken at gaps over 1 h | biweight; window given, or chosen by injected transits from 0.5 to 8 d |
| Kept out of the trend | signals passed in, ±1 duration | known planets' transit windows | known planets, ±1.5 × T14/2 |
| A part is skipped under | 50 points | 30 points | 30 points |

- **The clip.** The smooth is a Savitzky-Golay filter of order 2 over 30 min (at least 15 points); a point further
  than 4 standard deviations of the residuals from it is dropped (`clipOutliers` in `src/core/lcprep.js`). In the
  blind search no transit is known yet, so every point below the part's median is protected: flares and cosmic
  rays go, a deep transit or eclipse stays. `prepareParts` does the same when called with `clipSide: 'upper'`, as
  `tools/tess/search_tess.mjs` does before a blind search.
- **The trend.** A time-windowed biweight location (tuning constant 5, as wotan's) is divided out. The window is
  `searchWindow(pmax, rho)`: three times the central transit duration at the longest period searched (30 d at
  most), kept between 0.5 and 1.5 d. For a Sun-like star that is 16.9 h. A point whose window holds no usable
  point is dropped.
- **Known transits and the trend.** A trend fitted through a transit dips under it. In 1,000 ppm noise a 1,200 ppm
  transit lost a fifth of its depth to the search's biweight (validation, "Transit search"). So every signal found
  is measured a second time on a light curve flattened again with its transits masked (`remeasure`); the depth is
  then within 6% of the value without a trend (same section).
- **Already flat.** `flatten: false` (Python `flat=True`, MCP `flat: true`) skips all of this for one light curve.

`tools/tess/search_tess.mjs` prepares with `prepareParts`, no planets masked and the same window formula.

## 2. The noise model

`noiseModel` measures the noise on the flattened light curve; the files' error columns are not used.

- **White noise** per continuous segment (split at gaps over 0.5 d): 1.4826 × MAD of the first differences / √2.
  It is blind to slow trends and to transits, so a 10-min sector and a 2-min sector get their own weights.
- **Red-noise factor β(D)**: the scatter of the means of bins of length D over the white-noise expectation
  (Pont et al. 2006; Winn et al. 2008), measured at D = 1, 2, 4 and 8 h, at four offsets of the bin edges, median
  over segments, never under 1, interpolated in log D. It uses the MAD of the bin means, so the transits being
  searched for do not raise it.

Every depth error in the search is the white-noise error times β at the template's duration. In simulated
correlated noise the real scatter of fitted depths was 148 ppm against 146 predicted and 49 from white noise alone
(validation, "Transit search").

## 3. The periodogram

| Quantity | Default | Where |
|---|---|---|
| Shortest period | 0.5 d | `pmin` |
| Longest period | half the span, at most 100 d | `pmax` (`searchOpts`) |
| Stellar density | 1 (solar); the catalogue's when the star is known | `rho` |
| Trial durations | 0.25, 0.35, 0.5, 0.7, 1, 1.35, 1.7 × the central duration at that period and density | `durFactors` |
| Frequency step | phase drift over the baseline under a quarter of the shortest duration (Ofir 2014) | `oversample` 1 |
| Template | quadratic limb darkening u = (0.4, 0.2), ramps over 12% of the half-duration at each edge | `template` |
| Threshold | SNR 7.1 and SDE 7 | `snr_min`, `sde_min` |
| Signals sought | 5 | `max_planets` |
| Transits needed | 2 | `min_transits` |

- **Scan.** The light curve is binned once per level (2, 4, 8 ... min). Each trial period folds the coarsest level
  that still puts three bins across the shortest duration, and a box of every trial duration slides over the fold
  by cumulative sums. Only dips count. The SNR of a box is its depth over the error times β(D).
- **Seasons.** Sectors years apart (gaps over 100 d) would need millions of periods on one grid. Short periods are
  then searched season by season and the seasons' SNRs added in quadrature; the strongest 40 peaks are searched
  again coherently over the whole baseline. Longer periods come from pairs of single events of SNR 3 or more.
- **SDE.** SDE = (SNR − the median SNR in 200 blocks of log period, interpolated) / (1.4826 × MAD). It takes out
  the slow rise of SNR with period. Peaks are ranked by SDE, at least 1% apart in period.
- **Refinement.** The five strongest peaks are refitted with the template on a finer grid of period, mid-time and
  duration. The fit maximises the white-noise Δχ²; β scales only the significance.
- **Acceptance.** The signal with the highest min(SNR, 1.5 × robust SNR) is taken. The robust SNR is the SNR with
  the strongest transit left out, so one event cannot pass. It is accepted when that score is 7.1 or more and its
  SDE is 7 or more; the SDE gate is dropped from a score of 14.2, because a strong signal's harmonics fill the
  spectrum and lower its own SDE.
- **Next planet.** The accepted transits are masked (±1 duration) and the search repeats until nothing passes.

`floor_snr` (residual search) is the median SNR over the trial periods: what the best box gives at a period
without a signal. It is several, not zero: 5.3 for WASP-148's seven sectors (validation, "The survey"). An SNR is
read against it.

## 4. Vetting by rule

Each signal gets these tests (`vet`, `oddEvenTest`, `secondaryEclipse`); the flags are sentences in `flags`.

| Test | Flag when |
|---|---|
| Single event | one transit carries over half of the SNR² |
| Too few transits | fewer than `min_transits` transits hold three points or more |
| Depth consistency | χ² of the transit depths about their mean has p < 0.001; one deviant transit is named instead |
| Odd/even | odd and even transits, fitted apart at 2P with their own depth and mid-time, differ by over 3σ in depth or in time |
| Secondary eclipse | a dip at any phase 1.5 durations or more from the transit reaches the threshold; over 20% of the transit's depth it is a star |

**Aliases by rule** (`resolveAlias`). P/2 or P/3 is taken when the transits it adds are there (their depth is over
3σ and within 3σ of the old one) and the SNR rises. 2P is taken when odd and even depths differ by over 3σ and the
weaker set is consistent with nothing. The rules have no step to 3P.

**Seasons.** With seasons years apart the periods one and two cycles over the baseline away (P ± kP²/span) are
refitted; the best is kept and those within Δχ² = 9 are listed as `alternatives` with a flag.

**Verdict** (`verdictOf`), in this order: `eclipsing binary?` (odd/even, or a secondary too bright for a planet),
`too few transits`, `single event`, else `planet candidate`. A planet candidate is a candidate, not a detection of
a planet: blends and grazing binaries pass (section 8).

**Known planets.** A found signal is matched to a known ephemeris when its period is within 0.2% of 1, 1/2, 2, 1/3
or 3 times the known period; each known ephemeris is also refitted and vetted with the other signals masked. The
survey adds `matchByTimes` (`src/core/survey.js`): a signal is a known planet when at least half of its weight
(depth over error squared, per transit), from three transits or more, falls on mid-times measured for that planet.
It was added for TOI-216, whose two planets were folded into four signals at neighbouring periods; in the test 0
of 2,000 unrelated signals are matched (validation, "The survey").

## 5. The alias network

A box periodogram counts the same dips at P/2, 2P, 3P/2 and so on. Two small networks help with this as an
option (`opts.classifier`; page switch, MCP `network: true`, Python `network=True`). Both are plain typed-array
code (`src/core/nn.js`), applied by `src/core/vetnet.js` to inputs made by `src/core/mlsets.js`.

| | Event network, `public/ml/event.eslm` | Alias network, `public/ml/alias.eslm` |
|---|---|---|
| Question | is this one dip a transit? | is the true period P, P/2, P/3, 2P or 3P? |
| Input | `eventWindow`: 64 bins over ±3 trial durations, 2 channels | `aliasViews`: nine folds of 64 bins, 2 channels each (18) |
| Channels | flux in units of a bin's error (linear to about ±4, logarithmic beyond); points per bin over the median | the same for every fold |
| Scalars | log duration, log points per bin, fraction of bins with data | log duration, log epochs with data, log points per bin |
| Layers | 3 convolutions (16, 24, 32), dense 32 | 3 convolutions (32, 48, 48), dense 64 |
| Output | score from 0 to 1 per transit | probability of each of the five classes |
| Size | 21,034 parameters, 86 kB | 172 kB |

The nine folds are: all transits; even epochs; odd epochs; half an orbit on; a third and two thirds of an orbit
on; and the epochs 0, 1 and 2 modulo 3. A dip half an orbit on means P/2; an empty odd or even fold means 2P. An
empty bin is a gap in a mask, not a flux of zero, and the event network's convolutions sum over data only.

**How a proposal is accepted** (`aliasResolver`). The rules run first. The network then names a class; if it is
not P and its probability is 0.5 or more, the template is refitted at the proposed period (for a longer period,
at each possible first transit). The proposal is taken **only if the fit there has a higher SNR**, which every
true alias has. Up to three such steps. The signal's `alias` field then says so, with the probability.

**Scores.** `ml` on a signal holds each transit's score, their median, and how many are under 0.5. `scorable` is
false when one transit has an SNR under 4 (SNR / √transits): low scores are then expected and say nothing against
the signal. The verdict stays with the rules. The score is not a planet probability: deep eclipse-like dips score
1.00 (validation, "Neural vetting").

**The periodogram without aliases** (`cleanSpectrum`, `spectrum.snr_clean`). When the search ended because nothing
more passed, `snr_clean` is its last periodogram (every found signal's transits out) with the signals' own peaks
kept. Otherwise points within a peak's width of period × a/b (a, b up to 6) are replaced by the median of the 60
nearest points that are not. `spectrum.peaks` names the eight strongest peaks: a signal, an alias, or unexplained.

Measured, all from validation, "Neural vetting":

| Check | Result |
|---|---|
| Alias network on injections into held-out real light curves | true period named in 98.8%, the rules 85.0% |
| The same by presentation, network | 98.9% (P), 98.4% (2P), 99.7% (3P), 97.9% (P/2), 98.9% (P/3) |
| The same, rules | 99.6%, 94.5%, 94.4%, 92.8%, 0.0% |
| 69 real planets of 93 held-out stars, 1,602 presentations | rules 76.9%, network 100%, rules then network 100% |
| The same with noise added to SNR 8 | 77.1%, 98.2%, 98.7% |
| Whole search of those sectors, rules or network | the same: 133 of 147 planets found, 1 at an alias, 13 missed |
| Event network, real transits of held-out stars, 1% false alarms | 81.8% at SNR 4–6, 98.0% at 6–8, 100% above |
| Event network, injections in held-out stars | 63.6% at SNR 4–6, 87.0% at 6–8, 94.7% at 8–12 |
| `cleanSpectrum`, 140 held-out sectors: peaks over SNR 7.1 that are not a signal | 14,141 before, 438 after |

A correct period was never changed in the real-planet test. The search rarely ends at an alias in the first
place, so the network's gain is in the cases the rules have no rule for. `docs/ML.md` holds the plan and state.

## 6. The residual search for further planets

`residualSearch(lc, known, opts)` asks what is left once the star's known planets are out.

1. **Preparation** (`preparedWhole`): the known planets' transit windows are kept out of the trend and are never
   clipped. A window is ±(duration/2 + 1 h) about the transit's measured mid-time (`known[].times`); without one,
   about the linear ephemeris, widened by the largest measured departure or by `ttv_max_min`.
2. **Subtraction** (`subtractKnownTransits`): each planet's **mean transit profile** is built from its own
   windows laid on each other (the median in bins of duration/80, joined by lines), and subtracted from every
   transit at that transit's **own mid-time**. A transit without a measured time is timed against the profile
   (steps of half a minute, three passes). The planet's timing variations go out with it, and the points stay.
   With fewer than three transits holding data, or with `remove: 'mask'`, the windows are cut out instead.
3. **Steps.** Step 0 is the periodogram as observed, step 1 with the known planets out, step 2 with the strongest
   remaining dip also subtracted. `iterations` (default 1) sets how many dips are subtracted in turn.
4. **Dips.** The 8 strongest peaks, and 8 more inside the innermost known planet's orbit, are refined and vetted.
5. **Without aliases** (`residualClean`): the step-1 periodogram still holds two kinds of alias. What is left of a
   known planet (its transits never subtract exactly) stands at simple ratios of its period: those points are
   replaced by the level beside them (the comb of `cleanSpectrum`). The aliases of each dip subtracted afterwards
   are taken from the periodogram after the last subtraction, with the dips' own peaks kept, so nothing is assumed
   about where they fall. The result is `spectrum.snr_clean` with `clean_method` (`comb`, `residual`,
   `residual+comb`) and the list `aliases` (which period each belongs to).

**On the pages.** A system's page (`survey/<system>/`, "Search for other signals") draws the periodogram as
observed and, beside it (below it on a phone), the one with the known planets subtracted; in each the green line
is the same without aliases. Each planet's page (`planet/<planet>/`) carries the two as a static figure. The
survey runs this for every host of a known planet (`node tools/survey/followup.mjs --all --planets-only`), not
only for stars with flagged timing; a star it has not reached yet shows the first periodogram alone and says so.

| Field | Meaning |
|---|---|
| `flag: 'threshold'` | SNR 7.1 or more with SDE 7 or more |
| `flag: 'candidate'` | SNR 4 or more (`flag_snr`) with two transits or more. Inside the noise floor: never a detection |
| `flag: 'alias'` | such a dip within 1% of a simple ratio of a known planet's period, or read by the alias network as another period (p over 0.5) |
| `repeats` | two seasons or more, a depth of 2σ or more in each, and a robust SNR at the flag level |
| `masked[].left_behind` | scatter in a planet's windows over 1.15 × the scatter outside: give `times` or raise `ttv_max_min` |
| `limits` | the depth a transit needs for SNR 7.1 and for the flag level at 0.7 to 20 d |
| `floor_snr` | the median SNR of the step-1 periodogram |
| `spectrum.snr_clean` | the step-1 periodogram without aliases of the known planets and of the dips subtracted (step 5) |

**WASP-148** (validation, "The survey", follow-up of one star): b's mean transit (8,022 ppm, 15 transits up to
54 min from the catalogue's ephemeris) is subtracted; the scatter left in its windows is 2,387 ppm against 2,473
outside. The strongest peak falls from SNR 86 to 6.7, and 59,426 points of 7 sectors hold no signal at the
threshold between 0.5 and 30 d. `floor_snr` is 5.3. Of the 15 strongest dips 9 are flagged and 6 set aside as
aliases; one repeats (447 ± 70 ppm at 7.513 d, SNR 6.4, SDE 2.3), and the dynamics exclude a planet there. A
transit would reach SNR 7.1 down to 302 ppm at 2 d, 423 ppm at 5 d and 517 ppm at 10 d.

## 7. Where to run it

**Photometry page** (`analyze/photometry/`): load several sectors, then the card **Search for transits**. It has
the period limits, the network switch, "Use my own model" and "Hide the aliases of the signals found".

**MCP** (`mcp/transitsearch.mjs`; [MCP server](./mcp)): `transit_search`, `transit_characterize`,
`transit_residual_search`. Prompts from that guide:

```text
Search TOI-270's sectors 3 to 5 for transits and tell me which signals are planets.
Is TOI-2302.01 an eclipsing binary?
Is there another transiting planet in WASP-148's TESS data?
```

**Python** (`python/esl/transits.py`; [Python package](./python)):

```python
lc = esl.tess_light_curves("TOI-270", sectors=[3, 4, 5])   # MAST: one light curve per sector
res = esl.transit_search(lc, network=True)                 # or esl.transit_search(t, flux)
print(res.table())                                         # period, depth, SNR, odd/even, verdict, match
v = esl.characterize_transit(lc, signal="TOI-270 d")       # one ephemeris, the other planets masked
r = esl.residual_search(lc)                                # the known planets out, then the search
print(r.table()); r.candidates(repeats=True); r.above_threshold()
```

**Scripts** (Node, from the repository):

```sh
node tools/tess/search_tess.mjs --tic 259377017 --sectors 3,4,5 --keep   # TOI-270
node tools/survey/residual.mjs --tic 115524421 --pmax 30 --iterations 1
```

Examples with their own checks: `python/examples/10_search_and_vet.py` to `13_network_vetting.py`.

## 8. Limits

- **No single transits.** One event is never reported, however deep; `findSingleEvents` is not built.
- **Blends.** No centroid or pixel-level test is made. A binary on a nearby star diluted to a planet's depth
  passes both binary tests (validation, "Transit search").
- **Some binaries escape.** Equal eclipses exactly half an orbit apart pass odd/even and the secondary test. The
  template is a planet's, so a V shape is not tested. No labelled sample of TESS binaries was run.
- **Completeness is not measured.** No injections into real light curves for the search, and none into WASP-148's
  for the quoted limits. Periods over 30 d were tested on synthetic light curves only.
- **The flattening can hide a planet.** TOI-2123.01 was not found: β is 2.95 after our flattening (SNR 6.5 at its
  ephemeris against ExoFOP's 18.8). The flattening was not compared with SPOC's.
- **Five signals.** Deep eclipse-like dips can take all five and hide a candidate (TOI-7930, TOI-7928).
- **Aliases.** The rules have no step to 3P. The network knows five classes only; ratios such as 3/2 are handled
  by `cleanSpectrum` and `near_ratio`, not by it.
- **The networks.** Trained and tested on hosts of known transiting planets, which are brighter and quieter than a
  typical TESS star. With half the bins dropped at random the event network recovers 55.6% at SNR 6–8. Scores are
  not calibrated and are not a planet probability.
- **Flags.** A `candidate` flag at SNR 4 lies inside `floor_snr`. It is a reason to look, never a detection.
