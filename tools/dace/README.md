# Offline copy of DACE's public radial velocities

`clone_dace.py` downloads every public radial-velocity time series that the
[Data & Analysis Center for Exoplanets (DACE)](https://dace.unige.ch) at the University of
Geneva serves to anonymous users, one file per target, into `data-src/dace/`
(git-ignored). No account or API key is read or sent; rows that need a key are not visible
to it and are not downloaded.

The data belong to the observers who took them and the teams who reduced them. DACE is the
distributor. Anything made from this copy must carry the acknowledgement below and cite the
original data papers (see "Credit").

## Running it

```sh
python3 -m venv .venv-dace
.venv-dace/bin/pip install requests        # dace-query (GPL-3) is not needed; it was only read to find the endpoints
.venv-dace/bin/python -I tools/dace/clone_dace.py all      # index, then every target, then index.json
```

The full run (December 2026): the index takes about 15 minutes (39 pages of 10 000 frames,
11 MB); the fetch about 8 to 11 hours for 10 950 targets at `--sleep 2` (most targets 2 to 3 s,
tau Cet 37 s) and about 0.5 GB of gzipped JSON (roughly 0.8 kB per frame).

Stop with Ctrl-C (it finishes the current request); run the same command again to resume.
Other forms:

| Command | Does |
|---|---|
| `clone_dace.py index` | only the raw-frame catalogue (`frames/`), the source of the target list |
| `clone_dace.py fetch --limit 5` | the next 5 targets not yet saved |
| `clone_dace.py fetch --order frames` | most observed targets first |
| `clone_dace.py fetch --targets HD40307 HD217014` | given names only (resolved by DACE) |
| `clone_dace.py fetch --targets-file names.txt` | add names that have no raw frames (publication-only stars) |
| `clone_dace.py fetch --retry-missing` | try again the names that gave 404 or an error |
| `clone_dace.py index-file` | rebuild `index.json` / `index.csv` from what is on disk |

Requests are sequential, at least `--sleep` seconds apart (default 2), with a User-Agent naming a
generic research client. Failures are retried five times with backoff (10 s, 30 s, 90 s, ...,
honouring `Retry-After`); five targets failing in a row stop the run with exit code 2.

## What it asks the server

Base URL (from dace-query 3.0.2's `config.ini`): `https://spectroscopy-webapp-pg.obsuksprd2.unige.ch/`.
All calls are `GET` with `Accept: application/json` and query parameters `limit`, `filters`
(JSON) and `sort` (JSON).

- `search/` lists raw frames (one row per exposure, independent of DRS). The index phase
  filters `has_rv = true` and pages by `obs_start_mjd` ascending (the API has no offset);
  frames without a start time (NaN) come in a final page. Each page is saved as
  `frames/page-NNNNN.json.gz` with every column the API returns (target name resolved by
  SIMBAD, header name, coordinates, instrument, programme, file name, start MJD UTC, ...).
- `target/<name>/timeseries/radial-velocities` returns all RV rows of a target. The fetch phase
  sends no filters, so it gets every instrument, every DRS version and every RV source
  (standard CCF, telluric-corrected, sky-subtracted, publications, and SBART/LBL where public).
  `limit` is not applied by this endpoint (tau Cet returns 36 816 rows).
  A name DACE cannot resolve costs about 60 s before the 404; the fetch phase uses DACE's own
  resolved names from `search/`, then the FITS-header name.
- `drs` lists the DRS versions; not needed for the copy.

The responses carry `Access-Control-Allow-Origin: *`, so a page in a browser could call the
same endpoints directly.

## What it writes (`data-src/dace/`)

- `targets/<name>__<hash>.json.gz`: `{"meta": {...}, "response": <the API answer unchanged>}`.
  `response.parameters` is DACE's column list, each with `variableName`, `label`, `unit`,
  `description` and its values. `load_target(path)` in `clone_dace.py` turns it into columns.
  `meta` has the query name and URL, fetch time, row count, series counts and bibcodes.
- `frames/page-*.json.gz`: the raw-frame catalogue (above).
- `fetch.jsonl`: one line per target attempted (status `ok`, `no_rv` or `http_<code>`).
- `index.json`, `index.csv`: every target with coordinates, frame and RV counts, instruments
  and file. `clone.log`: everything printed.

## The columns

90 columns per row. The main ones:

| Column | Meaning |
|---|---|
| `rjd` | BJD − 2 400 000 (not MJD). For the current DRSs (HARPS 3.3.6, ESPRESSO 3.3.10, CORALIE 3.3.12) it is **BJD_TDB**: it matches BJD_TDB computed from the file's start time + texp/2 to within a few seconds, and is 64–66 s (TT − UTC) later than BJD_UTC. The old CORALIE DRS (0.3.x) is **BJD_UTC** (same exposures differ by TT − UTC). Publication rows (`PUB`) carry whatever the paper used. |
| `rv`, `rv_err` | m/s. Absolute for DRS rows, often relative (around zero) for publication rows. |
| `instrument_name` | instrument and hardware era, one zero point each (below) |
| `ins_mode` | e.g. `HARPS`, `EGGS`, `SINGLEHR11`, `HR`, `HRc` |
| `version_major/minor/patch`, `rv_extraction_method` | DRS version, written `DRS-X.Y.Z-METHOD`; `DRS-0.0.0-PUB` is a publication |
| `source_product_file_ext` | RV source: `POSTDRS_A` standard CCF, `POSTDRS_TELL_CORR_A` telluric-corrected, `POSTDRS_SKYSUB_A` sky-subtracted, `SBART`, `LBL_A`, `PUB` |
| `is_latest_drs` | latest DRS for this instrument and extraction method |
| `drs_qc` | DRS quality check passed |
| `spectro_sn10` ... `spectro_sn60` | S/N at orders 10 ... 60 |
| `ccf_fwhm`, `ccf_contrast`, `ccf_bispan` (+ `_err`) | CCF shape |
| `spectro_smw`, `spectro_rhk`, `spectro_halpha`, `spectro_na`, `spectro_ca` (+ fluxes, `_err`) | activity indicators |
| `cal_berv` (km/s), `cal_drift_rv`, `cal_drift_noise`, `cal_therror` | calibration |
| `spectrum_id`, `file_rootname`, `texp`, `program_code`, `date_night` | the exposure |
| `pub_bibcode`, `pub_reference` | the paper, for publication rows |
| `status_public` | public on DACE (always true in this copy) |

### Instruments and zero points

DACE splits instruments at hardware changes so that each `instrument_name` has its own zero
point: `HARPS03` (2003 to the fibre change of May 2015) and `HARPS15` (after it); `CORALIE98`,
`CORALIE07` (2007 upgrade), `CORALIE14` (2014 upgrade) and `CORALIE24` (2024); `ESPRESSO18` and
`ESPRESSO19` (fibre link change, mid-2019); `HARPN`. In December 2026 the public frames with RVs
were HARPS03 234 453, HARPS15 74 949, ESPRESSO19 25 378, CORALIE07 10 893, CORALIE98 10 152,
ESPRESSO18 7 869, HARPN 5 425, CORALIE14 5 204, CORALIE24 352 (374 675 frames, 10 950 targets;
few public frames after January 2023). The DRS list also names NIRPS, SOPHIE and CARMENES
(SBART, SERVAL, RACCOON, SHAQ), but no public frame with RVs from them was found. Publication
rows have instrument names of their own (`HARPS`, `CORALIE`, `ELODIE`, `HAMILTON`, `HIRES`,
`HIRES-PRE04`, `HIRES-POST04`, `APF`, `UCLES`, `CORAVEL`, ...). Fit one offset (and jitter) per
`instrument_name` and per DRS version; never mix DRS versions in one offset.

### Duplicates

The same exposure appears several times:

- once per RV source (standard and telluric-corrected rows share `spectrum_id`);
- once per DRS version (CORALIE has both 0.3.x and 3.3.12);
- in publications as well as in DRS rows (e.g. HD 40307: 129 `HARPS` rows from Mayor et al.
  2009 and the same nights in `HARPS03`), and in several publications (51 Peg's Lick
  `HAMILTON` velocities in Marcy 1997, Butler 2006, Fischer 2014 and Rosenthal 2021; its ELODIE
  velocities from TACOS and Naef 2004). Publication rows have no `spectrum_id`.

For one series per instrument take `source_product_file_ext == "POSTDRS_A"` and
`is_latest_drs`, and add publication rows only for instruments without DRS rows, one paper
each.

### Quality filters

dace-query's documentation (which predates the column renames) suggests
`0 < rv_err < 20` m/s, `drs_qc` true, and S/N at order 50 above 20 or missing
(`spectro_sn50` in 3.0). The copy keeps every row; filter when reading.

## Credit

Every use of these data should say:

> This publication makes use of The Data & Analysis Center for Exoplanets (DACE), which is a
> facility based at the University of Geneva (CH) dedicated to extrasolar planets data
> visualisation, exchange and analysis. DACE is a platform of the Swiss National Centre of
> Competence in Research (NCCR) PlanetS, federating the Swiss expertise in Exoplanet research.
> The DACE platform is available at https://dace.unige.ch.

and cite the papers the velocities come from: `pub_bibcode` for publication rows, and for DRS
rows the instrument papers and the programmes in `program_code` (ESO archive data carry ESO's
own acknowledgement requirement). `index.json` repeats the acknowledgement and lists each
target's bibcodes.

## Limits

- Targets are found from raw frames. A star that DACE has only from publications (e.g. Lick,
  Keck or APF velocities with no HARPS/CORALIE/ESPRESSO frame) is not listed by `search/`; add
  such names with `--targets-file` (for example the host names of the NASA Exoplanet Archive).
- The same star may be saved twice if it is fetched under two names (`--targets HD40307` and the
  enumerated `HD 40307`); `meta.target_ids` identifies the DACE target.
- DACE's old backend (dace-query < 3.0) receives no data after September 2026 and was not
  reachable (503) when this was written; only the 3.0 backend is used.
