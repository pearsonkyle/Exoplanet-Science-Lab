# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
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
>>> b = esl.tess_product("WASP-148 b")               # the survey's measured mid-transit times of the known planet
>>> r = esl.residual_search(lc, [{"name": "WASP-148 b", "period": 8.8036803, "t0": 2459735.852814, "times": b}])
>>> print(r.table())                                 # the strongest dips left; below SNR 7.1 and SDE 7 they are not candidates
"""
from __future__ import annotations

import base64
import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Sequence, Union

import numpy as np
from pydantic import Field

from .functions import _http, _site_bytes, _site_json, core, site_location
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

def _read(req: urllib.request.Request, timeout: float, tries: int = 3) -> bytes:
    """The bytes of a request to MAST. Its passing failures (a stalled connection, a busy server, and now and then a
    404 for a file that is there) are asked again, at most `tries` times, which share `timeout`."""
    return _http(req, max(20.0, timeout / tries), tries=tries, also=(404,), what="MAST")


def _mast(request: Dict[str, Any], timeout: float) -> List[Dict[str, Any]]:
    body = urllib.parse.urlencode({"request": json.dumps(request)}).encode()
    req = urllib.request.Request(MAST_INVOKE, data=body, headers={**_UA, "Content-Type": "application/x-www-form-urlencoded"})
    import time
    j: Dict[str, Any] = {}
    for k in range(3):  # "EXECUTING" (not ready yet) and "ERROR Request failed" both pass when asked again
        j = json.loads(_read(req, timeout / 3).decode("utf-8"))  # the three askings share `timeout`
        if j.get("status") == "COMPLETE":
            return j.get("data") or []
        if k < 2:
            time.sleep(3.0 * (k + 1))
    raise RuntimeError(f"MAST: {j.get('status')} {j.get('msg', '')}")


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
                      progress: bool = False, max_sectors: Optional[int] = None) -> TessLightCurves:
    """A star's TESS light curves from MAST: one per sector (SPOC 2 min, else SPOC 20 s, else TESS-SPOC, else QLP),
    lightkurve's default quality mask, PDCSAP flux. By TIC id, or by ``name`` (a host, planet or TOI in the site's
    catalogue, which also gives the star's known planets and TOIs). ``sectors``: only these; ``max_sectors``: at most
    this many, the earliest. Network: about 2 MB a sector."""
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
    if max_sectors:
        picks = picks[: int(max_sectors)]
    parts = []
    for p in picks:
        if progress:
            print(f"  sector {p['sector']} ({p['author']}, {p['cadence']} s): {p['name']}")
        raw = _read(urllib.request.Request(p["url"], headers=_UA), timeout)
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
    ml: Optional[Dict[str, Any]] = None  # with network=True: the event network's score of every transit, their median, how many under 0.5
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
    spectrum: Optional[Dict[str, Any]] = Field(None, repr=False)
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


def _classifier(network: Any, site: Optional[str] = None) -> Optional[Dict[str, str]]:
    """The networks for the core, as base64: the site's (``ml/alias.eslm``, ``ml/event.eslm``) with ``network=True``;
    with a path to an .eslm file, the bytes of one, or a :class:`ClassifierTraining`, that model in place of the site's
    network for its task (an event model, or an alias model saved from the Classifier page). None unless ``network``."""
    if network is None or network is False:
        return None
    root = site if site is not None else site_location()
    nets = {k: base64.b64encode(_site_bytes(root, f"ml/{k}.eslm")).decode("ascii") for k in ("alias", "event")}
    if network is True:
        return nets
    if isinstance(network, ClassifierTraining):
        nets["own"] = network.model
    elif isinstance(network, (bytes, bytearray)):
        nets["own"] = base64.b64encode(bytes(network)).decode("ascii")
    else:
        with open(network, "rb") as fh:
            nets["own"] = base64.b64encode(fh.read()).decode("ascii")
    return nets


class ClassifierTraining(Model):
    """A trained event network and its validation (``esl.train_classifier``). ``validation['bins']``: per range of the
    SNR of one transit, ``n`` transits, the fraction ``recall`` recovered at 1% false alarms and its 95% interval
    (``lo``, ``hi``); ``validation['snr_note']`` says how that SNR is calculated."""
    model: str = Field(repr=False)             # the .eslm file, base64
    meta: Dict[str, Any] = Field(repr=False)
    validation: Dict[str, Any] = Field(repr=False)
    validation_csv: str = Field(repr=False)
    parameters: int
    steps: int
    examples: int
    loss: float
    seconds: float

    def save(self, path: Any) -> str:
        """Write the model file (.eslm): usable as ``network=path`` in the search, and by the site and the MCP tools."""
        with open(path, "wb") as fh:
            fh.write(base64.b64decode(self.model))
        return str(path)

    def table(self) -> str:
        v = self.validation
        rows = [f"SNR {b['label']:>6}: {100 * b['recall']:5.1f}% recovered ({100 * b['lo']:.0f} to {100 * b['hi']:.0f}%, {b['n']} transits)" for b in v["bins"] if b["n"]]
        return f"{v['examples']} examples from {v['on']}; threshold {v['threshold']:.3f} ({100 * v['false_alarms']:.1f}% false alarms)\n" + "\n".join(rows)

    def plot(self, path: Optional[Any] = None):
        """Recovery at 1% false alarms against the SNR of one transit, with 95% intervals."""
        import matplotlib.pyplot as plt
        b = [q for q in self.validation["bins"] if q["n"]]
        x, y = [q["snr"] for q in b], [100 * q["recall"] for q in b]
        fig, ax = plt.subplots(figsize=(9, 4.5))
        ax.fill_between(x, [100 * q["lo"] for q in b], [100 * q["hi"] for q in b], color="#0b6fb8", alpha=0.2, lw=0, label="95% interval")
        ax.plot(x, y, "o-", color="#0b6fb8", ms=4, label="recovered at 1% false alarms")
        ax.set_xscale("log"); ax.set_ylim(0, 105); ax.set_xlabel("SNR of one transit"); ax.set_ylabel("Transits recovered (%)")
        ax.set_title(f"Transit classifier trained on {self.validation['trained_on']}: validation on {self.validation['on']}", fontsize=9, loc="left")
        ax.legend(frameon=False, fontsize=8, loc="lower right")
        fig.tight_layout()
        if path:
            fig.savefig(path, dpi=200, facecolor="white")
        return fig


def train_classifier(light_curves: str = "simulated", *, steps: int = 600, batch: int = 64, validate: int = 4000, seed: int = 1,
                     site: Optional[str] = None) -> ClassifierTraining:
    """Train the event network (the transit / no transit classifier the search uses with ``network``) and validate it:
    the same code as the site's Classifier page and the MCP tool ``classifier_train``. ``light_curves``: "simulated"
    noise, or "tess" (the site's 24 real light curves: 18 to train on, 6 other stars for the validation). Transits are
    injected, cut by gaps and rebinned; after ``steps`` batches of ``batch`` the network is scored on ``validate`` new
    examples from light curves it never saw. Simulated noise makes about a thousand examples a second, TESS about a
    hundred. SNR in the validation is that of one transit: depth × √(points in transit with data) ÷ (σ × β)."""
    if light_curves not in ("simulated", "tess"):
        raise ValueError('light_curves is "simulated" or "tess"')
    carriers = None
    if light_curves == "tess":
        root = site if site is not None else site_location()
        carriers = {"index": _site_json(root, "ml/carriers.json", 60), "bin": base64.b64encode(_site_bytes(root, "ml/carriers.bin")).decode("ascii")}
    r = core.invoke_async("vettrain.trainEventModelJson", {"carriers": carriers, "steps": steps, "batch": batch, "validate": validate, "seed": seed})
    return ClassifierTraining(**r)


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
                   snr_min: float = 7.1, known: Union[bool, Sequence[Dict[str, Any]]] = True, flat: bool = False, window: Optional[float] = None,
                   network: Any = False) -> TransitSearch:
    """Search a light curve for transiting planets and vet every signal found.

    ``lc``: a :class:`TessLightCurves` (each sector prepared on its own), or times (days; BJD_TDB for TESS) with
    ``flux``. The light curve is flattened (a biweight of three transit durations) unless ``flat``, and what is
    found is measured again with its transits masked from the trend. Each signal gets the odd/even test (odd and even
    transits fitted apart: depths and mid-times), a secondary eclipse at any phase, its robust SNR and a verdict.
    ``known``: True takes the star's planets and TOIs from a TessLightCurves; or a list of {name, period, t0,
    duration_hours} to refit and match. ``rho`` (solar) defaults to the catalogue's. ``network``: two small neural
    networks join in (the site's ``ml/*.eslm``): one checks each period against its aliases after the rules have, the
    other scores every transit of a signal between 0 and 1 (``signal.ml``); the verdicts stay with the rules.
    ``network`` may also be your own model (event or alias): a path to an .eslm file or an ``esl.train_classifier`` result.
    ``spectrum`` holds the periodogram (``periods``, ``snr``), the same without the aliases of the signals found
    (``snr_clean``, ``aliases``) and its strongest peaks named (``peaks``)."""
    arg, tess = _lc_arg(lc, flux)
    ks: List[Dict[str, Any]] = []
    if known is True and tess is not None and tess.known:
        ks = list(tess.known.known)
    elif isinstance(known, (list, tuple)):
        ks = [dict(k) for k in known]
    if rho is None and tess is not None and tess.known and tess.known.rho:
        rho = tess.known.rho
    r = core.invoke("searchapi.searchLightCurve", arg, {"pmin": pmin, "pmax": pmax, "rho": rho, "max_planets": max_planets, "snr_min": snr_min, "known": ks,
                                                       "flatten": False if flat else None, "window": window, "classifier": _classifier(network)})
    return TransitSearch(target=tess.target if tess else None, found=[TransitSignal(**s) for s in r["found"]], known=r["known"], noise=r["noise"], points=r["points"],
                         span_days=r["span_days"], mode=r["mode"], trial_periods=r["trial_periods"], seconds=r["ms"] / 1000, spectrum=r["spectrum"], folds=r["folds"], options=r["options"])


def characterize_transit(lc: Any, flux: Any = None, *, period: Optional[float] = None, t0: Optional[float] = None, duration_hours: Optional[float] = None,
                         signal: Optional[str] = None, rho: Optional[float] = None, flat: bool = False, refine: bool = True, network: Any = False) -> TransitVetting:
    """Vet one transit signal at its ephemeris: refined from there, its depth and SNR, each transit, the odd/even test
    (depths and mid-times of odd and even transits, in σ), a secondary eclipse, and the verdict. Give ``period`` and
    ``t0`` (BJD_TDB for TESS), or ``signal``: the name of one of a TessLightCurves' known planets or TOIs. The star's
    other known planets and TOIs are masked. ``network``: every transit also gets the event network's score (``ml``)."""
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
    r = core.invoke("searchapi.characterizeSignal", arg, {"period": period, "t0": t0, "duration_hours": duration_hours}, {"rho": rho, "flatten": False if flat else None, "refine": refine, "others": others, "classifier": _classifier(network)})
    if not r["signal"]:
        raise ValueError("no transit of the signal falls in the light curve")
    return TransitVetting(**r["signal"], fold=r["fold"], name=name)


# ---- what is left once the known planets are taken out -----------------------------------------------------------------

class ResidualSearch(Model):
    """What :func:`residual_search` returns (the core's ``residualSearch`` record). ``masked``: per known planet, how
    it was taken out (``removed``: "subtracted", its own mean transit at each transit's mid-time, or "masked"), how
    many transits had a measured time (``measured_times``) and how many were timed here (``fitted_times``), the
    largest departure of the measured times from the ephemeris (minutes), the mean transit's ``depth`` and the scatter
    left in its windows against outside (``rms_in``, ``rms_out``). ``iterations``: the periodogram step by step (0:
    as observed; 1: the known planets out; 2: the strongest dip out too), ``snr`` on ``spectrum["periods"]``.
    ``floor_snr``: the SNR the best box reaches at a period without a signal. Each peak also has ``flag``
    ("threshold", "candidate": SNR at or above ``threshold["flag_snr"]`` with two transits, "alias", "unstable": closer to a
    known planet than Hill stability allows, "untested": a period the data show twice for under half the phases
    (``coverage``), "duration": longer than a transit across the star lasts (or shorter than one exposure),
    "variability": two harmonics at the period explain the light curve as well as the box (``variability``: both
    Δχ²), "undersampled": the period is locked to the cadence, so the fold samples
    under half of the transit's phases (``phase_coverage``) and fewer than at other periods within a cadence of
    it (their mean: ``phase_coverage_expected``), "residue": at a
    known planet's period or a ratio of one its subtraction left behind, or None),
    ``repeats`` (2σ or more in every season) and, with the networks, ``ml``. ``peaks``: the strongest dips left, by
    SNR: ``per`` (days), ``t0``, ``dur`` (days), ``depth`` and ``err`` (fractions), ``snr``, ``snr_robust``, ``sde``,
    ``transits``, ``odd_even_sigma``, ``secondary``, ``seasons`` (depth and error in each season), ``near_ratio``
    (a simple ratio of a known planet's period), ``flags``, ``per_transit`` ([epoch, depth ppm, error ppm]).
    ``spectrum["snr_clean"]`` (and ``snr_clean`` of step 0): the periodogram without the aliases of what was
    subtracted. ``prominent()``: the dips above the threshold, or candidates in every season that are not aliases,
    each with ``fold`` (the light curve with the known planets out, folded on it).
    ``limits``: the depth a transit would need to be found at 7.1σ (``depth_7_1``) and at the flag level
    (``depth_flag``) at a few periods. ``threshold``: the search's (SNR 7.1 with SDE 7) and ``flag_snr``. A flagged
    dip is a reason to look, never a planet: compare its SNR with ``floor_snr``."""

    target: Optional[str] = None
    rho: float
    rho_known: Optional[bool] = None           # False: rho was assumed (the Sun's), and limits no duration
    points: int
    span: float = Field(description="days")
    white: float = Field(description="white noise per point (fraction)")
    masked: List[Dict[str, Any]] = Field(default_factory=list)
    pmin: float
    pmax: float
    peaks: List[Dict[str, Any]] = Field(default_factory=list, repr=False)
    limits: List[Dict[str, Any]] = Field(default_factory=list, repr=False)
    spectrum: Dict[str, Any] = Field(default_factory=dict, repr=False)
    mode: Optional[str] = None
    trial_periods: Optional[int] = None
    threshold: Dict[str, float] = Field(default_factory=lambda: {"snr": 7.1, "sde": 7, "flag_snr": 4})
    iterations: List[Dict[str, Any]] = Field(default_factory=list, repr=False)
    floor_snr: Optional[float] = None
    null: Optional[Dict[str, Any]] = Field(default=None, repr=False, description="with null_test: the same search on the inverted light curve ({grid, pairs: its strongest dip's SNR, dips})")

    def listed(self) -> List[Dict[str, Any]]:
        """The dips a list shows (the core's ``listedDips``): isolated or prominent on the anti-aliased values (each
        dip's ``clean``: on the light curve with the strongest dip subtracted, so the same transits at another period
        drop out), and, with ``null_test=True``, 2 or more in SNR above the strongest dip of the inverted light
        curve (``null_excess``). Still not detections."""
        r = core.invoke("searchapi.listedDips", {"peaks": self.peaks, "floor_snr": self.floor_snr, "null": self.null})
        keep = {round(p["per"], 6) for p in r["listed"]}
        return [p for p in self.peaks if round(p["per"], 6) in keep]

    def candidates(self, repeats: bool = False) -> List[Dict[str, Any]]:
        """The dips flagged "candidate" (SNR at or above the flag level with two transits; aliases left out): reasons
        to look, not detections. ``repeats``: only those 2σ or more in every season."""
        return [p for p in self.peaks if p.get("flag") == "candidate" and (p.get("repeats") or not repeats)]

    def isolated(self, excess: float = 2.0) -> List[Dict[str, Any]]:
        """The dips that stand alone in the periodogram: SNR at ``excess`` or more above the level near their period
        (each peak's ``isolation``, from its SNR in the anti-aliased analysis, ``clean``). A flat periodogram holds many peaks a little above the threshold; these are the
        ones a list shows. Says nothing about what a dip is: a residue of a known planet can be isolated."""
        return [p for p in self.peaks if p.get("isolation") is not None and p["isolation"] >= excess]

    def prominent(self) -> List[Dict[str, Any]]:
        """The dips worth following up: above the search's threshold, its SNR without the strongest transit
        (``snr_robust``) at 7.1 too, or flagged "candidate" with ``repeats`` (not an alias); three transits or more;
        and SNR above the noise level near its period (the dip's ``floor_snr``, else the search's); a dip from pairs of single dips
        (``from_pairs``, long periods) also needs ``snr_robust`` at 7.1. "alias" and "residue" (what a known planet's subtraction left) never are. Each has
        ``fold`` ({"transit": {"hours", "flux", "err", "n", "model"}, ...}). Still not detections."""
        floor = getattr(self, "floor_snr", None)

        def ok(p):
            near = p.get("floor_snr") if p.get("floor_snr") is not None else floor   # the noise level near its period
            if near is not None and p.get("snr") is not None and p["snr"] <= near:
                return False
            if p.get("transits") is not None and p["transits"] < 3:
                return False
            if p.get("from_pairs") and p.get("snr_robust") is not None and p["snr_robust"] < 7.1:   # the best of thousands of pairs
                return False
            if p.get("flag") == "threshold":
                return not (p.get("snr_robust") is not None and p["snr_robust"] < 7.1)
            return p.get("flag") == "candidate" and bool(p.get("repeats"))
        return [p for p in self.peaks if ok(p)]

    def plot(self, ax=None):
        """The periodogram step by step, one panel a step (matplotlib): as observed, the known planets subtracted,
        the strongest dip subtracted. Returns the figure."""
        import matplotlib.pyplot as plt
        its = self.iterations or [{"step": 1, "label": "known transits removed", "snr": self.spectrum.get("snr", [])}]
        fig, axes = plt.subplots(len(its), 1, figsize=(9, 2.3 * len(its)), sharex=True, squeeze=False)
        for a, it in zip(axes[:, 0], its):
            a.plot(it.get("periods") or self.spectrum["periods"], it["snr"], lw=0.6, color="0.2")
            if it["step"] > 0:
                a.axhline(self.threshold["snr"], color="C1", lw=0.8, label=f"threshold (SNR {self.threshold['snr']})")
                a.axhline(self.threshold.get("flag_snr", 4), color="C2", lw=0.8, label=f"flag (SNR {self.threshold.get('flag_snr', 4)})")
            for m in self.masked:
                a.axvline(m["period"], color="C2", ls=":", lw=0.8)
            a.set_xscale("log"); a.set_ylabel("SNR"); a.set_title(f"Step {it['step']}: {it['label']}", fontsize=9, loc="left")
        axes[1 if len(its) > 1 else 0, 0].legend(fontsize=7, loc="upper left")
        axes[-1, 0].set_xlabel("Period (d)")
        fig.suptitle(f"{self.target or 'Light curve'}: periodogram as transits are subtracted", fontsize=10)
        fig.tight_layout()
        return fig

    def above_threshold(self) -> List[Dict[str, Any]]:
        """The peaks that reach the search's threshold (SNR 7.1 with SDE 7): to be vetted, not yet candidates."""
        return [p for p in self.peaks if p["snr"] >= self.threshold["snr"] and p["sde"] >= self.threshold["sde"]]

    def table(self) -> str:
        """What was masked, the peaks one line each (marked when below the threshold) and the limits."""
        th = self.threshold
        out = [f"{m['name']} (P {m['period']} d) taken out ({m.get('removed', 'masked')}): {m['points']} points, {m['measured_times']} transits at their measured times"
               + (f" (largest departure {m['largest_departure_min']} min)" if m["measured_times"] else f" ({m.get('fitted_times') or 0} timed here)") for m in self.masked]
        n = len(self.above_threshold())
        out.append(f"{n} peak{'' if n == 1 else 's'} at or above SNR {th['snr']} with SDE {th['sde']}" + ("" if n == len(self.peaks) else f"; flagged from SNR {th.get('flag_snr', 4)} (a reason to look, nothing more"
                   + (f"; the best box without a signal has SNR {self.floor_snr:.1f}" if self.floor_snr else "") + "):"))
        for p in self.peaks:
            ok = p["snr"] >= th["snr"] and p["sde"] >= th["sde"]
            out.append(f"  P {p['per']:.5f} d  depth {p['depth'] * 1e6:.0f} ± {p['err'] * 1e6:.0f} ppm  SNR {p['snr']:.1f}  SDE {p['sde']:.1f}  {p['transits']} transits"
                       + (f"  [{p['near_ratio']}]" if p.get("near_ratio") else "") + ("" if ok else f"  ({p.get('flag') or 'below the flag level'}{', repeats' if p.get('repeats') else ''})")
                       + (f"  network: {p['ml']['alias']['true_period']} ({p['ml']['alias']['p']})" if p.get("ml") and p["ml"].get("alias") else ""))
        if self.limits:
            out.append("a transit would be found (7.1σ) if deeper than: " + ", ".join(f"{l['depth_7_1'] * 1e6:.0f} ppm at {l['per']} d" for l in self.limits))
        return "\n".join(out)


def residual_search(lc: Any, known: Union[bool, None, Sequence[Dict[str, Any]]] = None, *, pmin: float = 0.5, pmax: Optional[float] = None, peaks: int = 8,
                    rho: Optional[float] = None, flat: bool = False, limit_periods: Optional[Sequence[float]] = None,
                    flag_snr: float = 4, iterations: int = 1, remove: str = "subtract", network: Any = True, ttv_max_min: float = 0, null_test: bool = False) -> ResidualSearch:
    """What is left in a light curve once the star's known transiting planets are taken out, step by step. Each
    known planet's own mean transit is subtracted from every one of its transits at the mid-time MEASURED for that
    transit (one without a measured time is timed here), so its timing variations go out with it and no points are
    lost; then the box periodogram of the rest, its strongest dips refined and vetted (odd/even, secondary eclipse,
    the depth season by season, a period ratio near a known planet's) and read by the neural networks (``network``:
    the period against its aliases, a score per transit); then the strongest dip is subtracted and the periodogram
    taken again (``iterations``). ``remove="mask"`` cuts the known transits out instead. ``ttv_max_min``: how far (minutes) a transit
    without a measured time may lie from the ephemeris (the default follows about 50 min; ``masked[i]["left_behind"]``
    says when that was too little). Dips from SNR ``flag_snr``
    with two transits are flagged candidates (``candidates()``); ``plot()`` draws the steps. The core's ``residualSearch`` (``src/core/searchapi.js``): the
    survey's ``tools/survey/residual.mjs`` and the MCP tool ``transit_residual_search`` give the same numbers.

    ``lc``: a :class:`TessLightCurves`, or ``(times, flux)`` (days; BJD_TDB when the measured times are). ``known``:
    ``[{name, period, t0, duration_hours?, times?}]``; ``times`` are the measured mid-transit times (a list, or an
    ``esl.tess_product`` result, whose times are used). A transit without a measured time is masked at the ephemeris,
    widened by the largest departure of the measured ones; without ``times`` all are. None or True: the planets and
    TOIs of a TessLightCurves, at their ephemerides. ``peaks``: how many of the spectrum's strongest to refine (and as
    many inside the innermost known planet's orbit). ``rho`` (solar) defaults to the catalogue's, else 1. ``flat``:
    the light curve is flattened already.

    The search's threshold is SNR 7.1 with SDE 7 (``above_threshold()``). The flag level is lower on purpose; a
    flagged dip is a reason to look, never a planet (``floor_snr``, ``repeats``, ``table()``).

    ``null_test=True`` runs the whole search again on the light curve upside down (twice the time). No planet shows
    there, so its strongest dip is what this star's noise gives (``null``); ``listed()`` then keeps only dips 2 or
    more above it. Two single events line up at many periods, and noise gives such pairs as readily as the sky does."""
    if isinstance(lc, (tuple, list)) and len(lc) in (2, 3) and not np.isscalar(lc[0]):
        arg, tess = _lc_arg(lc[0], lc[1])
    else:
        arg, tess = _lc_arg(lc)
    if known is None or known is True:
        ks = [dict(k) for k in tess.known.known] if tess is not None and tess.known else []
    elif known is False:
        ks = []
    else:
        ks = [dict(k) for k in known]
    for k in ks:
        ts = k.get("times")
        if ts is not None:
            if hasattr(ts, "times") and not isinstance(ts, dict):      # an esl.tess_product result
                ts = [x["bjd_tdb"] for x in ts.times]
            k["times"] = [float(x) for x in np.asarray(ts, dtype=float).ravel() if np.isfinite(x)]
        if not (k.get("period") and k.get("t0") is not None):
            raise ValueError("each known planet needs period and t0")
    if rho is None and tess is not None and tess.known and tess.known.rho:
        rho = tess.known.rho
    r = core.invoke("searchapi.residualSearch", arg, ks, {"pmin": pmin, "pmax": pmax, "rho": rho, "peaks": peaks, "flatten": False if flat else None,
                                                         "limit_periods": None if limit_periods is None else [float(x) for x in limit_periods],
                                                         "flag_snr": flag_snr, "iterations": iterations, "remove": remove, "ttv_max_min": ttv_max_min, "null_test": bool(null_test), "classifier": _classifier(network)})
    r.pop("window_days", None)
    return ResidualSearch(target=tess.target if tess else None, **r)
