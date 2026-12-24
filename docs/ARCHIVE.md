# The archive tally and the ESL survey: plan

Status as of 2026-12-06 (TESS measured and the timing pipeline started the same day); the survey was audited on 2026-12-12 ("Audit and run plan"). What exists, and how to extend it from counting what the archives hold to a self-consistent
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
| Mid-transit times | `public/timing/`: our own TESS times (`esl-tess`, four planets so far), Ivshina & Winn 2022, Wang et al. 2024 (TESS), Holczer et al. 2016 (Kepler), the NASA archive's per-paper epochs | planet: transits with an individual time (each once; TESS, Kepler and literature apart), papers' epochs apart, times listed, per catalogue, first and last | 286,716 times of 4,903 planets; 262,442 transits (TESS 7,955, Kepler 250,735, literature 3,752), 9,674 papers' epochs |

Counts are what archives list. The same exposure is in several archives, so the tally gives a floor of distinct
exposures (the largest archive of each instrument family) beside the sum; the Analyze page's search counts them
exactly. The monthly run also keeps the raw catalogue snapshots (NASA archive `ps`, `pscomppars`, TOI; exoplanet.eu)
as `catalogs/<YYYY-MM>/` and the tally's inputs as `tally/` in the data repository.

Planets are the NASA archive's plus the Exoplanet Encyclopaedia's others. The Encyclopaedia names some planets after
the star's component ("55 Cnc Ab" for NASA's "55 Cnc b"); these are matched to the NASA planet and not counted twice
(9,992 rows before, 8,905 after; `test/archivetally.test.mjs`). A planet only the Encyclopaedia lists has no row in the
site's catalogue snapshot: `find_radial_velocities` (MCP) places its star from the Encyclopaedia (J2000, no proper
motion), `find_transit_times` opens an empty session with the timing catalogue's period, and the Analyze page cannot
open it yet. Where the ESL TESS survey measured a planet under its TOI name (19 planets, e.g. HD 31221 b as
TOI-4597.01), the timing index names the product (`tessProduct`), which the Timing tab, `tess_windows` and
`esl.tess_product` follow (issue #38).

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
   (QLP, TESS-SPOC), Kepler quarters (long and short cadence), K2 campaigns, CHEOPS visits (public ones). TESS is
   counted and sized (next section, `tools/tess/mast_inventory.mjs`: one `Mast.Caom.Filtered` request per 400 TIC ids,
   then the product lists); Kepler, K2 and CHEOPS are still to do. Copy nothing raw.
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
| Photometry | TESS light curves | measured 2026-12-06 (next section): 38 GB for one light curve per host and sector, 2.8 TB with the pixel files and reports; 0.6 GB of windows of ±3 transit durations around the transits worth timing, our products about 0.2 GB gzipped | not copied raw: MAST stays the source. We keep our reduced products (detrended windows around each event, per-event fits) as release assets or an external store, and their checksums in git |
| Multiwavelength time series | JWST/HST spectro-photometry | 100× the photometry per visit | pointers and our extracted spectra and fits only |

The data repository's LFS budget (10 GiB storage on a free account) is the limit that decides the third tier: raw
photometry does not fit and must not go there. Candidates for the reduced products, to choose before the pipeline
runs: GitHub release assets of the data repository (2 GiB a file, no total quota), Zenodo (versioned DOIs, 50 GB a
record), or object storage with a CDN. Zenodo gives each survey release a citable DOI, which the survey needs anyway.

## TESS photometry, measured (2026-12-06)

What MAST holds for the transiting planets of the archive snapshot (`public/catalog-table/nea.json`, `tran_flag`):
3,703 hosts, 3,700 with a TIC id, 3,513 of them with at least one TESS light curve. `tools/tess/mast_inventory.mjs`
lists the observations (64,546; 60,387 of one sector) and the files of each with their real sizes; the product lists
are slow (about 3,000 observations in ten minutes), so 9,000 observations (23,659 files) are measured and the rest are
sized by the median of their class and sector; rerunning the tool resumes from `data-src/tess/` and replaces the
estimates. Nothing raw is copied.

**Four test hosts, measured file by file** (`--hosts WASP-12,HAT-P-7,TrES-2,TOI-519`):

| Host | Tmag | Sectors with a light curve | Light curves used (one per sector) | Everything MAST lists | Transits measured |
|---|---|---|---|---|---|
| WASP-12 | 11.1 | 6 (20, 43–45, 71–72; all SPOC 2 min, 71–72 also 20 s) | 11.1 MB | 1.10 GB | 121 |
| HAT-P-7 | 10.0 | 10 (SPOC 2 min) | 19.6 MB | 2.22 GB | 110 |
| TrES-2 | 10.9 | 11 (10 SPOC 2 min, sector 14 TESS-SPOC 30 min only) | 19.6 MB | 2.39 GB | 106 |
| TOI-519 | 14.4 | 5 (SPOC 2 min) | 9.5 MB | 0.72 GB | 92 |

Per file: a SPOC 2-min light curve is 1.9 MB, its pixel file 46 MB, a 20-s light curve 11 MB and its pixel file 275 MB,
the one-sector validation reports 5 to 30 MB; TESS-SPOC light curves 0.15 to 1.2 MB (pixels 3 to 28 MB), QLP 0.08 to
0.7 MB. The 20-s and pixel files are 95% of the volume and the pipeline needs neither.

**All 3,700 hosts** (sizes of 9,000 observations measured, the rest estimated):

| Product | Files | Hosts | Size |
|---|---|---|---|
| SPOC 2 min light curves | 18,697 | 3,450 | 36.6 GB |
| SPOC 20 s light curves | 4,036 | 1,032 | 48.0 GB |
| TESS-SPOC light curves (30 min, 10 min, 200 s) | 18,686 | 3,395 | 14.4 GB |
| QLP light curves | 18,948 | 2,324 | 7.5 GB |
| Pixel files (SPOC 2 min, 20 s, TESS-SPOC) | 41,360 | 3,500 | 2,429 GB |
| SPOC validation reports | 23,532 | 3,018 | 242 GB |
| **One light curve per host and sector** (SPOC 2 min, else 20 s, else TESS-SPOC, else QLP) | 23,858 | 3,513 | **38.1 GB** |

The light curve kept per sector: SPOC 2 min for 18,697 host-sectors, TESS-SPOC for 2,058, QLP for 3,103.

**Transits.** About 168,000 transits fall in those sectors (each planet's period, 90% of each sector's 27.4 days; the
four test hosts predict 455 and gave 429). Most are too shallow to time one by one. With the noise per 2-min point
from Tmag, σ² = (1080 ppm)² (F + 0.096 F²), F = 10^(0.4 (Tmag − 10)) (fitted to the pipeline's own windows of the four
test hosts) and a per-transit SNR of depth / σ · √(0.8 T14 / 2 min): **41,200 transits on 1,109 planets reach SNR 7**
(31,700 reach 15). The catalogues hold 7,723 TESS times of 338 planets. Those 1,109 planets are on 1,028 hosts with
7,740 host-sectors, 13.0 GB of light curves.

**Reduced products** (`data-src/tess/out/<planet>.json`, `tools/tess/tess_times.mjs`): the shape, every time with its
diagnostics and flags, and each window's flattened flux (t, f, σ). Measured: 15.5 kB per transit (WASP-12 b: 1.88 MB
for 121, 0.43 MB gzipped; 2-min cadence, T14 3 h), about 4 kB gzipped. For the survey: about 0.7 GB as JSON, 0.2 GB
gzipped; the times alone (`esl_tess_times.csv`) about 70 bytes a transit, 3 to 4 MB. Measured after the every-host
and TOI runs (2026-12-07): 9,505 products, 3.78 GB as JSON, 917 MB gzipped (median 54 kB, largest 4.2 MB), of which
the 5,887 TOI products are 648 MB; the estimate above counted good transits only, the products keep every window.

**Where they are kept** (the owner chose the data repository, 2026-12-07): `tess/` of
`pearsonkyle/Exoplanet-Science-Lab-data`, with `esl_tess_times.csv` and `products/<planet>.json.gz` plus
`products/index.json` (SHA-256 of every file) as plain git, not Git LFS, written by `tools/tess/pack_products.mjs`.
Plain git because the site fetches a planet's windows from raw.githubusercontent.com (jsDelivr as the fallback):
both serve any page with `Access-Control-Allow-Origin: *`, while an LFS file comes back as its pointer and a release
asset cannot be fetched by a page (tested 2026-12-07). The Timing tab's "Load our TESS transit windows", the MCP tool
`tess_windows` and Python's `esl.tess_product` read them through `src/core/tessproducts.js`; the monthly refresh
checks the data repository out as `data-src/`, so `build_timing.mjs` keeps `esl-tess`. The MAST inventories
(`caom_*.json`, `inventory.json`) are in LFS; the raw light curves and the uncompressed `out/` are not kept. A survey
release can still go to Zenodo for a DOI.

The options considered (numbers above):

| Store | Fits? | For | Against |
|---|---|---|---|
| Zenodo | 0.2 GB in one record (limit 50 GB) | a DOI per survey release, which the survey needs to be cited; versioned | uploads by hand or API token; not a CDN for the site |
| Release assets of the data repository | one asset per release (2 GiB limit a file) | already used for `data-src/` (`tools/data/sources.mjs`, checksums in git) | no DOI; assets are replaced, not versioned |
| Object storage with a CDN | any | the site could fetch a planet's windows to plot them | a bill and a key to manage |

The first recommendation was Zenodo for the products; the data repository won because the site can read it
directly. Raw light curves stay at MAST; the products name every file they used.

**The full batch** (`node tools/tess/tess_times.mjs --all`, resumable: planets with a product are skipped):
- 1,028 hosts, 7,740 light curves, 13.0 GB downloaded and deleted host by host (peak disk under 100 MB);
- measured on this Mac: TrES-2 (11 sectors) 17 s from MAST to times, 5 s of it API and download (~4 MB/s);
  fitting costs 0.08 to 0.45 s a transit (TOI-519 b to WASP-12 b; longer transits and more points cost more);
- so about 1 h of download and 3 to 4 h of fitting in one process (about 55,000 windows: the 41,000 timeable
  transits and the weaker ones of the same planets, which are measured and mostly marked bad), 4 to 5 h in all
  was the estimate; the first 38 hosts of the real run took about 45 s each (more sectors, longer transits and
  FFI light curves than the four test hosts), so about 13 h in one process;
- `--shard k/n` splits the hosts over n processes (every n-th host from the k-th); each writes only its own
  products, and the CSV is rebuilt from `data-src/tess/out/` when a run ends (`--csv` does only that). Fitting is
  single-threaded and MAST serves several downloads at once, so n processes on n cores should take about 13/n h
  (not yet measured);
- MAST: two API requests and one download per light curve; no account needed.

Until `data-src/tess/esl_tess_times.csv` is in the data repository (the `data-src/` that the monthly refresh,
`.github/workflows/archives.yml`, checks out), that refresh rebuilds `public/timing/` without `esl-tess` and the four
planets fall back to the catalogues' TESS times (the tests follow the copy's counts, so they still pass). The file is
in this checkout only.

Before running it: choose the store; decide whether planets whose transits are all below SNR 7 are skipped (now they
are not selected by `--all`, but a selected host's other planets are measured); check QLP light curves on a few hosts
(none of the four test hosts needed QLP); then rebuild `public/timing/` (`build_timing.mjs --offline`) and the tally.

**Every host and the TOIs** (December 2026): `--every` measures every host with a TESS light curve in MAST's
inventory (3,513, the 1,028 of `--all` among them); in four shards it ran at about 11 hosts a minute (580 hosts in
the first 51 min). `--toi` then measures ExoFOP's open candidates (PC, APC and undispositioned with an ephemeris):
5,060 on 4,950 hosts, leaving out 1,431 confirmed (in the archive under their names), 1,420 false positives and false
alarms, 81 without an ephemeris and 191 whose period equals a confirmed planet's on the same star within 0.5%. Their
products carry `candidate: true`; `build_timing.mjs` lists them as candidates (`count_candidates`, never in `count`),
and the Timing tab says so.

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

## The ESL survey: stages and state (2026-12-08)

Per star with transits in TESS (9,505 timing products, 8,331 stars: known planets and TOIs), the same way for
every one. Each stage is a resumable batch in `tools/survey/` that writes under `data-src/survey/` (not in git);
`compile.mjs` joins them into one file per star for the page `survey/`. Numbers and checks:
`docs/guide/validation.md`, "The survey".

| Stage | Tool | What it gives | State | Whole list |
|---|---|---|---|---|
| Transit times | `tools/tess/tess_times.mjs` | every transit's mid-time, the windows | run on all (9,505 products) | done |
| Ephemeris, O−C | `timing.mjs` | our T0 and P, residuals, a period search and a period change in them, flags | run on all: 4,621 with an ephemeris, 275 flagged | 1 min |
| Star | `stars.mjs` | magnitudes checked against the catalogue's, Teff, R★, L★ from an SED fit | 152 planet hosts + the pilot | about a day in one process (VizieR sets the pace); `--shard` |
| Global fit | `fit.mjs` | Rp/R★, i, b, T14, P, T0 with uncertainties from all windows | 8 planets (1.5 to 9 min each; WASP-12 b's 121 transits longer) | about two days on 8 threads for the 4,621 |
| Transit search | `search.mjs` | every periodic signal in the whole light curve, and which are not known | 9 stars (about 1 min each on 8 threads) | about 6 days; downloads every light curve from MAST again |
| System page | `compile.mjs`, `survey/` | one page per star | 10 systems in `public/survey/` | 70 kB a system: 0.6 GB for all |
| Follow-up of one star | `residual.mjs`, `dynamics.mjs` | the known planets' transits subtracted at their measured times and the rest searched step by step (flags from SNR 4, aliases by the network); do the catalogue's planets explain the measured timing; could a planet at each residual dip stay; archive velocities | 38 stars on 2026-12-08, the flagged ones first; `followup.mjs --all --planets-only --threads 3 --drop-lc` is running over all 1,209 hosts of known planets with a timing product (the dynamics for the 68 flagged only) | 1 to 5 min a star when the machine is free: about two days on three workers |
| Planning | `compile.mjs` → `ephemerides.json` | every timing-stage ephemeris for the planner (`eph=survey`), with a timing-variation allowance | 4,618 planets and candidates, 255 with an allowance | done with the timing stage |

Order: known planets first (`--planets-only`), then TOIs. N-body fits wait until a timing candidate has been
looked at by a person. The first one looked at is WASP-148 (flagged for its O−C scatter): no residual transit
reaches the search's threshold, the catalogue's b and c give timing variations of the size measured, and the
example `public/examples/wasp148/` fits one N-body model to b's times and the SOPHIE velocities
(`docs/guide/validation.md`, "Follow-up of one star: WASP-148"). The other 274 flags have not been looked at.

Still to decide or build:

- **Where the results live.** At 0.6 GB for every star they do not belong in the site's repository. The data
  repository's `survey/` as plain git (as `tess/products/`), fetched by the page when a system is opened, is the
  plan; the nine pilot systems are in `public/survey/` so the page can be looked at now.
- **The search's matching.** A signal counts as not known only if no catalogue ephemeris, no measured transit and
  no period within 1% of a planet's explains it. Still unmatched in the pilot: one signal (TOI-1408, 2.381 d, SNR
  7.9), unvetted. Before the full run: the eclipsing-binary and TOI false-positive lists as known signals.
- **Stars the SED fit cannot do**: hotter than 8,000 K, giants below log g 4 (the grid's edges), stars brighter
  than G = 6. They keep the catalogue's radius in the global fit, and the page says which was used.
- **Gaia XP spectra** in the survey's SED fits (`fitSed`'s `xp`): not used yet (one DataLink request per star).
- The survey table as a catalogue on the Search page, and its release with a DOI (steps 3 and 4 above).

## Audit and run plan (2026-12-12)

The pipeline is one command per host, `tools/survey/system.mjs` (every mission; `systems.mjs --all` is the batch,
`publish_systems.mjs` the publication). The per-stage folders under `data-src/survey/` are the TESS-only pilot and
stay as they are; new work goes through the per-host run. A first version of this section was written from a
checkout 30 commits behind `main` and called the Kepler and K2 stages, the fold of shallow planets and the
publication "not built": they are built. This is the state after the fast-forward.

### State

| What | State on 2026-12-12 |
|---|---|
| Hosts of transiting planets | 3,703 in the batch's list (`systems.mjs --list`) |
| Per-host run (times, ephemeris, shallow fold, global fit, residual search; TESS, Kepler, K2) | 3,003 hosts run (TESS 645, Kepler 265, K2 36, TESS with Kepler 1,699, TESS with K2 358); 700 hosts (769 planets) still to do; resumable (`systems.mjs --list`) |
| Published (`systems/` of the data repository) | 3,003 hosts in `systems/index.json`, 2,997 archives among the release assets (2026-12-23); by version: 866 of `esl-survey 0.1`, 1,201 of 0.2, 936 of 0.3 (`--stale` reruns the older) |
| TESS-only pilot (`data-src/survey/`) | timing of 9,505 products redone as `esl-survey 0.2` (4,645 analysed, 284 flagged); 1,131 global fits; residual search of 1,209 hosts; SED fits of 5,049 stars, the rest of the 3,391 known hosts running |
| TOI transit search | stopped at 7,215 of 8,331 stars (same restart); TOI global fits and follow-up not run |
| N-body fit | WASP-148, TOI-2202 |

### Added on 2026-12-12 (in the working tree, not yet in a batch)

1. **Star first.** `system.mjs` runs `stars.mjs` for the host before any fit (`<host>/stars/`, `vizier/`); the fits
   take the SED radius (when the fit is clean) and a limb-darkening prior from the SED temperature, log g from M★ and
   R★, in the mission's band (`starFor`, `ld_from` in the fit record). Before, a per-host fit had the catalogue's
   radius and the fixed prior (0.35, 0.25).
2. **More photometry** (`stars.mjs --more`): APASS DR9, Pan-STARRS1, GALEX NUV and Gaia's synthetic photometry
   (Johnson B, V, SDSS u to z) are fetched and listed with the fitted model's value beside them (`listed` in the
   star's record). None is fitted yet: a band enters the survey's fits after its residuals over the calibration
   sample are known (`stars_calibration.json`, `listed`); the synthetic photometry is BP and RP counted again and
   stays a check. Looked at and not usable for these stars: SPHEREx (no source catalogue before 2027; forced
   photometry on hundreds of cut-outs per star through IRSA is possible and not built), DESI (DR1's stars are
   fainter than G 11.2 with sparse coverage; a spectroscopic prior for a few), Roman (every survey star saturates;
   no survey data yet), SDSS and VISTA (saturated). TESS's own magnitude is derived from Gaia's and is never fitted.
   Still to add, each needing its passband from the SVO: Hipparcos Hp, Strömgren uvby, SkyMapper u and v. Gaia's XP
   spectra (`fitSed`'s `xp`) stay out of the batch: the archive's DataLink answered with errors on 2026-12-12.
3. **Joint transit + velocity fit** (`joint.mjs`, `jointFit` in `src/core/surveyfit.js`, through `buildProblem`):
   the global fit's windows with the archives' velocities (`velocities.mjs`: every archive of `rvsources.js`, Gaia
   DR4 and DACE included, each exposure once, kept as `<host>/rv/<tic>.csv`), each set with its own zero point and
   jitter. A set enters when K_expected √(N/2) / σ_median is 1 or more (`usefulSets`), so Gaia's velocities count
   for a hot Jupiter and are left out for a small planet; the record names the sets used and left out. e is free
   from 10 velocities beyond the zero points; the star's other catalogued planets enter as velocity signals; a K
   under 3σ gives the mass as an upper limit. In `system.mjs` each planet is fitted once, on the mission whose
   transit fit holds Rp/R★ best (`<host>/joint/`).
4. **Long baseline** (`baseline.mjs`, `baselineAnalysis` and `tidalQuality` in `src/core/survey.js`): every
   mission's times with the literature's of other data (`public/timing/`), a constant period against a changing
   one, robust to leaving out any one paper or season; a shrinking period under 5 d is a decay candidate with the
   Q′★ it would mean, any other curvature a period-change candidate (`<host>/baseline/`).
5. **Timing variations in the global fit** (`timingShifts`): each window is moved by its measured O−C where that is
   better than the smooth curve's scatter, else by a line plus two sinusoids fitted to the measured times (the terms
   of the timing table), never outside the measured span.
6. **A period from fewer than 15 times** is flagged as before (from 10) and marked provisional
   (`SURVEY_LIMITS.firmPeriodic`).

Checks: `test/surveyfit.test.mjs` (the joint fit against batman + radvel + scipy), `test/survey.test.mjs` (WASP-12 b's
decay against numpy and the published rates; injections), `test/sed.test.mjs` (the catalogues' rules); numbers in
`docs/guide/validation.md`, "The survey".

Since 2026-12-13 `systems.mjs --all --threads 4` has been running again (2,690 hosts were then still to do; 700 on 2026-12-23), with these stages
(log: `data-src/survey/logs/systems_batch.log`). The 998 hosts packed before have no star, joint fit or baseline in
their folders: `--redo` for them after the batch. On the page: the parameter table of a planet has the groups
"Transits and velocities" and "All published times" (`parameterRows`; `compile.mjs` reads `joint/` and `baseline/`);
the pilot files of WASP-12, WASP-148 and TOI-2202 in `public/survey/` carry them. Under the TESS O−C a second
figure, "All published times" (2026-12-13), draws every time of the baseline record against the line through all of
them, published times and each mission's apart, with the parabola of a changing period (labelled "not flagged" when it
is not); `compile.mjs` writes the record's `oc` rows for it. Seen in the browser on WASP-12 (227 times over 14.9 yr).
The per-host report (`figures.mjs`) does not draw it yet. The pilot's SED batch finished on 2026-12-13: 2,146 more
hosts fitted, 31 failed, 7,135 stars in the table; fits of crowded or reddened stars (OGLE-TR-56: 3,931 K against 6,050 K,
scatter 0.40 mag) are kept in the record but not used by the fits (`starFor` takes a radius only under 0.05 mag scatter).
Companions in the joint fit (2026-12-13): one enters as a velocity signal only with velocities of its own, 5 with a
conjunction time and 15 without (`JOINT_FIT_DEFAULTS`); TOI-2202 b then converges (K 92.3 ± 12.7 m/s, c left out and
said so). The batch's hosts from the 34th on use this rule; the 33 before were Kepler hosts, to be fitted again with the `--redo` pass.
The TOI pass per host (2026-12-13): `system.mjs --toi` measures ExoFOP's open candidates of the star with the planets
(the kept table `data-src/tess/toi/toi.csv` is copied into the host's folder, so no host fetches it again); the record and
the report mark each as a TESS candidate, not a confirmed planet. `systems.mjs --toi` runs the stars with open
candidates and no confirmed transiting planet (4,911 of the 5,064 candidates' stars; `--list --toi`), `--toi-known
--redo` the 42 hosts of the archive that carry one. Trial on TOI-1703 (three light curves): every stage ran, 1.9 min;
its 1,970 ppm transit went to the folded treatment, the fit is flagged grazing, no velocities. Not run on the sample:
after the confirmed hosts, about two weeks on four workers at the Kepler hosts' rate (TESS-only stars should be faster).
The per-host report now carries the long-baseline figure with its CSV (`baselineFigure`; drawn for WASP-12 b from the
stored record, not yet through a whole host with literature times).
The catalogue (2026-12-13): `tools/survey/catalogue.mjs` writes `data-src/systems/catalogue.csv` (66 columns, a row per
planet: ephemeris and where it comes from, the quoted fit, the star, K, mass and e or their upper limits, dP/dt, flags),
`catalogue.json` and `CATALOGUE.md`. On the hosts packed so far: 1,432 planets of 1,123 hosts, 1,292 with an ephemeris
(894 from measured times), 1,179 with a fit, 217 with a timing flag; 994 of the hosts are still version 0.1 (no star, no
velocities, no baseline), so those columns fill as the batch and the `--redo` pass go on. Run it after `--index` and
before publishing.
A page for every host (2026-12-14): `tools/survey/hostpage.mjs` writes `systems/<host>/page.json.gz` (about 50 kB), the
record the survey page reads, built by `compile.mjs` itself from the host's packed folder, so the pilot and the batch
share one mapping; `system.mjs --pack` writes it (`--skip page`), `hostpage.mjs --all` fills the hosts packed before.
The page shows one mission per host, the one with the most timed transits (`mission`), names the others and links the
host's folder; the long baseline carries every mission's times. `survey/?system=<host>` looks in the site's pilot
files, then in `systems/` of the data repository (`systems/index.json`), then in the pilot's `survey/site/`.
`&systemsbase=/data-src/systems/` reads the local copy on the dev server. Photometry of single transits is not fetched
for these hosts (it is in the host's archive). A shallow planet's fold is the one the host's report drew from the
stacked windows (`reportFold`); folding the few transits that could be timed gave twice the fitted depth (Kepler-1388
b: seven timed transits, −3,000 ppm against −1,545 in the fit) and is not done. From now on the pack keeps the shallow
records and stacked windows (`<mission>/shallow/`). Seen in the browser on Kepler-1388 from the local copy; not seen
from the data repository, which does not hold the page files until they are published.
Published on 2026-12-14: 1,150 hosts in `systems/` (397 new archives, 1.07 GB of release assets), `catalogue.csv`,
`index.json` and a page file per host. The checkout sent `*.json.gz` to Git LFS, so the raw address served a pointer:
`systems/**` is plain git now (`.gitattributes`, set by `publish_systems.mjs`). `survey/?system=HAT-P-7` then opened
from the published copy (Kepler, 206 transits, no console errors).
Published since by the batch: 1,650 hosts on 2026-12-14 and 2,997 on 2026-12-23 (`systems/index.json` lists 3,003
hosts, 4,057 planets; six of them have no release archive). Hosts packed after the last publish exist only in the
batch machine's `data-src/systems/` until `publish_systems.mjs` runs again.
One planet in several missions (2026-12-14): `buildProblem` takes a passband per segment (`segments[s].band`, limb
darkening `ld0@band2` …; plain transits only), `globalFit` other missions' products (`also`), and
`tools/survey/multifit.mjs` fits a planet's TESS, Kepler and K2 transits together when two or more missions have a fit
of its own windows (`system.mjs` stage `multi`, `<host>/multi/`, `--skip multi`; the catalogue quotes it as "K2+TESS"
when its Rp/R★ interval is the narrowest). One Rp/R★ for all bands: each mission's own value is kept beside it and a
difference over 3σ is a warning (another star's light in one aperture, spots). Checks in docs/guide/validation.md;
K2-237 b: K2 0.1193 ± 0.0010 and TESS 0.1174 ± 0.0011 alone (1.3σ apart), together 0.11899 +0.00090 −0.00085,
P ± 2.1e-7 d, converged in 14 min. Among the hosts packed so far 41 planets qualify; they get it in the `--redo` pass.
The survey page shows it as a group of the planet's parameter table, "K2 and TESS in one fit" (`parameterRows`; `compile.mjs` reads `multi/`, `hostpage.mjs` copies it): period, T0, the common Rp/R★ with each mission's own beside it and their distance in σ, b, i, a/R★, T14 and limb darkening per band. Checked in the browser on K2-237 b's page file (2026-12-13); page files packed before this lack the group until the `--redo` pass.

### Still to build

- **Search at the predicted companion**, first step built (2026-12-14): `companionWindows` (`src/core/followup.js`)
  reads each group of the timing table against the residual search of the same star: the share of the group's periods
  the search tested, the largest dip of the cleaned periodogram there judged against the strongest dip of the light
  curve upside down, the depth and radius found at SNR 7.1, and the impact parameter of a coplanar companion.
  `compile.mjs` puts it on each group (`seen`), the page's companion table shows it in two columns. Kepler-18: the
  group of c nearest to d and the group of d nearest to c are the known partner's own range (not tested); every other
  group's largest dip is 4.4 to 5.6 against a noise of 7.7, and a transiting companion over 0.5 to 0.65 R⊕ would have
  been found inside 20 d. Not built: a fold that follows the companion's own timing variation (the limit assumes
  transits on a line), and limits beyond the periods of the record's `limits`.
- **Several planets of one star in one light-curve fit** (now: each planet with the others' transits divided out).
- **Planning with timing variations**: a fitted N-body session's `predictTransitTimes` for the survey's systems;
  the periodic term of O−C is not extrapolated without one.
- **Unconverged fits again with more time**: of the packed hosts' fits, 61 of 678 fits of single transits and 14 of 627 stacked fits did not converge (`audit.mjs`, 2026-12-13), nearly all at the 900 s limit and nearly all from version 0.1, before one-minute data were binned; after the `--stale` pass, the ones left get `--hosts … --redo --max-seconds 3600`. Three have a likelihood flat over the prior (one to five windows with no transit in them): reported as not converged, nothing to rerun.
- **Release**: a tagged release of the data repository with a DOI. (The Search page's detail panel shows a planet's row of the survey catalogue, "ESL survey", with the link to its system page: `readCatalogue` / `catalogueSummary` in `src/core/surveycatalogue.js`, read from the data repository's `systems/catalogue.json` when a row is first opened; checked in the browser on HAT-P-7 b, 2026-12-13. The survey's numbers are not columns of the table yet.)

### Order of the run

1. The new bands over 200 hosts (`stars.mjs --more`, 2026-12-12, `data-src/survey/stars_calibration_more.json`; 197
   clean fits): none enters the fits. Observed minus model, median and scatter in mag: APASS B −0.056 (0.083),
   V −0.050 (0.037), g −0.063 (0.053), r −0.035 (0.042), i −0.066 (0.045); Gaia's synthetic Johnson B −0.053 (0.039),
   V +0.017 (0.014), SDSS u +0.003 (0.125), g −0.053 (0.018), r −0.025 (0.019), i −0.035 (0.010), z −0.044 (0.011);
   GALEX NUV +0.22 (0.60; 72 stars). The fitted bands lie within 0.022 mag. The synthetic g, i and z sit 0.04 to
   0.05 mag from the models with a scatter of 0.01 to 0.02: an offset of the scale (ours or theirs), not noise, and not
   understood yet; APASS repeats it with three times the scatter. Until it is, they are listed on the page and in
   the products with the model's value, and the star's parameters come from Gaia, 2MASS, WISE W1 and W2 and Tycho-2
   as before. Pan-STARRS1 had no star faint enough in the sample.
2. Benchmarks in `docs/guide/validation.md` against published values: WASP-12 b and WASP-4 b (decay), HD 80606 b
   (eccentric), WASP-148 and TOI-2202 (velocities, timing), Kepler-9 and HAT-P-7 (Kepler).
3. `systems.mjs --all --redo` over the 3,703 hosts (2 to 40 min a host, six at a time: about two weeks; the joint fit
   adds up to 30 min for a host with useful velocities), then `--index` and `publish_systems.mjs`.
4. The flagged systems by hand: table estimate, the search at the predicted companion, an N-body fit.
5. The page, the planner, the release.
6. TOIs with the same command (`--toi` products; candidates stay marked as candidates).

## Next steps

- One folder per host with every mission (2026-12-10, `tools/survey/system.mjs`): the layout proposed for the data
  repository is `systems/<host>/` with `system.json` (everything the report says, as numbers), `report.md`,
  `times.csv` (every mid-time, all missions), `timing/<planet>.json` (the joint O − C analysis), `figures/` (SVG and
  the folds' CSV) and per mission `<mission>/products/<planet>.json.gz` (the timing product: windows and times),
  `<mission>/fit/`, `<mission>/timing/`, `<mission>/residual.json` and `<mission>/lightcurve.csv.gz` (the prepared light curve; raw FITS
  stay at MAST). Three hosts have been run (`--pack`: HAT-P-7 22 MB, Kepler-9 16 MB, WASP-47 2.4 MB; the
  windows of the timing products and the short-cadence light curve are most of it). Nothing is published: the owner looks at the three first. Then:
  the host list for Kepler and K2, the batch (`tools/survey/systems.mjs --all`, started 2026-12-10: 2 to 40 min a host, six at a time,
  about two weeks; `--list` says where it is), then `--index` and the store's publication (not decided: plain git
  for the small files, release assets or LFS for products and light curves).

- Transit mid-times into the tally and the data repository (step 1 above); the Timing tab reads them.
- TESS is counted and sized (above); the pipeline runs on four planets (`docs/guide/validation.md`, "Our own TESS
  times"). Next: choose the store, then the full batch (about 13 h in one process; `--shard` to split it). Kepler, K2 and CHEOPS counts still to do.
- Format version 2 of the tally (per-kind records) once a third kind is added; `readTally` reads both.
- The first survey release: archive-RV orbits of every planet with at least 50 distinct velocities (1,063
  planets by the current tally; 403 with 200 or more), from the batch script, with its session files.
