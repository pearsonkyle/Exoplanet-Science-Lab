# The data repository

[`pearsonkyle/Exoplanet-Science-Lab-data`](https://github.com/pearsonkyle/Exoplanet-Science-Lab-data) keeps copies
of everything the site is built from that lives on someone else's server. It holds two kinds of data, stored two ways,
because GitHub charges for them differently:

| What | Changes | Stored as | Tool |
|---|---|---|---|
| Archive copies: DACE, NASA Exoplanet Archive RV tables, CARMENES DR1, Gaia DR4 RV epochs (`data-src/{dace,nea-rv,carmenes,gaia-rv}`) | monthly | git history, large files in Git LFS | `tools/rv/init_data_repo.sh` once, then `.github/workflows/archives.yml` |
| The ESL survey's results (`data-src/survey/site`: one file per star, the index, planning ephemerides; the stages' CSV tables) and the TTV table (`data-src/nbody/ttv_table.eslt` and `ttv_table_ecc.eslt`, copies of `public/nbody/`) | after a survey batch; after the table is rebuilt | plain git (the survey page reads a system the site lacks from raw.githubusercontent.com) | `node tools/survey/compile.mjs` (no `--tics`: every star, into `data-src/survey/site`), `cp public/nbody/ttv_table.eslt data-src/nbody/`, then commit and push in `data-src/` |
| The ESL TESS survey (`data-src/tess`): our mid-transit times and per-planet products (`products/*.json.gz`, ~0.2 GB for the full survey), MAST's inventories | after each survey run | plain git for `products/` and the times (the site fetches them from raw.githubusercontent.com; LFS would serve pointers), LFS for the inventories | `node tools/tess/pack_products.mjs`, then the same push |
| The ESL survey on every mission (`data-src/systems`: one folder per host; reports, times, fits, figures) and, per host, its timing products, light curves and residual searches | while the batch runs, then after reruns | plain git for the small files (about 50 kB a host); one `<host>.tar` per host as release assets `systems-0` … `systems-7` (`systems/assets.json` has the SHA-256) | `node tools/survey/publish_systems.mjs` (`fetch "<host>"` for one archive) |
| Source files of the build tools: ExoMolOP, HITRAN CIA, FastChem, tholin, Verner, PHOENIX (LDTK cache), SVO passbands, CALSPEC, Gaia XP sampling matrices, the JWST files of a test | rarely | release assets (`sources-<date>`) | `node tools/data/sources.mjs` |

Git LFS on a free account has 10 GiB of storage and 10 GiB of downloads a month. The archive copies come to about
2 GB once DACE's clone is complete. Release assets have no total quota (each file under 2 GiB), so the 7 GB of
source files go there; the ExoMol files alone would use most of the LFS storage. What the site serves
(`public/opacity/`, `public/chem/`, `public/stellar/`, `public/rv/`) stays in this repository: GitHub Pages serves
the app from here, and the offline service worker needs the files on the same site.

## Source files: `tools/data/sources.mjs`

The catalogue is [`sources.json`](./sources.json): for each source, where it lives (`data-src/...`, `~/.ldtk`,
`test/data/jwst`), its origin, licence and what to cite, which tool reads it, and `redistribute`:

- `yes`: the licence or terms allow copies (CC BY-SA, GPL-3.0, public STScI and MAST data, Gaia's CC BY-SA IGO).
- `check`: no licence stated (HITRAN CIA, Verner's `phfit2.f`, the PHOENIX spectra). These are left out until you
  decide and name them with `--include`. Once published, a source stays in later releases.

```bash
node tools/data/sources.mjs status                  # what is here, its size, what is released
node tools/data/sources.mjs publish --dry-run       # pack into $TMPDIR/esl-sources/<tag>, upload nothing
node tools/data/sources.mjs publish                 # create sources-<today> on the data repository (needs gh)
node tools/data/sources.mjs publish --include hitran-cia,phoenix-ldtk   # after deciding their terms
node tools/data/sources.mjs fetch                   # everything, into place, SHA-256 checked (no login)
node tools/data/sources.mjs fetch exomol-ktables hitran-cia             # only what build_opacity.py needs
```

A folder is packed into one `.tar.gz`. Large files (ExoMol, JWST) become one asset each, uploaded straight from
where they are. A source whose files are unchanged since the last release is not uploaded again: the new release's
`SOURCES.json` points at the release that holds it, so any release is complete. An interrupted upload continues
when `publish` is run again with the same `--tag`. `fetch` skips files that already match, and its downloads
are retried three times.

Run `publish` by hand when a source changes: a new ExoMol molecule, new passbands, a CALSPEC update. Nothing here runs
it on a schedule, since these files do not change on their own.

## Archive copies: the monthly workflow

`.github/workflows/archives.yml` runs at 04:17 UTC on the 2nd of every month, and by hand from the Actions tab
(*Run workflow*: hours for DACE, archives to skip). It checks out the data repository into `data-src/`. The LFS
objects are kept in the Actions cache, so a run downloads only what changed. It then runs `tools/rv/refresh.mjs`
(fetch what is new, within a time budget; rebuild the bundles; test them), pushes the raw copies back (also after a
partial run, since every fetch resumes), and opens a pull request with the new `public/rv/` here when the tests pass.

## Setting it up (once)

1. **Wait for the DACE clone to finish** (`tail data-src/dace/run.out`). `init_data_repo.sh` refuses to start while
   `clone_dace.py` runs.
2. **Push the archive copies:**
   ```bash
   sh tools/rv/init_data_repo.sh https://github.com/pearsonkyle/Exoplanet-Science-Lab-data.git
   ```
   This uploads about 2 GB to LFS. `data-src/` is then a clone of the data repository. Its `.gitignore` is an
   allowlist, so the source folders next to the archive copies are never committed.
3. **Publish the source files** (about 6 GB, an hour or two of upload): `node tools/data/sources.mjs publish`. You
   can do this any time, even before step 2.
4. **Give the workflow access to the data repository.** Create a fine-grained personal access token at
   github.com → Settings → Developer settings → Fine-grained tokens:
   - repository access: only `Exoplanet-Science-Lab-data`;
   - permission: Contents read and write;
   - expiry: up to a year (note the date).

   Add it to *this* repository as an Actions secret named `ARCHIVE_DATA_TOKEN`:
   ```bash
   gh secret set ARCHIVE_DATA_TOKEN --repo pearsonkyle/Exoplanet-Science-Lab
   ```
5. **Let the workflow open pull requests:** this repository → Settings → Actions → General → Workflow permissions:
   tick *Allow GitHub Actions to create and approve pull requests*.
6. **Watch the LFS budget:** github.com → Settings → Billing → Usage, under Git LFS. To be safe from charges,
   leave no payment method on file or set a $0 budget; LFS then stops for the month instead of billing.
7. **Run it once by hand:** Actions → *Archive copies (monthly)* → *Run workflow*. Check that the data repository
   gets a commit and that a pull request appears here.

### After setting it up

- A pull request opened by the workflow does not trigger CI (GitHub's rule for its own token). Run the checks on it
  from the Actions tab, or merge on the strength of the bundle test the workflow already ran.
- Renew the token before it expires. A run with an expired token fails at its first step.
- Pages deploys only when the pull request is merged into `main`.
- `public/rv/dace/` grows to a few tens of MB once the clone is complete, and every monthly pull request rewrites the
  shards that changed. If this repository's history grows too fast, the bundle could be served from the data
  repository's releases instead (not done: the service worker would then need a second site).
