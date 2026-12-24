---
outline: [2, 2]
---

# Validation notes

The detailed notes of each feature with the numbers of its checks: what was compared with what, and what is not verified. The [Methods](../METHODS) page is the citable version.

## Layout

| Path | What it is |
| --- | --- |
| `src/core/kepler.js` | Kepler solver, orbit geometry, derived quantities (b, T14, stellar density) |
| `src/core/limbdark.js` | Limb darkening laws, conversions, physical-validity check |
| `src/core/transit.js` | Flux kernel and light curve, with exposure-time integration |
| `src/core/priors.js` | Uniform, normal, truncated normal, log-uniform as unit-cube transforms |
| `src/core/nested.js` | `MiniNest`, the nested sampler |
| `src/core/model.js` | Parameter registry and likelihood (`buildProblem`) |
| `src/core/periodogram.js` | Lomb-Scargle periodogram of timing residuals, false-alarm levels, sinusoid fits |
| `src/core/ldspec.js` | Limb darkening for any wavelength range from a wavelength-resolved table |
| `src/core/rv.js` | Radial velocity of the star, K from masses, a/R★ from Kepler's law |
| `src/core/catalog.js` | System parameters from the archive snapshot: reference selection, checks, provenance, priors |
| `src/core/ephemeris.js` | Linear and quadratic ephemerides from mid-transit times, epoch counting, timing-list reader |
| `src/core/derive.js` | System table: physical radius, a, K, event times and durations, T eq |
| `src/core/ldest.js` | Limb darkening from stellar parameters: grey atmosphere, law fitting, table interpolation |
| `src/core/hz.js` | Habitable zone limits and the uncertainty-blurred radial profile |
| `src/core/stellar.js` | Mass and radius from Teff, log g, [Fe/H] (Torres et al. 2010) |
| `src/core/config.js` | Priors and fit set-up to and from JSON or YAML |
| `tools/build_ld_table.py` | Builds the PHOENIX limb darkening table with LDTK (run it yourself; untested) |
| `src/core/fitRunner.js`, `src/worker/fit.worker.js` | Runs a fit in a Web Worker, with a main-thread fallback |
| `src/core/data.js` | Reads light curves (delimited text, AAVSO reports, EXOTIC outputs, magnitudes, MJD/BTJD) and simulates observations |
| `src/viz/scene.js`, `shaders.js` | three.js scene and GLSL |
| `src/viz/fallback2d.js` | Canvas schematic used when three.js or WebGL is unavailable |
| `src/ui/` | Light curve plot, corner plot, figure/table export (PNG, PDF, LaTeX, JSON), movie recording |
| `test/` | Kernel, parser and sampler tests; headless-browser driver; shader compile check |

`src/core` has no DOM or three.js dependency, so it can be reused from Node or another front end.

## The transit model

Conventions follow pylightcurve: sky plane X, Y in stellar radii, +Z toward the observer, and
mid-transit defined as inferior conjunction (omega + nu = 90 deg). Limb darkening is the Claret
four-coefficient law `I = 1 - sum a_n (1 - mu^(n/2))`; linear, quadratic, Kipping (q1, q2) and
square-root laws are mapped onto it exactly.

**Flux kernel.** pylightcurve integrates `I(r) r 2 acos(...)` radially with fixed-order
Gauss-Legendre. That integrand has square-root singularities at both ends. Here the area integral
is converted to a line integral around the occulted region (Green's theorem): with
`F(r) = int_0^r I r dr` in closed form, `blocked = oint F(r)/r^2 (x dy - y dx)`. Along the planet's
limb the integrand is smooth and periodic, so 12 midpoint nodes are enough when the planet is fully
on the disc; arcs that end on the stellar limb use 20 Gauss-Legendre nodes after a `phi -> u^2`
substitution that removes the remaining branch point. There is no `acos` in the inner loop.

Measured against scipy adaptive quadrature over 680 geometries (Rp/R* from 0.01 to 1.2, every
contact configuration, five profiles): maximum absolute error **2.2e-12** on that grid (the solar quadratic profile; the other four are under 6e-13). Over the wider grid of the Validation page (41 light curves and the kernel's branch points, against a 30-digit reference) the worst error is 3.1e-11 in a light curve and 1.4e-10 within 1e-13 of second contact. A 30-node Gauss-Legendre
rule on the radial form, written to mimic pylightcurve's approach, reaches **1e-5** on the same
set (worst at grazing geometries). pylightcurve itself was not installed where this was developed,
so that comparison is against a re-implementation of its method, not the package.

**Kepler solver.** Danby starter with a quartic update, iterated to machine precision
(residual 4e-16 for e up to 0.999). pylightcurve starts plain Newton at E = M and stops at 1e-7.

**Speed.** About 50 microseconds per likelihood for 400 points on a circular orbit, 150 for an
eccentric orbit with the four-coefficient law (one core, Node 22). The eccentric case is dominated
by trigonometric calls in the Kepler solve, which are already native code, so a WebAssembly kernel
would gain little; none is included. The kernel is isolated in `blockedFraction` if you want to try.

## Things found while reading EXOTIC

These are in the uploaded archive, not in this port.

1. `exotic/api/gael_ld.py`, `ldx`: `gamma4` is tied to `1 - gamma1 - gamma2 - gamma3`. That forces
   the intensity at the limb to exactly zero. In `quadratic` mode `gamma1` and `gamma3` are fixed at
   zero, so the tie leaves one free coefficient (`u2 = 1 - u1`). In `linear` mode the only
   coefficient the model reads (`gamma1`) is fixed at zero. Worth confirming against lmfit's
   handling of `expr`, but as written the quadratic and linear fits look over-constrained.
2. `exotic/api/multi_fitter.py`, `phasecurve`: reads `u1..u4` where every other function uses
   `u0..u3`, and passes four Claret coefficients with `method='quad'`.
3. `exotic/api/elca.py`: `bic = k ln(n) - 2 ln(chi2)`. For Gaussian errors it is `chi2 + k ln(n)`.
4. `loglike_airmass` sets the baseline to `median(data / model)`. The exact conditional maximum is
   the weighted least-squares amplitude, which is what `buildProblem` uses.
5. The likelihood omits the `ln(sigma)` term. Harmless with fixed errors, but it is needed for a
   correctly normalised evidence; it is included here.

A bug of my own, fixed in this version: `intensity()` in `limbdark.js` and the star shader used
exponents n/4 instead of n/2 for the Claret terms. The flux kernel was always correct (it is the
part checked against scipy), but the profile plot, the "physical profile" badge and the star's
shading were wrong. `test/kernel.test.mjs` now checks that `intensity()` integrates to the kernel's
normalisation.

Found later, while reproducing the examples (none fixed there):

4. `exotic/api/rv_fitter.py`: the likelihood is `-0.5 * sum over datasets of mean(chi2_i) / n_datasets`, a
   reduced χ² averaged over instruments, not χ². Posterior widths from it do not scale with the data.
5. `exotic/api/joint_fitter.py`: the light-curve χ² is multiplied by 2, and the timing term divides by
   `sigma + noise` rather than their quadrature sum.
6. `rv_fitter.py`, `joint_fitter.py`, `multi_fitter.py`: the stellar reflex velocity uses `mu = Mp / M*` with the
   semi-major axis from the total mass; the two-body factor is `Mp / (M* + Mp)`.
7. `examples/multi_planet/make_fake_data.py`: `cadence = 120.0 / (60 * 24)` is 120 minutes, described as 120 s.
8. `examples/single_transit/transit_fit_example.py`: the error bars (about 6e-4) are not scaled by `a1 = 50`, so
   they are 20 times smaller than the injected scatter. `examples/multiple_transit/multi_fit_example.py` passes
   `ferr = flux**0.5`, four times the injected scatter.
9. pylightcurve `eclipse_duration` returns 1.5e-12 d for HD 80606 b (its root finder fails at e = 0.93), so the
   published E14 = 0.0717 d did not come from that routine as it stands; the 0.0834 d here is still unexplained.

## Geometry and the Earth view

`test/physics.test.mjs` draws 400 random orbits (circular and eccentric, 85 grazing, 58
non-transiting) and checks at 160,000 times that the model flux drops below 1 exactly when the
planet's disc overlaps the star's with the planet in front. No mismatches. The "From Earth" view
used to be a perspective camera a few orbital radii away, which magnifies and displaces a planet
that sits nearer the camera than the star; it is now orthographic and at true scale, so it shows
the same projection the model integrates.

## System table (Table 7 of Pearson et al. 2022)

`deriveSystem` reproduces that table's rows from the fitted parameters and the stellar inputs
(the contaminated/corrected depth rows are left out). Fed the paper's own values, with the
radius ratio set to the square root of its corrected depth, it returns Rp = 1.031 R_Jup (paper
1.032), a = 0.4606 au (0.4603), K = 467.9 m/s (469.2), T_peri and E_mid within 0.001 d, and
T14 = 0.4985 d (0.4990). The eclipse duration does not match: 0.0834 d here against 0.0717 d in
the paper. Durations here are found by bisection on the projected separation; the paper does not
say how E14 was computed. The bundled TESS light curve is diluted by HD 80607 and the stored example is
fitted without a correction, so it returns a radius about 30% too small; the optional dilution `dil` (below,
"Light-curve jitter and dilution") corrects it once the two stars' flux ratio in the TESS band is set.

## Stellar mass and radius

If only Teff, log g and [Fe/H] are known, `estimateMassRadius` (`src/core/stellar.js`) uses the
Torres, Andersen & Gimenez (2010) eclipsing-binary calibration: scatter 6.4% in mass and 3.2% in
radius, calibrated above 0.6 Msun, flagged as extrapolated below. It returns 1.05 Msun, 1.02 Rsun
for solar inputs, the known offset of that relation.

## Limb darkening from stellar parameters

Two sources, picked automatically:

1. **Model-atmosphere table** (bundled, `src/data/ld_table.js`, 252 kB). `tools/build_ld_table.py` integrates the
   PHOENIX-ACES specific intensities (Husser et al. 2013, fetched through LDTK's file list and cache) over 37
   bands on every model from 2300 to 8000 K, log g 4.0/4.5/5.0 (5.5 below 4000 K) and [Fe/H] −0.5/0/+0.5, and fits
   the four-parameter law; the other laws are fitted to that profile. Measured response curves are used for TESS,
   Kepler, CHEOPS, Johnson UBV, Cousins RI, Sloan ugriz and JHK; EXOTIC's other filters and five JWST modes
   (NIRISS SOSS, NIRSpec PRISM and G395H, NIRCam F322W2 and F444W) are boxcars. Coefficients that would give a
   negative or limb-brightened disc are refitted under constraints, because the likelihood rejects such profiles.
   The app interpolates to the star and clamps, with a flag, outside the grid.
2. **Grey atmosphere** (fallback: a custom wavelength range, a band the table lacks, or no table). Emergent
   intensity of a grey atmosphere, band-averaged, with the law fitted by least squares. Depends on Teff and
   wavelength only; 0.012 rms from ExoTETHyS for HD 80606 in the TESS band.

Checks (`test/limbdark.test.mjs`, 509 reference profiles from `test/make_ld_reference.py`, which calls ExoTETHyS
through pylightcurve):

| Check | Result |
| --- | --- |
| HD 80606, TESS, against the coefficients EXOTIC's examples use | I(mu) rms 5.6e-5 over mu 0.05 to 1; transit depth 4.7e-5 relative; 0.56 ppm in flux |
| Four-parameter law against ExoTETHyS/PHOENIX, 16 bands, F to M dwarfs, [Fe/H] = 0 | worst I(mu) rms 0.0003 to 0.0009 by spectral type; depth within 9e-4; flux within 13 ppm for Rp/R★ = 0.1 |
| Quadratic law, same comparison | worst rms 0.0005 (F, G), 0.0013 (K), 0.0029 (M) |
| Against ExoTETHyS/ATLAS, Teff ≥ 3500 K (different atmosphere physics) | mean 0.0125 rms, worst 0.033: this model-to-model spread dominates everything above |

Caveats. The PHOENIX comparison tests the processing, grid and interpolation, not the physics: ExoTETHyS starts
from the same files. Those EXOTIC coefficients for HD 80606 are for solar metallicity (pylightcurve's PHOENIX set
is solar only); at the star's [Fe/H] = 0.35 the table differs from them by 0.0043 rms, 41 ppm in a transit. The
[Fe/H] response is only checked to order of magnitude, and the boxcar and JWST bands have no external reference.
Below mu = 0.1 the models have few points and both codes extrapolate. Stars off the grid are clamped: 0.0024 rms
at log g 3.7, 0.05 rms at 9600 K. The table makes the main bundle 508 kB, just over Vite's warning size.

A **custom wavelength range** is served by a second table (`src/data/ld_spectral.js`, 266 kB, fetched on first
use; built by `tools/build_ld_spectral.py`): the same PHOENIX models in 357 bins from 200 to 5500 nm, stored as
a mean plus 40 principal components, combined over the range with photon weighting (`src/core/ldspec.js`). It
agrees with direct integration of the models to about 0.001 in I(mu), 0.009 at worst (coolest M dwarfs, channels
a few nm wide), at most 0.72% of a transit depth (`test/ldspec.test.mjs`); the grey estimate it replaces was off by
0.036 in the median and 0.30 at worst on the same channels. Beyond 5.5 micron (MIRI) other model grids would be
needed, and below 300 nm real M and K dwarfs emit chromospherically, which the models do not.

**Limb darkening in a fit.** Either sample the coefficients, or "follow the star": sample Teff
(and [Fe/H] when a table is loaded) with priors at their measured uncertainties and compute the
coefficients from each sample (`makeLDTie`, tabulated once per fit on a grid that includes every model node inside the prior and
interpolated inside the likelihood: about 20 ns per call, no allocation). The coefficients then stay on the one-dimensional (or two-dimensional) family a star
can produce. With the grey model the spread reflects the Teff uncertainty only; with the table it follows Teff and [Fe/H].

## Habitable zone

Kopparapu et al. (2013, 2014) effective-flux limits; in units of the stellar radius the distance
depends only on Teff. The displayed band is 1 inside the conservative limits (runaway and maximum
greenhouse), 0.4 between those and the optimistic ones (recent Venus, early Mars), averaged over
the Teff uncertainty and an albedo range. The albedo scaling, sqrt((1-A)/0.7), is a heuristic of
this app, not part of the published limits.

## The sampler

`MiniNest` follows UltraNest's strategy: live points are whitened, the constrained prior is bounded by the
union of balls around the live points (MLFriends) intersected with a wrapping ellipsoid, and new points are
drawn uniformly from that region inside the unit cube. The run stops when the live points can hold less than a
set fraction of the evidence. Since the stress tests of November 2026 it also has:

- whitening about each cluster of live points, so separated islands (period aliases) do not inflate the region;
- an ellipsoid re-fitted in each bootstrap round, which removes an upward bias of ln Z that grew with dimension
  (+0.4 at 15 parameters with the fixed shape UltraNest also uses);
- a slice sampler with directions from the live points and exact detailed balance, entered when region sampling
  costs more than three slice points and left again when it is cheap;
- an insertion-order test after every rebuild, with a restart in slice mode when the region fails it;
- a budget: `maxCalls` (default one million, "Stop after" on the Fit tab) and `maxSeconds`. A stopped run
  returns what it has with `converged: false`. Stopped late it is a usable posterior; stopped early it has an
  effective sample size near 1 and its intervals mean nothing, which the Results tab then says instead of
  showing them as a result;
- warnings in plain words (`res.warnings`): parameters correlated above 0.95 with advice, a posterior against
  a prior edge, separate peaks with their weights, low efficiency, low effective sample size.

a/R★ is never sampled. With the inclination free the two trade off through the impact parameter (a fit with
both free needs 47,000 calls and gives σ(i) = 0.84°, against 11,600 calls and 0.076° with a/R★ fixed). It is
held at its System value, or follows from M★, R★ and P when "a/R★ from Kepler's law" is on.

Stress suite (`node test/stress.test.mjs`, about 30 s; `npm run test:stress` for all 47 problems, about 5 min),
400 live points, against truth from analysis or quadrature and against UltraNest 4.6.3 on the same likelihoods:

| Problem | Before | Now | UltraNest |
| --- | --- | --- | --- |
| HD 80606 b joint fit, period prior 111 to 112 d | 1M calls, 521 s, not converged | 183k calls, 72 s (34 s in the browser) | 190k calls |
| Three planets, 17 free parameters | 1M, not converged | 953k, converged | 1M, not converged |
| Period aliases | 343k, mode weights wrong, no warning | 58k, weights right | 1M, not converged |
| Correlated Gaussian, 15 parameters, ρ = 0.99 | ln Z +1.36 ± 0.37, no warning | −0.02 ± 0.37 | +0.40 ± 0.57 |
| Neal's funnel, 4 parameters | ln Z −1.16 ± 0.14, no warning | −0.28 ± 0.17, restarted with a warning | −0.30 ± 0.32 |

Still weak: 20 parameters at ρ = 0.999 stops at the budget (flagged); funnels are sometimes 0.5 to 0.9 low
without a warning; in slice mode the scatter of ln Z exceeds its quoted error (rms pull up to 1.9); a mode much
narrower than another can be lost. Calls rose 15 to 50% up to 10 parameters for the unbiased ellipsoid.
Reparameterisations measured but not built: √e cos ω and √e sin ω (20 to 25% fewer calls), a log-uniform
jitter prior (30% fewer). Sampling the impact parameter instead of the inclination does not save calls here.

Not included: UltraNest's reactive tree (variable live points), a metric per mode, warm start, resume from disk.

### Evidence

The evidence is a normalised marginal likelihood: the Gaussian `ln(sigma)` terms are included, the
priors are proper, and the baseline normalisation a1 is integrated out analytically over a
U(0, 2) prior rather than fixed at its best value. Its error is the spread obtained by re-drawing
every volume-shrinkage factor from Beta(n, 1) 200 times.

`test/evidence.test.mjs` compares ln Z with midpoint quadrature of likelihood x prior on transit
likelihoods with 1, 2 and 3 free parameters, six seeds each:

| free | quadrature | sampler mean | run scatter | reported error |
| --- | --- | --- | --- | --- |
| rprs | 1646.019 | 1645.960 | 0.07 | 0.11 |
| rprs, tmid | 1641.594 | 1641.640 | 0.12 | 0.14 |
| rprs, tmid, inc | 1640.001 | 1639.956 | 0.12 | 0.16 |

Other checks: correlated Gaussians in 2, 5 and 8 dimensions land 1.2, 0.4 and 0.8 reported sigma from the
analytic value (`test/nested.test.mjs`, one seed); a 3-D Gaussian over 60 seeds with 200 live points averages +0.07 +- 0.03. A target
whose plateau covers 97% of the prior sits about 0.2 low. Over 16 simulated transits the parameter
pulls have mean within 0.3 of zero and scatter 0.8 to 1.1.

Comparing models: only on the same data with the same error bars (the Results tab enforces this),
only for converged runs, and remember ln Z depends on the prior widths you chose.

## Transit timing and ephemerides

The Timing tab keeps a list of mid-transit times (added from a fit, pasted, or read from a file), fits

```
linear      T(E) = T0 + P E
quadratic   T(E) = T0 + P E + (1/2)(dP/dE) E^2        dP/dt = (dP/dE) / P
```

by weighted least squares (`src/core/ephemeris.js`), draws the O − C diagram against the linear ephemeris with the
selected model's 1σ prediction band, compares the two models by BIC, lists the next five transits with propagated
uncertainty, and can push the fitted period and nearest mid-transit time back into the System tab. Uncertainties
come from the error bars as given; they are not rescaled by χ², and the tab says so when χ²/dof is above 2.
When the list has no epoch column, orbits are counted from the first time with the System period, and the tab
warns when a time falls more than 0.2 of a period from a whole orbit.

Checks (`test/ephemeris.test.mjs`, reference built by `test/make_ephemeris_reference.py`):

| Check | Result |
| --- | --- |
| Coefficients vs the normal equations solved in exact rational arithmetic, 4 cases, both models | within 1.8e-6 σ; the floor is T0 held as a float64 Julian date (5e-10 d) |
| Covariance, and predicted-time uncertainty 500 epochs past the data, vs the same | 5e-16 and 3e-16 relative |
| numpy.polyfit vs the exact answer (printed by the reference script) | agrees, except its covariance is off by 7.6e-6 for epochs 4000 to 4060 in the quadratic fit, so the exact solve is the reference |
| Noise-free recovery at Julian-date magnitudes | P to 5e-15 d, dP/dE to 1e-16 |
| Coverage over 4000 noise realisations | pull rms 0.985 (P), 0.984 (dP/dE); mean reduced χ² 1.004 |
| dP/dE to dP/dt on WASP-12 b (TASTE V, arXiv:2402.12120) | -30.74 ± 2.69 and -31.29 ± 1.21 ms/yr here vs -30.72 ± 2.67 and -31.27 ± 1.23 published; the published dP/dE has four digits |

Not done: a comparison with EXOTIC's `ephemeris.py`, and the browser tab in the Playwright drivers (checked by
hand in Chrome at desktop and phone widths, including the PNG, PDF, CSV and JSON exports). Pasted times are taken as
given: there is no conversion between time systems there (the published times below are converted when the copy is
built), and the calendar column for upcoming transits is the listed time read as UTC.

### Published mid-transit times

`public/timing/` (`tools/timing/build_timing.mjs`, `src/core/timesources.js`; built 2026-12-07) holds 286,716
mid-transit times of 4,903 catalogue planets. Counted once per transit, 262,442 transits have an individual time:
7,955 from TESS, 250,735 from Kepler and 3,752 from the literature (ground and other telescopes); 9,674 papers'
reference epochs fall on transits with no other time and are counted apart, since they are fits rather than single
measurements (`test/timing.test.mjs`, 18 checks). TESS times are counted apart because our own TESS reductions
(`esl-tess`, next section) replace the catalogues' on every transit they measure; so far for four planets, which brought
the TESS count from 7,723 to 7,955:

| Catalogue | Times read | On catalogue planets | Note |
|---|---|---|---|
| ESL TESS survey (`esl-tess`, ours) | 427 | 427 on 4 | ranked first; 2 transits the pipeline marked bad are left out, so a catalogue's time of them would still count |
| Ivshina & Winn 2022 (J/ApJS/259/62) | 8,667 | 8,667 on 382 | TESS (4,915) and the literature times they compiled, with bibcodes |
| Wang et al. 2024 (J/ApJS/270/14) | 7,069 | 7,069 on 326 | TESS only: their times match Ivshina & Winn's TESS times of the same transits (median 0.46 min), so those count once |
| Holczer et al. 2016 (J/ApJS/225/9) | 295,156 | 250,735 on 1,906 | Kepler; the 693 KOIs left are candidates and false positives (no planet name in the archive's `keplernames`) |
| NASA archive `ps`, `pl_tranmid` | 19,953 | 19,818 on 4,873 | one reference epoch per paper; 10,660 copies of an earlier paper's value dropped; an epoch on a transit that already has a time (any data: 464 sat on a TESS transit) is not counted |

- *Time systems*: HJD_TDB to BJD_TDB against astropy 6.0.1 within 0.019 s at four positions and dates
  (`test/make_timing_reference.py`); BJD_UTC gains TDB − UTC; "BJD", "JD" and no stated scale are kept as given and
  flagged on every row (25,816 of the archive's rows say only "BJD": most are the Kepler pipeline's, which is TDB).
- *WASP-12 b* from its 228 unique per-transit times (2008–2023, the TESS ones ours): dP/dt = −31.13 ± 0.82 ms/yr,
  χ²/dof 1.12, against Wang et al. 2024's −30.19 ± 0.92 (0.8σ). With the catalogues' TESS times instead (189 times,
  2008–2021) it was −28.64 ± 0.98, χ²/dof 1.06 (1.2σ). Adding the archive's 9 per-paper reference epochs of transits no catalogue times gives
  −28.37 with χ²/dof 2.62 (−26.14 and 2.73 with the catalogues' TESS times): those epochs are fits to several transits and are left out by default (the Timing tab, the MCP tool and
  Python have a switch). The example `decay-archive` and `python/examples/09_wasp12_decay.py` reproduce it.
- *Kepler against TESS* (no data shared): a linear ephemeris from Holczer's Kepler times carried about 11 years
  forward predicts TrES-2 b's TESS transits (104, ours, 2019–2024) within 0.14 ± 0.09 min (1.6σ; 0.07 ± 0.08 with the
  catalogues' 47). HAT-P-7 b's TESS transits (110, ours) come 4.27 ± 0.14 min late, where Wang et al. 2024's period
  change (+18.3 ± 4.1 ms/yr) predicts 3.25 ± 0.72 min (1.4σ); the catalogues' 66 times of 2019–2022 gave 3.69 ± 0.13
  against 2.89 (1.2σ). The prediction is 1/2 (dP/dt) T²/P averaged over the TESS times with their weights: taken at the
  middle of the TESS span, as before 2026-12-07, it is 10% low once the times spread over five years.
  HAT-P-11 b's come −0.73 ± 0.19 min early (3.8σ): not explained here (Holczer's errors may be small, or the
  period changes; Wang et al. list it as constant).
- Not checked: literature times that are themselves reanalyses of Kepler or TESS photometry are tagged by their paper,
  not by the mission, so one of them and the mission's own time of the same transit both count (9 of Ivshina & Winn's
  literature times sit within 30 min of a TESS time; some are simultaneous ground observations, which should count); exoplanet.eu's
  planets matched by their other names (TrES-2 Ab = TrES-2 b) only where a name or a name without the star's letter is
  the archive's. ExoClock and Exoplanet Watch are not included yet; when they are, only their ground-based
  (amateur) times, never their TESS reductions (docs/ARCHIVE.md).

### Names across the tools

Every planet the archive tally lists (`archive_holdings`, the Search page) must be one the next tool accepts. Two
sweeps check this offline (issue #38 and its audit, 2026-12-07):

- `tools/audit/name_sweep.mjs` (7 s; `test/namesweep.test.mjs`) runs the 8,892 tallied planets through the name
  look-ups. 6,500 resolve in the NASA snapshot and 2,392 only in the Exoplanet Encyclopaedia's, which gives each a
  position and a session. All 3,219 with individual times reach their times with a period. 1,350 have a TESS survey
  product, all present in the products index (19 under a TOI name, e.g. HD 31221 b as TOI-4597.01). 4,862 hosts were
  checked for known transits: 6 transiting planets have no mid-transit time in the snapshot (circumbinary, SWEEPS), so
  they have no ephemeris to mask. That is noted, not counted as a fault.
- `mcp/sweep.mjs` (91 s; one planet in 25 in `mcp/test.mjs`) calls the MCP tools themselves on every planet:
  - `lookup_planet` on all 6,470 catalogue planets;
  - `archive_holdings` on all 8,892 tallied planets;
  - `find_transit_times` with `load` on all 8,722 timed planets;
  - `fit_ephemeris` on one in ten.

  A result with an error, or with NaN, Infinity or undefined in it, counts as a problem.

What they found, now fixed:

- The tally counted 13 Encyclopaedia entries twice: entries named as a NASA host ("Kepler-1751", "Luhman 16 A") and
  "X b" written for the archive's "X B b" (TOI-7394 b). With the 55 Cnc Ab kind found earlier, the count went from
  9,992 to 8,892.
- `lookup_planet` failed on 8 directly imaged planets whose rows name no stellar reference (G 196-3 b, CI Tau c):
  `systemFromRows` now returns a star with whatever values the planet's solution carries.
- `find_transit_times` with `load` failed on the 1,706 planets whose only times are papers' reference epochs: it now
  says so and points to `include_papers`. The Timing tab gave "0 published times" and emptied the list; it now
  explains, and leaves the list as it was.
- Where all the times are of one transit (K2-170 c: two papers' epochs of the same transit), `fitEphemeris` says that
  instead of "are they all the same?".
- A planet only the Encyclopaedia lists could not be opened. The page (URL, start page), `lookup_planet` and
  `esl.lookup` now take it from the Encyclopaedia's snapshot (`encyclopaediaRows` in `src/core/catalog.js`: its
  values in the archive's columns, then the same `systemFromRows`) and say so.
  - Check against hand values: HD 31221 b has Rp/R★ = 1.32 R_J / 1.55 R☉ = 0.087514 and a/R★ =
    0.0618 au / 1.55 R☉ = 8.5735, both reproduced.
  - Every timed, confirmed planet outside the NASA snapshot (29 with more than three transits) is in the
    Encyclopaedia. Only TOI candidates still get an empty session with the timing catalogue's period.

Browser check: `test/catalog_names_check.py` (desktop and phone; 20 checks).

### Our own TESS times (ESL TESS survey)

`tools/tess/tess_times.mjs` measures every TESS transit of a planet itself (`src/core/tesstimes.js`; checks in
`test/tesstimes.test.mjs`, 29). Per host: MAST's light curves, one per sector (SPOC 2 min, else 20 s, else TESS-SPOC,
else QLP); the photometry page's preparation (`prepareParts`: lightkurve's default quality mask, the post-gap trim, a
4σ clip with transits protected, a biweight of 3 T14 with every planet's transits masked); windows of ±3 T14; one
transit shape fitted to all windows (each window's normalisation and slope integrated out, quadratic limb darkening
with a Gaussian prior of 0.1 about the bundled PHOENIX TESS-band values); then each mid-time as the mean and standard
deviation of its own marginal posterior on a grid (shape fixed), with the window's errors scaled to χ²ᵣ = 1 and the
result widened by the time-averaging β of its residuals; the shape refitted once with the windows moved by a quadratic
ephemeris through the times. Times are the files' TIME + BJDREF, BJD_TDB (TIMESYS and TIMEREF checked on every file).

- *Injected transits* (WASP-12 b's shape, 2-min cadence, 2,500 ppm per point, a 1-min sinusoidal TTV and a slope per
  window): over 180 transits the pulls (measured − true) / σ have mean −0.06 and standard deviation 1.00; the shape
  comes back within 1% in Rp/R★ and 3% in a/R★. With red noise (AR(1), φ = 0.9) the median β is 1.7 and the pulls
  keep a standard deviation of 1.2, against 2.1 with the white-noise errors alone. A partial transit is flagged and
  kept; a window with no transit and a time moved by 20 minutes are marked bad.
- Two corrections came out of these checks: moving each window by its own measured time before refitting the shape
  aligned the noise and biased a/R★ high by 3% (now a quadratic ephemeris), and Nelder–Mead needs six restarts to
  settle the shape. The outlier clip uses a robust (median) scale; with χ²/dof a 20-minute outlier hid itself.
- *WASP-12 b* (6 SPOC sectors, 121 transits, none rejected, median error 0.73 min): every one of Ivshina & Winn 2022's
  40 TESS transits matched, ours − theirs +0.013 ± 0.020 min, median |Δ| 0.08 min, their errors 0.71 min against our
  0.73; Wang et al. 2024's 81: −0.067 ± 0.055 min, median |Δ| 0.35 min (Ivshina & Winn and Wang agree at 0.46 min),
  their errors 0.36 min, half of ours and of Ivshina & Winn's for the same transits. 40 transits (sectors 71 and 72)
  are in neither catalogue. dP/dt with our times in place of the catalogues': −31.13 ± 0.82 ms/yr (above).
- *TrES-2 b* (10 SPOC sectors and sector 14 from TESS-SPOC's 30-min light curve, 104 of 106 transits): Ivshina &
  Winn's 28 matched, +(−0.012 ± 0.022) min, median |Δ| 0.10 min, the same errors (0.72 min). The two left out are
  partial transits at gaps (low signal). The FFI sector's 11 times have pulls of standard deviation 0.96 about the
  ephemeris (median error 0.98 min against 0.66 to 0.76 for 2-min sectors).
- *HAT-P-7 b* (10 SPOC sectors, 110 transits): Wang et al.'s 66 matched, ours − theirs −0.17 ± 0.10 min, median |Δ|
  0.56 min; our median error 0.96 min, theirs 0.48 (again half). Ivshina & Winn have no TESS times of it.
- *TOI-519 b* (Tmag 14.4, an M dwarf; 5 SPOC sectors, 92 transits, median error 0.97 min): no catalogue has
  per-transit TESS times of it; the one paper epoch on one of its transits differs from ours by 0.12 min.
- *Errors on real data*: a straight-line ephemeris through each planet's own good times has χ²/dof 1.03 (WASP-12 b),
  0.89 (HAT-P-7 b), 1.21 (TrES-2 b; one sector, 40, has a pull scatter of 1.9) and 0.66 (TOI-519 b: errors are only
  ever scaled up, so a faint star's pipeline errors that are too large stay so). Median β is 1.00 for all four.
- *The first batch failures* (7 of the first 38 hosts of `--all`; each has a check in `test/tesstimes.test.mjs`, and
  the hosts were measured again from MAST):
  Gaia-1 b and Gaia-2 b have no a/R★ or Rp/R★ in the archive: now filled from Kepler's law with the star's mass and
  radius and from the depth (`fillGeometry`; checked against the Earth's 215.0 and by inverting `durationT14`), 21 of
  22 and 27 of 27 times good, median errors 1.85 and 0.59 min. 55 Cnc's QLP sector 45 has no flux: that light curve
  is left out with its reason and the host's five others measured (127 of 129 good). CoRoT-10 b's 2007 ephemeris is
  221 min off in TESS's years (the catalogue's own error carried forward is ±128 min): the offset is found by a box
  scan of the unmasked flattened flux (`ephemerisOffset`) and the windows moved; our time of the 2024 transit equals
  the TESS-epoch time in the NASA archive to 0.3 min (error 6.0 min). CoRoT-3 b (a box 212 min off at 3.4σ once the
  box's own scatter at control phases is used, where the catalogue claims ±10 min) is not moved and has no good time.
  AU Mic: its spots made a box of white-noise SNR 66 at −386 min for AU Mic c, which the control-phase scale (31) and
  the per-transit test reject; the fine grid of `fitMidTime` now widens with errors scaled up by χ²ᵣ (all of AU Mic b's
  times were at the grid's edge), and 5 of AU Mic b's 7 times are good, but its limb darkening (1.63, −0.83) shows the
  spots are fitted, not modelled: AU Mic's times are not to be trusted yet. The "sector 1751" TESS-SPOC files are
  real (SECTOR = 1751 in the header, January 2026); of light curves covering the same days only the better-ranked
  one is now kept (none overlapped in these hosts). Not checked against a reference: GJ 9827 (15 of 47, 0 of 15 and 3 of
  10 good; the planets are small, so most transits are below the signal cut).
- *Every host* (`--every`, 2026-12-07; 4,453 planets with a product, 154,682 transits measured): 37,236 good times on
  1,343 planets; the rest are low-signal transits of small planets (1,630 Kepler planets have no single transit
  above the cut), none failed. Against the catalogues over every transit both hold (`tools/tess/compare_times.mjs`,
  checked in `test/timing.test.mjs`): Ivshina & Winn 2022, 4,764 transits on 267 planets, ours − theirs 0.003 ±
  0.013 min, median |Δ| 0.17 min, 1 beyond 5σ, errors 1.04 against 0.98 min; Wang et al. 2024, 6,902 transits on
  316 planets, −0.024 ± 0.009 min, median |Δ| 0.50 min, 3 beyond 5σ, errors 1.01 against 0.55 min. Four planets sit
  off as a whole (mean pull × √n > 5): HAT-P-2 b and XO-3 b against both catalogues (both eccentric, e = 0.52 and 0.28;
  not yet explained), KELT-9 b and WASP-186 b against Wang only.
- *Quality control* (`tools/tess/vet_products.mjs`, 2026-12-07; checks in `test/tessproducts.test.mjs`, 11 and
  `test/tesstimes.test.mjs`): a time is now also marked bad when its transit is detected under 3σ, √Δχ² against a flat
  line with the window's errors scaled as the time's are (by √χ²ᵣ when over one, and by β). 732 times that had passed
  the earlier cuts were marked (671 of them of TOIs); the comparisons with Ivshina & Winn and Wang et al. above are
  unchanged (every compared transit is far above 3σ).
- *Odd/even test of each product* (`productOddEven`): each good window's depth as a factor of the fitted shape and its
  O − C, by linear least squares with errors scaled by √max(1, χ²ᵣ) and β; odd and even epochs averaged with their
  errors scaled by the excess scatter between windows (sector-to-sector dilution and spots: without it 2.3% of confirmed
  planets were flagged); at least two windows of each parity. Simulated: even eclipses 10% shallower flagged at 21.5σ,
  odd ones 6 min late at 65.7σ; 60 planets rms 1.02 (depths) and 0.91 (times), none flagged. On the survey: 4,221
  planets tested, 56 flagged (35 by depth, 25 by time): 4 of 1,061 confirmed planets (0.4%) and 52 of 3,160 TOIs
  (1.6%). Against ExoFOP's comments on the TOIs: of the 52 flagged, 26.9% have a comment naming a binary and 15.4% one
  naming an odd/even difference, and 32.7% are TFOP's "APC" (ambiguous planet candidate), against 6.7%, 2.5% and 8.8%
  of the TOIs not flagged. The flag is shown on the Timing tab, by the MCP tools `find_transit_times` and
  `tess_windows`, and in Python (`TransitTimes.odd_even`, `TessProduct.odd_even()`). Not checked: which of the four
  confirmed planets flagged are spot-crossing or blending artefacts rather than real differences.
- *Transits far from their ephemeris* (2026-12-10; four checks in `test/tesstimes.test.mjs`). The mid-time grid
  reaches the smaller of 0.3 T14 and one hour from the prediction, so a planet whose timing variations are larger
  had every transit flagged "posterior at the grid edge" (HD 28109 c: 700 ppm transits, 1 of 22 times kept).
  `fitMidTime` now, when the first grid ends at its edge, scans the whole window (to 0.6 T14 from its ends) and
  takes a transit found there only when it is at least Δχ² 30 better than a straight line and its own fine grid is
  not at an edge again; such a time is marked `wide` in the product. Simulated: transits put 2 to 5 h from the
  ephemeris are found with pulls −1.65 to 0.72 (without the scan all six sit at the grid's edge); windows of noise
  alone are not taken (largest Δχ² 4.8); a planet wandering ±3 h keeps 38 of 40 times, the pulls'
  scatter 0.36. On data, in a trial folder (`ESL_TESS_DIR`, so the survey's products are untouched): HD 28109 c
  keeps 20 of 22 times (median error 5.75 min, O − C from −195 to +140 min) with Rp/R★ 0.0298 (catalogue 0.0263);
  TOI-411 b, which needs no scan, comes out identical to the stored product (largest time difference 0.000 s; this
  was also the first full run of `tess_times.mjs` on MAST's files since its listing and download moved to
  `tools/tess/mast.mjs`). In the survey's products 235 planets (198 of them TOI candidates) have three or more
  clear transits (Δχ² ≥ 30, a third or more of their transits) flagged only for the grid's edge, 3,299 times in
  all: those are the ones a re-timing changes. Not done: that re-timing (it rewrites `data-src/tess`), so the
  published products and HD 28109 c's are still the earlier ones.
- *TOI-270 c* (`python/examples/10_search_and_vet.py`): its 31 unique times in the site's copy (the survey's TESS times and the
  catalogues') do not fit a linear ephemeris (χ²/dof 27.2) and the Lomb-Scargle search of the residuals finds a variation of 12.7 ±
  3.2 min (false-alarm probability 3 × 10⁻¹⁸). TOI-270 c and d are near the 2:1 resonance (super-period 1/|2/P_d −
  1/P_c| = 1,097 d), where transit-timing variations are expected; the periodogram's peak (2,403 d) is near the span
  of the times (2,632 d, a few clusters of sectors), so the period of the variation is not pinned down by them.
- Not checked: the QLP path against a reference (Gaia-1 b's sectors 6 and 33 are QLP, and its times there pass the
  ephemeris clip with the SPOC ones, but no other reduction of them was compared; QLP's own quality flags are read with lightkurve's TESS
  bitmask); planets whose transits overlap another planet's (the window is divided by the other's model, untested on
  real data); 20-s light curves (SPOC's 2-min ones are preferred, same photons); hosts with large TTVs (the shape is
  refitted on a quadratic ephemeris, so a TTV of several minutes would smear it slightly).

### The survey: our own ephemerides, stars, global fits and search

The stages of `tools/survey/` (plan and state: `docs/ARCHIVE.md`), run on the timing survey's products. What is
below was measured on 2026-12-08; what has not been run is said at the end.

**Timing stage** (`timingAnalysis`, `src/core/survey.js`; `test/survey.test.mjs`, 8 checks; reference
`test/make_survey_reference.py`, numpy and scipy). The weighted linear ephemeris, its χ² and tail probability, and
the quadratic term equal numpy's and scipy's on five products. On 600 simulated planets with noise only, 1 is
flagged; of 150 with a sinusoid of 5σ per point, 148 are flagged (137 at the right period); of 100 with a period
change, all are flagged and the rate is within 3σ. On all 9,505 products (48 s): 4,352 have no kept time, 532 too
few for an ephemeris, 4,621 have one, 3,141 a period search; 275 are flagged (252 excess scatter, 51 a changing
period, 76 a periodic term; 204 of them TOIs). Planets with published timing variations are among them (TOI-270 c,
WASP-148 b, HD 191939 c, TOI-1266 b, TOI-201 b, TOI-1408 b, TOI-2818 b; TOI-199 b and TOI-2202 b as excess
scatter). TOI-216's two planets are not: their transits wander by days, out of the timing survey's windows. A flag is a candidate: no
flagged planet has been looked at by a person or fitted dynamically. HAT-P-7 b's TESS period (2.20473877 ± 2.2e-7
d) is 2.6σ from the one fitted to Wang et al. 2024's TESS times and differs from the catalogue's Kepler-era value.

**Stars** (`tools/survey/stars.mjs`; `fitSed`; `bandOffsets`, `magnitudeCheck`). A calibration sample of 158 hosts
(150 spread over the planet hosts, and the pilot's): Gaia DR3, 2MASS, AllWISE and Tycho-2 from VizieR at the star's
position, the star picked by the archive's Gaia DR3 id.
- *Are they the star's magnitudes?* Against the NASA archive's own G, J and Ks: G differs by −0.004 mag in the
  median (scatter 0.011), J and Ks are identical. One star of 158 differs by more than 0.1 mag (WASP-20, a close
  binary: G 0.19 mag fainter than the archive's); it is marked and its SED radius is not used.
- *Are the bands on one scale?* Median residual (observed − model) per band over the sample, with WISE W3 and W4 in
  the fit: W3 +0.043 ± 0.006 mag (and +0.041 when W3 is held out of the fit and predicted), W4 −0.09 with a
  scatter of 0.23. Every other band is within 0.025 mag. The survey therefore does not fit W3 and W4. Without
  them: Tycho BT +0.005, Gaia BP −0.002, VT −0.012, G −0.001, RP +0.008, J −0.015, H +0.024, Ks −0.006, W1 −0.022,
  W2 +0.010 mag (standard errors 0.001 to 0.008); held out of a Gaia + 2MASS fit, W1 −0.022, W2 +0.013, BT +0.030,
  VT −0.011. The 0.02 mag terms in H and W1 are real at this precision and are not corrected: the fit's floor of
  0.02 mag per band covers them. The Star page and the MCP tool still fit W3 and W4 when they are given.
- *Against published values.* Radius against the archive's: +0.4% in the median, scatter 3.4% (156 stars);
  temperature +0.6%, scatter 3.0%; against Gaia's own temperatures +1.9%, scatter 3.2%. The archive's values are not
  independent of such fits; the independent check stays the interferometric one of "SED fitting" (within 2%).
- A corner of the model grid has no spectrum (hot stars at log g 5.5); a prior on log g that reached it stopped the
  fit. Such points are now outside the prior (`fitSed`).

**Global fit** (`globalFit`, `src/core/surveyfit.js`; `test/surveyfit.test.mjs`, 3 checks; reference
`test/make_surveyfit_reference.py`: batman 2.5.1 and scipy's least squares with the same priors). On 15 simulated
transits in three sectors (6,779 points), every parameter is within 0.14σ of the reference's and every uncertainty
within 6% of it (Rp/R★, i, P, T0, u1, u2, M★, R★); χ² 6773.2 against 6773.7. a/R★ is not sampled in either: it
follows from Kepler's law with M★ and R★ under their priors. 236,000 likelihood calls, 75 s. On real products
(eight planets; R★ from the survey's SED fit where there is one, M★ from the archive), against the archive's
default values:

| Planet | Rp/R★ ours | archive | i ours (°) | archive | T14 ours (h) | archive |
|---|---|---|---|---|---|---|
| WASP-12 b | 0.11719 ± 0.00040 | 0.1170 ± 0.0002 | 82.84 ± 0.44 | 81.8 ± 0.3 | 2.988 ± 0.009 | 3.001 ± 0.004 |
| HAT-P-7 b | 0.07711 ± 0.00027 | 0.075408 (Kepler band) | 83.62 ± 0.45 | 83.11 ± 0.03 | 3.939 ± 0.012 | 3.882 |
| WASP-148 b | 0.0861 ± 0.0013 | 0.0850 ± 0.0006 | 88.50 ± 0.40 | 89.3 ± 0.24 | 2.966 ± 0.035 | 3.016 ± 0.019 |
| TOI-270 c | 0.0580 ± 0.0006 | 0.056 ± 0.0017 | 89.47 ± 0.33 | 89.36 ± 0.24 | 1.651 ± 0.013 | 1.682 ± 0.019 |
| TOI-1266 b | 0.0541 ± 0.0007 | 0.0545 ± 0.0007 | 89.24 ± 0.08 | 89.13 ± 0.08 | 2.080 ± 0.023 | 2.129 ± 0.031 |
| TOI-2818 b | 0.1125 ± 0.0008 | none | 87.89 ± 0.45 | 87.73 ± 0.75 | 3.792 ± 0.019 | 3.804 ± 0.031 |
| HD 191939 c | 0.03234 ± 0.00024 | 0.03118 ± 0.00027 | 89.08 ± 0.06 | 89.1 ± 0.06 | 4.532 ± 0.022 | 4.16 ± 0.24 |
| TOI-201 b | 0.07931 ± 0.00029 | 0.0786 ± 0.0002 | 88.83 ± 0.02 | 91.18 (= 88.82) ± 0.02 | 4.796 ± 0.015 | 4.79 ± 0.02 |

All eight converged; 1.5 to 9 minutes each on six threads of a busy machine, 29 minutes for WASP-12 b (61 of its
121 windows: the fit takes every k-th window above 60,000 points). Differences that are not noise: HD 191939 c's
radius ratio is 3σ above the archive's and HAT-P-7 b's duration 1.5% longer (and its depth is in another band,
with the planet's own light in it); WASP-12's radius moves from the SED's 1.70 ± 0.06 to 1.57 ± 0.02 R☉ because
the transit's duration asks for a denser star than the archive's mass and the SED's radius give. The fit reports
the posterior; which of mass, radius or eccentricity is off is not decided by it. Windows of planets the timing
stage flagged are shifted by their measured O−C first.

Four more of the pilot's planets were fitted on 2026-12-09 (not yet compared with the archive): TOI-270 b (Rp/R★
0.0358 ± 0.0016, i 88.88°, 5 windows), TOI-270 d (0.0522 ± 0.0010, 89.49°, 16), TOI-1266 c (0.0435 ± 0.0013, 89.20°, 8)
and TOI-1408 b (79 windows; fitted again after its re-timing, 92 windows, 26,689 points). TOI-1408 b is grazing
(b = 1.03 +0.24 −0.03): Rp/R★ 0.106 +0.22 −0.02 is a lower limit, degenerate with the inclination (82.87° +0.41 −1.95),
and the page says so; a/R★ 8.33 ± 0.30, P 4.42470816 ± 0.00000082 d (the timing stage alone: 4.42470808). Before
the re-timing the same fit gave b = 1.04 +0.38 −0.03 and Rp/R★ 0.114 +0.36 −0.02. TOI-201 c (one transit, its period only a prior) is left out,
as the batch leaves out planets with fewer than three times.

**Single-transit fits and T0 at the latest transit** (`windowFits` and `t0_last` of `globalFit`, `src/core/surveyfit.js`;
`test/surveyfit.test.mjs`, 3 more checks). Each window is fitted on its own with the global fit's model and priors
(a/R★ from Kepler's law, P held at the global fit's, the mid-time free about the measured one), and the page shows the
median of these fits with their scatter beside the fit of all transits. On six of the simulated transits the median
Rp/R★ is 0.1039 (scatter 0.0005; each fit's own error ±0.0016) against 0.105 true and 0.1053 from all 15 together, the
inclination 86.48° (scatter 0.11°, one fit ±0.38°) against 86.3°. Where each fit's own error is well above the scatter
(by 2.5 or more), one transit does not constrain the parameter and the fits return their prior: the page marks such
values (†). On WASP-148 b (12 transits) that is the case for i, b, a/R★, limb darkening and density; Rp/R★ (0.0850,
scatter 0.0019, against 0.0860 ± 0.0013), the depth and T14 are measured transit by transit. T0 is now given at the
latest transit (epoch 0; earlier epochs are negative), from each sample as T0 + nP, so its error carries the covariance
of T0 and P: on the simulation 0.18 min at n = 114 (T0 at the middle ±0.11 min, P ±0.07 s). The timing stage's linear
ephemeris stays at the weighted mean epoch, where T0 and P are uncorrelated (the planner uses that), and reports T0 at
the latest transit beside it.

**Stacked fits on long cadence** (`stackedProduct` in `src/core/shallow.js`; `test/shallow.test.mjs`). Until
2026-12-18 the stacked windows of a planet too shallow to time were given a 2-minute exposure whatever the data's
cadence, and a window needed 5 points inside the transit and 20 in all. On Kepler's and K2's long cadence (29.4 min)
that did two things: about 1,800 stacked fits integrated the model over 2 minutes instead of 29.4 (the transit fitted
too sharp, so b, i and Rp/R★ are biased; their size per planet was not measured), and 301 planets with transits shorter
than about 2.5 h got no window at all ("no windows", though the fold had found them: Kepler-1281 b at SNR 16.5). The
exposure is now each window's own cadence and the point counts scale with it. Check: 29 injected transits of 1.5 h at
29.4 min give 29 windows with an exposure of 1766 s (before: none). Kepler-1281 b from its packed light curve: 416
windows, Rp/R★ 0.0173 ± 0.0008, 298 ± 29 ppm against the fold's 262 ppm. Every stacked fit on data slower than 2 min
is fitted again (below).

**Every planet of a star in one fit** (`systemFit` in `src/core/surveyfit.js`, `tools/survey/sysfit.mjs`, stage
`system` of `system.mjs`; `test/surveyfit.test.mjs` section 8, reference `test/make_systemfit_reference.py`: batman
and scipy's least squares). Each planet's windows (the other planets divided out, as the products hold them) model
that planet only (`data.segments[s].planets` of `buildProblem`); each planet has its own Rp/R★, i, P and T0, the star
one M★ and R★ under their priors and one pair of limb-darkening coefficients, so every a/R★ follows from one stellar
density. Circular orbits. Checks: with a second planet's transit put inside the first planet's window, ln L of the
masked pair equals the sum of the two single-planet ln L to 1e-9 (53,753.7797 both; 52,635.07 without the mask). Two
simulated planets (12 and 9 transits, 9,388 points): every parameter within 0.56σ of the least squares (b's
inclination +0.56σ, its posterior being cut at 90°; every other within 0.42σ), uncertainties 0.73 to 1.17 of its,
the true values within 2.2σ; 375,000 calls, 13 min on a loaded machine. Planets whose own fits ask for stellar
densities more than 3σ apart are named in the record's warnings (an eccentric orbit, a blend, or a planet of another
star). The multi-planet model functions (`aliases`, `multiepoch`, `phasemodel`, `nbodyphoto`, `viability`,
`exomoon` tests) pass unchanged with the mask in place. On real hosts each planet's Rp/R★, P and T0 are bounded at
±10σ of its own fit (T0 moved to the fit's epoch with the fit's own period and widened by the period's band over the
orbits between; checked in section 8), at most 20,000 points shared by the planets and an hour per mission: without
the bounds Kepler-9's three planets (35,000 points, 16 parameters) stopped at 30 min with one effective sample. With
them: converged in 20 min (18,000 points, 472,000 calls); ρ★ 1.44 ± 0.05 g/cm³ against 1.42 to 1.57 from the three
single fits; Rp/R★ 0.0782, 0.0758, 0.0130 against 0.0780, 0.0762, 0.0135.

**Velocities too coarse for the planet** (`tools/survey/joint.mjs`). A planet whose archive velocities cannot show its
expected amplitude (`usefulSets`: K √(N/2)/σ under 1; mostly Gaia RVS at km/s) was given no joint fit ("no useful
velocities"). Those sets are now fitted anyway, on a circular orbit with no other planet, for upper limits on K and
the mass (`limit_only` in the record): they can rule out a star or a brown dwarf, never weigh a planet. The catalogue
gives such a fit's limits and never a mass, whatever K comes out at (`test/surveycatalogue.test.mjs`). An amplitude
such sets do show is not the planet's (K2-124: 17 Gaia velocities with an rms of 73 km/s gave K 52 km/s for a planet of
0.03 MJ): the record says `detected: false` with `variation: true`, and the report and page give the limit only and
name another star or the sets' own noise.

**Joint against transit-only radius ratios.** Of the 34 joint fits of 2026-12-17, 31 give Rp/R★ within 2σ of the
planet's transit-only fit. Three do not: Kepler-37 d (−3.8σ), Kepler-409 b (−2.4σ) and Kepler-22 b (−2.1σ), each
with a free eccentricity the velocities barely hold (0.38, 0.81, 0.82), which trades against the transit's duration
and so its depth. The survey's radius ratio is the transit-only fit's; a joint fit's is not quoted where e is free
and unconstrained.

**The O − C of planets found sector by sector** (`sectorTiming` in `src/core/survey.js`). A planet too shallow to
time transit by transit whose sectors were each searched for their own period and phase (`shallow.mjs`, mode
`sectors`) now has the mid-times of the sectors above their control search put through `timingAnalysis`: a line, the
scatter about it, the period search. Its strongest O − C period is on the page and in `system.json`
(`shallow.sector_oc`). Few sectors (often under ten) make the period search weak; a period there is a candidate.

**A timing-tool crash that dropped a mission (2026-12-10 to 12-18).** In the season search of `tools/tess/tess_times.mjs`, a
star with two or more planets in one mission, one of them with no transit in the data and another with a season of
only rejected times, threw (`M.rows` of a planet not measured) and lost the whole mission; before the times stage's
exit code was checked (commit 94d96df) the host was packed without it. Found on EPIC 212587672 (TESS). Among the
packed hosts of several planets at 0.2, 28 had no TESS record while MAST lists TESS light curves for them, and two
(Kepler-42, Kepler-444) no Kepler record: all 30 are run again in full. Hosts at 0.1 are run in full anyway. A
`system.mjs` run now holds a lock per host, so two batches never pack one host at once.

**Fast stars missed in Kepler and K2.** The Kepler and K2 light curves were looked up by position within 6", with the
catalogue's (Gaia, 2016) position; the files carry positions of about 2000, so a star moving over 0.4"/yr was not
found (Kepler-42, Kepler-444: "no light curve"). The search now uses the TIC's position at epoch 2000 and, for Kepler,
the target of the star's KIC number (`ticPosition` in `tools/tess/mast.mjs`). Asking MAST for every packed host at
0.2 or 0.3 without a Kepler or K2 record (1,950 hosts, file lists only) found eight with Kepler light curves (Kepler-42,
-444, -874, -921, -1939, -1942, -1946, -1964) and none with K2; they are run again in full, and hosts at 0.1 are.

**Replacing a published host** (`compareSystems` in `src/core/surveycompare.js`; `test/surveycompare.test.mjs`).
`system.mjs --pack` writes over a packed (and published) host only when the new record loses nothing and gains
something: a planet, a better fit treatment (converged over not converged over none), a joint fit, a star, a residual
search, more transits timed (by over a tenth and two), a fit of several missions or of the whole system, or a newer
survey version. Otherwise the run goes to `_held/<host>/` with `why.json`, which is not published. A rerun of the same
version that gains nothing is not written again.

**Kepler or K2 with TESS in one search and one O − C** (2026-12-18). A host with light curves from two missions or more
gets a third residual search over all of them as one light curve (`system.mjs` stage `combined`, `residual.mjs
--mission kepler,tess --lc a,b --products a,b --survey a,b`, written to `<host>/combined/residual.json`, listed in
`system.json`'s `residual` with `combined: true`): every planet is subtracted at the times each mission measured, and
`boxSpectrum` takes the five seasons as separate seasons (incoherent sums, then each peak refined over the whole
baseline). The host's page shows that search and, for a planet timed in two missions, the O − C of `mergeProducts` (all
its times on one line, with the period search of that O − C; the fold's shifts still come from the page mission's own
O − C, `oc_own`). Kepler-186 (Kepler Q1 to Q17 with TESS, 1,152,007 points over 5,595 d, 1.6 million trial periods, null
test on): 1 h 57 min on one thread; the five planets subtracted at 663 measured times; the strongest dips left are at
SNR 8.1 or less, and none is listed: the light curve upside down gives SNR 8.5. The Kepler-only search of the same star
has the same leading dips (14.069 d SNR 7.4, 38.937 d SNR 7.2; 14.069 d is not Hill-stable beside Kepler-186 d); with
TESS added they reach 8.0 and 7.8. The noise floor is higher on the joined light curve (SNR 6.4 against 3.5), so a dip
there is read against its own floor and null test, never against the Kepler-only numbers. First batch of the queue
(2026-12-19: the 99 hosts with the most light-curve data, all Kepler with TESS): the combined search ran on all 99 and
lists 32 dips on 14 hosts, against 55 in the Kepler-only searches and 14 in the TESS-only ones. Most listed dips of all
three are at 40 to 100 d with SNR 8 to 30, flag `threshold`, which reads more like the long-period end of the search
than like planets: not looked at by hand, candidates only. Kepler-16's 41.08 d is the eclipsing binary itself. The
other hosts with two missions get the stage as the queue comes round to them.

**Every transit on the page** (2026-12-22). A system page shows, per planet, every transit of every mission as a row of one
picture (`transitMap`, `src/core/alltransits.js`; file `systems/<host>/transits.json.gz`, `tools/survey/transitmap.mjs`), the
folded light curve of each mission with a fit, and every known planet of the star in a table and on the orbit figure, those
without a fit or not known to transit from the NASA archive's values. Nothing is fitted for it but a straight baseline per
transit. Checked on synthetic windows (`test/alltransits.test.mjs`): a 10,000 ppm box within 15 ppm in every row, an injected
O − C of 40 min followed to 2 min (the spacing of the points), 600 transits of 100 ppm under 600 ppm noise averaged to the
scatter white noise gives within 10 % and to the injected depth within three errors (97.3 ± 3.2 ppm), untimed transits past
the last timed one found on its trend, and a mission without a timed transit laid on the ephemeris its windows were cut on
(before that rule 42 of 4,030 planets had rows without data, Kepler-9 b's in TESS among them; now none). Built for all 2,984 packed hosts: 677,207
transits, 29 MB. A page of the pilot shows the batch's newer result only when nothing it holds is lost (`choosePage`,
`test/surveycompare.test.mjs`): TOI-201 and TOI-1266 do; TOI-216 keeps the pilot's page, since the 0.3 run timed none of
TOI-216.02's transits where the pilot timed 12, and TOI-1408 does, since planet b's fit ended without a posterior.
**Not settled:** of 1,240 fits of version 0.3 with a duration in the archive, 17 are longer or shorter than it by a factor over
1.8, two of them counted as converged at a duration of zero (Kepler-251 e in TESS, TIC 150070085 b).

**Search** (`tools/survey/search.mjs`; `matchByTimes`). Nine stars (TOI-270, WASP-148, HD 191939, TOI-1266,
WASP-12, TOI-201, TOI-1408, TOI-2818, TOI-216; 6 to 43 sectors; 17 to 216 s each): 19 signals, every known
transiting planet and TOI among them except TOI-1408 c at its catalogue period (SNR 3.9 there). Matching by period
alone called four signals at TOI-216 unknown: they are its two planets, whose transits wander by days, folded at
neighbouring periods. A signal is now also matched when most of its weight (depth over error squared, per transit)
falls on transits the timing survey measured for a planet, or when its period is within 1% of a planet's; in the
test, two such folds are matched and 0 of 2,000 unrelated signals are. One signal is left: TOI-1408, 2.381 d, 66
ppm, SNR 7.9, 166 transits. It has not been vetted and is not a planet candidate of ours: TOI-1408 c (2.17 d) has
timing variations of hours and the hot Jupiter's depths vary, so a residue of either is the first thing to rule
out.

**Not run**: the star, global-fit and search stages on the whole list (about 1, 2 and 6 days of computing); any TOI
host through the star stage (the TOI table has no Gaia id: the star is picked within 15″ by magnitude, untested);
a 20-s product, a grazing transit and an eccentric orbit through the global fit; the system page with a product
the data repository does not hold.

**Planning from the survey's ephemerides** (`planningEntry`, `surveyEphemeris` in `src/core/survey.js`; the
planner's choice "ESL survey", `src/plan/targets.js`; `test/survey.test.mjs`, 2 checks). The file
`public/survey/ephemerides.json` holds 4,618 ephemerides of the timing stage; 4,198 span more than 100 days and are
used, the rest fall back to the best-timed published pair. For a planet whose times scatter more than their errors
(255 of them) the scatter is added to the uncertainty of every predicted time, and the period and T0 errors are
widened: transits of one season share a phase of the cycle, so each season counts as one draw, and the scatter
seen is what a line through the seasons left of it. The periodic term is not extrapolated. Checked on an N-body
integration of two giant planets near 4:1 (the published elements of WASP-148 b and c), 23 transits "observed" in
three seasons with 2 min errors, O−C ±23 min: of the 203 transits of the following three years 66% fall within 1σ
and 100% within 2σ of the prediction (σ 51 min at the end); with the line fit's own errors, 28% within 2σ. On the
real WASP-148 b the planner gives ±53 min for May 2027. Not checked: a planet whose cycle is shorter than a season
(the widening is then conservative), and planets with one season only (they get no survey ephemeris).

**The residual periodogram on the pages, without aliases** (`residualClean` in `src/core/searchapi.js`). The
system page draws two panels, the periodogram as observed and the one with every known planet's mean transit
subtracted, each with its alias-free curve; the planet pages carry the same pair as a static figure, and the CSV
holds both. Check (`test/searchapi.test.mjs`, a constructed spectrum): a peak left at half a known planet's
period is replaced by the level beside it and listed as an alias of that planet, and a dip's own peak stays.
On the pilot's five systems that have a residual search the cleaning sets aside 0 to 58 points as aliases and
lowers the strongest residual peak in two (SNR 9.3 to 8.8 and 74.8 to 69.2); it never raises one. The batch over
all 1,209 hosts of a known planet with a survey product (`followup.mjs --all`) ran on 2026-12-08 and 09 (two
stopped with a crash under load and ran on a second try). Of the 1,170 it logged afresh, 238 have a dip above the
search's threshold after the known planets are out, 1,042 a flagged dip (SNR 4 to 7.1) and 25 neither. **The 238
are not planets as they stand:** in 114 of them the strongest dip is above SNR 20, mostly at periods of 13 to 30 d
(a sector's length and its half) with SNR in the hundreds or thousands (HD 148797 at 28.2 d, SNR 3,235; TOI-1338 A,
an eclipsing binary, at 14.6 d; KELT-2 A at 26.7 d). Those are single deep events, eclipses or steps at sector
edges that the box search folds into a period, not checked one by one. The batch ran with the search as it was on 2026-12-08 (periods to 30 d). The
rules added on 2026-12-09 (periods that are not stable or not seen twice left out, isolated dips only, the
periodogram to the longest period the data test) were written after it and have been applied to the pilot's
systems only. **Not done:** the batch again under those rules, and a look by hand at the 124 hosts whose strongest
dip is below SNR 20. **Not done:** no injection test of the cleaned residual curve on real light
curves (the comb and the last-step spectrum are each tested, their combination only on the constructed case).

**Follow-up of one star: WASP-148** (`tools/survey/residual.mjs`, `dynamics.mjs`; the card "Follow-up" of
`survey/?system=WASP-148`). The survey flags WASP-148 b's timing (12 TESS times, χ² per degree of freedom 42, rms
14.4 min). The search for another planet works step by step (`residualSearch`): b's own mean transit (8,022 ppm
deep, its 15 transits laid on each other at their measured mid-times, which depart up to 54 min from the
catalogue's ephemeris) is subtracted from each transit where it was observed, so b's timing variations go out with
it and no points are lost; the scatter left in those windows is 2,387 ppm against 2,473 ppm outside. The
periodogram's strongest peak falls from SNR 86 at b's period to 6.7, and the 59,426 points of 7 sectors hold **no
signal at the search's threshold** (SNR 7.1 and SDE 7) between 0.5 and 30 d. Dips are flagged as candidates from
SNR 4 with two transits. That level is inside the noise: the best box at a period without a signal already
reaches SNR 5.3 here (the median over 50,620 trial periods), so a flag is a reason to look and nothing more. Of
the 15 strongest dips, 9 are flagged and 6 are set aside as aliases (the alias network reads their period as a
multiple of another, or it is a simple ratio of b's). One flagged dip has a depth of 2σ or more in each of the
three seasons and does not rest on one transit: 447 ± 70 ppm at 7.513 d (SNR 6.4, 5.8 without its strongest
transit, SDE 2.3; the network reads the period as its own, p = 0.94). A transit would reach SNR 7.1 down to 302 ppm
at 2 d, 423 ppm at 5 d and 517 ppm at 10 d (170, 238 and 292 ppm at the flag level). Added to the catalogue's two
planets, a planet at 7.51 d meets b within 2.3 Hill radii (a close encounter in the integration): the one dip
that repeats is not a place a planet can stay, and only periods under 4 d are not excluded. Checked on injected
light curves (`test/followup.test.mjs`): a 1.2% planet with ±40 min timing variations is subtracted to the noise
(scatter in its windows 502 ppm against 498 outside; with no times given every transit is timed first and the
planet's peak falls from SNR 349 to 5), a 500 ppm planet under it is recovered at SNR 14.5 with the points kept
against 13.6 with them cut out (white-noise expectation 16.5), and its aliases at 2, 3, 1/2 and 1/3 of the period
are flagged as aliases by the network. The timing needs
no third planet: an integration of the catalogue's b and c (Almenara et al. 2022) moves b's transits by ±29 min
over TESS's span against ±23 min measured. The 275 d of the O−C periodogram is not the cycle (449 and 606 d in the
integration): 12 times in three seasons alias it. The archives searched held only Gaia RVS velocities (33, errors
of 1.9 km/s); the 116 SOPHIE velocities of Hébrard et al. 2020 (VizieR J/A+A/640/A32, errors of 9 m/s) are now a
source of the search (`papers`, `tools/rv/build_papers.mjs`; `test/rvbundle.test.mjs`: the first time is 67.2 s
after the published BJD_UTC, as TDB − UTC was in 2014). A planet of 2 R⊕ at these periods would give 1 to 4 m/s:
these velocities cannot weigh one. Not done: injections into this light curve to check the quoted limits, and the
dips' positions on the detector.

**What the Follow-up card shows** (`residualViews`, `isProminent`; `test/survey.test.mjs`). Two periodograms, as
observed and with the known planets subtracted, each with its anti-aliased version (`cleanSpectrum`): at the simple
ratios of what was subtracted the spectrum is replaced by the one computed after that subtraction, the signal's own peak
kept. A dip is prominent when it is above the search's threshold also without its strongest transit (`snr_robust` ≥ 7.1),
or a candidate in every season that is not an alias; in both cases with three transits or more and an SNR above the
periodogram's noise near its period (the dip's `floor_snr`: the median SNR of the trial periods within a factor 1.25;
the search's overall `floor_snr` where the dip lies beyond the grid). Only then is it offered for follow-up. With the
search extended to 100 d on 2026-12-09, WASP-148 showed why: seven dips between 43 and 96 d passed the earlier rules,
five of them two events lined up at different periods and two below the median SNR at their period (8.5 near 43 d
against 5.3 over all periods). Checked on a constructed spectrum (a planet's 2P and P/2 go and its own peak stays;
with no dip subtracted the two versions are equal; a threshold dip from one transit, one inside the floor and a residue
are not prominent).

A known planet whose mean transit does not fit every transit (TOI-1408 b is grazing: after the subtraction its windows
scatter 731 ppm against 579 ppm outside, `left_behind`) rings at its own period and at every period whose transits keep
landing on its own. Such a peak is flagged `residue`, never `threshold` or `candidate`: at the planet's own period, or
when its SNR from the transits clear of that planet's windows is under 0.6 of its SNR from all (`followup.test.mjs`
"3c": a transit whose depth changes by ±15% between seasons; the residue peaks keep 0 to 8% of their SNR away from its
transits, the injected 500 ppm planet keeps its SNR and stays prominent). Peaks at the planets' own periods take one of
the search's places, so the residue does not crowd new dips out. Rerun with this code on 2026-12-09: WASP-148 keeps one
prominent dip, 7.513 d (SNR 6.4 against 6.0 near its period, 5.8 without its strongest transit); HD 191939 none (the one residue
is HD 191939 c's own period); TOI-1408 none (13 residue peaks of b: before, 4.4247 d, 17.7 d and 22.1 d were offered as
candidates); TOI-201 none (its three peaks near 28 d have SNR 17 to 19, but 0.3 to 1.4 without their strongest
transit, under a floor of 16.2); TOI-1266 none.

Every dip listed now carries its fold (the transit alone in 40 bins for the dips that are not prominent), which the
system page shows when a row of the list is pointed at, focused or tapped, drawn by the same function as a candidate's
figure. The follow-up stage searches to half the span, at most 100 d (30 d before; `residualSearch`'s default too). The
periodogram's grid reaches as far as one unbroken stretch of data holds two transits (39.5 d for WASP-148, 28 d for
TOI-1266, 97 to 100 d for HD 191939, TOI-201 and TOI-1408); beyond that the search pairs single dips. The figure continues
there with the best train of boxes per bin of period that the pair search scored (`longTrains`: what was searched, on
the same SNR scale, not a grid of periods), so it runs to 100 d for every system. A dip from pairs is the best of
thousands of combinations of a few events: it is prominent only with its SNR without the strongest transit at 7.1
(`from_pairs`; `followup.test.mjs` "3d": a 20.3 d planet in three seasons 400 d apart is found from pairs at SNR 43 and
stays prominent, though its SDE among the trains is 3.0, which is why the SDE is not the test). On WASP-148 the eight
pair dips between 42.9 and 95.8 d (SNR 6.6 to 8.5, 4.5 to 6.0 without the strongest transit) are therefore not offered.

Inside a known planet's Hill sphere no second planet stays, so a dip there is what the subtraction left: the zone,
P (1 ± 1.5 (q/3)^(1/3)), is flagged `residue` and the cleaned periodogram has no value there (shaded on the figure).
The mass ratio q is the caller's where given, else from the depth of the mean transit (Chen & Kipping 2017; one
Jupiter mass above 11.3 R⊕; the star's radius from its density on the main sequence unless given): an estimate, which
enters as a cube root. Checks ("3d"): Jupiter's Hill radius of 0.355 au; the zone against Kepler's law at one Hill
radius (±10.24% against +10.41% and −10.06%); Neptune's mass ratio from its depth, 4.3e-5 against 5.15e-5. Zones on
the pilot systems: WASP-148 b 8.27 to 9.33 d (q 2.0e-4 from the depth; its measured mass gives 2.8e-4 and ±0.6 d),
HD 191939 b, c and d 8.56 to 9.20, 27.6 to 29.6 and 37.0 to 39.7 d, TOI-201 b 48.2 to 57.8 d, TOI-1408 b 4.22 to
4.63 d, TOI-1266 b and c 10.5 to 11.3 and 18.2 to 19.4 d. The prominent dips are unchanged: WASP-148's 7.513 d alone.
The Search card's periodogram as observed runs to 100 d the same way (`thinSpectrum` and `thinLike` with `pmax`, which
the search of a light curve, `searchLightCurve`, uses too): the search stage was rerun for the nine pilot systems on
2026-12-09, each with the same signals as before, and five of them (WASP-148, TOI-2818, TOI-270, TOI-1266, WASP-12)
now drawn beyond their grid's end (25 to 55 d). The dynamics stage was rerun for its three systems (WASP-148 with
`--grid`, TOI-1408, TOI-1266), so the stability verdicts are for the dips now listed: on WASP-148 the 7.513 d dip
stays unstable beside b, as before. The Follow-up card shows the periodogram with the known planets out and
the same without aliases (`residualClean`), and the Search card the one as observed.

Two ranges of period are left out of the follow-up search and shaded on its figure, each named in the legend
(`spectrum.excluded`; nothing is drawn there and the cleaned periodogram is empty):

- *Not stable beside a known planet* (flag `unstable`). Two planets on circular orbits cannot come close when they are
  more than 2√3 mutual Hill radii apart (Gladman 1993); closer, they are lost unless a resonance protects them. For a
  light companion beside a planet of mass ratio q the periods between P (1 ∓ 2.40 q^(1/3))^(3/2) are left out
  (`hillStableZone`; q from the depth as above; the Hill sphere is inside the zone and stays `residue`). Check
  (`followup.test.mjs`, section 6): beside a Jupiter at 20 d the zone is 13.3 to 27.5 d; planets at 15.5, 17.5, 23.5
  and 26 d are lost in the direct integration, planets at 9, 12, 31 and 36 d are stable with MEGNO 2.00. For WASP-148 b
  the zone is 7.03 to 10.70 d, which holds the 7.513 d dip the dynamics stage had already found unstable (2.3 Hill
  radii from b). Limits: the criterion is for circular orbits and a companion of negligible mass, so it is the least
  that is excluded (WASP-148 b has e = 0.2); a co-orbital companion would be inside it.
- *Not tested: under two transits* (flag `untested`). `twoTransitCoverage` gives, for each period, the share of
  mid-transit phases at which two transits or more fall on data; under one half (`TESTED_COVERAGE`) a planet is more
  likely missed than seen twice. Check: one stretch of 27 d gives 1.00, 1.00, 0.80, 0.50, 0.35, 0.04 at 5, 13, 15, 18,
  20 and 26 d, equal to (T − P)/P. The search ends at the longest period that passes (`longestTestedPeriod`), at most
  100 d: with a year of continuous data (HD 191939, TOI-201) the data would test periods to 400 d, but the flattening
  window is sized for transits of periods up to 30 d, and a first run to 400 d returned strong long dips that are its
  product (isolations of 17 to 72), so the cap stays.
- *Not a transit's shape* (flags `duration`, `variability`, `undersampled`; `shapeSetAside` in `src/core/survey.js`).
  `refine` maximised Δχ² with no bound on the duration, so on a star with variability at the period it widened the
  box to half the orbit: of the 75,675 dips the survey had published, 5,101 were longer than the periodogram's longest
  trial duration at the star's density (1.7 central durations, `durationLimits`), 88 of the 1,657 listed and 33 of the
  261 offered for follow-up (on 53 hosts: Kepler-7, 9.4 h at 0.81 d; Kepler-523, 6.8 h at 0.60 d). Their folds looked
  like data in a few columns, but those columns were the per-sector bins (14 over ±2.5 durations, past the orbit),
  not the sampling; the bins are now as fine as the fold's (D/8) and end at half an orbit. `refine` now keeps inside
  `durationLimits` (one cadence to 1.7 central durations), and each dip gets three checks: `duration` (outside the
  limits); `variability` (`variabilityTest`: two harmonics at the period, charged 3 ln N, explain the light curve as
  well as the box); `undersampled` (`phaseLocking`: the fold holds points in under half of 20 parts of the transit,
  and in fewer than the same transits would at 99% of the periods within one cadence of it: the period is locked to
  the cadence). The first version flagged low coverage alone, which a planet with few transits has wherever they fall:
  at 29.4-min cadence it took 38% of planets with two transits of 3 h, 36% with three of 2 h and 8% with eight. The
  comparison takes 0.5% at most (2 to 30 transits, 400 each). The price: a locked period is recognised only with
  many transits (85% of those with 30 transits of 2 h, 17% with 12, none under 8); `phase_coverage` is given for every
  dip. The duration limit applies only where the density is known (`rho_known`): a search without one takes the
  Sun's for its grid of trial durations, and held an 8.3-h transit of a star of 0.05 solar to 5.7 h (8.5 h now). None is listed or offered for follow-up. Stored searches (those with a known density) are read through the
  duration rule (`shapeSetAside`, 2% over the limit) without a rerun: the listed dips fall from 1,657 to 1,568 and
  those offered for follow-up from 261 to 228. (Counted again on 2026-12-23, with the survey at 5,412
  searches and 80,336 dips and the 19 searches without a density left alone: 1,829 to 1,740 and 294 to 261.) Checks (`transitsearch.test.mjs`, section 8): on a star with a 300 ppm
  modulation at 0.7 d, `refine` grows a 2-h box to 5.3 h without ρ★ and stops at 2.78 h with it, and the box is read as
  variability (Δχ² 2,008 against 4,080 for the harmonics); five transits, duty cycles 4 to 19% (P 0.25 to 3.1 d), are
  not (box over harmonics 1.5 to 7.7 times) and are sampled across (coverage 1); a period of exactly 100 exposures of
  30 min samples a 3-h transit at 0.4 of its phases, 1.4% off at 1. Limits: an ultra-short-period planet with
  variability left at its own period could be read as variability; the duty cycles above are the margin measured. The
  rule for stored searches checks only the duration (they hold no cadence or harmonic fit); `variability` and
  `undersampled` come with a rerun.

The list under the figure holds the isolated dips only: SNR 2 or more above the level of the periodogram near the
period (`isolation`, `isIsolated`). The level is taken from the spectrum with the strongest dip out, because a strong
signal lifts the periodogram around its own period (test: a 20.3 d planet at SNR 43.4 stood only 2.8 times above its
own surroundings, and stands 39.7 above the level with it out). Only listed dips carry a fold, and the fold holds the
transit binned per sector (`fold.sectors`), drawn in a colour each: in the test the three parts hold 2, 1 and 1
transits, as counted from the injected ephemeris, at 2257, 2170 and 2282 ppm (injected 2025 ppm).

Which dips the list shows is one rule, `listedDips` (`src/core/survey.js`), shared by the page, `residual.mjs`, the
MCP tool and Python:

- *The anti-aliased values.* Every dip is fitted again on the light curve with the strongest dip subtracted (`clean`).
  A dip that was the same transits counted at another period has nothing left (`same_events_as`, flag `alias`), and
  its isolation is taken from that value. Test: two single dips 803.6 d apart give ten trains at Δt/n with SNR 29 to
  36; after the subtraction of one (38.27 d) the other nine hold SNR 0 to 1.0 and are not listed. On WASP-148 the rows
  at 68.4, 75.6, 84.5, 57.5 and 43.5 d were the transits of the 95.78 d row (two events, sectors 26 and 78, 1400 ppm).
- *Not a known planet's leftover* (flag `residue`). Folded, such rows all show that planet's transit.
- *The null test* (`null_test`; on in `residual.mjs`): the same search on the light curve upside down. A transit there
  is a brightening, so what it finds is the star's noise and systematics. A dip is listed when it is `NULL_EXCESS` (2)
  above the null's strongest dip of its kind (period grid, or pairs of single events). Test: a 20.3 d planet at SNR
  43.4 against 6.5 in the inverted light curve. WASP-148: the 95.78 d pair has SNR 8.5; the inverted light curve gives a
  pair at SNR 8.0 (52.8 d) and one at 7.9 (94.2 d), which the event network scores 0.99 and 0.996 against 0.995 for the
  real pair. The pair is therefore not listed: noise explains it as well as a planet does.

A first run of `tools/survey/nullcheck.mjs` (scratch copy, 31 stars with three to sixteen cached sectors; made before
each season got its own mean transit in the subtraction, so the numbers are to be repeated with the tool and are not
in the repository as a file): 55 isolated dips on 21 stars without the null test, 11 on 9 stars with it, among them
the eclipses of Kepler-1661's binary (SNR 63.7) and a 28.8 d signal of TIC 137966491 (48.0). The strongest dip as
observed minus that of the inverted light curve, per star: on the period grid +2 or more on 3 of 22 stars and −2 or
less on 6; among pairs of events +2 or more on 6 of 21 and −2 or less on 4. The null is therefore a necessary test and
no detection threshold: about one star in five passes it by noise alone. The event network does not separate the
two: pairs of events scored a median 0.93 in the inverted light curves (101 dips) and 0.92 as observed (110). Its
score on a two-transit dip is no evidence. Injections into WASP-148 (two transits at 95 d, six phases, same first
run): listed 0 of 6 at 1000, 1500 and 2000 ppm, 4 of 6 at 2500, 5 of 6 at 3000, 6 of 6 at 4000 ppm; the list of
refined dips was partly taken by the aliases of the star's own pair, which lowers these.

*The subtraction of a known planet.* Each season (gaps over 100 d) with three full transits gets its own mean transit,
binned for its own cadence, so a transit that changes over the years goes out too (WASP-148 b: scatter in its windows
2300 ppm against 2473 ppm outside; with one mean transit 2551). The range beside a known planet that is not
Hill-stable is shaded in the figure and a dip there is flagged, but only the Hill sphere is left out of the cleaned
periodogram: the limit is an estimate for circular orbits. `look_at` describes the box at a period asked for.

*TOI-1408 and a fault in the transit windows.* `transitWindows` divided another planet's transit out of the flux shared
by all windows, so a window of planet c that reached a transit of b removed b's transit from b's own window. For
TOI-1408 (periods 2.2222 and 4.4247 d, near 2:1) the two line up in sectors 84 to 86: b's stored windows there showed
+400 to +1000 ppm where the raw light curves show a transit of 2000 to 2700 ppm, and its times scattered from −131 to
+134 min with errors of 3 to 49 min. Each window now has its own flux (`f`: the others divided out, its own planet
kept; `test/lcprep.test.mjs`, two planets with 303 shared points, each window equal to its planet's model). TOI-1408 b
measured again in its 18 sectors: 92 good times, median error 1.63 min; sectors 84 to 86 at −8.9 to +5.8 min with
errors of 1.5 to 2.9 min; Rp/R★ 0.1674 (0.187 before), i 82.46° (82.07°). With these times b subtracts cleanly
(scatter in its windows 561 ppm against 578 ppm outside; before, a leftover of 48σ in the last season and a list
full of its ratios). The system's dynamics agree with the new times: the catalogue's two planets give b timing
variations of ±8.5 min with a strongest period of 138.5 d; measured, ±11.0 min (rms 5.5) with 138.6 d.

*The dip at 2.381 d.* The follow-up tool passed every time of a product to the search, also the ones the timing
stage had left out. TOI-1408 c has 173 such times and none good (errors of half a day), so c was "subtracted" at
noise: a mean transit of 129 ppm built from the deepest noise near each transit. `loadStar` (`tools/survey/starlc.mjs`)
now passes only the times kept; c is subtracted at its ephemeris with each transit's time fitted inside the search,
and its mean transit is 52 ppm against the archive's 87 ppm, which is what a linear ephemeris gives when the transits
do not keep to it. A known planet's Hill sphere and stability zone now use the catalogue's mass where the archive has one
(`knownTransits`: `mass_ratio`), not the depth of that mean transit. After both changes the dip is 2.38132 d, 73 ± 8
ppm, 2.09 h, SNR 9.6 (robust 9.3), SDE 10.5, 169 transits, odd/even −1.1σ, 2.1, 2.2, 5.8, 6.2, 2.7 and 5.9σ in the
six seasons (before: 2.38185 d, 71 ± 16 ppm, 0.42 h, SNR 4.4). It is above the periodogram's level (7.3) and above
the strongest dip of the inverted light curve (6.6 on the grid, 7.0 from pairs). It is flagged `unstable`: 2.381 d is
inside the range around c that is not Hill-stable (2.02 to 2.43 d with c's catalogued 7.6 M⊕), and the three-body
integration with the catalogued orbits fails for a 3 M⊕ planet there. The period is within 0.02% of 15/14 of c's.
It is not a detection and not a candidate of ours. Whether it is c itself, or what the subtraction leaves of c, was
tested next (below): it is neither. The other four systems of the page were searched again with the same two changes; none lists a dip
(WASP-148's 95.78 d pair is 0.5 above its null, HD 191939, TOI-201 and TOI-1266 have nothing isolated).

*Planets too shallow to time transit by transit* (`src/core/shallow.js`, `tools/survey/shallow.mjs`,
`test/shallow.test.mjs`, 25 checks). 1,460 confirmed planets have a TESS product in which a tenth or fewer of the
transits could be timed (`shallow.mjs --list`). The stage first folds all the data at one period, refined about the
catalogue's (`foldedEphemeris`: a detection at SNR 7.1 and above the same search started a quarter, a half and three
quarters of an orbit away), then searches each sector on its own, and `shallowMode` takes the sector treatment only
when at least three sectors and a third of them are above their control, the fold is under 0.7 of their mean depth
and those sectors carry more signal than the fold (their SNRs joined, each less the control's median).
When neither is a detection nothing is written but the numbers that say so. Run on the twelve such planets whose
light curves were on disk (2026-12-10; the catalogue period is the one the tools subtract at):

| Planet | Treatment | Fold SNR (other phases) | Sectors above control | Period, ours (d) | Catalogue (d) | Rp/R★, ours | Catalogue |
|---|---|---|---|---|---|---|---|
| HD 23472 d | folded | 12.9 (2.8) | 5 of 15 | 3.976662 ± 0.000010 | 3.9766833 | 0.01088 +0.00046 −0.00044 | 0.00975 ± 0.00075 |
| HD 23472 e | folded | 16.3 (3.6) | 3 of 15 | 7.907640 ± 0.000026 | 7.9076301 | 0.01323 +0.00045 −0.00041 | 0.01065 ± 0.00082 |
| HD 23472 f | folded | 17.2 (2.9) | 1 of 15 | 12.162288 ± 0.000040 | 12.1623046 | 0.01584 +0.00050 −0.00052 | 0.01478 ± 0.00082 |
| HD 28109 b | folded | 18.0 (4.4) | 1 of 42 | 22.891004 ± 0.000068 | 22.8909897 | 0.01743 +0.00089 −0.00081 | 0.01441 ± 0.00034 |
| HD 28109 c | folded | 46.4 (3.1) | 0 of 1 | 56.00042 ± 0.00050 | 56.0045056 | 0.01966 ± 0.00038 | 0.02632 ± 0.00027 |
| HR 858 c | sectors | 22.3 (7.8) | 5 of 9 | 5.97479 ± 0.00015 | 5.9739124 | 0.01429 +0.00023 −0.00025 | 0.01358 ± 0.00039 |
| TOI-1136 b | none | 2.7 (2.2) | 2 of 7 | | 4.17278 | | 0.018 ± 0.002 |
| TOI-1408 c | sectors | 6.6 (2.3) | 14 of 18 | 2.195910 ± 0.000049 | 2.2222094 | 0.01423 +0.00042 −0.00043 | 0.0134 ± 0.0003 |
| TOI-1670 b | folded | 18.7 (2.3) | 0 of 41 | 10.983743 ± 0.000045 | 10.9836724 | 0.01728 +0.00056 −0.00053 | 0.014 ± 0.001 |
| TOI-201 d | folded | 14.0 (2.1) | 0 of 38 | 5.849270 ± 0.000023 | 5.8492379 | 0.00997 +0.00044 −0.00042 | |
| TOI-214 b | folded | 17.6 (2.3) | 1 of 40 | 9.695889 ± 0.000034 | 9.6959841 | 0.00997 +0.00031 −0.00027 | |
| TOI-411 b | folded | 15.5 (3.6) | 6 of 6 | 4.040287 ± 0.000013 | 4.0403007 | 0.01117 ± 0.00036 | 0.01119 ± 0.00032 |

What the table shows. Nine planets keep one period: the fold finds each at 12 to 46σ where the other phases give 2
to 4, and seven of the nine periods are within 2.2 of our errors of the catalogue's (TOI-214 b is 2.8 off, and HD 28109
c 8). Sector by sector those same planets are mostly under their control (0 to 5 sectors above it), which is why
the first version of this stage, which only had the sector treatment, stitched an ephemeris through noise for TOI-1670
b and TOI-201 d (scatter 3,341 and 1,677 min): it now refuses. Our Rp/R★ is larger than the catalogue's for five of
the seven folded planets that have one, by 1.1 to 3.3 of the joined errors, and largest where our fit puts the
transit near the limb (HD 28109 b, b = 0.93; TOI-1670 b, b = 0.85): at these depths TESS alone does not separate the
impact parameter from the radius, and the catalogue values rest on other photometry as well. HD 28109 c is the case
the fold gets wrong: its transits are 700 ppm deep and reach SNR 10.6 one by one, so they could be timed, but the
timing stage flagged them (its published timing variations are hours, more than that stage's window); folded at one
period the transit comes out at 386 ppm against the catalogue's 715 and 9.1 h long, smeared. The record says so
(`fold.single_snr`), and the page words it as "not timed one by one". The cause was in the timing stage (its
mid-time grid ended an hour from the prediction) and is repaired there ("Transits far from their ephemeris" above:
20 of its 22 transits are timed in a trial); once the products are re-timed it leaves this stage's list. HR 858 c is a second planet the sectors are needed for: every sector shows about
190 ppm (SNR 8 to 16) but the fold only 110 ppm, the sectors' mid-times scatter by 71 min about a line, and stacked
at the local times the fit gives 204 ppm and T14 2.81 h (catalogue 209 ppm, 2.84 h), where the fold's fit gave 103
ppm and 4.1 h. Its mean period over 2018 to 2026, 5.97479 ± 0.00015 d, is 6σ from the catalogue's; the two 2018
sectors alone give 5.973 and 5.971 d. That is a timing signal worth following up, not a measurement of anything
else. TOI-1136 b (a young active star, six planets in a resonant chain) is not recovered either way and gets no
ephemeris, transit list or fit. In TOI-201 two sectors held a dip that is not d's: c's single transit in sector 64, which the
subtraction cannot remove from one event, and sector 66, which is noisy throughout (dips of 1,200 to 2,200 ppm that
the flattening leaves; b's nearest transit, 2460124.346, falls 0.13 d after the sector's last point, so it is not
b's, as an earlier version of this note said). The residual search already masks a neighbour it cannot subtract
(`keep` of `subtractedLightCurve`); this stage ignored that mask and now honours it in the fold, the sector searches
and the stacked windows (c: 303 points; sector 64 is then clean, the control sets aside 2 sectors where it was 4,
the fold is unchanged at SNR 14.0 and the fit at Rp/R★ 0.00997; no sector is above the control now). Sector 66's control still reaches 16 and that sector is set aside, and the fold
leaves out transits whose depth is over 5 of their own errors from the median of the others. The batch
(`shallow.mjs --all`: star by star, resumable, a log per planet, light curves deleted after each star with
`--drop-lc`) was tried offline on three of these stars (five planets): the same treatments, and for TOI-411 b and HR 858 c the same numbers. HD 23472 d
came out with a period 1.4 of its errors away, because e and f had no record yet when it was searched (each
shallow planet is subtracted at its own record when its neighbours are searched): a star with several such planets
now gets a second pass, after which a third changes nothing. On that second pass a fifth sector of d rose just
above the control (SNR 5.2 against 5.1) and the rule of the time took the sector treatment, stitching five noisy
rows with 127 min of scatter; the rule now also asks that the sectors carry more signal than the fold (12.0 joined,
8.7 less the control's median, against the fold's 12.9), which leaves all twelve planets with the treatment in the
table. HD 23472's three rows are from that two-pass run. Not done: the other 1,448
planets of the list (1,460 today), which need their light curves from MAST again and belong to the survey run; no
photodynamical fit; nine of the twelve hosts are not survey systems with a page.

In the test (injected planet of 197 ppm at 2.2 d in eight sectors) a planet that keeps its period is taken as
`folded` with its period and mid-time inside their errors (over ten noise realisations the rms of the departures is
0.56 and 0.45 of the quoted errors: the errors are generous), its depth 1.1σ low on average (the search template is
not the transit's shape; the fit that follows measures the depth); the same planet with timing variations of ±5 h is
taken as `sectors` (the fold shows 53 ppm); noise alone as `none`; a 2 mmag eclipse put into one sector raises that
sector's control to 86 and leaves the threshold for the others at 3.8.

*Transits days from their ephemeris: TOI-216* (2026-12-10; `src/core/tesstimes.js` `ocTable`, `seasonEphemeris`,
`lcprep.js` `ocAt` / `transitTime`; seven checks in `test/tesstimes.test.mjs`, 36 in all). The wider mid-time
search above reaches to the window's edge; TOI-216's pair is in resonance, its inner candidate runs 1.7% off the
catalogued period for years and both depart by hours to days. Three steps were added to the timing tool. (1) A
planet may carry a table of the departures measured so far; the transit mask, the windows and the mid-time grid are
placed by it, and the measurement is repeated while that gains times. (2) A season with none of its transits timed
is searched along a line of its own (a shift and a drift per orbit; pieces of four orbits), taken at SNR 7 and 7
above the scatter of the same statistic over the whole grid, with the depth within 0.25 to 2.5 of the planet's and
the star's other planets left out at their own measured times. (3) When the transits found run more than a fifth
of an orbit from the ephemeris, a line through them replaces it and the planet is measured again. A planet whose
times scatter by over 5 of their errors has its shape fitted with each window moved by its own time. In the test
(a planet of 17.4 d whose times follow a sinusoid of 1.5 d): 14 of 14 windows hold their transit with the table
and 1 without; the untimed season is found with each transit within 33 min; noise alone and dips eight times too
deep are not taken; measured with placed windows every time is within 4σ and Rp/R★ is 0.0850 against 0.085. On
TOI-216, in a trial folder: TOI-216.01 keeps 26 of 29 times (4 before), median error 1.1 min, departures from −880
to +375 min along a smooth curve, shape Rp/R★ 0.118, a/R★ 52.0 (Dawson et al. 2021: 0.1236, 53.8); TOI-216.02
keeps 40 of 53 (12 before) on a line of P 17.2278 d (catalogue 17.3890), departures of ±1.6 d, median error 4.1
min. The residual search with these times: the scatter inside .01's windows after the subtraction is 2,504 ppm
against 2,316 outside (7,929 before), the strongest dip left has SNR 13 (107 before) and is under the null test's
16; nothing is listed, and the two unmarked leftovers of the earlier run are gone. Not done: .02's first season
(epochs −57 to −39), where only 3 of 14 transits are timed (the planet grazes and was shallower then); the
published products are still the earlier ones.

*Kepler and K2 through the same tools; three systems in full* (2026-12-10; `tools/tess/tess_times.mjs --mission
kepler|k2`, `tools/tess/mast.mjs` `missionLightCurves`, `tools/survey/system.mjs`, `src/core/survey.js`
`mergeProducts`: three checks in `test/survey.test.mjs`, 20 in all). The star is found at MAST by position, the
archive's PDCSAP light curves are taken (short cadence where a quarter or campaign has it), and timing, fits
and the residual search are the TESS ones with the Kepler-band limb darkening. Each mission gets its own shape and
global fit (band and dilution differ); the times of all missions are counted on one line for the O − C. In the test
400 Kepler and 30 TESS times with different epoch counts come out on one count, and the joint period is the
injected one within 3σ. Run on three hosts (trial folder; reports in `data-src/systems/<host>/report.md`):

| Planet | Mission | Timed / transits | Median error (min) | Rp/R★ | i (°) |
|---|---|---|---|---|---|
| HAT-P-7 b | Kepler (1 min) | 618 / 618 | 0.16 | 0.07761 ± 0.00009 | 83.14 ± 0.10 |
| HAT-P-7 b | TESS | 110 / 110 | 0.96 | 0.07711 ± 0.00027 | 83.61 ± 0.45 |
| WASP-47 b | K2 (1 min) | 17 / 17 | 0.51 | 0.10216 ± 0.00041 | 88.82 +0.33 −0.29 |
| WASP-47 d | K2 (1 min) | 8 / 8 | 6.5 | 0.02805 ± 0.00058 | 89.15 +0.42 −0.31 |
| WASP-47 e | K2 (1 min) | 38 / 87 | 7.3 | 0.01656 ± 0.00034 | 87.4 |
| WASP-47 b | TESS | 10 / 10 | 1.14 | 0.10099 ± 0.00090 | 88.87 +0.65 −0.50 |
| Kepler-9 b | Kepler | 50 / 65 | 0.89 | 0.07804 ± 0.00033 (not converged in 30 min) | 88.95 ± 0.04 |
| Kepler-9 c | Kepler | 34 / 36 | 1.99 | 0.07658 ± 0.00043 | 89.12 ± 0.03 |

HAT-P-7 b's two missions agree within 1.8σ in Rp/R★ and 1.0σ in inclination, WASP-47 b's within 1.2σ and 0.1σ
(different bands, so equal radii are not required, but nothing large separates them). Joint timing: HAT-P-7 b, 728
times over 15.3 yr, P 2.20473594 ± 0.00000004 d, with the TESS times late against Kepler's line by 1.0, 2.1 and 4.0
min in 2019, 2021 and 2024: a period change of 23.3 ± 1.1 ms/yr as fitted, and Kepler's own four years give 17.2 ±
4.8 with the same sign. That is a candidate, not a detection. A constant acceleration along the line of sight
gives the same curve, and the star has a published radial-velocity trend (Winn et al. 2009, about 21.5 m/s per
year, which would be about 14 ms/yr); a time-stamp offset between the missions has not been ruled out by a third
data set. WASP-47 b: 27 times over 10.5 yr, P 4.15914987 ± 0.00000064 d, scatter 1.7 min against errors of 1.1 (no period
stands out; with the archive's PDCSAP flux the scatter was 9.7 min, see the K2 paragraph below). WASP-47 d and e in
K2 (Becker et al. 2015: Rp/R★ 0.1019, 0.0289 and 0.0146 for b, d, e) are timed only because the short cadence is
there; e's single transits are at 5σ and 38 of its 87 times pass. Kepler-9 b and c: the known resonant curves,
half-amplitudes of 512 and 1,190 min at 1,305 and 1,390 d as sinusoids. Residual searches: nothing is listed in
any of the six. In Kepler's HAT-P-7 data the first run listed a dip at half the planet's period, 41 ppm at SNR
34: the planet's occultation, which subtracting the transits leaves in. A dip within a thousandth of a ratio of
small whole numbers (to 4) of a known planet's period is now that planet's leftover (`residue`; check in
`test/followup.test.mjs`: eight such dips flagged, the injected second planet still listed).

What the three runs show is not yet right, and is not hidden in the reports: Kepler-9 b and c are not found in
TESS (seven sectors, white noise 2% per point; the season search sees only dips deeper than the planets'); the
shallow planets (Kepler-9 d; WASP-47 d and e in TESS) have no time and no fit, since the stage for them
(`shallow.mjs`) is not yet run per mission; K2's residual search is still not clean (below); a global fit of Kepler short cadence takes 20 to 30 min and
thins the windows (42 of 618 for HAT-P-7 b); the fits are per mission, not joint. Nothing has been written to the
data repository.

*K2: the roll taken out of the archive's light curve* (2026-12-10; `src/core/k2.js` `k2RollCorrect`, five checks in
`test/k2.test.mjs`; `K2_SURVEY_QUALITY`). WASP-47's short-cadence PDCSAP flux gave six transits of b 5 to 35 min off
at the end of campaign 3. Two causes: cadences off fine point (quality bit 32768, flux down by up to 95%), which
lightkurve's default mask keeps, and the roll itself, which grows after BKJD 2190 and which PDC does not take out at
short cadence (1,127 cadences more than 2% from the trend, unflagged). The survey tools now read the SAP flux, drop
those cadences and possible thruster firings, and divide by the flux against position along the roll arc
(`sffDetrend`, the file's own centroid) in windows of two days at short cadence, six at long, with known transits
left out of the relation; then spikes go: above the level always, below it in runs under 15 min or at the far ends
of the arc, and inside a known transit only what is deeper than 1.5 times the deepest known transit. On a made
light curve (one-minute cadence, 400 ppm, roll of 1 to 3%, transits of 1.00% and 0.50%, 51 spikes): scatter 6,485 →
428 ppm; the known transit keeps 9,828 ppm of 10,000, a transit the correction is not told of 4,702 of 5,000; all
51 spikes go and 24 of 1,599 cadences in transit. The window length is the trade: with half a day the transit not
told of kept 35% of its depth, so the short window that follows the roll best is not used. On WASP-47: scatter
3,436 → 422 ppm, 2,040 of 99,674 cadences dropped, none left more than 2% under the trend; b's times scatter by
1.7 min (9.7 before) with a median error of 0.51 min, and d and e are timed and fitted. Not right yet: one roll
excursion of 1.7% falls inside a transit of b (BKJD 2195.7) and stays, since nothing inside a known transit is
dropped unless deeper than the limit; the residual search finds it as a single event (flagged `residue`, with one
alias of it listed) and its noise floor is SNR 30, so K2's residual search is not usable for WASP-47 as it stands.
Long-cadence K2 and other campaigns have not been tried; the PLD correction (`pldCorrect`) needs the pixel files
and is not used by these tools.

*After the pilot: binned short cadence, the shallow stage per mission, the batch* (2026-12-10). (1) A global fit of
one-minute data took 20 to 30 min and left windows out (42 of HAT-P-7 b's 618). `globalData` now bins such windows
in time first, to 5 min and never more than a third of the ingress, when there are more than 20,000 points. In
`test/surveyfit.test.mjs` (three checks added): two points binned to one give the inverse-variance mean and keep
the total weight; the fit of the binned windows is within 0.11σ of the fit of all points with errors within 7%;
bins of 0.6 of the ingress, which gave errors 1.6 times as large and a 2σ shift when tried, are not made. WASP-47 b
in K2: 96 s instead of 482 s, Rp/R★ 0.10220 ± 0.00045 against 0.10216 ± 0.00041. (2) `system.mjs` sends a planet
with under half of its transits timed, or single transits under 7σ in the median, to `shallow.mjs` (now with
`--mission`, `--lc`, `--products`) and keeps its noise-level times off the joint O − C. WASP-47 e in K2: folded at
SNR 12.3 over 83 transits, P 0.789523 ± 0.000035 d, Rp/R★ 0.01392 ± 0.00051 (Becker et al. 2015: 0.0146; the fit of
its 38 "timed" windows had given 0.0166, biased to the transits noise made deeper). In TESS e (fold SNR 7.0) and d
(6.8, four transits) are under the threshold of 7.1 and are reported as not recovered. (3) `tools/survey/systems.mjs`
runs `system.mjs` host by host over the 3,703 hosts of transiting planets in the archive snapshot, resumable.

*File names.* The products are saved by planet name with the dot of a candidate kept ("TOI-216.01.json"), but the
fit, residual, dynamics and compile stages looked for "TOI-216_01.json": no planet with a dot in its name was ever
fitted, and the residual search subtracted every TOI candidate at its ephemeris and not at its measured times. One
rule now (`planetFile`, `test/tessproducts.test.mjs`). TOI-216's planets have fits and folded light curves on the page
for the first time (outer: Rp/R★ 0.1136 ± 0.0032 from 4 windows; inner: grazing, b ≈ 1, Rp/R★ not constrained). The
residual batch of 1,209 hosts ran before this and has not been rerun: on hosts with TOI candidates its subtraction
of those candidates was at the ephemeris. TOI-216, the one such system among the nine with a page, was searched
again with its two candidates subtracted at their measured times: the search is not usable there yet and is not on the page. Only 4 of TOI-216.01's 29 transits and 12 of TOI-216.02's
55 have a measured time (the pair is in resonance and the outer one's times depart by more than its window), so
the rest are subtracted at the ephemeris and miss: the scatter inside .01's windows is 7,929 ppm after the
subtraction against 2,424 ppm outside, and the strongest 24 dips left (SNR 33 to 107) are all .01's own transits
at other periods. 22 of them are marked as such (`residue`, or an alias); two dips of 7 transits, at 86.2 and 96.0 d,
are not marked, though they are the same thing; none is isolated, so none would be listed. What it needs is the
times of every transit, which the re-timing with the wider mid-time search may give. It did, with more than that search: see "Transits days from their ephemeris" above.

*TOI-1408 c, sector by sector.* c is about 200 ppm deep, so no single transit can be timed, and its transits do not keep one period: folded
on any one period it smears (52 ppm at the archive's 2.2222 d). With b subtracted, each of the 18 sectors is searched
on its own for a period within 3.5% of the catalogue's and a phase (`localEphemerides`); the same search at
neighbouring periods where no planet is known is the control. Every sector gives a dip of 138 to 240 ppm at SNR 4.7
to 8.0 with a local period of 2.168 to 2.225 d; the control's median is 3.1 and its largest 5.5 over 36 searches, and
14 of the 18 sectors are above that. One line through those 14 mid-times (`stitchEphemeris`) needs the number of
orbits across gaps of up to two years: a line alone does not settle it, a line plus a sinusoid at the period of b's
own O−C (138.6 d) does. Mean period 2.195910 ± 0.000049 d, T0 2458750.8266, half-amplitude 353 min, scatter about it
70 min; the next-best count leaves 423 min. The transits stacked at their local times (`stackedProduct`, 176 windows,
88 fitted) give Rp/R★ 0.01423 +0.00042 −0.00043, b = 0.609 +0.045 −0.055, i = 83.44°, depth 202 ± 12 ppm, T14 2.57 h
(archive: Rp/R★ 0.0134, i 82.6°, 2.67 h). The alignment is chosen on the same data, so the depth is biased high; the
test puts a number on that for an injected planet (197 ppm injected, TTV of ±5 h every 140 d, 8 sectors: recovered
over injected 1.00, mid-times within 17 min, amplitude 295 against 300 min, cycle count right with the sinusoid and
wrong without it; with no planet the sectors' median SNR is 3.6 against a control of 3.4). The sinusoid's period is
taken from b, not fitted, and the 4 sectors under the control's largest are left out of the line: both are choices,
not measurements. A photodynamical fit of b and c together has not been run.

*The 2.381 d dip is not c.* With c subtracted at those sector-wise times (its mean transit 206 ppm, 221 transits) and
b at its measured times, the dip stays: 73 ± 7 ppm, SNR 10.0 (9.7 without its strongest transit), SDE 12.5, 2.1, 2.3,
5.8, 6.5, 3.0 and 6.0σ in the six seasons. With c's transits masked instead of subtracted it is 64.8 ± 8.0 ppm (SNR
8.1), against 69.2 ± 8.0 with a mask of the same size beside c's transits and 73.6 unmasked: c's in-transit points
carry none of it. It is 8% from c's period and inside the range where an orbit beside c is not Hill-stable (1.99 to
2.40 d), so it is flagged `unstable`, the Follow-up card leaves that range out, and the Search card names it as not
in the catalogues and not c's transits. What it is has not been established; it is not a candidate of ours.

*Peaks against the periodogram around them* (`localPeaks` in `src/core/survey.js`, `test/survey.test.mjs`). The
Follow-up card no longer holds one SNR against all periods: the level of these periodograms rises with period (for
TOI-1408 from 7 at 1 d to 14 at 90 d). The level is the running median within ±0.15 dex of period, the scatter 1.4826
times the median absolute deviation in the same window, and a peak is a local maximum 5 scatters above the level; a
window does not reach across the period where the spectrum changes from a grid to pairs of dips. On a made spectrum
(level rising from 3 to 9, scatter 0.5) a peak 4 above the level is found at 8.4 scatters, 200 spectra without one
give 0 peaks, and one threshold at the long end's level would have passed 48 of 1,500 points; beside a step of 3 in
the level the scatter is 0.52 with the break and 1.88 without. On the survey's pages none of the five stars searched
(WASP-148, HD 191939, TOI-201, TOI-1266, TOI-1408 with b and c out) has such a peak: an empty list is the result.

*The system page* was rearranged on 2026-12-09: report buttons first, then orbit, star, a card per planet (the fit as
a folded light curve, `globalFold`; one table of fitted, derived and timing values beside the catalogue's, copied as
LaTeX or Markdown; O−C with orbit numbers on the top axis and the three table companions of lowest χ², plus the group
nearest to each known planet), Search and Follow-up. Derived values (`derivedOf`: radius, semi-major axis,
equilibrium temperature, insolation, and with the catalogue's mass density, gravity and K) take each input to the
ends of its 68% interval in turn and add the changes in quadrature; correlations between inputs are not carried, and
the catalogue mass's error is not included. Checked by hand in the browser on TOI-1408, WASP-148, HD 191939, TOI-216
and WASP-12 at 1100 px and on WASP-148 at 375 px: every button opens its target (the analyzer with the published
times, with the archive's velocities, the planner with the survey ephemeris, the planet pages in a built copy),
the copy buttons give a `tabular` and a Markdown table, no console errors. `test/layout_check.py --only survey`
passes at 390, 768 and 1440 px (the list and WASP-148). No other Playwright check visits this page.

The O−C figure overlays the
companions of the look-up table (`ttvModeCurve`, see [the table's guide](ttv-table#step-2-which-companions)).

**Requests to outside services** (`src/core/retry.js`, `test/retry.test.mjs`, 6 checks; Python `_http`,
`python/tests/test_retry.py`, 4): a request is tried at most three times (never more than five), each try with
its own timeout; 408, 425, 429 and 5xx are tried again, for MAST also 404 and an answer still "EXECUTING"; any
other status is final at once. Checked with a stand-in fetch (failures then success, a status that is final, the
limit reached, the waits). Not checked against a real outage.

**Added on 2026-12-12: the star first, velocities, the long baseline** (`tools/survey/system.mjs`; plan in
`docs/ARCHIVE.md`).

*Joint transit + velocity fit* (`jointFit`, `src/core/surveyfit.js`; `test/surveyfit.test.mjs`, reference
`test/make_jointfit_reference.py`: batman, radvel and scipy's least squares on the same simulated data, 12 transits
and 60 velocities in two sets of an e = 0.3 planet). Every parameter lies within 0.17σ of the reference and every
uncertainty within 12% of its (Rp/R★, i, P, mass, √e cos ω, √e sin ω, e, ω, K); the truth lies within 2.5σ; with
noise only the mass is an upper limit (K < 26 m/s at 95%). 557,379 likelihood calls, 15 min. Rp/R★, P and T0 are
bounded at 10σ of the transit-only fit; without those bounds the same fit stopped at its 600,000 calls unconverged.

Real hosts through `system.mjs` (TESS only; the catalogue's values are the NASA archive's default rows, not a
literature review):

| Planet | Velocities used | K (m/s) | Mass (M Jup) | e | Catalogue | Converged |
|---|---|---|---|---|---|---|
| HD 80606 b | 248 in nine sets (Gaia's 19 among them), 38 in transit left out; one TESS transit | 468.7 ± 1.1 | 4.14 ± 0.21 | 0.9312 ± 0.0003, ω 301.3 ± 0.1° | K 469.2, 4.164, e 0.93183 | yes, 11.5 min |
| WASP-148 b | 114 (SOPHIE), 2 in transit left out; c as a velocity signal, K 23.8 m/s | 29.2 ± 1.8 | 0.281 ± 0.020 | 0.13 ± 0.04 | K 30.1, 0.287, e 0.208 | yes, 15 min |
| WASP-12 b | 46 in three sets (SOPHIE, ESPRESSO), 61 in transit left out; 31 of 121 transits | 225.0 ± 4.4 | 1.399 ± 0.033 | < 0.028 (95%) | K 219.9, 1.47, e 0.0447 | yes, 28.5 min |
| WASP-4 b | 111 in four sets (CORALIE, HARPS), 23 in transit left out; 43 of 127 transits | 232.4 ± 2.5 | 1.187 ± 0.024 | < 0.015 (95%) | K 234.6, 1.2, e 0.0053 | yes, 28.5 min |
| TOI-2202 b | 21 (HARPS); c left out by the rule (21 velocities, no conjunction time) | 92.3 ± 12.7 | 0.93 ± 0.13 | < 0.11 (95%) | K 90.7, 0.904 | yes (12 min); with c as a velocity signal (the earlier rule): 102.6 +7.5 −29, not converged in 30 min |

With all 121 and 127 transits the joint fits of WASP-12 b and WASP-4 b stopped at 30 min unconverged; the joint fit
now takes at most 20,000 light-curve points (`JOINT_FIT_DEFAULTS.maxPoints`), the transit-only fit keeps them all.
The velocities taken during a transit are left out (no Rossiter-McLaughlin model). WASP-4's three CORALIE sets
scatter by 67 to 141 m/s about the fit (HARPS: 7.7 m/s) and are absorbed by their jitters; why is not looked at.

Gaia's epoch velocities were left out for WASP-148, TOI-2202, WASP-12 and WASP-4 by the rule (K_expected √(N/2) /
σ under 1) and entered for HD 80606. Not checked: HD 80606 b's e is 2σ under the catalogue's with one TESS transit and
no Spitzer or ground-based transit; a companion as a velocity signal with 21 velocities leaves the fit unconverged
(TOI-2202), so the rule for when a companion enters (five velocities left over) was too generous. Since 2026-12-13 a companion also needs velocities of its own beyond the ten for the transiting planet's eccentricity: 5 with a conjunction time, 15 without (`minForTimed`, `minForUntimed`); one left out is counted in `rv.others_left_out` and named in the warnings. Its signal then sits in the jitter, so the transiting planet's K is not corrected for it. The thresholds are a choice checked on this one system, not calibrated on a sample.

*Long baseline* (`baselineAnalysis`; `test/survey.test.mjs`, reference `test/make_baseline_reference.py`, numpy).
WASP-12 b, 121 TESS times and 106 from eleven papers over 14.9 yr: dP/dt −30.96 ± 0.89 ms/yr, equal to numpy's
weighted least squares (−30.96 ± 0.89, ΔBIC −1202), within 2σ of Yee et al. 2020 (−29 ± 2) and Wong et al. 2022
(−29.81 ± 0.94), at least 10.4σ without any one paper; Q′★ 1.7 × 10⁵ (Yee et al.'s rate gives their 1.75 × 10⁵).
WASP-4 b, 127 TESS and 75 literature times over 18.9 yr: −4.94 ± 0.40 ms/yr (ΔBIC −148), flagged; not compared with a
published rate here, and for this star the acceleration along the line of sight has been proposed as the cause, which
the times alone cannot tell from decay. Injections over 12 years in three sets: a constant period gives −0.4 ± 1.5
ms/yr and no flag; −50 ms/yr is recovered as −48.3 ± 1.5; a 2-minute clock offset of one set bends the times by 17.5σ
and is not flagged, because the curvature is gone without that set. Over the pilot's 4,645 planets and candidates (183
with times beyond TESS) 30 are flagged, 8 of them as decay candidates; none but WASP-12 b and WASP-4 b has been looked
at.

*Timing shifts* (`timingShifts`; same test): every third transit timed, two sinusoids of 12 and 3 min injected, a
third of the times poor: periods 36.95 and 11.01 epochs recovered (37 and 11), the worst error of the curve at an
untimed transit 1.2 min. Under 20 times no curve is fitted (eight numbers; WASP-148 b's 12 times were over-fitted).

*The star in the fit.* The per-host fits now take the SED radius and a limb-darkening prior from the SED temperature
(WASP-148: R★ 0.916 ± 0.029 against the catalogue's 0.912; u = 0.415, 0.141 in the TESS band in place of 0.35, 0.25).
The effect on Rp/R★ over a sample has not been measured.

*Further photometry* (`stars.mjs --more`, 200 hosts, 197 clean fits). Observed minus the fitted model, median
(scatter) in mag: APASS B −0.056 (0.083), V −0.050 (0.037), g −0.063 (0.053), r −0.035 (0.042), i −0.066 (0.045);
Gaia's synthetic Johnson B −0.053 (0.039), V +0.017 (0.014), SDSS u +0.003 (0.125), g −0.053 (0.018), r −0.025
(0.019), i −0.035 (0.010), z −0.044 (0.011); GALEX NUV +0.22 (0.60, 72 stars). The fitted bands are within 0.022.
None of the new bands is fitted: the offsets of 0.04 to 0.05 mag with a scatter of 0.01 to 0.02 in the synthetic g, i
and z are a difference of scale that is not understood (our passbands and zero points, or the models' blue flux).
The rules of the catalogues are checked in `test/sed.test.mjs` (the synthetic V of HD 209458 equals Tycho-2's V
within 0.03 mag). Pan-STARRS1 was not tested (no star faint enough).

#### Added on 2026-12-14: one planet in two passbands

A planet observed by TESS and by Kepler or K2 is fitted with all its transits in one model: one Rp/R★, inclination,
period and T0, limb darkening of each band under its own prior, a/R★ from Kepler's law (`buildProblem`'s bands,
`globalFit`'s `also`, `tools/survey/multifit.mjs`). Reference: `test/make_multiband_reference.py`, transits simulated
with batman as a TESS-like mission (120 s, 900 ppm, 11 transits) and a Kepler-like one eleven years earlier (1,765 s
exposures, 150 ppm, 14 transits), fitted by scipy's least squares; `test/surveyfit.test.mjs`, section 7.

| Check | Result |
|---|---|
| The model of each band against batman's at the true values | 0.006 ppm (120 s) and 4.1 ppm (1,765 s exposures, 21 samples against batman's 301); with the other band's coefficients 177 ppm |
| Ten parameters against least squares | all within 0.19σ; uncertainties 0.94 to 1.04 of its (T0 is quoted at another epoch: value compared, error not) |
| χ² of each band | 5,017.4 and 407.2 (reference 5,019.0 and 406.3) |
| True values | all within 0.7σ |
| Period from TESS alone and from both | ± 2.4e-6 d and ± 1.5e-7 d |
| Sampler | converged, 303,986 calls, 143 s |

batman averages a long exposure over samples that include both of its ends, so 21 samples act as an exposure 5% longer
and differed from our midpoint samples by 50 ppm at ingress; with 301 samples the two agree to 4 ppm. On real data,
K2-237 b (29 transits in each of K2 and TESS): each mission alone gives Rp/R★ 0.1193 ± 0.0010 (K2) and 0.1174 ± 0.0011
(TESS), 1.3σ apart; together 0.11899 +0.00090 −0.00085 and the period to ± 2.1e-7 d, converged in 14 min. Not compared
with a published value. Not modelled: light of another star that differs between the missions' apertures (the fit has
one Rp/R★; a difference over 3σ between the missions' own fits is written as a warning), spots, and a planet whose own
light, moon or N-body light curve is fitted (plain transits only). The fit was run on this one real planet; the 41
that qualify among the hosts packed so far have not been run.

### Transit search (periodogram)

`transitSearch` (`src/core/transitsearch.js`; run on TESS by `tools/tess/search_tess.mjs`; for scripts and pages
through `src/core/searchapi.js`: the Photometry page's "Search for transits", the MCP tools `transit_search` and
`transit_characterize`, Python's `esl.transit_search` and `esl.characterize_transit`) is a
transit periodogram after github.com/pearsonkyle/Exoplanet-Transit-Periodogram (a limb-darkened template fitted by
linear least squares, its SNR the statistic), with these parts for real data: per-segment white noise from first
differences; β(D), the correlated-noise factor on the transit's own time scale (MAD of binned means at four bin
offsets; Pont et al. 2006, Winn et al. 2008), in every SNR; box scans by cumulative sums over binned folds, durations
from the period and stellar density; SDE against a running median in log period; refinement with the template;
vetting (odd/even, a secondary eclipse, depth consistency, one transit carrying over half the SNR², the SNR with the
strongest transit left out); aliases P/2, P/3, 2P decided by the transits themselves; for seasons years apart, a per-season
(incoherent) spectrum, coherent refinement of its peaks, long periods from pairs of single events, and the cycle
count across the gap (P ± kP²/span) refitted and the alternatives within Δχ² = 9 named. A signal is accepted when
min(SNR, 1.5 × robust SNR) ≥ 7.1 and, under twice that, SDE ≥ 7.

Checks (`test/transitsearch.test.mjs`, 15; reference `test/make_transitsearch_reference.py`, astropy 6.0.1):
- *Against astropy's BoxLeastSquares* (one sector, a 1,000 ppm box at 3.7 d, 1,000 ppm white noise, astropy's
  durations): peak at 3.7017 d (astropy 3.7005), depth 942 ppm (980), white-noise SNR 21.3 (22.1); σ from first
  differences 996.8 ppm against the global 996.4; β 1.00 to 1.04 in white noise. The full search: 3.69937 d, T0
  within 0.007 d of astropy's, nothing else.
- *Realistic SNR*: 120 light curves with AR(1) correlated noise (400 ppm, 2 h) on 1,000 ppm white noise, depth fitted
  at the true ephemeris: real scatter of the depths 148 ppm, predicted (white × β) 146, white noise alone 49. In 12
  noise-only light curves no planet was found, while 12 of 12 best peaks would have passed SNR 7.1 with white-noise
  errors.
- *Aliases*: from 2P and from P/2 the search returns P (2.9000 d both ways); the search itself reports 2.90019 d.
- *A single 4 ppt dip* (alone SNR ≈ 35): not reported; best peak SNR 13.4, robust SNR 2.9, flagged.
- *Three planets* (900, 1,200, 1,800 ppm; 1.73, 4.31, 9.12 d; two sectors): all three, nothing else, 6 s.
- *Two seasons 1,100 d apart*: 4.213704 d (true 4.2137), no other cycle count within Δχ² = 9; two transits a season
  3,000 d apart (9.137 d, ρ★ 0.3): the true count found (9.13697 d) and the next one (9.16491 d, SNR 25.8 against 26.0)
  named. Before the mid-time was held at the middle of the data during refinement, two of three such light curves
  ended one cycle off.
- *Workers*: the spectrum in four frequency ranges, merged, equals the whole (14,283 periods).
- *Cycle counts with one transit a season*: two transits a season 3,000 d apart settle the count (9.13697 d, no
  alternative within Δχ² = 9); with one a season the best (8.25844 d) is taken and four others are named and flagged.
  The refinement maximises the white-noise Δχ², with β scaling only the significance: maximising the β-scaled SNR
  chose a 1-h template inside WASP-18 b's 2.2-h transit and let the period drift.

**Tests of an eclipsing binary.** Each signal's odd and even transits are fitted apart at period 2P, each with its own
depth and mid-time (a coarse scan of ±D/2 in steps of D/40, then D/800; the time and its error from a least-squares
parabola through SNR² within 9 of its peak); a difference over 3σ in depth (a binary found at half its period, two
unequal eclipses) or in time (eclipses not half an orbit apart: an eccentric binary) makes the verdict
"eclipsing binary?". Then every phase at least 1.5 durations from the transit is searched for a secondary eclipse
(steps of D/3); one of min(SNR, 1.5 × robust SNR) ≥ 7.1 deeper than a fifth of the transit is a star (a planet's dayside
is far fainter than its transit). Other planets' transits are masked first, or they would be read as this one's
secondary. Checks (in the same file, and `test/searchapi.test.mjs`, 9):
- Alternating depths of 3,000 and 1,800 ppm (found at half the 5.6-d period): depths differ by 20.9σ (1,771 and 2,998
  ppm), "an eclipsing binary at 5.5997 d?". Equal eclipses 0.49 of an orbit apart: odd − even −95.5 min, 19.8σ. Equal
  eclipses 0.40 apart (the search finds the full period): a secondary at phase 0.601, 95% of the transit's depth.
- A planet with a 300 ppm dayside (4% of its transit): its secondary found at phase 0.494, 213 ppm, SNR 10.6, and
  reported as the dayside, not a binary.
- Calibration: 150 simulated planets (SNR 10 to 80), (odd − even)/σ has an rms of 0.98 for depths and 0.95 for
  times; none flagged. In red noise the time test is conservative (rms 0.54; not tightened).
- A trend fitted through a transit dips under it: in 1,000 ppm noise a 1,200 ppm transit lost a fifth of its depth to
  the search's biweight. What is found is therefore measured again with its transits masked from the trend: 1,103 ppm
  against 1,139 ppm in the same light curve without a trend (template fit), within 6%.

**On real light curves** (each run through the MCP tool and Python's `esl.transit_search` on MAST's SPOC light curves):
- *TOI-270* (sectors 3 to 5, 44,415 points, 22 s in Python, 23 s on the Photometry page): c 5.66047 d SNR 55.1, d
  11.38038 d SNR 37.8, b 3.36014 d SNR 15.0, each matched to the catalogue and a planet candidate; odd − even within
  1.7σ in depth and time for all three, the deepest secondary 173 ± 80 ppm (d). Each vetted at its own ephemeris with
  the other two masked: within 1.5σ.
- *WASP-18 b* (sectors 2 and 3): a planet candidate; its secondary eclipse found at phase 0.496, 288 ± 45 ppm, against
  Shporer et al. 2019's 341 ppm from the same TESS data, 6% of the transit (so a planet's dayside, not a star).
  Before the refinement change above it was flagged as a binary (the short template's odd/even times).
- *TOI-2302.01*: odd − even mid-times −14.6 min, 18σ: "eclipsing binary?". *TOI-319.01*: odd − even depths 12.6σ.
  Both are flagged by the survey's own test below too.
- Not checked: how many real binaries the tests miss (no labelled sample of TESS binaries was run); grazing binaries
  with V-shaped eclipses (the template is a planet's: a V shape is not a test here); blends (a binary on a nearby star
  diluted to a planet's depth passes both tests: centroids and pixel-level tests are not made).

**TOI-270** (three confirmed planets; 7 SPOC sectors over 2,660 d, 137,264 points, β 1.00 to 1.16): found c 5.66049 d
SNR 83.1, d 11.37969 d SNR 51.5, b 3.36016 d SNR 25.8, nothing else; 50 s on 8 threads (4 iterations of 132,926 trial
periods, three seasons). d against the archive's 11.38194 d, which is stale: Kaye et al. 2022 give 11.37957 d; refitted
from the archive's ephemeris the archive's d has SNR 17.2 and inconsistent depths, i.e. the wrong cycle count.

**TOIs** (14 SPOC planet candidates, Tmag 9.5 to 15.3, ExoFOP's sectors; `--sectors`, P ≤ 30 d, two signals sought;
ExoFOP's "Planet SNR" is from the pipeline run that alerted the TOI, which the table does not identify, so the
comparison is approximate):

| TOI | Tmag | P (d) | ExoFOP SNR | ours | robust | β | |
|---|---|---|---|---|---|---|---|
| 4318.01 | 10.4 | 1.13436 | 8.0 | 8.0 | 7.7 | 1.00 | |
| 4508.01 | 11.8 | 3.46728 | 9.4 | 12.9 | 12.2 | 1.00 | |
| 2075.01 | 11.1 | 4.79819 | 9.0 | 11.0 | 10.2 | 1.07 | |
| 6683.01 | 15.3 | 3.85667 | 12.6 | 13.8 | 12.7 | 1.05 | |
| 4576.01 | 10.2 | 10.48352 | 12.3 | 14.8 | 13.1 | 1.45 | three sectors a year apart |
| 3175.01 | 13.7 | 1.65464 | 20.8 | 30.3 | 29.4 | 1.14 | |
| 2389.01 | 13.4 | 2.33724 | 24.7 | 29.4 | 28.3 | 1.12 | |
| 309.01 | 12.4 | 6.15735 | 37.7 | 49.6 | 44.0 | 1.04 | |
| 4077.01 | 12.9 | 5.56807 | 27.4 | 36.7 | 34.3 | 1.15 | |
| 6027.01 | 13.9 | 2.84013 | 30.9 | 40.5 | 37.6 | 1.62 | |
| 2782.01 | 13.4 | 4.86826 | 75.0 | 86.3 | 80.8 | 1.27 | and a second signal, 6.51687 d, SNR 79.2, 3.8% deep, odd/even 3.3σ: not a TOI; not checked |
| 7703.01 | 12.1 | 2.15221 | 174.4 | 190.6 | 184.8 | 1.00 | |
| 370.01 | 13.5 | 4.04637 | 52.7 | 73.1 | 69.8 | 1.18 | |
| 4228.01 | 13.5 | 6.01675 | 12.9 | 19.4 | 16.7 | 1.30 | ExoFOP 6.0222 d (QLP sector 7, SPOC 61, 4 years apart): not one of our cycle counts; our fit at ExoFOP's ephemeris SNR 15.3 |
| 2123.01 | 9.5 | — | 18.8 | 6.5 at its ephemeris | 4.5 | 2.95 | not found: the star's correlated noise on 2 to 8 h is 2.5 to 4.6 times white after our flattening |

13 of 14 at ExoFOP's period (one off by 0.09%, see the table), ours 1.0 to 1.46 times ExoFOP's SNR (median 1.22). Ours
is the SNR of the depth with its error inflated by β, so it is the lower of the two only where β is large (TOI-2123);
elsewhere ExoFOP's values are probably from fewer sectors (not checked). The first run of this batch found three more
problems, now fixed and tested: a single event (robust SNR 3.3) was accepted as a second planet (acceptance now uses the
robust SNR); TOI-4576.01 (SNR 14.8 at its ephemeris) was missed because the coherent refinement of a per-season peak
looked only one coarse step either side and noise pairs from the long-period pair search outranked it (now the peak's
whole width, and peaks taken by SDE, the pairs' SDE against all pair trains); a synthetic SNR-72 planet was rejected
for SDE 6.7, its harmonics filling the spectrum (the SDE gate now stops at twice the SNR threshold).

Not checked: the flattening against SPOC's (TOI-2123 suggests a shorter window or a GP would find more); detection
completeness by injection on real light curves; periods over 30 d on real data (the pair search is tested only on
synthetic light curves); single-transit candidates (by design never reported).

### Neural vetting

Two small networks, trained by code that runs in the browser (plan and decisions: `docs/ML.md`), join the transit
search as an option. The **event network** scores one dip between 0 and 1; the **alias network** says whether a
signal's true period is the one shown or 1/2, 1/3, 2 or 3 times it. The network and its trainer are
`src/core/nn.js` (partial convolutions that sum over data only, so a gap is not a flux of zero; pooling; dense
layers; the backward pass; Adam) and `src/core/nntrain.js` (workers each make their own examples and return a
gradient; the page sums them). Training sets come from `src/core/mlsets.js` (a dip binned in units of its trial
duration with a mask of the empty bins; nine folded views of a signal; injected transits; rebinning, gaps, thinned
sampling); `src/core/vetnet.js` applies a model to a fitted signal. The shipped models are `public/ml/event.eslm`
(21,034 parameters, 86 kB) and `public/ml/alias.eslm` (172 kB), written by `tools/ml/train_event.mjs` and
`tools/ml/alias.mjs`.

Checks of the network (`test/nn.test.mjs`, 6; reference `test/make_nn_reference.py`, an independent numpy
implementation):
- *Forward pass*: two networks (pooled to a vector; flattened with position kept), five sequences each (no gaps,
  gaps wider than the kernels, missing ends, one point, no data): logits equal numpy's to 3.6e-15 in float64 and
  3.7e-6 in float32; the loss to 6.7e-16.
- *Backward pass*: all 2,130 derivatives equal numpy's central differences of its own loss to 1.3e-8 (largest
  derivative 36.6).
- *Model file* (`.eslm`): written and read back with the same weights, outputs and meta; a cut file is refused.
- *Workers*: the gradients of the parts of a batch add up to the batch's (1.9e-6, float32 vectors); three workers
  sharing each batch learn what one does (99.7% and 99.7% correct on 2,000 new sequences).
- *Training on the mask*: dips of 3σ a point with data against noise and against the same dip written under a gap:
  after 700 batches of 32, 97.9% of dips found, 99.8% of noise and 99.5% of dips under gaps rejected.

Checks of the training sets (`test/mlsets.test.mjs`, 5):
- *Event window against analytic limits*: a central transit of a uniform star (P 5 d, a/R★ 12, k 0.1): depth
  10,000.00 ppm (k²); width at half depth 3.287 h against P/π asin(1/(a/R★)) = 3.187 h, within one bin (0.329 h).
- *Scale*: in white noise, flux over the window's scale has scatter 1.001 (2 min), 0.988 (20 s), 0.975 (10 min).
- *Gaps and cadence*: a gap masks its bins and leaves the others unchanged; with 30-min exposures 42 of 64 bins have
  data and equal the model averaged over the exposure to 39 ppm of 10,000.
- *Injections*: T14 of 500 drawn planets equals the value from the period and the stellar density to 8e-14.
- *A network trained from scratch* on 48,000 injected events in synthetic noise, threshold at 1% false alarms:
  recovered 79% at SNR 4–6, 93% at 6–8, 97% at 8–12, 100% at 12–30 (SNR of one transit).

Checks of the models in the search (`test/vetnet.test.mjs`, 5): the alias views of a noise-free planet show what
they should (at 2P the dip is also half an orbit on; at P/2 only every other epoch has it; at P/3 one in three); of
24 simulated planets shown at a third of their period the search's rules bring back 0 and the rules followed by the
network 24, with nothing lost at P or 2P and the SNR never lower; a model for another task is refused; a planet's
transits score 1.000 (median of 8) and the same ephemeris half an orbit on 0.045; the search with the networks finds
the same planet with a score for every transit. The Classifier page's alias pieces (`test/vetnet.test.mjs`, 4 more): `ALIAS_SPEC` is the shipped model's architecture; a
confusion matrix written by hand is counted as written; 300 examples of the page's maker in simulated noise draw
every class and the shipped network names 99.0% of them; the page's demonstration signal is shown at the period and
SNR asked. On the page, 100 steps of training on simulated noise (3,200 examples, 4 s) give 91.6% on 3,000 new
signals, against 98.8% for the shipped network on held-out stars.

**Real light curves.** 297 hosts of transiting planets with TESS 2-min light curves (569 sectors, MAST, fetched by
`tools/ml/fetch_lc.mjs`; in the data repository as the source `ml-tess-lc`), split by star: 93 held out (TIC ending
in 7, 8 or 9), never used in training. Transits are injected into the raw light curve before it is flattened, with
the known planets' transits cut out.

*Architectures and training data* (`tools/ml/experiments.mjs` → `tools/ml/experiments.json`; 160,000 training events
each; recall at 1% false alarms). Trained on real light curves, tested on held-out stars:

| Network | Injections, all | SNR 4–6 | 6–8 | 8–12 | 12+ | Real transits (2,405), all | SNR 4–6 |
|---|---|---|---|---|---|---|---|
| mask-aware, position kept (shipped) | 77.0% | 62.0% | 85.7% | 94.5% | 98.3% | 92.5% | 83.1% |
| 2018 convolutional network | 66.2% | 40.6% | 72.2% | 88.3% | 97.1% | 90.6% | 64.9% |
| 2018 dense network | 60.2% | 29.6% | 61.9% | 84.1% | 95.9% | 91.4% | 70.1% |

Trained on white noise only, as in 2018, the networks recover 33 to 38% at SNR 6–8 on injections into real light
curves: the training data matter more than the architecture. What helps in the architecture is keeping the position
of each bin (flattening instead of pooling to a vector) and the channel that says how many points a bin holds; the
partial convolution's mask made no measurable difference on these sets. With half to three quarters of the bins
dropped at random the new network is no better than the 2018 ones.

*The shipped event model* (`tools/ml/train_event.mjs` → `tools/ml/event.json`; 240,000 injections into the training
stars and 80,000 into synthetic noise, with gaps, 2, 10 and 30 min cadences and thinned sampling), at 1% false
alarms:

| Test set | AUC | SNR 2–4 | 4–6 | 6–8 | 8–12 | 12+ |
|---|---|---|---|---|---|---|
| Injections in held-out stars (16,000) | 0.971 | 37.4% | 63.6% | 87.0% | 94.7% | 98.4% |
| Real transits of held-out stars (2,412) | 0.984 | 25.5% | 81.8% | 98.0% | 100% | 100% |
| Injections, half the bins dropped (16,000) | 0.911 | 12.1% | 30.1% | 55.6% | 77.3% | 89.3% |

*The alias network* (`tools/ml/alias.mjs` → `tools/ml/alias.json`): on injections into held-out real light curves,
shown at the true period or at 2, 3, 1/2 or 1/3 of it, the network names the true period in 98.8% against 85.0% for
the search's rules. By presentation the rules get 99.6% (P), 94.5% (2P), 94.4% (3P), 92.8% (P/2) and 0.0% (P/3:
they have no case for a peak at a third of the period); the network 98.9, 98.4, 99.7, 97.9 and 98.9%. On the real
confirmed planets of the 93 held-out stars (`tools/ml/alias_real.mjs` → `tools/ml/alias_real.json`; 69 planets,
1,602 presentations): as observed, rules 76.9%, network 100%, rules then network 100%; with noise added to SNR 12,
78.5%, 99.8%, 99.8%; to SNR 8, 77.1%, 98.2%, 98.7%. A correct period was never changed. In the whole search of those
sectors the outcome is the same with either (133 of 147 planets found, 1 at an alias, 13 missed): the search rarely
ends at an alias in the first place, so the network's gain there is in the cases the rules have no rule for.

**The periodogram without aliases** (`cleanSpectrum` in `src/core/searchapi.js`: the search's last periodogram, the
transits of every signal found taken out, with the signals' own peaks kept; `test/searchapi.test.mjs`, two checks:
two simulated planets, 34 alias peaks listed, the strongest peak away from the planets falls from SNR 22.0 to 5.0
and the median from 6.2 to 3.3). On the held-out sectors (`tools/ml/clean_spectrum.mjs` →
`tools/ml/clean_spectrum.json`; 140 sectors with 143 signals found): peaks above SNR 7.1 that are not a signal,
14,141 before and 438 after; sectors with any such peak, 136 before and 12 after. The 438 are in 12 sectors where
something else stands in the light curve once the found planet is out (LHS 1140, HD 191939, TOI-4641, HD 3167,
HAT-P-25 and others): a second planet under the threshold, stellar variability or systematics; they are left
because they are not aliases. Two peaks before cleaning sat within 1% of a known planet that the search did not
report (WASP-132 c, 1.01 d, in sectors 11 and 38): 7.13 d / 7 = 1.019 d is within 1% of it, so these are
read as the seventh harmonic of WASP-132 b and go with it; WASP-132 c itself is not detected in either sector.

**Open TESS candidates, end to end** (`tools/ml/toi_e2e.py` → `tools/ml/toi_e2e.json`, through the Python package:
MAST → `esl.transit_search(network=True)`). Twelve hosts of candidates the TFOP working group lists as PC (Tmag
under 10.5, periods 1 to 12 d, depths 300 to 5000 ppm; six with two or more such candidates, six single, newest
first), at most three sectors each, 20 such candidates among them:
- 8 of the 20 were found blind at the TOI's period (and TOI-2104.03, outside the selection), none at an alias, all
  "planet candidate" except TOI-2104.03 ("single event": one transit carries 57% of its SNR²). The alias network
  read every one as P (probability 0.997 to 1).
- 12 were not found. Six of them have SNR 7.9 to 10.8 at their own ephemerides (TOI-7504.01/.02, 4499.01/.02,
  4647.02, 7926.01) in sectors one to two years apart, where the blind search's acceptance (SNR that survives losing
  the strongest transit, and SDE 7) did not pass anything; three of TOI-2104's are at SNR 5.7 to 6.2, under the
  threshold; and in two stars (TIC 4206066 = TOI-7930, TIC 264626874 = TOI-7928, both with sector 98) the five
  signals allowed were all taken by dips of 2 to 13% with two to eight events, every one given "eclipsing binary?"
  (odd/even depths 27σ to 800σ apart), which hid the candidates. Whether those dips are a blended binary or
  systematics of the newest sectors was not looked into.
- No signal that is not a TOI was a planet candidate: the 10 are those eclipse-like dips. Nothing new was found.
- The event network's scores follow the SNR of one transit: the candidates with one transit at SNR 4.7 to 8.3
  (TOI-4647.01, 3485.01, 2104.03) have median scores 0.98 to 1.00; those with one transit at SNR 1.3 to 3.2 (found
  from 12 to 60 transits) have medians 0.15 to 0.65. So `ml.scorable` (one transit at SNR 4 or more) now says when
  the scores mean something, and the page marks the others "shallow" instead of doubtful. The deep eclipse-like dips
  score 1.00: the event network tells a dip from noise, not a planet from a binary or a ramp.
- The periodogram without aliases: where signals were found, the strongest peak away from them fell (14.6 → 6.3 for
  TOI-3485, 11.9 → 9.5 for TOI-4647, 11.3 → 8.2 for TOI-7922); where the eclipse-like dips were not all taken out
  it stayed high (384 → 321, 1198 → 1042).

**In the browser.** The Classifier page (`analyze/classifier/`) trains the event network on the page's pack of 24
real TESS sectors (`public/ml/carriers.bin`, 3.1 MB; 24 stars) or on simulated noise, then validates it: every fourth
light curve (6 stars) is kept out of the training, and 12,000 new examples are made from those (or from new simulated
noise), with the SNR of one transit drawn from 2 to 40. The page shows the recovery at 1% false alarms against that
SNR as a curve with 95% Wilson intervals (`wilson` and `recoveryBySnr` in `src/core/vetnet.js`; `test/vetnet.test.mjs`:
the intervals equal scipy's to 6e-6, and a set made by hand is counted as made), the same as a table, how the SNR is
calculated, and saves the figure and its numbers (CSV). SNR there is depth × √(points in the transit with data) ÷
(σ × β): σ the white noise of one point of the flattened light curve, β the excess of the scatter of averages over one
transit duration above white noise (`eventSample` in `src/core/mlsets.js`). A run in the Browser pane: 1,500 steps of
64 (96,000 examples) on 18 light curves in 198 s on six workers; on the 6 held-out stars 10% recovered at SNR 2–3
(8–13%), 51% at 4–5 (46–55%), 83% at 6–7 (78–87%), 93% at 8–10 (90–95%), 98% at 10–16, 100% at 16 and over (99–100%).
The page and the Photometry page's search card (network
switch, score column, "Hide the aliases of the signals found") were checked at 375×812, 852×393, 768×1024 and
1600×900: no sideways scroll of the page, no wrapped button, nothing off the screen; the signals table scrolls in
its own frame on narrow screens.

**Through the tools.** Training and validation outside the page are `trainEventModel` in `src/core/vettrain.js` (one
thread; the page's workers use the same example makers, split and counting): the MCP tool `classifier_train` and
Python's `esl.train_classifier` (250 steps on simulated noise in a few seconds, then the model scores a search:
`mcp/test.mjs`, `python/tests/test_transits.py`). A model of the user's goes into the search as MCP `event_model`,
Python `network=path`, and "Use my own model" on the Photometry page's search card (an event model scores
the transits, an alias model checks the period; any other file is refused with the reason; MCP has `alias_model` too). MCP `transit_search` / `transit_characterize` with `network: true` (`mcp/test.mjs`;
56 pass), Python `esl.transit_search(..., network=True)` / `esl.characterize_transit` (`python/tests/test_transits.py`; 10 pass), and the examples `python/examples/11_first_transit_search.py`,
`12_multi_planet_search.py` and `13_network_vetting.py`, each with its own checks (all pass on WASP-121 sector 7
and TOI-270 sectors 3 to 5).

`test/layout_check.py` has the Classifier page (390, 768 and 1440 px: pass; 94 of 94 with the rest of the site), and
the built site holds the page and the four `ml/` files in its service worker's list.

Not checked or not built: `tools/uiaudit.mjs` was not run (Node Playwright is not installed here); the offline
check's page list does not include the Classifier page; training in a browser other than the pane's Chromium; solo events (`findSingleEvents`), classes
beyond transit / no transit, calibrated scores and a blind survey are not built; the scores are not a planet
probability (no centroid or contamination information); the network was trained and tested on hosts of known
transiting planets, which are brighter and quieter than a typical TESS star; the Validation tab does not quote
these numbers yet (no topic in `tools/validation/project_reference.mjs`).

### Periodic signals in the timing residuals

Under the O − C plot the Timing tab runs `timingPeriodogram` (`src/core/periodogram.js`): a generalised
Lomb-Scargle periodogram of the times minus the ephemeris, a sinusoid at the strongest peak, the periodogram of
what is left, a second sinusoid, and a comparison by BIC. A sinusoid is recommended only when its peak is
significant (false-alarm probability under 1%, Baluev 2008) and it lowers the BIC, because the BIC alone
prefers a sinusoid in 58% of signal-free lists. Transit epochs are a lattice, so there is a true Nyquist limit
at two lattice steps; the search runs from there to twice the span.

Checks (`test/periodogram.test.mjs`): power against astropy to 4e-11 of the peak over 20,788 values and four
normalisations; false-alarm probabilities to 1e-14; fits at EXOTIC's periods agree in χ² to 6e-8; on
signal-free lists the false-alarm rate is 8.5% at the 10% level and 1.0% at 1%; an injected 2-minute signal in
30 of 500 epochs is recovered in 93% of trials. On EXOTIC's 40-time example it finds 57.3 d, 2.78 ± 0.16 min.
The analytic false-alarm level trusts the error bars: with that example's unequal errors it calls a second
peak significant (9e-5) where a bootstrap gives 22%. The tab has a bootstrap button; it is not the default
because it takes seconds.

EXOTIC's `plot_periodogram`, for comparison: its second periodogram is computed from data that still contain
the first sinusoid (`ls` where `ls2` was meant); its `amplitudes` attribute changes between runs on the same
data; its false-alarm line assumes a narrower frequency range than was searched; the example's 3σ clip removes
14 of 40 transits because the timing signal itself is counted as outliers.

## Several epochs in one fit

A dataset can hold several epochs of the same planet: nights from the ground, orbits of a long space light
curve, or files from different observers. They are fitted together with one planet and orbit, so the period
becomes measurable, and a separate baseline per epoch:

```
flux_i = a1_s * exp(k_s * airmass_i) * transit(t_i)        s = epoch of point i
ln L   = sum over epochs of [ -chi2_s/2 + (1/2) ln(2 pi / sum_s m^2/sigma^2) ] + normalisation
```

Each `a1_s` is integrated out analytically with its own `U(0, 2)` prior, exactly as for a single light curve, so
it is never sampled. Each epoch with an airmass column has its own coefficient, stored as `a2@1`, `a2@2`, ...
(`epochKey` in `src/core/model.js`); these are the first namespaced parameters. A single light curve still uses
`a2` and gives the same likelihood as before. The information criteria count one normalisation per epoch.

Where epochs come from (Data tab): **Add file as another epoch** / **Add pasted as epoch** (`combineEpochs`),
**Transits** and **Every n-th orbit** in the simulator, and **Split into one epoch per orbit** for a light curve
longer than one period (`splitByOrbit`, using the System period and T mid at the moment of splitting). Epochs
can be removed one by one. The light curve plot folds on the period (the Fold button), and the posterior band
is drawn in the folded frame. With several epochs the default prior on P is uniform and lets the last transit
move by a quarter of its duration relative to the first.

Checks (`test/multiepoch.test.mjs`):

| Check | Result |
| --- | --- |
| ln L of three nights (two airmass slopes, one without airmass) vs Simpson quadrature over each a1 | differs by 9.5e-8 at ln L = 2468.49; the closed form subtracts sums of order 1e8, which sets that floor |
| ln L vs the sum of three single-epoch problems | agrees to 1e-9 |
| One epoch with an epoch index vs none | identical |
| Per-epoch normalisations at the truth (1.003, 0.97, 1.02) | 1.1σ, 1.7σ, 0.0σ |
| Period from a joint fit of five nights (orbits 0, 3, 10, 40, 41; T mid and P free) vs a second route: each night's mid-time from its own likelihood, then `fitEphemeris` | 2.1500198 ± 0.0000068 vs 2.1500198 ± 0.0000069 (0.00σ apart, error ratio 0.982); truth 2.1500082, 1.7σ away |
| Combining (date references, order, mixed airmass), removing, splitting by orbit, folding, simulating | pass |

In the browser a simulated four-night set (HAT-P-32 b preset, 1036 points, eight free parameters including P and
four airmass slopes) converged in 25 s with every truth inside 1σ to 1.2σ; adding, removing and splitting epochs,
the fold toggle and undo were exercised by hand.

Limits: one exposure time and one limb darkening band for all epochs (no multi-instrument fits yet); every
epoch shares T mid and P (no per-epoch mid-times, so no transit timing variations from the joint fit; fit the
epochs one at a time and use the Timing tab for that); epochs with dated and relative times cannot be mixed;
no real multi-epoch dataset has been fitted and compared with a published result.

## Start page, examples and looking up a system

The app opens on a start page (`src/ui/intro.js`): **Plan** and **Acquire** are marked as coming soon,
**Analyze** leads to a choice of data kinds (Transit, Radial velocity, Ephemeris, or all together) and then to a
system: typed in and looked up, or one of the worked examples. `?skipintro` in the address goes straight to the
app; the title and the Start button reopen the page. Below 1180 px the title reads **ESL**.

Parameters come from a snapshot of the NASA Exoplanet Archive `ps` table (every reference of every planet),
because the archive sends no CORS headers and a page cannot query it directly. `tools/build_catalog.py` writes
the snapshot to `public/catalog/` (an index plus 133 shards of about 110 kB; 40,414 rows, 6,470 planets, dated
in the index), and `src/core/catalog.js` reads it. In development `/nea/...` proxies to the live archive
(`vite.config.js`); that route is untested.

For each planet the reference with the most complete and physically self-consistent set is preferred over the
newest (`chooseParameters`): each reference is scored on completeness for the chosen kind of analysis, then on
checks, then on recency. The checks are Kepler's third law (reported a/R★ against P, M★, R★), stellar density
from a/R★ against M★ and R★, log g against M★ and R★, the impact parameter, the transit duration, depth against
(Rp/R★)², Rp/R★ against the radii, K against the mass, and the geometry. Whatever the chosen reference lacks
is filled in this order and labelled: derived from its own numbers, taken from another reference, derived from a
mix, assumed. The page shows every value with its source and label, the checks with their numbers, and a menu
of the other references with their scores; the same table stays available on the System tab. Priors start wide
(`suggestPriors`). The light curve shown after a look-up is simulated from the catalog values as a stand-in.

The scoring weights and thresholds are judgement calls, not calibrated. `test/catalog.test.mjs` checks the
formulas against astropy constants, the selection on hand-made references with planted inconsistencies, and a
few real systems (for HD 80606 b it picks Pearson et al. 2022 and reproduces Table 7). Over the whole snapshot,
1.6% of references that give a/R★, M★, R★ and P fail Kepler's law by more than 5σ. Times are used as the
archive lists them; time systems are not converted. One of the two Colab notebooks the gap filling was modelled
on could not be read (it needs a Google sign-in).

## Several planets, radial velocities and joint fits

`buildProblem` (`src/core/model.js`) now takes, besides the light curve:

- **planets**: a list of key suffixes. The first planet uses the plain keys (`rprs`, `per`, ...), planet c uses
  `rprs@c`, `per@c`, ... The light curve is the product of the planets' transits; limb darkening is the star's.
- **kepler**: a/R★ of each planet is not a parameter but `(G (M★ + Mp) P² / 4π²)^(1/3) / R★`, so photometry,
  velocities and timing describe one orbit (EXOTIC's joint and multi-planet fitters do the same).
- **rv**: velocity datasets. `v = γ_d + Σ_p K_p [cos(ω + ν) + e cos ω] + rvlin (t − t0) + rvquad (t − t0)²`,
  with `K = (2πG/P)^(1/3) Mp sin i / ((M★ + Mp)^(2/3) √(1 − e²))` (`src/core/rv.js`). Each dataset has its own
  zero point γ_d, integrated out analytically with a `U(−10⁵, 10⁵)` m/s prior exactly like the light-curve
  normalisation, and its own jitter `jit@rv<n>` added in quadrature, with the `ln σ` term in the likelihood.
- **timing**: mid-transit and mid-eclipse times of any planet, compared with `T mid + E P` (or the superior
  conjunction `+ E P`), E the nearest whole orbit.

In the app: the System tab has a planet selector with add and remove, the mass of each planet, and the
"a/R★ from Kepler's law" switch; the Data tab reads velocity files (time, velocity, uncertainty, optional
instrument column: each instrument becomes a dataset); the Fit tab chooses which kinds of data enter the fit;
the Timing tab keeps times per planet and lists eclipse times. Results give a block per planet.

The data panel switches between the light curve and the velocities. Observations are colour-coordinated: each
light-curve epoch and each instrument has its colour in the plots, the legends and the Data tab lists (on
exported white figures the colours are the cycle EXOTIC's combined figures use). Each observation has its own
bins in its colour under the overall bins. **View** sets the opacity of the points and of the model, and turns
bins and colours on and off. **Fold** puts the planet on show at phase zero; with several planets the other
planets' model is divided out of the light curve, and subtracted (with the trend) from the velocities.

### Rossiter–McLaughlin effect

With `vsini` (km/s) set, every planet in front of the star adds its anomaly to the velocities (`src/core/rm.js`,
switched on with "+ Rossiter–McLaughlin" in the System tab's velocity block): the shift of the flux-weighted mean
velocity of the uncovered light of a limb-darkened (Claret law, the fit's coefficients), solidly rotating star,
−∫occ I v dA / (F★ − ∫occ I dA), with v = v sin i★ (x cos λ − y sin λ) in the orbit's sky frame and λ (`lambda`,
per planet `lambda@c`) the projected obliquity in ellc's convention. The area integral is exact: the first moment
of the intensity over the occulted region is a line integral of the transit model's closed-form F(r) around it.
Checks (`test/rm.test.mjs`): 160 sky positions (three laws, Rp/R★ 0.01–0.2, inside, on the limb, ingress, egress,
four λ) against a 4000 × 4000 pixel sum (`test/make_rm_reference.py`): at most 1.0e-7 v sin i (8.9 ppm of the
anomaly), each within the pixel sum's own error; a uniform star against the exact −x_s k²/(1 − k²) to 3.5e-18; the
small-planet limit of Ohta et al. (2005) approached as k² (8.0e-4, 8.8e-5, 7.9e-6 at k = 0.03, 0.01, 0.003); whole
curves against ellc's flux-weighted velocities (`test/make_rm_ellc_reference.py`, `.venv-validation`) within 0.026 m/s
of 23–39 m/s for λ = 0°, 30°, −45°, 120°, where the opposite sign of λ misses by ≥ 5.3 m/s; a fit to 70 simulated
in-transit velocities returns v sin i = 4.97 ± 0.09 km/s (5) and λ = 30.0 ± 1.0° (30).

Options (`spec.rm`, the session's `"rm"` block, docs/FORMAT.md; all off by default): the spectrograph's own limb
darkening (`ld_law`, `ld`); `method: "ccf"`, what a Gaussian fit to the cross-correlation function measures
(Hirano et al. 2010, Boué et al. 2013, linearised to first order in the occulted fraction, with the correction for a
rotation-broadened profile that is not Gaussian; `beta` the local line's dispersion, `zeta` macroturbulence as a
Gaussian, `beta0` the measured out-of-transit width or modelled); exposure averaging of the anomaly (`exposure_min` per
velocity set or in the block, `supersample`); a catalogue v sin i as a truncated-normal prior (`vsiniPrior`); the
true obliquity from λ, i and i★ (`trueObliquity`). Checks (`test/rmccf.test.mjs`): against a brute-force disc integration
with Gaussian fits in scipy (`test/make_rm_ccf_reference.py`, 120 cases) β0 within 1.7e-4 and the CCF anomaly within
0.14%, 0.38%, 0.93%, 1.48% of its largest value at v sin i / β = 0.57, 1, 2, 4, where the first moment misses by 2.6%,
7.4%, 21%, 35%; exposure averaging within 0.051 m/s of a 4001-point average (the exposure itself moves the anomaly by
4.05 m/s). Limits: CCF form for the whole fit, not per dataset; Gaussian local lines; no differential rotation or
convective blueshift; the Keplerian part is not exposure-averaged; the planet is dark.

HD 80606 b, check fit (`test/hd80606rm.test.mjs`): the bundled velocities hold two partial transits, SOPHIE 2009
February 14 (28 of 48 points in transit) and HIRES 2009 June 5 (8 of 12), each night its own zero point and jitter; orbit
of the stored joint fit, but Rp/R★ = 0.1001 (Winn et al. 2009) because the TESS curve of that fit is diluted by
HD 80607 (its 0.0725 would inflate v sin i by about (0.1/0.0725)² = 1.9); limb darkening of 390–690 nm. Orbit fixed:
v sin i = 1.47 +0.22 −0.17 km/s, λ = 58 +16 −12°; orbit free under the joint posterior: 1.49 +0.22 −0.17 km/s, 57 +17 −12°;
CCF form with 10-minute exposures: 1.47 km/s, 57°. Hébrard et al. 2010 (λ = 42 ± 8°, v sin i ≈ 1.7 km/s, from the full
transit of 2010 January, which is not in the file): 1.1σ and 0.6σ away; Winn et al. 2009 (50 +61 −36°): 0.2σ. Agrees.
The published values were taken from the task notes, not re-read from the papers. (The earlier informal number,
2.23 km/s and 49°, used Rp/R★ from the diluted TESS fit and the TESS limb darkening.)

### Physical priors: stable orbits and period aliases

`spec.physical` (session `"physical"`, docs/FORMAT.md) adds prior constraints, each off unless named, tested before
any model is computed (`src/core/physical.js`): `crossing` (radial ranges of adjacent orbits do not overlap), `hill`
(Gladman 1993, eccentric coplanar pairs), `hill_spacing` (minimum separation in mutual Hill radii, Chambers et al.
1996 style), `amd` (Laskar & Petit 2017, coplanar), `roche` (periastron outside the star and the Roche limit
2.16 Rp (M★/Mp)^(1/3), Rappaport et al. 2013) and `megno` (a short variational integration per candidate, expensive).
A truncated prior changes Z: the sampler's Z is that of "this prior and a viable system"; runSession stores the prior
mass V that passes (20,000 prior draws) as `result.prior_volume`, with ln Z − ln V, the evidence of the renormalised
prior. Checks (`test/viability.test.mjs`, references `test/make_viability_reference.py`): Gladman against numpy on 200
eccentric pairs 2.2e-16, its circular limit 3.4640 … 3.4283 mutual Hill radii at μ = 1e-7 … 1e-3 (→ 2√3 = 3.4641);
AMD, C_c and β against numpy/brentq on 100 systems 1.9e-15; with a flat likelihood the sampler's ln Z with `crossing`
is −2.197 against the analytic ln V = −2.282 (scatter 0.15). Two planets in 30 velocities: ln Z = −161.69 (none),
−161.45 (crossing, ln V −1.44), −162.00 (hill, −2.54), −161.99 (amd, −1.82), all within errors of each other because
the data sit in the allowed region; `hill_spacing` 8, which excludes the true pair (6.4 R_H), costs 49 in ln Z.

Period aliases (`src/core/aliases.js`): `aliasScan` takes the transits seen, the coverage and a duration model and
returns the N for which P = S/N predicts no covered-but-missed transit (EXOTIC's rule in the owner's TOI-1873 analysis);
the sampler takes them as a categorical `nalias` with `palias` = S (P = palias/nalias), or one run per N
(`aliasRuns`, `combineAliasEvidence`). Checks (`test/aliases.test.mjs`, coverage from `test/make_alias_reference.py`):
TOI-1873 d allows N = 1, 2, 3, 4, 7 and the covered/missed counts of all N ≤ 25 equal EXOTIC's stored scan (its
README's "2 and 1 missed" for N = 5, 6 predates the FFI sectors: the stored scan has 3 and 2); on a simulated planet
with three transits 900 d apart the categorical run's p(N) (0.105, 0.895 for N = 2, 3) matches one run per N (0.117,
0.882 ± 0.028), and its ln Z matches theirs (3295.99 ± 0.18 against 3295.76 ± 0.16).

### EXOTIC's examples, reproduced

`test/exotic.test.mjs`. The references are EXOTIC 4.3.1 and pylightcurve 4.0.4 themselves, run by
`test/make_exotic_reference.py` (models, χ² on the example data, the fits EXOTIC stores with its examples) and
`test/make_exotic_fits.py` (EXOTIC's own fits of seeded single- and multiple-transit data). The example data are
in `public/examples/` and open from the start page.

| EXOTIC example | Check | Result |
| --- | --- | --- |
| models | transit model against pylightcurve's Claret-law model, five planets up to e = 0.93 | max flux difference 1.0e-7 |
| models | RV curve against EXOTIC's, after its Mp/M★ scaling | 1.1e-5 of K (1.7e-4 of K against its default forward difference) |
| models | mid-eclipse time against pylightcurve | under 1 s |
| `single_transit` | posterior against EXOTIC's `lc_fitter` on the same data | means within 0.25σ, widths within 15%; 1.8 s against 8 s |
| `multiple_transit` | five nights with airmass, nine parameters, against `glc_fitter` | means within 0.11σ, widths within 6%; 4.2 s against 57 s |
| `ephemeris` | 40 mid-times against statsmodels WLS, before and after the example's 3σ clip | T0, P and errors agree to 1e-6; 26 of 40 survive the clip |
| `multi_planet` | χ² of the three light-curve files and of the velocities at the injected truth | 45.11, 88.80, 190.58, 37.58: identical to two decimals |
| `multi_planet` | joint fit of three masses, trend and jitter against EXOTIC's stored fit | widths within 15%, best fit within 0.5σ; 0.7 s; planet d is an upper limit (95%: 3.6 m/s) |
| `radial_velocity` | HD 80606 b, seven instruments, four free parameters | K 469.6 m/s (paper 469.2), e 0.93157 (0.93183), ω −58.83° (−58.887°); zero points match EXOTIC's |
| `joint_rv_transit` | HD 80606 b: TESS + velocities + 4 transit times + 1 eclipse time | K 469.9, a/R★ 94.453, P 111.43681, i 89.242, e 0.93163 against Table 7's 469.22, 94.452, 111.436765, 89.24, 0.93183; 25 s |

Differences from EXOTIC that are deliberate:

- Mass ratio. EXOTIC scales the reflex motion by Mp/M★; the two-body value is Mp/(M★ + Mp). For the same
  velocities ESL's mass is higher by Mp/M★ (0.38% for HD 80606 b: 4.188 against 4.173 M Jup).
- Weights. ESL sums χ² over every measurement with the Gaussian normalisation. EXOTIC's `rv_fitter` averages
  reduced χ² over datasets, and its `joint_fitter` counts the light curve twice and adds the timing noise to σ
  linearly, so its error bars are not comparable with these; central values are.
- The HD 80606 velocities have χ² = 1555 for 264 points without jitter, so formal errors from this fit (as from
  EXOTIC's) are too small. Free the jitters to see honest ones.
- Stellar mass and radius are held at their values in these fits unless ticked, and the Results tab says so.

Not done: per-dataset limb darkening (all light curves share one band), the real TOI-1873 data in
`examples/toi-3planet` (32,000 points). Eclipses, phase curves, N-body and timing periodograms have their own
sections below.
The browser runs of these examples (0.6 s for the toy, 1.3 s for HD 80606 velocities, 15 s for the joint fit)
were driven by hand; the Playwright scripts do not cover them.

## The planet's own light: eclipses, phase curves and maps

`src/core/phasecurve.js` adds the planet's flux to the transit model: the eclipse, a phase curve
phased to mid-eclipse, and a brightness map in spherical harmonics to degree 3 whose odd terms show only in
eclipse ingress and egress (eclipse mapping, after github.com/pearsonkyle/Exoplanet-Mapping). A planet has it
when its `fpfs` is set (System tab, "+ eclipse & phase curve"); the likelihood is still `buildProblem`.
Parameters: `fpfs` (dayside surface brightness over the star's, so the eclipse depth is `fpfs × rprs²`, EXOTIC's
convention), `contrast`, `hotspot`, a second harmonic, or `y1m1 … y33` in map mode; optional ellipsoidal and
beaming terms; light-travel delay. The plot has a Phase view (the orbit folded, eclipse and transit enlarged)
and a Map view (brightness-temperature map, the hemisphere facing the observer, temperature against phase).

Checks (`test/phasecurve.test.mjs`, 40; `test/phasemodel.test.mjs`, 14): the 16 basis curves against direct
integration 4.6e-13; uniform eclipse against batman 4.9e-13 (circular), 2.5e-7 at e = 0.93; against starry
1.2.0 and jaxoplanet 0.2.0 5.6e-7 of the planet's flux; EXOTIC's phase-curve model outside transit and eclipse
5.0e-13; brightness temperature against scipy 1.6e-9; χ² through `buildProblem` identical to the model used
directly on all three example sessions. Differences from EXOTIC, on purpose: its eclipse ingress is that of a
body of radius `rprs·√fpfs` and starts late (up to 29% of the depth during ingress).

Examples (stored results open with them): WASP-43 b at 4.5 µm, one full orbit (6 free, 31,533 calls, 14 s in
the browser); WASP-43 b eclipse map of degree 1 from seven Spitzer visits (8 free, 55,708 calls, 49 s:
Fp/F★ 0.1513 ± 0.0029, day 1544 K, night 789 K); a simulated degree-2 map at JWST precision (9 free, 106,773
calls, 37 s). The Spitzer data are the already-detrended series of the Exoplanet-Mapping repository, binned;
instrument systematics are not modelled. Y1,−1 (north-south asymmetry) runs into its prior in both map fits,
and the page says so.

Positive planets (`test/phasepositive.test.mjs`): the planet's flux is always required to be ≥ 0 at every phase
(nightside included; minimum from 72 phases and a golden-section search, within 5.6e-11 of the depth of 100,000
phases). `phase.positive_map` (off by default) also requires the surface brightness to be ≥ 0 on the whole sphere:
exact for degree 1 and 2 (a trust-region solve), grid + pattern search for 3; against a numpy 0.25° grid polished by
Nelder-Mead on 120 random maps (`test/make_mappos_reference.py`) 2.2e-16, 1.6e-15 and 2.4e-12, none misclassified.
`phaseSummary(…, { requirePositive: true })` gives no temperatures or hot spot for an unphysical model. In harmonic
mode `positive_map` tests the degree-1 map of the curve, which forbids contrast > 0.8: stricter than physics.
WASP-43 b's stored map (y10 0.693) is negative on 8.4% of the sphere (smallest brightness −0.203 of the mean). Refitted
with `positive_map` (`PHASEPOS_FULL=1`, about 9 minutes; the stored example results were not regenerated): degree 1
holds y10 at the edge (0.568 +0.005 −0.008), bounds Y1,−1 to −0.03 ± 0.06 (unconstrained: 0.11 +0.22 −0.24) and loses
11.6 in ln Z (ln V = −0.63); degree 2 positive (y20, y21, y22 added) keeps y10 = 0.705 ± 0.034 with y20 = 0.17 ± 0.05,
Y1,−1 = 0.00 ± 0.06, and is 1.2 below the unconstrained degree-1 fit in ln Z (ln V = −1.22).

## Exomoons

`src/core/exomoon.js`: the union of the planet's and a moon's disc on a limb-darkened star, the pair orbiting
its barycentre, after the owner's `exomoon2.py`. Simplified parameters: `rmoon` (Rm/R★), `permoon`, `phmoon`,
optional `mmoon` and `imoon`; the separation follows from the moon's period and the planet's mass. The Moon
view of the plot isolates the moon's own dip, planet-moon eclipses and the planet's wobble; "Search for a
moon" runs a grid over period and phase with noise-only searches for the false-alarm rate.

Checks (`test/exomoon.test.mjs`, 37): two-disc kernel against scipy quadrature 6.5e-14; `exomoon2.py`
reproduced step by step to 1.3e-8; Pandora's whole light curves to 5.2e-6 (Pandora moves the barycentre on a
straight line); timing and duration variations within 2.4% and 0.5% of Kipping's amplitudes; an injected moon
found at S/N 26 while 100 noise-only searches reach 5.0. The `exomoon2.py` configuration itself is unbound
(2.4 Hill radii) and is flagged. The 3D view and the 2D fallback draw the moon on its orbit at the cursor time
(`src/viz/moonview.js`; separation equal to Kepler's third law to 7.5e-14 in `test/scene.test.mjs`). Example fit:
6 free, 62,950 calls since the sampler change (50,449 before).

## N-body dynamics

`src/core/nbody.js`: a Wisdom-Holman integrator in Jacobi coordinates (the same map as REBOUND's WHFast) and
IAS15, with transit and eclipse times by root finding, the star's radial velocity, sky positions for
photodynamical light curves, stability checks (Hill, AMD, a short integration, MEGNO), analytic TTV formulas,
and a grid search over a hypothetical perturber that scores each simulation against the mid-transit times
themselves. With `spec.nbody` set, `buildProblem` takes mid-transit times, mid-eclipse times, velocities and the
light curve from one integration; with all masses zero it is the Keplerian model. The Timing tab's Dynamics
block has the switch, the O − C against the integration, the stability findings, a "Chaos check (MEGNO)" button,
and "Search for an unseen companion" (a pool of Web Workers), which can add the companion as a planet and fit it.

Photodynamics: the integration outputs every body's position and velocity at evenly spaced nodes covering the
light curve (150 per orbit of the innermost planet, only where there are data); each planet's sky position is
interpolated (cubic Hermite) and passed to the transit kernel of `transit.js`, through the same exposure
averaging as Keplerian curves. `nbody.ltt` adds the light-travel time across the system (referred to the
barycentre: transits are seen a/c early, eclipses a/c late). `nbody.elements: "mean"` reads each planet's period
and T0 as the straight line through its simulated transits over the span of the data and finds the osculating
elements by iteration, so a planet's own ephemeris can be sampled together with a companion's mass.

Checks (`test/nbody.test.mjs`, 83; `test/nbodymodel.test.mjs`, 8; `test/nbodyphoto.test.mjs`, 24): transit
times against REBOUND 5.2.2 IAS15 1.3e-6 s (this IAS15) and 0.3 s (Wisdom-Holman at its defaults) on EXOTIC's
example system; positions equal to WHFast to 2e-12 AU; one planet equal to the Keplerian timing and RV models
to 3e-6 s and 2e-9 m/s. Photodynamical light curve of a strongly perturbed pair (1 and 2 M Jup at 10 and 20.3 d,
2819 points over 125 d, where the Keplerian curve is wrong by 12,049 ppm) against REBOUND IAS15 positions pushed
through batman's quadratic kernel: 0.008 ppm with IAS15, 57 ppm with Wisdom-Holman at its defaults and 14 ppm at
60 steps per orbit; with 30-minute exposures 0.004 ppm; with light-travel time 0.02 ppm against REBOUND at
retarded times. With zero masses the photodynamical curve equals the Keplerian one to 1.0e-9 of the flux.
Mid-eclipse times: 3.8e-8 s from REBOUND for 18 eclipses. MEGNO: 2.0004, 1.9955, 1.9987 on the example system
after 2000 outer orbits (REBOUND 2.0008, 2.0020); 1.997 in the browser on the bundled example. A likelihood call
with two planets and 2000 light-curve points takes 0.65 ms over 27 d (Keplerian 0.61 ms). The Wisdom-Holman map
dropped the transit at the epoch in 18 of 200 random systems; fixed (0 of 200, 0.112 s from IAS15).

Example: 72 simulated mid-transit times of a hot Jupiter with a 0.1 M Jup companion near 2:1. In the browser
the search ran 14,112 simulations in 7.6 s and the fit (companion's mass, period and phase free; the
transiting planet's T0 and period profiled out as a straight line) took 8,804 calls: 0.1035 ± 0.0068 M Jup
(injected 0.100). Sampling the transiting planet's own period and T0 as osculating elements did not converge in
150,000 calls; as mean-ephemeris elements it does (Node, `NBODY_FIT=1 node test/nbodyphoto.test.mjs`): 5 free,
19,032 calls, 367 s, 0.1004 ± 0.0063 M Jup, at about six integrations per call; not yet run in the browser.

Limits: planets are treated one at a time in the light curve (mutual events counted twice); a planet with its
own light or a moon keeps its Keplerian curve; the straight-line profile corrects times only and is refused with
a light curve in the fit; Wisdom-Holman timing error grows with time and mass (use IAS15 for giant pairs);
mean-ephemeris elements are not found inside a mean-motion resonance; MEGNO of a chaotic orbit is not
reproducible between codes; the χ² surface has period aliases every few thousandths of a day, and the
companion search's mask uses the analytic super-period rather than the simulated O − C periodicity (the χ² grid
is unaffected). Found in EXOTIC and Nbody-AI while porting (not fixed there): the committed `nbody.py` takes the
radial velocity along a sky axis; transit times are interpolated linearly between hourly outputs (0.5 s);
`ttv_grid.fits` is not in the repository; `stability()` applies the mutual Hill radius to star-planet pairs, so a
hot Jupiter with an outer giant stops at t = 0; RVs from the simulation are off by up to 38 m/s at HD 80606 b's
periastron; `nbody_fitter` uses its priors only as cuts; `exomoon2.py` uses 4π for 4π² in Kepler's law.

## A companion from timing: the look-up table

`src/core/ttvtable.js`, `public/nbody/ttv_table.eslt` (219,504 three-body integrations: 201,928 with a result,
17,576 where the pair does not stay, none failed; 75 min on 8 threads), `test/ttvtable.test.mjs`. The method is in
[A companion from timing](ttv-table).

- *Two-term fit*: two sinusoids (23.7 and 3.3 transits) on a line with a gap and noise: periods within 0.5%,
  amplitudes within 6%, phases within 0.1 rad, the line's period to 2 × 10⁻⁶ d.
- *Against Lithwick, Xie & Wu 2012* (cells 3 to 6% from a resonance, small masses): amplitude −0.4% at ratio 2.06
  and +8.9% at 1.94; super-periods 34.4 against 34.4 transits.
- *Scaling*: twice the companion mass gives 2.001 times the amplitude away from resonance; a 0.47 M☉ star with a
  3.3 d planet integrated by `nbody()` in days and Jupiter masses gives 2.071 min against the cell's 2.071 min.
- *Between cells*: four systems off the grid (ratios 1.731, 2.213, 2.357, 3.413), amplitude within 0.5% of a direct
  simulation. Near ratio 1.59 the two terms have equal amplitudes and change order, so the look-up matches either.
- *Starting phase*: a companion started half an orbit later changes the amplitude by −1.0%; the table holds one phase.
- *File*: the 16-bit file read back equals the JSON to 0.12%, from bytes and from base64 (Python's path).
- *Estimate on simulated times* (another phase, a third of the transits missing): a matching group holds the true
  companion; 521 cells in 9 groups match (0.24% of the table), in 22 ms.
- *Real systems* (survey TESS times): TOI-2202 b, ±35 min every 178 d, scatter 21.3 → 2.8 min; the largest group
  (ratio 2.12 to 2.20, 0.29 to 1.1 M_Jup) sits beside the known c (ratio 2.07, 0.37 M_Jup), and the N-body search
  inside it gives 25.57 d, 0.84 M_Jup (Δχ² 279). TOI-216.02: ratio 2.07 to 2.12, 0.19 to 0.86 M_Jup, against
  TOI-216.01 at 2.02 and 0.56 M_Jup. Both known companions lie just outside the group in period ratio: a likely
  reason is that the real orbits are eccentric and the table is circular (not tested).
- *WASP-148 b fails, as it should*: c at ratio 3.92 gives ±0.5 min on a circular orbit, ±30 min on the catalogue's
  eccentric orbits, ±20 min measured. The search then returns a 1.3 M⊕ companion at 3:2 (χ² 66.5 against 1692)
  that fits and is wrong.
- *Through the assistant* (local model gemma4-31b in LM Studio, `test/assistant_live.mjs`, browser tool set): "Load
  TOI-2202 b with its published transit times ... what companion could cause it?" answered in 10 model steps
  (372 s): look-up, published times, ephemeris, periodogram, estimate, search with the estimate's ranges, companion
  added, fit; number check passed. qwen4-35b made the same first seven calls before the server unloaded it for
  another client; its run was not completed.

### The table's groups against the residual search (`test/followup.test.mjs` section 7)

`companionWindows` computes nothing from the photometry: it reads a group's range of periods off the residual search
already run on the star. Its numbers are checked against values worked out in the test from the definitions: the
share of a range the search tested (logarithms by hand: 0.4330, with two overlapping left-out ranges taken off
once), the largest value of the cleaned periodogram in the range (not the uncleaned one, not the bins left out),
the depth limit on the line between two limits in log period and the radius it gives (197 ppm, 1.23 R⊕ around
0.8 R☉ with the radii in km), and the impact parameter of a coplanar companion from Kepler's law in SI units
(0.410 to 0.651 for b = 0.3 at 5 d and a companion at 8 to 16 d). A peak counts only above the strongest dip of the
light curve upside down; without a null test, above the detection threshold.

On real data, one system (Kepler-18, Kepler's light curve, 2026-12-14): for c the group nearest to d and for d the
group nearest to c are the partner's own range, which the search does not test; the other groups' largest dips are
SNR 4.4 to 5.6 against a noise of 7.7, so none is a candidate. Not checked: an injected transiting companion with
its own timing variation, which is the case the limit does not cover (it assumes transits on a line).

### Eccentric companions (`test/ttvtable.test.mjs` sections 8 and 9)

- *Against REBOUND.* Five cells with an eccentric companion (e 0.1 to 0.36, period ratios 1.7 to 3.92) integrated
  with REBOUND 5.2.2 (IAS15) from the same elements (`test/make_ttvecc_reference.py`, `.venv-nbody`): half range
  of O − C equal within 0.02%, the same strongest period, the same number of transits.
- *What the eccentricity does.* A giant at WASP-148 c's place (ratio 3.92): ±0.5 min on a circular orbit, ±67 min
  at e = 0.36, for an 8.8 d planet.
- *Orientation.* The table holds the companion's periastron at 90°. Shifting a cell along the epochs, or refitting
  only the phases of its two terms, does not give another orientation: residuals of 20 to 130% and 9 to 100% of
  the signal, and the strongest period changes in about a third of the cases (scratch experiment, not a test).
  In amplitude, 50 companions at seven other orientations: 78% within a factor 2 of the tabulated value, 89%
  within a factor 3 (e 0.1: 95%; 0.2: 93%; 0.3: 88%; 0.4: 76%); extremes 0.01 and 57 times, beside resonances.
  The test repeats this on 12 companions at three orientations (33 cases: 82% within a factor 3) and requires at
  least 75%. Eccentric cells therefore match within a factor 3, and about one orientation in ten is missed.
- *Stacking and reading.* Layers joined, split and cut again equal the originals; a look-up at a layer and between
  two; a companion at e = 0.2 is held by a group of the e = 0.2 layer only.
- *The shipped table* (839,280 cells: e = 0 to 0.4 at ω = 0, 90, 180, 270°, 41,964 cells a layer; built
  2026-12-08, about an hour of processor time per layer): cells with a result 37,978 at e = 0 and, from e = 0.1 to
  0.4, 37,343, 32,851, 26,120, 18,402 (0°); 36,011, 32,457, 26,157, 18,432 (90°); 36,006, 32,253, 26,457, 19,461
  (180°); 36,724, 32,357, 26,169, 17,773 (270°); none failed; its circular layer equals the circular table's cells
  to 0.2%.
- *WASP-148.* c read from the table at e = 0.36 (between the layers at 0.3 and 0.4): ±64 min, a direct simulation
  ±66 min; measured ±20 min, the catalogue's orbits integrated ±30 min: the factor 3 is the orientation. Looking up
  the measured ±20 min every 460 d (cells within a factor 2, four orientations), groups at e = 0.2 (ratio 3.91
  to 3.94, 0.23 to 1.55 M_Jup) and e = 0.3 (3.91 to 3.94, 0.11 to 0.49 M_Jup) hold c (3.92, 0.39 M_Jup); no
  circular group does.
- *TOI-2202 b in the page* (by hand, once): largest eccentric group e = 0.1, ratio 2.12 to 2.20, 0.064 to 0.64 M_Jup;
  the search with e = 0.1 held gives 24.61 d and 0.197 M_Jup (χ² 32.1 for 18 times, 317.2 with no companion)
  against the published 24.67 d and 0.37 M_Jup; the circular search gave 25.57 d and 0.84 M_Jup.
- *MCP and Python*: `eccentric` returns the layers' counts and the tagged groups (`mcp/test.mjs`,
  `python/tests/test_ttv_estimate.py`).
- *The orientation as an axis* (section 8b of the test, a small table at e = 0.3 and ω = 0, 90, 180, 270°): the
  file keeps both axes and every layer; a look-up at a tabulated orientation is that layer; a companion at
  ω = 270° is held by a group tagged e = 0.3, ω = 270°, and the search grid carries both. In that table one cell
  gives ±905, 95, 778 and 889 min at the four orientations, and at 315° the table says ±897 min where a direct
  simulation gives ±250: between orientations it is a guide. Sampling (scratch experiment, 40 companions at
  eight orientations, 30 that stay at all eight): spread over the orientations a median factor 2.5; with four
  orientations a half-way case is within a factor 2 of the nearer one in 93% (e 0.1: 100%; 0.2: 98%; 0.3: 83%;
  0.4: 81%); the strongest period changes across a 45° step in 29%. The shipped table holds those four
  orientations. **Not done:** no test of the shipped table at an orientation between its four against direct
  simulations (the small table's cell above is the only such comparison).
- *Known systems through the tables and the search* (`node tools/examples/ttv_companions.mjs`, results in
  `tools/examples/ttv_companions.json`; the table of docs/guide/ttv-table.md): for WASP-148 b, TOI-2202 b,
  TOI-216.02, TOI-270 c and HD 191939 c every eccentric solution is within 3% of a known companion's period;
  the mass is within a factor 4 in the first three and 25 to 80 times too small in the last two (the eccentricity
  held is far above the true one); the orientation held changes the mass by up to a factor 9, with χ²
  differences mostly under 10 and the lowest χ² not at the orientation nearest the truth; TOI-1266 b carries no
  information (every solution fits). The eccentric group was chosen knowing the companion: this is not a blind
  test.
- *The transiting planet's own eccentricity* (direct simulations, not a test): WASP-148 c at e = 0.18 gives b
  ±4.0 to ±9.5 min over eight orientations, ±29.9 min with b at its catalogued e = 0.21; measured ±20 min.
- *Search at four orientations in the page* (by hand, once, TOI-2202 b at e = 0.1): 33.51 d (χ² 47.6), 24.61 d
  (32.1), 24.63 d (27.5), 24.62 d and 0.151 M_Jup (19.4) at ω = 0, 90, 180, 270°.

### Importance sampling (`test/adaptis.test.mjs`, 26 s)

| Case | Result |
|---|---|
| Correlated Gaussian in 5 dimensions, exact ln Z −29.270 | −29.252 ± 0.016 in 2,308 calls (nested: 31,894) |
| No starting point; a half-Gaussian against a prior edge | evidence and widths recovered |
| Two separated peaks | one start: one peak, as documented; two starts: both, with the right weights |
| A banana (y = x² ± 0.15) | refused: effective sample 162 of 1,200, Pareto shape 0.85 (its ln Z is off by 0.5) |
| N-body, two planets near 2:1 (`ttvpair`), 4 free | 1,895 calls against 17,777; medians within 0.09σ, widths within 4%; ln Z 551.98 ± 0.01 against 551.81 ± 0.19; both injected masses within 2σ |

In the page on real data (TOI-2202 b, the companion from the search, same start for both): 1,819 calls against
12,134, mass 0.0732 ± 0.0054 against 0.0733 ± 0.0054 M_Jup, ln Z 54.67 ± 0.01 against 54.53 ± 0.14; run by hand
through the scripting API, not a scripted test. Kepler-88 (8 free; stored nested run 943,766 calls): 4,649 calls,
medians within 0.4σ but widths 0.57 to 0.9 of the nested ones, and reported as not converged (effective sample
101 of 1,200, shape 0.71). The method is local: it was not tested as a way to find a solution, only to describe
one. The stored result of the WASP-148 example was not rerun with it.

Inner companions have their own table (`public/nbody/ttv_table_inner.eslt`, 174,828 integrations at period ratios
0.238 to 0.834, steps of 0.0005 between 0.44 and 0.70; [the table's guide](ttv-table#an-inner-companion-the-third-table)):
against Lithwick, Xie & Wu's formula for the outer planet of a pair within 12% in amplitude and to three figures in
super-period at six ratios beside 1:2 and 2:3; against `nbody()` in physical units 0 to 1% at four systems and 11%
beside 4:7; a simulated companion at ratio 0.521 with 12 M⊕ is inside the group found (0.516 to 0.527, 4.7 to 26.4
M⊕). For TOI-1408 b (±7 min every 138.6 d) one group is at 1:2 (ratio 0.498 to 0.509, 4.7 to 32 M⊕) and holds the
known c (7.6 M⊕); on a circular orbit c itself would give ±1.8 min from the table (nearest mass layer; ±2.3 to ±10.9
min integrated with b's own mass, depending on c's period), and ±7 to ±34 min with its catalogued eccentricity, so
the amplitude measured needs c's eccentricity, which no table here holds for an inner companion. The look-up is in
the survey page's companion table, the analyzer's Quick estimate ("Search inner ranges"), the assistant's
`companion_estimate` (`inner_companions`), MCP `ttv_companion_estimate` (`prior_inner`; `mcp/test.mjs`) and Python
(`inner=True`; `python/tests/test_ttv_estimate.py`). `companion_search` on an inner grid was started from the button
but not run to the end.

Not covered: an eccentric transiting planet, inclined companions, eccentric inner companions, ratios above 4.2 or below 0.238, two perturbers; the Python and
MCP paths are tested on the shipped table but `ttv_companion_estimate` by planet name needs the site's timing
index and was run on TOI-2202 b only. The Dynamics block's "Quick estimate" was checked by hand in the browser,
not by a scripted test.

*Search preparation fix (2026-12-08)*: `tools/tess/search_tess.mjs` clipped 4σ outliers on both sides with no
known transit protected, which removed the bottom of deep transits before the blind search (0 of 3 in-transit
points of the test's deep transit kept). It now clips upward only (`clipSide: 'upper'`): 3 of 3 kept (`test/lcprep.test.mjs`).
Searches run before this date on stars with dips deeper than about 4σ per point are affected, and so are the survey's search-stage results written before it (`tools/survey/search.mjs` runs
`search_tess.mjs` per star): a deep dip there may have been weakened or missed. Those stars are to be searched again.

## Atmosphere: transmission and emission spectra

`/analyze/atmosphere/` turns a planet, a temperature-pressure profile and a composition into a transmission and
an emission spectrum (`src/core/rtmodel.js`). The parts:

- **Structure** (`atmosphere.js`): layers uniform in log pressure, isothermal each, hydrostatic under
  g = GM/r²; profiles: isothermal, Guillot (2010) eq. 29, Madhusudhan & Seager (2009); mixing ratios constant
  with height, H2 and He filling the rest.
- **Opacity** (`opacity.js`, `continuum.js`): k-tables of H2O, CO2, CO, CH4, NH3, HCN, SO2, H2S, TiO, VO, Na and K
  from ExoMolOP (Chubb et al. 2021; line lists in `tools/opacity/README.md`), interpolated in (log P, 1/T) and
  mixed by random overlap; H2-H2 and H2-He collision-induced absorption from HITRAN (Karman et al. 2019);
  Rayleigh scattering by H2 (Dalgarno & Williams 1962) and He (Chan & Dalgarno 1965); a grey cloud deck; a
  power-law haze. H- cross-sections (Gray 2005) are implemented and checked, and unused until the model carries
  H, e- and H- abundances.
- **Clouds and hazes** (`continuum.js`, `rtmodel.js`), each a parameter of the model: a grey opaque deck
  (`cloudTop`); a power-law haze (`haze`: a cross-section per molecule in units of H2's Rayleigh value at 0.35 µm,
  and a slope); the gas's own Rayleigh scattering scaled up (`rayleighFactor`, a haze of very small particles); a
  layer of particles of one grain size between two pressures (`cloud`: optical depth at 1 µm, radius, the Q0 of
  Kitzmann & Heng 2018, a scattering share); and a covered share of the planet (`cloudFraction`, Line & Parmentier
  2016: the spectrum is that share of the cloudy column plus the rest of the clear one). Rayleigh scattering of
  H2O, CO2, CO, CH4, N2, O2 and NH3 is included from their polarisabilities.
- **Transmission** (`transmission.js`): one ray per level through spherical shells, the pressure variation inside
  each shell integrated along the ray; no refraction.
- **Emission** (`emission.js`): the formal solution through isothermal layers at 8 Gauss angles, plane-parallel,
  absorption only (scattering is left out, as in petitRADTRANS without its scattering option), over a blackbody star.
- **Colour** (`colour.js`): spectrum to CIE XYZ with the analytic colour-matching functions of Wyman, Sloan &
  Shirley (2013), then sRGB.

### Checks (`test/atmosphere.test.mjs` 33, `test/opacity.test.mjs` 21, `test/rt_reference.test.mjs` 63, `test/chemistry.test.mjs` 5, `test/escape.test.mjs` 11, `test/climate.test.mjs` 8, `test/condensation.test.mjs` 6, `test/haze.test.mjs` 8, `test/stellarspec.test.mjs` 6, `test/sed.test.mjs` 11, `test/xp.test.mjs` 9, `test/retrieval.test.mjs` 8, `test/bundle.test.mjs` 3)

References: adaptive quadrature in scipy, petitRADTRANS 3.4.0, colour-science 0.4.7, the ExoMolOP and HITRAN
files themselves (`test/make_atmosphere_reference.py`, `test/make_rt_reference.py`, run with `.venv-rt`).

| What | Result |
| --- | --- |
| Hydrostatic radii of a Guillot profile under g = GM/r², against quadrature | 4.9e-6 of the atmosphere's thickness with 80 layers, 3.1e-7 with 320 |
| Transit radius, isothermal, constant opacity, against nested quadrature (7 cases, H/R up to 0.047) | 0.018, 0.004, 0.001, 0.0002 scale heights at 5, 10, 20, 40 layers per decade of pressure |
| The closed form of Heng & Kitzmann (2017) eq. 8 against the same quadrature | within 0.036 scale heights at H/R = 0.004 (the formula is first order in H/R) |
| Emergent flux of a grey atmosphere with a Guillot profile, against quadrature | 0.69%, 0.17%, 0.043%, 0.011% at 5, 10, 20, 40 layers per decade; 4, 8 or 16 angles make no difference at that level |
| Eclipse depth of two blackbodies; brightness temperature | 2.3e-11 against (Rp/R★)² (e^x★ - 1)/(e^xp - 1) from the SI constants; the Planck function inverts to 2e-13 K |
| H- cross-sections against petitRADTRANS's functions | 1.4e-7 (bound-free), 3e-14 (free-free) |
| Blackbody chromaticities, 2500-20000 K, against the tabulated CIE 1931 observer | 0.0021 in (x, y) at worst (a just-noticeable difference is about 0.003) |
| Limb colours of a grey star (4000, 5772, 9000 K; μ = 0.2, 0.5, 1) against quadrature with the tabulated observer | 0.0046 in a linear sRGB channel at worst |
| Collision-induced absorption table against the HITRAN files | 1.2% at worst over 18 values |
| The per-absorber opacity the page plots, against the extinction the spectrum uses | identical for one gas (4e-16); the mixed distribution's mean is within 0.49% rms of the sum of the parts |

Clouds and hazes:

| What | Result |
| --- | --- |
| Power-law haze (κ = 0.05 cm²/g at 0.35 µm, slope -2) against petitRADTRANS, same tables | transit 3.0 ppm rms, 6.6 at worst |
| Rayleigh scattering × 30 against petitRADTRANS's `haze_factor` | 3.6 ppm rms, 6.8 at worst |
| Opaque deck at 1 mbar, 120 layers / 480 layers | 22.3 ppm rms (mean +21.1) / 5.4 ppm (mean +4.7); flux 0.02% |
| Half the planet under that deck against `cloud_fraction` | 16.1 ppm rms (half the deck's difference); 0.3 cloudy + 0.7 clear reproduced to 0.6 ppm |
| Deck top swept from 1 to 3.2 mbar in 20 steps, 60 layers | each step lowers the depth by 22.4-23.3 ppm; never below the opaque disc at the deck (lowest: +1.9 ppm) |
| A particle layer whose edges fall inside layers | carries the optical depth asked for to 1e-12, split by the scattering share |
| Particle extinction, Kitzmann & Heng (2018): limits | 5x⁴/Q0 and 5x^-0.2 to 1e-7 |
| The same against Mie theory over a log-normal size distribution (σ = 0.5), silicate-like and ice-like | within 0.66-1.48 for x ≥ 1; for x < 1 the fit is 0.03-0.55 of Mie |
| Rayleigh cross-sections of H2O, CO2, CH4, N2, O2 against petitRADTRANS's | 0.71-1.17 of them; CO 1.82 (unresolved) |

The deck is where the two codes differ in kind. Rays tangent below the deck's top are blocked. petitRADTRANS (and
this model before an independent audit of it, below) gets that from layers made opaque, so the ring between the
deck's level and the next one down counts as half blocked: the depth is low by half a layer's ring, and the deck
snaps to the layer grid as its top is varied. Here a level is moved onto the deck and every ring below it counts
in full. The difference from petitRADTRANS falls from 21 to 5 ppm when both use four times the layers, which is
its discretisation closing on ours. The emission of a deck still depends a little on the grid (the first cloudy
layer radiates at its own mean temperature): about 0.5% steps in eclipse depth as the top is swept.

An independent audit of this code (a second reader given the files and no conclusions) found, and these were then
fixed: the deck quantised to layers (114 ppm steps, up to 96 ppm under the bare disc); an opacity table that
could be loaded and counted twice when a gas was ticked during a run; table errors that never reached the page;
a silent loss of collision-induced absorption on a failed download; a crash with no table loaded; H2 or He given
alone switching the fill gas off without a check on the sum; a particle radius of zero giving NaN; a writer that
accepted an encoding it could not write; a placeholder DOI ("qqq") copied from ExoMol's CO2 file; and four
comments that said what the code did not do. Found correct on reading: the hydrostatic structure, the H- and
Rayleigh coefficients, the units of collision-induced absorption, clamping outside the tables, the sort in the
species mixing, the table format on both sides, and the page's latest-wins sequencing.

A temperature profile that follows from the gas (`src/core/climate.js`):

| What | Result |
| --- | --- |
| The closure with constant opacities against petitRADTRANS's own Guillot function, 1e-6 to 100 bar | 2e-13 K |
| Mean opacities and grey-equivalent depths on a grey gas, and on two opacities 100 times apart | exact (1e-15); Rosseland harmonic, Planck arithmetic; visible depth 0.47 where the arithmetic mean says 6.3 |
| HD 209458 b, solar composition in equilibrium, H2O, CO2, CO, CH4, Na, K | settles in 6 passes; emits 1.005 of what it must; level factor c = 1.04; at 1 bar γ = 0.31 and an equivalent thermal opacity of 2.0e-3 cm²/g |
| The same against the opacities Guillot (2010) calibrated on detailed models of that planet | γ 0.4 and 1e-2 cm²/g there: ours within a factor 1.3 and a factor 5 |
| Its temperatures | 1262 K at 0.1 mbar, 1345 K at 10 mbar, 1636 K at 1 bar, 1907 K at 50 bar; no step back below 0.1 bar |
| A fixed Guillot profile with those calibrated numbers typed in, same planet | emits 1.08 of what it must |
| 30 × the metals; a 3500 K star with the same irradiation | thermal depth at 1 bar 2.5 → 6.2, 10 mbar 1345 → 1504 K; γ at 10 mbar 0.17 → 0.34 |
| An inversion: WASP-121 b's day side (Teq 2358 K, f = 1/2) with gas-phase TiO and VO | settles in 9 passes, emits 0.998; coolest 2729 K at 22 mbar, rising to 2984 K at 1.8 mbar (255 K); γ = 1.91 at 1 mbar |
| The same without the lines of TiO and VO | 10 passes, 1.000; a rise of 91 K, γ = 0.17 |
| A grey deck at 1 mbar, the deck over half the planet, a particle layer | each settles; the solver's balance equals `forwardModel`'s on the returned profile to 0.002 |

How the energy budget is met changed on 2026-11-20. The first version multiplied the thermal optical depth by a
number s. That has no hold on an atmosphere with an inversion, whose hot upper layers do the emitting: on the
ultra-hot case s wandered between 0.84 and 1.22 while the emitted flux stayed 8% too high, and the profile never
settled. Now T⁴ of the grey solution is multiplied by one factor c, found so that the emitted flux equals the
required one. Emission rises with c whatever the profile's shape, so inverted and ordinary profiles settle alike
(c = 0.96 for WASP-121 b's day side, 1.03 for HD 209458 b). For WASP-121 b a retrieval of its eclipse spectrum
gives about 2500 K rising to 2800 K between 30 and 5 mbar (Mikal-Evans et al. 2019); ours rises from 2729 to
2984 K between 22 and 1.8 mbar: the same sense and size, from another kind of analysis, not a layer-by-layer
comparison. Whether such inversions are real on a given planet is debated; the model produces one when the gas it
is given absorbs starlight better than it holds heat, and removes it when TiO and VO rain out (below).

What was tried and dropped on the way. Mean opacities in the grey solution: a Rosseland mean of these tables is set
by the floor of the windows between bands (the source line wings are cut) and gave an isothermal atmosphere emitting
half its budget; a Planck mean for the heat and a stellar mean for the light are set by saturated line cores and
gave γ of several hundred and 6000 K at 50 bar. Not compared: a radiative-convective profile from another code
(PICASO, HELIOS, petitCODE). The comparison with Guillot's numbers is of order, and our thermal depth at 1 bar is
5 times smaller than his. The emitted flux is integrated over the tables' 0.3 to 50 µm only.

The second audit (2026-11-20, again a reader given the files and no conclusions) found no error of units or physics
and nine defects, fixed: the self-consistent profile ignored the grey deck and the cloud cover (a deck at 1 mbar
left the profile unchanged while the forward model then emitted 0.61 of the budget and the page said 99%); the
balance it reported belonged to the profile before the last update; the night side and the limb were photoionized
like the day side (the night side now has none); the cross-section cache was keyed on the first and last pressure
only, so a deck moving a level under an isothermal profile reused stale values (0.4 to 0.7 ppm); ionization
asked for without the star's distance did nothing and said nothing (now an error); a temperature that is not a
number returned a cross-section of 1e-4 m² (now refused); with patchy cloud the contribution map was mixed without
weighting by flux; unticking "each gas alone" did not stop the curves arriving; the layer slider re-ran the whole
model. Left as they are and stated: H- is not recomputed after photoionization changes H and e-; temperatures
outside the tables (100 to 3400 K, 300 to 4000 K for the chemistry) are held at the edge.

Condensation with rain-out (`src/core/condensation.js`, `test/condensation.test.mjs`):

| What | Result |
| --- | --- |
| Vapour pressure of water at the triple point, the boiling point, and ice at 200 K (Murphy & Koop 2005) | 0.00%, -0.02%, +0.07% |
| Ammonia at its triple point (NIST) | +0.6% |
| Methane at the boiling point, the triple point (NIST), and the solid at 77 and 70 K (Armstrong et al. 1955) | -0.2%, +1.3%, +1.0%, -0.3% |
| Condensation temperatures at 1e-4 bar against Lodders (2003, table 7): corundum, perovskite, iron, forsterite, enstatite | +0.7%, +0.7%, +0.1%, +0.2%, -0.8% |
| A cold trap whose answer is known (100 K minimum under warmer air) | the gas above equals the smallest saturation ratio below, to 1e-12; without rain-out it returns |
| Jupiter (166.1 K at 1 bar, dry adiabat 0.306), solar N/H and O/H | ammonia ice from 0.58 bar and water from 5.1 bar; Atreya & Wong (2005): 0.72 and 5.7 bar |
| The same at three times solar | 0.68 and 6.4 bar; theirs 0.84 bar and "5 to 8 bar" |
| In the model, profile from the gases: 2358 K day side, 1450 K, 900 K | TiO stays (inversion +231 K); TiO × 5e-4, no inversion; Na × 0.18 above an Na2S cloud from 0.46 bar |

The coefficients (Morley et al. 2012; Visscher, Lodders & Fegley 2010; Wakeford et al. 2017; Ackerman & Marley
2001; Buck; the NIST Antoine fit and Fray & Schmitt 2009 for methane) were each read again in the source before
use; Fray & Schmitt's only as quoted by Marboeuf et al. (2014). Ackerman & Marley print their ammonia expression
with the unit dyne cm⁻²; it evaluates to bar. The Jupiter cloud bases are 10 to 20% above Atreya & Wong's
(lower pressure): their profile follows a moist adiabat and their ammonia is also taken up by NH4SH; neither is
modelled. Not done: the chemistry is not solved again without the condensed elements (silicates would take about a
fifth of the water's oxygen), nothing lifts condensed material back up, and no particle size or cloud thickness
follows from it: the model says where a cloud begins, the particle layer placed there is still set by hand.

Hazes of a real material, nitrogen atmospheres, Titan and Jupiter (`src/core/mie.js`, `optical.js`, `worlds.js`,
`test/haze.test.mjs`):

| What | Result |
| --- | --- |
| Mie efficiencies against scipy's spherical Bessel functions, 30 cases, x = 0.05 to 30, m from 1.33 to 2 + 1i | Qext, Qsca within 3.9e-8; g within 1.8e-8 |
| Limits: Rayleigh at x = 0.01; Qext at x = 2000; no absorption without k | exact; 2.012; 0 |
| Tholin optical constants against Khare et al. (1984) as tabulated in NASA's Optical Constants Database, 8 wavelengths | n within 0.1%, k within 17% (their stated accuracy: 3% and 30%) |
| A particle layer of tholin: optical depth at the reference wavelength, albedo split, spread with height | exact (1e-12); 9.1% above 1 mbar for τ ∝ P^0.5, as the formula gives |
| N2-N2, N2-CH4, N2-H2 collision-induced absorption: 14 bin means read straight from the HITRAN files | within 1.6e-4 |
| Titan: altitude of 115 mbar and of 0.3 mbar (Huygens: 44 km and 250 km) | 46.2 km and 250 km |
| Titan: surface gravity; methane at the surface and above the cold trap | 1.354 m/s²; 5.65% and 2.55% (measured: 1.48 ± 0.09%, Niemann et al. 2010) |
| Titan in transit at 0.88 µm (Robinson et al. 2014: about 300 km); haze slope 0.88 to 2 µm (theirs −1.9 ± 0.2, −2.2 ± 0.2) | 302 km; −2.16 |
| Titan's colour and brightness (visual geometric albedo 0.22) | sRGB 1.00 : 0.67 : 0.40; estimated albedo 0.31 at 0.5 to 0.6 µm |
| Jupiter at three times solar: cloud bases; brightness temperature at 5 µm, 7.8 µm, 45 µm | 0.56 and 6.0 bar; 237 K, 138 K, 137 K |

What these do and do not show. The haze on Titan has three numbers (grain radius 0.2 µm, optical depth 6 at 1 µm,
spread τ ∝ P^0.55) and they were tuned to the first two occultation numbers in the table; the hydrostatic
altitudes, the methane cold trap, the colour and the albedo were not tuned. The methane left above the cold trap is
1.7 times the measured value: nitrogen dissolves in the condensate and lowers its vapour pressure, which the
pure-methane curve does not know ("Saturation allowed" on the page, about 0.6, reproduces it). Titan's real haze is made
of fractal aggregates of 0.05 µm monomers (Tomasko et al. 2008); spheres of 0.05 µm give a slope near −3.8, so the
0.2 µm is an effective size. The albedo is a two-stream estimate, 40% above the measured visual value. The profile
between Huygens's published points was read off, not taken from the data file. Jupiter's 45 µm brightness (137 K)
is above its effective temperature (124 K) and the albedo contrast in the 0.89 µm methane band is weaker than the
real one (0.50 to 0.30 against about 0.5 to 0.1). The opacity tables stop at 100 K (methane) and the nitrogen
collision-induced absorption at 70 K and 400 K; outside, the edge value is used. Not compared: a Cassini image, a
VIMS or CIRS spectrum, or any radiative-transfer code on Titan.

Stellar spectra (`src/core/stellarspec.js`, `tools/stellar/build_spectra.py`, `test/stellarspec.test.mjs`):

| What | Result |
| --- | --- |
| The Sun from the grid (5772 K, log g 4.44) at 1 au: total irradiance | 1346 W/m² (measured 1361) |
| Its mean over 0.5 to 0.6 µm and over 1.5 to 1.7 µm | 1.808 and 0.245 W/m²/nm (ASTM E490: about 1.84 and 0.245) |
| Flux of each of the 519 models, with its infrared tail, over σT⁴ | 0.964 to 1.047 |
| A model left out and interpolated from its neighbours 100 K either side, 0.4 to 2.5 µm | within 4.1% in every bin (worst at 4000 K) |
| Synthetic photometry of a flat band | the photon-weighted mean, exactly |
| Eclipse depth over a 5400 K model star against the same over a blackbody | 0.80 at 1.6 µm, 1.12 at 4.5 µm, 1.34 at 30 µm |

The fluxes are the PHOENIX-ACES specific intensities of the limb darkening table (Husser et al. 2013, 5 nm sampling,
78 angles) integrated over the disc. The two ASTM values are quoted from memory of the standard's table, not read
from it for this test. Beyond 5.5 µm a blackbody of the star's temperature is joined on, scaled to the model in the
3.6 to 4.2 µm window and lowered as (λ / 4 µm)^−0.08 (see SED fitting below). The atmosphere page now divides the planet's flux by this model star
unless "blackbody" is chosen, which changes eclipse depths by the factors in the last row; transit depths are not
affected. The fit built on this grid is the next part.

SED fitting (`src/core/sed.js`, `extinction.js`, `passbands.js`; the Star page; `test/sed.test.mjs` 7 checks):

| What | Result |
| --- | --- |
| Fitzpatrick (1999) extinction against the dust_extinction package, 40 wavelengths, R_V 2.5, 3.1, 4.5 | within 1.07% below 2.5 µm; 0.004 in A/A_V everywhere |
| 39 passbands (with the eight Roman WFI imaging filters, AB) (thinned to 90 points): pivot wavelengths against the SVO service's own | within 0.05% |
| A synthetic 5350 K star, θ = 0.25 mas, 11 magnitudes scattered by 0.02 mag | Teff 5349 +68 −66 K; θ 0.2515 ± 0.0022 mas; R 1.352 ± 0.012 (1.344 put in) |
| The Sun through the passbands: V, B−V, V−Ks, J−Ks | −26.747 (−26.76); 0.707 (0.653); 1.523 (1.49); 0.380 (0.37) |
| The shipped grid and thinned passbands against magnitudes computed in Python from the raw PHOENIX files and full passband curves, 4 models × 9 bands | within 0.6 mmag |
| The Sun in Gaia's bands: BP−RP, G | 0.818 (0.82); −26.891 (−26.90) |
| HD 209458 against interferometry (Boyajian et al. 2015: 0.2254 ± 0.0072 mas, 6092 ± 103 K) | 0.2245 ± 0.0022 mas (−0.4%); 6087 ± 31 K (−5 K) |
| GJ 436 (von Braun et al. 2012: 0.417 ± 0.013 mas, 3416 ± 54 K) | 0.4095 ± 0.0133 mas (−1.8%); 3422 ± 41 K (+6 K) |
| HD 97658 (Ellis et al. 2021: 0.314 ± 0.004 mas, 5212 ± 43 K) | 0.3202 ± 0.0044 mas (+2.0%); 5174 ± 32 K (−38 K) |
| HD 189733 (Boyajian et al. 2015: 0.3848 ± 0.0055 mas, 4875 ± 43 K) | 0.3588 ± 0.0032 mas (−6.7%); 5027 ± 19 K (+152 K) |
| The two Boyajian stars against AstroARIADNE's published fits (Vines & Jenkins 2022, table 5) | HD 209458: 6087 K against 5994 K, 0.2245 against 0.2328 mas; HD 189733: 5027 against 5049 K, 0.3588 against 0.3593 mas |
| WASP-39 (Mancini et al. 2018: 0.939 ± 0.022 R☉, 5485 ± 50 K) and GJ 1214 (Cloutier et al. 2021: 0.215 ± 0.008 R☉, 3250 ± 100 K) | 0.919 ± 0.010 R☉, 5507 ± 95 K; 0.222 ± 0.005 R☉, 2998 ± 20 K |
| Spectrum matching: a synthetic R ≈ 90 spectrum of a 5230 K star, flux-calibrated; and with a slope, matched with a quadratic factor | 5227 ± 2 K, θ 0.3004 mas (0.3); 5200 ± 30 K |

Are the differences from interferometry our approximations? They were looked for and three things were found
(2026-11-20, second pass). (1) Not the data handling: binning the models to 420 points and thinning the passbands to
90 changes no magnitude by more than 0.6 mmag against a calculation from the raw 5 nm files with the full curves, and
the model Sun has the right Gaia colour. Broad bands average over hundreds of nanometres; the 5 nm sampling is not a
limit for them. (2) The extinction prior was: the first runs let A_V range from 0 to 0.1 mag for stars 20 to 50 pc
away, inside the Local Bubble, and the prior's mean of 0.05 mag made every star 45 to 70 K hotter. With A_V fixed at
zero for the stars within 50 pc, HD 209458, GJ 436 and HD 97658 land within 40 K and 2% of interferometry. (3) HD 189733
does not move: its magnitudes fix a colour temperature of 5027 ± 19 K, its bolometric flux then needs 0.359 mas, and
AstroARIADNE's published fit agrees with ours to 22 K and 0.1%. This is a disagreement between SED fits and that
interferometric measurement, not something our approximations produce. GJ 1214's published 3250 K is itself from
an SED fit with other models; ours is 250 K cooler, the grid being poor in the optical for the coolest stars
(scatter 0.09 mag): that one is a limit of the models. AstroARIADNE itself was still not run.

What was adjusted on the way, and why. The first fits left WISE W3 and W4 0.1 to 0.2 mag fainter than the model in
every star: the blackbody tail joined on beyond 5.5 µm was too bright. It now falls as (λ / 4 µm)^−0.08, the size of
the fall of the Sun's brightness temperature between 4 and 20 µm (5600, 5000 and 4800 K at 4, 10 and 20 µm are
quoted from memory, not from a table read for this). After it W3 and W4 fit to 0.02 to 0.09 mag in FGK stars and
the fitted scatter falls from 0.06 to 0.08 mag to 0.01 to 0.04; M dwarfs keep +0.18 mag at W3. WISE W1 and W2 of
the four bright stars are saturated and are listed in the examples but not fitted; GALEX NUV likewise. The model
Sun is 0.05 mag too red in Johnson B−V (not in Gaia's or Tycho's colours, which the fits use).

Gaia XP spectra in the SED fit (`src/core/xp.js`; `fitSed`'s `xp` option, the Star page, MCP `star_fit` with
`gaia_dr3_id`, Python `esl.star_fit(..., gaia_dr3_id=)` and `esl.gaia_xp`; `test/xp.test.mjs` 9 checks, reference
`test/make_xp_reference.py`, 2026-12-06):

| What | Result |
| --- | --- |
| Sampled spectrum and errors from coefficients, errors and correlations (GaiaXPy's DR3 test file, BSD-3: Proxima Cen and a G = 13.2 star) against VizieR I/355/xpsample | within 1.7e-7 (VizieR's 8 digits); JavaScript against numpy within 2.5e-14. Settles the units (W m⁻² nm⁻¹), the correlation order (lower triangle, row by row) and that DR3's sampled spectra use all 55 bases |
| Line-spread width, measured: 25 CALSPEC standards (G ≥ 6.5; white dwarfs, A, F, G, K and VB 8) binned to the stellar grid, smoothed by a Gaussian per band, against their XP spectra | χ² per point 1.04 (2% floor) against 3.33 unsmoothed; 1.17 and 1.13 with the widths times 0.7 and 1.3. FWHM: BP 3.7, 5.5, 11.0, 22.8, 30.9 nm at 340, 400, 500, 600, 640 nm; RP 4.6, 5.4, 8.3, 16.0, 37.9 nm at 640, 700, 800, 900, 1000 nm |
| The operator of `xp.js` against scipy's on three of those stars | within 2.7e-9 |
| Calibration residuals on 24 of the stars, maximum likelihood | 1.77% correlated over 5.4 nm plus 0.59% over 70 nm (−ln L better by 10 with the long part); per-star rms 2.9% over 360-1000 nm, 4.4% over 336-1020 nm; mean residual +4.3% below 360 nm, within 1.6% elsewhere |
| Likelihood by one generalised eigen-decomposition against direct Cholesky: 2 stars, exact and diagonal statistical covariance, γ 0.005, 0.02, 0.05, four residual shapes | within 3.1e-12; set-up 1.1 s per spectrum, then O(n²) per model |
| HD 209458 (Boyajian et al. 2015: 0.2254 ± 0.0072 mas, 6092 ± 103 K), magnitudes → with XP | 0.2245 ± 0.0022 → 0.2252 ± 0.0020 mas; 6087 ± 31 → 6103 ± 22 K; systematics 1.7% |
| HD 189733 (0.3848 ± 0.0055 mas, 4875 ± 43 K) | 0.3588 → 0.3629 mas; 5027 ± 19 → 5017 ± 20 K; systematics 2.6% (the magnitudes' 150 K disagreement remains) |
| WASP-39 (Mancini et al. 2018: 0.939 ± 0.022 R☉, 5485 ± 50 K) | 0.919 ± 0.010 → 0.935 ± 0.009 R☉; 5507 ± 95 → 5405 ± 53 K; A_V 0.14 ± 0.08 → 0.075 ± 0.045 |
| GJ 1214 (about 3000 K) | systematics 18% (the standards: 1.8%), Teff pulled to 2895 K, magnitudes' scatter 0.24 mag: the fit warns |

How the errors are modelled. Gaia's sampled spectra are 343 points made from 110 coefficients, so their errors are
correlated, and the papers on the release (De Angeli et al. 2023, Montegriffo et al. 2023; the DR4 documentation
says the same) warn that a χ² with the diagonal errors alone misleads. The covariance used is C_stat + (0.001 D)² +
γ² D K D (D the observed flux): K is the shape of the calibration residuals measured on the CALSPEC stars, γ is
sampled per star (log-uniform 0.3% to 30%) and also takes up the mismatch of the model atmospheres. C_stat is exact
when the coefficients are fetched from the Gaia archive (Node, Python, MCP); the browser can only reach VizieR, which
gives the diagonal. Which matters how much: a smooth 3% tilt across Proxima Cen's spectrum costs χ² 23.4 with the
exact covariance and 11.6 with the diagonal at γ = 0.02 (11.8 and 2.1 at γ = 0.05), so the browser's fit is the more
lenient one. An uncorrelated γ (tried first) made a smooth 3% error worth χ² of several hundred, which the
correlated K does not.

Points used: 360 to 1000 nm (below 360 nm the standards are off by 4% on average); for G < 8 only to 850 nm, and
nothing for G < 5 (saturation, as the Gaia documentation advises). The spectrum's points are not given the
magnitudes' scatter term. Fits take 8 to 24 s instead of 2 to 6 s (the extra dimension and the O(n²) likelihood).

Not run or not compared. The Gaia archive's DataLink, which serves the coefficients for the exact covariance, was
down (HTTP 503) while this was built: the conversion is tested on GaiaXPy's file in the same format
(XP_CONTINUOUS_RAW.csv), but no live download through `fetchXp`'s archive path has been made; VizieR's path was run
live (HD 209458, WASP-12, GJ 436 having none). The line-spread function is a Gaussian, not Gaia's own (GaiaXPy has
no forward simulator to run); its widths and the systematics come from the same 25 CALSPEC stars, so the benchmark
stars above, none of them CALSPEC, are the independent check. No correction of XP's colour-dependent systematics
(Huang et al. 2024) is applied; the CALSPEC residuals below 400 nm range from −6% (white dwarfs) to +8% (G stars),
one reason that region is cut. DR4's XP spectra (coefficients only, new bases) are not read: DR3 only. GJ 436 and
HD 97658 have no DR3 XP spectrum, so two of the six benchmark stars could not be used.

Spectrum matching (`src/core/specmatch.js`) fits the grid, times a smooth polynomial factor, to a low-resolution
spectrum. It was tested on spectra made from the grid itself, so the test shows the method works and nothing about
how well the models match a real star: no observed spectrum was matched. It is not a substitute for SpecMatch-type
codes on echelle spectra: the models are sampled every 5 nm and a finer spectrum is binned down to that.

One set of stars. The limb darkening table, the atmosphere model's star (eclipse depths, the colour figure), the SED
fit and the spectrum match all use the same PHOENIX-ACES files through one module, with one solar radius
(`test/stellarspec.test.mjs`). Not yet on it: the 3D view's star colour and the ionizing ultraviolet (blackbodies),
and a star fitted on the Star page is not passed to the light-curve and radial-velocity fits, which still take the
star's parameters from the catalogue or by hand. The orbit model is not involved in any of this page's calculations.

Limits. One model grid (PHOENIX-ACES at 5 nm), main-sequence gravities, 2300 to 8000 K, [Fe/H] ±0.5: no giants, no
hot stars, no metal-poor stars. M dwarfs fit with 0.09 to 0.10 mag of scatter and GJ 1214 comes out 240 K cooler than
the published value. Magnitudes do not constrain log g or [Fe/H]; without priors their posteriors are the grid's
range. Extinction is one R_V = 3.1 curve bounded by a number the user gives; no dust map is consulted. Magnitudes are
typed or pasted: the page does not query catalogues (the CDS services were down when this was written and their
cross-origin access could not be checked). No fit to a spectrum, and no isochrone step for mass and age.

Which method each fit uses, and why (surveyed 2026-11-20). The rule: where the answer is a physical quantity whose
uncertainty matters, the posterior comes from the nested sampler (`src/core/nested.js`) with explicit priors, and
alternatives are compared by ln Z. A faster method is used only where speed matters more than the error bar, or
where the problem is linear and the exact answer is cheaper than sampling.

| Fit | Method | Why |
| --- | --- | --- |
| Transits, eclipses, radial velocities, timing, phase curves, moons, N-body (`buildProblem`, `runFit`) | nested sampling | the site's main results; evidence for model comparison |
| White-light and per-channel spectroscopic light curves (`fitWhiteLight`, `fitChannel`) | nested sampling through `buildProblem`; a channel with only its depth free is integrated exactly on a grid | same likelihood; the one-dimensional case is exact and deterministic |
| Star from magnitudes (`fitSed`), from a spectrum (`matchSpectrum`) | nested sampling | physical parameters with uncertainties; fits compared by ln Z |
| Atmosphere from spectra (`runRetrieval`) | nested sampling, priors of `priors.js` | as above; with and without a gas or a cloud compared by ln Z |
| N-body and other fits started at a known solution, when chosen (`sampler.method: 'importance'`, `src/core/adaptis.js`) | adaptive importance sampling with a coverage test | several times fewer likelihood calls where the posterior is one compact peak; refused, with the reason, where it is not |
| Linear and quadratic ephemerides (`fitEphemeris`) | weighted linear least squares, models compared by BIC | linear in its parameters: the least-squares answer and covariance are the exact Gaussian posterior |
| Baselines and regressors inside a light-curve fit | solved analytically at every sample | linear nuisance parameters, marginalised exactly |
| Limb-darkening laws from model intensities (`fitLaw`) | linear least squares | fitting a formula to a computed curve: no noise, no posterior |
| Self-consistent temperature profile (`consistentProfile`) | fixed-point iteration | solving equations, not fitting data |
| Star profiles for photometry (`fitPsf`, `lmFit`) and focus | Levenberg-Marquardt | thousands of stars per frame, in real time; only the centroid and width are used, their errors come from the scatter between frames |
| Plate solution and frame alignment (`fitWcs`, `fitSimilarity`) | least squares on matched stars | linear; checked by the residual of the matches |
| Quick-look transit on a live light curve (`quickFit`) | grid in mid-time and duration, linear least squares for the rest, BIC to accept a dip | a preview while observing; the published numbers come from the nested-sampling fit afterwards |
| Periodograms (timing, Lomb-Scargle) | least squares per trial period | a search, followed by a sampled fit of what it finds |

Not yet inside the one likelihood: the SED fit, the spectrum match and the retrieval each build their own (same
sampler, same prior definitions, same result format), beside `buildProblem` rather than in it. A star's fitted
radius is therefore not yet a prior in the transit fit, nor a retrieval fitted jointly with the light curves.

Ariel's noise in the simulator (`TELESCOPES.Ariel` in `src/core/missionbands.js`; `hourlyNoise`, `depthNoise`,
`simulateSpectroscopy` in `src/core/spectroscopy.js`; `test/retrieval.test.mjs`). ArielRad is not public and PandExo
needs STScI's reference data, so neither was run; the numbers ArielRad's paper publishes were used instead (Mugnai
et al. 2020, Exp. Astron. 50, 303): collecting area 0.63 m², photon conversion efficiency per channel (in-band means
of its fig. 2: 0.29, 0.29, 0.40, 0.42, 0.29, 0.30 for VISPhot, FGS1, FGS2, NIRSpec, AIRS-Ch0, AIRS-Ch1), a 40% margin
on the photon variance, 40 ppm √hr of gain noise, a 20 ppm floor, an observation of 2.5 transit durations; Tier 2
resolving powers 10, 50, 15 from the Definition Study Report. The star is its PHOENIX model, not a blackbody.

| HD 209458, relative noise in one hour (ppm), Tier 3 bins | Photon: ours / ArielRad | Total: ours / ArielRad |
| --- | --- | --- |
| VISPhot, FGS1, FGS2 | 12.9 / 13.4, 9.5 / 9.9, 7.7 / 7.9 | 43 / 43.1, 42 / 43.2, 41 / 41.3 |
| NIRSpec 1.51 µm (R = 20) | 20.6 / 19.1 | 47 / 46.1 |
| AIRS-Ch0 3.01 µm (R = 100) | 93.3 / 87.4 | 117 / 112 |
| AIRS-Ch1 4.99 µm (R = 30) | 80.5 / 77.4 | 103 / 102 |
| AIRS-Ch1 7.64 µm (R = 30), the red edge | 118 / 133 | 146 / 206 |

Photon noise within 8% and totals within 5% over 0.5 to 5 µm; GJ 1214's totals within 12%. Not modelled: detector
read noise, dark current and pointing jitter, and the fall of the efficiency toward each band's edges, so the red
edge of AIRS-Ch1 is 29% too quiet and faint stars will be optimistic. ArielRad's values were read from the paper's
vector figure by a helper, not from a table. For JWST nothing was changed: PandExo's paper gives no per-transit
numbers to test against (its benchmarks are figures); the measured WASP-39 b precisions (NIRSpec G395H: 221 ppm per
10-pixel bin at 1.46 times photon noise; PRISM: median 99 ppm over 207 channels) are recorded on the roadmap as the
test to build.

Atmospheric retrieval (`src/core/retrieval.js`, `test/retrieval.test.mjs`):

| What | Result |
| --- | --- |
| Isothermal atmosphere with H2O and CO2, one Ariel transit of HD 209458 b (54 channels, 36 to 96 ppm) | T 1257 +39 −37 K (1300), log H2O −3.27 +0.20 −0.18 (−3.3), log CO2 −6.34 +0.34 −0.36 (−6), radius 1.3808 ± 0.0017 (1.38) |
| The same data fitted without water | Δ ln Z = 404: water detected |
| Cost | 7413 models at 3.5 ms each (tables cut to Ariel's range and joined to R = 50, 30 layers, WebAssembly kernel) |

The end-to-end example (`tools/examples/ariel_retrieval.mjs`, results stored beside it and checked by the test)
simulates one transit, three eclipses and the night side from three orbits of a hot Jupiter around HD 209458, once
clear and once with a haze and a cloud deck, and retrieves temperature, [M/H], C/O, radius, aerosols and the
night-side contrast. Run again on 2026-11-23, after model bins came to be weighted by their overlap with each data
bin ("Reached from" below; 54 channels; 36 to 96 ppm on a depth from one observation; two fits sharing the machine):

| Fit | Result |
| --- | --- |
| Clear planet, the transit alone, clear model (44,272 models, 5 min) | limb Teq 1166 +74 −100 K (1200), [M/H] 0.55 +0.30 −0.29 (0.3; 0.8σ, the furthest), C/O 0.55 ± 0.16 (0.55), radius 1.379 ± 0.002 (1.38) |
| The same data with haze and cloud free (80,948 models) | Δ ln Z = −4.7 ± 0.5: no aerosols called for |
| Hazy planet, the transit alone, haze and cloud free (92,795 models, 10 min) | haze strength 10^3.06 (+0.42 −0.30; 10^3 put in), [M/H] 0.27 +0.37 −0.35, C/O 0.54 ± 0.16, limb Teq 1227 ± 120 K; cloud top 10^−1.2 bar (+1.7 −0.9) |
| The same data fitted as clear (75,056 models) | χ² 330 for 54 points, C/O 0.95, [M/H] −0.9: wrong; Δ ln Z = 153.8 ± 0.6 for the aerosols |
| Clear planet, transit + three eclipses + night side (96,045 models at 23 ms, 38 min) | night side cooler by 486 +13 −15 K (500), day-side Teq 1372 +34 −41 K (1450; 2.1σ), [M/H] 0.26 ± 0.15, C/O 0.49 +0.07 −0.08, log κ_IR −1.90 +0.21 −0.20 (−2.5; 2.9σ, the furthest), log γ −0.46 +0.05 −0.06 (−0.4), radius 1.380 ± 0.001; χ² 156 for 162 points |
| Hazy planet, the same (227,380 models at 22 ms, 85 min) | night side cooler by 501 +32 −24 K, Teq 1463 +74 −65 K, [M/H] 0.15 +0.16 −0.21 (0.8σ, the furthest), C/O 0.49 ± 0.09, haze 10^2.98 (+0.19 −0.15), cloud top 10^−1.29 bar (+1.3 −0.24; 10^−1.5), log γ −0.46 +0.12 −0.55, radius 1.381 ± 0.002; χ² 132 for 162 points |

All six fits reached the sampler's own stopping rule (1% of the evidence left) with a budget of
400,000 models a fit; an earlier run with 60,000 had stopped four of them short, the joint fits without usable
posteriors. This is the third converged run of the same noise draw: 2026-11-20 with the chemistry table
interpolated linearly, 2026-11-22 with it smooth, and this one with the new binning. The clear planet's numbers
moved by a fifth of their errors or less between the last two. The hazy planet's joint fit is less steady: its cloud
top came out 10^−1.35 bar (+1.1 −0.24), then 10^−0.44 (+1.2 −0.9), now 10^−1.29 (+1.3 −0.24), and with it the
night-side contrast's error went from 17 K to 28 K and Teq's from 40 K to 70 K. The deck's pressure has a posterior
with two parts, and which one holds the median changes with small changes of the data: it is not a robust result,
and the errors of what trades with it are known only to a factor of 1.7.

Reading these. From one transit Ariel's noise gives C/O to about 0.15, [M/H] to 0.3 to 0.4 dex and a haze to a
third of a dex, and tells a hazy atmosphere from a clear one decisively; fitting a hazy planet as clear returns
confident, wrong chemistry. The transit's temperature is the limb's, 250 K under the day side's in this planet,
which is what the one-column fit returns (1166 K; the simulated limb is 1200 K). Adding three eclipses and the
night side gives the day-side temperature (to 35 to 70 K), the night-side contrast to 14 to 28 K, halves the error
on [M/H] and C/O, and on the hazy planet halves the error on the haze. The cloud deck's pressure stays poorly
known either way (±1.3 dex from the transit, ±0.8 to 1.1 from all three). In the clear planet the infrared opacity of the profile came out 2.5 to 2.9σ high (over the three runs of this draw) and
Teq 1.8 to 2.1σ low together (the two trade against each other in the Guillot profile). To tell chance from bias the joint
fit was repeated on twelve other draws of the noise (2026-11-21; `tools/examples/ariel_retrieval_clear_seeds.json`,
all converged, 89,000 to 126,000 models each). Chance: over the twelve, the mean of (median − truth)/σ times √12 is
−0.8 for log κ_IR, 0.6 for Teq, −2.0 for log γ, −1.7 for [M/H], −1.4 for C/O, 0.1 for the radius and 0.2 for the
night-side contrast (±1 expected without bias; log γ's −2.0 is the largest of seven).

| Parameter | Scatter of (median − truth)/σ (1 expected, ±0.2) | 16 to 84% range holds the truth (8.2 of 12 expected) |
| --- | --- | --- |
| Teq, log κ_IR, log γ | 0.95, 1.09, 0.84 | 8, 7, 9 |
| radius, night-side contrast | 1.24, 0.75 | 7, 11 |
| **[M/H]** | **1.44** | **5** |
| **C/O** | **1.54** | **5** |

In these twelve the error bars on [M/H] and C/O look about a third too small, which forty draws (below) show to
be chance; the tests made on the way are kept here ([M/H] and C/O move together along one ridge, so this
is one effect, not two; taken alone C/O's scatter has a chance of about 0.5% under correct errors, a few per cent
after allowing for seven parameters looked at). It is not the number of live points: the first eight data sets
fitted again with 400 (335,000 to 454,000 models, 3.2 to 4.1 hours each) give medians within 0.2σ, error bars
within 5% and ln Z within its error of the 100-point runs (`test/retrieval.test.mjs`). Nor is it how new points are drawn: the default
runs take 85% of their points from the region and the rest by slice sampling with 14 steps (insertion-order test
p = 0.18); the same eight data sets with slice sampling alone at 56 steps a point (403,000 to 529,000 models, 3.3
to 4.3 hours) give medians within 0.15σ, error bars within 6% and ln Z within 1.4 of its error. Three sampler
set-ups agree, so the posterior is what the likelihood gives.

What was found in looking for the cause, and ruled out (2026-11-22). The chemistry table was interpolated
linearly between its nodes ([M/H] 0, 0.5; C/O 0.5, 0.6, 0.7, 0.8), so the model's sensitivity to [M/H] and C/O was
constant inside a cell and jumped at each node: in units of the joint data's errors, 41 per dex in [M/H] below 0.5
and 37 above; per unit C/O 79 between 0.5 and 0.6, 90 to 0.7, 120 to 0.8, 233 above. [M/H] and C/O are now
interpolated by a monotone cubic (`src/core/chemistry.js`; "Chemical equilibrium" below for its check), which
removes the steps (second difference of the spectra across a node 0.04 to 0.07σ, from 0.24 to 0.63σ). The twelve
draws were then repeated, data and fit both with the cubic (89,600 to 123,500 models, all converged):

| Parameter | Scatter, cubic (linear) | Range holds the truth, cubic (linear) |
| --- | --- | --- |
| Teq, log κ_IR, log γ | 0.90, 1.03, 0.83 (0.95, 1.09, 0.84) | 8, 8, 8 (8, 7, 9) |
| radius, night-side contrast | 1.13, 0.73 (1.24, 0.75) | 7, 11 (7, 11) |
| **[M/H]** | **1.42** (1.44) | **5** (5) |
| **C/O** | **1.47** (1.54) | **6** (5) |

Nothing moved: medians shift by a few hundredths. The kinks were real and the interpolation is better for being
smooth, but they are not the cause.

It was chance. Twenty-eight further draws (seeds 33 to 60, 2026-11-22, all converged, 85,000 to 118,000 models)
with the twelve make forty:

| Parameter | Scatter of (median − truth)/σ (1 expected) | Range holds the truth (27.2 ± 3.0 of 40 expected) | Mean of (median − truth)/σ (0 ± 0.16) |
| --- | --- | --- | --- |
| Teq | 0.80 ± 0.09 | 27 | +0.31 |
| log κ_IR | 0.85 ± 0.10 | 28 | −0.33 |
| log γ | 0.72 ± 0.08 | 28 | −0.49 |
| [M/H] | 1.05 ± 0.12 | 27 | −0.39 |
| C/O | 1.13 ± 0.13 | 27 | −0.41 |
| radius | 1.09 ± 0.12 | 24 | −0.05 |
| night-side contrast | 0.98 ± 0.11 | 29 | +0.16 |

The error bars on [M/H] and C/O are the right size; in the 28 new draws alone their scatter is 0.88 and 0.99 and
their ranges hold the truth 22 and 21 times. The first twelve were an unlucky dozen (and the 400-point, slice and
cubic repeats reused the same twelve, so they could not show it).

What forty draws show that twelve could not: the medians of the five parameters that trade against each other
(Teq, κ_IR, γ, [M/H], C/O) sit 0.3 to 0.5 of an error to one side of the truth, log γ by 3.1 times the error of
that mean, [M/H] and C/O by 2.5. Coverage is unaffected (the ranges are wide enough to hold it). It matters only where many fits are
averaged: the offset does not shrink with the number of fits.

Where the offsets come from (2026-11-23). Two tests: the best-fit points of the same forty fits, and one fit of the
same data with no noise added (`noise=0`; 92,426 models, best χ² 0.23; a median is known to about ±0.05σ).

| Parameter | Median, forty draws | Best-fit point, forty draws (±0.16) | Skewness of the posterior | Median, no noise |
| --- | --- | --- | --- | --- |
| Teq | +0.31 | +0.11 | −0.03 | +0.09 |
| log κ_IR | −0.33 | −0.16 | 0.00 | −0.04 |
| log γ | −0.49 | −0.29 | −0.10 | −0.23 |
| [M/H] | −0.39 | −0.41 | 0.00 | +0.01 |
| C/O | −0.41 | −0.42 | −0.02 | −0.10 |
| radius | −0.05 | +0.03 | −0.02 | −0.08 |
| night-side contrast | +0.16 | +0.08 | +0.01 | +0.09 |

(Offsets in units of each fit's error; skewness is (hi + lo − 2 median)/(hi − lo).) Without noise the fit returns
what was put in: it has no offset of its own beyond log γ's −0.23σ, which is the median of a skewed posterior and
about half of log γ's offset. For Teq and log κ_IR the best-fit point is nearer the truth than the median, as a
shape effect would have it. For [M/H] and C/O it is not that: their posteriors are symmetric, the noise-free
medians are on the truth, and the best-fit points are as far off as the medians. Their −0.4σ over forty draws is
either chance (2.5 times the error of the mean; one effect, the two move together) or a bias of second order in
the noise (the estimate of a non-linear model is not unbiased). Not told apart: that needs a hundred or more
further draws. Either way it is under half of one fit's error and the 68% ranges hold the truth as often as they
should. Also slightly narrow in scatter: log γ (0.72) and Teq (0.80), whose quoted errors are then a little generous.
Reached from (2026-11-23). One call, `retrieveAtmosphere` in `src/core/atmoapi.js`, checks the data, fills in wide
uniform priors where none are given (and returns them), cuts the tables to the data's range and runs the sampler.
The MCP server's `atmosphere_retrieve`, Python's `esl.retrieve_atmosphere` and the Atmosphere page's worker (the
assistant's `atmosphere_fit_spectrum`) all use it.

| Check | Result |
| --- | --- |
| The call against the direct run on the 54 Ariel points (`test/retrieval.test.mjs`) | medians within 0.05σ (the call does not join opacity bins for these data, the direct run joins 4), each within 2.5σ of what was put in; with 400 models it reports that it has not converged; six kinds of bad request refused |
| MCP: a model spectrum written by `atmosphere_spectrum`, 60 ppm noise added, fitted from the file (`mcp/test.mjs`) | T 1304 +42 −35 K (1300), log H2O −3.08 +0.45 −0.34 (−3.30), radius 1.3774 +0.0047 −0.0067 (1.38); 5908 models in 32 s |
| Python: the same kind of spectrum through `esl.retrieve_atmosphere` (`python/tests/test_atmosphere.py`) | each of three parameters within 3σ; an unconverged run says so |
| What the speed-ups cost, same model against 60 layers and the tables as shipped, R = 30 bins, hot Jupiter in equilibrium | 30 layers: 8 ppm rms; bins joined by 2: 4 ppm (9 with 30 layers); by 4: 20 ppm; by 7 (model bins as wide as the data's): 57 ppm |
| A spectrum file without bin edges | the bins are taken to meet halfway between neighbouring wavelengths, exact on a regular grid; a gap is not bridged |

Two faults were found by fitting, in the page, a spectrum made by the page's own full model (60 points at 50 ppm;
the answer came back 3σ off), and are mended:

1. A file with wavelengths and no bin edges was compared with the model at each wavelength, not with its average over
   the band. Bands are now worked out from the spacing.
2. The model was put on the data's bins by counting whole model bins whose centres fall inside, which is wrong by up
   to half a model bin at each edge: 23 ppm rms with bins joined by 2, 31 by 4, 102 by 7. Model bins are now weighted
   by their overlap with the data bin (`binner` in `src/core/retrieval.js`): 4, 20, 57 ppm. The default joins only as
   far as leaves three model bins in one data bin.

The stored runs made before this (the forty noise draws, the 400-point and slice-sampling repeats) used the first
binning for data and fit alike, so they are self-consistent and what they show about the sampler and the error bars
stands. The 400-point and slice-sampling repeats were not rerun (3 to 4 hours each). The two end-to-end examples
were (below), and so were the forty noise draws (2026-11-23, the same seeds, data and fit both binned the new way,
40 fits of 84,076 to 130,845 models, all converged; `runsOverlap` in `tools/examples/ariel_retrieval_clear_seeds.json`):

| Parameter | Scatter of (median − truth)/σ | 16 to 84% range holds the truth (27.2 ± 3.0 of 40) | Mean offset (σ, ±0.16) | Against the old binning: rms shift, largest shift (σ), ratio of error bars |
| --- | --- | --- | --- | --- |
| Teq | 0.81 ± 0.09 | 27 | 0.29 | 0.10, 0.17, 1.01 |
| log κ_IR | 0.89 ± 0.10 | 28 | −0.31 | 0.09, 0.17, 1.00 |
| log γ | 0.72 ± 0.08 | 28 | −0.50 | 0.09, 0.17, 1.02 |
| [M/H] | 1.03 ± 0.12 | 27 | −0.40 | 0.08, 0.16, 0.99 |
| C/O | 1.11 ± 0.13 | 27 | −0.40 | 0.07, 0.15, 1.00 |
| Radius | 1.09 ± 0.12 | 26 | −0.06 | 0.09, 0.23, 1.01 |
| Night-side contrast | 0.97 ± 0.11 | 29 | 0.16 | 0.08, 0.18, 1.00 |

The error bars are the right size with the new binning as with the old, and no fit moved by more than a quarter of
its error (worst run: C/O at 3.1σ from the truth, as before). The offsets of the medians are the same too, which is
no second measurement of them: the noise seeds are the same forty, so the two sets share their chance. The shifts
are not the binning's error alone, since the simulated spectra changed with the fit. After the two changes the same fit in the
page returned Teq 1090 +7 −6 K (1100), [M/H] 0.35 ± 0.09 (0.48), C/O 0.48 ± 0.04 (0.5) and radius 1.2806 ± 0.0007
(1.279; 2.4σ, the furthest), χ² 44 for 60 points, in 17,186 models and 6 minutes (30 layers, bins joined by 2,
against data from 80 layers and no joining). The page's tool was first run by hand in a browser (also isothermal, three
parameters: 8 s, T 1282 +13 −15 K for 1300).

The Retrieval page (2026-11-23, `analyze/retrieval/`). The page adds no science: it calls `retrievalSetup` and
`runRetrieval` in a worker of its own (`src/retrieval/retrieval.worker.js`), which the Atmosphere page's fit now uses
too, so a fit no longer blocks a page and Stop ends it by ending the worker. Two pieces of `src/core/retrieval.js`
are new and checked in `test/retrieval.test.mjs`:

| Check | Result |
| --- | --- |
| A simulated spectrum (`simulateSpectrum`) against the model's bins weighted by overlap, worked out again in the test | equal to 3e-18 on 64 bins at R = 40; (value − truth)/error has mean 0.11 and scatter 0.90 (0 ± 0.13 and 1 ± 0.09 expected); the same seed repeats, another differs; an upside-down range, zero noise and R = 1 are refused |
| The posterior's band on the spectrum (`posteriorBand`, 60 draws) against the percentiles of 400 other draws taken in the test | mean half-width 0.97 of theirs (tolerance ±0.25), median within 0.15 of a half-width; the band is 0.22 of the data's errors wide (four parameters from 54 points: about 0.27 expected) |

The page and the assistant's tools in a headless browser (`test/retrieval_check.py`, not part of `npm test`: it needs
the dev server and runs real fits, about five minutes):

| Check | Result |
| --- | --- |
| The page's first example fitted with the Fit button: 48 simulated points, 1 to 5 µm, 60 ppm; T, H2O, CO2 and radius free with the default limits | converged in 15,607 models (two minutes with eight other jobs on the machine), χ² 34.6 for 48 points; medians +1.5, +0.4, +0.7 and −0.6σ from what was put in (tolerance 3σ); table, corner plot and band drawn |
| Stop pressed during a fit | the fit ends within a second, nothing is kept, and the next fit starts normally |
| The same spectrum without CO2 in the model | Δ ln Z = −49.1 ± 0.5 (χ² 139 against 35): the table of fits says "strongly disfavoured" |
| A three-column file in ppm; a file that is not a spectrum | read, with the note that its bins are taken to meet halfway; refused in words |
| Samples and result saved | the weights sum to 1.00000 over 1718 rows; the JSON holds the limits, the data and the best fit |
| Scripted dialogue, Retrieval page: `retrieval_load_spectrum`, `retrieval_set` (CO2 off, two limits), `retrieval_run`, an answer | four requests; the model is sent T 1450 +45 −41, log H2O −3.35 +0.47 −0.32, radius 1.3782 +0.0056 −0.0081, ln Z 342.72, χ² 139.2 (the same no-CO2 fit as above, with narrower limits); the page shows the file, the three free parameters and the corner plot |
| Scripted dialogue, Atmosphere page: `atmosphere_set` (Guillot), `atmosphere_fit_spectrum` on 45 points at 60 ppm made from the page's own model | converged in 2822 models: Teq 1165.7 +6.4 −6.8 K (1166), radius 1.2793 ± 0.0003 (1.279; 1.1σ), χ² 54.6 for 45 points; the page's model is then the fit |

In the dialogues the language model is played by the test (a fixed sequence of tool calls answered at the LM Studio
preset's address), so they check the chat, the harness, the tools, what is sent back and what the page shows, and
not whether a real model chooses these tools: that was not run. The first dialogue run found a fault: the Atmosphere
tool's reply carried the whole model summary and the harness cut it in mid-JSON; the reply is now short. Not checked:
the eclipse and night-side kinds through the page (the core handles them, `test/retrieval.test.mjs`; the page's
controls for them were not driven), a fit of a published spectrum, and phones beyond one look at 375 px (nothing
overflows the page; the parameter table scrolls sideways in its card).

The cost is the limit: 38 and 85 minutes on one core, so models in parallel are the next step.
What it is not: the spectra are the model's own, binned
and given Gaussian noise of ArielRad's size. Data and fit both use opacity bins joined by 4 (see "Reached from"
above for what that costs against the full tables: about 20 ppm rms, a third of Ariel's errors, which a
retrieval of real data would feel and this one does not). No light curves were simulated and reduced in it, no systematics or
stellar activity were added, and the model that fits is the model that made the data (the same opacities, the same
assumptions): it shows that the pipeline recovers what it is given and how tight Ariel's noise makes the answer, not
that a real planet would be recovered. The night side is taken as measured with the precision of an eclipse per
orbit, an assumption standing in for a phase-curve fit.

The Star page's lookup (`src/core/starcat.js`). Magnitudes and the parallax come from Gaia DR3, 2MASS, AllWISE and
Tycho-2 through VizieR; the CfA mirror answered requests from a web page on 2026-11-20 and is asked first (the CDS
service was down). A planet host's position, log g and [Fe/H] come from the site's own catalogue; other names are
resolved by the server, which failed for some names while CDS was down. Gaia is asked first and the other
catalogues at the position the star had at their epochs: for GJ 1214 (0.95 arcsec a year) 2MASS is asked 15.6
arcsec from Gaia's position and the right star is found. Saturated WISE bands, 2MASS bands not of quality A and
upper limits are listed and switched off. The test uses stored answers; the live lookup was run once in a headless
browser (GJ 1214: 10 magnitudes found and fitted). One mirror failed to return AllWISE for WASP-39 on one try: the
page then says which catalogue did not answer. NASA's Exoplanet Archive does not allow requests from a web page and
is not used.

The Atmosphere page while it computes, and its colour figures (2026-11-20). While a model is running the figures
and status lines are dimmed and a "Calculating" tag is shown, because what is on the page then belongs to the
previous model. The colour figure has two axes: the eye's three responses on the left; on the right the planet's
reflected light, its thermal glow and their sum on one scale (reflected = estimated albedo × the star's flux at
the planet, (R★/a)² of its surface flux; thermal = the day side's emission; both per unit area and wavelength), and
the star's spectrum on its own scale. A second figure shows, across the same wavelengths, the extinction of every
constituent at the level where the atmosphere turns opaque to visible light from above (vertical optical depth 1 at
0.55 µm), with which of them leads at how many wavelengths and what share scatters. For the default planet: Rayleigh
scattering leads over 43% of the visible, sodium over 41%, potassium over 17%; at a typical wavelength 5.5% of the
extinction scatters, so the planet is dark, and what it does reflect is blue, shortward of 0.5 µm. That edge at
0.5 µm is where the sodium table's blue wing ends: far-wing profiles of the sodium D lines broadened by hydrogen do
fall steeply beyond a satellite feature in the blue, but the sharpness of the step in the shipped table was not
checked against the source profile, and the planet's colour hangs on it. Checked by headless screenshots.

The assistant on the Atmosphere and Star pages (2026-11-20). Both pages now declare tools to the site's assistant
by the contract the Photometry and Spectroscopy pages use (`window.__esl.<page>`, `src/assistant/pages.js`), and
`navigate` knows them. Atmosphere: `atmosphere_get`, `atmosphere_set` (profile, chemistry, gases, clouds, planet and
star), `atmosphere_load_world`, `atmosphere_lookup_planet`, `atmosphere_spectrum`. Star: `star_get`, `star_lookup`,
`star_set`, `star_export`. Each goes through the page's own state and functions, waits for the calculation, and
returns numbers with their errors, never whole spectra or samples. Checked by calling the tools in a headless
browser: on the Atmosphere page a cloud deck at 1 mbar with ten times the metals was set (the spectrum's range fell
from 2056 to 1502 ppm), Titan was loaded and its spectrum tabulated, and a negative temperature was refused; on the
Star page a band was left out and refitted (6087 to 6093 K), the fits were listed for comparison and the LaTeX was
written. Not checked: a conversation with a real language model using these tools (a scripted dialogue for the Atmosphere
page's fit and for the Retrieval page is in `test/retrieval_check.py`, see "Retrieval"; the Star page has none), and
the Plan, Observe and Search pages' existing tools were not revisited. The MCP server has `atmosphere_spectrum`,
`atmosphere_retrieve`, `star_fit` and `star_match_spectrum`.

Speed, profiled (2026-11-20). SED fit: 30 to 55 thousand models in 2 to 4 s (0.08 ms each: an interpolation of
eight spectra and 420 extinction factors); nothing to gain worth the complexity. Retrieval model: 4.8 ms
(isothermal, two gases) to about 20 ms (chemistry, four gases, three columns for day, night and limb); of that the
mixing kernel is already WebAssembly and the cross-section interpolation is the largest remaining part. A retrieval
of 7 to 9 parameters takes 10 to 40 thousand models. Not done: models in parallel workers.

The download (`src/atmosphere/bundle.js`, `test/bundle.test.mjs`): the zip's files hold the spectrum (1023 bins, with
each gas alone), the profile (every layer and gas), the opacity by absorber at one level per decade of pressure and
every wavelength (8 levels for Titan, not its 80 layers; the value in the file equals the model's to 1e-4), both maps
and the colour data; `figures.py` in the zip redrew all five figures from those files alone. In the browser the
download was run once headlessly (11 files, 2.3 MB); the figures it makes were not compared pixel by pixel with the
page's. The hover highlight was checked by a headless pointer and one screenshot, not on a touch screen.

Line strength in the source tables, and a repair (2026-11-20, after the owner asked for the sodium "line math" to be
checked). A line's cross-section integrated over frequency is (πe²/m_e c)·f whatever its width. Integrating each
ExoMolOP k-table over all its bins, at 1e-5, 1e-3, 0.1, 10 and 100 bar relative to 10 bar:

| Gas | 1e-5 bar | 1e-3 bar | 0.1 bar | 100 bar |
| --- | --- | --- | --- | --- |
| CO2, CH4, SO2, TiO, VO, HCN, NH3 (1000 K) | 0.98 to 1.02 | 0.99 to 1.02 | 1.00 to 1.01 | 0.86 to 0.93 |
| CO (1000 K) | 0.94 | 0.93 | 0.99 | 0.93 |
| H2O (1000 K; at 500 K) | 0.78; 0.59 | 1.00; 1.20 | 0.94; 1.00 | 0.96; 0.94 |
| H2S (1000 K) | 0.85 | 0.95 | 0.95 | 0.95 |
| **Na (1000 K)** | **1.7e5** | **1.7e3** | **17** | 1.1 |
| **K (1000 K)** | **1.0e5** | **1.0e3** | **10** | 1.1 |

The molecules conserve their strength to a few per cent (water loses up to 40% at the lowest pressure and
temperature; every gas loses 5 to 20% at 100 bar, where wings leave the tabulated range or are cut). Sodium and
potassium do not: against (πe²/m_e c)·f with the NIST oscillator strengths of the D lines (0.320 + 0.641 for Na,
0.333 + 0.670 for K) the tables are right at 10 bar (1.05) and too strong as 1/pressure below it. The far wings
scale with pressure as they should; the excess sits in the bins holding the line centres, with a top k-value
15,000 times the Doppler-core peak at 1e-5 bar, as if a core narrower than the calculation's grid step had been
given the width of the step. `repair_resonance` in `tools/opacity/build_opacity.py` now replaces, wherever the
doublet's strength exceeds 1.3 times the rule, the bins within 200 cm⁻¹ of it by the k-distribution of two Voigt
profiles: Doppler width from the temperature, strength from the oscillator strengths, and a Lorentz width chosen
so that the profile meets the table's own wings at the edge of the replaced region. After it the strength is 1.00
at every node, the wings join to 0.3% (Na) and 20% (K), and the fitted width is 0.33 cm⁻¹ per bar at 1000 K
(for comparison only: of the size of published Na-H2 broadening).

What it changed. Transit depths in the bins of the D lines by up to 106 ppm (Na) and 137 ppm (K) for the default
planet; the shipped tables against the repaired full-resolution ones are now within 2 ppm rms, 14 ppm at most.
The heating of the thin upper layers by those two lines, which made the hot, atomic-hydrogen top described below,
is gone without any hold: 1022 K at 1e-8 bar where the unrepaired tables gave 1884 K. The comparison with
petitRADTRANS is untouched: it uses the unrepaired tables in both codes, so it never could see this.
Not checked: the second resonance doublets (330 nm, 404 nm; below the repair's threshold), lines from excited
states, and whether Allard's far-wing shape itself survived ExoMolOP's processing (the step at 0.5 µm in sodium's
blue wing is in the source). The cause is inferred from the numbers, not from ExoMolOP's code, and has not been
reported to its authors: that is the owner's to do. `--no-repair` builds the tables as shipped.

The hot, hydrogen-rich top of the first self-consistent profiles was an artefact, found when the owner asked where
the atomic hydrogen came from (2026-11-20). With the model's top at 1e-8 bar the closure gave 1884 K there over
1010 K at 1e-5 bar, and the chemistry, read at 1884 K and 1e-8 bar, made 89% of the hydrogen atomic. The cause:
in the thinnest layers the ratio of starlight absorbed to heat lost (γ = 14) is set by the cores of the sodium and
potassium lines, which were counted as heating. With those two gases' lines left out the top is 978 K. In gas that
thin an excited atom re-emits its photon long before a collision can take the energy (at 1e-8 bar by a factor of
millions), so the lines scatter and heat nothing; and the opacity tables end at 1e-5 bar. The profile is now held
at its 1e-5 bar value above that pressure (`tp.pIso`; `null` removes the hold): 1008 K at the top, atomic
hydrogen 2e-5 (`test/climate.test.mjs`). (Written before the tables were repaired: the paragraph above gives the
root cause. The scattering argument holds for a real atmosphere, but what produced 1884 K here was the tables'
excess line strength; with it removed the unheld top is 1022 K.) An estimate of the
thermalisation probability of each line was tried first; it needed a quenching cross-section known to me only to a
factor of a few and changed nothing below 1e-6 bar, so the hold was preferred. What this leaves out is real: hot
Jupiters do have hot, atomic upper atmospheres, heated by the star's extreme ultraviolet and feeding the escaping
wind, and the model has none. Its temperatures above 1e-5 bar are a placeholder, and transit depths in the cores of
the strongest lines, which form up there, inherit that.

The sodium and potassium lines in emission. With the hot top they appeared in emission (brightness temperature
+349 K in the sodium bin); with the hold they are in absorption (−68 K). Either way they make no visible eclipse
depth, and not because of the bin width: at 0.59 µm a 1100 K planet is some 1e-10 of its star per unit area, and the
eclipse depth there is 1.5e-4 ppm (0.1 ppm with the hot top), against 870 ppm at 4.5 µm.

The 3D view and the page's defaults (2026-11-20). In the planet view the star now hides the planet when it lies in
front of it, so an "Eclipse" viewpoint (from beyond the star, the full day side beside the star's limb) shows the
planet going behind as the view is turned; the "Against the star" view no longer rotates, since it is a view along
the line of sight and its planet disc stayed in front from every side. The "two day sides" came from a night side
that glowed like the day side: the page now starts with a night side 300 K cooler. It also starts in chemical
equilibrium with nine gases ticked, condensation on and the profile from the gases ("Radiative balance"); the first
model takes several seconds and each later one about 1.1 s. The cutaway has a legend (the colour scale with its
ends, what the rings are, which half is day); the level where half the starlight passes the limb is a red ring. The
swatches under the view are the star, the planet (reflected light and its own glow together) and, with the
cutaway, that ring. The spectrum plot's curves can be picked out by pointer or tap like the other two plots'. Checked by headless screenshots; the eclipse view was not looked at
on a real GPU.

Speed (`tools/opacity/speed_study.mjs`; six gases, transmission only, Node 22 on this machine):

| Tables and layers | Bins | ms per model | Against the shipped tables at R = 100 |
| --- | --- | --- | --- |
| As shipped (0.3 to 50 µm, R = 200), 60 layers, JavaScript | 1023 | 274 | |
| The same with the WebAssembly kernel | 1023 | 189 | identical (1e-14) |
| Cut to 0.6 to 5.3 µm | 437 | 81 | identical |
| Bins joined in pairs (R = 100) | 218 | 41 | 2.1 ppm rms, 20.5 ppm at most |
| 40 layers | 218 | 26 | 3.5 ppm rms, 24.2 ppm at most |
| The same, temperatures unchanged and only abundances moved | | 18 | |

Three quarters of a run is the mixing of the gases' k-distributions (a sort of 144 sums per pair of gases, bin and
layer). That loop was compiled to WebAssembly from Rust (`tools/wasm/mix.rs`, 28 kB): 2.6 times faster than the
JavaScript loop on its own, with the same extinction to 1e-14; a straight port gave 1.4 times, the rest came from
sorting the bit patterns as integers and a series for ln k (7e-10 from `Math.log`), which the JavaScript loop now
uses too. SIMD made no difference. The GPU was not tried: the cost is a sort per bin, which a fragment shader does
badly, and transmission and emission, which it would do well, are a fifth of the time. With a cache the mixed
result is also kept, so a change of cloud, star or radius costs 48 ms where it cost 240. For a retrieval the
remaining factor is running several models at once in workers, which is not built.

Chemical equilibrium (`src/core/chemistry.js`; the table is made by `tools/chem/build_chem.py` with FastChem 4.0.4):

| What | Result |
| --- | --- |
| The table against FastChem at 165 points off its nodes (400-3400 K, 1e-7 to 30 bar, [M/H] -0.9 to 2.4, C/O 0.15 to 1.4), 18 species, mixing ratios above 1e-10 | 0.061 dex rms, 1.38 at worst (SO2); away from C/O 0.9-1.1 and up to 100 × solar 0.018 dex rms, 0.16 at worst; mean molecular weight within 1.1% (with straight lines in [M/H] and C/O, before 2026-11-22: 0.071, 1.49; 0.028, 0.29; 3.3%) |
| [M/H] and C/O interpolated by a monotone cubic (Fritsch & Butland 1984) against straight lines, FastChem at off-node points away from C/O 0.9 to 1.1 (1595 values) | 0.018 dex rms against 0.028; equal at the nodes; leaves the range of two neighbouring nodes by 7e-3 dex at most; jump of d log H2O / d(C/O) at the nodes 0.5 to 0.8 at most 0.001 where the lines gave 0.06 to 3.7. Temperature and pressure are still linear |
| FastChem against our own solution of the H-He-C-N-O gas (15 species, mass action and element conservation, Newton iteration; sharing only the equilibrium constants), 92 points | CO, CO2, H2, H, He identical to 4 decimals; H2O 0.009 dex rms, CH4 0.010, HCN 0.023 (0.10 at worst, C/O > 1 above 2200 K) |
| The same with FastChem's full set of elements | 0.079 dex rms for C/O up to 0.7, orders of magnitude at C/O = 0.95-1: oxygen held by Si, Mg and other metals shifts the balance, so the table uses the full set |
| The 1/T coefficient of ln K against dissociation energies | H2 4.473 eV (4.478), CO 11.116 (11.09), N2 9.756 (9.76), OH 4.391 (4.39) |

The first version of the grid (8 metallicities, 10 values of C/O) was off by up to 3.5 dex near C/O = 1 and above
100 × solar; nodes were added there. No second thermochemical database was compared, and the table is gas phase
only: TiO, VO, Na and K are overstated where they would condense.

Escape and ionization (`src/core/escape.js`, `src/core/ionization.js`). These are estimates; the checks are of the
arithmetic, not of the physics against a planet:

| What | Result |
| --- | --- |
| Energy-limited rate, Roche factor and absorption radius against Table 2 of the owner's mass-fractionation notes (GJ 1214 b, HD 97658 b) | within 0.32% (1.47e9 and 1.98e9 g/s) |
| Crossover mass against the formula by hand; limits of the fractionation factor | to 1e-12 |
| Diffusion coefficient scaled from the measured H-O value, against the measured H-He and H-D | 0.57 and 0.92 of them: C, N, S, Na carry about a factor of two |
| Time integral with a constant flux | rate × time to 1e-9; the Rayleigh enrichment to 1e-6; 200 log-time steps within 3e-5 of 2000 |
| The Sun's XUV flux today from 29.7 t^-1.23 | 4.58 erg cm⁻² s⁻¹ at 1 AU (Ribas et al. 2005 measure 4.64) |
| Sodium cross-section, electron-impact and recombination fits against a second evaluation of the published formulas | 3.2e-3 at worst over 12 values |
| The same fits for hydrogen against textbook values | 6.33e-18 cm² at threshold (6.30e-18), 4.19e-13 cm³ s⁻¹ at 10⁴ K (4.18e-13) |
| Sodium balance in a 1300 K atmosphere | the rate equation closes to 6e-11 in every layer; half ionized at 1.8e-4 bar (the notes' figure for XO-2 b reads about 1e-4 bar, with a solar spectrum) |

| Recombination to the ground state from the cross-section by detailed balance, on hydrogen | 1.59e-13 cm³ s⁻¹ at 10⁴ K (textbook 1.58e-13) |
| Potassium (Verner & Yakovlev 1995 4s shell; coefficients read from Verner's `phfit2.f`, whose H and Na entries equal the ones already in the code) | 9.1e-21 cm² at 285 nm; half ionized at 5.6e-4 bar where sodium is at 1.8e-4. Its recombination rate is sodium's and its electron-impact rate sodium's fit at 4.34 eV: estimates, not checked |
| Hydrogen and sodium ionized together | electrons equal the ions of both to 2e-16; hydrogen half ionized at 8e-9 bar, sodium at 1.8e-4 bar |
| Ionization in the model's plots (Na at 2e-6) | sodium's extinction falls to 0.2% at 3.7e-7 bar and is unchanged at 21 mbar; the D-line bin drops from 22368 to 22340 ppm at R = 200 |
| The sodium D lines | the depth Na adds peaks in the bin at 0.588 µm (2003 ppm, with the line cores recomputed) with wings on both sides (1098 at 0.58, 1054 at 0.60, 313 at 0.52, 167 at 0.80); table bin mean 5.8e-13 cm² there against 3.6e-20 at 0.58 µm |
| A night side 500 K cooler | limb layers at the mean of day and night to 1e-9 K; day and night fluxes those of the two profiles run alone; with no contrast identical to the one-column model (2e-9 ppm) |

A report that sodium showed only a slope, not a peak, was the plot and not the data: the spectrum's default range
began at 0.6 µm and showed the red wing alone. It now begins at 0.3 µm. The escape estimates are no longer on the
page (the spectra hardly respond to them); the code and its checks remain.

The crossover masses in those notes (24.5 and 30.8 amu) are not reproduced: their diffusion coefficient took
masses in grams where its table wanted amu, and was doubled. With the measured H-He coefficient the same rates give
14.1 and 16.6 amu.

Against petitRADTRANS 3.4.0, gases, 16 cases: each of the twelve gases alone and four mixtures, on a low-gravity
planet (1100 K, one scale height about 400 ppm of depth), a hot Jupiter (1600 K) and an ultra-hot Jupiter
(2300 K, for Na, K, TiO, VO; from 0.35 µm). Rayleigh scattering on, collision-induced absorption off, 120 layers.
"Same tables": ExoMolOP's R = 1000, 16 g-point k-tables in both codes, 2996 or 3535 bins. "Shipped": the tables
in `public/opacity/` with 60 layers, both spectra binned to R = 100.

| Case | Same tables, same interpolation: transit rms / max (ppm), flux rms | Same tables, our interpolation | Shipped tables |
| --- | --- | --- | --- |
| H2O + CO2 + CO + CH4, low gravity | 3.7 / 6.8, 0.32% | 5.8 / 56 | 10.4 / 57, 0.46% |
| H2O + CO2 + CO + CH4, hot Jupiter | 1.2 / 2.0, 0.20% | 2.6 / 21 | 3.6 / 16, 0.31% |
| Eight molecules, low gravity | 3.4 / 13.8, 0.36% | 5.4 / 50 | 13.5 / 50, 0.51% |
| H2O, CO, Na, K, TiO, VO, ultra-hot | 1.2 / 1.8, 0.41% | 3.2 / 41 | 7.2 / 29, 0.89% |
| H2O alone | 4.4 / 8.7, 0.31% | 5.1 / 54 | 8.7 / 51, 0.44% |
| CO2 alone | 4.5 / 11.4, 0.91% | 3.2 / 14 | 4.6 / 22, 1.69% |
| CO alone | 6.0 / 12.6, 0.97% | 9.2 / 85 | 12.9 / 81, 1.81% |
| CH4 alone | 2.9 / 5.2, 0.75% | 2.3 / 3.9 | 3.6 / 12, 1.28% |
| NH3 alone | 3.2 / 5.0, 0.47% | 2.6 / 4.1 | 3.5 / 13, 0.79% |
| HCN alone | 5.3 / 9.9, 0.76% | 3.5 / 12 | 5.6 / 17, 1.41% |
| SO2 alone | 3.4 / 8.5, 0.96% | 3.2 / 6.2 | 3.8 / 25, 1.80% |
| H2S alone | 4.5 / 8.0, 0.71% | 2.8 / 23 | 5.3 / 25, 1.30% |
| Na alone | 5.5 / 6.8, 0.16% | 4.4 / 35 | 10.4 / 54, 0.61% |
| K alone | 5.1 / 6.5, 0.08% | 5.3 / 27 | 13.9 / 65, 0.55% |
| TiO alone | 3.3 / 6.6, 0.22% | 1.6 / 4.0 | 5.6 / 28, 0.79% |
| VO alone | 2.7 / 6.7, 0.30% | 1.7 / 3.5 | 4.6 / 23, 0.66% |

With the same tables and the same interpolation the two codes agree to 1.2-6.0 ppm rms and 14 ppm at worst. The
reference has Rayleigh scattering by H2 and He only; this model also by the trace gases, which is worth up to
1 ppm of these differences (CO at 1e-3). Most
of that rms is a constant offset of +3 to +5 ppm in the single-gas cases (the scatter about it is near 1 ppm); its
origin was not found. The flux differences of the single trace gases (up to 1.8% with 60 layers) are at
wavelengths where such an atmosphere is transparent to the bottom of the model, so that the flux is the lowest
layer's temperature: for SO2 alone 1.80%, 0.94% and 0.49% with 60, 120 and 240 layers.

Three things this comparison found, each then settled against something other than petitRADTRANS:

1. **Putting a combined distribution back on the g-points** (`overlap` in `opacity.js`). Species are combined two
   at a time and the ng² sums reduced to ng values after each pair. The first version took the value interpolated
   at each node; that loses opacity at every step. `tools/opacity/mixing_study.mjs` carries random overlap out
   without intermediate steps (4096 joint samples per bin and layer, 64 intervals of g) on every tenth bin:

   | Reduction after each pair | Eight molecules: transit rms / mean (ppm), flux rms | Four molecules | Six absorbers, ultra-hot |
   | --- | --- | --- | --- |
   | value at the node (first version) | 36.6 / -26.3, 1.00% | 23.8 / -14.3, 0.50% | 8.1 / -4.6, 1.09% |
   | mean of k over the node's interval | 13.1 / +8.3, 0.34% | 7.5 / +0.7, 0.17% | 1.9 / +0.6, 0.67% |
   | exp of the mean of ln k (used) | 5.3 / -3.8, 0.09% | 6.2 / -5.0, 0.11% | 1.1 / -0.8, 0.18% |
   | petitRADTRANS, for comparison | 3.9 / -2.2, 0.37% | 6.0 / -2.9, 0.34% | 3.8 / +0.1, 0.33% |

   Reversing the order of the species changes the result by about 1 ppm rms; keeping the running sum on two or four
   times as many intervals gains 3-4 ppm at three to seven times the cost and was dropped. An earlier version of
   these notes blamed the 20.7 ppm of the four-molecule case on the top of the model; it was mostly this.
2. **Interpolating a table in temperature.** With identical tables, CO alone still differed by up to 95 ppm in the
   far wings of its bands, where σ rises tenfold per 100 K. petitRADTRANS's spectra are reproduced when σ itself
   is interpolated linearly in T (the "same interpolation" column); the model interpolates log σ in 1/T. Predicting
   each temperature node of the ExoMolOP tables from its two neighbours (400-2600 K, four pressures, 0.6-12 µm,
   σ > 1e-26 cm²; the spacing the shipped tables have), log10(predicted/actual):

   | | log σ in T | log σ in ln T | log σ in 1/T (used) | σ in T |
   | --- | --- | --- | --- | --- |
   | mean, twelve species [dex] | -0.021 to +0.004 | -0.010 to +0.005 | -0.001 to +0.006 | +0.010 to +0.068 |
   | rms, CO / CH4 / TiO [dex] | 0.065 / 0.034 / 0.049 | 0.054 / 0.019 / 0.030 | 0.050 / 0.017 / 0.026 | 0.141 / 0.071 / 0.146 |

   In spectra, a table with every second temperature node against the full one (R = 1000, one gas), transit rms
   in ppm for log σ in 1/T, log σ in T, σ in T: CO 0.7, 4.3, 15.0; CH4 3.0, 8.9, 4.7; CO2 4.0, 7.1, 15.5; TiO 0.5,
   2.0, 3.3; H2O 17.5, 20.3, 42.1 (means +3.0, -9.9, +31.1). So where the two codes differ by tens of ppm it is the
   interpolation, and the tables themselves favour log σ in 1/T. The other rules remain as `interpolation` in `gasExtinction` for these comparisons only
   (`tools/opacity/interp_study.py` for the nodes, `interp_study.mjs` for the spectra).
3. **Reducing the tables to fewer g-points** (`rebin_k` in `tools/opacity/build_opacity.py`). The mean of k over a
   node's interval keeps the bin's mean opacity but lets the top of each interval count for too much; with the
   interpolation fixed, the shipped H2O table was then 25.5 ppm rms (mean +20.7) from petitRADTRANS. The log mean
   gives 8.7 ppm (mean -1.6), and 10.3 against 23.3 for four molecules; it is the default.

The top of the model still matters in the strongest bands of a low-gravity planet: with a top at 1e-6 bar the
highest ray has an optical depth up to 0.20 at R = 1000, and moving the top to 1e-8 bar changes those bins by 100
to 250 ppm. The page reports this optical depth and warns above 0.05; its own default is a top at 1e-8 bar with
80 layers. Mixing two gases by random overlap is itself approximate: for two synthetic uncorrelated line spectra
whose joint distribution is known exactly, the transmittance after mixing two 16-point distributions is off by up
to 0.008, against 0.002 for the exact joint distribution on the same 16 points. petitRADTRANS drops a species
whose largest k is under 1% of the largest window opacity of the others; here such a species is added as a grey
term (under 1 ppm of difference from resorting everything).

### Resolution, size and speed (`tools/opacity/study.py`, `study.mjs`)

Two planets (a WASP-39 b-like Saturn-mass planet, where one scale height is about 400 ppm of depth, and an
HD 189733 b-like hot Jupiter), H2O + CO2 + CO + CH4 with CIA and Rayleigh scattering, 60 layers; spectra binned to
R = 100 over 0.6-12 µm and compared with a reference run with 240 layers. Times are for one forward model
(transmission and emission) in Node 22 on an Apple M-series laptop, with the layers' cross-sections cached
(only abundances changed). The k-table rows were rerun after the changes above (log-mean mixing, 1/T); the
sampled rows were not (no mixing is involved; their times are from before).

**Which source.** ExoMolOP's R = 15000 cross-sections give transit depths 63 ppm higher on average (94 ppm rms)
than its own R = 1000 k-tables for water on the low-gravity planet (`study_single.mjs`): the lines are narrower
than R = 15000, and unresolved cross-sections overestimate absorption (Garland & Irwin 2019). The k-tables,
made from the full line lists, are therefore the source of what ships and the reference of the second table.
No line-by-line calculation was run to settle it independently.

Made from the R = 15000 cross-sections, against those cross-sections as they are:

| Table | MB per molecule | Transit rms / max (ppm), low gravity | Hot Jupiter | Emission rms | ms |
| --- | --- | --- | --- | --- | --- |
| sampled, R = 1000 | 5.5 | 221 / 820 | 62 / 236 | 6.7% | 32 |
| sampled, R = 3000 | 16.4 | 121 / 473 | 34 / 127 | 3.1% | 96 |
| sampled, R = 10000 | 54.7 | 46 / 148 | 13 / 48 | 1.4% | 325 |
| k-table, R = 100, 8 g | 4.4 | 52 / 159 | 14 / 45 | 1.6% | 39 |
| k-table, R = 300, 8 g | 13.1 | 44 / 145 | 12 / 38 | 1.4% | 114 |
| k-table, R = 300, 16 g | 26.3 | 26 / 101 | 7 / 28 | 0.7% | 455 |

Sampling leaves noise that falls only as the square root of the number of points per bin; a k-table is better
per byte at every size.

Made from the R = 1000 k-tables (16 g-points), against those tables as they are:

| Table | MB per molecule | Transit rms / max (ppm), low gravity | Hot Jupiter | Emission rms | ms |
| --- | --- | --- | --- | --- | --- |
| R = 1000, 8 g | 48.6 | 31 / 87 | 8 / 19 | 0.95% | 418 |
| R = 333, 16 g | 32.4 | 14 / 78 | 4 / 20 | 0.35% | 559 |
| R = 333, 8 g | 16.2 | 39 / 127 | 11 / 31 | 1.2% | 137 |
| R = 333, 4 g | 8.1 | 147 / 370 | 36 / 85 | 4.0% | 49 |
| R = 200, 16 g | 19.5 | 15 / 48 | 4 / 14 | 0.43% | 338 |
| R = 200, 12 g | 14.6 | 22 / 61 | 6 / 17 | 0.64% | 181 |
| R = 200, 8 g | 9.7 | 39 / 98 | 11 / 27 | 1.2% | 83 |
| R = 91, 8 g | 4.4 | 45 / 163 | 13 / 48 | 1.5% | 39 |
| R = 333, 8 g, uint8 instead of uint16 | 8.1 | 40 / 127 | 11 / 32 | 1.2% | 139 |
| R = 333, 8 g, float16 | 16.2 | 39 / 126 | 11 / 31 | 1.2% | 138 |
| R = 333, 8 g, every 2nd T and P node | 4.6 | 43 / 123 | 11 / 33 | 1.4% | 137 |
| R = 333, 8 g, every 3rd T and P node, uint8 | 1.1 | 45 / 140 | 12 / 36 | 1.7% | 137 |
| **shipped: R = 200, 12 g, every 2nd node, uint8, log mean** | **2.06** | **14.0 / 85** | **4.1 / 15** | **0.41%** | **183** |

Every row but the last reduces the g-points by the mean of k over each node's interval. There, what decides the
accuracy is the number of g-points: 16 give about 14 ppm rms on the low-gravity planet, 8 about 39, 4 about 147,
whatever the resolution between R = 200 and 1000. Resolution above 200 buys nothing for data at R = 100. uint8
against uint16 changes the result by under 1 ppm; half the temperature and pressure nodes by about 4 ppm. The
shipped tables use the log mean instead (point 3 above), and at 12 g-points and 2 MB do as well as the 16-point
tables of 19 and 32 MB. With the log mean fewer points cost less than the table suggests: against petitRADTRANS at
R = 100, 8 and 10 g-points give 14.3 and 11.6 ppm rms for four molecules on the low-gravity planet (12: 10.3) and
21.6 and 16.3 for eight molecules (12: 13.4), at 1.4 and 1.7 MB per molecule; 12 is kept for the mixtures.
float16 is no better than uint16 at the same size (its steps near log10 σ = -25 are 1.8% in σ against 0.02%) and
`Float16Array` is absent in Node 22; it is decoded by hand and not used for storage. Time grows with the square
of the number of g-points (the species are resorted pairwise); the log mean costs about 40% more in that step than
the value at the node. With temperatures changing at every call (nothing cached), one model takes 220 ms for four
molecules and 60 layers, 300 ms with the page's 80 layers, and 870 ms with all twelve gases switched on.
Layers: 30, 60 and 120 layers differ from 240 by 11, 3.8 and 1.0 ppm rms in transit on the low-gravity planet and
by 0.44%, 0.11% and 0.02% in emission; an adaptive layer grid was not tried, because 60 uniform layers already
cost less than the tables.

### Not verified, not included

- HITRAN's site states no licence or redistribution terms for its data (searched 2026-11-20: the home page, the
  documentation, the citation policy, the CIA page and its readme); the five CIA tables shipped are derived from its
  files. The decision to ship them is the owner's. The tholin constants are Khare et al.'s published measurements,
  taken from the compilation distributed with LX-MIE (a GPL code; none of its code is used).
- No line-by-line reference; the comparison with petitRADTRANS shares its k-tables, so it says nothing about the
  line lists or about ExoMolOP's k-table generation.
- Collision-induced absorption was switched off in the petitRADTRANS comparison (the two codes' CIA files differ);
  ours is checked against the HITRAN file and as k n² in a slab. HITRAN's H2-H2 file stops at 1 µm and 3000 K:
  shortward and hotter the table is empty or clamped.
- The 3D "Planet" view (`atmoPlanetFrag` in `src/viz/shaders.js`) follows one ray per pixel through the model's
  layers: single scattering only, straight rays (no refraction), a point-like star for the shadow, the same
  atmosphere on the day and night sides (the model is one-dimensional). Its extinction per layer and colour
  channel is found from the model's limb transmittance by onion peeling (recovered to 5.5e-7 on a known profile),
  so the ring it draws in transit is the model's; its scattering coefficient is the model's; the interior's
  reflectance is the two-stream estimate below. Checked by eye, headlessly on a built copy: day side, terminator,
  transit, a silicate cloud, a Rayleigh haze. No reference image or second renderer was compared.
- Colours: true colour uses 0.38-0.75 µm of the model. For data that do not reach the visible a wavelength range
  (the plotted one, or an instrument's) is laid over 400-700 nm in log wavelength, shortest blue: false colour
  that keeps the order of the spectrum, not a claim about what an eye would see.
- The particle fit of Kitzmann & Heng (2018) is poor below x = 1 for absorbing grains (above); no Mie tables, no
  size distribution, no condensate species, no cloud microphysics.
- Escape: no hydrodynamic model, no measured stellar XUV spectrum, no comparison with an observed mass-loss rate
  (Lyman-alpha or helium 1083 nm transits); the planet's radius and orbit are fixed through the star's history. The
  temperature profile does not respond to escape, and no haze is produced from escaping or photolysed gas: the
  page says so beside the numbers.
- Ionization: hydrogen, sodium and potassium (potassium's recombination and electron-impact rates are estimates;
  molecules are not photodissociated; the chemistry carries no other free atoms); the star's ultraviolet is a blackbody for sodium and the Sun's history for hydrogen. The
  day-night option interpolates two given profiles and was compared with no circulation model or phase curve.
- Emission has no scattering and no reflected light. The day side's reflected colour in the 3D view is a
  two-stream estimate from the single-scattering albedo above optical depth 1; it was compared with nothing.
- The star is a blackbody in the eclipse depth and in the colours; its limb colours are those of a grey atmosphere.
- Mixing ratios are constant with height; there is no chemistry, no condensation, no thermal dissociation.
- The tables stop at 1e-5 bar and 3400 K (values are held constant beyond) and cover 0.30-49.99 µm.
- A constant +3 to +5 ppm against petitRADTRANS in the single-gas cases (same tables, same interpolation) is
  unexplained.
- Na and K are ExoMolOP's tables of the Kurucz lines with the Allard resonance-wing profiles; they were compared
  with petitRADTRANS reading the same files, not with its own Na and K opacities. TiO is 48Ti16O only.
- All twelve gases switched on take about 0.9 s per model; nothing was done about it (fewer g-points, or the
  GPU, are the options on the roadmap).
- HITRAN states no redistribution licence for the CIA files; the two derived tables (0.3 MB) are in
  `public/opacity/` uncommitted, for the owner to decide.
- The page was checked in the app's browser pane on the dev server (first load, every plot, both 3D modes, the
  cloud deck, emission, the hand-off to the Spectroscopy simulator) and headlessly on a built copy; the catalogue
  look-up, the CSV and PNG exports by clicking, touch, and narrow screens were not. With twelve gases the page
  fetches a gas's table when it is first switched on (6 files, 8.5 MB, at the start; 14 with everything on):
  checked headlessly on a built copy, where one model took 291 ms with the four default gases and 830-880 ms with
  all twelve. The offline check was not rerun after that change.

## Stellar rotation (Gaia DR4, TESS, ZTF)

Code: `src/core/rotation.js` (no DOM), the Star page's card "Rotation and variability (Gaia DR4)"
(`src/star/rotationcard.js`, figure `renderRotation` in `src/star/plots.js`), the SED fit's per-band `var`
(`src/core/sed.js`). Data: `tools/rotation/build_rotation.mjs` writes `public/rotation/hosts.json` (Gaia DR4's
`vari_rotation_modulation` and `vari_classifier_result` rows of the archive's planet hosts, through ESA's TAP and
`dr3_neighbourhood`: 4,536 hosts, 4,367 with a DR4 source, 2,366 in the rotation table, 1,369 classified) and
`public/rotation/epoch_files.json` (the sizes of the bulk repository's 33,470 epoch-photometry files in 1,788 regions).
A star's G, BP and RP epochs are read in the browser straight from the bulk repository (zstd Parquet, by HTTP range:
the file is found from the footers' source_id ranges, then only that star's pages are read; HD 189733: 3.1 MB in 31
requests, 5 s). Test: `test/rotation.test.mjs` (29 checks, about 3 min; references from
`.venv-sed/bin/python -I test/make_rotation_reference.py`: numpy, astropy 6.0.1).

Method. Epochs kept: finite positive flux and error, G with at least one CCD, BP and RP without the truncation flag
(bit 13 of `phot_ccd_proc_flags`), and within 6 robust widths (1.4826 MAD, at least three median errors) of the median.
Times TCB → TDB through `src/core/timescale.js`. Each band's mean is taken out per 300-day window (Gaia's calibration
and slow activity), then the generalised Lomb-Scargle periodogram (Zechmeister & Kürster 2009) of each band with 20 or
more epochs, 0.2 to 60 d, averaged over the bands; the false-alarm probability is Baluev's (2008) on G's own
periodogram. Amplitudes per band: the rms beyond the errors (√(robust variance − median error²)), the 5 to 95 % range
and twice the sinusoid's amplitude at the period.

| Check | Result |
| --- | --- |
| Epochs kept, 13 stars × 3 bands, against numpy | the same epochs; medians equal |
| BJD_TDB against astropy.time (TCB → TDB) | equal to 1e-5 s |
| Periodogram (G, five frequencies per star) against astropy `LombScargle` (`method='cython'`; its default `fast` method is an approximation, 2.6e-3 off) | 2.4e-10 |
| Period and peak power of the bands' average | the same period for all 13; power to 9.8e-10 |
| Baluev FAP | 4.7e-6 in log10 |
| rms, 5-95 % range, sinusoid peak-to-peak against numpy | 3e-11 mag |
| Injections on the real sampling of the 13 stars, 8 mmag semi-amplitude, P = 1.3 to 20 d | a steady sinusoid: 78 of 78; spots whose phase is redrawn every 90 days: 13 of 78 |

Against published periods (each from years of space or ground monitoring, at other epochs than Gaia's):

| Star | Literature (d) | Ours (d), FAP | DR4 `best_rotation_period` (d) |
| --- | --- | --- | --- |
| HD 189733 | 11.953 (Henry & Winn 2008) | 11.886, 2e-12 | 10.802 |
| AU Mic | 4.863 (Plavchan et al. 2020) | 4.868, 4e-5 | 2.490 (half) |
| V1298 Tau | 2.865 (David et al. 2019) | 3.044, 1.0 | 2.041 |
| TOI-837 | 3.004 (Bouma et al. 2020) | 2.987, 3e-8 | 1.287 |
| Kepler-17 | 11.89 (Désert et al. 2011) | 0.697, 0.10 | 4.445 |
| CoRoT-2 | 4.522 (Lanza et al. 2009) | 0.234, 0.89 | none |
| K2-33 | 6.29 (Mann et al. 2016) | 26.75, 5e-6 | none |
| WASP-10 | 11.91 (Smith et al. 2009) | 2.416, 4e-6 | none |

Ours: 3 of 8 within 5 % (V1298 Tau 6 % off), and where the highest peak is wrong the published period is not among the
next four either. The rule (300-day windows, the three bands averaged) was chosen on these eight stars, so 3 of 8 is
not an independent score. DR4's own table: none of the five with a period. A FAP under 1e-5 at a wrong period
(K2-33, WASP-10) shows that on Gaia's sampling (bursts about two months apart, spots that change within weeks) the
FAP does not say whether a period is right. Against DR4's table on the hosts where it has a period between 0.3 and
50 d from at least three valid segments (39 stars, `tools/rotation/compare_dr4.mjs`): the same period 11, ours double
1, DR4's in our top five 7, different 20. The card therefore shows a period as a candidate, with DR4's beside it.

Amplitudes. The rms beyond the errors in G (mmag): WASP-39 1.0, HD 209458 1.0, HD 97658 1.4, GJ 436 3.3,
HD 189733 6.9, GJ 1214 7.7, Kepler-17 9.0, K2-33 9.5, TOI-837 11.8, CoRoT-2 12.7, AU Mic 19.4, V1298 Tau 21.6. These
do not depend on a period being found. For quiet stars they include what is left of Gaia's calibration (about a
millimagnitude), so they are upper limits there; BP of the M dwarfs is faint (GJ 1214's BP 18.7 mmag is mostly noise
the errors do not cover).

SED fit with the variability term (`tools/rotation/sed_variability.mjs`, `sed_variability.json`). Each magnitude taken
at another epoch than Gaia's gets the star's rms in quadrature (bluer than BP: BP's; redder than RP: RP's; in
between: linear in wavelength); Gaia's own mean magnitudes get none. The six stars of `test/sed_benchmarks.json`,
magnitudes only, the priors of `test/sed.test.mjs`, three seeds each, with and without:

| Star | rms G/BP/RP (mmag) | Teff (K) without → with | R★ (R☉) without → with | fitted scatter (mmag) |
| --- | --- | --- | --- | --- |
| HD 209458 | 1.0 / 2.6 / 3.3 | 6088 ± 30 → 6088 ± 31 | 1.1617 ± 0.0117 → 1.1624 ± 0.0119 | 7.0 → 6.9 |
| HD 189733 | 6.9 / 9.4 / 8.4 | 5027 ± 19 → 5027 ± 20 | 0.7632 ± 0.0070 → 0.7636 ± 0.0071 | 7.0 → 6.0 |
| GJ 436 | 3.3 / 4.7 / 2.9 | 3423 ± 41 → 3423 ± 41 | 0.4299 ± 0.0138 → 0.4303 ± 0.0136 | 99.3 → 98.9 |
| HD 97658 | 1.4 / 2.6 / 5.3 | 5175 ± 31 → 5175 ± 31 | 0.7421 ± 0.0099 → 0.7421 ± 0.0098 | 39.7 → 38.5 |
| GJ 1214 | 7.7 / 18.7 / 6.4 | 2997 ± 20 → 2998 ± 20 | 0.2221 ± 0.0048 → 0.2222 ± 0.0048 | 85.3 → 86.4 |
| WASP-39 | 0.9 / 0.5 / 0.9 | 5501 ± 94 → 5506 ± 97 | 0.9196 ± 0.0103 → 0.9194 ± 0.0101 | 4.2 → 4.1 |

No change: every shift in Teff and R★ is within the spread of the three seeds and under a tenth of the error, and
ln Z moves by −0.05 to +0.28. The reason is that the fit already has a free scatter term, which at 4 to 99 mmag is
larger than any of these stars' variability; on HD 189733, the most variable, the term takes over part of what the
scatter absorbed (7.0 → 6.0 mmag) and nothing else moves. The term stays optional (a switch on the card): it makes the
error budget explicit rather than better on these stars, and it could matter for a star more variable than its
fitted scatter (young stars like AU Mic, 19 mmag) — not tested, as no such star is among the benchmarks.

### Rotation from TESS and ground surveys

Can the light curves the survey already uses give a host's rotation, and is there a second source to trust? Code:
`segmentsFrom`, `acfPeriod`, `denseRotation`, `seasonsOf` in `src/core/rotation.js`; studies
`tools/rotation/tess_rotation.mjs`, `tess_inject.mjs`, `ground_rotation.mjs` (their JSON beside them); checks in section 7
of `test/rotation.test.mjs` against numpy + astropy (`test/make_rotation_reference.py`, `test/rotation_dense_reference.json`).

Not the survey's flux. `prepareParts` flattens each sector with a window of hours chosen for transits: on HD 189733
it leaves 0.3 to 0.9 ppt of a 6 to 12 ppt modulation and no rotation period (6.0, 1.3, 7.6 d for 11.95). Rotation is
measured on the flux as delivered (`prepareParts` keeps it as `raw`), transits of the archive's planets masked
(1.5 durations).

Method. Each sector (TESS) or season (ground; split at gaps over 30 d, ZTF also per field) on its own, since each
pipeline normalises its segments separately: divided by its median; binned, 30 min for TESS, one point per night for
ground surveys (bins from noon UT; with 30-min bins SuperWASP's highest peak is the one-day alias in most seasons);
flares over 4 robust widths above a running median of half a day dropped (against the sector's median instead, the
bright half of a large spot modulation went too: AU Mic sector 1, 44 ppt left as 15, its period read as a third).
Then the Lomb-Scargle peak (0.2 d, or 2 d for nights, to half the segment), the autocorrelation period (McQuillan,
Aigrain & Mazeh 2013; the second ACF peak only when 1.2 times the first, else noise doubles a plain sinusoid about half
the time) and the 5-95 % range. A segment's period is its LS peak, or the ACF's when that is twice the LS peak (two
spot groups: TOI-837 sectors 37 and 90, LS 1.51 and 1.48 d, ACF 3.04 and 2.98 for 3.00). A segment counts as a
detection at LS power 0.4 or more with the ACF agreeing (its half, equal or double); the star's period is the median of
its detections; `reliable` needs two of them within 10 %. The 0.4 was chosen on these stars: every TESS sector of the six
rotators found had 0.42 to 0.94, the quiet hosts 0.16 to 0.34.

| Check | Result |
| --- | --- |
| Binning, masking, flare clip, LS, ACF, detection rule against numpy + astropy (two synthetic light curves; 10 TESS hosts and 6 ZTF sets of real segments) | the same bins; LS power, periods and ranges to 3.7e-10; the same detections |
| Synthetic: two spot groups at 4.3 d (TESS-like, with flares and masked transits); 9.7 d on ground nights with nightly offsets | 4.28 d; 9.74 d |
| Injections into the real PDCSAP of HD 209458 (0.6 ppt range), 0.5 ppt semi-amplitude, 4 phases × 2 sectors | detected at the right period 8 of 8 from 1 to 11 d, 3 of 8 at 13 d, 0 at 16 and 20 d |
| The same into WASP-39 (V = 12.1, 3.3 ppt range) | 0.5 ppt: 0 of 8 anywhere; 2 ppt: 8 of 8 at 1-2 d falling to 3 of 8 at 13 d, 0 at 16 and 20 d |
| Transits left in, quiet hosts | HD 209458: 3.52 d (its orbit) in one sector; WASP-39: 4.04 d (orbit 4.055). Masking is needed |

Against the literature (the same eight stars as above; TESS PDCSAP, transits masked):

| Star | Literature (d) | TESS (d), sectors detected | ZTF (d), seasons detected | SuperWASP |
| --- | --- | --- | --- | --- |
| HD 189733 (V 7.7) | 11.953 | 12.08, 3 of 3 | saturated | 38 points |
| AU Mic (V 8.8) | 4.863 | 4.85, 3 of 3 | saturated | nothing detected |
| V1298 Tau (V 10.1) | 2.865 | 2.93, 2 of 2 | saturated | nothing detected |
| TOI-837 (V 10.6) | 3.004 | 2.98, 7 of 7 | south of ZTF | none |
| Kepler-17 (V 14.3) | 11.89 | 10.53, 2 of 9 (11 % short) | r 12.22, 3 of 10; g 12.01, 2 of 8 | nothing detected |
| CoRoT-2 (V 12.5) | 4.522 | 4.58, 1 of 2 | g 4.59, 3 of 9 | none |
| K2-33 (V 15.8) | 6.29 | 6.08, 1 of 1 | r 6.24, 1 of 7; g 8.04, 2 of 8 (disagree) | none |
| WASP-10 (V 12.4) | 11.91 | none | g 11.00, 1 of 3 | nothing detected |
| HD 209458, WASP-39 (quiet) | none | none | | |

TESS: six of eight within 5 % (the 12-day HD 189733 included, being bright), no false detection on the quiet hosts.
The two misses are the faint 12-day stars: PDC's cotrending takes out part of a slow signal when the star is faint
(Kepler-17's PDCSAP range is like SAP's, but its sectors' peaks fall at 1 to 8 d in seven of nine), and SAP is no way round it: on the quiet
hosts SAP gives 12.9 to 13.9 d in three of four sectors, TESS's 13.7-day orbit in the scattered light. A TESS period over about 10 d, from a star
fainter than about V = 12, is not to be trusted; over 13 d a sector cannot give one.

ZTF (IRSA, 2018 on, `catflags` < 32768, nights): the second source for stars fainter than V ≈ 12 (it saturates there)
north of −30°. With two agreeing seasons, right for Kepler-17 in both bands (12.0 to 12.2 d, which shows TESS's 10.5 is
PDC's) and CoRoT-2, and wrong for none; K2-33 and WASP-10 get no period. Each season shuffled over its own nights still
passes the detection rule 0 to 16 % of the time (20 shuffles per season), so one season is no evidence. ZTF's rms beyond
its errors (each field and season about its own median, then pooled) is 1.2 to 2.2 times Gaia's on three of the four
stars (Kepler-17 10.8 and 17.5 mmag in r and g for Gaia's 9.0; WASP-10 10.3 for 7.6; K2-33 16.8 and 20.6 for 9.5) and
nothing on CoRoT-2 (Gaia 12.7), whose quoted g errors (23 mmag) are as large as its scatter although its nights show the
4.6-day spots: its errors are no calibration of the star's scatter, so as an amplitude it is at best an upper bound,
and Gaia's rms stays the SED fit's term. (The median of the seasons' own values, used first, gave CoRoT-2 6.5 or 0
mmag depending on 33 masked points; pooled, 2,288 of the survey's 4,296 bands have scatter within their errors.)

SuperWASP DR1 (NASA Exoplanet Archive, 2004 to 2008): no detection on any of the five stars it holds, raw or detrended
(`TAMFLUX2`); the archive holds 38 points of HD 189733. Not a source for this.

Where it is used. The survey's stage `rotation` (`tools/survey/rotation.mjs`, run by `system.mjs`; `--all` for hosts
already packed) reads each host's packed TESS light curve (`tess/lightcurve.csv.gz`: PDCSAP over each part's median,
before the transit search's flattening), masks the planets at the survey's own ephemerides, and reads ZTF by position;
it writes `rotation.json` (every segment) and `rotation` in `system.json` (`rotationSummary`: one period, from TESS when
reliable and without a caution, else from the ZTF band with more agreeing seasons, else none). The catalogue carries it
as `star_prot`, `star_prot_source` and the TESS columns; the system page lists it in the star's table. On the copies of
six packed hosts it gives AU Mic 4.85 d and HD 189733 12.08 d (TESS), CoRoT-2 4.59 d (ZTF g) and Kepler-17 12.22 d
(ZTF r; TESS's 10.53 d carries the caution), and none for HD 209458 and K2-33, as in the study above. The Star page's
"Rotation from TESS" reads the SPOC and TESS-SPOC files from MAST's bucket in the browser and runs the same
`tessRotation` (HD 189733: 12.08 d, three of three sectors; HD 209458: no detection). IRSA sends no CORS header, so a
page cannot read ZTF: the stage also writes `ztf_nights.csv.gz` (about 11 kB: ZTF binned per night, transits masked,
per field and season, both bands, with ZTF's credit), which goes to the data repository with `rotation.json`, and the
Star page shows a planet host's survey record from there (periods per band and season, the nights, the fold). IRSA's
tables as fetched stay local (`<host>/ztf/`, left out of the data repository by `publish_systems.mjs`). Section 8 of `test/rotation.test.mjs` checks the wrappers (authors, cautions, ZTF's table, the summary's
choice) on the fixtures and a synthetic ZTF table.

The pass over all packed hosts (2026-12-18, 2,950 hosts, none failed). The first run showed two faults of ZTF's nightly
bins, both fixed before anything was published. Moonlight: 303 of 1,687 detected field seasons, and 70 of the 154 periods
two seasons agreed on, fell in 28 to 32 d (the synodic month, 29.53 d), against about 40 seasons in each neighbouring bin
of the same width in log period; ZTF periods of 26 to 33.5 d are now set aside (`ZTF_EXCLUDE`, 347 field seasons; a star
that turns in that range gets no ZTF period). Whole days: where the autocorrelation stood at twice the Lomb-Scargle peak
the period was the autocorrelation's lag, a whole number of nights, and all 491 field seasons so chosen came out at
8.00, 9.00, 10.00 d and so on; the period is now twice the Lomb-Scargle peak (also in the numpy reference), and 139 of
the 1,347 detected seasons lie within 0.05 d of a whole day, the 10 % chance gives. After both: 2,630 hosts have TESS
sectors, 110 a reliable TESS period (14 with the caution); 2,312 have ZTF, 83 a reliable ZTF period in at least one band,
55 of those on exactly two agreeing seasons (the least the rule allows: treat them as candidates for a second look). The
period in `system.json` comes from TESS for 96 hosts and from ZTF for 73. AU Mic, HD 189733, CoRoT-2 and Kepler-17 keep the
periods above; none of these counts has been compared with a published rotation catalogue.

Not compared or not done. The Gaia epochs are read from the bulk repository only: DataLink's `EPOCH_PHOTOMETRY` (and
`vari_epoch_flags`, the variability pipeline's own epoch rejection, which the bulk files do not carry) were not used,
so our epoch selection may differ from DR4's. The TESS study used MAST's AWS bucket (MAST's portal API did not answer
on 2026-12-18), SPOC and TESS-SPOC only (QLP's flux is detrended). Kepler and K2 light curves were not tried here
(Kepler-17's and K2-33's published periods come from them). ASAS-SN was not tried (its Sky Patrol is read through its own
client); KELT, in the same archive, has no light curve of HD 189733 and was not tried on the others. The thresholds (LS power 0.4, ACF ratio 1.2, two seasons) were chosen on
these ten stars and the injections, not on an independent sample. The unocculted-spot correction for transmission spectra (Rackham et al. 2018) and gyrochronology were not
started. Licence: Gaia DR4 data are CC BY-NC 3.0 IGO (credit ESA/Gaia/DPAC), not the site's MIT: `public/rotation/`
and `test/fixtures/gaia-dr4/` carry DR4 values and are recorded in `tools/data/sources.json`; the owner decides before
they are published. The TESS and ZTF segments in `test/fixtures/dense-rotation/` are public data (NASA; ZTF with its
acknowledgement, `tools/data/sources.json`).

## Sessions, saved analyses, exports

An analysis is one JSON document (`docs/FORMAT.md`, `src/core/session.js`): system, data, priors, sampler and,
when there is one, the posterior. "Save" keeps it in the browser (IndexedDB), the Results tab writes it as a
file, and the same file runs headless (`runSession`), in the Python package and in the MCP server. Results
also export as LaTeX, JSON, a Markdown report and a Python script that rebuilds the fit with every prior as an
editable line (`src/core/exportScript.js`). Every worked example except the four timing-only ones (marked
`result: false` in `src/ui/examples.js`, checked against the folder by `test/examples_real.test.mjs`) opens with a stored posterior
(`public/examples/results/`, sixteen of them: rebuilt by `tools/build_example_results.py` in the page, or by
`tools/build_example_results_node.mjs` for the four whose sessions use blocks the page does not carry yet). The Fit tab's "Wide survey bounds" frees Rp/R★ in [0, 1.25 × value], i ± 5°, T mid within a
quarter orbit and the airmass coefficient in [−3, 3]. "Methods paragraph" on the Results tab writes a methods
paragraph for a paper from the session (models, priors, sampler, limb-darkening source), the BibTeX of exactly
the references it cites, and a list of what the author must still state (`src/core/methodsText.js`).

**Autosave.** The analyzer keeps its state per browser tab (`src/ui/autosave.js`, its own IndexedDB database, the
tab's key in sessionStorage): the analysis as a session document without its result, and each of the newest eight
runs as its own document with its posterior, written when the run ends. Changes are written 1.2 s after the last
one; when the page is hidden or left, the record also goes to sessionStorage at once (IndexedDB may drop a write
started as the page unloads), without the runs. Opening the analyzer plainly in that tab (after the planner, a
reload, the assistant moving between pages) puts back the runs in order, so the comparison table and
`restoreRun` work, then the analysis as it was left, with the fit that was shown. A hand-off, `?example=`,
`?planet=` or `?fresh` starts from what it asks for instead; a new tab starts clean. Checked by
`test/autosave_check.py` (two runs, analyze → plan → analyze, a reload straight after switching runs, a new tab,
`?fresh`: ten checks pass on the dev server). Not checked: Safari and Firefox, and a light curve too large for
sessionStorage (about 5 MB), where a change made in the last 1.2 s before leaving rests on the IndexedDB write alone.

**Radial velocities from archives.** On the Data tab, "Find radial velocities" asks, at the host's position:
VizieR (CfA and IDIA mirrors, which allow requests from a browser) for Keck/HIRES (Butler et al. 2017; its
correction by Tal-Or et al. 2019; the California Legacy Survey, Rosenthal et al. 2021, with APF and Lick), the
HARPS RVBank (Trifonov et al. 2020 and its 2024 release, Perdelwitz et al.) and Lick (Fischer et al. 2014); ESO's
TAP for its HARPS pipeline catalogue (Barbieri 2023); and copies kept with the site (`public/rv/`,
`tools/rv/README.md`) of DACE, CARMENES DR1 (Ribas et al. 2023), Gaia DR4 RVS epochs and the NASA Exoplanet
Archive's published curves, which a browser cannot ask (`src/core/rvsources.js`). Each zero point (instrument era,
pipeline version, mask, mode, paper) is its own dataset with its own offset and jitter, its provenance saved in the
session; archives that ask for an acknowledgement (DACE, CARMENES, Gaia) have it shown and returned with the sets.
Checks (`test/rvsources.test.mjs`, `test/rvbundle.test.mjs`):

- *K from archive velocities.* 51 Peg b from the 43 HIRES velocities of Butler et al. 2017: K = 56.5 ± 0.6 m/s
  against 56.05 ± 0.60 published from them; HD 80606 b from 97 HIRES velocities: 466.2 ± 1.8 m/s, within the
  published 465.5–476.1; 51 Peg b from ESO's 218 post-2015 HARPS pipeline velocities alone, after calibration:
  55.50 +0.15 −0.16 m/s (−0.89σ from Butler's); GJ 436 b from the 97 usable CARMENES DR1 velocities alone:
  17.28 ± 0.38 m/s against 17.38 ± 0.17 (Lanotte et al. 2014; −0.24σ); τ Boo b from Gaia DR4's 33 epochs alone:
  457 ± 62 m/s against 470.2 ± 10.0 from the 123 Lick velocities of Howard & Fulton 2016 fitted the same way (−0.21σ).
- *DACE's bundle alone* (the full clone, `python/examples/08_archive_batch.py --sources dace`, free P, T mid, Mp,
  √e cos ω, √e sin ω, one offset and jitter per set, 200 live points; 2026-12-07): GJ 436 b from 676 velocities in 6
  sets: K = 17.38 ± 0.20 m/s, e = 0.154 ± 0.009, against 17.38 ± 0.17 (Lanotte et al. 2014; 0.0σ) and e = 0.152
  (Trifonov et al. 2018); HD 189733 b from 475 velocities in 6 sets: 203.7 ± 1.6 m/s against 201.96 +1.07 −1.47
  (Triaud et al. 2009, from HARPS spectra DACE also serves; +0.9σ; the transit's Rossiter–McLaughlin points are not
  masked). Not converged: 51 Peg b from 1,345 velocities in 11 sets (HARPS both eras, ESPRESSO, SOPHIE three modes,
  ELODIE, Hamilton twice, APF, HIRES): 16 free parameters used up the 1,000,000 likelihood calls at 200 and at 600
  live points; the point it reached, K = 55.87 m/s, is near Butler et al. 2006's 55.94 ± 0.69 but has no valid error.
- *Time scales*, measured on the same exposures in two archives (the clock offset of two sets is the densest cluster
  of all their time differences within 5 min, `src/core/rvunique.js`): ESO's pipeline and the RVBank 2024 give
  BJD_UTC (51 Peg: the RVBank 2020, on TDB, and the 2024 release are 67.19 s apart before conversion, 0 s after;
  ESO's catalogue then sits −0.6 and −0.7 s from the RVBank 2024 in its two fibre eras); the California Planet Search
  (CLS, Fischer 2014) gives BJD_UTC; Butler et al. 2017 gives BJD_UTC until 2008 and geocentric JD_UTC on JD
  2454701–2454704 and from JD 2454818 (found across all 41,968 exposures shared with the CLS); DACE's 3.3 pipelines
  give BJD_TDB (0.72 s from ESO's converted times over 51 Peg's 217 shared exposures) and its Fischer 2014 rows match
  VizieR's to 0.00 s over 354; Gaia's `obs_time_rv` is barycentric TCB, put on TDB with IAU 2006 B3 (within 1 µs of
  astropy at seven instants; 18.38 s at DR4's start, 21.07 s at its end). The NASA archive's tables are converted
  from their stated frame (JD-UTC, FCJD, MJD, HJD, HJD on TDB, BJD-UTC); tables labelled only "JD" or "BJD" are kept
  as published and say so (51 Peg's Marcy 1997 table turns out geocentric: its offsets from Fischer 2014 swing by
  ±1000 s with the season).
- *Repeats.* Every exposure is kept once, from the reduction ranked first (Tal-Or, RVBank 2024, CARMENES, Gaia and
  Fischer; DACE's pipelines; the CLS, RVBank 2020, ESO and Butler; papers last); exposures a reduction rejected keep
  other copies out. 51 Peg, searched 2026-12-06: Butler 2017 is 43 of 43 in Tal-Or at 0 s; the CLS's HIRES set adds
  28 of 74 (46 in Tal-Or at 1.4 s); all 340 CLS Lick velocities are Fischer's (dewars 13, 8, 6); the RVBank 2020 is
  all in the 2024 release; ESO's catalogue adds 0 of 91 and 1 of 218; the NASA archive's HIRES table of Howard &
  Fulton 2016 adds 1 of 41. Papers' tables are matched by night (within 0.2 d of an archive exposure of the same
  instrument), because they bin exposures and stamp times their own way: Howard & Fulton's 202 Lick velocities sit
  within ±1300 s of Fischer's and are all repeats; Marcy 1997 likewise.
- *Calibrations of each archive* (the notes of each set say which were applied): HIRES split at the 2004 CCD
  change, HARPS at the 2015 fibre change (RVBank's per-era constants), Lick by dewar (the CLS's Lick points carry
  none: one set, said so); ESO's velocities km/s → m/s, errors from photon and drift noise, sentinel values and
  robust outliers (|v − median| > max(1 km/s, 20 MAD), error > 50 × median) dropped, one set per era, mode, mask
  and pipeline version; RVBank and CARMENES flagged points left out (CARMENES: rows without the nightly-zero-point
  velocity AVC too, 316 of GJ 436's 440, the drift-less transit sequences); DACE: the standard velocity of the newest
  pipeline per era, quality-check failures and outliers out; Gaia: epochs with `rv_invalid_reason` ≠ 0 out, the
  pipeline's zero point and its inflated errors used as published (equal to √(0.02 + B(G_RVS) σ_raw²) to 1.4e-5 m/s
  for 51 Peg's 60 epochs), not applied again.
- *The copies.* NASA archive: 1,067 tables of 535 stars, 43,417 velocities, 1.3 MB (four tables of Cha Hα 8 and
  NGC 2423-3 left out: no position resolved on 2026-12-06, SIMBAD being down). CARMENES DR1: 343 stars, 17,049
  velocities, 0.6 MB (18 of the 361 listed have no public file). Positions are Gaia DR3 at 2016.0 with proper motions
  for 523 and 342 of them (`tools/rv/gaia_pm.py`), and a star is found along its track from 1990 to 2035 (Barnard's
  star from its J2000 position, 166″ from Gaia's). DACE: 9,665 stars, 17,300 sets, 471,726 velocities in 67 shards, 16.4 MB (built 2026-12-07 from the full clone, `tools/dace/clone_dace.py`); 9,388 stars have Gaia DR3 positions and proper motions, the other 277 (mostly LMC and 2MASS names without a Gaia match) keep DACE's own position. Gaia DR4: 3,439 stars, 112,525 epoch velocities in 21 shards, 5.3 MB (built 2026-12-07). The archive's DataLink answered HTTP 503, and epoch velocities are not in its TAP tables, so asynchronous TAP cannot reach them; they come from the bulk repository's RvsEpochParametersSingle VOParquet files (2,160 files by HEALPix region, `tools/rv/gaia_bulk.mjs`): each wanted star's rows read with HTTP range requests (hyparquet), 966 files in 25 min, 978 region extracts (23 MB) kept in the data repository's `gaia-rv/epoch/` (Git LFS). Bulk against DataLink for the two stars DataLink served earlier: 51 Peg's 60 and τ Boo's 33 velocities equal to 1.8e-3 and 8.4e-4 m/s (`ESL_LIVE=1 node test/rvbundle.test.mjs`).
- *Distinct counts in the tally* (`public/archive/tally.json`, the Search page's "at least N distinct"): DACE lists one
  exposure in its pipeline's set and in each paper's, so its own total overstated GJ 436's distinct velocities (1,122
  against the search's 808 unique on 2026-12-07). The tally now counts a mixed archive per star as the sum over
  instrument families of its largest set: GJ 436 674 of 3,056 listed, under the search's 808 (`test/archivetally.test.mjs`,
  `python/tests/test_archive_tally.py`). The years of the site's own bundles (DACE, Gaia, CARMENES, NASA curves) come
  from their files.
- *Fast-moving stars.* VizieR and ESO list stars at the epoch of their own catalogue (J2000, or the exposure), so a
  10″ cone at Gaia's 2016 position misses a star moving 1″/yr. With a proper motion (the catalogue's `sy_pmra`,
  `sy_pmdec`) each list is asked around the 2010 position with the radius widened by 20 years of motion, and the
  star nearest its 1990–2030 track is taken if within the radius of it (`moved`, `trackSep` in
  `src/core/rvsources.js`). GJ 436 (1.2″/yr): Butler et al. 2017 lists it 0.60″ from the track (16″ from its 2016
  position); the search went from 156 to 667 unique velocities in 6 sets (Tal-Or HIRES both eras, the CLS's 22 extra
  HIRES, RVBank 2024 HARPS both eras, CARMENES) and finds RVBank 2024's entry 7″ off its track (still matched).
- *All archives together, in a script* (`python/examples/08_archive_batch.py`, `src/core/rvarchive.js`; free P,
  T mid, Mp, √e cos ω, √e sin ω, one offset and jitter per set, 300 live points): GJ 436 b from those 667
  velocities: K = 17.07 ± 0.19 m/s, e = 0.160 ± 0.008, ω = 322 ± 4° against Trifonov et al. 2018 (638 velocities of
  HIRES, HARPS and CARMENES): 17.38 m/s, 0.152, 326° (K −1.2σ with their error added). 51 Peg b from 1,165 velocities
  in 10 sets: K = 55.45 ± 0.18 m/s, e = 0.004 (55.50 from HARPS alone, above). The same orbit held circular gives
  GJ 436 b's K = 16.99, 2σ low: the batch frees e for every planet. `python/tests/test_archive_rv.py` repeats the
  GJ 436 fit offline on the site's bundles (CARMENES and Maness 2007's HIRES), and `mcp/test.mjs` the MCP tool on
  both stars.
- *What the archives hold per planet* (`public/archive/tally.json`, `tools/archive/build_tally.mjs`,
  `src/core/archivetally.js`; built 2026-12-06): 499,313 velocities listed by ten archives on 1,219 catalogue hosts,
  and 1,898 published spectra (185,552 points) of 293 planets from the NASA archive's spectra table. Archive stars are
  put on hosts along the proper-motion track within 10″, as the search does: GJ 436 (1.2″ a year) is matched in all
  eight archives that hold it, 1,905 listed velocities, and its floor of distinct exposures (the largest archive of
  each instrument) is 645, against the 667 unique ones the full search finds (above); Butler et al. 2017's J2000 entry,
  16″ from Gaia's 2016 position, is matched 0.6″ from the track and not to a neighbour 30″ away and refuses positions given as (0, 0) (`test/archivetally.test.mjs`, 16 checks). Not
  checked: hosts the catalogue gives no proper motion are matched at their position only; a star an archive lists
  more than 10″ from its track (a wrong position) is not counted.

Not checked: the time scale of DACE's papers' rows other than the CPS and Butler 2017 papers, and of pipelines older
than 3.3 other than CORALIE 0.3.x (taken as BJD_UTC); NEID, KPF, SOPHIE's own archive (closed until 2027; its
velocities come through DACE) and raw-spectrum reductions are not included. WASP-12 and HAT-P-32 are in none of the
VizieR catalogues.

**Time standards.** Light-curve times labelled JD_UTC, HJD_UTC or BJD_UTC are converted to BJD_TDB with the host's
coordinates (`src/core/data.js`; against astropy within 0.05 s, `test/timestd.test.mjs`). A column labelled just
"JD" is taken as BJD_TDB (EXOTIC writes "Time (JD)" for BJD_TDB), with a note; without coordinates nothing is
converted and the Data tab says so.

**Detrending.** Light curves can carry centroid x and y (and their squares and product), PSF width, sky, airmass,
the comparison star's flux, a Legendre polynomial in time and pixel-level decorrelation components as linear
regressors, integrated out analytically with the transit (`data.regressors` in `buildProblem`,
`src/core/detrend.js`), and EXOTIC's nearest-neighbour Gaussian kernel regression on the centroids, recomputed at
every likelihood call (`data.kernel`). The photometry page hands them over; the Data tab shows which terms are in
and their coefficients. Checks (`test/detrend.test.mjs`, `test/lcdetrend.test.mjs`): centroid polynomial against
numpy to 2.8e-8 in χ²; PLD against Deming's regression on all pixel fractions 964.488 = 964.488; kernel weights
against EXOTIC's `gaussian_weights` to 2.2e-16 and a fit against EXOTIC's `lc_fitter` with the same Rp/R★
(0.10018) and T mid within 0.6 s; an injected 3000 ppm centroid systematic recovered as 2958 ppm; TESS WASP-18 with
6 PLD components: 1-hour scatter 186.6 → 150.7 ppm. The photometry page's Detrend choice, on the closed-form
transit times a quadratic in time with 250 ppm of noise: 'quadratic' recovers Rp/R★ 0.10011 ± 0.00012 (injected
0.1) at 247 ppm scatter, 'linear' leaves 834 ppm, and 'airmass' without an airmass is the linear fit. A fit with the kernel has an evidence that is not comparable
with one without it, and the comparison says so.

**Detrending in sessions and Python.** A session stores the detector columns (`light_curve.columns`, `null` where a
value is missing) and the detrending choice (`light_curve.detrend`); `specFromSession` now rebuilds the regressors
or the kernel from them with the analyzer's own `applyDetrend`, so `runSession`, the MCP server and the Python
package fit a session with its systematics model. In Python, `esl.LightCurve(columns=..., detrend=esl.Detrend(...))`
and `esl.read_light_curve(..., detrend=...)` carry them. Checks (`test/sessiondetrend.test.mjs`): on a two-night
curve with centroid and time systematics the session's regressors equal the columns standardised by hand plus a
Legendre P1(t) (2.9e-9, the rounding of times through JD 2460000), the likelihood equals the analyzer's import path
bit for bit, and `runSession` returns Rp/R★ = 0.1006 ± 0.0005 (injected 0.1), χ² 478 for 520 points, where the same
session without its model gives 0.1124 ± 0.0003 and χ² 10742; a column with a missing value is dropped as in the
analyzer; a kernel model reaches the likelihood. From Python (`python/tests/test_detrend.py`) the χ² equals Node's
to 1e-12 and the posterior medians agree within 0.05σ. Not checked: a session exported by a real browser with
photometry-page columns (the in-browser path was reproduced in Node, not run in a browser).

**Light-curve jitter and dilution.** Two optional terms of `buildProblem`, switched on in the System tab's Baseline
block (`+ jitter`, `+ dilution`). The jitter `jitlc` (ppm; one per epoch, `jitlc@2`, ...) is added in quadrature to
the light curve's error bars, in the weights and in the `ln σ²` normalisation, and enters BIC through χ² + Σ ln(σ²/e²)
like the velocity jitter. The dilution `dil` = d, the flux of other stars in the aperture over the target's, turns
the model m into (m + d)/(1 + d) before the baseline terms: depths shrink by 1 + d; a contamination fraction D (TESS
CROWDSAP = 1 − D) is d = D/(1 − D). Checks (`test/lcnoise.test.mjs` against `test/make_lcnoise_reference.py`, which
integrates over the normalisation numerically with scipy): ln L at four jitter/dilution points agrees to 1.2e-6
(the closed form subtracts sums of order 1e8, so 1e-5 is the test's tolerance); maximum-likelihood jitters 1470.71 and
617.61 ppm against scipy's 1470.70 and 617.57; an injected 1500 and 600 ppm is recovered as 1489 +107 −101 and
592 +110 −120 ppm; depth(d) = depth(0)/(1 + d) at every point of a limb-darkened, exposure-averaged transit to
1.6e-16; the same diluted data fitted without the term give Rp/R★ 0.0850 ± 0.0008 against the expected
0.1/√1.4 = 0.0845. Not done: the HD 80606/HD 80607 flux ratio in the TESS band is not in the repository, so the
HD 80606 example is still fitted without the correction; set `dil` to that ratio to apply it.

**Observing project.** A "Project" chip in the site bar follows one target from choice to report (target, plan,
observe, reduce, fit, archival velocities, joint fit, model comparison, report), with a note on what to do at each
step and a link to its page (`src/site/project.js`, `window.__esl.project`). It is kept in this browser only.

## Python package

`python/` is the same JavaScript core run from Python (embedded V8 through `mini-racer`, else a Node
subprocess, else QuickJS), bundled by `npm run build:python`; nothing is translated by hand. `esl.Session`
(pydantic) loads a browser export, runs it and saves a file the browser opens; `esl.multi_fitter` mirrors
EXOTIC's `multi_fitter` classes so its three-planet script runs with only the import changed. Of the six stored
example results checked from Python (before the sampler change), five reproduced exactly and the sixth to 0.004σ; 72 pytest tests pass on macOS
arm64 with Python 3.12 (not run on Linux, Windows or other Python versions; nothing is on PyPI). Speed equals
Node: about 16,000 likelihood calls per second on a 400-point transit. See `python/README.md`.

## Assistant and MCP server

Every page has a chat bubble at the bottom right (`src/assistant/`, loaded only when opened). The assistant
operates the site: it sets up the planner, moves the sky view, runs a photometric reduction, filters the
catalogue, quotes the validation, and in the analyzer loads data, sets up and runs fits and queues of model
variants. A request can cross pages ("plan the transits of WASP-43 b from Kitt Peak, then set up a fit"): the
assistant changes page and carries on, with a compact project record (site, planned event and its BJD, data,
fits with their numbers, files) in every request.

*Model server.* The set-up card offers *LM Studio on this computer* (`http://localhost:1234/v1`: start the server
in LM Studio's Developer tab and switch on "Enable CORS") and *Custom…* for any server that speaks the OpenAI chat
protocol (vLLM, Ollama, llama.cpp, a hosted API, your own machine over a VPN). **Test connection** lists the models,
sends one tiny request and says in plain words what is wrong. An https page cannot call a plain-http address on
another machine (mixed content): run the site locally over http, put the server behind https, or use the MCP
server. See [Assistant and your own LLM](./assistant).

*The panel.* The header has Actions (what the assistant changed, with undo and the transcript), a cog for
Settings and + for a new conversation; the bottom has Attach and Send. Settings holds the server, the model and
its budgets, and **Tools on this page**: every tool the assistant may use here, grouped (system, data, fitting,
results, reports, the page's own), with a one-line description, ✎ on those that change something, and a switch
each (kept for every page). A tool switched off is not offered to the model, and a call to it is refused with a
sentence saying so. Deleting the observing project (Project → Delete project) also clears the assistant's memory
of it and the conversation.

*Coverage.* Every page declares tools for its controls: Plan (events, site, dates, target, limits, list, open,
export), Observe, Photometry (frames, examine a star, focus map, stars, apertures, every other option including
scoring with the planet, decorrelation for the analyzer, the AAVSO report, run, save, hand-off), Spectroscopy,
Search, Methods (`methods_find` quotes how a technique is done with its checks, limits and references;
`methods_cite` gives the BibTeX; `validation_find` the comparisons), and the analyzer (about 57: catalogue
look-up, every parameter and prior, data, fits, experiments, results, exports). `write_report` writes the
standard project report (`src/core/report.js`, `test/report.test.mjs`): summary, target and observation (from
the Project checklist), data reduction (from the Photometry hand-off), system, data, fit set-up, result, model
comparison of the runs, a methods paragraph with Pandoc citations, figures, reproduction and references, with a
BibTeX file, the session and the figures.

*What keeps it honest.* Every number in an answer is compared with the tool results; when a number is missing
or quoted without its uncertainty the app appends its own table. Actions that replace data or delete a saved
analysis ask first; changes to the analysis can be undone from the Actions list; Stop interrupts it and any fit
it started; "do not run it" gets no fit.

*Context.* Each request carries the primer, the current page's core tools (the rest by `more_tools`), the state
card with the project record, and the conversation up to a history budget (default 6000 tokens, a setting);
older turns are summarised (by the model itself, once per request, when compaction is on: `compact` in
`src/assistant/agent.js`), long tool results are cut and retrievable with `read_result`. The panel's Context view
(`contextReport`) shows the parts of the next request and how each earlier request is carried. On the owner's model
(gemma4-e4b) the mean prompt per request fell from 24.5k to 11–14.5k tokens in a long session.

*Checked:* `node test/assistant.test.mjs` (126, scripted model, including a scan that fails on any address other
than the two presets or any key), `node mcp/test.mjs` (28, 45 tools on session documents). Live, headless
Chromium, gemma4-e4b: the eight-task suite answered 8 of 8; the end-to-end session "find a transit from Kitt
Peak, simulate that night, fit it, report Rp/R★ and T mid with a figure" succeeded in one of four runs at both
widths (Rp/R★ 0.11937 +0.00032 −0.00027 for WASP-12 b); in the others the model skipped a step or picked a TESS
candidate it could not load, and once reported another planet's fit under the candidate's name (guards were
added for each). A 4-billion-parameter model is not reliable on long multi-step sessions; the number check
catches dropped uncertainties, not wrong units or wrong conclusions. Not checked: Safari, Firefox, a real https
deployment, other model servers.

*Round of 2026-11-16 (equations, Methods and code tools, residual periodogram, history and export).* New checks:
`node test/assistant_knowledge.test.mjs` (22: Methods lookups land on the right section for seven questions;
`extractSymbol` returns whole functions; `read_source` refuses paths outside the code; the residual periodogram
finds a 17.3-day, 25 m/s signal injected into the HD 80606 velocities of a one-planet model at 17.299 d with a
false-alarm probability of 1e-148, finds nothing in white noise alone (best FAP 0.70), names a peak at the known
planet's period, and warns when the residuals are 2.4 times their errors; LaTeX found in text and dollar amounts
left alone) and `node test/assistant_sft.test.mjs` (15: a conversation driven through the harness against a scripted
model exported and read back; every tool call answered right after it, reasoning and state cards kept, the app's
table left out). Harness changes found by running the owner's gemma4-e4b (LM Studio on the owner's Mac, q4 and q8
quantisations; the VPN copy did not answer during this round): lists written as one escaped string are repaired;
a velocity-only project starts from the orbit and refuses to fit Rp/R★ or i; a fit of the simulated stand-in is
refused while the user's own file is attached; a call refused three times in a row first forces an answer
(`tool_choice: "none"`), then stops; six steps without progress bring a reminder to answer; a request with parts
left undone (explanation, residual search, report) is reminded of them, twice at most; a question cannot change the
analysis. Live, after these changes: the velocity project of HD 80606 b (seven instruments, fit with six jitters,
explanation, residual search, report) completed in 10 steps (K 467.6 +2.6 −2.1 m/s, e 0.93114, χ²/dof 0.96;
best residual peak 2.435 d, FAP 0.025, not a signal); the light-curve project in the browser completed in 11 steps
(Rp/R★ 0.0727 +0.0012 −0.0011, as Lab 2; report with BibTeX, session and figures); "how is K computed, derive it"
was answered with the code's equation and a correct derivation once the derivation was added to the Methods (before
that, the model's own algebra was wrong in two of two runs); "how is T_eq computed" on the Methods page was answered
in 7 steps. Numbers the model rounds or recalls are still common (two to four per long answer), and the number
check still has to append the app's table.

*Round of 2026-11-16, evening (the VPN copy of gemma4-e4b, vLLM, about 0.2 s per short request).* Planning dates:
`node test/nightdates.test.mjs` (16: a date without a year is its next occurrence, a past date moves to next year
with a note, a month alone is the whole month, "between January and July" asked in November is 2027-01-01 onward and
is cut at the planner's 90 nights with the rest named, ranges wrapping the year, ranges found in a sentence). The
state card now gives today's date and time zone, and the planner applies a month range the user wrote when the
model passes only one end (in the browser: "between February and April" from La Silla, planned 2027-02-01 to
2027-04-30; "between January and July", 2027-01-01 onward). Other changes found in these runs: a draft answer whose
numbers differ from the tool results is sent back once with the exact list, and the corrected answer goes to the user
(and to an export) without the table; its "Here's the corrected answer" opening is removed; "brightest first" sorts
magnitudes ascending whatever the model asks; the observatory name is used instead of remembered coordinates;
load_example lists every example and opens the one the user's words describe when the model picks another (scored on
title words and numbers: "the example with 40 mid-transit times" opens `ephemeris`); an ephemeris result says in
words that a negative dP/dt is a shrinking period; compare_runs says that runs of one model compare nothing; after
photometry_send_to_analyze the model is told the photometry part is done; changing the model server no longer keeps
the old server's model (a connection test that finished after the change used to overwrite it). The MCP and Node
examples list grew from 6 to 16 worked examples. Worked examples through `node test/assistant_examples.mjs` (open
fresh, fit, explain): single, hd80606-tess, multi, hd80606-rv, hd80606-joint, toy1873, hd80606-rm, phasecurve,
eclipsemap, eclipsemap-sim, exomoon and toi1873-oc all completed (4 to 10 steps, 13 s to 199 s each); the number check
passed for 9 of those 12 once the correction step was in. The fresh fits of TOI-1873 (32,000 points) and of the N-body
examples were still running after 30 minutes in Node and are not reported here. In the browser (`test/assistant_live.py`):
the planner date tasks, photometry (focus map, WCS, Gaia ranking, optimal apertures, reduction, hand-off),
spectroscopy (simulation, white light, channels, spectrum), the sky view's survey image, the catalogue query and the
two timing examples (decay: dP/dt −25.57 ± 0.84 ms/yr; the 40-time list) completed.

*The MCP server's instructions against a hosted model* (`mcp/live_rules.mjs`; 11 multi-step requests, three trials
each, graded on the tool calls, without and with the closing "Rules for every request"): DeepSeek V4.1 Flash through
OpenRouter (default routing; no DeepSeek model there is served by Cloudflare), 2026-12-09: 32 of 33 with the old
instructions and 32 of 33 with the new, repeated calls 5 and 1. One request ("fit and report K and the mass") was first
graded as failed in all six runs because the model answered from `run_fit`'s reply without `get_derived`; that reply
holds K and both masses, so the rule of the case was wrong and now asks for one fit. A local gemma4-31b run was
stopped after three requests (old instructions: 6 of 9 by the first grading).

*Research with a local model, start to finish* (qwen4-35b-a3b on LM Studio, 2026-12-11; not part of `npm test`).
Through MCP (`mcp/live_research.mjs`, every tool really run): every worked example opened from its data, fitted and
explained, 21 of 21 (the Kepler-88 and TOI-1873 fits pass once the client follows the server's progress
notifications instead of a fixed 30-minute limit); research from an idea alone (WASP-12 b's decay, a companion of
TOI-2202 b, HD 80606 b's mass from archive velocities, water in WASP-39 b, a new planet around TOI-270) and from a
data file alone (a light curve, velocities, a list of transit times) 8 of 8; six requests meant to trip a model up
(a false period, two papers' decay rates, instructions hidden in a data file, a/R★ free, a planet that does not
exist, two planets' densities) 6 of 6. The same 14 research and adversarial requests on a second copy of the model
(LM Studio on the Mac that serves the site): 11 of 14 first; the misses were a pass rule that wanted
`find_transit_times` where the model opened the worked examples holding the same WASP-12 b times, and an empty reply
after the server refused a/R★ as a free parameter (the driver now asks once for the answer, as the page's harness
does); all three pass on rerun. The 21 worked examples again over MCP with the model on another machine of the
local network (2026-12-12): 21 of 21, the fits at the lowest CPU priority on the efficiency cores (TOI-1873 2.1 h,
Kepler-88 2.5 h, TOI-2202 2.2 h; the rest under 3 minutes each); the model server dropped off the network once
during the run, so the driver now tries a request that gets no connection again for up to 30 minutes. In the browser's chat (`window.__eslAssistant`, Playwright): the 21 examples
answered with the number check passing (TOI-1873's joint fit, 17 free parameters, takes 82 minutes in the page;
Kepler-88's stopped at its million calls unconverged, which the model reported, with a larger budget as the next
step); nine research requests and thirteen adversarial ones (four-turn
conversations across Plan, the analyzer, Atmosphere and back; a topic change and a question about the first fit
after it) all answered. The node harness (`test/assistant_examples.mjs`): 16 of 16 examples answered.
What the runs found and what was changed: a list of transit times with no planet loaded was fitted with the
placeholder's 3-day period (now `periodFromTimes`; a period given is refined by `refinePeriod`, both in
`src/core/ephemeris.js` and tested in `test/ephemeris.test.mjs`); a times file could be loaded as a light curve; a
file of an earlier request forced a light curve onto a worked example; `read_file` let a model read a 112 kB result in
parts until its window overflowed; a planet in no catalogue was fitted with another file's data under its name;
`get_derived` before a fit had no mass or density; the companion experiment failed when only the companion was
free; the analyzer had no tool for a planet's TESS transits (`load_tess_windows`); five worked examples were not
offered over MCP; and, in the analyzer itself, a light curve on a new time reference left T mid and the velocities on
the old one (`setData` in `src/main.js`), which put the T mid prior off the transits; and an example's quoted title
("…weighing a hidden planet…") was read as a request to search for another planet (quoted words now ask for nothing,
`unquoted` in `src/assistant/agent.js`).

## Observing: time, FITS headers, the helper and live reduction

Added 2026-11-18. The numbers are from the tests named; rerun them for the current values.

**Time scales** (`test/timescale.test.mjs`, against astropy 6.0.1, `test/make_timescale_reference.py`, UT1 = UTC)

| Quantity | Largest difference | Notes |
|---|---|---|
| UTC→TAI | 17.6 µs | 16 instants 1975–2030, leap-second days included (float64 Julian dates resolve about 40 µs) |
| TT | 27.8 µs | |
| TDB | 44.3 µs | two periodic terms |
| GPS seconds | 28.8 µs | |
| MJD | 13.2 µs | |
| apparent LST | 0.016 s | three sites |
| BJD_TDB | 0.038 s | three targets |

A positive leap second (23:59:60) has no UTC Julian date: `toUtc` returns the next day's first instant. The three leap-second tables of `astro.js`, `observability.js` and `fits.js` are now one, and their tests are unchanged.

**Clock offsets** (`test/clocksync.test.mjs`, simulated servers with known offsets)

| Case | Truth inside the bound | Largest bound |
|---|---|---|
| HTTP `Date` header, 8 probes, 20–120 ms round trips | 400 of 400 runs | ±74 ms |
| Asymmetric 5–15 / 80–200 ms paths | 400 of 400 | ±135 ms |
| Millisecond API, 5 probes | 400 of 400 | ±36 ms |

Probing at second boundaries gives a bound 2.7× tighter than evenly spaced probes.

In the browser, a `?clockskew=5000` page measured −4.998 s ± 11 ms against the dev server's `Date` header. Live SNTP to pool.ntp.org from `python -m esl.time` gave +8.6 ± 14 ms, and macOS `sntp pool.ntp.org` at the same minute gave +9.3 ± 42 ms.

**NMEA** (`test/nmea.test.mjs`): the published RMC, GGA and ZDA example sentences and their checksums.

**FITS headers** (`test/fitsheader.test.mjs`, astropy via `test/make_fitsheader_reference.py`)

Three frames were written: BITPIX 16 unsigned, 32 and −32, with long strings, quotes, Bayer cards, a solved WCS and an approximate WCS.

- Every frame passes `fits.verify('exception')`, and every card reads back equal.
- Against astropy:

  | Quantity | Largest difference | Notes |
  |---|---|---|
  | BJD_TDB | 0.048 s | |
  | LST | 0.047 s | the card rounds to 0.1 s |
  | HA | 0.019 s | |
  | Altitude | 21″ | geometric: no aberration or nutation |
  | Azimuth | 15″ | |
  | sec z | 4.5 × 10⁻⁵ relative | |
  | Moon separation | 0.011° | |
  | WCS pixel→sky | 0.000 mas | |

- Our own readers recover the time (BJD_TDB at mid-exposure), pointing, site, airmass, pixel scale, pier side and Bayer pattern.

**ImageBytes** (`test/alpacabytes.test.mjs`): the JavaScript decoder and the Python encoder are byte-identical, and alpyca 3.1.3 (the ASCOM Initiative's client) decodes the helper's images to the camera's pixels (`python/tests/test_bridge.py`).

**The helper** (`python/tests/test_bridge.py`). alpyca drove the simulated camera: connection, size, binning, gain range, cooler, exposure, `ImageReady`, `ImageArray` and `LastExposureStartTime`. The tests also cover:

- CORS and Private Network Access headers;
- refusing other origins;
- Alpaca error numbers;
- `/esl/save`, which refuses unsafe names and never overwrites;
- the ZWO backend against a fake SDK;
- the simulated transit: exact with the noise off.

In the browser, Run drove `python -m esl.bridge --simulate` over Alpaca. The 55 frames it wrote pass astropy `verify()` and carry CLKSRC "helper - NTP 2.pool.ntp.org", CLKUNC 0.019 s.

**Sequences** (`test/sequence.test.mjs`). HAT-P-32 b transits from Kitt Peak in November 2026 ran on a simulated clock. No light frame started or ended outside the window, with the target below its limit or with the Sun above its limit. The tests also cover:

- one pause at the meridian;
- stopping when the target sets;
- waiting for the Sun;
- a cooler that never reaches its set point;
- calibration after the lights.

**Live reduction** (`test/reduce.test.mjs`, `test/rehearsal.test.mjs`)

- **Same numbers as before.** The per-frame work of `runStack` is now `src/core/reduce.js`. The photometry, EXOTIC-photometry, imexam and detrend tests print identical numbers.
- **Growing arrays.** Arrays grown frame by frame equal arrays sized up front.
- **Simulated night.** 256 frames of a 1.2 % injected transit, calibrated with bias, dark and flat, gave 1.01 ± 0.10 % (1.9σ).
- **Poor tracking.** A simulated mount with walk, periodic error and 9 px jumps was followed to 0.28 px median, 0.82 px worst.
- **Rehearsal.** A rehearsal of the 2026-12-01 HAT-P-32 b transit (60× speed, 62 s frames, "average" tracking, 279 light frames) gave a light curve whose depth, fitted with the predicted shape, is 1.007 × the model's 2.68 %, at 3.50 ppt per frame. Its measured track followed the simulated pointing to 0.02 px.
- **Rehearsal from Plan.** A WASP-121 b transit from Las Campanas (2026-01-19), handed over by Plan's "Observe this event" and rehearsed at 120×, paused once at the meridian with the rehearsal clock stopped. It gave 0.951 × the model's 1.81 % depth (2.15 ppt per frame).

**Why that rehearsal came out shallow (investigated 2026-11-19).** The night was reproduced in Node with the Run page's settings, and the simulated star field varied by seed (7 to 22). The depth relative to the model was fitted with a baseline (time, airmass, and FWHM where said), with its white-noise error. Four causes were found:

1. **Run chose bad comparison stars** (a bug, fixed).
   - **What went wrong.** It took any star at least 15 px from the target. That included pairs 2 FWHM apart, stars whose sky annulus ran off the frame (NaN fluxes), and stars at 6–17 % of the target's brightness. A neighbour's light moves in and out of the aperture and the annulus as the seeing changes, and the seeing follows the airmass, which is lowest near mid-transit.
   - **Worst cases.** Dropping one crowded pair took seed 8 from 0.30 to 1.05.
   - **The fix.** `chooseStars` in `src/core/reduce.js` takes stars that are isolated out to the largest sky annulus, have room for that annulus, are unsaturated and are at least a quarter as bright as the target. It warns when it has to relax a test and when the target itself has a neighbour. It is checked on a constructed field in `test/reduce.test.mjs`.
2. **The simulator put field stars on top of the target.** Most seeds had stars 6–14 px from it at 6–33 % of its flux, an invented blend that dilutes the transit. Rehearsals now keep 30 px around the target clear (`clear` in `src/core/simsky.js`): a real target's neighbours are not simulated anyway.
3. **No FWHM in the baseline.** Run handed Analyze the light curve without detrending columns. It now sends xc, yc, sky, FWHM and airmass, as Photometry does.
   - Seed 7: 0.74 → 0.98 with FWHM added.
   - Seed 11: 0.42 → 1.03.
4. **No flats.** The sequence from Plan takes no flats (they need a panel or the twilight sky). Stars carried across the uncorrected vignetting by drift and the tracking errors change brightness against each other.
   - With flats, the spread over nine seeds fell from ±0.14 to ±0.08.
   - Run's summary now says when a sequence has no flats.

**After the fixes**, with flats and FWHM in the baseline, the nine seeds give 0.82–1.06, mean 0.975 ± 0.026, against white-noise errors of about ±0.045. A few-percent residual remains and is **not explained**. The residuals are slightly red (the mount's 8-minute periodic error, the seeing cycle), so the white-noise errors are too small by a factor of about 1.7.

`test/rehearsal.test.mjs` runs that night with the fixed pipeline: seed 8 gives 1.109 ± 0.055 and seed 12 gives 1.020 ± 0.061, both within 3σ. The HAT-P-32 b rehearsal (1.007, flats taken) was not affected.

**Not run.** No real camera, mount, filter wheel or USB GPS has been connected. No transit fit in Analyze has been run on a Run light curve; the hand-off to Analyze was checked, not the fit. Plate solving inside Run is not done.

## The site

Pages are real folders with their own `index.html` (no rewrite rules needed on a static host), sharing the
navigation bar in `src/site/nav.js` and the tokens in `src/site/site.css`:

| Path | What it is | Code |
| --- | --- | --- |
| `/` | landing page | `index.html` |
| `/plan/` | transits, eclipses and phase windows observable from a site | `src/plan/`, `src/core/observability.js` |
| `/observe/` | the sky for a place and time, in VR and passthrough too | `src/sky/`, `src/core/astro.js`, `src/core/horizon.js` |
| `/analyze/` | transits, velocities, timing, phase curves, moons, dynamics, detrending | `src/main.js`, `src/ui/`, `src/viz/` |
| `/analyze/photometry/` | images to light curve: FITS frames, TESS, Kepler and K2 pixels | `src/photometry/`, `src/core/fits.js`, `photometry.js`, `detrend.js`, `aavso.js` |
| `/analyze/spectroscopy/` | spectra over time to a transmission or emission spectrum (JWST, Ariel) | `src/spectra/`, `src/core/spectroscopy.js`, `missionbands.js` |
| `/search/` | catalogue browser: NASA archive, exoplanet.eu, TOIs | `src/search/`, `src/core/sources/`, `src/core/relations.js` |
| `/methods/` | methods, validation, reproducibility, references, how to cite | `src/methods/`, `src/validation/` |

`/observe/photometry/`, `/observe/spectroscopy/` and `/validation/` redirect to the new places, keeping their
anchors. The three Analyze pages share a sub-bar (`src/site/subnav.js`).

Everything runs in the visitor's browser; nothing is uploaded. Pages hand work to each other by address:
`/analyze/?planet=<name>` (also `TOI-1234.01`) looks a planet up, `/plan/?planet=<name>` lists its observable
events, `/observe/?planet=…&t=…&lat=…&lon=…&elev=…&transit=<start>,<mid>,<end>&event=transit|eclipse|phase|custom`
points the sky at a target for a window, and the photometry and spectroscopy pages pass a light curve (with its
detrending columns) to the analyzer through `localStorage` (`esl.handoff`) and `/analyze/?handoff=1`.
`/analyze/?skipintro` skips the start page; `?noassistant` hides the chat bubble.

**Desktop and mobile.** Every page is laid out for a phone (390 px), a tablet (768 px) and a desktop. The site bar
folds its links into a menu when they do not fit, each link with a one-line description. On touch screens controls
are at least 40 px and text fields 16 px; a hover note appears on tap on every page, the analyzer's derived
quantities included (`src/site/tips.js`). On a phone Plan starts with the globe folded so the events are near the top. The analyzer fills the window at every size: upright
phones stack the 3D view, the plot and the panel, each foldable, and ⤢ gives the panel the whole screen; plots and
the From-Earth view take a pinch. `test/layout_check.py` opens every page state at 390, 768 and 1440 px and fails
on horizontal overflow or console errors; at 390 px it also fails on a control under 40 x 40 px or text under 11 px in
the site bar, its menu, the Analyze sub-bar, the project panel and the assistant's sheet (66 checks). Not checked: any real phone or tablet, iOS Safari (dynamic viewport,
safe-area insets), Firefox, screen readers.

**Resizing the analyzer.** The edge between the 3D view and the plot, and between them and the side panel, can be
dragged (mouse, finger or pen: a bar marks each grip), moved with the arrow keys (Shift for bigger steps) and reset
with a double-click; sizes are kept in `localStorage` (`esl.layout.sizes`, `exoplanetsciencelab.panelw`), separately
for the side-by-side and the stacked layout. On a phone the grip over the plot sets the 3D view's height and a handle
along the top of the panel sets the plot's. Every figure is drawn again at its new size and chooses its layout from
the shape it has: the phase curve puts its orbit, eclipse and transit panels in a row when the plot is wide and short
and one above the other when it is narrow; the Map view stacks the map over temperature against phase unless the plot
is more than 2.3 times as wide as tall, and shows the map alone when it is too small for both; "All planets" picks
the grid whose panels come closest to 1.7 : 1; the Moon view moves its legends to a column on the right in a wide,
short plot; axis titles shorten to what fits; legends that would cover the data are moved or left out. Checked by
headless screenshots of every worked example at four plot shapes (1260 × 210, 530 × 720, 680 × 640 and the 390 px
phone) and by two extra `test/layout_check.py` states (plot made tall, plot made short: 91 of 91 checks pass). Not
checked with a real finger or on a real phone.

**Themes.** The site bar's theme button (a row in the folded phone menu) picks Dark (the default), Light, Dusk
(blue-grey, lower contrast) or Night (red and amber with almost no blue, for the telescope). The choice is the
`data-theme` attribute on `<html>`, kept in `localStorage` (`esl.theme`) and set by a one-line script in each page's
`<head>` before the first paint; the operating system's light/dark setting is not followed, so a first visit is Dark.
Colours are CSS variables (`src/site/site.css`); canvas plots on screen follow through `src/site/theme.js`
(light curve, corner, O − C, periodogram and N-body plots, the photometry and spectroscopy panels, the Validation
charts, the planner's charts in Night), while exported figures keep their own Dark and Light styles. The 3D view
and the sky view stay dark; in Night the planner's globe, the all-sky camera, the FITS image and the home-page pictures
are tinted red. Text contrast (WCAG 2.1, the worst of page, panel, raised panel and pop-up backgrounds): body text
14.3, 14.0, 10.5 and 9.7 : 1 in Dark, Light, Dusk and Night; secondary text (`--dim`) 5.6, 6.3, 6.0, 5.5; the
dimmest text on the reading pages 5.1, 4.9, 5.0, 4.8; accent, status and tinted text at least 5.3 in every
theme. Checked by headless screenshots of the eight pages at 1440 and 390 px in each theme (no page errors), a
switch on a live analyzer page (the light curve redraws), and `test/layout_check.py` (Dark). Not checked: the
layout check in the other themes, every plot of the analyzer in every theme (some plots draw a few fixed colours, and
the posterior points stay viridis in Night), Firefox and Safari (`color-mix()` is needed), the docs site, which keeps
VitePress's own light/dark switch.

**Animation rate.** The slider under the 3D view sets simulated time per second of real time on a logarithmic scale
of round steps (30 s/s … 1 min/s, 5 min/s, 15 min/s, 1 h/s, 3 h/s, 6 h/s, 1 d/s … 100 d/s; `src/ui/rate.js`). Each
system starts at its own default: the transit in about 12 s, the whole orbit in about 20 s with "Full orbit", and, when
the planet's own light is in the model, the eclipse ingress in about 5 s, starting just before the eclipse (5 min/s for
the WASP-43 eclipse-map example, whose ingress lasts about 20 min). A recorded movie plays one pass at the chosen rate, kept between 5 and 60 s.

**The fitted map on the 3D planet.** With a phase curve or an eclipse map in the model, the planet in the 3D view (and
so in a recorded movie) wears its brightness-temperature map on the Map view's colour scale, fixed to the substellar
point, so it turns with the orbit and shows the hemisphere the light curve's cursor is at. It is the map of the values
on show (the best fit after a fit, the live draw while sampling), not a per-pixel posterior median. The frame
(`src/viz/planetmap.js`, mirrored by the planet shader) is checked in `test/scene.test.mjs` against the Map view's
convention: the hemisphere facing the observer has sub-observer longitude −(phase − 0.5) × 360° and latitude 90° − i
at eight phases for i = 90° and 83.5° (error below 10⁻⁶°), and the substellar point faces the star.

**Offline.** `tools/sw/build.mjs` writes `dist/sw.js` after every build (a Vite plugin, and again in
`tools/docs/assemble.mjs` once the docs are in): the template `tools/sw/template.js` with the list of every file
of `dist/` and the first 16 hex digits of its SHA-256. The version is the hash of that list, the cache is
`esl-<version>`. Install saves the shell (147 files, 8.0 MB: every page, script, style, worker, image, the sky data,
observatories, validation data and the catalogue index) and fails if any of it fails; the rest (500 files, 62.9 MB:
catalogue shards and snapshots, examples, sample FITS, the docs) is saved in the background when a page has been idle
4 s, three files at a time, unless the browser's Save-Data is on. Every download is checked against the manifest
hash, so a file from a newer deploy never enters an older version's cache; a file with the same hash is copied from
the previous version's cache instead of downloaded. Same-origin requests are answered cache first; revalidation is
per version (the browser re-checks `sw.js` on navigation, at most every 5 min from the worker), and a new version waits
until the page accepts the "Reload" notice or no tab is open, then deletes the old cache. Other origins are not
intercepted. `src/site/net.js` puts "Offline: using the saved copy" in the site bar when `navigator.onLine` is false or
a same-origin file fails, and `fetchOr(url, { what, fallback })` turns a failed request into a notice naming the
service. `src/site/offline.js` registers the worker only in a production build over https or localhost; `?nosw`
removes it. `test/offline_check.py` (Chromium, Playwright) serves a built copy itself, saves the site (647 of 647
files), then stops the server and cuts the connection, and opens home, Plan, Observe, Analyze (start page,
`?skipintro`, the eclipse-map example), Photometry (and the WASP-18 TESS sample), Spectroscopy, Search (rows loaded),
Methods (and Validation ready), the docs home, a guide, the 4.4 MB METHODS page and a redirect stub: all render, with
no page error, and show the offline pill; an unknown address gets a page that says it is not saved; a TESS search on
Photometry shows "You are offline: The MAST archive (its AWS bucket) needs the internet". With `--update` it changes
one file and regenerates `sw.js`: the new version installs next to the old one, Reload switches to it, the old cache
is deleted, and only `index.html` and `sw.js` are downloaded again (no catalogue, example or docs request). Not
checked: Firefox and Safari (Safari may evict the cache after weeks without a visit), a real flaky network (a server
that hangs rather than refuses), storage quota prompts, and the live services' notices other than MAST's (VizieR,
SIMBAD and the RV, sky and assistant calls in files not yet moved to `fetchOr`). `file://` does not work (Chromium
blocks module scripts and stylesheets with `crossorigin` from origin `null`, checked); each page then shows how to
start a local server.

Page checks without the interactive browser: `.venv/bin/python tools/shot.py '<path>' out.png [w h] --wait ms
--eval "<js>"` takes a headless screenshot and prints console errors.

### Long runs and the companion explorer

Long computations (an analyzer fit, the search for an unseen companion, a photometry reduction, the spectroscopy
channel fits) report to `src/site/jobs.js`: a pill on every page with the fraction, elapsed time and an estimate of the
time left from the last two minutes' rate, Stop, and an optional desktop notification; the tab title carries the
percentage; leaving or reloading the page asks first while a job runs (checked in Chromium: the browser's
`beforeunload` dialog appears during a fit), and the screen is kept awake where the browser allows it. The assistant's
`navigate` refuses to leave a page with a job running. For scale: the fresh N-body fit of the Kepler-88 example took
35 minutes in Node. `node test/companion.test.mjs` (9): the explorer's orbit positions (transit on the line of sight,
the conic radius at transit for e = 0.6, Kepler's second law to 7e-9), Kepler's third law in AU, the map's axes, and
the time-left estimate (a steady rate gives 60.0 s; after a speed-up it follows the recent rate, 118 s against 101 s,
where the whole-run average would say 881 s).

The companion explorer (Timing tab, Dynamics) draws what a companion search or an N-body fit found: Δχ² over period
ratio and mass with the posterior's companions on it, the system from above (animated; the posterior's orbits as a
cloud), and the O − C of the selected companion integrated with `src/core/nbody.js` together with curves from
posterior draws. On the Kepler-88 example it shows planet c at 0.672 +0.007 −0.006 M Jup and period ratio 2.0396; on
the simulated unseen-companion example, with planet c removed and the search run (7 s, 14 masses × 126 periods), the
best cell is 0.077 M Jup at 5.341 d against the injected 0.10 M Jup at 5.3436 d. It samples nothing itself.

### Observe: the sky

41,411 stars to V = 8 (XHIP through the d3-celestial data, BSD 3-Clause), constellation lines, Sun, Moon and
planets, an atmosphere that brightens through twilight, a ground that turns translucent when the view tips
below the horizon, azimuthal and equatorial grids, the 4,862 exoplanet host stars of the catalogue, and bright
satellites from CelesTrak propagated with SGP4 (`satellite.js`), and 5,137 TESS candidates (PC, APC) on 5,019
stars, drawn white with a dashed ring.
Time can be scrubbed, stepped and played; the place is typed or taken from the browser. On a phone an AR mode
follows the device orientation, with a calibration by pointing at a known object.

A host star's card gives its magnitudes, altitude and azimuth, how its planets were found, the soonest transit and
a link to SIMBAD (CfA mirror); the planets sit in a folded "Planets (n)" list, each planet its own fold (period,
radius, mass, discovery method, year and facility, its next transit, links to Analyze, Plan and Search).
Hosts are coloured by discovery method (Okabe–Ito: transit, radial velocity, imaging, microlensing, other, plus
TOI candidates), each with a letter on its label; a host found by several methods takes the colour of the method
that found most of its planets. The Filter panel (it replaced the legend, the Discovery panel and the Visible
button in 2026-11) counts the hosts of each kind above the horizon and toggles them; the Tonight panel lists what
is up now or during tonight's dark hours under the same filters, sorted by altitude, magnitude, transit tonight or
name. Per-method
counts equal a live archive query (planets: transit 4799, RV 1205, imaging 98, microlensing 294, other 74);
every one of the 64 filter combinations keeps a mixed system while any of its methods is on
(`test/discovery.test.mjs`, `test/visible.test.mjs`). A
search box finds planets, hosts, bright stars and solar-system bodies and marks the target; with a transit in
the address the card shows ingress, mid and egress with altitude and sky state, and "Play the night" runs
sunset to sunrise in 40 s with the target's track; eclipse and phase windows from the planner are named and
coloured as such. A Terrain layer draws the horizon from elevation tiles (Mapzen/Tilezen on AWS Open Data):
zoom 13 near the site down to zoom 7 at 300 km, Earth curvature, standard refraction (k = 0.13), the eye's
height above ground, and the site's stated elevation (Kitt Peak's rounded coordinates fall 60 m off the summit,
which made a 24° false horizon); tiles are cached in IndexedDB. Against an independent Python implementation
(WGS84 geodesics) on the same tiles: 0.021° rms at Kitt Peak, 0.020° at Mauna Kea; against tiles one zoom finer
0.036° and 0.028° rms. No published horizon profile was compared; buildings and trees are not in the data.

**Host markers, the Filter panel and paths (2026-11-16).** Each discovery method now has its own marker shape
as well as its colour (transit: a ring crossed by a bar; radial velocity: a ring; imaging: a square;
microlensing: a diamond; other: a triangle; TOI candidate: a dashed ring), drawn with a 1.7 px line and a dark rim
so that the Night theme's red-only filter keeps them apart. Before, hosts were drawn only down to V = 6.5 at a
100° field, which left 1 transit host against 159 radial-velocity hosts (transit hosts are faint Kepler and TESS
stars); the limit is now V = 10 at 100° (a magnitude deeper per factor 2.5 of zoom): 227 transit, 673 RV, 34
imaging, 2 other and 531 TOI-candidate markers in the same view (counted by `discoveryCounts()` on the page,
2026-11-17 04:00 UTC from 40° N 105° W, az 90°, alt 40°). Hosts without a magnitude (273 of the 284
microlensing hosts) count as V = 12, so they appear below a field of about 63°. Checked by eye in Dark and Night
at 1440 × 900 and 390 × 844 (headless Chromium, SwiftShader); not on a real phone or under a real red filter.
The Filter panel's host filter (`src/sky/hostFilter.js`, `test/hostfilter.test.mjs`, 17 checks) limits the stars
by magnitude, effective temperature, spectral class, distance, number of planets, transiting and transit
tonight, with stars lacking a value kept or left out. The values are baked into `public/sky/hosts.json` by
`tools/build_sky_data.py` (1.09 MB, was 0.88 MB) from the planet table snapshot (NASA Exoplanet Archive composite:
`st_teff`, `st_spectype`, `sy_dist`, `tran_flag`) and, for the 4,968 stars with TESS candidates only, from the TOI
table (`st_teff`, `st_dist`); the baked values equal those columns read independently in the test (0 differences
in Teff, distance, class or transit flag), and with a temperature filter set the page fetches no catalogue table
(network log, headless). An older hosts.json falls back on loading both tables (about 8 MB). Known
for 9,403 of 9,830 stars (Teff), 9,645 (distance), 9,436 (class); without the TOI table only 4,564 and 4,834. The
values the page builds equal the snapshot's raw columns for every host (4,565 Teff, 4,834 distances, 0
differences), and every limit, with unknowns in and out, equals a brute-force pass written out in the test (12
filters, 0 disagreements). Spectral class is the archive's spectral type, else Teff on the dwarf scale of Pecaut &
Mamajek (2013): 22 cases. A card's "Show path" draws the path of a satellite (its pass, ±10 or ±30 min, SGP4),
the Moon, a planet or one of eight bright asteroids: tonight across the sky with hourly ticks, or among the stars
over ±3 days to ±6 months with dated ticks. The asteroids are two-body orbits from bundled JPL SBDB elements
(`src/core/asteroids.js`); against JPL Horizons geocentric astrometric positions (`test/asteroids.test.mjs`,
reference from `test/make_asteroid_reference.py`, 8 asteroids × 5 dates): at most 56″ within 200 days of the
epoch (2026-06-09) and 138″ a year after (Hygiea; the others under 40″), distance within 0.11%, magnitude within
0.003 mag. The paths were checked by eye only (Vesta's retrograde loop, the Moon's ±15 days, Jupiter tonight, a
satellite pass); the planets' and Moon's positions are those of `astro.js`, checked above.

**Immersive mode (WebXR).** *VR* puts you inside the sky, *Passthrough* draws it over the camera image. Point a
controller at a star, planet or host and pull the trigger for its card; the thumbstick runs time (left/right, up
to 2 h/s) and the magnitude limit (up/down); grip and sweep turns the sky, or after B/Y scrubs time at 15° per
hour; A/X brings a menu (play the night, now, targets, tonight's transits, layers, discovery filter, compass,
exit). Hands work by pinch; without controllers a 1.3 s gaze presses. A headset has no compass: in passthrough
choose a bright object and "Point & set". The pointing, picking, menu and alignment maths are pure functions
(`src/sky/xrInput.js`, 39 checks in `test/xr.test.mjs`); `test/xr_check.py` drives the page against Meta's WebXR
emulator (iwer, emulated Quest 3): a controller aimed where `astro.js` puts Vega selects Vega, a 30° grip sweep
turns the sky 30.000°, a 15° scrub gives 60.000 min (49 checks). Not checked: any real headset or phone;
passthrough compositing, comfort, legibility, frame rate and haptics. Controller models load from jsdelivr; a
plain pointer is shown without them.

*Windows and exits in the headset.* The menu, the selection's card and a survey image (DSS2 colour from CDS
hips2fits, 5′ to 60′ across) are floating windows: hold the trigger, a pinch or a gaze-and-pinch on the title bar
to move one (the thumbstick then pushes it away or pulls it in), on the bottom-right corner to resize it, or grip
anywhere on it. The menu shows one tab at a time (Transits tonight, Visible, Show, Stars with planets, Compass),
0.49 m tall instead of about 1 m. The card adds "Turn to face it" (VR only) and "Survey image". Exits: "Exit VR" on
the menu's title bar and on the folded menu, B or Y held for 1 s (a countdown shows; a tap still switches the
grip), and the browser's own. A or X, or a hand's palm turned up and looked at for 0.5 s, brings the menu in front
of you (or folds it when it is already there). A pinch held and dragged on the sky turns it, as the grip does.
Vision Pro's gaze-and-pinch (`transient-pointer`) presses and drags; once one is seen the 1.3 s dwell is turned
off. Where a browser tracks hands but sends no select event, a pinch read from the joints (closes under 15 mm,
opens over 30 mm, and only if no select event comes within 250 ms) stands in. The geometry (a grabbed point stays
under the ray to 1e-14 in u, v and metres over a 48° sweep; a resize keeps the top-left corner and the aspect), the hit zones, the
tabs and the gesture state machines are pure functions in `src/sky/xrPanel.js` with 31 checks on synthetic poses
in `test/xrpanel.test.mjs`. The emulator run adds: title-bar drag (the grabbed point stays at u 0.3000), corner
resize (0.840 → 1.040 m for a 0.2 m drag, top-left fixed to 0.00 mm), grip-move of a window, tabs, the folded
menu, "Turn to face it" (to 0.001°) and Y held to leave passthrough. Not checked: the survey image against the
live CDS server (unreachable when this was run; a stand-in image is drawn instead), the joint pinch, palm up and
`transient-pointer` input on any device (iwer emulates Quest controllers and hands only), Cardboard-style gaze
selects, and how the windows feel to move and read in a real headset.

Accuracy of `src/core/astro.js` against astropy/ERFA with DE432s (`test/astro.test.mjs`, 65 instants 1975 to
2050, five sites): sidereal time 0.3″, star altitude and azimuth 25″ (annual aberration is not modelled), Sun
33″, Moon 12″, Mercury to Mars under 3′, Jupiter 8′ and Saturn 10′ (the limit of Standish's Keplerian elements),
refraction 6″ above 10°; twilight times 1.0 s, rise and set 5.4 s. The ISS from the page agreed with
python-sgp4 + astropy to 0.003°. The example planner link puts HAT-P-32 at altitude 64.086° (astropy 64.080°).

**Survey image of a field.** A star or host card's "Survey image" button (or the chip offered below 2° field of
view) opens a real image of the field: DSS2 colour or red, 2MASS, Pan-STARRS DR1, SDSS DR9, DESI Legacy DR10 or
AllWISE HiPS tiles, resampled by the page onto a TAN plane about the target (512 px images, 5′ to 60′ wide, N/S/E/W
add neighbouring images on the same plane, up to 4 × 4). Gaia DR3 stars from VizieR are overlaid with G, BP−RP,
distance, position angle and ΔG from the target; stars within a chosen ΔG range, not variable and beyond 10″ are
marked as possible comparison stars, optionally only inside a detector outline (arcmin, or pixel scale × pixels,
turned by an angle). Drag measures separation and position angle; a scale bar and N/E arrows follow the zoom.
`src/core/healpix.js` and `src/core/skyfield.js` (`test/skyfield.test.mjs`, 26 checks): HEALPix nested pixels
against the analytic properties of Górski et al. (2005) (base-pixel centres exact; centre → pixel round trip for
all 65,532 pixels of orders 0 to 6 and 20,000 random pixels at orders 12 to 25; ring latitudes and counts at orders
1, 3, 5; parent = pixel / 4; χ² = 197 for 191 degrees of freedom over the 192 pixels of order 2 with 768,000
uniform directions); cell pixel ↔ sky against astropy.wcs for six fields including RA wrap, 0.7° from the pole and
−80° (2.3e−10″ and 9e−11 px); separation and position angle against SkyCoord for 60 pairs from 0.5″ to 170°
(1.4e−11″, 3e−13°). The layout of pixels inside a HiPS tile (column = iy, row = ix in the face, south corner top
left) is not in the code's own tests: it was found and is checked by `test/survey_check.py` (browser, network),
which compares the page's resampled DSS2 red image with NASA SkyView's DSS2 Red image of the same field and
centroids the Gaia stars 12 < G < 16 on it. 2026-11-16, tiles from IRSA, 1.76″ pixels: HAT-P-32 correlation 0.888
(0.440 when shifted 3 px), Gaia offsets median 0.62″ (90%: 1.21″, 133 stars); WASP-12 0.940, 0.74″; Polaris
(0.7° from the pole) 0.805, 0.66″; WASP-46 (dec −56°) 0.852, 0.99″. The other seven of the eight possible layouts
correlate at 0.03 to 0.06. That day CDS (alasky, alaskybis) answered HTTP 404 or nothing for hips2fits, HiPS tiles
and its VizieR mirror, so Pan-STARRS and Legacy Surveys (CDS-only) could not be shown and the hips2fits fallback
(the same WCS passed as its `wcs` parameter) is unverified; IRSA and ESAC tiles and the CfA VizieR mirror send
`Access-Control-Allow-Origin: *`. Rubin/LSST: the only HiPS found in the CDS registry is "Rubin First Look"
(two press-release fields, 29 deg², 0.07% of the sky), not survey data, so it is not offered. Driven headlessly
at 1440 × 900 and 390 × 844 (touch: tap a star, measure, extend east); not on a real phone.

Not tested: AR on a real phone, pinch zoom, the geolocation prompt. Local times on the sky page are the browser's zone, the
planner's are the site's. The star rendering was tuned by eye, not against Stellarium.

### Photometry

`src/core/fits.js` reads image and binary-table HDUs (all BITPIX, BSCALE/BZERO, gzip, tile compression RICE,
GZIP, PLIO with all dither modes, `.fz`, colour cubes and Bayer mosaics, 33 spellings of the time keywords; not
HCOMPRESS). `src/core/photometry.js` does sigma-clipped annulus backgrounds, centroids, exact circular and
elliptical apertures with partial pixels, Gaussian and Moffat PSF fits, optimal extraction (Naylor), source
detection, tracking through field rotation, meridian flips and jumps by triangle matching, and EXOTIC's search
over apertures, annuli and comparison stars, scored with the transit model through `buildProblem`.
`src/core/psd.js` and `src/photometry/diagnostics.js` give the power spectrum against the photon-noise level,
rms against bin size, and a pixel map of flux against centroid. `src/core/gp.js` and a self-flat-field
(Vanderburg & Johnson) detrend. Frames run in a Web Worker with a live view. Target pixel files (TESS, Kepler,
K2) come from the public `stpubdata` bucket; the MAST API and TESScut do not allow cross-origin requests.

The search also tries an inverse-variance weighted comparison ensemble (three-cornered hat on the pairwise flux
ratios), and the page offers detrending regressors, PLD and kernel regression for the analyzer ("Decorrelation
for the analyzer"), and writes the AAVSO Exoplanet Watch report in EXOTIC's format (three reports identical to
EXOTIC 4.3.1's, character for character, apart from the software line; `test/aavso.test.mjs`).

Checks (`fits` 89, `photometry` 53, `imexam` 37, `lcfits` 10, `gp` 9, `psd` 36, `exotic_photometry` 26, `detrend` 26, `aavso` 8): tile-compressed files
bit-identical to astropy; aperture sums 4e-16 and elliptical apertures 1e-15 against photutils; centroids
1.4e-14 px; UTC to BJD_TDB 0.05 s; GP 1e-13; periodogram and Welch PSD 1e-13 against scipy; rms-vs-bin 7e-15
against mc3.

EXOTIC's own sample data (HAT-P-32 b, 142 MicroObservatory frames), EXOTIC run through its `main()`:

| | EXOTIC 4.3.1 | This code |
| --- | --- | --- |
| Choice | aperture 4.44 px, annulus 7.15 px, no comparison star | aperture 3.71 px, annulus 10.73 px, both comparison stars summed |
| Residual scatter | 0.573% | 0.496% (0.540% with no comparison star; 0.487% with the weighted ensemble) |
| Rp/R★ (same χ² fit of each curve) | 0.1562 ± 0.0034 | 0.1452 ± 0.0032 (0.1525 with no comparison star) |
| T mid − 2458107 | 0.71359 ± 0.00108 | 0.71311 ± 0.00106 |
| Search | about 30 s for 1,142 fits | 9.1 s for 1,532 fits, 5 s to measure the frames |

BJD within 0.014 s and airmass identical; at EXOTIC's centroids, radii and sky 720 aperture sums agree to
7.9e-7. At EXOTIC's own aperture cell this code is worse (0.599% against 0.573%) and the reason was not found.
PSF photometry loses on these undersampled stars in both codes. The 2.3σ gap in Rp/R★ is mostly the choice of
comparison star. Behaviour in EXOTIC that looks wrong (not changed there): the centroid is a flux-weighted mean
of a 31 × 31 box with the sky left in (1.5 px from its own Gaussian fit); the least-squares mode minimises the
fourth power of the residuals; the sky is the mode of a box that includes the star. Not implemented here: plate
solving and VSX/VSP queries (EXOTIC uses nova.astrometry.net with a key), EXOTIC's rejection of darks above 1.7 ×
the median, scaling darks by exposure time. Calibration frames are combined by pixel median and applied as
(frame − bias − dark) / flat.

**Inspecting images** (`src/core/imexam.js`, `src/photometry/inspect.js`): a tool bar above the image switches between
picking stars and five tools in the manner of IRAF's imexam and DS9. *Profile* (click a star): radial profile with
Gaussian and Moffat fits to every pixel, half-flux diameter, curve of growth, elongation, peak as a fraction of
saturation (SATURATE/DATAMAX or the integer format), sky and its noise, signal to noise, a 5 × 5 pixel table, and
buttons to make the star the target or a comparison. *Cut* (drag a line) and *Region* (drag a box: mean, median,
standard deviation, 3σ-clipped values). *Focus*: every unsaturated, isolated star fitted with a rotated Gaussian;
ellipses coloured by FWHM and elongation bars on the image; a cell map with the median FWHM per cell; a verdict on
curvature (corners against centre), tilt (corners against each other) and tracking (all stars stretched the same
way), and the sharpest point of a quadratic FWHM surface. *Header*: the FITS cards with a filter. "Suggest
comparisons" now ranks every detected star (brightness match, saturation, neighbours, edge, a profile wider than
the others or elongated) and lists the runners-up with their reasons. Once frames are open, the loading cards fold
into one line. The assistant has `photometry_examine_star` and `photometry_focus_map`. The analyzer also opens FITS
light-curve tables (TESS, Kepler, K2: PDCSAP or the first corrected flux, quality-flagged cadences left out).

Checks (`imexam` 37, `lcfits` 10): binned profiles and curves of growth equal photutils `RadialProfile` /
`CurveOfGrowth` to 6e-15 on six stars of the HAT-P-32 b frame; the binned Gaussian FWHM equals photutils'
`gaussian_fwhm` (0.000%), the Moffat FWHM scipy `curve_fit` (0.33%); region statistics equal astropy
`sigma_clipped_stats` to 1e-14. On synthetic stars: the Gaussian FWHM of a pixel-integrated Gaussian 0.00% from
2.3548 √(σ² + 1/12), the half-flux diameter 0.94% from it, a Moffat star's FWHM 0.37% and β 2.75 against 2.70,
major-axis angles to 0.001° and ellipticity to 0.005. On synthetic fields of 70 to 80 stars: cell FWHMs within
1.2%, curvature 25.4% against 25.7% true, the sharpest point within 1 px of the centre, a tilt of 31% with the
right worst corner, trailed stars at 59.9° against 60°, and an evenly focused field called even.

The 2-D shape (`psfMoments`): the centroid, second moments and coma vector of Gaussian mixtures equal their analytic
values to 4e-14; with the Gaussian weight, an elongated star's moments equal (S⁻¹ + I/σ_w²)⁻¹ to 7e-7 and a round
star has no coma; a core with a tail toward 120° gives a coma toward 118.8°; the 180° asymmetry is 0.0018 for a
symmetric star (bilinear rotation gave 0.013, hence cubic convolution) and 0.0621 against 0.0620 from the analytic
rotated image. Focus map additions on synthetic fields: a tip/tilt plane of 45.4% toward 0.5° against 45.1% toward
0°; with S/N ≥ 150, 28 of 68 stars measured and the other 40 reported as faint; a clipped star in a float frame
without SATURATE rejected as saturated; tails toward 210° on every star found as a field-wide coma toward 209.7°
(coherence 1.00, median 0.40, round stars 0.043). On the first HAT-P-32 b frame of EXOTIC's sample (MicroObservatory,
cut to the field around the three stars) the map measures 13 of 68 detected stars at S/N ≥ 30 (54 fainter, 1
crowded): median FWHM 2.38 px, elongation 43.6%, 87% in one direction, which is the trailing the frames show by eye;
their coma (0.50) is far above the 0.04 of round stars, as uneven trailing gives. The noise floors (0.04 coma, 0.03
asymmetry) and the verdict thresholds come from synthetic fields only; no measured optical system has been compared.
Without a gain the signal to noise is the sky-limited F / sqrt(n σ²), labelled so, instead of assuming 1 e⁻/count;
with one the photon term is exactly F / g (1/S/N² − 1/S/N_sky² = 1/(F g) to 7e-16). FITS tables written by astropy
in the SPOC and Kepler layouts (one gzipped) are read to 1e-6 d and 1e-9 in relative error with the flagged and
blank rows left out.

**Sky coordinates, target by name, Gaia comparison stars, optimal apertures** (`src/core/platesolve.js`,
`src/core/fieldstars.js`, `optimalAperture` / `gainFromSky` in `src/core/imexam.js`, `src/photometry/wcs.js`). The
Field card solves the first frame against Gaia DR3 (VizieR, CORS) by triangle matching and a least-squares TAN /
TAN-SIP fit, places the target from its name (site catalogue, then CDS Sesame through the VizieR mirror, which answers
with CORS), ranks comparison stars with Gaia G, BP−RP, Gaia and VSX variability and faint neighbours, and centres the
aperture search on the target's SNR-optimal radius. nova.astrometry.net was checked on 2026-11-16 with an Origin
header: `api/login` (OPTIONS and POST) and `api/jobs` send no Access-Control-Allow-Origin, so the page links to it
and loads the wcs.fits it returns instead of calling it. Checks (`platesolve` 37, `test/make_platesolve_reference.py`
with astropy 6.0.1 and photutils 1.11): the WCS fit equals astropy's `fit_wcs_from_points` on the same lists to
1e-7 px (TAN), 3e-6 px (TAN, Dec 78°, 0.15 px noise) and 0.010 px (SIP order 2, 0.1 px noise); exact positions give
the true WCS to 1e-5″; header round trips through `readWcs` exact; 24 / 24 synthetic fields solved (random rotation
and mirror, 3% scale error, pointing off by up to 40% of the field, 25% of stars missing, 15% spurious, SIP in a
quarter) within 0.1 px of a fit to the true pairs, slowest 82 ms; random stars against an unrelated catalogue: no
solution claimed. EXOTIC's HAT-P-32 b frame (5.2″/px, 152 × 166 px, Gaia G < 17 saved offline): 57 of 71 stars
matched, rms 0.74″ (0.14 px), 5.163″/px, mirrored, north 179.6° from +y, from the catalogue position, from the header
pointing 15′ away and with no scale at all (1–20″/px, 0.5 s); the independent astropy solution (DAOStarFinder,
brute-force match, 69 stars, rms 1.63″) differs by at most 1.13″ (0.22 px) over the frame and puts HAT-P-32 0.06 px
from here. Frames 21 and 48 solved on their own agree with frame 1's WCS carried by the tracking transform to 1.0″.
The re-centring by a Gaussian fit matters: with the detection's box centroids the rms was 2.49″. The optimal radius
matches the analytic maximum to 2% (0.682 FWHM for a faint star, 1.45 FWHM for a bright one); the gain bound from the
sky is 2.484 e⁻/ADU against 2.489. Found on the way: one of the two comparison stars of the HAT-P-32 b demo
(full-frame pixel 465, 183) is HAT-125-0001606, a BY Draconis variable in VSX (0.02 mag in V) and 0.96 mag redder in
BP−RP than the target; the other ranks first here. HAT-P-32 itself carries Gaia's VARIABLE flag (its transits). Also
changed: the image-only ranking marked every star of these frames "elongated" (all have e ≈ 0.43 at 155°); a star
now counts as elongated only beyond the field's median by 0.15. Headless Chromium against live VizieR
(`test/platesolve_check.py`, built copy on :8971, `?demo=3&inspect`): "Solve WCS" matched 53 stars, rms 0.65″ (3000
Gaia stars to G 19.5 fetched); HAT-P-32 placed 0.08 px from the demo's centroid; RA / Dec in the hover readout; "Use
as target", "Rank with Gaia" (18 usable of 70; 3 variables set aside, 61 VSX entries), "Add the best" 3, "Set
apertures" (T 1.94 px = 1.89 σ with the gain bounded at 263 e⁻/ADU from the sky; search 0.9–3.9 σ); the four
assistant tools; frame 31's WCS through the tracking transform within 0.06 px of the star; at 390 px every control of
the card 40 px or more; no page errors. Not verified: a frame with a header SIP WCS or an astrometry.net wcs.fits
loaded through the button (`wcsFromHeader` is tested on headers written here), the six-step scale search against
live VizieR (offline only), fields with fewer than about 20 stars, and whether the narrower aperture range changes the
HAT-P-32 b reduction (not rerun).

**TESS, Kepler and K2 pixels and light curves** (`src/photometry/mast.js`, `src/core/lcprep.js`, `src/core/k2.js`,
`src/photometry/prep.js`, `src/photometry/series.js`). "Find files" lists every product the public bucket holds for a
star (TIC, KIC, EPIC, TOI or a catalogue name): SPOC 2-minute and 20-second light curves and TPFs, TESS-SPOC and QLP
products of the full-frame images (HLSP folders of the bucket, which also answer with CORS), Kepler and K2 long and
short cadence. A picker chooses the sectors, light curves or pixels, the cadence (shortest, longest, 20 s, 2 min,
FFI) and the pipelines; one product per sector is loaded (the owner's `cadence_policy`), each sector over its own
median, stitched. Several light-curve files or TPFs dropped on the page (or in a zip) are stitched the same way.
The quality mask is now lightkurve's 'default' (TESS 17087, Kepler/K2 1130799) for every mission; before, TESS and
Kepler pixels dropped any flagged cadence. "Prepare for transit fitting" ports the owner's TOI-1873 extraction
(EXOTIC `examples/toi-3planet/toi1873_extract.py`): known planets from the catalogue and TOIs from the TOI table (or
typed) are masked (±1.5 T14/2), each sector is flattened with wotan's time-windowed biweight (window typed, or chosen
by EXOTIC's injection test), outliers beyond 4σ of a 30-minute smooth are clipped (never in transit), 30 minutes after
gaps are trimmed, and ±2.5 T14 windows are cut around every transit, another planet's transit in a window flagged
and divided out. The windows (or the whole flattened curve) go to the analyzer as one BJD_TDB light curve; per-transit
CSVs save as a zip. For K2 pixels: pixel-level decorrelation in the EVEREST / lightkurve PLDCorrector form (third
order, 16 principal components per order, background components, a degree-5 spline, 5σ clipping) and thruster-firing
flags from QUALITY and from centroid jumps along the roll.

Checks against lightkurve 2.6 (`.venv-lk`, `test/make_lightkurve_reference.py`) on the WASP-18 TESS, TrES-2 Kepler
and K2-3 K2 pixel files (`tpf_lightkurve` 21): every quality preset keeps the same cadences (TESS 700/685/685/685,
Kepler 476/473/436/433, K2 1200/1042/1035/986 for none/default/hard/hardest); times as BJD_TDB identical (0 µs);
pipeline-aperture flux 3.1e-7, error 1.5e-7, background 3.6e-7 and centroids 3e-7 of the CCD coordinate (lightkurve
sums the float32 pixels in float32); the SPOC / Kepler SAP_FLUX of the light-curve files to 9.8e-8 (TESS), 8.9e-8
(Kepler), 1.2e-7 (K2); 3σ threshold masks identical; CDPP to 4e-5. Found on the way: the TIME column of a SPOC
light-curve file differs from its TPF's by 20 µs; lightkurve's CDPP of a float32 light curve is off by 0.14% for a
quiet star (11.610 against 11.626 ppm on TrES-2) because its running mean is a float32 cumulative sum.
`lcprep` 23 (`test/make_lcprep_reference.py`, wotan 2.1 and the EXOTIC functions copied verbatim): biweight trend
to 1.9e-9 with and without masks, edge cut-off and break tolerance; T14, transit mask, clip, post-gap trim and
binning exactly; window injection 7e-7; alias scan exactly; lightkurve flatten 5e-12 and CDPP 1e-8; on TrES-2's own
pixels the masked trend 2.4e-7 and the depth 13184 ppm in both. `k2` 11, K2-3 campaign 1 (CDPP at 6.5 h; a committed
10 × 10 px crop of 1,200 cadences, and the whole 17 MB file when present): raw SAP 5822 ppm, self-flat-field 326
(lightkurve SFFCorrector 158), PLD order 3 40.2 (lightkurve PLDCorrector 48.0, whose randomized PCA gives 32.8 or
33.3 on the crop where this gives 25.8), the pipeline's PDCSAP 186; the PLD light curve follows lightkurve's to 18
ppm per point against 62 ppm of scatter; centroid jumps find 154 of the 172 cadences QUALITY flags as thruster
firings (38 of 39 on the crop). `mast` 3 (+2 live with `ESL_NET=1`: TOI-1873 has 80 products in 16 sectors), `prep` 8.
Headless Chromium against the bucket (`test/photometry_archive_check.py`): TOI-1873 listed in 5 s, sectors 20
(2 min), 26 (TESS-SPOC 30 min) and 40 (20 s) stitched, b, .01 and .02 found, 11 windows (overlaps of b with
.01 and .02 flagged), handed to the analyzer, which loads 12,938 points in BJD_TDB; a TESS-SPOC FFI TPF reduced and prepared;
the K2-3 TPF fetched and decorrelated on the page (CDPP 273 → 45 ppm of the best aperture). Not verified: the
self-flat-field's shortfall against lightkurve on the whole campaign (reason not found); dropping the unflagged
thruster firings did not lower K2-3's CDPP; mixed cadences reach the analyzer with one exposure time; the analyzer
does not yet read the per-row window index of the hand-off (use "Split by orbit").

**Zips** (`src/core/zip.js`): `.zip` files through the file picker, drag-and-drop and the folder picker, with frames
or whole folder trees (calibration subfolders recognised by name), nested zips and `.fits.gz` inside, stored or
deflated, ZIP64. No library: the central directory is read and a deflated entry becomes a lazy slice of the archive
wrapped as a gzip member (header + raw DEFLATE + CRC-32 + size), so nothing is inflated until a frame is read.
Checks (`zip` 16): every entry of a zipfile-written archive (`test/make_zip_reference.py`) inflates to the same MD5,
ZIP64 records read, a wrong CRC caught, all 14 FITS files open through the page's own readers; EXOTIC's sample-data
zip (24 MB, read only) lists as zipfile does and its 142 headers are read lazily in 0.07 s; in Chromium the same zip
through the file input gives 142 frames in time order, and a zip dropped as a synthetic drop event loads.

Not verified: the live view mid-run, the export buttons and the hand-off by clicking, the folder picker and real
drag-and-drop (a synthetic drop event was), a file written by `fpack`. The cut-out demo of the sample
frames lives in `test/data/` (the sample data states no licence) and works on the dev server only.

### Spectroscopy

`/analyze/spectroscopy/` reads JWST `x1dints.fits` (both pipeline layouts; segments joined in time, detectors in
wavelength) and CSV/ECSV tables of flux against time and wavelength, or simulates an Ariel or JWST observation of
a catalogue planet. Outliers are clipped in time per wavelength, spectra are binned (constant R, constant width,
N bins, columns per bin), the white light curve is fitted for mid-time and inclination, and every channel for its
depth with that geometry and limb darkening for its wavelength range; the baseline (level, slope, curvature,
steps) is integrated out analytically. Outputs: the spectrum (PNG, CSV, ECSV), per-channel rms against the error
bars, the binned-rms test, a session file. JWST and Ariel modes are also in the analyzer's band menu.

Checks (`test/spectroscopy.test.mjs`, 44): readers against astropy, exact; the regressor marginal likelihood
against `scipy.integrate.tplquad` to 9.4e-5 in ln L; injected spectra recovered with pulls of mean 0.08 and
standard deviation 0.98 over 228 simulated Ariel channels (0.47 and 0.98 over 36 channels made with batman). Real
data, WASP-39 b with NIRSpec G395H (ERS 1366): the mirror-tilt step found automatically; white-light depth
21324 ± 13 ppm; 56 channels at R = 100 follow the published spectrum (Alderson et al. 2023) with correlation 0.974
and 91 ppm scatter, but lie **202 ppm lower on average, unexplained**. Not included: spectral extraction from
images, HST/WFC3, measured throughputs (all bands are top-hats, limits from the mission documents), limb
darkening beyond 5.5 µm (extrapolated and flagged), NIRSpec PRISM comparison. The simulator is a simple
radiometric estimate, not ArielRad or PandExo; since 2026-11-20 its Ariel numbers are ArielRad's published ones
(see "Ariel's noise in the simulator" under Atmosphere), while JWST keeps one editable throughput and floor. The
real-data test needs 207 MB of public files in `test/data/jwst/` and is skipped without them.

### Search and Plan

Catalogues are plug-ins (`src/core/sources/`): the NASA Exoplanet Archive (6,470 planets, one row each from
`pscomppars` with the period and epoch of the reference that predicts the smallest timing uncertainty today),
exoplanet.eu (8,479; CC BY 4.0, acknowledgement shown under the table) and the TOI list (8,175). Snapshots are
built by `tools/build_catalog_table.py` and `tools/build_catalog_eu.py`. The two planet catalogues are matched
by name, alias, host and letter, then position and period: 98.7% of archive planets find their exoplanet.eu
entry. The table marks where they disagree (2,138 planets in at least one quantity) and which values are
estimates. Estimates come from named relations in `src/core/relations.js`, each tested against its source
(`test/relations.test.mjs`): Chen & Kipping (2017) mass-radius (within 1.4% of the `forecaster` package),
Pecaut & Mamajek (2013) dwarf sequence, Torres et al. (2010), and exact geometry for depth, duration,
equilibrium temperature and K. No mass is estimated above 11.3 R⊕, where the relation is not single-valued.

`public/esl-catalog/` is the merged offline build (`tools/build_esl_catalog.py`, documented in
`tools/README.md`): 8,563 planets with provenance, gap-filling estimates with their relations, and suggested
priors for 8,556 of them; 2.0 MB gzipped, with checksums and licences in its manifest. TOIs are left out. Only
the `--no-download` path has been run.

The planner lists transits, eclipses, phase-curve windows and custom phase windows for a site and
date range, scored and sorted together: score, planet with
an event badge, start–mid–end (the time zone named once), an altitude sparkline bold over the event and its baseline, dark time
before and after with the verdict (observable, short baseline, partial), and a sky-view link; timing uncertainty, the Moon and the orbit are in the expanded row.
"Observable" means the whole region of interest (1 h of baseline, widened by 1σ of the predicted time) is above
30° with the Sun below −18° and, optionally, above the terrain horizon. Eclipse times use e and ω (against
batman's `get_t_secondary` for 240 orbits up to e = 0.9: 0.00002 s; durations within 0.28% for e ≤ 0.3); without
a catalogued e the orbit is taken as circular and the row says "e?". Defaults: 7 nights, depth ≥ 2 ppt, V ≤ 13,
TESS candidates on (labelled as candidates). With the old defaults (3 nights, ≥ 5 ppt, no TOIs) Kitt Peak had 11
observable transits in the week of 2026-11-15; now 139, 118 of them TOIs (`test/plan_targets.test.mjs`). A
discovery-method filter says which planets have transit windows at all (28 RV-found planets do). A globe shows
97 observatories (astropy's registry and MPC codes, `tools/build_observatories.py`; the eight added on 2026-12-08 are
telescope farms people rent from: Dark Sky New Mexico, Pie Town, Sonoran Skies, Starfront, PixelSkies, La Sagra, e-EYE,
Heaven's Mirror) with the terminator; a
crawler (`tools/crawl_observatories.py`, robots.txt obeyed, 2 s per host) found archive, weather or all-sky
links for 43 of them, and two all-sky images are embedded (Kitt Peak, La Silla), the only ones whose
organisation's terms page states a Creative Commons licence; whether those general terms cover the camera
hosts is the owner's call. Tabs give the ephemeris behind every row (with a CSV) and a grid of altitude charts.
The altitude chart of an event covers its night (half an hour before sunset to half an hour after sunrise), never
the ±1σ range of the predicted time, which for a drifted TOI ephemeris can exceed a day (TOI-4195.01 from Paranal on
2026-12-08: ±21.7 h, which drew two nights and the star rising twice); the ±1σ range is a toggle on the chart and says
when it is longer than the night. Along the top: sunset, the start and end of the dark (the planner's Sun limit),
sunrise; along the horizon: the rise and set of the target and the Moon (linear between 240 samples a night).

`src/core/observability.js` against astropy (`test/observability.test.mjs`): altitude and azimuth 0.01°,
twilight times 6 s, BJD conversion 4 s. Against the Swarthmore transit finder for Kitt Peak and one week: all
32 of its events are found, mid-times within 0.7 min, elevations within 0.5°; with the finder's limits 14 are
observable over the whole region of interest, 17 are complete with a short baseline and 1 is partial.

The score (`scoreTransit`): coverage 40, baseline 15, altitude 20 by mean airmass from the limit to the zenith,
signal 20 from the expected S/N (depth, host magnitude and duration, a small-telescope noise model, log scale from
S/N 5 to 200; half marks without a depth or magnitude and for eclipses and phase windows), Moon 5. Checked against
the weights worked by hand for two events, and for its ordering: a higher path, a deeper transit and a brighter host
each score higher (`test/observability.test.mjs`). A hot Jupiter of 15 ppt on a V 10 star lasting 3 h has S/N 226
(full signal marks); 2 ppt on V 12 for 2 h has S/N 10.7. The noise model has not been compared with any telescope's
measured precision.

In 61 planets the archive's best-timed ephemeris has another planet's period (rows from ExoFOP attached to a
sibling: HD 106315 c 1221 d instead of 21.06 d); a paired ephemeris more than 1% from the composite period is now
ignored in `src/core/sources/nea.js` and `tools/build_catalog_table.py`.

The static planet and observatory pages (`planet/<slug>/`, `observatory/<slug>/`, docs/guide/hosting.md) predict with
the planner's code in the visitor's browser, from the planner's own targets packed into the page or into
`observatory/targets.json` (`src/plan/events.js`). `test/observing_pages.test.mjs` runs the planner's path
(`makeTargets`, `filterTargets`, `findObservableEvents` with the options `plan/main.js` builds) and the pages' path
side by side: for Kitt Peak, Maunakea, Paranal, La Palma and Siding Spring on three dates a season apart (15 lists of
155 to 369 transits each) the observatory pages list the same transits in the same order with the same times,
uncertainties, altitudes and scores, to the last bit; the coverage fractions, which depend on the edges of the dark
intervals found by bisection over each list's own window, agree within 1e-6. On six planet pages (WASP-12 b,
HD 189733 b, HD 80606 b, TOI-270 d, KELT-9 b, TRAPPIST-1 e) the next 12 transits and eclipses from Kitt Peak have the
planner's mid-times, contacts and 1σ, every event the planner lists as observable is marked so and none other is.
It shows that the pages and the planner agree, not that either is right: that rests on the comparisons above.

The weather (`src/plan/weather.js`) is shown, not computed: the satellite chosen for each of the 97 sites sees it
within 70° of nadir; the loop is 8 frames 20 min apart, each asked for at a named time on the services' 10-minute grid
(60 min back for NASA GIBS, 30 for EUMETSAT), because GIBS's newest listed Himawari time gave a blank picture on
2026-12-08; longer loops are links to NOAA STAR (GOES) and RAMMB SLIDER (Meteosat, Himawari). The means and maxima of
the forecast over a night or a transit are checked on series with analytic answers, and the summit rule on a case worked
by hand (`test/weather.test.mjs`). With `ESL_LIVE=1` all five satellites and Open-Meteo answered on 2026-12-08. The
forecasts have not been compared with what the sky did.

### Weather and climate

The cloud climate of each observatory (docs/guide/weather.md; `src/core/skyclimate.js`, `tools/weather/`) is ten
years (2016–2025) of hourly ERA5 (through Open-Meteo's archive) and CERES SYN1deg (NASA POWER), every night's mean cloud
over its dark hours (Sun below −12°), folded on the week and month of the year. All 97 sites have both records for all
ten years (970 + 970 site-years, and ERA5's mid and high layers for the 40 sites at or above 2000 m: 400). The arithmetic
is checked on synthetic records with known answers (`test/skyclimate.test.mjs`: a constant sky, a ramp, seasons, the night
across New Year, gaps, quartiles, a site at 60° N without nautical night in June, the summit rule).

The two records against each other, night by night (CERES − ERA5, 3,650 nights a site; `public/climate/index.json`):

| over 97 sites | min | quartile | median | quartile | max |
|---|---|---|---|---|---|
| Pearson r of the nightly cloud | 0.24 | 0.80 | 0.83 | 0.86 | 0.90 |
| mean difference (points of cloud) | −8.2 | 1.6 | 6.1 | 10.7 | 67.3 |
| r of the twelve monthly means | −0.60 | 0.90 | 0.96 | 0.98 | 1.00 |
| nights both call clear or both not | 20% | 75% | 85% | 87% | 92% |

Below 2000 m (57 sites) the median r is 0.83 and the median difference 2.5 points; at the 40 summits r is about the same
(0.83) but CERES is cloudier by 12.7 points at the median, as it must be: its 1° column counts the deck under the
summit, which the summit rule takes out of ERA5. The lowest agreements are all coastal or island summits under a marine
deck: Paranal (r 0.24, CERES 67 points cloudier), Cerro Armazones (0.24), Teide (0.41), La Palma (0.54); Maunakea's
nightly r is 0.81 but CERES is 28 points cloudier. There CERES is not a check on the summit and ERA5's mid and high
layers stand alone. Without the summit rule, ERA5's total gave Maunakea 31% clear nights and CERES 0%; with it,
Maunakea 61%, La Palma 71%, Paranal 80%, Kitt Peak 59% (57% from the total).

Clear nights (ERA5, mean cloud under 20%): Paranal and Armazones 80%, Las Campanas 73%, La Silla 72%, Kottamia 72%,
La Palma 71%, Cerro Tololo 69%; Palomar 52%, Table Mountain 65%; the cloudiest Kourovka 15%, Mount John 14%, Kavalur 13%,
Greenhill 11%, Kiso 9%. These have not been compared with the observatories' own logs of photometric nights, which
count seeing, humidity and wind closures as well and are not on one definition; that comparison is the one still to make.

Search's "T unc. now" is σ(T_N) = sqrt(σ_T0² + (N σ_P)²) for the transit nearest today (N rounded), the errors
the mean of + and −, P and T0 from one solution (`timingSigma` in `src/core/sources/index.js`; recomputed by hand
on 5,037 best-timed archive pairs in `test/sources.test.mjs`, worst difference 4e-16). The huge KOI values were
exoplanet.eu's: 117 of its epoch errors carry the Kepler offset (2454833 ± 0.0283 for ± 0.0283 d; KOI-5372 b went
from 3.5 × 10⁹ min to 630 min, which the archive's KOI table also gives). That offset is now taken off; 16 eu
epochs that are not JD and 25 period errors larger than the period are not used. Some KOIs stay large because
exoplanet.eu's period error is (KOI-6256 b: ± 0.509 d against the KOI table's ± 0.00016 d, so 230 d instead of
about 104 min). Search has an Ephemeris choice (NASA best-timed, archive default, exoplanet.eu); exoplanet.eu's
must pass the 1% period rule against the archive, and the 834 planets without a usable one show the best-timed
pair marked †. Planet radius and mass are Jupiter units in every catalogue (median NEA/eu ratio 1.0000 over 4,897
and 3,153 pairs) and shown in R⊕/M⊕ or R_J/M_J by the Planet units switch; about 11 eu radii look like Earth radii
entered as Jupiter ones (Kepler-289 e 3.20 against 0.262). The Plan page's Ephemeris menu still offers only the
two archive choices.

Caveats: choosing the ephemeris by its quoted errors favours papers with optimistic errors (of 4,312 planets
with both, 3,044 use a different reference than the archive's default, which predicts 4.3 times less precisely
at the median); altitudes ignore refraction; exoplanet.eu has 27
positions more than 0.25° from the archive's; many crawler seeds were
typed from memory and failed, so 46 observatories have no links. `astro.js` and `observability.js` overlap
(Sun, Moon, alt-az) and should be merged. Pinch on the globe and every phone layout were checked only headlessly.

### Methods and validation

The Methods page (`methods/`; Markdown copy `docs/METHODS.md`, built by `tools/build_methods_md.mjs` from
`src/methods/content.js`) has five tabs: the methods (21 techniques, each with its equations, parametrisation and
priors, numerical method and measured accuracy, limits and references), the validation below, a reproducibility
table for every example and comparison (including what is *not* reproduced), one bibliography of 98 entries
checked against Crossref, and how to cite (`CITATION.cff`, `docs/references.bib`).


`tools/validation/*.py` run batman, PyTransit, exoplanet-core, PyAstronomy, ellc, pylightcurve, EXOTIC,
pyaneti, radvel, emcee, dynesty and UltraNest (recipe in `validation/README.md`) and store their outputs in
`public/validation/`. The page recomputes this code's side in the browser, and `test/validation.test.mjs`
asserts the same tolerances (`validation/README.md` has the recipe). The reference is Kepler's equation in 30-digit arithmetic plus scipy quadrature of
the flux integral. The page reads in about nine minutes: a short version, where this code is weaker, where
another code is the outlier, four comparisons with one chart each, the project's other tests (stored by
`tools/validation/project_reference.mjs` in `public/validation/project.json`, including phase curves, exomoons
and N-body), how to reproduce it, and what is untested. Stored test output now records failures the run did not
flag (`SILENT`): the full stress suite passes 44 of 47 problems on its seed; the 20-D ρ = 0.999 Gaussian stops at
its budget (flagged), the 5-D banana's widths are 23% off (flagged), and the 8-D narrow peak is 0.80 high (2.2σ,
not flagged; over 32 seeds 0.085 ± 0.076). The page lists all three.

| Comparison | This code | Others |
| --- | --- | --- |
| Transit flux, 41 cases, worst error | 3.1e-11 | batman 1e-6 (Claret, by design; 7.6e-5 quadratic, see below), PyTransit 1e-5, pylightcurve and EXOTIC 1e-6, pyaneti 4e-6, ellc 5e-5 |
| Kepler's equation to e = 0.999 | 2.4e-15 rad | batman and pyaneti 1e-7 to 7e-6 at e = 0.93 |
| Contact durations to e = 0.93 | 1.3e-10 s | Winn (2010) closed form and PyTransit up to 54 s short |
| Radial velocity | 1.3e-14 K | radvel 4e-13, pyaneti 1e-6, EXOTIC 2e-4 as shipped |
| Posterior against dynesty | means 0.06σ, widths 5% | |
| Coverage of 68% intervals, 300 trials | 67 to 73% | expected 68 ± 2.7% |

Found in other codes (none reported upstream by this project): batman's quadratic kernel is wrong by up to
9e-3 when the planet's centre is exactly one planet radius from the star's centre; radvel's compiled Kepler
solver exits at e = 0.999; ellc's reference time is closest approach, not conjunction. Weaknesses here: the
flux kernel is good to 1e-10 over the wide grid (2.2e-12 on its own test grid); the quadratic law is 2 to 3
times slower than batman and PyTransit; the sampler's evidence for a funnel-shaped posterior is −0.045 ± 0.026
over 48 seeds since the ellipsoid check (−0.24 ± 0.05 before). Automatic exposure averaging now leaves at most 0.7 ppm (it was 18 ppm
for a hot Jupiter at 2 and 30 minute cadence). The 30-digit orbit gives 0.08337 d for HD 80606 b's eclipse
duration, as here; the published 0.0717 d is reproduced by no method tried.

## Calculations changed after the second audit (2026-11-16)

- Mid-eclipse and periastron epochs (third review, same day): each posterior draw used to take the eclipse nearest
  the transit, so when e cos ω straddled 0 some draws gave tmid − P/2 and others tmid + P/2, and the periastron
  flipped between tmid and tmid − P near ω = 90°. On HD 189733 b-like draws (e = 0.01, ω 70–110°) the eclipse
  midpoint read 1.4045 +0.0033 −2.2122 d. An eclipse more than 0.4 P from the transit is now taken after it, and
  both epochs are summarised about their circular mean with period P (`summarizeEpoch` in `src/core/derive.js`):
  1.4093 +0.0033 −0.0034 d against tmid + P/2 + (2P/π) e cos ω = 1.4093 (`test/audit.test.mjs`). HD 80606 b keeps
  its published eclipse before the transit. The system table no longer lists a periastron epoch for circular orbits,
  and flags TSM for planets of 10 R⊕ or more (outside Kempton et al.'s scale factors).
- Sampler: the wrapping ellipsoid is now tested against the likelihood during the run. A fifth of the region
  proposals come from the MLFriends balls alone (2/ndim above ten dimensions); a point accepted outside the
  ellipsoid enlarges it for the rest of the run. Before, the ellipsoid cut the wide end off funnel-shaped
  contours and the insertion-order test could not see it: ln Z −0.24 ± 0.05 (4-D funnel, 32 seeds) and
  −0.34 ± 0.07 (10-D); now −0.045 ± 0.026 (48 seeds, 33,000 calls instead of 164,000) and −0.06 ± 0.07. Region
  sampling costs up to 25% more calls elsewhere; every stored example was regenerated.
- Several planets with their own light: flux = product of the transits + sum of the planets' fluxes (the product
  counted the star twice; up to 8 ppm in the test case).
- Mid-eclipse times are delayed by the light-travel time when `phase.ltt` is set (49.9 s at 0.05 au, 169 s for
  HD 80606 b); off by default.
- BIC with a free jitter uses −2 ln L (χ² + Σ ln(1 + jitter²/σ²)) instead of χ², which rewarded inflated errors.
- Eccentricity can be sampled as √e cos ω, √e sin ω (Fit tab toggle). ω is summarised about its circular mean
  (175 ± 6°, not 172 +5 −346, for a posterior across ±180°).
- Derived quantities use 4,000 posterior draws and, when Kepler's law or RVs are on with M★ and R★ held, draws of
  M★ and R★ from their stated errors. New rows: orbit-averaged insolation, T_eq at periastron and apastron,
  eclipse delay, surface gravity (9.19 m/s² for HD 209458 b from P, K, a/R★, k, i alone; 9.28 ± 0.15 in Southworth
  et al. 2007), Hill radius, Roche limit, TSM and ESM (Kempton et al. 2018; ESM of GJ 1132 b 7.49 against 7.5;
  TSM needs a J magnitude, which the catalogue snapshot lacks).
- Reduced χ² uses N − k with the integrated-out normalisations counted. The comparison cites Trotta (2008) for
  its 2.5/5 scale.
- Constants are one documented set: IAU 2015 B3 nominal values, IAU 2012 au, CODATA 2018 G, equatorial radii.
- Light-curve times in JD_UTC/HJD_UTC/BJD_UTC are converted to BJD_TDB (before: read as BJD_TDB, up to 73 s off).
- The archive's best-timed ephemeris is ignored when its period is another planet's (61 planets).
- Checked and unchanged: K uses Mp/(M★ + Mp); the marginalised baseline, regressor and zero-point terms carry
  their prior widths; Kipping's q1, q2 mapping. Still open: the HD 80606 b eclipse duration (0.0835 d contacts
  1–4, 0.0682 d 2–3, 0.0759 d centre on the limb, none the published 0.0717 d). All in `test/audit.test.mjs`
  (19 checks). (The light-curve jitter and the Rossiter–McLaughlin model listed here as open have since been added:
  "Light-curve jitter and dilution" and "Rossiter–McLaughlin effect".)

## Calculations changed after the first audit (2026-11-15)

- Exposure averaging (`autoSupersample`): the number of sub-samples now scales with the transit depth as well
  as the exposure over the ingress time; residual 18 ppm → ≤ 0.7 ppm.
- An epoch with its own exposure time now gets its own sub-sampling in `specFromSession`; before, it was
  ignored unless the light curve also had an overall exposure.
- Stored posterior draws: resampled rows were coerced to numbers by `TypedArray.map`, so exported sessions and
  `runSession` held wrong draws; fixed, and the session test now checks the draws.
- The evidence test compared against a grid too coarse for its posterior (1639.835 against the true 1640.016);
  the reference grid is now restricted to the posterior box.
- `Mjup_Msun` is 9.5459426398e-4 (the IAU nominal GM ratio) in place of a constant with fewer digits.
- The plotted data no longer move with the sliders: a display normalisation is frozen until new data, a
  finished fit or "Re-centre data", so only the model and the residuals respond.
- A light curve handed over from the photometry page was overwritten by the default preset on arrival.
- `squareroot` in a session file is read as the `sqrt` law (the format document named a law that did not exist).

## Sample data

`src/data/hd80606_tess.js` is the TESS light curve of HD 80606 b from EXOTIC's
`examples/joint_rv_transit` (Pearson et al. 2022). The TESS aperture includes HD 80607, so the
fitted Rp/R* is diluted.
