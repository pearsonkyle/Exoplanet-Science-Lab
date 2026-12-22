# Contributing

Exoplanet Science Lab is open source and kept up by the people who use it. Corrections, data, code and questions are all welcome.

- **Something is wrong or missing:** open an [issue](https://github.com/pearsonkyle/Exoplanet-Science-Lab/issues). For a wrong number, say where it is shown and what the reference gives.
- **A change:** fork, branch, and open a pull request against `main`. Small ones can come directly; for a new model or page, open an issue first.
- **A security problem:** see [SECURITY.md](SECURITY.md), not a public issue.

## Before a pull request

```sh
npm install
node tools/licence/headers.mjs      # adds the licence lines to new files
npm run build
node test/<suite>.test.mjs          # the suites your change touches; npm test runs all of them
```

- Science code goes in `src/core/` and comes with a test against an independent reference: an analytic limit, another code, or a published value.
- Report numbers with their check, and say so where something could not be compared.
- New data need their source and its terms in [Licences and crawlers](docs/guide/licences.md).

More in [Development and tests](docs/guide/development.md). By contributing you agree that your work is published under the repository's [licence](LICENSE): MIT with the attribution condition.

## AI-assisted work

It is welcome; much of this project was written that way. Please read and run what you submit, and say what was checked. To give a model or an agent the project, clone the repository: please do not crawl the website.
