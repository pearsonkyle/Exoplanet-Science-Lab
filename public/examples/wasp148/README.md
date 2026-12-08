# WASP-148: two giant planets weighed by transit timing and radial velocities together (real data)

WASP-148 b (P ≈ 8.80 d, a hot Saturn) transits; WASP-148 c (P ≈ 34.5 d) does not, and was found in the SOPHIE
radial velocities of the discovery paper (Hébrard et al. 2020). The two orbit near the 4:1 resonance, so b's
transits arrive up to half an hour early or late. The ESL survey flagged that scatter in its own TESS times
(`survey/?system=WASP-148`), and this example follows it up from start to finish: the survey's times and the
published ones, the velocities found by the archive search, and one N-body model of both planets fitted to
timing alone, to velocities alone and to both.

| file | what it is |
|---|---|
| `transit_times.csv` | 22 mid-transit times of b (BJD_TDB): 12 measured by the ESL survey in TESS light curves, 10 published ground-based ones (Hébrard et al. 2020; Maciejewski et al. 2020, as collected by Ivshina & Winn 2022) |
| `sophie.csv` | 116 SOPHIE radial velocities (Hébrard et al. 2020, table 2), BJD_TDB, m/s |
| `session.json` | the ESL session: planets b and c, the times, the velocities, N-body model, priors |
| `comparison.json` | the same model sampled on timing alone, velocities alone and both (`tools/examples/wasp148_fits.mjs compare`) |
| `make_example.mjs` | writes the first three from the site's own copies: `node public/examples/wasp148/make_example.mjs` |

## Reproduce it

1. The times: `node tools/tess/tess_times.mjs --planets "WASP-148 b"` (TESS light curves from MAST, each transit
   timed), `node tools/survey/timing.mjs` (ephemeris, O−C, flags), `node tools/timing/build_timing.mjs` (joined
   with the published times, each transit once). In the app: Analyze → Timing → "Load published times".
2. Is there another transiting planet? `node tools/survey/residual.mjs --tic 115524421` (b cut out at its
   measured times, the rest searched), MCP `transit_residual_search`, Python `esl.residual_search`.
3. Velocities: `node tools/rv/build_papers.mjs` (the paper's table from VizieR), then the archive search finds
   them: Analyze → Data → "Find archive velocities", MCP `find_radial_velocities`, Python
   `esl.find_radial_velocities`.
4. Dynamics: `node tools/survey/dynamics.mjs --tic 115524421 --grid` (do the catalogue's planets explain the
   timing; could a planet at each residual dip stay), MCP `system_dynamics`, Python `esl.system_dynamics`.
5. The fits: `node tools/examples/wasp148_fits.mjs joint` (and `timing`, `rv`, then `compare`). In the app the
   example opens with the stored posterior; Run samples it again. In Python:
   `esl.Session.load("examples/results/wasp148.json").run()`.

## Model

N-body (Wisdom–Holman, 20 steps per orbit of b), elements osculating at BJD 2456880. Free: both masses, c's
period and conjunction time, both eccentricity vectors (√e cos ω, √e sin ω) and a jitter for the velocities. b's
period and T0 are not sampled: a straight line in epoch is fitted to its simulated times inside the likelihood
(`nbody.linear`). Both orbits are taken edge-on and coplanar (i = 89.3°): the velocities give c's M sin i and the
timing depends on the mutual inclination only weakly, so c's true inclination (104.9° in Almenara et al. 2022,
from a photodynamical fit) is not measured here. a/R★ follows from Kepler's law.

## Sources and licences

- SOPHIE velocities: Hébrard, G., et al. 2020, A&A 640, A32 (bibcode 2020A&A...640A..32H), VizieR catalogue
  J/A+A/640/A32, table 2, fetched from the CfA mirror on 2026-12-08. Times are published as BJD_UTC − 2450000 and
  converted to BJD_TDB; velocities are published in km/s. VizieR data are distributed under the CDS terms
  (https://cds.unistra.fr/vizier-org/licences_vizier.html), which ask that the catalogue and article be cited.
- Published mid-transit times: Ivshina & Winn 2022, ApJS 259, 62 (their compilation of Hébrard et al. 2020 and
  Maciejewski et al. 2020), from this site's copy (`public/timing/`).
- TESS times: the ESL TESS timing survey (`tools/tess/`), from public TESS light curves (MAST).
- Comparison values: Almenara et al. 2022, A&A 663, A134, as the NASA Exoplanet Archive lists them in this
  repository's snapshot (`public/catalog-table/nea.json`).
