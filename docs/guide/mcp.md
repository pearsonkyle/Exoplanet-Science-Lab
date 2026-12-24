# MCP server

Gives an MCP client (Claude Desktop, Claude Code, Cursor, VS Code, your own agent) the same tools as the in-page
assistant: look up a planet, load data, set priors, run fits and experiments, compare models, write the report.
It works on a [session document](../FORMAT) with the site's science code, no browser needed. The tools are listed
in the [tool reference](../reference/mcp-tools).

## Install

```sh
git clone https://github.com/pearsonkyle/Exoplanet-Science-Lab.git
cd Exoplanet-Science-Lab/mcp && npm install      # Node 20 or later
```

`--workspace` is the one folder the server reads and writes: put your light curves and velocities there; reports,
sessions and figures are written there.

## Connect a client

**Claude Code**

```sh
claude mcp add exoplanet-science-lab -- node /path/to/Exoplanet-Science-Lab/mcp/server.mjs --workspace /path/to/esl-work
```

**Claude Desktop, Cursor, Windsurf, Cline** (`claude_desktop_config.json`, `.cursor/mcp.json`, …):

```json
{
  "mcpServers": {
    "exoplanet-science-lab": {
      "command": "node",
      "args": ["/path/to/Exoplanet-Science-Lab/mcp/server.mjs", "--workspace", "/path/to/esl-work"]
    }
  }
}
```

**Over HTTP**: `node mcp/server.mjs --workspace ~/esl-work --http 8765` serves `http://127.0.0.1:8765/mcp`
(streamable HTTP, this machine only).

## On another machine

Run it where the data are and let the client start it over SSH:

```json
{ "mcpServers": { "exoplanet-science-lab": { "command": "ssh",
    "args": ["me@workstation", "node", "/home/me/Exoplanet-Science-Lab/mcp/server.mjs", "--workspace", "/home/me/esl-work"] } } }
```

## Try it

Ask your client something like: *"Look up WASP-12 b, load night1.csv from the workspace, fit Rp/R★, the inclination
and the mid-transit time, and write the report."*

## Stars, atmospheres and archive velocities

Eight tools are the server's own, apart from the session (they read the tables and archive copies in the checkout's
`public/` folder and are not in the shared tool reference; `mcp/README.md` describes them):

- `star_fit`: a star's temperature, angular diameter, radius and luminosity from catalogue magnitudes.
- `star_match_spectrum`: the same from a low-resolution spectrum file in the workspace.
- `atmosphere_spectrum`: the transmission and emission spectrum of a model atmosphere (a preset world or your own),
  written to a CSV file.
- `atmosphere_retrieve`: that model fitted to measured spectra in workspace files (a retrieval with nested sampling):
  posteriors, ln Z, and the best-fit spectrum. Try: *"Fit transit.csv (ppm) with an isothermal atmosphere: the
  temperature, the water abundance and the radius. Then fit it again without water and tell me whether water is
  needed."* It can take minutes; the answer says whether the fit converged.
- `find_radial_velocities`: every public radial-velocity archive at a planet's host (HIRES, HARPS, Lick, DACE,
  CARMENES, Gaia DR4, the NASA archive's published curves), each exposure once, written to a CSV in the workspace
  with the papers and credits; `load: true` puts the sets in the session with their provenance. It asks VizieR and
  ESO over the network. Try: *"Find the radial velocities of GJ 436 b, load them, fit the orbit with the
  eccentricity free and compare K with Trifonov et al. 2018."*
- `archive_holdings`: what the archives hold for each catalogue planet, counted monthly: radial velocities of the
  host per archive (at least how many distinct, and how many listed in all) and published transmission and emission
  spectra (NASA Exoplanet Archive) and published mid-transit times (`transit_times`, each transit with an individual
  time once, split into TESS, Kepler and literature; papers' reference epochs apart), with filters (`names`, `min_rv`,
  `min_spectra`, `min_times`, `limit`); `tess_product` names the ESL TESS survey's product of the planet when there is
  one (the name `tess_windows` finds it under, sometimes the planet's TOI name). The tally counts the NASA archive's
  planets and the Exoplanet Encyclopaedia's others; `find_radial_velocities` places a star the NASA snapshot lacks from
  the Encyclopaedia (J2000, no proper motion: it says so). Offline. Try: *"Which
  planets have over 200 velocities and 10 published spectra? Fit the orbits of the first three."*
- `find_transit_times`: a planet's published mid-transit times (TESS, Kepler, the literature; BJD_TDB), each transit
  once, written to a CSV with the catalogues and papers to cite; `load: true` sets the timing list, opening the
  planet's session first when another system is open (from the catalogue, or, for a planet the snapshot does not have,
  an empty one with the timing catalogue's period, so `fit_ephemeris` can follow). A planet whose only times are
  papers' reference epochs is refused with a pointer to `include_papers`. Offline.
- `lookup_planet` opens a planet the NASA archive's snapshot does not list from the Exoplanet Encyclopaedia's (its
  note says so; Rp/R* and a/R* follow from the Encyclopaedia's radii and semi-major axis). `node mcp/sweep.mjs` runs
  `lookup_planet`, `archive_holdings`, `find_transit_times` and `fit_ephemeris` on every planet (about 90 s). Try:
  *"Load WASP-12 b's published transit times, fit a quadratic ephemeris and compare dP/dt with Wang et al. 2024."*
- `tess_windows`: the ESL TESS survey's own light curve of a planet, the flattened TESS windows its mid-transit times
  were measured on, from the data repository (network); written to a CSV, `load: true` loads it as the light curve,
  and the survey's shape and times come back with it, with why each bad time is bad (a transit detected under 3σ is
  bad) and the odd/even test of the windows. `find_transit_times` returns that test too (`odd_even_tess`) when the
  survey has measured the planet. Try: *"Load our TESS windows of HAT-P-7 b and fit the transit shape."*
- `survey_system`: one system of the ESL survey by host, planet or TIC (this server's copy of the site, then the data
  repository's batch, marked `unreviewed`): each planet's fit of all transits beside the median and scatter of its
  transits fitted one by one (with `single_err`, each fit's own 1σ: well above the scatter, the single fits return their
  prior), the ephemeris with T0 at the latest transit (epoch 0, earlier transits negative) and the O−C, the timing
  flags, and the residual search's prominent dips with `open` (the photometry page's parameters for their follow-up).
  Python: `esl.survey_system`. Try: *"What does the survey have for WASP-148, and is any dip worth following up?"*
- `measure_transit_times`: the mid-transit time of every transit in the loaded light curve, each with its
  uncertainty (the survey's method, `src/core/tesstimes.js`: the shape fitted to all windows jointly, then each
  window's own posterior of its mid-time; bad times marked with the reason). `load: true` makes the good ones the
  timing list, so `fit_ephemeris` and `timing_periodogram` follow. It works on `tess_windows` with `load: true`, on a
  light curve of several nights, and on `simulate_light_curve` with `n_epochs`. Try: *"Load our TESS windows of
  WASP-12 b, measure the transit times yourself, fit the ephemeris and search the O − C for a period."*
- `companion_search` and `add_companion`: the page's search for an unseen companion in a planet's mid-transit times
  (N-body simulations on a grid of mass and period, the best cells polished; on one thread here, about a minute with
  the default grid), and the companion added as a planet with the N-body model on. `set_nbody` refuses a system whose
  planets or star lack a mass, as the page does, and takes the integrator settings (`integrator`, `steps_per_orbit`,
  `exact_sync`, `step_days`); `stability_report` gives the Hill, AMD and resonance criteria of the system as set and
  a direct integration with MEGNO. Try: *"Open the nbody example, remove planet c, search b's times for a companion,
  add it, check the system is stable and fit its mass."*
- `set_free`, `set_parameters` and `set_prior` take the optional keys of the model and turn their term on: `vsini`
  and `lambda` (Rossiter–McLaughlin; needs velocities), `secosw` and `sesinw` (in place of `ecc` and `omega`), `jitlc`
  (light-curve jitter, one per epoch) and `dil` (dilution). Try: *"Open hd80606-rm and fit the spin–orbit angle."*
- `transit_search`: searches a star's TESS light curves for transiting planets (`tic` or `name`, from MAST, one light
  curve per sector; or a light curve `file` in the workspace, or the session's): each sector flattened, a periodogram
  with the correlated noise in its signal-to-noise, each signal measured again with its transits masked from the
  trend, and vetted for an eclipsing binary (odd and even transits fitted apart: depths and mid-times in σ; a
  secondary eclipse at any phase, deeper than a fifth of the transit means a star). Signals are matched to the star's
  planets and TOIs, which are also refitted at their own ephemerides. Writes `search/<target>/` (the result, the
  spectrum, a fold per signal, the flattened light curve); `load: true` loads that light curve. Network for MAST.
  `network: true` adds the two vetting networks (`public/ml/*.eslm`): each signal's transits scored between 0 and 1
  (`found[].ml`: median, how many under 0.5), the period checked against its aliases, and `periodogram`: the alias
  peaks taken out (`spectrum.csv` gains `snr_without_aliases`), the strongest SNR left away from the signals, and
  the strongest peaks named (a signal, an alias of one, or unexplained). The verdicts stay with the rules.
  `event_model: "classifier/event-model.eslm"` scores with a model of your own instead of the site's; `alias_model` does the same for the period check.
- `classifier_train`: trains the event network (`light_curves: "simulated"` or `"tess"`, `steps`, `batch`) and
  validates it on light curves kept out of the training: the fraction of transits recovered at 1% false alarms
  against the SNR of one transit, with 95% intervals, and how that SNR is calculated. Writes the model (`.eslm`),
  `validation.csv` and `result.json` into the workspace.
  Try: *"Search TOI-270's sectors 3 to 5 for transits and tell me which signals are planets."*
- `transit_characterize`: one ephemeris vetted (a TOI, a candidate, a signal of the search: `period` and `t0`, or
  `name` of a catalogue planet or TOI), the star's other planets masked: the same tests, each transit's depth, a
  verdict and the fold. Try: *"Is TOI-2302.01 an eclipsing binary?"*
- `transit_residual_search`: is there another transiting planet? Each known planet's own mean transit is subtracted
  from every one of its transits at the mid-time measured for it (the ESL TESS product's, or `signals[].times`; a
  transit without one is timed by the tool), so timing variations go out with the planet and no points are lost.
  The rest is searched, the strongest dip is subtracted and the search repeated (`steps`). Each dip comes back with
  its SNR, its depth per season, the alias network's reading of its period and a `flag`: `threshold` (SNR 7.1 with
  SDE 7), `candidate` (SNR 4 or more: a reason to look, never a planet; compare with `noise_floor_snr`), `alias`.
  `prominent` marks a dip above the threshold, or a candidate in every season that is not an alias; each gets a fold
  (`residual_fold_<P>d.csv`), and `residual_spectrum.csv` has `snr_anti_aliased` beside each periodogram (the aliases
  of what was subtracted removed). Try: *"Is there another transiting planet in WASP-148's TESS data?"*
- `system_dynamics`: do the catalogue's planets explain a planet's measured transit timing (an N-body
  integration against the published times), and could a planet at each of `candidates` stay (stability over
  2,000 orbits with a mass from its depth)? It confirms no planet. Try: *"Do WASP-148 b and c explain b's timing
  variations?"*
- `ttv_companion_estimate`: which companion could cause a planet's timing variations, in milliseconds: the times
  reduced to a line plus two sinusoids, then looked up in a table of 219,504 three-body integrations (outer
  companion, circular, period ratios 1.2 to 4.2). Returns the fit and the matching ranges of companion period
  and mass: bounds for an N-body fit, not a measurement. `eccentric: true` adds `prior_ecc` from a second table
  (the companion at e = 0.1 to 0.4 and four orientations of its orbit, a coarser grid), whose groups carry their
  eccentricity and orientation. In a
  session, `set_sampler {"method": "importance"}` then fits from the search's solution in a fraction of the
  likelihood calls and says when its proposal does not cover the posterior ([how](./ttv-table)). Try: *"What companion could cause TOI-2202 b's timing
  variations?"*

The server takes the argument shapes tool-calling models send to these tools when the meaning is unambiguous
(`mcp/normalize.mjs`):
- numbers sent as strings ("1.19") become numbers; `null`, or an empty `{}` in a number field, means "not given";
- band names lose quotes, backticks and a model's string delimiter (`<|"|>Gaia G<|"|>`), match without case and
  with `_` or `-` for a space, and a short name is taken when only one band ends in it, case first (`Ks` is
  2MASS Ks, `G` is Gaia G); `B` and `V` alone are Johnson's (APASS B and V are calibrated onto that system);
  `g` could be SDSS, PS1 or APASS and is refused, naming them;
- a magnitude, parallax, log g or [Fe/H] can be `{ "value": ..., "error": ... }` as well as `[value, error]`;
- the planet's reference pressure can be given in millibar (`pRef_mbar`) or, said explicitly, in bar
  (`pRef_bar`); `pRef` is in bar, and above 1.5 bar it is refused unless the unit is said, with both readings
  (a radius "at 10 mbar" is `pRef_mbar: 10` or `pRef: 0.01`); between 1 and 1.5 bar it runs with a warning; a
  parallax smaller than its error is used as given with a warning that the order is [value, error];
- a log g or [Fe/H] prior of zero width is refused: it would fix the value instead of fitting it;
- a retrieval prior can be `{ "low": ..., "high": ... }`; a reversed or empty one is refused with the likely fix;
- `planet_name` labels an atmosphere result; `world` takes only the presets, and naming another planet there is
  refused with the way to model it.

Anything else fails with what was received, what is expected and a call that works, so a model can correct
itself instead of repeating the call. Every call shape that worked before gives the same result.

`tools/list` shows these tools' 0.1.0 argument schemas by default: a model fine-tuned on that list did better with
it than with fully typed ones. `ESL_MCP_SCHEMA=typed` lists the typed schemas instead (every field with its type
and unit, the presets as an enum, `planet_name` and `pRef_mbar` declared); the arguments are repaired the same
way under both.
