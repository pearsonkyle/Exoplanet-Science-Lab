"""A system's dynamics against what is measured, from Python: do the catalogued planets explain the timing variations,
and could a planet at a given period stay? The core's ``systemDynamics`` (``src/core/followup.js``, run in the bundled
engine): the survey's ``tools/survey/dynamics.mjs`` and the MCP tool ``system_dynamics`` give the same numbers.

>>> d = esl.system_dynamics({"mstar": 1.0, "rstar": 1.03},
...                         [{"name": "WASP-148 b", "per": 8.803809, "tmid": 2457957.4877, "ecc": 0.208, "omega": 59, "inc": 89.8, "mplanet": 0.287, "transiting": True},
...                          {"name": "WASP-148 c", "per": 34.524, "tmid": 2457960.1, "ecc": 0.181, "omega": 15, "inc": 90, "mplanet": 0.392, "transiting": False}],
...                         timing={"WASP-148 b": [(2458961.1235, 0.0021), (2458969.9253, 0.0019), ...]},
...                         candidates=[{"per": 9.12, "depth": 500e-6}])
>>> d.ttv[0]["simulated"]["half_amplitude_min"], d.ttv[0]["measured"]["half_amplitude_min"]
>>> d.stability["candidates"][0]["stable"]            # True, False or None (undecided)
"""
from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional, Sequence

import numpy as np
from pydantic import Field

from .functions import core
from .models import Model


class SystemDynamics(Model):
    """What :func:`system_dynamics` returns. ``ttv``: per transiting planet with measured times, ``simulated`` (the
    N-body integration of the given planets: ``half_amplitude_min``, the same over the span of the measured times,
    the three strongest ``periods_days``, ``mean_period``) beside ``measured`` (``n``, ``half_amplitude_min``,
    ``rms_min``, the periodogram's ``period_days`` and ``amp_min`` when there is one), and ``grid`` when asked for.
    ``stability``: ``known`` (the given system: ``stable``, ``findings``, ``pairs``) and ``candidates`` (the system
    with each hypothetical planet added: ``radius_earth``, ``mass_earth_assumed``, ``k_ms``, ``stable`` (True, False or
    None: undecided), ``min_delta_hill``, ``megno``, ``integration_ok``, ``findings``); None when no planet has a mass
    and a mid-time. Nothing here confirms a planet."""

    ttv: List[Dict[str, Any]] = Field(default_factory=list)
    stability: Optional[Dict[str, Any]] = None
    timing: Dict[str, Any] = Field(default_factory=dict, repr=False, description="the timing analysis of each planet's measured times, as given to the core")

    def table(self) -> str:
        """The comparison and the stability in lines."""
        word = lambda s: "stable" if s is True else "unstable" if s is False else "undecided"
        out = []
        for r in self.ttv:
            if r.get("status") != "ok":
                out.append(f"{r['planet']}: the integration failed ({r.get('status')})")
                continue
            s, m = r["simulated"], r["measured"]
            out.append(f"{r['planet']}: the given planets give timing variations of ±{s['half_amplitude_min']} min (±{s['half_amplitude_in_tess_span_min']} over the span of the measured times); "
                       f"measured ±{m['half_amplitude_min']} min (rms {m['rms_min']}, {m['n']} times)")
        if self.stability:
            out.append(f"the given system: {word(self.stability['known']['stable'])}")
            for c in self.stability["candidates"]:
                out.append(f"  + P {c['per']:.3f} d ({c['mass_earth_assumed']} M⊕ assumed, K {c['k_ms']} m/s): {word(c['stable'])}; nearest planet "
                           f"{'-' if c['min_delta_hill'] is None else c['min_delta_hill']} Hill radii")
        return "\n".join(out) if out else "nothing to compare: two planets with masses and measured times are needed"


def _timing_of(name: str, planet: Mapping[str, Any], t: Any) -> Dict[str, Any]:
    """A planet's measured times as the core wants them: a timing analysis (``survey.timingAnalysis``) of
    [(bjd_tdb, err_days), ...], or the mapping given when it already holds an O − C (``oc``)."""
    if isinstance(t, Mapping) and "oc" in t:
        return dict(t)
    if isinstance(t, Mapping):
        tt, ee = np.asarray(t["t"], dtype=float), np.asarray(t.get("e", t.get("err")), dtype=float)
    else:
        a = np.asarray(t, dtype=float)
        if a.ndim != 2 or a.shape[1] != 2:
            raise ValueError(f"timing of {name}: give [(bjd_tdb, err_days), ...], {{'t': [...], 'e': [...]}}, or a timing analysis with 'oc'")
        tt, ee = a[:, 0], a[:, 1]
    per, tmid = float(planet["per"]), float(planet["tmid"])
    times = [{"epoch": int(round((x - tmid) / per)), "bjd_tdb": float(x), "err": float(e), "bad": []} for x, e in zip(tt, ee)]
    return core.invoke("survey.timingAnalysis", {"planet": name, "ephemeris": {"per": per, "tmid": tmid}, "times": times})


def system_dynamics(star: Mapping[str, float], planets: Sequence[Mapping[str, Any]], *, timing: Optional[Mapping[str, Any]] = None,
                    candidates: Optional[Sequence[Mapping[str, Any]]] = None, grid: bool = False, integrate: int = 2000) -> SystemDynamics:
    """The dynamics of a planetary system against what is measured.

    ``star``: ``{"mstar": M☉, "rstar": R☉}``. ``planets``: ``[{name, per (d), tmid (BJD_TDB), ecc, omega (deg), inc
    (deg), mplanet (M_Jup), transiting}]`` (ecc 0, omega 90, inc 90 when missing). ``timing``: per planet name, its
    measured mid-transit times as ``[(bjd_tdb, err_days), ...]`` or ``{"t": [...], "e": [...]}`` (analysed by the
    survey's ``timingAnalysis``: at least three), or a timing analysis that already holds ``oc``.

    (a) ``ttv``: the planets integrated as an N-body system from their elements, and the timing variations of each
    transiting planet with measured times compared with the measured ones, in amplitude and period (not phase:
    published elements are years old). Needs two planets or more, all with a mass and a mid-time. ``grid``: also the
    companion (mass, period) the times alone prefer (about 20 s a planet).
    (b) ``stability``: of the system as given, and with a hypothetical planet added at each of ``candidates``
    ``[{per, t0?, depth?, snr?, mass_earth?}]`` (``depth`` a fraction, e.g. a peak of ``esl.residual_search``): its
    radius from the depth, a mass assumed from the radius (Earth's density to 1.6 R⊕, then M = 2.7 R^1.3, Wolfgang et
    al. 2016; or ``mass_earth``; 1 M⊕ with neither), the velocity amplitude ``k_ms`` that mass would give, the
    distance to the nearest planet in mutual Hill radii, and a direct integration of ``integrate`` orbits with MEGNO.
    A planet close to another is stable or not depending on where it starts: give ``t0``.

    Nothing here confirms a planet; it says what the numbers at hand allow."""
    ps = [dict(p) for p in planets]
    for p in ps:
        if "name" not in p or not p.get("per"):
            raise ValueError("each planet needs name and per")
    by = {p["name"]: p for p in ps}
    tm: Dict[str, Any] = {}
    for name, t in (timing or {}).items():
        if name not in by:
            raise ValueError(f"timing of {name}: not one of the planets ({', '.join(by)})")
        tm[name] = _timing_of(name, by[name], t)
    cs = [{k: (float(v) if k != "name" and v is not None else v) for k, v in dict(c).items()} for c in (candidates or [])]
    r = core.invoke("followup.systemDynamics", {"star": {"mstar": star.get("mstar"), "rstar": star.get("rstar")}, "planets": ps, "timing": tm, "candidates": cs, "grid": bool(grid), "integrate": int(integrate)})
    return SystemDynamics(ttv=r["ttv"], stability=r["stability"], timing=tm)
