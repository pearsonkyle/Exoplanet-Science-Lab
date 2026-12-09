# A companion from transit timing: the look-up table, then the N-body fit

A planet whose transits arrive early and late is being pulled by something. An N-body fit can say what, but it is
slow, and its likelihood has a narrow minimum beside every resonance: started in the wrong place it does not find
the right one. This page describes the fast first step that tells the fit where to start, and the path from
there to masses.

| Step | What it does | Cost | Where |
|---|---|---|---|
| 1. Two-term fit | O−C reduced to a line plus two sinusoids | milliseconds | `twoTermFit` |
| 2. Table look-up | the outer companions that give that amplitude and period | milliseconds | `ttvPrior`, `ttvEstimate` |
| 3. N-body search | those companions simulated against the times themselves | seconds | `companion_search` |
| 4. N-body fit | masses and orbits with uncertainties, by nested sampling, or by importance sampling around the search's solution | minutes to hours; seconds to minutes | the analyzer's N-body model |

Steps 1 and 2 are `src/core/ttvtable.js`; steps 3 and 4 are `src/core/nbody.js` and `buildProblem`.

## The table

`public/nbody/ttv_table.eslt` (3.3 MB, fetched when first used and kept offline) holds 219,504 three-body integrations: a star, the transiting planet,
and one outer companion.

| Axis | Values |
|---|---|
| Period ratio (companion / planet) | 1.2 to 2.5 in steps of 0.002, then to 4.2 in steps of 0.004 (1,076 values) |
| Companion mass / stellar mass | 5 × 10⁻⁷ to 7.2 × 10⁻³, 51 values (a factor 1.21 apart) |
| Planet mass / stellar mass | 3 × 10⁻⁶, 3 × 10⁻⁵, 3 × 10⁻⁴, 3 × 10⁻³ |

Masses are fractions of the star's and times are in units of the planet's period, so one table serves every star
and every period: Newtonian gravity has no other scale. The mass range was chosen from the 4,061 transiting planets
with periods under 30 d in the NASA Exoplanet Archive snapshot (2nd to 98th percentile of host mass: 0.29 to
1.52 M☉): it runs from 0.25 M⊕ around the heaviest of those stars to 1.5 M_Jup around the lightest.

Each cell is integrated for 400 orbits of the transiting planet (Wisdom-Holman, 20 steps per orbit; orbits circular,
coplanar and edge-on; the companion starts a quarter of its orbit after the planet's first transit). The planet's
transit times are reduced as in step 1 and the cell keeps: half the peak-to-peak of O−C, its rms, the period and
amplitude of the two terms, and the fraction of the variance they explain. A pair that has a close encounter or
loses transits is marked as not staying and holds no numbers.

The file stores each number as a 16-bit integer of 2000 log₁₀(value), a step of 0.12%: far finer than the
interpolation between cells. Rebuild it with `node tools/nbody/build_ttv_table.mjs --threads 8` (75 min on 8 threads of a laptop that was also running survey batches).

## Eccentric companions: the second table

An eccentric companion gives the same variations with less mass, or from further out: WASP-148 c at a period ratio
of 3.92 moves its neighbour by ±0.5 min on a circular orbit and by ±66 min at e = 0.36. `public/nbody/ttv_table_ecc.eslt`
(12.6 MB, 839,280 cells: five eccentricities at four orientations of the companion's orbit) adds those axes on a coarser grid, as a separate file fetched only when asked for ("Allow an eccentric companion",
`eccentric: true`).

| Axis | Values |
|---|---|
| Companion's eccentricity | 0 (the circular table, thinned), 0.1, 0.2, 0.3, 0.4 |
| Period ratio | 1.2 to 2.5 in steps of 0.004, then to 4.196 in steps of 0.008 (538 values) |
| Companion mass / stellar mass | 5 × 10⁻⁷ to 7.2 × 10⁻³, 26 values (a factor 1.47 apart) |
| Planet mass / stellar mass | 3 × 10⁻⁵, 3 × 10⁻⁴, 3 × 10⁻³ |

The companion's periastron points at the observer (ω = 90°) in every cell; the transiting planet starts on a
circular orbit. Fewer pairs stay as the eccentricity grows: of 41,964 cells per layer, 37,978 hold a result at
e = 0, 36,011 at 0.1, 32,457 at 0.2, 26,157 at 0.3 and 18,432 at 0.4. `ttvPrior` on this table returns the matching groups of every eccentricity, each tagged with it;
`ttvSearchGrid` gives the search its grid and the eccentricity to hold. Build: `node tools/nbody/build_ttv_table.mjs
--ecc 0.1 ...` per layer, then `--stack` (the header of the script has the lines).

### The orientation is not a shift

The amplitude also depends on where the companion's periastron points, and the table holds one direction. We tested
whether another direction could be had from the stored cell by shifting it along the epochs, or by refitting only
the phases of its two terms. It cannot: the residual of the shifted curve is 20 to 130% of the signal, of the
phase-refitted one 9 to 100%, and the strongest period itself changes in about a third of the cases. The cells are
started from osculating elements with the transiting planet circular at the epoch, so two orientations are not
the same system seen at different times.

What a table of one orientation has to do instead is match more loosely: within a factor 3 in amplitude (2 for
circular cells, and 2 again now that the shipped table holds four orientations, below). Over 50 companions at seven other orientations each, the amplitude stayed within a factor 2 of
the tabulated one in 78% of cases and within a factor 3 in 89% (95% at e = 0.1, 76% at e = 0.4); the rest are
mostly cells beside a resonance, where the amplitude changed by up to a factor 50. The N-body search that follows
holds the eccentricity of the group and frees the orientation only in the fit: a companion whose orientation puts
it outside the factor 3 is missed by the table, and the search of the circular groups is still the fallback.

### The orientation as an axis

The table format takes a second axis, `axes.omegaOut` (degrees; 90° is periastron toward the observer), outside the
eccentricity: one build per layer (`--ecc 0.2 --omega 270`), joined by `--stack`. With it `ttvPrior` tags every
group with its eccentricity and orientation and matches within a factor 2 again, `ttvFromTable` takes `omega` (and
returns the range over the orientations), and the search grid carries both. How finely to sample it was measured on
40 companions at eight orientations: with four orientations (0°, 90°, 180°, 270°) a case half-way between two of
them is within a factor 2 of the nearer one 93% of the time (100% at e = 0.1, 81% at e = 0.4). The amplitude is not
smooth in between, though: the mean of the two neighbours is within a factor 2 in 88%, and the strongest period
changes across a 45° step in 29%. Between orientations the table is a guide, not a value.

**State on 2026-12-08:** the shipped file holds ω = 0°, 90°, 180° and 270° at each of e = 0.1 to 0.4 (sixteen
layers of 41,964 cells and the circular layer, about an hour of processor time each). Pairs that stay, from
e = 0.1 to 0.4: 37,343, 32,851, 26,120, 18,402 at 0°; 36,011, 32,457, 26,157, 18,432 at 90°; 36,006, 32,253,
26,457, 19,461 at 180°; 36,724, 32,357, 26,169, 17,773 at 270°.

### Is the orientation needed for a full solution? What the search shows

`node tools/examples/ttv_companions.mjs` takes six planets whose companion is known, looks their timing up, and runs
the N-body search on a circular group and on the eccentric group nearest the known companion with its periastron
held at 0°, 90°, 180° and 270° in turn (the same grid each time). Period (d), mass (M_Jup) and χ² of the best
solution; "none" is the χ² of a straight line:

| Planet (times) | Known companion | Circular | ω = 0° | ω = 90° | ω = 180° | ω = 270° | None |
|---|---|---|---|---|---|---|---|
| WASP-148 b (12) | c: 34.52 d, 0.39 | 11.57, 0.0075, χ² 10.0 | 34.81, 0.26, 6.0 | 34.46, 0.39, 7.5 | 34.83, 0.21, 6.5 | 34.18, 0.97, 20.6 | 420 |
| TOI-2202 b (18) | c: 24.67 d, 0.37 | 24.60, 0.46, 51.5 | 24.67, 0.21, 34.5 | 24.64, 0.27, 42.6 | 24.62, 0.14, 37.3 | 24.67, 0.13, 26.4 | 317 |
| TOI-216.02 (12) | .01: 34.53 d, 0.56 | 37.17, 0.35, 0.69 | 35.32, 0.11, 0.61 | 34.71, 0.46, 0.27 | 35.20, 0.74, 0.49 | 35.52, 0.085, 0.49 | 10.4 |
| TOI-270 c (31) | d: 11.38 d, 0.013 | 6.75, 0.00036, 45.7 | 11.29, 0.00017, 23.1 | 11.28, 0.00045, 21.5 | 11.29, 0.00017, 22.8 | 11.28, 0.00051, 21.6 | 789 |
| HD 191939 c (20) | d: 38.35 d, 0.0088; e: 101.1 d, 0.35 | 58.25, 0.019, 28.2 | 99.11, 0.0093, 27.8 | 99.09, 0.0091, 30.4 | 99.09, 0.0095, 27.9 | 99.10, 0.0097, 30.0 | 247 |
| TOI-1266 b (19) | c: 18.80 d; d: 32.51 d | 21.67, 0.0035, 6.0 | 30.97, 0.0013, 4.9 | 31.44, 0.0003, 6.0 | 31.77, 0.0014, 6.2 | 31.26, 0.0002, 6.1 | 87 |

The eccentricity held is the group's: 0.3 for WASP-148 and HD 191939, 0.1 for TOI-2202, TOI-216 and TOI-270, 0.4
for TOI-1266 (catalogue: 0.18, 0.03, 0.06, 0.005, 0.007 and 0.07 to 0.09).

What it shows:

- In the first five systems every eccentric solution lands within 3% of a known companion's period, where the
  circular search does so only for TOI-2202. The mass is another matter: within a factor 4 for WASP-148, TOI-2202
  and TOI-216, and 25 to 80 times too small for TOI-270 d and HD 191939 e, where the eccentricity held (0.1 and
  0.3) is far above the true one and does the work the mass should.
- The orientation changes the answer: the period by up to 2% and the mass by up to a factor 9 (TOI-216: 0.085 to
  0.74 M_Jup; WASP-148: 0.21 to 0.97).
- The times alone rarely choose between orientations: χ² differs by less than 10 in most rows, with 12 to 31
  times, and the lowest χ² is not the orientation nearest the truth (WASP-148: 34.46 d and 0.39 M_Jup at 90° with
  χ² 7.5, against 6.0 at 0°). TOI-1266's O−C term is longer than the data span and every solution fits.
- The eccentric group was picked knowing where the companion is. A blind analysis has to try every large group.

And one thing no orientation axis covers. WASP-148 c simulated directly on its catalogued orbit (e = 0.18) moves b
by ±4.0 to ±9.5 min depending on its orientation (±9.0 at the catalogued 26°). With b's own catalogued eccentricity
(0.21) it is ±29.9 min; ±20 min is measured. The transiting planet is circular in every cell of the table, and its
eccentricity matters as much as the companion's orientation.

So: the orientation is worth searching over (the Dynamics block's **Search at four orientations** runs the grid at
the four and lists them), and it is not worth reading off the table. A full orbital solution of the companion needs
the N-body fit with the eccentricity and ω of both planets free, and radial velocities where there are any.

## An inner companion: the third table

The two tables above time the inner planet of a pair. When the planet whose transits are measured is the outer one
and the perturber is inside it (a hot Jupiter with a small planet at half its period), the look-up is
`public/nbody/ttv_table_inner.eslt` (2.6 MB, 174,828 integrations; its header says `companion: "inner"`).

| Axis | Values |
|---|---|
| Period ratio (companion / transiting planet) | 0.238 to 0.44 in steps of 0.001, to 0.70 in steps of 0.0005, to 0.834 in steps of 0.001 (857 values) |
| Companion mass / stellar mass (`qOut`) | 5 × 10⁻⁷ to 7.2 × 10⁻³, 51 values, as in the outer table |
| Transiting planet's mass / stellar mass (`qIn`) | 3 × 10⁻⁶, 3 × 10⁻⁵, 3 × 10⁻⁴, 3 × 10⁻³ |

The range is the outer table's 1.2 to 4.2 inverted. The step of 0.0005 at 1:2 is the outer table's 0.002 at 2:1, and
it runs on through 3:5 and 2:3. The axes keep their names by role: `ratio` is always companion over transiting planet
(below 1 here), `qOut` the companion, `qIn` the planet that is timed. Times are in units of the transiting planet's
period and the terms' periods in its transits, so the table again serves every star. Each cell is 400 orbits of the
transiting planet (401 transits), with a step of a 20th of the companion's period; orbits circular, coplanar,
edge-on, the companion at its own conjunction a quarter of its orbit after the planet's first transit. 150,724 cells
hold a result; in 24,104 the pair does not stay (12,715 of them in the layer of the heaviest transiting planet).
Build: `node tools/nbody/build_ttv_table.mjs --inner --threads 8` (19 min on 8 threads; 40 to 60 ms a cell).

Every reader takes either table and tags what comes from this one with `inner: true`: `ttvPrior` and `ttvEstimate`
(groups with ratios below 1 and periods shorter than the planet's; `ttvEstimate(outerTable, obs, { inner: innerTable })`
returns both look-ups, the inner one as `prior_inner`), `ttvFromTable` (`mOut` and `perOut`, or `mCompanion` and
`perCompanion`, are the companion's), `ttvModeCurve` and `ttvSearchGrid` (ratios below 1).

What was checked (`node test/ttvtable.test.mjs`):

| Check | Result |
|---|---|
| Cells 2 to 6% from 1:2 and 2:3 against the outer planet's amplitude of Lithwick, Xie & Wu 2012 (`lithwickOuter`) | −0.7 to +11% at 1:2 (ratios 0.48 to 0.53), −12% and −2% inside 2:3 (0.647, 0.655); the super-period equal to 3 figures |
| The same beyond 2:3, toward 3:4 | the simulation is 8, 12 and 18% above the formula at 0.672, 0.68 and 0.687, the same at a tenth of the mass: the outer planet's chopping at twice the synodic frequency falls on the super-period when sampled at its transits, and the formula holds the resonant term only. Not asserted |
| Twice the companion mass, away from resonance | 2.001 times the amplitude |
| A 0.47 M☉ star and a 7.3 d planet with a companion at ratio 0.58, in days and Jupiter masses | 2.160 min against the cell's 2.160 min |
| The shipped table read between its cells against `nbody()`, five systems | within 1% for four, 11% at ratio 0.571 (beside 4:7) |
| Simulated times of the outer planet, another starting phase, a third of the transits missing | the true companion (ratio 0.521, 12 M⊕) is inside a matching group (0.516 to 0.527, 4.7 to 26 M⊕); 905 of 43,707 cells match, in 8 ms |
| A group's curve over 18 noisy transits in three seasons | scatter 0.65 min about the curve against 2.14 min about a line |

**TOI-1408.** The hot Jupiter b (4.4247 d, 1.87 M_Jup, a 1.31 M☉ star) shows ±7 min every 138.6 d; the known inner
planet c is at 2.17 to 2.22 d (ratio 0.49 to 0.50) with 7.6 M⊕ and e ≈ 0.135. Looked up in the inner table (the layer
of 3 × 10⁻³; b is 1.36 × 10⁻³), 866 cells match in 20 groups. The second largest is at 1:2: period ratio 0.498 to
0.5085 (2.204 to 2.250 d), 3.9 to 26 M⊕, 162 cells, which holds c's mass and the upper end of its period. The largest
is another place to start: ratio 0.6145 to 0.653 (between 3:5 and 2:3), 8 to 83 M⊕. The other way round the circular
table is weaker: for c as catalogued it gives ±2.0, ±3.2 and ±4.8 min at 2.17, 2.195 and 2.22 d, where `nbody()` with
b's own mass gives ±2.3, ±5.4 and ±10.9 min on circular orbits and anything from ±3 to ±34 min at e = 0.135,
depending on where c's periastron points. Beside 1:2 the amplitude changes by a factor 2 over 0.005 in period ratio
and with the transiting planet's mass between the layers; the eccentricity changes it as much again. The group is
where to start the N-body fit of c, not its mass.

Limits of this table: one inner companion, circular and coplanar, one starting phase; the transiting planet circular;
no eccentric layers. The period ratio on the axis is that of the starting orbits: beside 1:2 with a heavy transiting
planet the mean ratio measured from transits is up to 0.009 lower. `ttvFromTable` takes the nearest of the four
layers in the transiting planet's mass, which near a resonance costs up to a factor 2 (above). In 2.6% of the cells
the fit's first term has a period beyond twice the integration: it is the curvature of something slower, and
`ttvFromTable` leaves such a term out for this table (the cell's amplitude still holds it).

## Step 1: two terms

Near a resonance the O−C of the inner planet is close to a sinusoid at the super-period (Lithwick, Xie & Wu 2012);
away from one, a faster "chopping" term at the synodic period is as large. Two sinusoids hold most of it.
`twoTermFit(epochs, times, errs)`:

1. fits and removes a straight line (the ephemeris);
2. takes the highest peak of a Lomb-Scargle periodogram of the residuals (periods from 2 transits to twice the span);
3. fits a sinusoid there together with the line, and takes the highest peak of what is left;
4. fits both sinusoids and the line together by linear least squares.

It returns the ephemeris, the two terms (period in transits, amplitude, phase), the rms before and after, and
`model(epoch)`: a timing model that costs nothing to evaluate.

## Step 2: which companions

`ttvPrior` marks every cell whose amplitude is within a factor 2 of the measured one and one of whose two periods
is within a factor 1.3 of the strongest measured period (both factors are options), in the table layer nearest the
planet's own mass. Either period may match because the two terms have nearly equal amplitudes in places and
change order from cell to cell. Neighbouring marked cells are joined into groups; each group gives a range of
period ratio and of companion mass. `ttvEstimate` does steps 1 and 2 from a list of times, and `ttvSearchGrid`
turns the largest groups into the mass and period grid for step 3.

`ttvFromTable` goes the other way: for a given companion it returns the amplitude and the two periods of the
planet's O−C.

`ttvModeCurve` draws a group over the measured times: the companion at the middle of the group (its period ratios'
mean, the geometric mean of its masses), the two terms `ttvFromTable` gives for it, and their two phases fitted to the
measured O−C on a 5° grid together with a line. The phases have to be fitted because the table does not hold where the
companion is on its orbit. The survey page's O−C figure shows these curves (the rows of the table of groups choose
which), with the scatter of the times about each. It is a drawing of what the table says, not a fit: amplitudes and
periods are not adjusted. Checked against `nbody()` at period ratio 1.9 (a 30 M⊕ companion started 0.61 of its orbit
after the planet's transit, 18 transits in three seasons with 0.5 min noise): the scatter about the curve is 0.59 min
against 3.11 min about a line, the amplitude ±6.6 min against ±6.2 simulated, and a group at ratio 1.7 leaves 3.4 min.
At 3:2 and 2:1 themselves a cell's terms differ from a direct simulation (at 1.53: ±27 min every 716 transits in the
table against ±17 min every 24 simulated at another starting phase), so a curve drawn there is only indicative.

## Steps 3 and 4: the N-body solver

The table is a map of circular, coplanar pairs at one starting phase. It bounds the problem; it does not solve it.
The search (`companion_search`, the Dynamics block's "Search these ranges") integrates each proposed companion at
eight starting phases and scores it against the measured times; the best cells are polished. "Add it as a planet
and fit" then frees the companion's mass, period and phase (and eccentricities, if asked) under the sampler.

### Fewer likelihood calls: importance sampling from the search's solution

Each likelihood call of an N-body fit is an integration, and nested sampling spends most of its calls shrinking
from the prior to the peak. When the search has already found the peak, that part can be skipped. The Sampler
block's method **Importance** (`set_sampler {"method": "importance"}`, `fit.sampler.method` in a session) starts a
Student-t proposal at the current values and adapts it to the posterior over a few rounds (population Monte Carlo,
Cappé et al. 2008), in the same unit cube and with the same priors and likelihood as the nested sampler
(`src/core/adaptis.js`). The last batch is drawn from the fixed proposal, so its weights give the posterior and
ln Z without bias.

It reports whether to believe it: the effective sample must be at least a quarter of the draws, no draw may carry
more than 5% of the weight, and the Pareto shape of the largest weights must be below 0.7 (Vehtari et al. 2024).
A result that fails is marked "not converged: the proposal does not cover the posterior", and the nested sampler
is the answer.

| Fit | Nested sampling | Importance sampling | Agreement |
|---|---|---|---|
| Two planets near 2:1, simulated times, 4 free (example `ttvpair`) | 17,777 calls | 1,895 calls | medians within 0.09σ, widths within 4%, ln Z 551.98 ± 0.01 against 551.81 ± 0.19 |
| TOI-2202 b, 18 TESS times, the companion from the search, 3 free (in the page) | 12,134 calls | 1,819 calls | mass 0.0732 ± 0.0054 against 0.0733 ± 0.0054 M_Jup, period equal to 0.06σ, ln Z 54.67 ± 0.01 against 54.53 ± 0.14 |
| Kepler-88, 8 free, a curved posterior (example `kepler88`) | 943,766 calls | 4,649 calls, **refused** | reported not converged (effective sample 101 of 1,200, shape 0.71): medians within 0.4σ but widths 0.57 to 0.9 of the nested ones |

Two limits. It describes the peak it starts on: another solution elsewhere in the prior (another resonance, an
alias) is not in the result, where the nested sampler would weigh both. And a strongly curved or many-armed
posterior defeats a proposal made of a few ellipsoids, as Kepler-88 shows; the coverage test is what catches it.

Stochastic variational inference was considered for the same purpose and not built: its efficient forms need gradients of the
N-body likelihood, which the integrator does not provide, and a variational family that is too narrow gives error
bars that are too small with no evidence to check them by. Importance weights correct the proposal's shape and
say when they cannot.

## Run it

**On the site.** Analyze → Timing → load times (your own, "Published times", or the survey's) → Dynamics →
**Quick estimate**, then **Search these ranges** (or **Allow an eccentric companion** and **Search at four
orientations**), then **Add it as a planet and fit**. The example
"A hidden companion from timing: table, search, fit" does this on real data. A survey system page shows the
estimate for every planet with flagged timing.

**Assistant.** *"What could cause the timing variations?"* runs `timing_periodogram`, `companion_estimate`,
`companion_search` with the estimate's `search_options`, then `add_companion` and `run_fit`.

**MCP.**

```json
{"tool": "ttv_companion_estimate", "arguments": {"name": "TOI-2202 b"}}
```

or with your own times: `{"per": 11.91, "mstar": 0.82, "times": [{"bjd_tdb": ..., "err_days": ...}, ...]}`.
In a session: `companion_estimate`, then `companion_search {"options": <search_options>}`.

**Python.**

```python
import esl
t, err, _ = esl.find_transit_times("TOI-2202 b").pick()
e = esl.ttv_companion_estimate(t, err, per=11.9127, mstar=0.82, planet_mass_mjup=0.98)
print(e.table())            # the terms and the matching companions
e.prior["mass_mjup"], e.prior["period_days"]     # bounds for a fit
```

## Checks

`node test/ttvtable.test.mjs` (about 80 s) and `node test/adaptis.test.mjs` (26 s); the numbers are in [Validation](validation#a-companion-from-timing-the-look-up-table).

| Check | Result |
|---|---|
| Two sinusoids on a line, with a gap and noise | periods within 0.5%, amplitudes within 6% |
| Cells 3 to 6% from the 2:1 and 3:2 resonances against Lithwick, Xie & Wu 2012 | amplitude −0.4% and +8.9%; super-period equal to 3 figures |
| Twice the companion mass, away from resonance | 2.001 times the amplitude |
| A 0.47 M☉ star and a 3.3 d planet integrated in days and Jupiter masses | 2.071 min against the cell's 2.071 min |
| The shipped table read between its cells, four systems | within 0.5% of a direct simulation |
| Simulated times, another starting phase, a third of the transits missing | the true companion is inside a matching group; 521 of 219,504 cells match, in 22 ms |

On real systems, with the survey's TESS times:

| Planet | Measured O−C | Largest matching group | What is known |
|---|---|---|---|
| TOI-2202 b | ±35 min every 178 d; scatter 21.3 → 2.8 min with two terms | period ratio 2.12 to 2.20, 0.29 to 1.1 M_Jup | c at ratio 2.07, 0.37 M_Jup (Trifonov et al. 2021). The N-body search inside the group gives 25.57 d and 0.84 M_Jup (Δχ² 279): the right resonance, a mass too high for a circular orbit |
| TOI-216.02 | flagged | ratio 2.07 to 2.12, 0.19 to 0.86 M_Jup | TOI-216.01 at ratio 2.02, 0.56 M_Jup (Dawson et al. 2021) |
| WASP-148 b | ±20 min | none that holds c | c at ratio 3.92 gives ±0.5 min on a circular orbit and ±30 min on the catalogue's eccentric ones: the table cannot find it, and the search then returns a 1.3 M⊕ companion at 3:2 that fits the times (χ² 66.5 against 1692) and is wrong |

WASP-148 shows what the circular table cannot do: where the perturber's eccentricity makes the signal, its groups
mislead. With the eccentric table:

| Planet | Eccentric groups | Against what is known |
|---|---|---|
| WASP-148 b | e = 0.2: ratio 3.91 to 3.94, 0.16 to 1.55 M_Jup; e = 0.3: ratio 3.91 to 3.95, 0.05 to 0.49 M_Jup | both hold c (ratio 3.92, 0.39 M_Jup, e 0.36); no circular group does. Read at e = 0.36 the table gives ±64 min (±66 simulated directly) against ±20 measured: c's own orientation is another |
| TOI-2202 b | largest: e = 0.1, ratio 2.12 to 2.20, 0.064 to 0.64 M_Jup | the search with e = 0.1 held: 24.61 d, 0.20 M_Jup, χ² 32.1 for 18 times (317 without). Published c: 24.67 d, 0.37 M_Jup. The circular search gave 25.57 d and 0.84 M_Jup |

The TOI-2202 search was run by hand in the page, once. The velocities (`system_dynamics`) remain what settles
such a case.

## Limits

- One companion, coplanar, at one starting phase: outside the transiting planet, circular in the main table and at
  four orientations and four eccentricities in the second; inside it, circular only, in the third. An eccentric
  transiting planet, an eccentric inner companion, period ratios above 4.2 or below 0.238 and systems with two
  perturbers are not in any table.
- TESS seasons are years apart. With a few transits per season the periodogram can land on an alias, and the
  matching groups then point at the wrong resonance: look at the second term and at every group.
- No matching cell does not rule a companion out, and matching cells do not show that one exists. A flagged O−C can
  also come from spots, a blended binary or underestimated errors.
- The ranges are bounds for a fit. They are never reported as a mass.
