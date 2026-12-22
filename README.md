# Exoplanet Science Lab

Plan, observe, reduce and fit exoplanet observations: in the browser, from Python, or through an AI agent over MCP. One science core, tested against independent references.

**[Open the app](https://exoplanet.science/)** · **[Documentation](https://exoplanet.science/docs/)** · [Methods](docs/METHODS.md)

- **Plan** the transits, eclipses and phase-curve windows you can observe from your site.
- **Observe** your sky at any time, with every planet host marked (and a VR mode).
- **Photometry**: FITS frames (folders or zips) or TESS/Kepler/K2 pixels to a light curve, with DS9-style inspection.
- **Fit** transits, radial velocities, timing, phase curves, eclipse maps, moons, Rossiter–McLaughlin and N-body TTVs with nested sampling, and get a methods paragraph with BibTeX.
- **Python** package and **MCP** server on the same core; an **assistant** that drives the site with your own LLM.

Files you open never leave your browser: every science routine (transit and RV models, nested sampling, photometry, plate solving) runs in the page as plain JavaScript, written with Claude Fable 5.2 and checked against the reference codes it reimplements ([Validation](https://exoplanet.science/methods/#validation)).

## A tour

### Analyze

![Analyze: the joint fit of HD 80606 b (TESS transit, velocities and timing) with the 3D orbit, the light curve and the fitted parameters](docs/screens/analyze.webp)

- Fit light curves, radial velocities and transit times together, for one planet or several, with nested sampling (posteriors, evidence, corner plots).
- The 3D view is the model itself: **From Earth** shows the transit at true scale as the light curve sees it, and **Rec** records it as a movie.
- Results export as LaTeX or JSON, and the Results tab writes a methods paragraph with the BibTeX of exactly the methods used.
- Eighteen worked examples, real data (TESS, Kepler, NEID, HIRES and others) and simulations, each with a note on how to read it.

### Data along the orbit

![The orbit of the candidate TOI-1873 d with each TESS and NEID measurement placed where the planet was when it was taken](docs/screens/orbit.webp)

- **Look ▸ Data along the orbit** places every measurement where the planet was when it was taken: on the orbit itself, velocities in orange and photometry in green.
- The gaps are the phases nobody observed. A well-sampled RV planet (HD 80606 b) is ringed all the way round.
- A candidate like TOI-1873 d shows its TESS sectors as clumps and its few velocities scattered between them, so you can see why its period is one of several aliases.

### Plan

![Plan: observable transits from Kitt Peak, ranked by a score, with the night of WASP-33 b open: altitude chart, contact times and sky chart](docs/screens/plan.webp)

- Transits, eclipses, phase-curve and custom windows for your site and nights, with timing uncertainty propagated from the ephemeris.
- Each event gets a 0–100 score from its coverage, dark baseline, altitude (airmass) and expected signal-to-noise (depth, host magnitude and duration for a small telescope).
- Pick a site on the globe (97 observatories with links to their weather and all-sky cameras), use a terrain horizon, filter by magnitude, depth and discovery method, and include TESS candidates.
- Click an event for its night (WASP-33 b here): altitude and airmass against twilight, the Moon and the ±1σ timing window, the contact times, and a sky chart of its path; from there it opens in the sky view or the analyzer. The ephemerides download as CSV.

### Observe

![Observe: the sky from Kitt Peak with planet hosts marked by discovery method and the Filter panel](docs/screens/observe.webp)

- Your sky at any time and place, with every planet host marked by how its planets were found, and filters by star type, distance and brightness.
- Satellites (SGP4), the Moon, the planets and bright asteroids, with their paths over a night or months.
- Survey images of any field (DSS2, 2MASS, Pan-STARRS, Legacy Surveys) with Gaia stars and suggested comparison stars, and a VR mode.

### Photometry

![Photometry: a FITS frame of HAT-P-32 with target and comparison apertures](docs/screens/photometry.webp)

- FITS frames (folders or zips) or TESS, Kepler and K2 pixels to a light curve, all in the browser.
- DS9-style inspection, plate solving and Gaia comparison stars.
- A search over aperture radii, annuli and comparison stars, scored with the transit model.

![Photometry report for HAT-P-32 b: the chosen aperture and annulus, the field with the target and comparison apertures, the transit fit with residuals, and the centroid, sky, airmass and field-rotation diagnostics](docs/screens/photometry_report.webp)

The reduction ends in a report (HAT-P-32 b from a 6-inch MicroObservatory telescope, the sample EXOTIC is tested with):

- **Summary:** the best method, aperture and annulus, comparison stars, residual scatter, a quick transit fit (Rp/R★, mid-transit time) and the time standard.
- **Diagnostics of the night:** centroid drift, sky background, airmass and field rotation, with Gaussian-process detrending against the centroids.
- **Is the noise white?** A power spectrum of the residuals, the scatter against bin size (β for correlated noise) and a pixel-response map of the target's centroid.
- **What was tried:** all 1,015 combinations of method, aperture, annulus and comparison stars, ranked by scatter; pick any row to see its light curve.
- **Exports:** the light curve (CSV, with airmass and the detrending columns), the reduction settings (JSON), an AAVSO Exoplanet Database report, or straight into the analyzer for the full fit.

### Learn, then publish

![The analyzer's guided tour at step 5 of 13, explaining the light curve, the model and the residuals of the TESS transit of HD 80606 b](docs/screens/tour.webp)

- A 13-step guided tour of the analyzer (**?** in the toolbar) walks through the 3D view, the data and the model, changing parameters live, running the fit and reading its results.
- Every worked example opens with a note on what it shows and how to read it, and every derived quantity explains how it is calculated when you hover over it.
- The Methods page gives the equations, validation and references behind each model, and the assistant answers questions from them.

![Results of a fit: the posterior corner plot coloured by likelihood, with buttons saving the LaTeX table, JSON, session, Python script, Markdown report and methods paragraph](docs/screens/posterior.webp)

- Nested sampling gives the posterior and the Bayesian evidence. The corner plot shows 1σ, 2σ and 3σ contours with each draw coloured by its likelihood, and saves as PNG or PDF in light or dark.
- **Save everything** writes what a paper needs: a LaTeX table of fitted and derived parameters, the posterior as JSON, a session file that reopens the analysis here or in Python, a Python script that rebuilds it, a Markdown report, and a methods paragraph with the BibTeX of exactly the methods used.
- Every plot exports from **Save figure**, and **Rec** records the animated system with its light curve as a movie.

### Timing and hidden companions

![Timing: the companion explorer for Kepler-88 with the orbit view and the transit-timing curve](docs/screens/companion.webp)

- O − C diagrams against a linear ephemeris, periodograms of the timing residuals, and N-body fits of transit-timing variations.
- The companion explorer searches for a hidden planet that would explain the timing variations: Kepler-88 c, which never transits, is weighed from the transit times of b.

### Assistant

![The assistant: a fit run through the chat, with the equation it uses and the results](docs/screens/assistant.webp)

- Drives the site through the same controls you use (loading data, fitting, planning), with your own model: LM Studio locally or any OpenAI-compatible server.
- Explains the methods with their equations, taken from the Methods page and the code.
- Checks every number it quotes against the results and flags the ones it cannot find.

## Run it locally

Needs [Node.js](https://nodejs.org) 20+.

```sh
git clone https://github.com/pearsonkyle/Exoplanet-Science-Lab.git
cd Exoplanet-Science-Lab
npm install
npm run dev          # http://localhost:5173
```

`npm run build` writes the static site to `dist/`.

## Python

```sh
pip install "git+https://github.com/pearsonkyle/Exoplanet-Science-Lab.git#subdirectory=python"
```

```python
import esl
fit = esl.Session.load("session.json").run(progress=True)   # a session saved from the Analyze page
print(fit.result.table())
```

## MCP server (Claude Desktop, Claude Code, Cursor, …)

```sh
cd mcp && npm install
claude mcp add exoplanet-science-lab -- node "$PWD/server.mjs" --workspace ~/esl-work
```

Other clients, HTTP, remote machines and setting up your own LLM for the in-page assistant: see the [docs](https://exoplanet.science/docs/guide/mcp.html).

## Tests

```sh
npm test                       # every Node suite (~15 min)
cd python && pytest            # the Python package
cd mcp && npm test             # the MCP server
```

## Cite

**Required:** work that uses this software or its processed data products (the ESL survey's times, fits and catalogue, the look-up tables, the trained models) must cite these three papers. It is a condition of the [licence](LICENSE).

- Pearson, Palafox & Griffith 2018: finding transits with neural networks ([2018MNRAS.474..478P](https://scixplorer.org/abs/2018MNRAS.474..478P/abstract), [BibTeX](public/attribution/pearson2018.bib))
- Pearson 2019: Bayesian N-body retrieval of transit times with nested sampling ([2019AJ....158..243P](https://scixplorer.org/abs/2019AJ....158..243P/abstract), [BibTeX](public/attribution/pearson2019.bib))
- Pearson et al. 2022: joint fits of transits, velocities and mid-transit times to refine an ephemeris, and the system table ([2022AJ....164..178P](https://scixplorer.org/abs/2022AJ....164..178P/abstract), [BibTeX](public/attribution/pearson2022.bib))

Please also cite the software (`CITATION.cff`) and the papers of the methods you used: the app's Results tab writes a methods paragraph with all of these references. If you used the Photometry page, cite Zellem et al. 2020, EXOTIC, whose photometry and light-curve fitting it follows ([2020PASP..132e4401Z](https://scixplorer.org/abs/2020PASP..132e4401Z/abstract)).

The BibTeX of the three required papers is also [one file](public/attribution/all.bib). BibTeX from [SciX](https://scixplorer.org); the journal macros are spelled out:

```bibtex
@ARTICLE{2018MNRAS.474..478P,
       author = {{Pearson}, Kyle A. and {Palafox}, Leon and {Griffith}, Caitlin A.},
        title = "{Searching for exoplanets using artificial intelligence}",
      journal = {Monthly Notices of the Royal Astronomical Society},
     keywords = {Astrophysics - Instrumentation and Methods for Astrophysics, Astrophysics - Earth and Planetary Astrophysics},
         year = 2018,
        month = feb,
       volume = {474},
       number = {1},
        pages = {478-491},
          doi = {10.1093/mnras/stx2761},
archivePrefix = {arXiv},
       eprint = {1706.04319},
 primaryClass = {astro-ph.IM},
       adsurl = {https://scixplorer.org/abs/2018MNRAS.474..478P},
      adsnote = {Provided by the SAO/NASA Astrophysics Data System}
}

@ARTICLE{2019AJ....158..243P,
       author = {{Pearson}, Kyle A.},
        title = "{A Search for Multiplanet Systems with TESS Using a Bayesian N-body Retrieval and Machine Learning}",
      journal = {The Astronomical Journal},
     keywords = {Exoplanet astronomy, Exoplanet catalogs, Exoplanet dynamics, Observational astronomy, N-body simulations, N-body problem, Nested sampling, Convolutional neural networks, Neural networks, Astrophysics - Earth and Planetary Astrophysics},
         year = 2019,
        month = dec,
       volume = {158},
       number = {6},
          eid = {243},
        pages = {243},
          doi = {10.3847/1538-3881/ab4e1c},
archivePrefix = {arXiv},
       eprint = {1907.03377},
 primaryClass = {astro-ph.EP},
       adsurl = {https://scixplorer.org/abs/2019AJ....158..243P},
      adsnote = {Provided by the SAO/NASA Astrophysics Data System}
}

@ARTICLE{2020PASP..132e4401Z,
       author = {{Zellem}, Robert T. and {Pearson}, Kyle A. and {Blaser}, Ethan and {Fowler}, Martin and {Ciardi}, David R. and {Biferno}, Anya and {Massey}, Bob and {Marchis}, Franck and {Baer}, Robert and {Ball}, Conley and et al.},
        title = "{Utilizing Small Telescopes Operated by Citizen Scientists for Transiting Exoplanet Follow-up}",
      journal = {Publications of the Astronomical Society of the Pacific},
         year = 2020,
        month = may,
       volume = {132},
       number = {1011},
          eid = {054401},
        pages = {054401},
          doi = {10.1088/1538-3873/ab7ee7},
archivePrefix = {arXiv},
       eprint = {2003.09046},
 primaryClass = {astro-ph.EP},
       adsurl = {https://ui.adsabs.harvard.edu/abs/2020PASP..132e4401Z}
}

@ARTICLE{2022AJ....164..178P,
       author = {{Pearson}, Kyle A. and {Beichman}, Charles and {Fulton}, B.~J. and {Esposito}, Thomas M. and {Zellem}, Robert T. and {Ciardi}, David R. and {Rolfness}, Jonah and {Engelke}, John and {Fatahi}, Tamim and {Zimmerman-Brachman}, Rachel and others},
        title = "{Utilizing a Global Network of Telescopes to Update the Ephemeris for the Highly Eccentric Planet HD 80606 b and to Ensure the Efficient Scheduling of JWST}",
      journal = {The Astronomical Journal},
     keywords = {Exoplanets, Observational astronomy, Orbit determination, Astrophysics - Earth and Planetary Astrophysics, Astrophysics - Instrumentation and Methods for Astrophysics},
         year = 2022,
        month = nov,
       volume = {164},
       number = {5},
          eid = {178},
        pages = {178},
          doi = {10.3847/1538-3881/ac8dee},
archivePrefix = {arXiv},
       eprint = {2208.14520},
 primaryClass = {astro-ph.EP},
       adsurl = {https://scixplorer.org/abs/2022AJ....164..178P},
      adsnote = {Provided by the SAO/NASA Astrophysics Data System}
}
```

## Licence

The code and the data products made by this project are under the MIT licence with one condition added: work that uses them must [cite three papers](#cite). See [LICENSE](LICENSE); every source file names it at its top. Bundled data keep their own terms, some share-alike or non-commercial: [Licences and crawlers](docs/guide/licences.md) lists them by folder.

**Need this in bulk, for a program or an AI model?** Please clone this repository and the [data repository](https://github.com/pearsonkyle/Exoplanet-Science-Lab-data) instead of crawling the website: they hold everything it shows, and the site runs on free community hosting.

## Contribute

Corrections, data and code are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
