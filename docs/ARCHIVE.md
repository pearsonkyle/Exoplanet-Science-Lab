# The archive tally and the ESL survey: plan

Status as of 2026-12-06. What exists, and how to extend it from counting what the archives hold to a self-consistent
survey of our own fits.

## What exists

`public/archive/tally.json` (812 kB), rebuilt monthly by `tools/archive/build_tally.mjs` inside the archive refresh
(`tools/rv/refresh.mjs`, `.github/workflows/archives.yml`); read by `src/core/archivetally.js`, which the Search page
(columns *RV obs.* and *Spectra*, and the "In the archives" block of a planet's detail), the MCP tool
`archive_holdings` and Python's `esl.archive_holdings` share.

| Kind | Counted from | Per | Now |
|---|---|---|---|
| Radial velocities | the ten archives of `src/core/rvsources.js` (VizieR: HIRES ×3, HARPS RVBank ×2, Lick; ESO's HARPS catalogue; the site's DACE, CARMENES and NASA-archive copies) | host, per archive: count, first and last time, the archive's star name | 499,313 listed on 1,219 hosts |
| Published spectra | NASA Exoplanet Archive, `spectra` table | planet: transmission, emission, other, points, papers, instruments | 1,898 spectra of 293 planets |
| Mid-transit times | `public/timing/`: Ivshina & Winn 2022, Wang et al. 2024 (TESS), Holczer et al. 2016 (Kepler), the NASA archive's per-paper epochs | planet: transits with an individual time (each once; TESS, Kepler and literature apart), papers' epochs apart, times listed, per catalogue, first and last | 286,289 times of 4,903 planets; 262,210 transits (TESS 7,723, Kepler 250,735, literature 3,752), 9,677 papers' epochs |

Counts are what archives list. The same exposure is in several archives, so the tally gives a floor of distinct
exposures (the largest archive of each instrument family) beside the sum; the Analyze page's search counts them
exactly. The monthly run also keeps the raw catalogue snapshots (NASA archive `ps`, `pscomppars`, TOI; exoplanet.eu)
as `catalogs/<YYYY-MM>/` and the tally's inputs as `tally/` in the data repository.

## Kinds to add, in order

Each is a new key of the tally (format version 2: `planets[i].kinds = { rv, spectra, ... }`, every kind
`{ n, sources: { id: n }, first, last }` plus its own fields), a column on the Search page, and a filter in
`tallyTable`. Counting comes first for every kind; copying the data is a separate decision (next section).

1. **Transit and eclipse mid-times.** Done for the catalogues (2026-12-06): Ivshina & Winn 2022, Wang et al. 2024,
   Holczer et al. 2016 and the NASA archive's `ps` epochs, copied in full (`public/timing/`, 10.5 MB in 91 shards).
   Next, in the owner's order: ExoClock (its `planets_json` already gives counts per planet: 38,437 observations of
   776 planets; the individual times are on its pages only as O − C, so ask the project for a table), then Exoplanet
   Watch. Only their ground-based (amateur) times are taken: their TESS reductions are left out when read, since
   our own TESS pipeline will measure every TESS transit (the catalogues' TESS times are counted apart, `tess`, so
   the pipeline's can replace them). Repeated reductions of the same transit by one network count once (same
   transit, same observer's data); an ExoClock and an Exoplanet Watch time of one transit are both kept only when
   they are different observations. The per-paper literature times of VizieR's ~70 single-system tables (WASP-12,
   WASP-4, Kepler TTV systems) can be added as further `TIMING_SOURCES`, deduplicated by bibcode. Eclipse times
   (Patra 2017, Turner 2021 for WASP-12) need a `kind`.
2. **Space photometry available.** MAST: TESS sectors with 2-min / 20-s SPOC light curves and with FFI products
   (QLP, TESS-SPOC), Kepler quarters (long and short cadence), K2 campaigns, CHEOPS visits (public ones). One MAST
   query per host by position (or a CAOM TAP query with an uploaded host list, grouped by target); count sectors and
   cadences, keep the product URIs, copy nothing yet.
3. **Magnitudes and stellar spectra.** Per host: which surveys of the Star page's set have photometry (the SED fit's
   VizieR queries, `src/core/starcat.js`, in bulk through CDS XMatch), whether Gaia DR3 has an XP spectrum
   (`has_xp_continuous`), Gaia RVS spectrum. Counts and flags only; the Star page fetches the values when used.
4. **Time-series spectroscopy.** MAST JWST and HST programmes per planet (instrument, mode, visits, proprietary
   until), and the reduced spectra already counted from the NASA archive. Pointers only.
5. **ESL products** (below): our own fits per planet and kind.

## What we store, by size

The kinds differ by orders of magnitude, so they are kept differently:

| Tier | Example | Size for the catalogue | Kept |
|---|---|---|---|
| Counts and pointers | the tally | ~1 MB | on the site (`public/archive/`), monthly |
| Small series | velocities, mid-times, published spectra | 10–100 MB raw | full copies in the data repository (LFS), calibrated bundles on the site (`public/rv/` is 6.9 MB) |
| Photometry | TESS/Kepler light curves | ~10 GB for every host's sectors (≈20,000 cadences × 16 bytes × ~30,000 sector files); ~0.5 GB if only windows of ±3 transit durations | not copied raw: MAST stays the source. We keep our reduced products (detrended windows around each event, per-event fits) as release assets or an external store, and their checksums in git |
| Multiwavelength time series | JWST/HST spectro-photometry | 100× the photometry per visit | pointers and our extracted spectra and fits only |

The data repository's LFS budget (10 GiB storage on a free account) is the limit that decides the third tier: raw
photometry does not fit and must not go there. Candidates for the reduced products, to choose before the pipeline
runs: GitHub release assets of the data repository (2 GiB a file, no total quota), Zenodo (versioned DOIs, 50 GB a
record), or object storage with a CDN. Zenodo gives each survey release a citable DOI, which the survey needs anyway.

## From counts to the ESL survey

The survey is a table of results we computed ourselves, the same way for every planet, with the inputs recorded so
it can be rerun:

1. **A pipeline per kind, run in batches**: the archive RV fit (`python/examples/08_archive_batch.py` is the first
   one), a TESS/Kepler light-curve fit (download from MAST, detrend, fit each event and the joint transit; the
   analyzer's `buildProblem` through Python or Node), mid-time series into ephemerides, SED fits of the hosts.
2. **Each result is a session file** (`docs/FORMAT.md`) with the provenance of every dataset (archive id, set id,
   bibcode, the tally's build date) and a hash of the data, so a result says exactly which inputs it used and is
   stale when the tally shows new data for that planet.
3. **The tally gains an `esl` kind**: per planet, which fits exist (kind, date, software version, data hash, converged
   or not, ln Z). The Search page then shows "in the archives" beside "fitted by ESL", and a planet whose archive
   count has grown since its fit is queued for refitting.
4. **The survey table** is built from those sessions only (never mixed with catalogue values), versioned and
   released with a DOI, with the method fixed per release (priors, limb darkening, e free, jitter per set). The
   Search page can offer it as a third catalogue beside the NASA archive and exoplanet.eu.

## Next steps

- Transit mid-times into the tally and the data repository (step 1 above); the Timing tab reads them.
- A MAST count of TESS and Kepler products per host (step 2), no data copied; measure the real sizes before choosing
  the store for reduced photometry.
- Format version 2 of the tally (per-kind records) once a third kind is added; `readTally` reads both.
- The first survey release: archive-RV orbits of every planet with at least 50 distinct velocities (1,063
  planets by the current tally; 403 with 200 or more), from the batch script, with its session files.
