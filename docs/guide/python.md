# Python package

The `esl` package runs the website's own science code from Python, so a fit in a script gives the browser's numbers,
and a session saved on the site (Analyze → Save session) runs unchanged.

## Install

```sh
pip install "git+https://github.com/pearsonkyle/Exoplanet-Science-Lab.git#subdirectory=python" matplotlib
```

Python 3.9 or later; Linux, macOS and Windows. No Node.js needed: the JavaScript core ships inside the package.

## Learn it

The **[labs](../labs/)** walk through the package with real data, one notebook each:

1. [Your first transit fit](../labs/lab01_first_transit): session, priors, fit, results
2. [A real TESS transit](../labs/lab02_tess_transit): start from the catalogue
3. [Radial velocities](../labs/lab03_radial_velocities): an eccentric orbit, jitter
4. [One orbit for everything](../labs/lab04_joint_fit): a joint fit
5. [Ephemerides and orbital decay](../labs/lab05_ephemeris): O − C, periodograms
6. [A hidden planet weighed by its pull](../labs/lab06_ttv): TTVs and N-body

The [Python reference](../reference/python) starts with a one-page cheat sheet.

## Archive velocities and batches

`esl.find_radial_velocities` asks every public radial-velocity archive at a star (HIRES, HARPS and Lick through
VizieR and ESO; DACE, CARMENES, Gaia DR4 and the NASA archive's published curves from the site's copies), with its
proper motion so fast-moving stars are found, and keeps each exposure once when several archives publish it. It is
the same search as Analyze → Data → *Find radial velocities* and the MCP tool `find_radial_velocities`.

```python
import esl
f = esl.find_radial_velocities("GJ 436 b")        # or ra=, dec=, pmra=, pmdec= (degrees, mas/yr)
print(f.table())                                   # every set: points, unique points, span, paper
sets = f.pick(min_points=5)                        # unique exposures, one RadialVelocity per zero point
f.to_csv("gj436_rv.csv")                           # with the papers and the archives' credits as # lines
s = esl.lookup("GJ 436 b", use="rv").session
s.data.radial_velocity = sets
```

`esl.lookup` also opens a planet the NASA archive's snapshot does not list, from the Exoplanet Encyclopaedia's
(`.catalogue == "exoplanet.eu"`; HD 31221 b, WASP-143 b). `TransitTimes.pick()` warns when a planet has only papers'
reference epochs (`pick(papers=True)` uses them).

[`python/examples/08_archive_batch.py`](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/python/examples/08_archive_batch.py)
runs this over a list of planets: one Keplerian fit each (period, mid-transit time, mass, eccentricity, a jitter per
set), a folder per planet with the velocities, the session (opens on the site) and a report, and one
`summary.csv`. A failed planet is a row of the table; run it again with the same `--out` to continue.

```sh
python 08_archive_batch.py "51 Peg b" "GJ 436 b" --out batch_rv
python 08_archive_batch.py --list planets.txt --out batch_rv --nlive 300
```

The bundles are read from `$ESL_SITE`, a local clone's `public/`, or the website. Credit the archives the CSV
names (`f.credits()`).

To choose the planets, `esl.archive_holdings` reads the monthly tally of what the archives hold per planet (the
Search page's *RV obs.* and *Spectra* columns, the MCP tool `archive_holdings`):

```python
rows = esl.archive_holdings(min_rv=200, min_spectra=10)   # dicts, sorted by distinct velocities
for r in rows[:3]:
    print(r["planet"], r["rv_distinct"], r["rv"], r["spectra"], r["instruments"])
esl.archive_holdings("gj436b")                             # one planet (or host), any spelling
```

`rv_distinct` is a floor (the largest archive of each instrument; the same exposure is in several archives) and
`rv_listed` every archive added; `find_radial_velocities` counts them exactly.

## Published mid-transit times

`esl.find_transit_times` reads the site's copy of published mid-transit times (TESS, Kepler, the literature; BJD_TDB),
each transit counted once across catalogues, the same as the Timing tab's *Published times* and the MCP tool
`find_transit_times`:

```python
tt = esl.find_transit_times("WASP-12 b")
print(tt.table())                                  # times and unique times per catalogue
t, err, labels = tt.pick()                         # papers=True adds the archive's per-paper reference epochs
quad = esl.fit_ephemeris(t, err, period=1.0914203, order=2)
print(quad.dPdt_ms_per_year)                       # about -29 ms/yr: the orbit is shrinking
tt.to_csv("wasp12_times.csv")                      # with the catalogues and papers to cite
```

[`python/examples/09_wasp12_decay.py`](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/python/examples/09_wasp12_decay.py)
compares the result with Wang et al. 2024. `esl.archive_holdings(min_times=200)` lists the planets with that many timed
transits. Its `transit_times` counts transits with an individual time, each once (189 for WASP-12 b, the times `pick()`
returns), split as `transit_times_tess`, `transit_times_kepler` and `transit_times_literature`; papers' reference
epochs of transits with no other time are `transit_epochs_papers`, not counted as transits.

## Our TESS light curves

The ESL TESS timing survey measures every TESS transit of the planets whose single transits reach a signal-to-noise
of 7 (`tools/tess/tess_times.mjs`); its times are the `esl-tess` source above. `esl.tess_product` reads a planet's
product from the data repository (`pearsonkyle/Exoplanet-Science-Lab-data`, `tess/products/`), checked against its
SHA-256: the transit shape, every time with its diagnostics, and the flattened windows it was measured on.

```python
p = esl.tess_product("HAT-P-7 b")                  # None when the survey has not measured the planet
t, flux, err = p.light_curve()                     # BJD_TDB; windows of bad times left out (good=False keeps them)
lc = esl.read_light_curve(p.to_csv())              # the same file the Timing tab loads
tt, terr = p.good_times()
p.bad_reasons()                                    # {'low signal': 3, 'detection under 3σ': 2, ...}
p.odd_even()                                       # odd and even windows' depths and O − C, in σ
esl.find_transit_times("TOI-319.01").odd_even      # the same test from the catalogue: flagged, 13σ in depth
```

A time is bad when its transit is detected under 3σ (its Δχ² against a flat line, the window's errors scaled to a
reduced χ² of one and for correlated noise), among other reasons. Over 3σ in either odd/even difference, an eclipsing
binary at twice the period is possible.

## Searching for transits

`esl.transit_search` searches a light curve for transiting planets and vets each signal for an eclipsing binary; the
same code as the Photometry page's *Search for transits* and the MCP tool `transit_search`:

```python
lc = esl.tess_light_curves("TOI-270", sectors=[3, 4, 5])   # MAST: one light curve per sector, with the star's planets and TOIs
res = esl.transit_search(lc)                               # or esl.transit_search(t, flux) with your own arrays
print(res.table())                                         # period, depth, SNR, odd/even in σ, verdict, matched name
v = esl.characterize_transit(lc, signal="TOI-270 d")       # one ephemeris (or period=, t0=), the other planets masked
v.verdict, v.odd_even, v.secondary
res.plot("toi270_search.png")
```

[`python/examples/10_search_and_vet.py`](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/python/examples/10_search_and_vet.py)
goes from a name to the search, the vetting of each signal, the survey's TESS times and their odd/even test, an
ephemeris and a Lomb-Scargle search of the timing residuals (TOI-270 c's vary by about 13 minutes: c and d are near
the 2:1 resonance).

## From a clone

```sh
cd python
pip install -e ".[test]"
pytest
```

The older example scripts in `python/examples` reproduce EXOTIC's examples and check the numbers against EXOTIC's own fits.

## Releases

The package is installed from git as above, with no PyPI release; add `@<tag>` after `.git` for a fixed version.
