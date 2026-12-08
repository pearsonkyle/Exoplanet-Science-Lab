# Hosting and custom domain

The site and these docs are static files. GitHub Actions builds both on every push to `main` and publishes them with GitHub Pages: the app at the root, the docs under `docs/`.

| | Without a custom domain | With exoplanet.science |
| --- | --- | --- |
| App | `https://pearsonkyle.github.io/Exoplanet-Science-Lab/` | `https://exoplanet.science/` |
| Docs | `https://pearsonkyle.github.io/Exoplanet-Science-Lab/docs/` | `https://exoplanet.science/docs/` |

## Turn on GitHub Pages (once)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main` (or run the **Pages** workflow by hand under **Actions**). The workflow `.github/workflows/pages.yml` builds the app (`npm run build`), the docs (`npm run docs:build`) and deploys `dist/`.

## Move exoplanet.science from Namecheap to GitHub Pages

The domain stays registered at Namecheap; only its DNS records point at GitHub.

1. **Verify the domain with GitHub** (protects it from takeover): GitHub → your profile **Settings → Pages → Add a domain** → `exoplanet.science`. GitHub shows a TXT record. In Namecheap: **Domain List → Manage → Advanced DNS → Add new record**:

   | Type | Host | Value |
   | --- | --- | --- |
   | TXT | `_github-pages-challenge-pearsonkyle` | the code GitHub shows |

   Wait a few minutes, then press **Verify** on GitHub.

2. **Point the domain at GitHub Pages.** Still in Advanced DNS, delete Namecheap's parking records (the `CNAME www → parkingpage.namecheap.com` and the `URL Redirect @`), then add:

   | Type | Host | Value |
   | --- | --- | --- |
   | A | `@` | `185.199.108.153` |
   | A | `@` | `185.199.109.153` |
   | A | `@` | `185.199.110.153` |
   | A | `@` | `185.199.111.153` |
   | AAAA | `@` | `2606:50c0:8000::153` |
   | AAAA | `@` | `2606:50c0:8001::153` |
   | AAAA | `@` | `2606:50c0:8002::153` |
   | AAAA | `@` | `2606:50c0:8003::153` |
   | CNAME | `www` | `pearsonkyle.github.io.` |

3. **Tell the repository.** Repository **Settings → Pages → Custom domain**: `exoplanet.science` → Save. Then **Settings → Secrets and variables → Actions → Variables → New variable**: `PAGES_DOMAIN` = `exoplanet.science`, and re-run the Pages workflow: the docs are then built for `/docs/` at the root of the domain.

4. When the DNS check turns green (minutes to a few hours), tick **Enforce HTTPS**.

Check from a terminal: `dig exoplanet.science +short` should list the four `185.199.x.153` addresses.

5. **Search engines.** The build (`tools/seo/build.mjs`, from `SITE_URL`) adds a canonical URL and link-preview tags to every page and writes `sitemap.xml` (every page but the redirect stubs) and `robots.txt`. Google Search Console is verified by the `google-site-verification` tag in `index.html`; submit `https://exoplanet.science/sitemap.xml` there once after a deploy. Every surveyed system gets its own page, `survey/<system>/` (`tools/seo/survey_pages.mjs`: the survey page with the system's title, description and a plain table of its results in the markup), listed in the sitemap.

## The two addresses (checked 2026-12-08)

With the custom domain set, GitHub answers every `https://pearsonkyle.github.io/Exoplanet-Science-Lab/...` address with a redirect (301) to the same path on `https://exoplanet.science/`, so old links, the Python package's fallback address and the labs' data files keep working. `http://` and `www.` redirect to `https://exoplanet.science/` too.

- **Assistant with a local model.** From an https page Chrome asks once whether the site may reach this computer ("Local network access"); the set-up card says so when the answer was no. Allowed, LM Studio on `localhost:1234` connects as it does from a local copy (`test/assistant_connect.py`).
- **MCP server over HTTP.** Pages of the site may call it only when it was started with `--allow-origin https://exoplanet.science`.
- **Python.** The package reads the site's files from `https://exoplanet.science/` first, then the GitHub Pages address (`DEFAULT_SITES`).
- **Data repository.** The pages read `raw.githubusercontent.com` directly (CORS open); release assets download without a login.
- **What a visitor downloads.** The pages and their scripts (about 6 MB) on the first visit; data files as the pages they open use them; the whole site (about 160 MB with the docs) only after choosing "Save the whole site offline" in the top bar's menu (`tools/sw/build.mjs` decides what is shell and what is on demand; new data folders, such as survey pages, go on the on-demand list). Until 2026-12-08 every visitor was sent everything in the background, and a hundred fresh browser profiles in a row (the layout check, run against the live site) made GitHub Pages answer 429 to that machine for some minutes: run the browser checks on a built copy, `DOCS_BASE=/docs/ npm run pages:build`, `node tools/docs/serve.mjs dist 8942`, `ESL_BASE=http://localhost:8942`.

## Pages per planet (for search engines)

The app's pages draw an object only after a query (`survey/?system=WASP-12`, `search/?planet=WASP-12 b`), which a search engine indexes as one page. So the build also writes a plain HTML page per planet of the survey, readable without JavaScript, at `planet/<slug>/` (the name in lower case, every other character run as `-`: `planet/wasp-12-b/`, `planet/toi-216-01/`), and a list of them at `planet/`:

- Title "WASP-12 b: Transit Times, Ephemeris and Fit · Exoplanet Science Lab" and a description with the numbers; the ephemeris from TESS, the global fit, the host star, the O−C diagram (inline SVG), every mid-transit time as a table and as `transit_times.csv`; links into the Survey, the analyzer (`analyze/?planet=…&tt=find`), the catalogue and the planner; schema.org `Dataset` JSON-LD (with the CSV as its download) where the planet has an ephemeris.
- Made by `tools/seo/planets.mjs` from `survey/index.json` and `survey/systems/` (what `tools/survey/compile.mjs` writes into `public/survey/`) and the template `planet/index.html`, which Vite builds like any page, so the pages share the site's styles and bar. `vite.config.js` runs it after the bundle; the dev server renders the same pages on request, so the layout check (`test/layout_check.py`, pages `planets` and `planet`) runs on it.
- `tools/seo/build.mjs` then adds each page's canonical URL and lists it in `sitemap.xml` (with `SITE_URL`, which also gives the planet pages absolute link-preview tags). The service worker keeps `planet/` in the shell and the pages under `planet/<slug>/` on the on-demand list.
- A new survey system gets its page at the next build. Two names that give the same address stop the build. The pilot's nine systems give 16 pages; pages for the whole catalogue are not made (a decision to take first: 6000 thin pages may count against the site).

## Any other static host

`npm run pages:build` writes the app and the docs to `dist/` (set `DOCS_BASE=/docs/` for a domain root). Upload `dist/` to Netlify, Cloudflare Pages, S3 or your own server; no server code or rewrite rules are needed.
