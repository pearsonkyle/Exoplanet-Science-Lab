# Radial-velocity bundles kept with the site

Archives that a browser cannot ask (no CORS header, or only through a service like DataLink), or that the owner wants
backed up, are copied into `public/rv/<id>/`: an `index.json` (every star: name, RA, Dec at 2016.0, shard, number of
points, proper motion) and shards `s<k>.json` of about 250 kB. `bundleSearch` in `src/core/rvsources.js` reads them
(the service worker caches them for offline use). Every set is calibrated before it is written: times BJD_TDB,
velocities and errors in m/s, one set per zero point, notes saying what was done, the paper it comes from.

| Bundle | Builder | Source files (`data-src/`, ignored) | Size |
|---|---|---|---|
| `nea` | `build_nea.mjs` | `nea-rv/`: the NASA Exoplanet Archive's 1,071 RV tables (`wget_RADIAL.bat`), its hosts (`hosts.csv`), Sesame positions of the other stars (`nea_positions.py`) | 1.3 MB |
| `carmenes` | `build_carmenes.mjs` | `carmenes/`: VizieR J/A+A/670/A139 table 1, one DR1 file per star from the CAB archive | 0.6 MB |
| `gaia` | `build_gaia.mjs` (`fetch` first) | `gaia-rv/`: DR3 → DR4 ids (TAP), epoch files from DataLink or, with `fetch --bulk`, from the bulk repository's VOParquet files by HTTP range (`gaia_bulk.mjs`) | see `index.json` |
| `dace` | `build_dace.mjs` | `dace/`: the clone of `tools/dace/clone_dace.py` | see `index.json` |

Each builder writes `data-src/<dir>/stars.csv`; `python3 -I tools/rv/gaia_pm.py <dir>/stars.csv <dir>/gaia.csv`
then finds every star's Gaia DR3 source (the brightest within 3″ of its 1990-2035 track) and the builder, run again,
uses its position and proper motion. Order for a full rebuild: nea, carmenes (then their `gaia_pm.py`), gaia, dace.

Tests: `test/rvbundle.test.mjs` (format, cone with proper motion, each builder's parser and calibrations on saved
rows, GJ 436 b from CARMENES, DACE time scales against ESO and VizieR, the shipped NASA bundle).

Credit: each set keeps its paper (`reference`, `bibcode`); a bundle's `about.credit` is the acknowledgement its archive
asks for (DACE, CARMENES, Gaia), shown under the search results and returned by the API.

Backup and monthly refresh: the raw copies live in the data repository with Git LFS, kept current by
`.github/workflows/archives.yml` (`refresh.mjs`); set-up and quotas in `tools/data/README.md`. The same run takes the
monthly catalogue snapshots (`tools/build_esl_catalog.py`, raw CSVs kept as `data-src/catalogs/<YYYY-MM>/`) and rebuilds
the per-planet archive tally (`tools/archive/build_tally.mjs` → `public/archive/tally.json`, inputs in `data-src/tally/`);
`--skip catalogs,tally` leaves them out.

## Tables of single papers (`papers`)

`node tools/rv/build_papers.mjs [--offline]` writes `public/rv/papers/` from the VizieR tables listed in its
`PAPERS` (one table of one catalogue for one star, with its columns, time frame and units written out from the
catalogue's ReadMe); the answers are cached in `data-src/rv-papers/` (source `rv-papers` of the data repository).
First entry: WASP-148, J/A+A/640/A32 table 2 (116 SOPHIE velocities, BJD_UTC − 2450000 and km/s in the table,
BJD_TDB and m/s in the bundle). Checked by `test/rvbundle.test.mjs`.
