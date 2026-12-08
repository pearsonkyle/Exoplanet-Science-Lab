# Earth analogues in reflected light: plan

Written 2026-12-07 after studying Barbosa et al. 2026 (RASTI 5, rzag084, "Towards the Habitable Worlds
Observatory: retrieval of reflection spectra from evolving Earth analogues using 1D CNNs") and its key references.
Nothing here is built. Items marked **check first** are things I could not confirm and that decide a design choice.

## What the paper is, and what it is not

It is a machine-learning paper. Every spectrum comes from NASA's Planetary Spectrum Generator (PSG); the authors
train a convolutional network on 109,945 of them. It contains no new radiative transfer. What we can take from it:

1. **A problem definition we cannot model today.** Reflected light, 0.2 to 2.0 µm, phase angles 40° to 140°,
   apparent albedo with a per-wavelength noise vector for LUVOIR-B and HabEx/SS (R = 7 / 140 / 70 or 40 in
   UV / VIS / NIR, 1000 h).
2. **Three Earth epochs as test atmospheres**: Archean (Arney et al. 2016), Proterozoic (Kawashima & Rugheimer
   2019), Modern (MERRA-2), each a 60-layer P-T template rescaled to a sampled surface (pressure multiplied,
   temperature shifted).
3. **A list of what its forward modelling leaves out**, in its own Limitations section: clouds and hazes in every
   epoch, vertical abundance structure (composition is flattened to the pressure-weighted column mean, which matters
   most for O3), any link between CO2 and surface temperature, K-dwarf hosts. Each is something a physical model
   can include and measure the cost of.
4. **Results to reproduce with a sampler instead of a network**: O3 is the best-recovered gas (Hartley-Huggins
   band, R² ≈ 0.98); O2 degrades at Proterozoic levels (R² ≈ 0.77); Modern CH4 is not recoverable (R² ≈ 0.33);
   surface temperature is poorly constrained; N2 only indirectly; attribution falls off beyond about 1.7 µm.
5. **A public data set** (Zenodo 10.5281/zenodo.21959726; code at github.com/SarahBarbosa/geexhp) of PSG spectra
   with their labels: a population-scale comparison with PSG that needs no PSG calls. **Check first** that it
   holds enough of each configuration (P-T template, phase angle, star, radius) to rerun a case.

## Where our model stands (inventory of 2026-12-07)

| Needed for an Earth analogue in reflected light | Today |
|---|---|
| Reflected-light solver with phase angle and surface | None. `geometricAlbedo` (`src/core/rtmodel.js`) is a display estimate: no phase angle, no surface, no asymmetry parameter; validation.md says it "was compared with nothing" |
| O2 (A band 0.76 µm), O3 (Hartley-Huggins, Chappuis), N2O | No opacity at all |
| O2-O2, O2-N2 collision-induced absorption, H2O continuum | Absent |
| Wavelengths 0.20 to 0.30 µm | Tables start at 0.300 µm |
| Resolution for R = 140 data | Tables are R = 200; our own rule (three model bins per data bin) needs R ≥ 420 |
| Temperature nodes near 200 to 300 K | 100, 300, 500 K only (every second ExoMolOP node) |
| Rayleigh scattering good to a few per cent | Static polarisabilities, no dispersion or King factor: 0.71 to 1.17 of petitRADTRANS |
| Surface (pressure, temperature, albedo) | None; emulated with `pBottom` |
| Water and ice cloud optics | None (condensation gives a cold trap, no opacity); Mie's g is computed and unused |
| Vertical abundance profiles | Per-layer arrays accepted, no parametrised shape, retrieval uses constants |
| Earth presets | None (WASP-39 b, WASP-121 b, Jupiter, Titan) |
| Coronagraph noise, HWO / LUVOIR / HabEx | None (Ariel and JWST only) |
| Retrieval of reflected light | Kinds are transit, eclipse, night |

What already fits: bulk gas `N2` with fixed O2, the `table` P-T profile, patchy cover (`cloudFraction`), the Mie
code with log-normal sizes, tholin constants for an Archean haze, N2-N2 CIA, the PHOENIX grid from 0.1 µm, nested
sampling.

## Lessons from the references that shape the design

- **Solver** (Hu 2019 / ExoReL; Robinson & Salvador 2023 / rfast; PSG). ExoReL: two-stream with delta-Eddington
  for the multiply scattered field, single scattering done exactly (Rayleigh, two-term Henyey-Greenstein),
  8 × 8 Gauss points over the lit disc. rfast: the same idea with Gauss-Chebyshev points, about 10% from
  high-fidelity models. PSG: DISORT with 2 to 4 stream pairs and disc sub-sampling (1, 3, 10 angle bins give
  under 5%, 1%, 0.1%). Kofman et al. 2024: 1D codes get the flux at quadrature wrong if anisotropic scattering is
  treated poorly, and full-phase and quadrature albedo differ by about a factor of 3.
- **Background gas** (Hall et al. 2023). N2 is inferred from the Rayleigh slope (total pressure), pressure
  broadening and the exclusion of absorbers. Retrieving mixing ratios with a preset fill gas biased their result;
  partial pressures with no fill gas did not. So Rayleigh accuracy and air broadening both matter, and the
  retrieval needs a partial-pressure option.
- **Ozone and the UV** (Damiano, Hu & Mennesson 2023; Young et al. 2024). O3 at 1e-7 to 1e-6 is retrieved from
  0.2 to 0.4 µm at R = 7; starting at 0.25 µm instead of 0.2 broadens the O3 and O2 posteriors. O2 at 0.1% of
  the present level is not detected. The grid has to reach 0.2 µm.
- **Long-wavelength cutoff** (Tokadjian, Hu & Damiano 2024). Cutoffs of 1.8, 1.7, 1.6 µm for an Archean
  atmosphere: at 1.7 CH4 is biased high and the solution flips to CO2-dominated; at 1.6 CO and N2 are degenerate.
  A sharp, reproducible test for a retrieval.
- **Clouds** (Kofman et al. 2024; Rugheimer & Kaltenegger 2018; rfast). Clouds raise the continuum and raise O2
  and O3 detectability (most H2O is below about 4 km, most O2 and O3 column above the cloud). Standard 1D recipe:
  60% cover, split 40% water at 1 km, 40% water at 6 km, 20% ice at 12 km, mixed with a clear column. At SNR 10
  rfast finds two solution families (Earth-like, or thin near-total cloud over a deep atmosphere).
- **Conventions.** ExoReL defines albedo by Fp/F★ = A(α) (Rp/a)², so A(0) is the geometric albedo. PSG's
  "apparent albedo" normalisation could not be confirmed and at least two conventions are in use. We state ours
  in the output and never compare without converting.
- **Licences.** PICASO, rfast, pydisort: GPL-3.0, to run as references, not to port. PythonicDISORT, petitRADTRANS,
  PyMieScatt: MIT. ExoReL: Apache-2.0. PSG's public API allows 100 calls a day without a key.

## Plan

Order follows the repo rule: core model and its test against an independent reference first, then the page.

### Phase 1. Opacity for an N2-O2 atmosphere, 0.2 to 2.5 µm

1. **Grid.** A second table set, "terrestrial": 0.20 to 2.5 µm at R = 1000 (ExoMolOP's native bins, not joined),
   all temperature nodes from 100 to 500 K, pressure 1e-5 to 10 bar. About 2500 bins × 12 g × 5 T × 10 P, roughly
   1.5 MB a gas, loaded only by worlds that ask for it. **Check first** whether the `.eslo` reader lets a table
   start at its own first wavelength, or whether the grid definition has to change.
2. **Lines**: O2, O3, N2O added; H2O, CO2, CH4, CO rebuilt on this grid. Fast path: petitRADTRANS / ExoMolOP
   k-tables (**check first** that O2, O3 and N2O exist there at these wavelengths). These are H2/He-broadened,
   wrong for air. Better path, same file format: build from HITRAN 2020 with air broadening (HAPI; **check its
   licence**). Recommendation: fast path first, quantify the difference in the O2 A band and the H2O bands at
   1 bar, then decide.
3. **UV and visible continua** as cross-section tables (the reader's `xsec` kind): O3 from Serdyuchenko et al.
   2014 (Hartley, Huggins, Chappuis, with temperature), O2 Herzberg continuum, CO2 UV; sources as PSG uses, via
   the MPI-Mainz atlas. Each goes into `tools/data/sources.json` with its licence.
4. **CIA** from HITRAN: O2-O2 (0.477, 0.577, 0.63, 1.06, 1.27 µm), O2-N2, CO2-CO2. H2O continuum (MT_CKD) later.
5. **Rayleigh** in `src/core/continuum.js`: refractive-index dispersion and King factors (Sneep & Ubachs 2005)
   for N2, O2, CO2, CH4, CO, Ar, H2O, replacing the static polarisabilities for those gases.

Tests: bin means against the source files (as `test/opacity.test.mjs` does now); Rayleigh against Sneep & Ubachs'
measured cross-sections and Bodhaine et al. 1999 for air; vertical optical depth of a US Standard 1976 column in
the A band, Chappuis and Hartley bands against a line-by-line run (PSG API or HAPI); the WASM kernel stays equal
to the JavaScript loop.

### Phase 2. Reflected-light solver (`src/core/reflection.js`)

1. **Column**: for one pair (μ0, μ) and azimuth, per g-point: Toon et al. 1989 two-stream with delta-Eddington
   and the direct beam as source, Lambert surface of albedo A_s below, then the source-function integral for the
   emerging intensity with single scattering added exactly (Rayleigh and Henyey-Greenstein phase functions, the
   asymmetry parameter from `mie.js`). Written from the papers.
2. **Disc**: Gauss-Chebyshev points (Horak & Little 1965) at phase angle α; M = 8 by default, fewer inside a
   retrieval, with the convergence in M reported.
3. **Output** through `forwardModel` as `want.reflection`: A(α, λ) with Fp/F★ = A (Rp/a)², the geometric albedo,
   and the contrast. `geometricAlbedo` and the 3D view's colour then use it, and the "compared with nothing" note
   goes.
4. **Surface object** `surface: { p, t, albedo }` (grey or a wavelength table), replacing the `pBottom` emulation;
   emission's lower boundary uses it with emissivity 1 − albedo.

Tests, in order of independence:

| Case | Reference value | Source |
|---|---|---|
| Lambert sphere, no atmosphere | A_g = 2/3 A_s; Φ(α) = [sin α + (π − α) cos α]/π | analytic |
| Semi-infinite conservative Rayleigh, scalar | 0.75 (vector 0.7975; we are scalar and say so) | Madhusudhan & Burrows 2012; Prather 1974 |
| Semi-infinite isotropic, ω = 1 | 0.690 | van de Hulst 1980 |
| ω = 0.99 isotropic; Henyey-Greenstein g = 0.8 | 0.53; 0.34 | Hu 2019 |
| Finite Rayleigh layers over a Lambert surface | Buenzli & Schmid 2009 grid (CDS; vector, so a few per cent apart) | published table |
| Multi-layer columns with our own optical depths, many (μ0, μ) | PythonicDISORT, 16 or more streams, in `.venv-rt` | code to code, same inputs |
| Modern Earth, clear and cloudy, α = 0° and 90° | PICASO and PSG, run not ported | end to end |

Two-stream will not match the analytic values exactly; the differences are the result to report. **Decision after
these numbers**: if the error at quadrature with clouds exceeds about 5%, write an N-stream discrete-ordinates
column (PythonicDISORT is MIT, so its formulation may be followed) and keep two-stream as the fast mode.

Not planned: polarisation, Raman scattering, refraction.

### Phase 3. The Earth itself

1. **Water and ice clouds**: optical constants (Hale & Querry 1973 or Segelstein 1981 for liquid, Warren &
   Brandt 2008 for ice) built like the tholin (`tools/opacity/build_optical.py`), through the existing Mie code.
   Several cloudy columns with weights instead of one, so the three-deck recipe above can be written down.
2. **Vertical profiles**: `vmr` entries may be `{ p: [...], x: [...] }`, plus two shapes for retrieval, an O3
   layer (peak pressure, width, column) and H2O following the existing cold trap with a relative humidity.
3. **Surfaces**: ocean, vegetation (red edge), snow, sand, basalt, granite from the USGS spectral library; area
   fractions as in Rugheimer & Kaltenegger 2018 (70% ocean, 2% coast, 28% land). Ocean glint (Cox-Munk) later.
4. **Presets** in `src/core/worlds.js`: Modern Earth (US Standard 1976 P-T; O2 0.21, CO2 3.55e-4, CH4 1.6e-6,
   O3 layer, N2O 3e-7), 0.8 Ga (O2 2.1e-2, CH4 4.15e-4, CO2 1e-2), 2.0 Ga (O2 2.1e-3, CH4 1.65e-3, CO2 1e-2),
   Archean with tholin haze (CO2 about 1e-2, CH4/CO2 about 0.2). Surface values are Rugheimer & Kaltenegger's
   Table 1; their vertical profiles are not published, so **ask the authors** or take the templates from the
   paper's repository if its licence allows.
5. **The paper's rescaling** (pressure multiplied, temperature shifted) as a helper, so its cases can be rerun.

Tests: Mie efficiencies of water droplets against PyMieScatt; Modern Earth's spectrum against PSG and against
observed disc-averaged Earth spectra (EPOXI, as rfast uses; DSCOVR/EPIC channels as Kofman et al. use).

A result that comes almost free: **what flattening costs**. The paper replaces each profile by its column mean
and says the effect is small at these resolutions without measuring it. Resolved against flattened O3 and H2O, at
R = 7 / 140 / 70, with and without cloud, is a short script once Phases 1 to 3 exist.

### Phase 4. Observing and retrieving

1. **Coronagraph noise** (`src/core/coronagraph.js`): planet photons, stellar leakage at the raw contrast, zodi
   and exozodi, dark, read, throughput, inner working angle, as in PSG's handbook (**check first**: the handbook's
   exact total-noise expression, which I could not read). Presets LUVOIR-A/B and HabEx from Checlair et al. 2021
   Table 1; an HWO preset (6 m and 8 m, 1e-10, 0.25 to 1.7 µm, R = 7 / 140 / 70) with inner working angle and
   throughput borrowed from LUVOIR-B and labelled as borrowed. Also the simple convention of the retrieval
   papers: constant error from an SNR at a reference wavelength.
   Tests: exposure times for the O2 A band against Kofman et al. 2024 and Kawashima & Rugheimer 2019 (470 h at
   0.01 PAL to 5.2 h at 1 PAL, their set-up); Hall et al.'s 560 h for SNR 20 at 1.6 µm on 8 m; PSG's noise for
   one identical configuration.
2. **Retrieval kind `reflection`** in `buildRetrieval` / `retrievalSetup`: surface pressure, surface albedo,
   radius, gravity, cloud top, thickness, optical depth and fraction, gases either as mixing ratios or as partial
   pressures with no fill gas (Hall et al.). Phase angle given, not fitted.
3. **Published results as tests**, each a script under `tools/examples/` with its numbers in validation.md:
   - Damiano et al. 2023: log O3 = −6.32 (+0.24, −0.26) at 1% PAL O2 with the UV band; wider without 0.20 to 0.25 µm.
   - Hall et al. 2023: log pN2 = 4.90 (+0.29, −0.43) Pa at SNR 20; N2 and CO inseparable below 1.1 µm.
   - Tokadjian et al. 2024: the three cutoffs.
   - The paper's own ranking: O3 best, Proterozoic O2 weak, Modern CH4 and surface temperature unconstrained.
4. **Against the paper's data set**: a few hundred of its PSG spectra per epoch rerun under its assumptions
   (no cloud, flat composition); residuals in apparent albedo by channel.
5. **Sensitivity spectra**: ∂A/∂ln X per gas at the instrument's resolution, the physical counterpart of the
   paper's integrated-gradient maps, as a plot on the Atmosphere page.

6. **Fitting-code extensions the references ask for** (all in `src/core/retrieval.js` and `priors.js`, sampler
   unchanged):
   - Centred-log-ratio priors on the gases (Damiano & Hu 2022), so no gas is favoured as the background, beside
     the partial-pressure option above.
   - Several phases of one planet fitted together (the paper fits one phase and names joint fits as not done):
     one atmosphere, one likelihood term per phase angle. This is what separates cloud and surface from gas.
   - Reflected light and thermal emission of the same planet fitted together; surface temperature, which
     reflected light alone cannot constrain, then has data.
   - A prior linking radius, mass and gravity (Chen & Kipping 2017) as an option that is off by default and
     reported when on: the paper shows its tight radius and pressure recovery came from such a link, not the data.
   - Model comparison by evidence for "gas present or absent" (O2, O3, CH4), which the nested sampler already
     gives, in place of a 3σ rule on the posterior width.

No neural network is planned: inference stays with the forward model and the nested sampler.

### Phase 4b. Physics of temperate worlds beyond reflection

The same opacities and surface serve the other two geometries, and temperate atmospheres need physics that hot
ones do not. In rough order of effect:

1. **Refraction in transmission** (`src/core/transmission.js`, which has none). For an Earth twin of a Sun-like
   star, bending keeps rays from probing below roughly 10 to 15 km, hiding the water-rich troposphere and the
   surface; the floor depends on the star and the orbit. Test: the analytic critical altitude of Bétrémieux &
   Kaltenegger 2014 and Robinson et al. 2017 (the latter is in the paper's reference list).
2. **A surface in emission and a climate that reflects.** The `consistent` profile absorbs all starlight
   (climate.js: "no reflection"). With the solver of Phase 2 it can take its Bond albedo from the model itself,
   and the surface becomes the lower boundary. Test: Earth's equilibrium and surface temperatures (255 and 288 K)
   and the paper's one-layer formula T_surf = [2/(2 − ε)]^(1/4) T_eq as the grey limit.
3. **Moist adiabat** in the convective adjustment (today a dry `nablaAd = 2/7`), with H2O as the condensable:
   sets the tropospheric lapse rate and the cold trap together. Test: the pseudo-adiabat of the US Standard
   atmosphere (6.5 K/km mean) and Kasting 1988's profiles.
4. **Water continuum and CO2-CO2 CIA** in the thermal infrared (8 to 12 µm window, 15 µm band wings): they set a
   temperate planet's outgoing radiation. Test: outgoing longwave radiation of a clear US Standard column
   against a published line-by-line value, and the runaway limit near 280 to 290 W/m² (Goldblatt et al. 2013)
   as a stretch test.
5. **Collisional pairs as pressure gauges in transmission and emission**: N2-N2 at 4.15 µm (Schwieterman et al.
   2015, in the paper's references; we have the table) and O2-O2 at 1.06, 1.27 and 6.4 µm. Shown as their own
   lines in the contribution plot.
6. **Scattering in emission** for cloudy temperate planets (already on the roadmap); the two-stream column of
   Phase 2 with a thermal source is most of it.
7. **Climate-linked sampling for population studies**: CO2 tied to instellation by the carbonate-silicate
   feedback (Lehmer et al. 2020), which the paper names as missing from its own sample. A prior, not a model.

### Phase 5. Reaching the rest of the lab

`runAtmosphere` (returns albedo and contrast), `tablesNeeded`, MCP `atmosphere_spectrum` and
`atmosphere_retrieve`, Python `esl.atmosphere` and `esl.retrieve_atmosphere` (then `npm run build:python`), the
Atmosphere and Retrieval pages through `plotFor`, the bundle CSV, validation.md "Atmosphere" and Methods
(`project_reference.mjs`), and the CLAUDE.md rule, which becomes: scattering enters transmission and reflection,
never emission.

Optional, for the Plan and Search pages: the paper's screening formulas (Kopparapu et al. 2014 habitable-zone
limits, the cosmic shoreline of Zahnle & Catling 2017, the surface-pressure scaling of McIntyre et al. 2023).

## Order and size

| Step | Depends on | Rough size |
|---|---|---|
| 2.1 to 2.3 solver with grey test atmospheres and analytic tests | nothing | small; can start now |
| 1.5 Rayleigh | nothing | small |
| 1.1 to 1.4 terrestrial tables | grid decision | medium; the largest unknown is the UV grid and the broadening |
| 2.4, 3.1 to 3.5 surface, clouds, profiles, presets | 1, 2 | medium |
| PICASO / PSG / observed-Earth comparisons | 1 to 3 | medium; needs a `.venv-refl` |
| 4.1 noise | stellar grid only | small |
| 4.2 to 4.5 retrieval and published tests | all above | large; each reproduction is hours of sampling |
| 4.6 priors, joint phases, joint reflection and emission | 4.2 | medium |
| 4b.1 refraction | nothing | small; can start now |
| 4b.2 to 4b.4 surface in emission, reflecting climate, moist adiabat, continua | 1, 2 | medium to large |
| 5 pages, MCP, Python, docs | 2 to 4 | medium |

## Open decisions

1. Line opacities: ExoMolOP k-tables first (fast, wrong broadening) or HITRAN with air broadening from the start.
2. Solver: two-stream plus exact single scattering (recommended start) or discrete ordinates at once.
3. Whether Phase 4 (noise and retrieval) belongs to this work or follows as its own.

## Not verified while writing this

The PSG handbook and Villanueva et al. 2018 could not be read (PSG's default stream count, default surface
albedo, apparent-albedo definition, noise expression); Arney et al. 2016's full text (exact mixing ratios of the
CH4/CO2 = 0.21 case); whether ExoMolOP holds O2, O3, N2O in the visible; HAPI's licence; the contents of the
paper's Zenodo record; whether Buenzli & Schmid's grid has scalar values. The reference values in Phase 4b (the refraction floor, the runaway limit, the works named
for them) are from memory, not looked up. The paper cites Hall et al. 2023 as
AJ 166, 237; the article is AJ 166, 254.
