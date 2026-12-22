# Licences and crawlers

## The code

MIT: use it, change it and share it, and keep the copyright notice ([LICENSE](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/LICENSE)). Every source file names its licence at its top. Libraries built into the site ([three.js](https://github.com/mrdoob/three.js), [satellite.js](https://github.com/shashwatak/satellite-js)) keep their own.

Please also [cite](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/CITATION.cff) the software and the papers of the methods you used.

## The data

The MIT licence does not cover other people's data. Each set keeps the terms of its source, and "none stated" means we found no licence, not that there are no conditions.

| Where | From | Terms |
| --- | --- | --- |
| `public/opacity/`, molecules | ExoMol, ExoMolOP | CC BY-SA 4.0 |
| `public/opacity/`, collision-induced pairs | HITRAN | none stated |
| `public/rotation/` | Gaia DR4 | CC BY-NC 3.0 IGO: **non-commercial**, with credit |
| `public/stellar/xp_dr3_sampling.json` | Gaia DR3 | CC BY-SA 3.0 IGO |
| `public/stellar/phoenix.esls`, `src/data/ld_*.js` | PHOENIX models (Husser et al. 2013) | none stated |
| `public/chem/` | computed with FastChem and its constants | FastChem is GPL-3.0 |
| `src/core/optical.js` | tholin constants (Khare et al. 1984) from the LX-MIE repository | that repository is GPL-3.0 |
| `src/core/passbands.js` | SVO Filter Profile Service | free use with acknowledgement |
| `public/climate/` | ERA5 through Open-Meteo; NASA POWER | CC BY 4.0; public domain |
| `public/sky/` | d3-celestial | BSD 3-Clause, (c) 2015 Olaf Frohn |
| `public/catalog/`, `public/catalog-table/` | NASA Exoplanet Archive | use with its acknowledgement |
| `public/catalog-eu/` | exoplanet.eu | CC BY 4.0 |
| `public/rv/` | DACE, CARMENES, Gaia DR4, NASA Exoplanet Archive, single papers | each archive's own; Gaia DR4 as above |
| `public/timing/` | VizieR catalogues, NASA Exoplanet Archive, our TESS times | CDS terms for VizieR |
| `public/photometry/`, `public/examples/` | EXOTIC samples, TESS, Kepler, Spitzer, published tables | see [Worked examples](./examples), one by one |
| `public/survey/`, `public/nbody/`, `public/ml/` | computed by this project | MIT, as the code |

`public/esl-catalog/` merges the two catalogues, so the terms of both apply. The acknowledgements each archive asks for are in the [data repository's README](https://github.com/pearsonkyle/Exoplanet-Science-Lab-data#credit). If you hold rights in something here and see it described wrongly, please [open an issue](https://github.com/pearsonkyle/Exoplanet-Science-Lab/issues).

## Crawlers, scrapers and AI systems

Please do not crawl or scrape the website in bulk. It runs on free hosting, and everything it shows is in two public repositories, complete and with its sources:

```sh
git clone https://github.com/pearsonkyle/Exoplanet-Science-Lab.git
GIT_LFS_SKIP_SMUDGE=1 git clone https://github.com/pearsonkyle/Exoplanet-Science-Lab-data.git   # without the large files
```

What the site does about it:

- **`robots.txt`** closes the data folders to every crawler and the whole site to crawlers that collect text for AI models or AI search. Search engines may index the pages.
- **[`llms.txt`](https://exoplanet.science/llms.txt)** and a short note in every page ask the same of an AI system that reads them. The note is addressed openly: it asks a bulk collector to stop and clone, and asks an assistant that is helping one person to carry on and link to the page.

These are requests. The site is served by GitHub Pages, which cannot turn a program away, so a crawler that ignores them still gets the pages. The licence also stays what it is: MIT allows any use of the code, including by AI developers. What we ask is that you take it from the repository.
