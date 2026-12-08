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
"""
from ._runtime import CoreError, RuntimeUnavailable, available_runtimes, runtime_info, set_runtime
from ._version import __version__
from .functions import (CatalogSystem, EphemerisFit, LimbDarkeningCoefficients, Periodogram, TimingPeriodogram, atmosphere, atmosphere_worlds, bands, catalog_location, core, derive, events,
                        fit_ephemeris, limb_darkening, lookup, mass_from_k, periodogram, radial_velocity, read_light_curve, read_rv, retrieve_atmosphere, search, semi_amplitude, star_bands, star_fit, gaia_xp, transit,
                        ArchiveVelocities, TransitTimes, archive_holdings, find_radial_velocities, find_transit_times, site_location, TessProduct, tess_product)
from .transits import (ClassifierTraining, KnownTransits, TessLightCurves, TransitSearch, TransitSignal, TransitVetting, characterize_transit, known_transits, tess_light_curves,
                       train_classifier, transit_search)
from .models import (FORMAT, FORMAT_VERSION, Chi2Parts, Data, Detrend, FitSettings, FreeParameter, LightCurve, LightCurveEpoch, LightCurveModel, Likelihood, LimbDarkening,
                     ModelEvaluation, ParameterSummary, Planet, PlanetParameters, Prior, Progress, Quantity, RadialVelocity, Result, RVModel, RVZeroPoint, Sampler,
                     Samples, Session, Software, Star, TimingModel, TimingPoint, Use)

__all__ = [
    "__version__", "Session", "Star", "LimbDarkening", "Planet", "PlanetParameters", "Data", "LightCurve", "LightCurveEpoch", "Detrend", "RadialVelocity", "TimingPoint",
    "FitSettings", "FreeParameter", "Prior", "Use", "Sampler", "Result", "ParameterSummary", "Quantity", "Chi2Parts", "RVZeroPoint", "Samples", "Software",
    "ModelEvaluation", "LightCurveModel", "RVModel", "TimingModel", "Likelihood", "Progress", "FORMAT", "FORMAT_VERSION",
    "transit", "radial_velocity", "semi_amplitude", "mass_from_k", "limb_darkening", "bands", "fit_ephemeris", "periodogram", "derive", "events",
    "read_light_curve", "read_rv", "lookup", "search", "catalog_location", "core", "atmosphere", "atmosphere_worlds", "retrieve_atmosphere", "star_fit", "star_bands", "gaia_xp", "find_radial_velocities", "archive_holdings", "find_transit_times", "tess_product", "TessProduct", "transit_search", "train_classifier", "ClassifierTraining", "characterize_transit", "tess_light_curves", "known_transits",
    "TransitSearch", "TransitSignal", "TransitVetting", "TessLightCurves", "KnownTransits", "TransitTimes", "ArchiveVelocities", "site_location",
    "EphemerisFit", "TimingPeriodogram", "Periodogram", "LimbDarkeningCoefficients", "CatalogSystem",
    "set_runtime", "available_runtimes", "runtime_info", "CoreError", "RuntimeUnavailable",
]
