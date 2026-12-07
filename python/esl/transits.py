"""Searching light curves for transiting planets and vetting what is found, from Python.

The search, the vetting and the preparation are the web application's own (``src/core/searchapi.js`` and
``src/core/transitsearch.js``, run in the bundled engine): the MCP tools ``transit_search`` and
``transit_characterize`` and the Photometry page's search panel give the same numbers. TESS light curves come from
MAST (one per sector: SPOC 2 min, else 20 s, else TESS-SPOC, else QLP), read by the same FITS reader as the page.

>>> lc = esl.tess_light_curves(name="TOI-270", sectors=[3, 4, 5])
>>> s = esl.transit_search(lc)                       # known planets and TOIs of the star matched to what is found
>>> s.table()
>>> v = esl.characterize_transit(lc, period=5.6605, t0=2458389.5, duration_hours=1.6)
>>> v.verdict, v.odd_even, v.secondary
"""
from __future__ import annotations

import base64
import json
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Sequence, Union

import numpy as np
from pydantic import Field

from .functions import _site_json, core, site_location
from .models import Model

MAST_INVOKE = "https://mast.stsci.edu/api/v0/invoke"
_UA = {"User-Agent": "esl-python"}


# ---- what is known at a star ---------------------------------------------------------------------------------------

class KnownTransits(Model):
    """A star's transiting planets and TOIs from the site's catalogue tables (:func:`known_transits`)."""

    host: Optional[str] = None
    tic: Optional[str] = None
    rho: Optional[float] = Field(None, description="stellar density, solar units")
    known: List[Dict[str, Any]] = Field(default_factory=list, description="[{name, kind, period, t0 (BJD_TDB), duration_hours}]")


def known_transits(name: Optional[str] = None, *, tic: Optional[Union[int, str]] = None, site: Optional[str] = None, timeout: float = 60) -> KnownTransits:
    """The transiting planets (NASA Exoplanet Archive, default parameter set) and TESS Objects of Interest (ExoFOP) of a
    star, with its TIC id and density, from the site's catalogue tables (``catalog-table/nea.json`` and ``toi.json``).
    ``name`` is a host or planet name, or a TOI ("TOI-2302")."""
    root = site if site is not None else site_location()
    tables = {"nea": _site_json(root, "catalog-table/nea.json", timeout), "toi": _site_json(root, "catalog-table/toi.json", timeout)}
    host = None
    if name:
        import re
        host = re.sub(r"(\s+[b-z]|\.\d+)$", "", str(name).strip())
    r = core.invoke("searchapi.knownTransits", tables, {"tic": None if tic is None else str(tic), "host": host})
    return KnownTransits(**r)


# ---- TESS light curves from MAST -------------------------------------------------------------------------------------

def _mast(request: Dict[str, Any], timeout: float) -> List[Dict[str, Any]]:
    body = urllib.parse.urlencode({"request": json.dumps(request)}).encode()
    req = urllib.request.Request(MAST_INVOKE, data=body, headers={**_UA, "Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - MAST's portal API
        j = json.loads(r.read().decode("utf-8"))
    if j.get("status") != "COMPLETE":
        raise RuntimeError(f"MAST: {j.get('status')} {j.get('msg', '')}")
    return j.get("data") or []


class TessLightCurves(Model):
    """A star's TESS light curves, one per sector (:func:`tess_light_curves`): ``parts`` as the core reads them
    ({name, sector, author, t (BJD_TDB), f, e, exptime}), with what is known at the star."""

    tic: str
    target: Optional[str] = None
    parts: List[Dict[str, Any]] = Field(repr=False)
    files: List[Dict[str, Any]] = Field(default_factory=list)
    known: Optional[KnownTransits] = None

    @property
    def sectors(self) -> List[int]:
        return [p["sector"] for p in self.parts]

    def arrays(self):
        """``(t, flux, err)`` of every sector together, each normalised by its median, in time order (not flattened)."""
        t, f, e = [], [], []
        for p in self.parts:
            m = float(np.nanmedian(p["f"]))
            t += list(p["t"]); f += [x / m for x in p["f"]]; e += [x / m if x is not None else np.nan for x in p["e"]]
        o = np.argsort(t)
        return np.asarray(t)[o], np.asarray(f, dtype=float)[o], np.asarray(e, dtype=float)[o]

    def flattened(self, *, window: Optional[float] = None, pmax: Optional[float] = None, rho: Optional[float] = None, signals: Optional[Sequence[Dict[str, float]]] = None):
        """``(t, flux, err)`` as the search prepares them: each sector trimmed after gaps, clipped of upward outliers and
        divided by a biweight trend (``window`` days; three transit durations by default); ``signals``
        ([{per, t0, dur}] in days) are masked from the trend."""
        r = core.invoke("searchapi.prepareForSearch", self.parts, {"window": window, "pmax": pmax, "rho": rho if rho is not None else (self.known.rho if self.known else None), "signals": list(signals or [])})
        return np.asarray(r["t"]), np.asarray(r["f"]), np.asarray(r["e"], dtype=float)


def tess_light_curves(name: Optional[str] = None, *, tic: Optional[Union[int, str]] = None, sectors: Optional[Sequence[int]] = None, timeout: float = 300,
                      progress: bool = False) -> TessLightCurves:
    """A star's TESS light curves from MAST: one per sector (SPOC 2 min, else SPOC 20 s, else TESS-SPOC, else QLP),
    lightkurve's default quality mask, PDCSAP flux. By TIC id, or by ``name`` (a host, planet or TOI in the site's
    catalogue, which also gives the star's known planets and TOIs). Network: about 2 MB a sector."""
    known = known_transits(name, tic=tic) if (name or tic is not None) else None
    tic_id = str(tic).replace("TIC", "").strip() if tic is not None else (known.tic if known else None)
    if not tic_id:
        raise ValueError(f"{name} has no TIC id in the catalogue tables: give tic")
    reqs = core.invoke("searchapi.mastRequests.observations", tic_id)
    obs = core.invoke("searchapi.singleSector", _mast(reqs, timeout))
    if not obs:
        raise RuntimeError(f"MAST has no TESS light curve of TIC {tic_id}")
    products = _mast(core.invoke("searchapi.mastRequests.products", [o["obsid"] for o in obs]), timeout)
    picks = core.invoke("searchapi.pickLightCurves", products, {"sectors": list(sectors) if sectors else None})
    if not picks:
        raise RuntimeError(f"no TESS light curve of TIC {tic_id}" + (f" in sectors {list(sectors)}" if sectors else ""))
    parts = []
    for p in picks:
        if progress:
            print(f"  sector {p['sector']} ({p['author']}, {p['cadence']} s): {p['name']}")
        with urllib.request.urlopen(urllib.request.Request(p["url"], headers=_UA), timeout=timeout) as r:  # noqa: S310 - MAST's download
            raw = r.read()
        parts.append(core.invoke_async("searchapi.tessPartFromFits", base64.b64encode(raw).decode("ascii"), p["name"]))
    return TessLightCurves(tic=tic_id, target=(known.host if known else None) or f"TIC {tic_id}", parts=parts, files=picks, known=known)


# ---- the search and the vetting ------------------------------------------------------------------------------------

class TransitSignal(Model):
    """One signal: ephemeris, depth, signal-to-noise (``snr`` with the correlated noise, ``snr_robust`` with its
    strongest transit left out), the odd/even test and the secondary eclipse of an eclipsing binary, the verdict
    ('planet candidate', 'eclipsing binary?', 'single event', 'too few transits'), its flags and each transit."""

    period: float
    t0: float
    duration_hours: float
    depth_ppm: float
    depth_err_ppm: float
    snr: float
    snr_robust: Optional[float] = None
    sde: Optional[float] = None
    beta: Optional[float] = None
    transits: int = 0
    rp_rs: Optional[float] = None
    odd_even: Optional[Dict[str, Any]] = None
    secondary: Optional[Dict[str, Any]] = None
    eclipsing_binary: bool = False
    verdict: str = ""
    reasons: List[str] = Field(default_factory=list)
    flags: List[str] = Field(default_factory=list)
    alias: str = "none"
    alternatives: List[Dict[str, Any]] = Field(default_factory=list)
    known: Optional[Dict[str, Any]] = None
    per_transit: List[Dict[str, Any]] = Field(default_factory=list, repr=False)
    name: Optional[str] = None

    def __str__(self) -> str:
        oe = self.odd_even or {}
        return (f"P {self.period:.6f} d  T0 {self.t0:.5f}  {self.duration_hours:.2f} h  {self.depth_ppm:.0f} ± {self.depth_err_ppm:.0f} ppm  SNR {self.snr:.1f}"
                f"  odd/even {oe.get('depth_sigma', float('nan')):+.1f}σ depth, {oe.get('dt_sigma', float('nan')):+.1f}σ time  → {self.verdict}")


class TransitSearch(Model):
    """The result of :func:`transit_search`: the signals found (``found``), the known planets and TOIs refitted at
    their own ephemerides (``known``), the noise, the spectrum (``periods``, ``snr``, ``sde``, thinned) and a fold of
    each signal (``folds``)."""

    target: Optional[str] = None
    found: List[TransitSignal]
    known: List[Dict[str, Any]] = Field(default_factory=list)
    noise: Dict[str, Any] = Field(default_factory=dict)
    points: int = 0
    span_days: Optional[float] = None
    mode: Optional[str] = None
    trial_periods: int = 0
    seconds: float = 0
    spectrum: Optional[Dict[str, List[float]]] = Field(None, repr=False)
    folds: Optional[List[Dict[str, Any]]] = Field(None, repr=False)
    options: Dict[str, Any] = Field(default_factory=dict, repr=False)

    def table(self) -> str:
        """The signals found, one line each, with what each is matched to."""
        if not self.found:
            return "nothing above the threshold"
        return "\n".join(f"{k + 1}. {s}" + (f"  [{s.known['name']}{'' if s.known['ratio'] == '1' else ' × ' + s.known['ratio']}]" if s.known else "  [new]") for k, s in enumerate(self.found))

    def plot(self, path: Optional[str] = None):
        """The spectrum and each signal's fold (matplotlib)."""
        import matplotlib.pyplot as plt
        n = len(self.found)
        fig, ax = plt.subplots(1 + n, 1, figsize=(9, 2.6 * (1 + n)))
        ax = np.atleast_1d(ax)
        if self.spectrum:
            ax[0].plot(self.spectrum["periods"], self.spectrum["snr"], lw=0.7, color="k")
            ax[0].set_xscale("log"); ax[0].set_xlabel("Period (d)"); ax[0].set_ylabel("SNR")
            for s in self.found:
                ax[0].axvline(s.period, color="C3", lw=0.8, alpha=0.6)
        for k, (s, F) in enumerate(zip(self.found, self.folds or [])):
            T = F["transit"]
            ax[k + 1].errorbar(T["hours"], T["flux"], yerr=T["err"], fmt=".", color="k", ms=3, lw=0.6)
            ax[k + 1].plot(T["hours"], T["model"], color="C3", lw=1)
            ax[k + 1].set_xlabel("Time from mid-transit (h)"); ax[k + 1].set_ylabel("Relative flux")
            ax[k + 1].set_title(f"P {s.period:.5f} d · {s.verdict}" + (f" · {s.known['name']}" if s.known else ""), fontsize=10)
        if self.target:
            fig.suptitle(f"{self.target}: transit search", fontsize=12)
        fig.tight_layout()
        if path:
            fig.savefig(path, dpi=200)
        return fig


class TransitVetting(TransitSignal):
    """The result of :func:`characterize_transit`: a :class:`TransitSignal` with its fold."""

    fold: Optional[Dict[str, Any]] = Field(None, repr=False)


def _lc_arg(lc: Any, flux: Any = None):
    """A light curve as the core takes it: a TessLightCurves (its sectors), or (t, flux[, err]) arrays."""
    if isinstance(lc, TessLightCurves):
        return {"parts": lc.parts}, lc
    if flux is None and isinstance(lc, (tuple, list)) and len(lc) in (2, 3):
        lc, flux = lc[0], lc[1]
    t, f = np.asarray(lc, dtype=float), np.asarray(flux, dtype=float)
    if t.shape != f.shape or t.ndim != 1:
        raise ValueError("give a TessLightCurves, or times and fluxes of the same length")
    return {"t": t.tolist(), "f": f.tolist()}, None


def transit_search(lc: Any, flux: Any = None, *, pmin: float = 0.5, pmax: Optional[float] = None, rho: Optional[float] = None, max_planets: int = 5,
                   snr_min: float = 7.1, known: Union[bool, Sequence[Dict[str, Any]]] = True, flat: bool = False, window: Optional[float] = None) -> TransitSearch:
    """Search a light curve for transiting planets and vet every signal found.

    ``lc``: a :class:`TessLightCurves` (each sector prepared on its own), or times (days; BJD_TDB for TESS) with
    ``flux``. The light curve is flattened (a biweight of three transit durations) unless ``flat``, and what is
    found is measured again with its transits masked from the trend. Each signal gets the odd/even test (odd and even
    transits fitted apart: depths and mid-times), a secondary eclipse at any phase, its robust SNR and a verdict.
    ``known``: True takes the star's planets and TOIs from a TessLightCurves; or a list of {name, period, t0,
    duration_hours} to refit and match. ``rho`` (solar) defaults to the catalogue's."""
    arg, tess = _lc_arg(lc, flux)
    ks: List[Dict[str, Any]] = []
    if known is True and tess is not None and tess.known:
        ks = list(tess.known.known)
    elif isinstance(known, (list, tuple)):
        ks = [dict(k) for k in known]
    if rho is None and tess is not None and tess.known and tess.known.rho:
        rho = tess.known.rho
    r = core.invoke("searchapi.searchLightCurve", arg, {"pmin": pmin, "pmax": pmax, "rho": rho, "max_planets": max_planets, "snr_min": snr_min, "known": ks,
                                                       "flatten": False if flat else None, "window": window})
    return TransitSearch(target=tess.target if tess else None, found=[TransitSignal(**s) for s in r["found"]], known=r["known"], noise=r["noise"], points=r["points"],
                         span_days=r["span_days"], mode=r["mode"], trial_periods=r["trial_periods"], seconds=r["ms"] / 1000, spectrum=r["spectrum"], folds=r["folds"], options=r["options"])


def characterize_transit(lc: Any, flux: Any = None, *, period: Optional[float] = None, t0: Optional[float] = None, duration_hours: Optional[float] = None,
                         signal: Optional[str] = None, rho: Optional[float] = None, flat: bool = False, refine: bool = True) -> TransitVetting:
    """Vet one transit signal at its ephemeris: refined from there, its depth and SNR, each transit, the odd/even test
    (depths and mid-times of odd and even transits, in σ), a secondary eclipse, and the verdict. Give ``period`` and
    ``t0`` (BJD_TDB for TESS), or ``signal``: the name of one of a TessLightCurves' known planets or TOIs. The star's
    other known planets and TOIs are masked."""
    arg, tess = _lc_arg(lc, flux)
    name = signal
    if period is None or t0 is None:
        if tess is None or not tess.known or not tess.known.known:
            raise ValueError("give period and t0")
        want = (signal or "").lower().replace(" ", "")
        k = next((x for x in tess.known.known if x["name"].lower().replace(" ", "") == want), None) or (tess.known.known[0] if len(tess.known.known) == 1 else None)
        if k is None:
            raise ValueError(f"signal: one of {', '.join(x['name'] for x in tess.known.known)}")
        period, t0, duration_hours, name = k["period"], k["t0"], duration_hours or k.get("duration_hours"), k["name"]
    if rho is None and tess is not None and tess.known and tess.known.rho:
        rho = tess.known.rho
    # the star's other known planets and TOIs are masked (their transits would be read as this one's secondary eclipse)
    others = [k for k in (tess.known.known if tess is not None and tess.known else []) if abs(k["period"] / period - 1) > 2e-3]
    r = core.invoke("searchapi.characterizeSignal", arg, {"period": period, "t0": t0, "duration_hours": duration_hours}, {"rho": rho, "flatten": False if flat else None, "refine": refine, "others": others})
    if not r["signal"]:
        raise ValueError("no transit of the signal falls in the light curve")
    return TransitVetting(**r["signal"], fold=r["fold"], name=name)
