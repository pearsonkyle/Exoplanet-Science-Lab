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

## From a clone

```sh
cd python
pip install -e ".[test]"
pytest
```

The older example scripts in `python/examples` reproduce EXOTIC's examples and check the numbers against EXOTIC's own fits.

## Releases

The package is installed from git as above, with no PyPI release; add `@<tag>` after `.git` for a fixed version.
