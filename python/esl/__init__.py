# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Exoplanet Science Lab for Python.

The model, likelihood and nested sampler of https://exoplanet.science, executed from Python: the package bundles
the web application's JavaScript core and runs it in an embedded engine, so a fit here is the fit there.

Three ways in::

    import esl

    # 1. run an analysis exported from the browser
    fit = esl.Session.load("session.json").run(progress=True)

    # 2. build a system the way EXOTIC's multi-planet fitter does
    from esl import multi_fitter as m
    fit = m.MultiPlanetFit(m.MultiPlanetSystem(planets=..., free=..., bounds=..., transit=[...], radial_velocity=[...]))

    # 3. call the models
    flux = esl.transit(times, dict(rprs=0.1, ars=8.8, inc=87, per=3.5, tmid=0, ld=[0.4, 0.26]))
    titan = esl.atmosphere("Titan", wl_min=0.6, wl_max=5.3, R=100)      # spectra of a model atmosphere

    # 4. search a star's TESS light curves for transiting planets and vet what is found
    s = esl.transit_search(esl.tess_light_curves(name="TOI-270"))

    # 5. what is left once the known planets are out at their measured times; could a planet at that period stay?
    r = esl.residual_search(lc, [{"name": "b", "period": 8.80368, "t0": 2459735.8528, "times": measured}])
    d = esl.system_dynamics(star, planets, timing={"b": times}, candidates=[{"per": 9.12, "depth": 5e-4}])
"""
from ._runtime import CoreError, RuntimeUnavailable, available_runtimes, runtime_info, set_runtime
from ._version import __version__
from .functions import (CatalogSystem, EphemerisFit, LimbDarkeningCoefficients, Periodogram, TimingPeriodogram, atmosphere, atmosphere_worlds, bands, catalog_location, core, derive, events,
                        fit_ephemeris, limb_darkening, lookup, mass_from_k, periodogram, radial_velocity, read_light_curve, read_rv, retrieve_atmosphere, search, semi_amplitude, star_bands, star_fit, gaia_xp, transit,
                        ArchiveVelocities, TransitTimes, archive_holdings, find_radial_velocities, find_transit_times, site_location, TessProduct, tess_product, SurveySystem, survey_system)
from .transits import (ClassifierTraining, KnownTransits, TessLightCurves, TransitSearch, TransitSignal, TransitVetting, characterize_transit, known_transits, tess_light_curves,
                       train_classifier, transit_search, ResidualSearch, residual_search)
from .followup import SystemDynamics, system_dynamics, TtvEstimate, ttv_companion_estimate
from .models import (FORMAT, FORMAT_VERSION, Chi2Parts, Data, Detrend, FitSettings, FreeParameter, LightCurve, LightCurveEpoch, LightCurveModel, Likelihood, LimbDarkening,
                     ModelEvaluation, ParameterSummary, Planet, PlanetParameters, Prior, Progress, Quantity, RadialVelocity, Result, RVModel, RVZeroPoint, Sampler,
                     Samples, Session, Software, Star, TimingModel, TimingPoint, Use)

__all__ = [
    "__version__", "Session", "Star", "LimbDarkening", "Planet", "PlanetParameters", "Data", "LightCurve", "LightCurveEpoch", "Detrend", "RadialVelocity", "TimingPoint",
    "FitSettings", "FreeParameter", "Prior", "Use", "Sampler", "Result", "ParameterSummary", "Quantity", "Chi2Parts", "RVZeroPoint", "Samples", "Software",
    "ModelEvaluation", "LightCurveModel", "RVModel", "TimingModel", "Likelihood", "Progress", "FORMAT", "FORMAT_VERSION",
    "transit", "radial_velocity", "semi_amplitude", "mass_from_k", "limb_darkening", "bands", "fit_ephemeris", "periodogram", "derive", "events",
    "read_light_curve", "read_rv", "lookup", "search", "catalog_location", "core", "atmosphere", "atmosphere_worlds", "retrieve_atmosphere", "star_fit", "star_bands", "gaia_xp", "find_radial_velocities", "archive_holdings", "find_transit_times", "tess_product", "TessProduct", "survey_system", "SurveySystem", "transit_search", "train_classifier", "ClassifierTraining", "characterize_transit", "tess_light_curves", "known_transits", "residual_search", "ResidualSearch", "system_dynamics", "SystemDynamics",
    "TransitSearch", "TransitSignal", "TransitVetting", "TessLightCurves", "KnownTransits", "TransitTimes", "ArchiveVelocities", "site_location",
    "TtvEstimate", "ttv_companion_estimate", "EphemerisFit", "TimingPeriodogram", "Periodogram", "LimbDarkeningCoefficients", "CatalogSystem",
    "set_runtime", "available_runtimes", "runtime_info", "CoreError", "RuntimeUnavailable",
]
