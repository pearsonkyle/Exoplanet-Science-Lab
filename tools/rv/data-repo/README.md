# Exoplanet Science Lab: data

Two kinds of data, kept so the site can be rebuilt if a service changes or goes away.

**In git (this branch), with Git LFS:** raw copies of public radial-velocity archives, the catalogue snapshots and the inputs of the per-planet archive tally, refreshed monthly by
[Exoplanet Science Lab](https://github.com/pearsonkyle/Exoplanet-Science-Lab)'s workflow
`.github/workflows/archives.yml` (`tools/rv/refresh.mjs`). The calibrated bundles the site reads are built from these
files and live in that repository's `public/rv/`. `MANIFEST.json` says what the last refresh fetched and built.

| Folder | What | From |
|---|---|---|
| `dace/` | every public RV time series DACE serves (`targets/*.json.gz`: the API answer unchanged), the frame index (`frames/`), `fetch.jsonl`, `index.csv` | [DACE](https://dace.unige.ch), University of Geneva |
| `nea-rv/` | the NASA Exoplanet Archive's published RV tables (`tbl/`), its host table, star positions | [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/docs/rv.html) |
| `carmenes/` | CARMENES DR1, one file per star (`csv/`), the star list | [CARMENES archive at CAB](http://carmenes.cab.inta-csic.es/gto/jsp/dr1Public.jsp) |
| `gaia-rv/` | Gaia DR4 RVS epoch velocities of planet hosts (`epoch/`), DR3 → DR4 ids | [Gaia archive](https://gea.esac.esa.int/archive/) |
| `catalogs/<YYYY-MM>/` | the monthly catalogue snapshots, gzipped as downloaded: the NASA archive's `ps` (every reference), `pscomppars` and TOI tables, and exoplanet.eu's CSV | [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/), [exoplanet.eu](https://exoplanet.eu) |
| `timing/` | published mid-transit times as downloaded: VizieR tables of Ivshina & Winn 2022, Wang et al. 2024 and Holczer et al. 2016, the NASA archive's `pl_tranmid` of every paper and its KOI names | VizieR (CDS), NASA Exoplanet Archive |
| `tess/` | the ESL TESS timing survey: `esl_tess_times.csv` (every mid-transit time we measured, BJD_TDB), `products/<planet>.json.gz` (shape, times with diagnostics, the flattened flux of each transit window; `products/index.json` lists them with SHA-256), MAST's inventory of TESS light curves per host. `products/` and the CSV are plain git so the site can read them from raw.githubusercontent.com | our reduction of TESS light curves from [MAST](https://archive.stsci.edu/missions-and-data/tess) |
| `tally/` | what the per-planet archive tally counted from: each VizieR RV catalogue's star names, times and positions, ESO's HARPS catalogue grouped by star, the NASA archive's spectra table | VizieR (CDS), ESO, NASA Exoplanet Archive |

Large files are stored with Git LFS (`.gitattributes`), except `tess/products/`, which the site fetches directly. Clone with `git lfs install` first, or
`GIT_LFS_SKIP_SMUDGE=1 git clone ...` to get the small files only.

**In the releases (`sources-<date>`):** the source files the site's build tools read and that do not change: ExoMolOP
opacity tables, FastChem's constants, tholin optical constants, SVO passbands, CALSPEC standards, Gaia XP sampling
matrices, the JWST files of a test, and others. Each release's notes list every source with its licence and what to
cite; `SOURCES.json` lists every file with its SHA-256. In the app repository, `node tools/data/sources.mjs fetch`
downloads them into place. A source unchanged since an earlier release keeps its assets there.

## Credit

For the release assets, see each release's notes. For the archive copies: the data belong to the observers and the teams that reduced them; these are copies kept so the community has them
if a service changes or goes down. Cite the paper of each data set (in the files: `pub_bibcode` in DACE, `\BIBCODE`
in the NASA tables) and give each archive's acknowledgement:

- DACE: "This publication makes use of The Data & Analysis Center for Exoplanets (DACE), which is a facility based at
  the University of Geneva (CH) dedicated to extrasolar planets data visualisation, exchange and analysis. DACE is a
  platform of the Swiss National Centre of Competence in Research (NCCR) PlanetS, federating the Swiss expertise in
  Exoplanet research. The DACE platform is available at https://dace.unige.ch."
- CARMENES: "Based on data from the CARMENES data archive at CAB (CSIC-INTA). The CARMENES archive is part of the
  Spanish Virtual Observatory project (http://svo.cab.inta-csic.es), funded by MCIN/AEI/10.13039/501100011033 through
  grant PID2023-146210NB-I00." and Ribas et al. 2023, A&A 670, A139.
- Gaia: "This work has made use of data from the European Space Agency (ESA) mission Gaia
  (https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium (DPAC,
  https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the DPAC has been provided by national
  institutions, in particular the institutions participating in the Gaia Multilateral Agreement."
- TESS (the `tess/` products): "This paper includes data collected by the TESS mission. Funding for the TESS mission
  is provided by NASA's Science Mission Directorate." The light curves are from MAST (SPOC, TESS-SPOC and QLP, named in
  each product's `files`); cite their pipelines (Jenkins et al. 2016; Caldwell et al. 2020; Huang et al. 2020).
- NASA Exoplanet Archive: "This research has made use of the NASA Exoplanet Archive, which is operated by the
  California Institute of Technology, under contract with the National Aeronautics and Space Administration under
  the Exoplanet Exploration Program."

The licences are each archive's own; nothing here is relicensed.
