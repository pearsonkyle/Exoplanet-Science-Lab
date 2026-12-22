# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""The pieces of the core a scientist calls directly: models, limb darkening, ephemerides, the catalogue.

Each function hands its arguments to the JavaScript core and returns numpy arrays or small pydantic models.
"""
from __future__ import annotations

import os
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

import numpy as np
from pydantic import Field

from . import _runtime
from .models import Array, IntArray, LightCurve, Model, RadialVelocity, Session

ParamsLike = Union[Mapping[str, Any], Model, Sequence[Union[Mapping[str, Any], Model]]]

_LAW_BY_COUNT = {0: "uniform", 1: "linear", 2: "quadratic", 4: "nonlinear"}


def _params(p: Any) -> Dict[str, Any]:
    """One planet's parameters as the core takes them. Accepts ESL keys (``ld``, ``law``) and EXOTIC's (``u0..u3``)."""
    d = dict(p.model_dump(exclude_none=True) if hasattr(p, "model_dump") else p)
    if "parameters" in d and isinstance(d["parameters"], Mapping):      # an esl.Planet
        d = dict(d["parameters"])
    if "ld" not in d and "u0" in d:
        d["ld"] = [d.get(f"u{i}", 0.0) for i in range(4)]
        d.setdefault("law", "nonlinear")
    if "ld" in d:
        d["ld"] = [float(x) for x in d["ld"]]
    law = d.pop("law", None) or d.pop("ldLaw", None) or d.pop("ld_law", None)
    d["ldLaw"] = law or _LAW_BY_COUNT.get(len(d.get("ld", [])), "uniform")
    return {k: (float(v) if isinstance(v, (int, float, np.floating, np.integer)) and not isinstance(v, bool) else v) for k, v in d.items()}


def _many(params: ParamsLike) -> Any:
    if isinstance(params, (list, tuple)):
        return [_params(p) for p in params]
    return _params(params)


def transit(times: Any, params: ParamsLike, *, exptime: float = 0.0, supersample: Union[int, str] = "auto") -> np.ndarray:
    """Transit light curve (relative flux, 1 out of transit).

    ``params``: ``rprs, ars, inc, per, tmid, ecc, omega`` and limb darkening as ``ld=[...]`` with ``law``
    (uniform, linear, quadratic, kipping, sqrt, nonlinear), or EXOTIC's ``u0..u3`` (the four Claret coefficients).
    Without ``ars``, ``mstar`` and ``rstar`` (and ``mplanet``) give it through Kepler's law. A list of parameter
    sets gives the product of the planets' transits. ``exptime`` (days) averages the model over each exposure;
    ``supersample`` is the number of sub-samples, or "auto" (as many as ingress needs).
    """
    t = np.asarray(times, dtype=float)
    return np.asarray(_runtime.call("transit", t.reshape(-1), _many(params), {"exptime": exptime, "supersample": supersample}), dtype=float).reshape(t.shape)


def radial_velocity(times: Any, params: ParamsLike, *, rvlin: float = 0.0, rvquad: float = 0.0, tref: Optional[float] = None) -> np.ndarray:
    """Radial velocity of the star in m/s, positive when it recedes.

    ``params``: ``per, tmid, ecc, omega`` and either ``K`` [m/s] or ``mplanet`` [M_Jup], ``mstar`` [M_sun], ``inc``
    (K from the two-body formula). A list sums the planets. ``rvlin`` [m/s/d] and ``rvquad`` [m/s/d^2] add a trend
    about ``tref`` (default: the first time).
    """
    t = np.asarray(times, dtype=float)
    return np.asarray(_runtime.call("radialVelocity", t.reshape(-1), _many(params), {"rvlin": rvlin, "rvquad": rvquad, "tref": tref}), dtype=float).reshape(t.shape)


def semi_amplitude(per: float, mplanet: float, mstar: float, ecc: float = 0.0, inc: float = 90.0) -> float:
    """K in m/s from the period [d], planet mass [M_Jup] and stellar mass [M_sun]."""
    return _runtime.call("semiAmplitude", dict(per=per, mplanet=mplanet, mstar=mstar, ecc=ecc, inc=inc))


def mass_from_k(K: float, per: float, mstar: float, ecc: float = 0.0, inc: float = 90.0) -> float:
    """Planet mass [M_Jup] that gives the semi-amplitude K [m/s]."""
    return _runtime.call("massFromK", dict(K=K, per=per, mstar=mstar, ecc=ecc, inc=inc))


class LimbDarkeningCoefficients(Model):
    coeffs: List[float]
    names: List[str]
    law: str
    band: str
    range: List[float] = Field(description="band edges [nm]")
    source: str = Field(description="'table' (37-band PHOENIX table), 'spectral' (wavelength-resolved PHOENIX table) or 'grey' (grey-atmosphere fallback)")
    clamped: bool = Field(description="the star is outside the table and the nearest edge was used")
    claret: List[float] = Field(description="the same profile as four Claret coefficients")
    physical: bool = Field(description="the profile is non-negative and does not brighten toward the limb")

    def __iter__(self):  # so that  u1, u2 = esl.limb_darkening(...)  works
        return iter(self.coeffs)


def limb_darkening(teff: float, logg: float = 4.44, feh: float = 0.0, band: Union[str, Sequence[float]] = "TESS", law: str = "nonlinear") -> LimbDarkeningCoefficients:
    """Limb darkening coefficients of a star from the bundled PHOENIX tables.

    ``band``: a name from ``esl.bands()`` ("TESS", "Kepler", "Johnson V", "Sloan r", "JWST NIRSpec PRISM", ...) or a
    wavelength range ``(nm, nm)`` between 200 and 5500 nm, served by the wavelength-resolved table.
    ``law``: uniform, linear, quadratic, kipping, sqrt or nonlinear.
    """
    if not isinstance(band, str):
        band = [float(band[0]), float(band[1])]
        _runtime.engine().load_spectral()
    return LimbDarkeningCoefficients.model_validate(_runtime.call("limbDarkening", dict(teff=teff, logg=logg, feh=feh), band, law))


def bands() -> List[str]:
    """Names of the bundled passbands."""
    return _runtime.call("info")["bands"]


class EphemerisFit(Model):
    """``T(E) = t0 + per E (+ dPdE E^2 / 2)`` by weighted least squares, uncertainties from the error bars as given."""

    order: int
    n: int
    k: int
    t0: float
    per: float
    dPdE: float = 0.0
    err: Dict[str, float]
    cov: List[List[float]]
    chi2: float
    dof: int
    bic: float
    dPdt: Optional[float] = Field(None, description="days per day (quadratic fits)")
    dPdtErr: Optional[float] = None
    epochs: IntArray
    residuals: Array = Field(description="observed minus fitted, days")
    model: Array
    maxFrac: Optional[float] = Field(None, description="largest distance of a time from a whole orbit, in periods, when epochs were counted")
    periodUsed: Optional[float] = Field(None, description="the period the epochs were counted with (days), when they were counted")
    periodSource: Optional[str] = Field(None, description="given, refined (near the period given) or times (found from the times alone)")
    periodAliases: List[float] = Field(default_factory=list, description="shorter periods that fit as well, when the period was found from the times")
    predictions: List[Dict[str, float]] = Field(default_factory=list)

    @property
    def reduced_chi2(self) -> float:
        return self.chi2 / max(1, self.dof)

    @property
    def dPdt_ms_per_year(self) -> Optional[float]:
        return None if self.dPdt is None else self.dPdt * 365.25 * 86400e3

    def summary(self) -> str:
        """The fit in a few readable lines (what ``print(fit)`` shows)."""
        kind = "Quadratic" if self.order == 2 else "Linear"
        lines = [f"{kind} ephemeris from {self.n} times",
                 f"  T0 = {self.t0:.6f} +- {self.err.get('t0', float('nan')):.6f} BJD_TDB",
                 f"  P  = {self.per:.8f} +- {self.err.get('per', float('nan')):.8f} d"]
        if self.order == 2 and self.dPdt is not None:
            lines.append(f"  dP/dt = {self.dPdt_ms_per_year:.2f} +- {(self.dPdtErr or 0) * 365.25 * 86400e3:.2f} ms per year")
        lines.append(f"  chi2 = {self.chi2:.1f} for {self.dof} degrees of freedom (reduced {self.reduced_chi2:.2f}), BIC = {self.bic:.1f}")
        if self.reduced_chi2 > 2:
            lines.append("  reduced chi2 well above 1: the error bars are too small for this model, or the times vary in another way")
        for p in self.predictions[:5]:
            lines.append(f"  epoch {p.get('epoch')}: {p.get('t', float('nan')):.5f} +- {1440 * p.get('err', float('nan')):.1f} min")
        return "\n".join(lines)

    def __str__(self) -> str:
        return self.summary()


def fit_ephemeris(times: Any, errors: Any, epochs: Any = None, period: Optional[float] = None, t_ref: Optional[float] = None,
                  order: int = 1, predict: Optional[Sequence[int]] = None, refine_period: bool = True) -> EphemerisFit:
    """Linear (``order=1``) or quadratic (``order=2``) ephemeris from mid-transit times.

    Give the orbit numbers as ``epochs``, or a ``period`` to count them with (from ``t_ref``, default the first time).
    A period given is an approximation: the period within 15% of it that counts the orbits best is used when it fits
    clearly better (``refine_period=False`` keeps it as given). With neither, the period is found from the times
    themselves (three or more): the longest that puts every time on a whole orbit; its fractions fit as well and are
    listed in ``periodAliases``. ``periodUsed`` and ``periodSource`` (given, refined, times) say which was used.
    ``predict``: epochs at which to return the predicted time and its 1-sigma uncertainty.
    """
    opts = {"epochs": None if epochs is None else np.asarray(epochs).astype(int), "per": period, "tRef": t_ref, "order": order, "refinePeriod": refine_period, "predict": list(predict) if predict is not None else []}
    return EphemerisFit.model_validate(_runtime.call("fitEphemeris", np.asarray(times, dtype=float), np.asarray(errors, dtype=float), opts))


class Periodogram(Model):
    label: str = ""
    freq: Array
    period: Array = Field(description="epochs")
    power: Array
    fapLevels: List[Dict[str, float]] = Field(default_factory=list)
    peaks: List[Dict[str, Any]] = Field(default_factory=list)


class TimingPeriodogram(Model):
    """Lomb-Scargle search of timing residuals: periodograms, sinusoid models, BIC comparison and a verdict in words."""

    n: int
    order: int
    period: float = Field(description="days per epoch, from the baseline ephemeris")
    epochs: Array
    errs: Array
    residuals: Array
    periodograms: List[Optional[Periodogram]]
    models: List[Optional[Dict[str, Any]]]
    curves: List[Optional[Dict[str, Any]]] = Field(default_factory=list)
    best: int
    recommended: int
    significant: bool
    significant2: bool = False
    deltaBic: List[Optional[float]] = Field(default_factory=list)
    verdict: str = ""
    notes: List[str] = Field(default_factory=list)

    def summary(self) -> str:
        """The verdict in words, then the models compared (what ``print(pg)`` shows)."""
        lines = [self.verdict] if self.verdict else []
        for m in self.models:
            if m:
                lines.append(f"  {m.get('name', m.get('key')):<18s} chi2 = {m.get('chi2', float('nan')):.1f}  BIC = {m.get('bic', float('nan')):.1f}" +
                             "".join(f"  [period {t['period']:.2f} epochs = {t['periodDays']:.1f} d, amplitude {1440 * t['amp']:.1f} min]" for t in m.get("terms", [])))
        return "\n".join(lines + [f"  note: {n}" for n in self.notes])

    def __str__(self) -> str:
        return self.summary()


def periodogram(times: Any, errors: Any, epochs: Any = None, period: Optional[float] = None, t_ref: Optional[float] = None, **options: Any) -> TimingPeriodogram:
    """Search mid-transit times for periodic timing variations (``timingPeriodogram`` of the core).

    Options as in ``src/core/periodogram.js``: ``order`` (1 or 2), ``oversample``, ``minPeriod``, ``maxPeriod``,
    ``normalization``, ``fapThreshold``, ``bootstrap`` (number of bootstrap periodograms), ``seed``, ``refine``,
    ``countPeriods``, ``nPeaks``.
    """
    opts = {"epochs": None if epochs is None else np.asarray(epochs).astype(int), "per": period, "tRef": t_ref, **options}
    return TimingPeriodogram.model_validate(_runtime.call("periodogram", np.asarray(times, dtype=float), np.asarray(errors, dtype=float), opts))


def derive(params: Any, star: Optional[Any] = None) -> Dict[str, float]:
    """The system table for one planet (``deriveSystem``): Rp, a, b, T14, T eclipse, K, T eq, densities, ...

    ``star``: ``rstar`` [R_sun], ``mstar`` [M_sun], ``teff`` [K], ``mplanet`` [M_Jup] (a dict or an ``esl.Star``).
    """
    p = _params(params)
    s = dict(star.model_dump(exclude_none=True) if hasattr(star, "model_dump") else (star or {}))
    for k in ("rstar", "mstar", "mplanet"):
        if k not in s and k in p:
            s[k] = p[k]
    return _runtime.call("derive", p, s)


def events(params: Any) -> Dict[str, float]:
    """Times of periastron and mid-eclipse nearest the transit, and the transit and eclipse durations (``eventTimes``)."""
    return _runtime.call("events", _params(params))


# ---- files ------------------------------------------------------------------------------------------------------

def _text(source: Union[str, Path]) -> str:
    if isinstance(source, Path) or (isinstance(source, str) and "\n" not in source and len(source) < 1024 and Path(source).exists()):
        return Path(source).read_text(encoding="utf-8", errors="replace")
    return str(source)


def read_light_curve(source: Union[str, Path], name: Optional[str] = None, exposure_min: float = 0.0, detrend: Optional[Dict[str, Any]] = None, **options: Any) -> LightCurve:
    """Read a light curve with the web application's reader: delimited text, AAVSO exoplanet reports, EXOTIC
    FinalLightCurve files, magnitudes, JD / MJD / BTJD / BKJD. ``source`` is a path or the text itself. Further
    numeric columns (centroids, sky, FWHM, ...) are kept in ``columns``; ``detrend`` (e.g. ``{"columns": ["xc", "yc"],
    "poly": 1}``, see :class:`esl.models.Detrend`) puts a systematics model built on them in the baseline."""
    label = name or (Path(source).stem if isinstance(source, Path) or (isinstance(source, str) and "\n" not in source) else "light curve")
    d = _runtime.call("parseLightCurve", _text(source), label, options)
    cols = d.get("columns") or None
    lc = LightCurve(name=label, time=d["time"], flux=d["f"], flux_err=d["e"], airmass=d.get("airmass"), exposure_min=exposure_min, columns=cols, detrend=detrend if cols else None)
    lc.__pydantic_extra__ = {"notes": d.get("notes", []), "time_system": d.get("timeSystem"), "flux_units": d.get("fluxUnits")}
    return lc


def read_rv(source: Union[str, Path], name: str = "RV") -> List[RadialVelocity]:
    """Read radial velocities (time, velocity, uncertainty, optional instrument column): one dataset per instrument, m/s."""
    d = _runtime.call("parseRV", _text(source), name)
    return [RadialVelocity(name=s["name"], time=s["t"], velocity=s["v"], velocity_err=s["e"]) for s in d["sets"]]


# ---- requests to services outside this machine: asked again a limited number of times ---------------------------

RETRY_STATUS = (408, 425, 429, 500, 502, 503, 504)
RETRY_MAX = 5


def _http(req: Union[str, urllib.request.Request], timeout: float = 30, *, tries: int = 3, also: Sequence[int] = (), wait: float = 2.0, what: Optional[str] = None) -> bytes:
    """The bytes a web address answers with. A failure that passes (a dropped connection, a timeout, a busy server:
    408, 429, 5xx, and the statuses in ``also``) is asked again, at most ``tries`` times (never more than
    ``RETRY_MAX``) with a growing pause; any other status is raised at once. Each try has ``timeout`` seconds."""
    import time
    if isinstance(req, str):
        req = urllib.request.Request(req, headers={"User-Agent": "esl-python"})
    n = max(1, min(RETRY_MAX, int(tries)))
    again = set(RETRY_STATUS) | set(also)
    last: Optional[BaseException] = None
    for k in range(n):
        if k:
            time.sleep(wait * k)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - callers build the address
                return r.read()
        except urllib.error.HTTPError as err:
            if err.code not in again:
                raise
            last = err
        except (TimeoutError, urllib.error.URLError, ConnectionError) as err:
            last = err
    if isinstance(last, urllib.error.HTTPError):
        raise last
    host = what or urllib.parse.urlparse(req.full_url).netloc
    raise TimeoutError(f"{host} did not answer in {n} {'try' if n == 1 else 'tries'} ({last})")



# ---- the catalogue ----------------------------------------------------------------------------------------------

# the site: its own domain once that is live, until then (and as a fallback) GitHub Pages
DEFAULT_SITES = ("https://exoplanet.science/", "https://pearsonkyle.github.io/Exoplanet-Science-Lab/")
DEFAULT_CATALOG_URL = DEFAULT_SITES[0] + "catalog/"
_site_cache: Dict[str, str] = {}


def site_location() -> str:
    """Where the site's files are read (the catalogue snapshot, the radial-velocity bundles): ``$ESL_SITE``, else
    ``public/`` of a repository checkout that contains this package, else the first web address of
    ``DEFAULT_SITES`` that answers."""
    env = os.environ.get("ESL_SITE")
    if env:
        return env
    for up in Path(__file__).resolve().parents:
        if (up / "public" / "catalog" / "index.json").exists():
            return str(up / "public")
    if "site" not in _site_cache:
        errors = []
        for base in DEFAULT_SITES:
            try:
                with urllib.request.urlopen(urllib.request.Request(base + "catalog/index.json", headers={"User-Agent": "esl-python"}), timeout=15):  # noqa: S310 - fixed site URLs
                    _site_cache["site"] = base
                    break
            except Exception as e:  # noqa: BLE001 - try the next address
                errors.append(f"{base}: {e}")
        else:
            raise RuntimeError("the site does not answer: " + "; ".join(errors))
    return _site_cache["site"]


def catalog_location() -> str:
    """Where ``lookup`` reads the archive snapshot: ``$ESL_CATALOG``, else ``catalog/`` of :func:`site_location`."""
    env = os.environ.get("ESL_CATALOG")
    if env:
        return env
    site = site_location()
    return site + "catalog/" if site.startswith(("http://", "https://")) else str(Path(site) / "catalog")


def _fetcher(where: str):
    if where.startswith(("http://", "https://")):
        base = where if where.endswith("/") else where + "/"

        def get(name: str) -> str:
            # urljoin resolves "../catalog-eu/planets.json" (the Encyclopaedia's snapshot beside the catalogue)
            return _http(urllib.parse.urljoin(base, name), 30).decode("utf-8")
        return get
    root = Path(where)
    return lambda name: (root / name).read_text(encoding="utf-8")


class CatalogSystem(Model):
    """What the catalogue holds for a name: the chosen reference per planet with its checks, and a session to start from."""

    host: str
    planet: Optional[str] = None
    planets: List[str] = Field(default_factory=list)
    ra: Optional[float] = Field(default=None, description="degrees, J2000 (the catalogue's)")
    dec: Optional[float] = None
    pmra: Optional[float] = Field(default=None, description="proper motion in RA, mas/yr (times cos dec)")
    pmdec: Optional[float] = None
    snapshot: Optional[str] = None
    catalogue: str = Field(default="nasa", description='"nasa" (the NASA Exoplanet Archive) or "exoplanet.eu" for a planet only the Exoplanet Encyclopaedia lists')
    system: Dict[str, Any] = Field(description="systemFromRows(): star, planets with values, sources, checks, alternatives, priors")
    session: Session = Field(description="values filled in, nothing free; each planet carries suggested_priors")


def lookup(name: str, catalog: Optional[Union[str, Path]] = None, use: str = "all") -> Optional[CatalogSystem]:
    """Parameters of a planet or host from the NASA Exoplanet Archive snapshot the web application uses (or, for a
    planet the archive does not list, the Exoplanet Encyclopaedia's; ``catalogue`` says which).

    For each planet the reference with the most complete and self-consistent set is chosen (``chooseParameters``),
    gaps are filled and labelled, and wide priors are suggested. ``use``: "transit", "rv", "ephemeris" or "all".
    ``catalog``: a folder or URL holding ``index.json`` and the shards (see ``catalog_location``). Returns None
    when the name is not in the snapshot.
    """
    where = str(catalog) if catalog is not None else catalog_location()
    out = _runtime.run_job("lookup", [name, {"use": use, "key": where}], fetch=_fetcher(where))
    return None if out is None else CatalogSystem.model_validate(out)


def search(query: str, catalog: Optional[Union[str, Path]] = None, limit: int = 12) -> List[Dict[str, Any]]:
    """Names in the catalogue that start with or contain ``query``."""
    where = str(catalog) if catalog is not None else catalog_location()
    return _runtime.run_job("search", [query, {"key": where, "limit": limit}], fetch=_fetcher(where))


# ---- radial velocities of the public archives ----------------------------------------------------------------------

class ArchiveVelocities(Model):
    """What :func:`find_radial_velocities` found: every set of every archive (``sets``), and what each archive answered
    (``sources``). Each set has ``id``, ``source``, ``instrument``, ``points``, ``unique`` (observations no better-ranked
    archive holds), ``reference``, ``bibcode``, ``credit`` and the points (``unique_points``, ``all``)."""

    ra: float
    dec: float
    radius_arcsec: float
    retrieved: str
    sets: List[Dict[str, Any]]
    sources: List[Dict[str, Any]]
    name: Optional[str] = None

    def table(self) -> str:
        """One line per set: id, points, unique points, first and last time, median error."""
        rows = [f"{'set':48s} {'points':>6s} {'unique':>6s} {'first':>14s} {'last':>14s} {'err m/s':>8s}"]
        for x in self.sets:
            rows.append(f"{x['id'][:48]:48s} {x['points']:6d} {x['unique']:6d} {x['first'] or 0:14.5f} {x['last'] or 0:14.5f} {x['median_error'] or 0:8.2f}")
        return "\n".join(rows)

    def pick(self, ids: Optional[Sequence[str]] = None, min_points: int = 2, whole: bool = False) -> List[RadialVelocity]:
        """The sets to fit, as datasets of a session (provenance under ``source``): by id (default all), with at least
        ``min_points`` unique observations. ``whole=True`` keeps exposures a better-ranked archive also holds (a fit
        then counts them twice)."""
        sets = _runtime.call("invoke", "rvarchive.pickSets", [self.to_dict(), {"ids": list(ids) if ids else None, "minPoints": min_points, "whole": whole}])
        return [RadialVelocity(**x) for x in sets]

    def to_csv(self, path: Optional[Union[str, Path]] = None, ids: Optional[Sequence[str]] = None, min_points: int = 2, whole: bool = False) -> str:
        """CSV (bjd_tdb, rv_ms, err_ms, instrument) of the picked sets, with their papers and credits as # lines;
        written to ``path`` when given. :func:`read_rv` and the web page read it back."""
        sets = _runtime.call("invoke", "rvarchive.pickSets", [self.to_dict(), {"ids": list(ids) if ids else None, "minPoints": min_points, "whole": whole}])
        text = _runtime.call("invoke", "rvarchive.velocityCsv", [self.to_dict(), sets])
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    def credits(self) -> List[str]:
        """The acknowledgements the archives of the found sets ask for (DACE, CARMENES, Gaia)."""
        return sorted({x["credit"] for x in self.sets if x.get("credit")})


def find_radial_velocities(name: Optional[str] = None, *, ra: Optional[float] = None, dec: Optional[float] = None,
                           pmra: Optional[float] = None, pmdec: Optional[float] = None, radius: float = 10,
                           sources: Optional[Sequence[str]] = None, bundles: bool = True, site: Optional[str] = None, timeout: float = 30) -> ArchiveVelocities:
    """Search the public radial-velocity archives at a star: Keck/HIRES (Butler et al. 2017, Tal-Or et al. 2019, the
    California Legacy Survey), ESO/HARPS (RVBank 2020 and 2024, ESO's pipeline catalogue), Lick (Fischer et al. 2014)
    through VizieR and ESO's TAP; and the copies kept with the site (DACE, CARMENES DR1, Gaia DR4 RVS epochs, the NASA
    Exoplanet Archive's published curves). The same as the web page's search: times BJD_TDB, m/s, one set per zero
    point, and an exposure several archives publish counted once (``unique``).

    ``name``: a planet or host in the catalogue snapshot (its position and proper motion are used); or give ``ra`` and
    ``dec`` in degrees (epoch about 2016, as Gaia gives them) with ``pmra``, ``pmdec`` in mas/yr when known: a
    fast-moving star (GJ 436: 1.2" a year) is otherwise missed in the archives' J2000 lists.
    ``sources``: archive ids to ask (default all; ``esl.core.invoke("rvsources.RV_SOURCES")`` lists them).
    ``bundles=False`` leaves out the site's copies. ``site``: where those are (default :func:`site_location`)."""
    if ra is None or dec is None:
        if not name:
            raise ValueError("give a name, or ra and dec in degrees")
        found = lookup(name, use="rv")
        if found is None or found.ra is None:
            raise ValueError(f"{name} is not in the catalogue snapshot, so its position is not known: give ra and dec")
        ra, dec = float(found.ra), float(found.dec)
        if pmra is None and found.pmra is not None:
            pmra, pmdec = found.pmra, found.pmdec
        name = found.host
    root = site if site is not None else (site_location() if bundles else "")
    local = root and not root.startswith(("http://", "https://"))
    base = root if (not root or local or root.endswith("/")) else root + "/"

    def get(req: str) -> str:
        if req.startswith("site:"):
            path = req[5:]
            if local:
                text = (Path(root) / path).read_text(encoding="utf-8")
            else:
                text = _http(base + path, timeout).decode("utf-8")
        else:
            text = _http(req, timeout, tries=2).decode("utf-8", errors="replace")  # the core tries the archive's mirrors itself
        import json as _json
        return _json.dumps(text)

    out = _runtime.run_job("findRV", [{"ra": ra, "dec": dec, "pmra": pmra, "pmdec": pmdec, "radius": radius, "sources": list(sources) if sources else None, "bundles": bundles}], fetch=get)
    return ArchiveVelocities(name=name, **out)


_tally_cache: Dict[str, Any] = {}


def archive_holdings(names: Optional[Sequence[str]] = None, *, min_rv: int = 0, min_spectra: int = 0, min_times: int = 0, limit: Optional[int] = None,
                     site: Optional[str] = None, timeout: float = 30) -> List[Dict[str, Any]]:
    """What the public archives hold for each catalogue planet, counted monthly (``archive/tally.json`` of the site,
    the same table as the Search page's "RV obs." and "Spectra" columns and the MCP tool ``archive_holdings``).

    One dict per planet: ``planet``, ``host``; radial velocities of the host: ``rv_distinct`` (at least this many
    distinct exposures: the largest archive of each instrument), ``rv_listed`` (every archive's count added; the same
    exposure is in several), ``rv_archives``, ``rv_span_days``, ``rv`` (archive id -> count); published spectra of the
    planet (NASA Exoplanet Archive): ``spectra``, ``transmission``, ``emission``, ``spectra_points``,
    ``spectra_papers``, ``instruments``; published mid-transit times: ``transit_times`` (transits with an individual time, each
    once; split as ``transit_times_tess``, ``transit_times_kepler``, ``transit_times_literature``; papers' reference
    epochs on transits with no other time as ``transit_epochs_papers``), ``transit_times_listed``, ``transit_times_by`` (catalogue -> count), ``transit_times_span_days``. Sorted by
    distinct velocities, then spectra.

    ``names``: planets or hosts, any spelling of case and spacing ("gj436b"); ``min_rv``, ``min_spectra``: keep
    planets with at least that many; ``limit``: the first rows only. Choosing a batch for
    :func:`find_radial_velocities` is the use: the counts are what archives list, the search counts them exactly."""
    root = site if site is not None else site_location()
    for v, what in ((min_rv, "min_rv"), (min_spectra, "min_spectra"), (min_times, "min_times")):
        if not isinstance(v, int) or v < 0:
            raise ValueError(f"{what} must be a whole number of 0 or more; got {v!r}")
    want = [names] if isinstance(names, str) else (list(names) if names else None)
    rows = core.invoke("archivetally.tallyTable", _site_json(root, "archive/tally.json", timeout), {"names": want, "minRV": min_rv, "minSpectra": min_spectra, "minTimes": min_times})
    if want and not rows:
        raise ValueError(f"none of {', '.join(want)} is in the catalogue snapshot")
    return rows[:limit] if limit is not None else rows


def _site_json(root: str, path: str, timeout: float = 30) -> Any:
    """A JSON file of the site (a local folder or a web address), read once per session."""
    import json as _json
    key = root + "|" + path
    if key not in _tally_cache:
        if root.startswith(("http://", "https://")):
            url = (root if root.endswith("/") else root + "/") + path
            _tally_cache[key] = _json.loads(_http(url, timeout).decode("utf-8"))
        else:
            _tally_cache[key] = _json.loads((Path(root) / path).read_text(encoding="utf-8"))
    return _tally_cache[key]


def _site_bytes(root: str, path: str, timeout: float = 60) -> bytes:
    """A binary file of the site (a local folder or a web address), read once per session."""
    key = root + "|" + path
    if key not in _tally_cache:
        if root.startswith(("http://", "https://")):
            url = (root if root.endswith("/") else root + "/") + path
            _tally_cache[key] = _http(url, timeout)
        else:
            _tally_cache[key] = (Path(root) / path).read_bytes()
    return _tally_cache[key]


class TransitTimes(Model):
    """What :func:`find_transit_times` found: every published time of the planet (``times``, BJD_TDB days), each
    marked ``unique`` unless a better-ranked catalogue holds the same transit from the same data."""

    planet: str
    built: str
    times: List[Dict[str, Any]]
    sources: List[Dict[str, Any]] = Field(default_factory=list)
    candidate: bool = Field(False, description="a TESS Object of Interest, not a confirmed planet")
    odd_even: Optional[Dict[str, Any]] = Field(None, description="the ESL TESS survey's odd/even test: depth_sigma, dt_sigma, odd, even (windows), flagged (over 3σ)")
    period: Optional[float] = Field(None, description="the catalogue's period, days (for fit_ephemeris)")
    tess_product: Optional[str] = Field(None, description="the name of the ESL TESS survey's product of the planet (tess_product reads it), which may be its TOI name")

    def pick(self, *, papers: bool = False, whole: bool = False, flagged: bool = True):
        """``(t, err, labels)`` arrays of the times to fit: unique ones (``whole`` for all), without the NASA archive's
        per-paper reference epochs unless ``papers``, without the flagged ones (time system not stated, outliers)
        unless ``flagged``."""
        use = [r for r in self.times if (whole or r["unique"]) and (papers or r["source"] != "nea-ps") and (flagged or not r["flag"])]
        if not use and not papers and any(r["source"] == "nea-ps" for r in self.times):
            import warnings
            warnings.warn(f"{self.planet} has no individual mid-transit time, only papers' reference epochs (each often a fit to "
                          "several transits): pick(papers=True) to use them", stacklevel=2)
        use.sort(key=lambda r: r["t"])
        return (np.array([r["t"] for r in use]), np.array([r["e"] for r in use]),
                [f'{r["source"]}:{r["data"]}' + (f':{r["paper"] or r["ref"]}' if r["data"] == "literature" else "") for r in use])

    def to_csv(self, path: Any = None, *, papers: bool = False, whole: bool = False) -> str:
        """The timing file (bjd_tdb, err_days, source; the catalogues and papers to cite as # lines) that the web
        page's Timing tab and the MCP tool set_timings read."""
        times = [r for r in self.times if papers or r["source"] != "nea-ps"]
        text = core.invoke("timesources.timingCsv", self.planet, times, {"whole": whole})
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    def table(self) -> str:
        by: Dict[str, List[int]] = {}
        for r in self.times:
            k = f'{r["source"]} ({r["data"]})'
            by.setdefault(k, [0, 0])
            by[k][0] += 1
            by[k][1] += 1 if r["unique"] else 0
        return "\n".join([f"{'catalogue (data)':34s} {'times':>6s} {'unique':>7s}"] + [f"{k:34s} {n:6d} {u:7d}" for k, (n, u) in by.items()])


def find_transit_times(name: str, *, site: Optional[str] = None, timeout: float = 30) -> TransitTimes:
    """Published mid-transit times of a planet, from the site's copy (``timing/`` of the site, built monthly by
    ``tools/timing/build_timing.mjs``): Ivshina & Winn 2022 (TESS and the literature they compiled), Wang et al. 2024
    (TESS), Holczer et al. 2016 (Kepler) and the NASA Exoplanet Archive's reference epoch of each paper. Times are
    BJD_TDB; ``unique`` marks each transit once across catalogues (the same TESS or Kepler data, or the same paper).
    The same copy as the web page's Timing tab and the MCP tool ``find_transit_times``.

    >>> tt = esl.find_transit_times("WASP-12 b")
    >>> t, err, labels = tt.pick()
    >>> esl.fit_ephemeris(t, err, period=1.0914203, order=2).dPdt_ms_per_year"""
    root = site if site is not None else site_location()
    index = _site_json(root, "timing/index.json", timeout)
    e = _timing_entry(index, name)
    if e is None:
        raise ValueError(f"no published mid-transit times of {name} in the site's copy (built {index['built']}); archive_holdings(min_times=1) lists the planets that have them")
    shard = _site_json(root, f"timing/s{e[2]}.json", timeout)
    times = core.invoke("timesources.timingOf", index, shard, e[0])
    vt = e[8] if len(e) > 8 and e[8] else None
    oe = {"depth_sigma": vt[0], "dt_sigma": vt[1], "odd": vt[2], "even": vt[3], "flagged": abs(vt[0]) > 3 or abs(vt[1]) > 3} if vt else None
    return TransitTimes(planet=e[0], built=index["built"], times=times, sources=index["sources"], candidate=bool(len(e) > 7 and e[7]), odd_even=oe,
                        period=e[9] if len(e) > 9 else None, tess_product=(e[10] if isinstance(e[10], str) else e[0]) if len(e) > 10 and e[10] else None)


def _timing_key(s: str) -> str:
    """timesources.timingKey: no case, spacing, dashes, dots or zero padding ("CoRoT-01 b" = "corot1b")."""
    import re
    return re.sub(r"[\s\-_.']", "", re.sub(r"(^|[^0-9])0+(?=\d)", r"\1", str(s or "").lower()))


def _timing_entry(index: Dict[str, Any], name: str):
    keys = {_timing_key(name), _timing_key(name) + "b"}
    return next((e for e in index["planets"] if _timing_key(e[0]) in keys), None)


TESS_PRODUCT_BASES = (
    "https://raw.githubusercontent.com/pearsonkyle/Exoplanet-Science-Lab-data/main/tess/products/",
    "https://cdn.jsdelivr.net/gh/pearsonkyle/Exoplanet-Science-Lab-data@main/tess/products/",
)


class TessProduct(Model):
    """One planet of the ESL TESS timing survey (:func:`tess_product`): ``shape`` (the joint transit fit), ``times``
    (every mid-transit time, BJD_TDB, with its diagnostics; ``bad`` lists why a time is not used), ``files`` (the MAST
    light curves used) and ``windows`` (the flattened flux of each window of ±3 transit durations, TESS time)."""

    planet: str
    host: Optional[str] = None
    built: str
    url: str
    shape: Dict[str, Any] = Field(repr=False)
    times: List[Dict[str, Any]] = Field(repr=False)
    files: List[Dict[str, Any]] = Field(repr=False)
    product: Dict[str, Any] = Field(repr=False)

    def light_curve(self, *, good: bool = True):
        """``(t, flux, err)`` arrays of the windows (t in BJD_TDB), without the windows of bad times unless ``good``
        is False."""
        w = core.invoke("tessproducts.tessWindows", self.product, {"good": good})
        return np.array(w["t"]), np.array(w["f"]), np.array(w["e"])

    def to_csv(self, path: Any = None, *, good: bool = True) -> str:
        """The windows as the light-curve file the web page and ``read_light_curve`` read (time_bjd_tdb, flux,
        flux_err; what they are as # lines)."""
        text = core.invoke("tessproducts.tessWindowsCsv", self.product, {"good": good})
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    def good_times(self):
        """``(t, err)`` arrays of the mid-transit times not marked bad (BJD_TDB, days)."""
        use = [x for x in self.times if not x.get("bad")]
        return np.array([x["bjd_tdb"] for x in use]), np.array([x["err"] for x in use])

    def odd_even(self) -> Optional[Dict[str, Any]]:
        """The odd/even test of an eclipsing binary on the windows: a depth factor and mean O − C for odd and for even
        epochs, their differences in σ (``depth_sigma``, ``dt_sigma``; over 3: an eclipsing binary at twice the period
        is possible) and ``flags``. None with fewer than two good windows of either parity."""
        return core.invoke("tessproducts.productOddEven", self.product)

    def bad_reasons(self) -> Dict[str, int]:
        """How many times were marked bad for each reason ('detection under 3σ', ...)."""
        out: Dict[str, int] = {}
        for x in self.times:
            for k in x.get("bad") or []:
                out[k] = out.get(k, 0) + 1
        return out


def tess_product(name: str, *, bases: Optional[Sequence[str]] = None, timeout: float = 60) -> Optional[TessProduct]:
    """A planet's product of the ESL TESS timing survey, from the data repository
    (``pearsonkyle/Exoplanet-Science-Lab-data``, ``tess/products/``; read from raw.githubusercontent.com, else
    jsDelivr), checked against the SHA-256 in its index. ``None`` when the survey has not measured the planet. The
    same file the web page's Timing tab loads ("Load our TESS transit windows") and the MCP tool ``tess_windows``
    writes.

    >>> p = esl.tess_product("WASP-12 b")
    >>> t, f, e = p.light_curve()
    >>> tt, err = p.good_times()"""
    import gzip
    import hashlib
    import json as _json
    # the survey may hold the planet under another of its names (a TOI's: HD 31221 b is TOI-4597.01): the timing index says
    names = [name]
    try:
        tindex = _site_json(site_location(), "timing/index.json", timeout)
        te = _timing_entry(tindex, name)
        if te is not None and len(te) > 10 and te[10]:
            names = ([te[10]] if isinstance(te[10], str) else [te[0]]) + names
    except Exception:  # noqa: BLE001 - no site: the name as given
        pass
    last: Optional[Exception] = None
    for base in (bases or TESS_PRODUCT_BASES):
        base = base if base.endswith("/") else base + "/"
        try:
            def get(url: str) -> bytes:
                if not url.startswith(("http://", "https://")):
                    return Path(url).read_bytes()
                return _http(url, timeout)
            index = _json.loads(get(base + "index.json").decode("utf-8"))
            if index.get("format") != "esl-tess-products":
                raise ValueError("not an index of ESL TESS products")
            keys = {k for n in names for k in (_timing_key(n), _timing_key(n) + "b")}
            e = next((x for x in index["planets"] if _timing_key(x[0]) in keys), None)
            if e is None:
                return None
            raw = get(base + e[2])
            if hashlib.sha256(raw).hexdigest() != e[4]:
                raise ValueError(f"the product of {e[0]} does not match its checksum")
            p = _json.loads(gzip.decompress(raw).decode("utf-8"))
            return TessProduct(planet=p["planet"], host=p.get("host"), built=p["built"], url=base + e[2], shape=p["shape"],
                               times=p["times"], files=p["files"], product=p)
        except Exception as err:  # noqa: BLE001 - the next mirror
            last = err
    raise RuntimeError(f"the ESL TESS products could not be read ({last})")


SURVEY_ARCHIVE_BASES = (
    "https://raw.githubusercontent.com/pearsonkyle/Exoplanet-Science-Lab-data/main/survey/site/",
    "https://cdn.jsdelivr.net/gh/pearsonkyle/Exoplanet-Science-Lab-data@main/survey/site/",
)


class SurveySystem(Model):
    """One system of the ESL survey (:func:`survey_system`): ``planets`` (each with ``fit``: ``all_transits``, the fit
    of every transit together, and ``single_transits``, the median and scatter of the transits fitted one by one, both
    for Rp/R*, depth, inclination, b, a/R* (Kepler's law), T14, limb darkening and stellar density; ``period_days`` and
    ``t0_latest_transit``; ``ephemeris`` with ``t0_latest`` at epoch 0, earlier transits at negative epochs; ``oc``;
    ``flags``), ``followup`` (``prominent`` dips of the residual search, each with ``open``: the photometry page's
    parameters for its follow-up) and ``facts`` (the page's numbers as text). Flags and dips are candidates, never
    detections; ``unreviewed``: compiled by the batch, not looked at by hand."""

    host: str
    tic: Union[int, str]
    unreviewed: bool = False
    star: Optional[Dict[str, Any]] = None
    planets: List[Dict[str, Any]] = Field(default_factory=list)
    followup: Optional[Dict[str, Any]] = None
    facts: str = Field("", repr=False)
    source: Optional[str] = None

    def planet(self, name: str) -> Dict[str, Any]:
        """One planet by name (case and spaces ignored)."""
        k = _timing_key(name)
        for p in self.planets:
            if _timing_key(p["name"]) == k:
                return p
        raise KeyError(f"{name} is not among {[p['name'] for p in self.planets]}")


def survey_system(name: str, *, sites: Optional[Sequence[str]] = None, bases: Optional[Sequence[str]] = None, oc: bool = True,
                  timeout: float = 60) -> Optional[SurveySystem]:
    """A system of the ESL survey by host, planet or TIC: the site's copy (``survey/``, the systems looked at by
    hand) first, then the data repository's (every system the batch compiled). ``None`` when neither holds it. The
    same numbers as the survey page and the MCP tool ``survey_system`` (``src/core/surveyapi.js``).

    >>> s = esl.survey_system("WASP-148")
    >>> s.planet("WASP-148 b")["fit"]["single_transits"]["rprs"]"""
    import json as _json
    roots = list(sites) if sites is not None else [site_location()]
    tries = [(r if r.endswith("/") else r + "/") + "survey/" for r in roots] + [b if b.endswith("/") else b + "/" for b in (bases or SURVEY_ARCHIVE_BASES)]
    def get(url: str) -> Any:
        if url.startswith(("http://", "https://")):
            return _json.loads(_http(url, timeout).decode("utf-8"))
        return _json.loads(Path(url).read_text(encoding="utf-8"))
    errors = []
    for i, base in enumerate(tries):
        try:
            index = get(base + "index.json")
        except Exception as err:  # noqa: BLE001 - the next copy
            errors.append(f"{base}: {err}")
            continue
        e = core.invoke("surveyapi.surveyEntry", index, name)
        if not e:
            continue
        try:
            S = get(f"{base}systems/{e['tic']}.json")
        except Exception as err:  # noqa: BLE001
            errors.append(f"{base}: {err}")
            continue
        S["unreviewed"] = i >= len(roots)
        out = core.invoke("surveyapi.surveySummary", S, {"oc": oc})
        return SurveySystem(source=f"{base}systems/{e['tic']}.json", **out)
    if len(errors) == len(tries):
        raise RuntimeError("no survey index could be read: " + "; ".join(errors))
    return None


# ---- everything else --------------------------------------------------------------------------------------------

class _Core:
    """Direct access to the bundled core. ``esl.core.invoke("kepler.eventTimes", params)`` calls any export of any
    module of ``src/core``; ``esl.core.modules()`` lists them. Functions added to the core appear here after
    ``node tools/build_core_bundle.mjs`` with no change to this package."""

    def info(self) -> Dict[str, Any]:
        return _runtime.call("info")

    def modules(self) -> Dict[str, List[str]]:
        return _runtime.call("info")["modules"]

    def invoke(self, path: str, *args: Any) -> Any:
        return _runtime.call("invoke", path, list(args))

    def invoke_async(self, path: str, *args: Any, fetch: Any = None) -> Any:
        """For core functions that return a promise; pass "$fetchJson" where the function takes a fetch callback."""
        return _runtime.run_job("invoke", [path, list(args)], fetch=fetch)

    def call(self, name: str, *args: Any) -> Any:
        return _runtime.call(name, *args)


core = _Core()


# ---- atmospheres ----------------------------------------------------------------------------------------------------

def _opacity_dir(opacity_dir: Optional[Union[str, Path]] = None) -> Path:
    """The folder with the site's public data (``opacity/*.eslo``, ``chem/equilibrium.eslc``): the argument, the
    environment variable ``ESL_PUBLIC``, or ``public/`` of a checkout this package was installed from."""
    for cand in (opacity_dir, os.environ.get("ESL_PUBLIC"), Path(__file__).resolve().parents[2] / "public"):
        if cand and (Path(cand) / "opacity" / "index.json").exists():
            return Path(cand)
    raise FileNotFoundError(
        "the opacity tables were not found. They are not part of the pip package (25 MB): pass public= the folder that "
        "holds opacity/ and chem/ (the public/ folder of a checkout of exoplanet-science-lab), or set ESL_PUBLIC.")


def atmosphere_worlds() -> List[Dict[str, Any]]:
    """The preset worlds (``name``, ``about``, ``tables``): WASP-39 b, WASP-121 b's day side, Jupiter, Titan."""
    return _runtime.call("atmosphereWorlds")


def atmosphere(world: Optional[str] = None, model: Optional[Mapping[str, Any]] = None, *, wl_min: Optional[float] = None,
               wl_max: Optional[float] = None, merge: int = 1, R: Optional[float] = None, species: Optional[Sequence[str]] = None,
               emission: bool = True, transmission: bool = True, public: Optional[Union[str, Path]] = None) -> Dict[str, Any]:
    """Transmission and emission spectrum of a model atmosphere (the forward model of the Atmosphere page).

    ``world``: one of :func:`atmosphere_worlds`; ``model``: a model description, or changes to the world's (planet,
    star, tp, vmr, chemistry, condensation, cloud, haze, cloudTop, bulk, ...: see ``src/core/rtmodel.js``).
    ``tp={"kind": "consistent", "teq": ..., "f": 0.25}`` works the temperatures out from the gases; ``chemistry=
    {"mh": 0, "co": 0.59}`` takes the gases from chemical equilibrium; ``condensation={"rainout": True}`` rains them out.
    ``wl_min``/``wl_max`` (micron) cut the opacity tables to that range first and ``merge`` joins that many bins: both
    make a run faster. ``R`` bins the answer. Returns ``wl, lo, hi, depth, fpfs, flux, brightness`` as arrays, the
    ``profile`` (``p`` in bar, ``t``, ``mu``, ``z`` in km, ``gases``), ``clouds``, ``climate`` and the ``model`` as run.
    """
    import base64
    request: Dict[str, Any] = {k: v for k, v in dict(world=world, model=dict(model) if model else None, wlMin=wl_min, wlMax=wl_max, merge=merge, R=R,
                                                     species=list(species) if species else None, emission=emission, transmission=transmission).items() if v is not None}
    need = _runtime.call("atmosphereNeeds", request)
    have = set(_runtime.call("atmosphereLoaded"))
    want = [s for s in list(need["lines"]) + list(need["cia"]) if s not in have]
    chem = need.get("chem") and "chem" not in have
    if want or chem:
        root = _opacity_dir(public)
        b64 = lambda p: base64.b64encode(Path(p).read_bytes()).decode("ascii")
        _runtime.call("atmosphereLoad", {s: b64(root / "opacity" / f"{s}.eslo") for s in want}, b64(root / "chem" / "equilibrium.eslc") if chem else None)
    out = _runtime.call("atmosphereRun", request)
    for k in ("wl", "lo", "hi", "depth", "fpfs", "flux", "brightness"):
        if out.get(k) is not None:
            out[k] = np.asarray(out[k], dtype=float)
    prof = out["profile"]
    for k in ("p", "t", "mu", "z"):
        prof[k] = np.asarray(prof[k], dtype=float)
    prof["gases"] = {k: np.asarray(v, dtype=float) for k, v in prof["gases"].items()}
    return out


def retrieve_atmosphere(data: Sequence[Mapping[str, Any]], free: Sequence[str], world: Optional[str] = None, model: Optional[Mapping[str, Any]] = None, *,
                        priors: Optional[Mapping[str, Any]] = None, species: Optional[Sequence[str]] = None, merge: Optional[int] = None, layers: int = 30,
                        nlive: int = 100, max_models: int = 20000, max_seconds: Optional[float] = None, seed: int = 42,
                        public: Optional[Union[str, Path]] = None) -> Dict[str, Any]:
    """Fit a model atmosphere to spectra with nested sampling (an atmospheric retrieval).

    ``data``: one mapping per spectrum, ``{"kind": "transit" | "eclipse" | "night", "wl": micron, "y": depth (or
    Fp/Fs), "err": ..., "lo": ..., "hi": ...}`` (bin edges optional). ``free``: the parameters fitted: ``teq, tint,
    logKappaIR, logGamma`` (Guillot profile), ``t`` (isothermal), ``mh, co`` (chemical equilibrium), ``logX_<gas>``,
    ``rplanet, logCloudTop, cloudFraction, logHaze, hazeSlope, nightDT, offset_<n>``. ``world`` / ``model`` as in
    :func:`atmosphere`: what is not free stays as given; the profile must be ``"guillot"`` or ``"isothermal"``.
    ``priors``: ``{key: (low, high)}`` (uniform); wide defaults otherwise, returned as ``priors``.

    Returns ``summary`` (``median, lo, hi, best`` per key: the 16, 50 and 84% points), ``logZ``, ``logZerr``,
    ``converged``, ``chi2``, ``ndata``, ``ncalls``, ``seconds``, ``warnings`` and ``best`` (``values`` and the model
    ``spectra`` on each data set's bins). ``converged`` False means the budget (``max_models``, ``max_seconds``) ran
    out first: the summary is then not a posterior. A fit takes from seconds to many minutes (2000 to 30000 models
    per free parameter). ``layers`` sets the number of layers (30) and ``merge`` joins opacity bins (default: as many
    as leave three model bins in one of the data's), both for speed: together about 10 ppm on a hot Jupiter. Without
    ``lo`` and ``hi`` the bins are taken to meet halfway between neighbouring wavelengths.
    """
    import base64
    sets = []
    for d in data:
        sets.append({k: (np.asarray(v, dtype=float).tolist() if k in ("wl", "y", "err", "lo", "hi") else v) for k, v in dict(d).items() if v is not None})
    request: Dict[str, Any] = {k: v for k, v in dict(world=world, model=dict(model) if model else None, data=sets, free=list(free),
                                                     priors={k: (list(v) if isinstance(v, (list, tuple)) else v) for k, v in priors.items()} if priors else None,
                                                     species=list(species) if species else None, merge=merge, layers=layers,
                                                     sampler={k: v for k, v in dict(nlive=nlive, maxCalls=max_models, maxSeconds=max_seconds, seed=seed).items() if v is not None}).items() if v is not None}
    need = _runtime.call("atmosphereRetrieveNeeds", request)
    have = set(_runtime.call("atmosphereLoaded"))
    want = [s for s in list(need["lines"]) + list(need["cia"]) if s not in have]
    chem = (need.get("chem") or any(k in ("mh", "co", "logQuench") for k in free)) and "chem" not in have
    if want or chem:
        root = _opacity_dir(public)
        b64 = lambda p: base64.b64encode(Path(p).read_bytes()).decode("ascii")
        _runtime.call("atmosphereLoad", {s: b64(root / "opacity" / f"{s}.eslo") for s in want}, b64(root / "chem" / "equilibrium.eslc") if chem else None)
    out = _runtime.call("atmosphereRetrieve", request)
    out["best"]["spectra"] = [np.asarray(a, dtype=float) for a in out["best"]["spectra"]]
    return out


# ---- stars ----------------------------------------------------------------------------------------------------------

def star_bands() -> List[Dict[str, Any]]:
    """The passbands :func:`star_fit` knows (``name``, ``survey``, ``system`` Vega or AB, zero point ``zp`` in Jy)."""
    return _runtime.call("starBands")


def gaia_xp(source_id: Union[str, int], *, archive: bool = True, timeout: float = 60) -> Optional[Dict[str, Any]]:
    """A star's Gaia DR3 XP spectrum for :func:`star_fit`: the Gaia archive's continuous representation (coefficients,
    errors, correlations: the exact covariance follows) when the archive answers, else VizieR's sampled spectrum
    (I/355/xpsample: 336 to 1020 nm every 2 nm, errors only). Returns ``{"row": ...}`` (archive) or ``{"spectrum":
    {source_id, wl, flux, err}}`` (VizieR), with ``from``; ``None`` when Gaia DR3 has no XP spectrum of the source."""
    import csv
    import io
    sid = "".join(c for c in str(source_id) if c.isdigit())
    get = lambda url: _http(url, timeout, tries=2).decode()
    errors = []
    if archive:
        try:
            text = get(_runtime.call("invoke", "xp.xpQueries", [sid, {}])["continuous"])
            if "<html" in text[:500].lower():
                raise RuntimeError("an HTML page instead of data")
            rows = [r for r in csv.DictReader(io.StringIO(text)) if r.get("source_id", "").strip() == sid]
            if rows:
                return {"row": rows[0], "from": "Gaia archive (DataLink XP_CONTINUOUS)"}
            errors.append("Gaia archive: no XP_CONTINUOUS row")
        except Exception as e:  # noqa: BLE001 - any failure: try VizieR
            errors.append(f"Gaia archive: {e}")
    for base in ("https://vizier.cfa.harvard.edu/viz-bin/asu-tsv", "https://vizier.cds.unistra.fr/viz-bin/asu-tsv"):
        try:
            pos = [l.split("\t") for l in get(f"{base}?-source=I/355/gaiadr3&-out=Source,RA_ICRS,DE_ICRS&Source={sid}").split("\n")]
            pos = [p for p in pos if p and p[0].strip() == sid]
            if not pos:
                return None
            url = _runtime.call("invoke", "xp.xpQueries", [sid, {"ra": float(pos[0][1]), "dec": float(pos[0][2])}])["sampled"][0].replace("https://vizier.cfa.harvard.edu/viz-bin/asu-tsv", base)
            spec = [s for s in _runtime.call("invoke", "xp.parseXpTsv", [get(url)]) if s["source_id"] == sid]
            return {"spectrum": spec[0], "from": "VizieR I/355/xpsample"} if spec else None
        except Exception as e:  # noqa: BLE001
            errors.append(f"VizieR: {e}")
    raise RuntimeError("no service answered: " + "; ".join(errors))


def star_fit(magnitudes: Mapping[str, Sequence[float]], *, parallax: Optional[Sequence[float]] = None, logg: Optional[Sequence[float]] = None,
             feh: Optional[Sequence[float]] = None, av_max: float = 0.1, teff: Optional[Sequence[float]] = None, floor: float = 0.02,
             nlive: int = 300, seed: int = 42, public: Optional[Union[str, Path]] = None, gaia_dr3_id: Optional[Union[str, int]] = None,
             xp: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """A star's effective temperature, angular diameter, radius and luminosity from catalogue magnitudes (an SED fit).

    ``magnitudes``: ``{"Gaia G": (7.521, 0.003), "2MASS J": (6.591, 0.020), ...}`` with band names of :func:`star_bands`
    (Vega magnitudes for Gaia, Tycho, Johnson, 2MASS, WISE; AB for SDSS, Pan-STARRS, GALEX, as the catalogues give them).
    ``parallax`` (mas, error) gives the radius and luminosity; ``logg`` and ``feh`` (value, sigma) are priors, worth giving
    because magnitudes hardly constrain them; ``av_max`` bounds the extinction searched. Returns ``parameters`` (each with
    ``median, lo, hi, best``), ``bands`` (model magnitude and residual of each), ``spectrum``, ``chi2``, ``converged`` and
    ``warnings``. Models: PHOENIX-ACES, 2300 to 8000 K, main-sequence gravities (the grid of the Star page).

    ``gaia_dr3_id``: the star's Gaia DR3 source_id; its XP spectrum is fetched (:func:`gaia_xp`) and fitted with the
    magnitudes: the model smoothed to XP's resolution, the exact covariance when the Gaia archive answers, correlated
    calibration systematics of fitted amplitude (``parameters["xp_sys"]``); the result's ``xp`` holds the spectrum and the
    model. ``xp``: what :func:`gaia_xp` returned, to fit without asking again. Without either, magnitudes only.
    """
    import base64
    if not _runtime.call("starLoaded"):
        _runtime.call("starLoad", base64.b64encode((_opacity_dir(public) / "stellar" / "phoenix.esls").read_bytes()).decode("ascii"))
    obs = [dict(band=k, mag=float(v[0]), err=float(v[1])) for k, v in magnitudes.items()]
    priors: Dict[str, Any] = dict(avMax=float(av_max))
    for key, val in (("plx", parallax), ("logg", logg), ("feh", feh), ("teff", teff)):
        if val is not None:
            priors[key] = [float(val[0]), float(val[1])]
    opts: Dict[str, Any] = dict(priors=priors, floor=floor, nlive=nlive, seed=seed)
    if xp is None and gaia_dr3_id is not None:
        xp = gaia_xp(gaia_dr3_id)
    if xp and xp.get("row"):
        if not _runtime.call("xpLoaded"):
            import json
            _runtime.call("xpLoad", json.loads((_opacity_dir(public) / "stellar" / "xp_dr3_sampling.json").read_text()))
        opts["xpRow"] = xp["row"]
    elif xp and xp.get("spectrum"):
        opts["xp"] = xp["spectrum"]
    out = _runtime.call("starFit", obs, opts)
    out["spectrum"] = {k: np.asarray(v, dtype=float) for k, v in out["spectrum"].items()}
    if out.get("xp"):
        out["xp"]["from"] = xp.get("from")
        for k in ("wl", "flux", "err", "model"):
            out["xp"][k] = np.asarray(out["xp"][k], dtype=float)
    return out
