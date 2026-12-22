// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The assistant's tools, declared once: name, a description written for a language model, JSON-schema
// parameters and a few flags. The in-page assistant (tools.js + the analyzer's window.__esl.api) and the
// MCP server (mcp/server.mjs + a session document) both take their tool list from this table, so the two
// stay in step. No DOM, no handlers here.
//
// Flags: readOnly  changes nothing (safe to call any time)
//        long      may take seconds to minutes (a fit)
//        confirm   a short sentence saying what would be lost: the harness asks the user before running it
//        where     'browser' | 'mcp' when the tool exists on one side only (default: both)
//        needs     a method of the api object the tool cannot do without; the tool is left out when the api lacks it
//        core      kept when the model's context is very small (agent.js)
// The order is fixed on purpose: a stable tool block stays in the server's prompt cache.

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const KEY = 'Parameter key: rprs, inc, per, tmid, ecc, omega, mplanet, ars (never free), ld0..ld3, a2, rvlin, rvquad, jit@rv1, mstar, rstar, teff, feh. Optional terms, turned on by naming them: vsini and lambda (Rossiter–McLaughlin, with velocities), secosw and sesinw (in place of ecc and omega), jitlc (light-curve jitter, ppm), dil (dilution). A second planet\'s keys carry its letter: per@c.';
const SOURCE = { file: str('Name of an attached file (see list_files). Preferred: the data never enters the conversation.'), text: str('The rows themselves as text, only for a few short lines typed by the user.') };

export const TOOL_SPECS = [
  // ---- system -------------------------------------------------------------------------------------------------
  { name: 'get_state', group: 'system', readOnly: true,
    description: 'The current analysis in full: system, every parameter with its value, whether it is free and its prior, loaded data, sampler settings, whether a fit exists. The CURRENT STATE card you are given each step is the short form of this; call it only when you need a detail the card leaves out.',
    parameters: obj({}) },
  { name: 'list_examples', group: 'system', readOnly: true,
    description: 'List the worked examples that can be opened with load_example (id, title, kinds of data).',
    parameters: obj({}) },
  { name: 'load_example', group: 'system', confirm: 'Opening an example replaces the system and the data that are loaded now.',
    description: 'Open a worked example by id (ids: single, hd80606-tess, multi, hd80606-rv, hd80606-joint, hd80606-rm, kepler88, ttvpair; list_examples gives all). It opens with its stored posterior; pass fresh=true to open it without a result. Replaces what is loaded.',
    parameters: obj({ id: str('Example id, e.g. "single" for the single-transit example.'), fresh: bool('true: open without the stored result.') }, ['id']) },
  { name: 'search_catalog', group: 'system', readOnly: true,
    description: 'Find planet and host names in the bundled NASA Exoplanet Archive snapshot that match a partial name. Call it for "is X in the catalogue", "which planets does this star have", and before lookup_planet when a name is misspelt, written without its hyphen or letter, or lookup_planet did not find it. Never say a planet or star is or is not in the catalogue without a call.',
    parameters: obj({ query: str('Part of a planet or star name, e.g. "wasp-12".'), limit: int('How many names to return (default 8).', { minimum: 1, maximum: 30 }) }, ['query']) },
  { name: 'lookup_planet', group: 'system', confirm: 'Looking up a planet replaces the system parameters and clears the fit result (observations of the same star are kept; another star\'s are removed).',
    description: 'Load a known planet or host from the catalogue snapshot: star, orbit and wide priors centred on the published values. The only source of a catalogue value: call it for ANY question about a named planet or its star (period, Rp/R*, mid-transit time, Teff, R*, M*), however short or familiar; never quote one from memory. Radius, mass, depth, duration and equilibrium temperature then come from get_derived. Two planets: one call each. Replaces the system parameters. Observations of the same star stay, T mid moved by whole periods onto them; another star\'s (an example\'s, an earlier target\'s) are removed, and the result says so. It does not fetch observations.',
    parameters: obj({ name: str('Planet or host name, e.g. "WASP-12 b".'), kinds: { type: 'array', items: { type: 'string', enum: ['transit', 'rv', 'ephemeris'] }, description: 'Kinds of data the analysis will use (default ["transit"]). List every kind the user names: ["transit", "rv"] for a joint transit and velocity analysis, ["rv"] for velocities only, "ephemeris" for timing work.' } }, ['name']) },
  { name: 'new_session', group: 'system', where: 'mcp',
    description: 'Start an empty analysis: one planet with placeholder values around a Sun-like star, no data. Then set the real values (set_parameters), or use lookup_planet instead to start from the catalogue. Replaces the current session.',
    parameters: obj({ name: str('Name of the system, e.g. "My target".') }, ['name']) },
  { name: 'set_parameters', group: 'system',
    description: 'Set parameter values (the starting point of a fit, and the value a fixed parameter keeps). Give several at once. tmid may be an absolute date (BJD) or days from the time reference.',
    parameters: obj({ values: { type: 'object', description: `Map of key to number, e.g. {"rprs": 0.12, "ecc": 0}. ${KEY}`, additionalProperties: { type: 'number' } } }, ['values']) },
  { name: 'add_planet', group: 'system',
    description: 'Add another planet to the system. Its keys carry its letter (per@c, rprs@c). Any existing fit result is cleared.',
    parameters: obj({ letter: str('Letter of the new planet (default: the next free one).'), parameters: { type: 'object', description: 'Its values: rprs, inc, per, tmid, ecc, omega, mplanet (and ars when Kepler mode is off). Missing ones are copied from the first planet, with twice its period.', additionalProperties: { type: 'number' } } }) },
  { name: 'remove_planet', group: 'system',
    description: 'Remove a planet (not the last one) from the system by its letter. Any existing fit result is cleared.',
    parameters: obj({ letter: str('Letter of the planet to remove.') }, ['letter']) },
  { name: 'set_kepler', group: 'system',
    description: 'Turn Kepler mode on or off. On: a/R* follows from the stellar mass and radius, the period and the planet mass (needed for radial velocities and several planets). Off: a/R* is a fixed number you set.',
    parameters: obj({ on: bool('true to derive a/R* from Kepler\'s law.') }, ['on']) },
  { name: 'set_limb_darkening', group: 'system',
    description: 'Choose the limb-darkening law and where its coefficients come from. "law" defaults to the current law. Laws: uniform, linear (1 coefficient), quadratic (2), kipping (2), sqrt (2), nonlinear (Claret, 4). Either give "coefficients", or follow_star=true with "band": they are then taken from a model-atmosphere table at the star\'s Teff, log g and [Fe/H] in that passband. Coefficients are the parameters ld0..ld3 and can be freed with set_free. Any existing fit result is cleared.',
    parameters: obj({ law: str('The law (default: the current one).', { enum: ['uniform', 'linear', 'quadratic', 'kipping', 'sqrt', 'nonlinear'] }), coefficients: { type: 'array', items: { type: 'number' }, description: 'Coefficients in the law\'s order. Omit to keep or default them.' }, follow_star: bool('true: take the coefficients from the star\'s parameters in "band"; false: they are parameters again.'), band: str('Passband of the light curve for follow_star, e.g. "TESS", "Kepler", "Johnson V", "Sloan r" (an unknown name is answered with the list).') }) },
  { name: 'set_phase_curve', group: 'system',
    description: 'Give a planet its own light (eclipse and phase curve), or take it away. mode "harmonic": fpfs (planet-to-star flux ratio), contrast, hotspot (degrees), h2c, h2s; mode "map": fpfs and the map coefficients y10, y11, y1m1. The new keys can be freed with set_free. Any existing fit result is cleared.',
    parameters: obj({ planet: str('Planet letter (default: the first).'), on: bool('false removes the planet\'s own light (default true).'), mode: str('Parametrisation.', { enum: ['harmonic', 'map'] }), lmax: int('Degree of the map, 1 to 3 (map mode).', { minimum: 1, maximum: 3 }), parameters: { type: 'object', description: 'Starting values, e.g. {"fpfs": 0.001, "hotspot": 10}.', additionalProperties: { type: 'number' } } }) },
  { name: 'set_moon', group: 'system',
    description: 'Give a planet a moon, or remove it. Keys: rmoon (moon radius / stellar radius), permoon (days), phmoon (orbital phase at mid-transit, 0 to 1), mmoon (moon mass / planet mass), imoon (degrees). They can be freed with set_free. Any existing fit result is cleared.',
    parameters: obj({ planet: str('Planet letter (default: the first).'), on: bool('false removes the moon (default true).'), parameters: { type: 'object', description: 'Starting values, e.g. {"rmoon": 0.03, "permoon": 2.5}.', additionalProperties: { type: 'number' } } }) },
  { name: 'set_nbody', group: 'system',
    description: 'Turn N-body dynamics on or off: mid-transit times and velocities then come from an integration in which the planets pull on each other. Call it for "let the planets interact", "weigh the planets from their timing variations", "use an N-body model". Needs two planets or more, a mass for every planet (set_parameters mplanet, mplanet@c) and for the star; it refuses otherwise and says which is missing. Then free the masses (set_free) and fit the timing list (choose_data timing). The integrator options are optional; the defaults suit planets that stay apart. An N-body evidence is not comparable with a Keplerian one.',
    parameters: obj({ on: bool('true: use N-body dynamics; false: back to Keplerian orbits.'), epoch: num('Time (BJD) at which the orbital elements are defined (default: half an orbit before the first datum).'), linear: bool('Fit a straight line in epoch to each planet\'s simulated times inside the likelihood, so its T0 and period need not be sampled (times only).'),
      integrator: str('"wh" (Wisdom-Holman map, default: fast) or "ias15" (adaptive: close encounters, high eccentricity).', { enum: ['wh', 'ias15'] }), steps_per_orbit: int('Wisdom-Holman steps per orbit of the innermost planet (default 30; 20 is good to about 0.1 s).', { minimum: 8, maximum: 2000 }),
      exact_sync: bool('false: skip the corrector synchronisation at each output, up to twice as fast (default true).'), step_days: num('Wisdom-Holman step in days, instead of steps_per_orbit.') }, ['on']) },
  { name: 'stability_report', group: 'system', readOnly: true, long: true,
    description: 'Is the system as it is set dynamically stable? Hill separation of each pair, orbit crossing, AMD stability and the nearest resonance from the current elements, then a direct integration over "orbits" orbits of the outer planet with the chaos indicator MEGNO (2 = regular). Call it for "is this system stable", "could a planet sit there", after add_planet or add_companion, and before trusting an N-body fit. Needs two planets or more with masses and the stellar mass (it says which is missing); N-body mode need not be on. Relay "stable" and the findings as returned. About a second for 1000 orbits.',
    parameters: obj({ orbits: int('Orbits of the outermost planet to integrate (default 1000; 0: the criteria only, no integration).', { minimum: 0, maximum: 1000000 }), megno: bool('false: integrate without the MEGNO chaos indicator (default true).') }) },
  { name: 'companion_estimate', group: 'system', readOnly: true,
    description: 'Which companion could cause the timing variations of the planet on show? Instant, from tables of three-body integrations on circular orbits: outer companions at period ratios 1.2 to 4.2 (companions, search_options) and inner ones at 0.24 to 0.83 (inner_companions, search_options_inner). The O - C is fitted with a line plus two sinusoids; cells with that amplitude and period come back as ranges of period and mass. Call it after timing_periodogram; pass a search_options to companion_search as "options". eccentric true adds eccentric companions (search_options_eccentric): use it when no circular one matches. Needs eight times and the stellar mass. Starting bounds, not a measurement: say so.',
    parameters: obj({ planet: str('Planet letter (default: the one on show).'), eccentric: { type: 'boolean', description: 'Also look among companions on eccentric orbits. Default false.' }, inner: { type: 'boolean', description: 'Look among companions inside the planet\'s orbit too. Default true.' }, amp_factor: num('A cell matches when its amplitude is within this factor of the measured one (default 2).'), period_factor: num('And one of its two periods within this factor (default 1.3).') }) },
  { name: 'companion_search', group: 'system', long: true, needs: 'companionSearch',
    description: 'Search the mid-transit times of the planet on show for an unseen companion: N-body simulations on a grid of companion mass and period, the best cells polished. Call it when timing_periodogram finds a periodic O − C, or the user asks what could cause the timing variations; companion_estimate first gives the grid to search (its search_options). Needs at least eight times in the timing list (set_timings, find_transit_times, measure_transit_times), the planet\'s mass and the stellar mass. Returns the best companion (mass, period, delta_chi2) and "significant"; when false, say no companion is found. Then add_companion. Takes seconds to a few minutes with the default grid.',
    parameters: obj({ options: { type: 'object', description: 'Optional grid settings: planet (letter; default the one on show), phases (starting phases per cell, default 8), masses (Jupiter masses to try), ratios (companion period over the planet\'s period to try), ecc and omega (the companion\'s eccentricity and argument of periastron in degrees, held fixed; default circular), refine (true or false). Omit for the defaults; a few masses and ratios make it quick.', additionalProperties: true } }) },
  { name: 'add_companion', group: 'system', needs: 'addCompanion',
    description: 'Add the companion companion_search found to the system as a new planet, with N-body dynamics on, its mass, period and mid-transit time free, and only the timing list in the fit. Call it right after a companion_search whose result is significant; then run_fit refines the companion, and run_experiment kind "companion" compares the fit with and without it. The transiting planet\'s own T0 and period are not sampled (a straight line is fitted inside the likelihood).',
    parameters: obj({ candidate: { type: 'object', description: 'The companion as companion_search returned it (best_companion). Omit to use the last search.', additionalProperties: true } }) },

  // ---- data ---------------------------------------------------------------------------------------------------
  { name: 'describe_data', group: 'data', readOnly: true,
    description: 'What data are loaded, by handle: the light curve (points, time span, cadence, median error, epochs, airmass column), each radial-velocity set, the timing list. Numbers only, never the arrays.',
    parameters: obj({}) },
  { name: 'load_light_curve', group: 'data', confirm: 'Loading a light curve replaces the light curve that is loaded now and clears the fit.',
    description: 'Load a light curve (time, flux, error, optional airmass; CSV or whitespace columns, AAVSO and EXOTIC files, magnitudes, JD/BJD/MJD/BTJD) from an attached file. It replaces the loaded light curve, or with add_epoch=true is added as another night of the same planet. Give "planet" when the user names the target, so the system matches the data. Mid-transit time moves by whole periods onto the data.',
    parameters: obj({ ...SOURCE, planet: str('The planet the user says this file is of, copied from the user\'s own words (never from the state of the app). Its parameters are then taken from the catalogue so the system matches the data.'), name: str('Label for the data set.'), add_epoch: bool('true: keep the loaded light curve and add this one as another epoch.'), exposure_min: num('Exposure time in minutes, when known (default: the cadence).') }) },
  { name: 'load_radial_velocities', group: 'data',
    description: 'Add radial velocities (time, velocity m/s, error, optional instrument column) from an attached file. Each instrument becomes its own set with its own zero point and jitter (jit@rv1, ...). Turns velocities on in the fit and frees the planet mass.',
    parameters: obj({ ...SOURCE, name: str('Label, used when the file has no instrument column.') }) },
  { name: 'set_timings', group: 'data',
    description: 'Set the mid-transit times of the shown planet (rows "time, uncertainty" or "epoch, time, uncertainty", days). Load the planet first (lookup_planet) when it is known: its period counts the orbits; with no planet loaded, fit_ephemeris finds the period from the times themselves. They feed fit_ephemeris and timing_periodogram, and the fit when choose_data turns timing on. Replaces that planet\'s list.',
    parameters: obj({ ...SOURCE }) },
  { name: 'load_tess_windows', group: 'data', where: 'browser', confirm: 'Loading the TESS windows replaces the light curve that is loaded now and clears the fit.',
    description: 'Load a planet\'s TESS light curve as the light curve: the ESL TESS survey\'s flattened windows (±3 transit durations) around every transit it timed, from the data repository (network). Use it when the user wants a planet\'s TESS transit fitted and has no file. Load the planet first (lookup_planet). Planets the survey has not measured (single transits under signal-to-noise 7 in TESS) are refused with that reason. Windows of transits whose time the survey marked bad are left out unless good is false.',
    parameters: obj({ name: str('Planet name (default: the planet on show).'), good: bool('Leave out the windows of transits marked bad. Default true.') }) },
  { name: 'simulate_light_curve', group: 'data', confirm: 'Simulating replaces the light curve that is loaded now and clears the fit.',
    description: 'Replace the light curve with a simulated observation of the first planet from the current parameters: white noise, optional airmass trend, one or several transits. For teaching, planning and testing a fit set-up. Give every option the user names in ONE call (noise, exposure, baseline, number of transits, seed, airmass), converted to the unit of the argument: noise in ppm (0.1 % = 1 ppt = 1000 ppm), exposure in minutes (90 s = 1.5), baseline in hours (45 min = 0.75). Look the planet up first (lookup_planet) when the user names one that is not loaded.',
    parameters: obj({ noise_ppm: num('Scatter per point in parts per million (default 500).'), exposure_min: num('Exposure and cadence in minutes (default 2).'), baseline_hr: num('Out-of-transit time on each side, hours (default 2).'), airmass: bool('Add an airmass trend (ground-based night).'), n_epochs: int('Number of transits (default 1).', { minimum: 1, maximum: 50 }), epoch_step: int('Orbits between simulated transits (default 1).', { minimum: 1 }), seed: int('Random seed (default 1).'), mid_transit: { type: ['number', 'string'], description: 'Simulate the transit of a given night: "planned" for the event chosen on the plan page (PROJECT), or its predicted mid-transit time as a BJD_TDB. T mid and its prior are moved there first.' } }) },
  { name: 'edit_data', group: 'data', confirm: 'Removing data cannot be brought back except by undo.',
    description: 'Changes to the loaded data: set the exposure time (minutes: 90 s = 1.5), remove one epoch of the light curve, trim it to a time window, clip outliers against the current model, bin it; remove a radial-velocity set; clear the timing list. Several changes go in one call, applied in this order; the result says what each did. After a change to the data, evidences of earlier runs are no longer comparable.',
    parameters: obj({ exposure_min: num('Exposure time of the light curve in minutes.'), remove_epoch: int('Number (1-based) of the light-curve epoch to remove.', { minimum: 1 }), trim: { type: 'array', items: num('time'), description: 'Keep only the points between two times [t0, t1] (BJD, or days from the time reference).' }, clip_sigma: num('Remove points further than this many robust standard deviations from the current model.', { minimum: 1 }), bin_min: num('Bin the light curve into error-weighted means over this many minutes.', { minimum: 0 }), remove_velocities: str('Name of the radial-velocity set to remove.'), clear_timings: bool('true: empty the timing list.') }) },

  // ---- fit ----------------------------------------------------------------------------------------------------
  { name: 'choose_data', group: 'fit',
    description: 'Choose which kinds of data enter the likelihood: the light curve, the radial velocities, the timing list. Give only the ones to change.',
    parameters: obj({ light_curve: bool('Use the light curve.'), radial_velocity: bool('Use the radial velocities.'), timing: bool('Use the mid-transit times.') }) },
  { name: 'set_free', group: 'fit',
    description: 'Choose which parameters the fit samples. Keys in "free" become free (with a default prior if they had none); keys in "fixed" are held at their current value. Others are left as they are. ars (a/R*) can never be free. Naming an optional key turns its term on: lambda and vsini for the spin–orbit angle from velocities through a transit (Rossiter–McLaughlin), secosw and sesinw to sample the eccentricity without its edge at zero, jitlc for extra light-curve noise, dil for dilution. With only velocities in the fit, free mplanet (with per, tmid, ecc, omega, jit@rv1): get_derived then gives the planet mass and K.',
    parameters: obj({ free: { type: 'array', items: { type: 'string' }, description: `Keys to free, e.g. ["ecc", "omega"]. ${KEY}` }, fixed: { type: 'array', items: { type: 'string' }, description: 'Keys to hold fixed.' } }) },
  { name: 'set_prior', group: 'fit',
    description: 'Set the prior of one parameter. uniform: a = minimum, b = maximum. normal: a = mean, b = standard deviation. For tmid, a (and b when uniform) may be absolute dates. Changing a prior changes the evidence: compare only runs with the same priors on shared parameters.',
    parameters: obj({ key: str(KEY), type: str('Prior family.', { enum: ['uniform', 'normal'] }), a: num('uniform: minimum. normal: mean.'), b: num('uniform: maximum. normal: standard deviation.') }, ['key', 'type', 'a', 'b']) },
  { name: 'set_sampler', group: 'fit',
    description: 'Sampler settings; set every value the user gives in one call. method "importance" refines the current values with adaptive importance sampling (a few thousand likelihood calls: for a slow model with one solution, such as an N-body fit after add_companion; it reports not converged when the posterior is not one peak), "nested" (default) searches the whole prior. max_seconds is in seconds (2 minutes = 120). nlive: live points (default 400; 100 to 200 for a quick look, more for a final run). max_calls: stop after this many likelihood calls. max_seconds: wall-clock limit. A run that stops on a budget is not converged and its evidence is only a lower bound.',
    parameters: obj({ method: { type: 'string', enum: ['nested', 'importance'], description: 'Sampling method.' }, nlive: int('Live points.', { minimum: 30, maximum: 4000 }), frac_remain: num('Stop when this fraction of the evidence remains (default 0.01).'), max_calls: int('Budget of likelihood calls.'), max_seconds: num('Wall-clock budget in seconds.'), seed: int('Random seed.') }) },
  { name: 'run_fit', group: 'fit', long: true,
    description: 'Run nested sampling with the current free parameters, priors and data, wait for it to finish, and return the result: evidence ln Z, convergence, each free parameter as median +/- interval, key derived quantities, warnings. Takes seconds to minutes. At least one parameter must be free.',
    parameters: obj({ label: str('Short name for this run in the comparison table, e.g. "circular".') }) },
  { name: 'fit_progress', group: 'fit', readOnly: true, needs: 'progress',
    description: 'How far a running fit is: iterations, likelihood calls, the evidence so far and the fraction that remains.',
    parameters: obj({}) },
  { name: 'stop_fit', group: 'fit',
    description: 'Stop a fit that is running. The partial posterior is kept but is not converged.',
    parameters: obj({}) },

  // ---- results ------------------------------------------------------------------------------------------------
  { name: 'get_results', group: 'results', readOnly: true,
    description: 'The current fit result: evidence, convergence, chi-squared, fitted parameters (median, +, -), warnings; with derived=true also every derived quantity (impact parameter b, duration t14, planet radius, K, a/R*, density, equilibrium temperature). Quote these numbers; never compute your own.',
    parameters: obj({ derived: bool('Include all derived quantities.'), keys: { type: 'array', items: { type: 'string' }, description: 'Only these parameter or derived keys.' } }) },
  { name: 'explain_results', group: 'results', readOnly: true,
    description: 'The current fit explained in plain words by the software: what each main number means (radius ratio, depth in percent, planet radius, inclination and impact parameter, duration in hours, eccentricity, fit quality, evidence), with unit conversions already done, plus the warnings. Use this when the user asks what the results mean, and relay its sentences.',
    parameters: obj({}) },
  { name: 'get_derived', group: 'results', readOnly: true,
    description: 'The derived quantities of the system as the software computes them (impact parameter, durations, planet radius and mass, K, a/R*, densities, equilibrium temperature), with intervals when a fit exists. After a fit of radial velocities (run_fit with mplanet free) it is where the planet mass and K come from. Call it after lookup_planet for "radius of / mass of / how hot is / transit depth of / transit duration of" a planet. Quote them; never derive a quantity yourself.',
    parameters: obj({ planet: str('Planet letter (default: all planets).') }) },
  { name: 'list_runs', group: 'results', readOnly: true,
    description: 'The fits made so far (the run history): id, label, free parameters, ln Z with its error, whether each converged. restore_run brings one back.',
    parameters: obj({}) },
  { name: 'restore_run', group: 'results', needs: 'restoreRun',
    description: 'Bring an earlier run back: its set-up, values and posterior become the current ones (undo returns to where you were).',
    parameters: obj({ run: { type: ['integer', 'string'], description: 'Run id from list_runs or compare_runs, e.g. 2.' } }, ['run']) },
  { name: 'compare_runs', group: 'results', readOnly: true,
    description: 'Compare the runs made on the current data: ln Z of each, its difference from the best run, and the reading in words (indistinguishable, weakly / moderately / strongly disfavoured) with the cautions that apply. Report the reading and cautions as returned; do not reinterpret the numbers.',
    parameters: obj({}) },
  { name: 'run_experiment', group: 'results', long: true,
    description: 'Run a queue of fits one after another on the current data and compare them: "eccentricity" (circular orbit against free e and omega), "limb_darkening" (coefficients fixed against free), "airmass" (with and without the airmass slope), "companion" (without and with one planet of the system), or "custom" with your own variants. Waits for every run, then returns the comparison table, the reading and cautions as the analyzer computes them, and writes a Markdown report file. Use this instead of calling run_fit several times.',
    parameters: obj({ kind: str('Which experiment.', { enum: ['eccentricity', 'limb_darkening', 'airmass', 'companion', 'custom'] }),
      planet: str('For kind "companion": letter of the planet to fit with and without (default: the last one).'),
      variants: { type: 'array', description: 'For kind "custom": the models to compare, each applied on top of the current set-up.', items: obj({ name: str('Short name, e.g. "free period".'), free: { type: 'array', items: { type: 'string' }, description: 'Keys to free.' }, fixed: { type: 'object', description: 'Keys to hold fixed, with the value to hold each at, e.g. {"ecc": 0}.', additionalProperties: { type: 'number' } },
        setup: { type: 'array', description: 'Other changes that make this variant, as tool calls run before its fit, e.g. [{"tool": "set_limb_darkening", "args": {"law": "linear"}}]. Allowed: set_parameters, set_prior, set_kepler, set_limb_darkening, add_planet, remove_planet, set_phase_curve, set_moon, set_nbody, choose_data.', items: obj({ tool: str('Tool name.'), args: { type: 'object', description: 'Its arguments.', additionalProperties: true } }, ['tool']) } }, ['name']) },
      report: str('File name of the report (default "experiment_report.md").') }, ['kind']) },

  // ---- timing -------------------------------------------------------------------------------------------------
  { name: 'measure_transit_times', group: 'timing', long: true, confirm: 'With load=true the measured times replace the planet\'s timing list.',
    description: 'Measure the mid-transit time of every transit in the loaded light curve, each with its uncertainty. Call it when the light curve holds several transits (a TESS light curve, tess_windows with load=true, several nights, simulate_light_curve with n_epochs) and the user wants transit times, an O − C diagram, a new ephemeris or a search for timing variations from the data themselves. The planet\'s period, mid-transit time and transit shape must be set first (lookup_planet). load=true makes the good times the timing list: follow with fit_ephemeris, then timing_periodogram. Times a transit could not give are marked bad with the reason. Seconds to a minute.',
    parameters: obj({ planet: str('Planet letter (default: the first).'), load: bool('true: put the good times into the timing list of that planet (replaces it), ready for fit_ephemeris and timing_periodogram. Default false: measure and report only.'), file: str('CSV file to write the times to (default timing/<system>-<letter>-measured.csv).') }) },
  { name: 'find_transit_times', group: 'timing', where: 'browser',
    description: 'Load the published mid-transit times of a planet from the site\'s copy into the timing list (the Timing tab\'s "Published times"): the ESL TESS survey\'s own times, Ivshina & Winn 2022, Kepler and other catalogues, each transit counted once, BJD_TDB. Load the planet first (lookup_planet) or give its name. Then fit_ephemeris, timing_periodogram, companion_estimate. Replaces the timing list.',
    parameters: obj({ name: str('Planet name (default: the planet on show).'), include_papers: bool('Also the NASA archive\'s one reference epoch per paper (often a fit to several transits). Default false.') }) },
  { name: 'fit_ephemeris', group: 'timing', readOnly: true,
    description: 'Fit a linear and a quadratic ephemeris to a planet\'s mid-transit times (load the planet, or give "period"). Returns T0 and the period with uncertainties, chi-squared and BIC of each, the period change dP/dt, and the next predicted transits. Needs at least 2 times (4 for the quadratic). The loaded planet\'s period counts the orbits between the times. A "period" given is an approximation: the period near it that counts the orbits is used, and the result says so. With no planet loaded and no period, the period is found from the times themselves (3 or more) and kept as the planet\'s. When the times do not follow the period, the result gives the period they do follow.',
    parameters: obj({ planet: str('Planet letter (default: the first).'), period: num('Approximate period (d), when no planet is loaded or the loaded planet\'s period does not fit the times.'), upcoming: int('Transits to predict (default 3).', { minimum: 0, maximum: 20 }) }) },
  { name: 'timing_periodogram', group: 'timing', readOnly: true,
    description: 'Search the timing residuals (O - C) for a periodic variation: highest periodogram peaks with false-alarm probabilities, the comparison of linear and sinusoidal models, and a verdict in words with its caveats. Needs at least 6 times. Takes about a second with the analytic false-alarm probabilities (the default). "bootstrap" adds resampled ones and is slow: about 0.5 s per resampling at 450 times, 0.03 s at 20; it is cut to what runs in about 20 s, and the result then says so. Report the verdict as returned.',
    parameters: obj({ planet: str('Planet letter (default: the first).'), bootstrap: int('Bootstrap resamplings for the false-alarm probability (default 0: analytic only, fast). Leave it out unless the user asks for a bootstrap.', { minimum: 0, maximum: 2000 }) }) },
  { name: 'noise_report', group: 'results', readOnly: true,
    description: 'Measure the noise of the loaded light curve on the residuals of the current model, per epoch: scatter (rms), point-to-point white noise, the error bars as given and their ratio to the scatter, and the red-noise factor beta from the time-averaging test (scatter of binned residuals over the white-noise expectation, at bin durations from 5 min to 4 h), with a verdict. Call it when the user asks about noise, red or correlated noise, or whether the error bars are right. Changes nothing.',
    parameters: obj({}) },
  { name: 'residual_periodogram', group: 'timing', readOnly: true,
    description: 'Search the residuals of the current model for another periodic signal (a further planet, stellar rotation, a systematic): a Lomb-Scargle periodogram of the radial-velocity residuals (each instrument about its own zero point, jitter included) or of the light-curve residuals, the strongest peaks with false-alarm probabilities, which peaks are a known planet, a harmonic or a 1-day alias, and a verdict. Run it after a fit. A candidate period is tested by add_planet with that period, a new fit and compare_runs.',
    parameters: obj({ data: str('"rv", "lc" or "auto" (default: velocities when loaded, else the light curve).', { enum: ['auto', 'rv', 'lc'] }), min_period: num('Shortest period searched, days.'), max_period: num('Longest period searched, days.') }) },
  { name: 'compute_model', group: 'timing', readOnly: true,
    description: 'Evaluate the model at the current parameter values: transit depth, duration, impact parameter, chi-squared against the loaded data and the scatter of the residuals. With file set, also writes the model curve (time, model flux, data, residual) as CSV for the user.',
    parameters: obj({ file: str('File name for the curve, e.g. "model.csv". Omit for the summary only.') }) },

  // ---- views and exports --------------------------------------------------------------------------------------
  { name: 'set_view', group: 'view', where: 'browser',
    description: 'Change what the page shows: the side tab (system, data, fit, results, timing), the plot (light curve or radial velocities), folding on the period, all planets together, or which planet is on show.',
    parameters: obj({ tab: str('Side tab to open.', { enum: ['system', 'data', 'fit', 'results', 'timing'] }), plot: str('Lower plot.', { enum: ['lc', 'rv'] }), fold: bool('Fold the plot on the period.'), all_planets: bool('Show every planet\'s model.'), planet: str('Letter of the planet to show.') }) },
  { name: 'export_file', group: 'export',
    description: 'Write one or several result files and give them to the user: session (the whole analysis as JSON, reloadable), report (Markdown: system, data, priors, results), python (a script that reproduces the fit), latex (tables), results_csv (fitted and derived values), samples_csv (posterior draws), light_curve_csv, velocities_csv, timing_csv.',
    parameters: obj({ kinds: { type: 'array', description: 'Every file to write in this call, e.g. ["report", "session"].', items: { type: 'string', enum: ['session', 'report', 'python', 'latex', 'results_csv', 'samples_csv', 'light_curve_csv', 'velocities_csv', 'timing_csv'] } }, name: str('File name, only when a single file is written (a sensible default is used when omitted).') }, ['kinds']) },
  { name: 'write_report', group: 'export', where: 'browser',
    description: 'Write the standard project report and give it to the user: one Markdown file with, always in this order, a summary of the headline numbers, the target and observation (from the observing project), the data reduction (from the photometry page), the system, data, fit set-up and result, the comparison of the runs made in this conversation, a methods paragraph with citations, the figures, how to reproduce it, and the references; with it a BibTeX file, the session file, and the light-curve and corner figures. Call it at the end of an analysis, after run_fit (and run_experiment when models were compared).',
    parameters: obj({ title: str('Report title (default: the project or system name).'), author: str('Author line, only if the user gave a name.'), figures: bool('Also write the figures (default true).') }) },
  { name: 'get_figure', group: 'export', where: 'browser',
    description: 'Make a figure of the analysis as a PNG: it is shown in the chat and listed with the files for download. Figures: light_curve (with model and residuals), residuals, rv (radial velocities), corner (posterior; needs a fit), oc (timing O - C), phase (phase curve), map (brightness map), moon, system (the 3D view), periodogram and limb_darkening (these two must be on screen).',
    parameters: obj({ which: str('Which figure.', { enum: ['light_curve', 'residuals', 'rv', 'corner', 'oc', 'phase', 'map', 'moon', 'system', 'periodogram', 'limb_darkening'] }), name: str('File name (default: <which>.png).'), dark: bool('true: dark background (default: white, as for print).') }, ['which']) },
  { name: 'import_session', group: 'export', confirm: 'Opening a session file replaces everything that is loaded now.',
    description: 'Open an ESL session file (JSON written by export_file kind "session" or by the analyzer\'s Save) from the attached files. Replaces everything loaded, and restores the stored result if the file has one.',
    parameters: obj({ file: str('Name of the attached session file.') }, ['file']) },

  // ---- local saves --------------------------------------------------------------------------------------------
  { name: 'save_analysis', group: 'saves',
    description: 'Save the current analysis (system, data, set-up, result) under a name so it can be reopened later with open_saved.',
    parameters: obj({ name: str('Name of the saved analysis.') }, ['name']) },
  { name: 'list_saved', group: 'saves', readOnly: true,
    description: 'List the saved analyses (id, name, date).',
    parameters: obj({}) },
  { name: 'open_saved', group: 'saves', confirm: 'Opening a saved analysis replaces everything that is loaded now.',
    description: 'Reopen a saved analysis by its id from list_saved. Replaces what is loaded.',
    parameters: obj({ id: { description: 'Id from list_saved.', type: ['string', 'number'] } }, ['id']) },
  { name: 'delete_saved', group: 'saves', confirm: 'Deleting a saved analysis is permanent.',
    description: 'Delete a saved analysis by its id. Permanent.',
    parameters: obj({ id: { description: 'Id from list_saved.', type: ['string', 'number'] } }, ['id']) },
  { name: 'undo', group: 'saves',
    description: 'Undo the last change to the analysis (or redo with redo=true).',
    parameters: obj({ redo: bool('true: redo instead.') }) },

  // ---- files --------------------------------------------------------------------------------------------------
  { name: 'list_files', group: 'files', readOnly: true,
    description: 'List the conversation files: those the user attached and those you wrote (name, size, a one-line guess of what each holds).',
    parameters: obj({}) },
  { name: 'explain_method', group: 'knowledge', readOnly: true,
    description: 'How this site computes something, from its Methods document: the equations as implemented (LaTeX), the assumptions and limits, the checks against other codes, and which source file does it. Use it for any question "what is X / how is X calculated / what does the model assume / how accurate is it" about a method, a model or a term of this site (limb darkening, nested sampling, the evidence, equilibrium temperature), before answering: a definition recalled from memory may not be what this site implements. Without arguments: the list of sections.',
    parameters: obj({ query: str('The question in words, e.g. "equilibrium temperature" or "how is the evidence estimated".'), topic: str('A section id from the list, when known (e.g. "rv", "transit", "sampler").') }) },
  { name: 'read_source', group: 'knowledge', readOnly: true,
    description: 'The exact source code of one function of this site (from the file a Methods section names under "code"), to quote or to derive a result step by step. Without symbol: the names the file defines.',
    parameters: obj({ file: str('Path in the repository, e.g. "src/core/rv.js".'), symbol: str('Function or constant name, e.g. "semiAmplitude".') }, ['file']) },
  { name: 'read_file', group: 'files', readOnly: true,
    description: 'Look inside a file as text. Small files come back whole; large ones as a summary (lines, columns, numeric range of each column) plus the first lines. To use a data file, do not copy its rows: pass its name to load_light_curve, load_radial_velocities or set_timings. A file a tool wrote holds what that tool already returned: answer from the tool\'s reply instead of reading the file back. At most 8000 characters a call and 16000 of one file.',
    parameters: obj({ name: str('File name from list_files.'), max_chars: int('Most characters to return (default 2000; at most 8000 are returned).', { minimum: 200, maximum: 20000 }), offset: int('Start at this character (to read on).', { minimum: 0 }) }, ['name']) },
  { name: 'write_file', group: 'files',
    description: 'Write a text file (CSV, JSON, Markdown, a Python script) and give it to the user as a download. For standard outputs prefer export_file, which writes them from the analysis itself.',
    parameters: obj({ name: str('File name with extension, e.g. "notes.md".'), content: str('The whole text of the file.') }, ['name', 'content']) },
];

export const TOOL_BY_NAME = Object.fromEntries(TOOL_SPECS.map((t) => [t.name, t]));
export const toolsFor = (where) => TOOL_SPECS.filter((t) => !t.where || t.where === where);

/** The OpenAI "tools" array for a list of specs. */
export const openAITools = (specs) => specs.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

// ---- checking a call against its schema ------------------------------------------------------------------------
// Small models misspell and invent arguments. A refusal names every problem and what the tool does take, so the
// next attempt can be right (the wording follows what worked in the owner's other harness).

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const fits = (v, type) => { const t = typeOf(v); return [].concat(type).some((x) => x === t || (x === 'number' && t === 'integer')); };
function near(word, options) {
  const w = String(word).toLowerCase().replace(/[^a-z0-9]/g, '');
  return options.find((o) => { const x = o.toLowerCase().replace(/[^a-z0-9]/g, ''); return x === w || x.startsWith(w) || w.startsWith(x) || x.includes(w) || w.includes(x); });
}
/** Coerce the easy mistakes in place ("0.1" for a number, "true" for a boolean, a single string for a list) and list the rest. */
function checkValue(v, schema, path, errors, set) {
  if (!schema || !schema.type) return;
  if (!fits(v, schema.type)) {
    const want = [].concat(schema.type);
    if (typeof v === 'string' && (want.includes('number') || want.includes('integer')) && v.trim() !== '' && Number.isFinite(Number(v))) { v = Number(v); set(v); }
    else if (typeof v === 'string' && want.includes('boolean') && /^(true|false)$/i.test(v)) { v = /^true$/i.test(v); set(v); }
    else if (want.includes('null') && typeof v === 'string' && /^(null|none|)$/i.test(v.trim())) { v = null; set(v); return; }
    else if (want.includes('array') && typeof v === 'string') { v = [v]; set(v); }
    else if (want.includes('integer') && typeof v === 'number' && Number.isFinite(v)) { v = Math.round(v); set(v); }
    else if (want.includes('string') && typeof v === 'number') { v = String(v); set(v); }
    else { errors.push(`${path} should be ${want.join(' or ')}, not ${typeOf(v)}`); return; }
  }
  if (schema.enum && !schema.enum.includes(v)) { const n = typeof v === 'string' && near(v, schema.enum); if (n) set(n); else errors.push(`${path} must be one of ${schema.enum.join(', ')} (got ${JSON.stringify(v)})`); return; }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) errors.push(`${path} must be a finite number`);
    if (schema.minimum !== undefined && v < schema.minimum) errors.push(`${path} must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && v > schema.maximum) errors.push(`${path} must be at most ${schema.maximum}`);
  }
  if (Array.isArray(v) && schema.items) v.forEach((x, i) => checkValue(x, schema.items, `${path}[${i}]`, errors, (y) => (v[i] = y)));
  if (typeOf(v) === 'object' && schema.properties) checkObject(v, schema, path, errors);
  else if (typeOf(v) === 'object' && schema.additionalProperties && typeof schema.additionalProperties === 'object') for (const k of Object.keys(v)) checkValue(v[k], schema.additionalProperties, `${path}.${k}`, errors, (y) => (v[k] = y));
}
function checkObject(args, schema, path, errors) {
  const props = schema.properties || {}, names = Object.keys(props);
  for (const k of Object.keys(args)) {
    if (k in props) continue;
    if (schema.additionalProperties !== false) continue;
    const n = near(k, names.filter((x) => !(x in args)));
    if (n) { args[n] = args[k]; delete args[k]; continue; }
    errors.push(`${path}.${k} is not a known argument`);
  }
  for (const k of schema.required || []) if (args[k] === undefined || args[k] === null) errors.push(`${path}.${k} is required`);
  for (const k of Object.keys(args)) if (k in props) { if (args[k] === null) { delete args[k]; continue; } checkValue(args[k], props[k], `${path}.${k}`, errors, (y) => (args[k] = y)); }
}
/**
 * Check (and gently repair) the arguments of a call. Returns { args, error }: error is null when the call can
 * run, otherwise one sentence listing every problem and the arguments the tool takes.
 */
/**
 * String arrays as small models write them, put right before the arguments are checked:
 *   ["a\",\"b\",\"c"]  (the whole list escaped into one string)  -> ["a", "b", "c"]
 *   "a, b, c" or "[\"a\", \"b\"]"  (a string where a list belongs)    -> ["a", "b", "c"]
 * Only where the schema says array of strings; nothing else is touched.
 */
function repairArrays(args, schema) {
  if (!schema || schema.type !== 'object' || !schema.properties || typeOf(args) !== 'object') return args;
  const split = (s) => String(s).split(/"\s*,\s*"|\\"\s*,\s*\\"/).flatMap((x) => x.split(/\s*,\s*(?=[A-Za-z_])/)).map((x) => x.replace(/^[\s"'\[\\]+|[\s"'\]\\]+$/g, '')).filter(Boolean);
  for (const [k, sub] of Object.entries(schema.properties)) {
    const v = args[k];
    if (sub && sub.type === 'array' && sub.items && sub.items.type === 'string') {
      if (typeof v === 'string') args[k] = split(v);
      else if (Array.isArray(v) && v.some((x) => typeof x === 'string' && /"\s*,\s*"|^\s*\[|\\"/.test(x))) args[k] = v.flatMap((x) => (typeof x === 'string' ? split(x) : [x]));
    } else if (sub && sub.type === 'object' && typeOf(v) === 'object') args[k] = repairArrays(v, sub);
  }
  return args;
}

export function checkArgs(spec, input) {
  let args = input;
  if (typeof args === 'string') { try { args = args.trim() ? JSON.parse(args) : {}; } catch { return { args: {}, error: `the arguments of ${spec.name} were not valid JSON. ${takes(spec)}` }; } }
  if (args === undefined || args === null) args = {};
  if (typeOf(args) !== 'object') return { args: {}, error: `the arguments of ${spec.name} must be a JSON object. ${takes(spec)}` };
  args = repairArrays(JSON.parse(JSON.stringify(args)), spec.parameters);
  const errors = [];
  checkObject(args, spec.parameters, 'args', errors);
  return { args, error: errors.length ? `${errors.join('; ')}. ${takes(spec)} Send the call again, corrected.` : null };
}
const takes = (spec) => { const p = Object.keys(spec.parameters.properties || {}), r = spec.parameters.required || []; return p.length ? `${spec.name} takes ${p.map((k) => (r.includes(k) ? k + ' (required)' : k)).join(', ')}.` : `${spec.name} takes no arguments.`; };

/** Problems with the table itself (used by the tests): returns a list of sentences, empty when it is well formed. */
export function lintSpecs(specs = TOOL_SPECS) {
  const out = [], seen = new Set();
  const walk = (s, where) => {
    if (!s || typeof s !== 'object') { out.push(`${where}: schema is not an object`); return; }
    if (!s.type && !s.enum) out.push(`${where}: no type`);
    if (s.type === 'object') { if (s.properties) for (const [k, v] of Object.entries(s.properties)) { walk(v, `${where}.${k}`); if (!v.description && v.type !== 'object') out.push(`${where}.${k}: no description`); } for (const r of s.required || []) if (!s.properties || !(r in s.properties)) out.push(`${where}: required "${r}" is not a property`); if (s.additionalProperties && typeof s.additionalProperties === 'object') walk(s.additionalProperties, `${where}.*`); }
    if (s.type === 'array') { if (!s.items) out.push(`${where}: array without items`); else walk(s.items, `${where}[]`); }
  };
  for (const t of specs) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(t.name)) out.push(`${t.name}: bad name`);
    if (seen.has(t.name)) out.push(`${t.name}: declared twice`); seen.add(t.name);
    if (!t.description || t.description.length < 30) out.push(`${t.name}: description too short`);
    if (t.description && t.description.length > 700) out.push(`${t.name}: description over 700 characters`);
    if (!t.parameters || t.parameters.type !== 'object') out.push(`${t.name}: parameters must be an object schema`); else walk(t.parameters, t.name);
    if (t.where && !['browser', 'mcp'].includes(t.where)) out.push(`${t.name}: where must be browser or mcp`);
    if (t.confirm && t.readOnly) out.push(`${t.name}: a read-only tool cannot need confirmation`);
  }
  return out;
}
