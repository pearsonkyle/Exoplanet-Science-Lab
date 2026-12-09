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
| 4. N-body fit | masses and orbits with uncertainties, by nested sampling | minutes to hours | the analyzer's N-body model |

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

## Steps 3 and 4: the N-body solver

The table is a map of circular, coplanar pairs at one starting phase. It bounds the problem; it does not solve it.
The search (`companion_search`, the Dynamics block's "Search these ranges") integrates each proposed companion at
eight starting phases and scores it against the measured times; the best cells are polished. "Add it as a planet
and fit" then frees the companion's mass, period and phase (and eccentricities, if asked) under the sampler.

## Run it

**On the site.** Analyze → Timing → load times (your own, "Published times", or the survey's) → Dynamics →
**Quick estimate**, then **Search these ranges**, then **Add it as a planet and fit**. The example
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

`node test/ttvtable.test.mjs` (11 s); the numbers are in [Validation](validation#a-companion-from-timing-the-look-up-table).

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

WASP-148 is the limit stated below, seen on data: where the perturber's eccentricity makes the signal, the table's
groups mislead. The velocities (`system_dynamics`) are what settle it there.

## Limits

- One outer companion on a circular, coplanar orbit at one starting phase. An eccentric companion gives the same
  variations with less mass (Lithwick, Xie & Wu 2012); inner companions, period ratios above 4.2 and systems with
  two perturbers are not in the table.
- TESS seasons are years apart. With a few transits per season the periodogram can land on an alias, and the
  matching groups then point at the wrong resonance: look at the second term and at every group.
- No matching cell does not rule a companion out, and matching cells do not show that one exists. A flagged O−C can
  also come from spots, a blended binary or underestimated errors.
- The ranges are bounds for a fit. They are never reported as a mass.
