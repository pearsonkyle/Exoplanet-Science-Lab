# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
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


class TtvEstimate(Model):
    """What :func:`ttv_companion_estimate` returns. ``ephemeris`` (``per``, ``t0``: the straight line), ``epochs`` and
    ``oc_min`` (O − C in minutes, in order of epoch), ``rms_line_min`` and ``rms_fit_min`` (about the line; after the
    two terms), ``chi2_line`` / ``chi2_fit`` and ``beyond_errors`` (with errors), ``half_amplitude_min`` (of the fitted
    terms at the measured epochs), ``terms`` (``period_epochs``, ``period_days``, ``amp_min``, ``phase``; strongest
    first), ``prior`` (the table's matching cells: ``cells``, ``modes`` (connected groups with ``ratio``,
    ``period_days``, ``mass_mjup``, ``mass_mearth``), and the overall ``mass_mjup``, ``mass_mearth``, ``period_days``,
    ``ratio`` bounds; None when no term was found), ``prior_ecc`` (the same among eccentric companions, with
    ``eccentric=True``: its ``modes`` carry ``ecc``, ``by_ecc`` counts the matches of each eccentricity), ``prior_inner`` (the same among companions inside the
    planet's orbit, with ``inner=True``: ratios below 1; ``grid_inner`` is what that table covers) and ``grid`` (what the table covers for this star). The bounds
    are where to start an N-body fit, not a measurement."""

    n: int
    epochs: List[int] = Field(default_factory=list, repr=False)
    ephemeris: Dict[str, float]
    oc_min: List[float] = Field(default_factory=list, repr=False)
    rms_line_min: float
    rms_fit_min: float
    chi2_line: Optional[float] = None
    chi2_fit: Optional[float] = None
    beyond_errors: Optional[bool] = None
    half_amplitude_min: float
    terms: List[Dict[str, float]] = Field(default_factory=list)
    explained: float = 0.0
    prior: Optional[Dict[str, Any]] = Field(default=None, repr=False)
    prior_ecc: Optional[Dict[str, Any]] = Field(default=None, repr=False)
    prior_inner: Optional[Dict[str, Any]] = Field(default=None, repr=False)
    grid_inner: Optional[Dict[str, Any]] = Field(default=None, repr=False)
    grid: Dict[str, Any] = Field(default_factory=dict, repr=False)

    def model(self, epochs: Any) -> np.ndarray:
        """The two fitted terms at the given transit numbers, in minutes (add to the straight line)."""
        e = np.asarray(epochs, dtype=float)
        return sum((t["amp_min"] * np.sin(2 * np.pi * e / t["period_epochs"] + t["phase"]) for t in self.terms), np.zeros_like(e))

    def table(self) -> str:
        """The fit and the matching companions in lines."""
        out = [f"{self.n} times: rms {self.rms_line_min:.2f} min about a line, {self.rms_fit_min:.2f} min after the terms"]
        out += [f"  term: ±{t['amp_min']:.2f} min, period {t['period_days']:.1f} d ({t['period_epochs']:.1f} transits)" for t in self.terms]
        if self.prior and self.prior["cells"]:
            out += [f"  companion: period ratio {m['ratio'][0]:.3f}–{m['ratio'][1]:.3f} ({m['period_days'][0]:.2f}–{m['period_days'][1]:.2f} d), "
                    f"{m['mass_mearth'][0]:.2f}–{m['mass_mearth'][1]:.2f} M⊕ ({m['cells']} cells)" for m in self.prior["modes"][:8]]
        else:
            out.append("  no cell of the table matches")
        return "\n".join(out)


def ttv_companion_estimate(times: Sequence[float], errs: Optional[Sequence[float]] = None, *, per: float, mstar: float, tmid: Optional[float] = None,
                           epochs: Optional[Sequence[int]] = None, planet_mass_mjup: Optional[float] = None, amp_factor: float = 2.0,
                           period_factor: float = 1.3, max_period_transits: Optional[float] = None, eccentric: bool = False,
                           inner: bool = False, site: Optional[str] = None) -> TtvEstimate:
    """Which companion could cause these transit timing variations? A first answer in milliseconds, before any N-body fit.

    ``times``: mid-transit times of one transiting planet (BJD_TDB, at least 8, each transit once), ``errs`` their
    errors (days); ``per`` its period (days; with ``tmid`` it numbers the transits, unless ``epochs`` is given);
    ``mstar`` the star's mass (solar); ``planet_mass_mjup`` the transiting planet's mass (picks the table's layer).

    The times are reduced to a straight line plus two sinusoids (a Lomb-Scargle peak, a fit, the next peak, then both
    fitted with the line: the core's ``twoTermFit``). Amplitude and period are then looked up in a table of 219,504
    three-body integrations (``nbody/ttv_table.eslt`` of the site: star, the transiting planet, an outer companion on
    a circular coplanar orbit; period ratios 1.2 to 4.2; companion mass 5e-7 to 7.2e-3 of the star's, i.e. 0.25 M⊕
    around 1.5 M☉ to 1.5 M_Jup around 0.29 M☉; in mass ratios and inner periods, so one table serves every star). A
    cell matches when its amplitude is within ``amp_factor`` and one of its two periods within ``period_factor`` of the
    measured ones; connected matching cells form the ``modes`` of ``prior``.

    ``eccentric=True`` makes the same look-up in a second table (``nbody/ttv_table_ecc.eslt``: the companion at
    e = 0.1, 0.2, 0.3 and 0.4 at ω = 0, 90, 180 and 270°, a coarser grid) and returns it as ``prior_ecc``, whose ``modes`` carry ``ecc`` and,
    where the table holds several orientations of the companion's orbit (``prior_ecc["omegas"]``, degrees; 90 is
    periastron toward the observer), ``omega``. The amplitude changes with the orientation: a table of one
    orientation matches within a factor 3 (89% of the orientations tried, 76% at e = 0.4), one of four within a
    factor 2. The transiting planet is on a circular orbit in every cell: its own eccentricity changes the
    amplitude as much (WASP-148 b: 9 min without, 30 min with), which only the N-body fit accounts for.

    ``inner=True`` looks among companions inside the planet's orbit as well (``nbody/ttv_table_inner.eslt``: 174,828
    integrations with the companion at period ratios 0.238 to 0.834, circular and coplanar, in steps of 0.0005 around
    1:2) and returns ``prior_inner``, the same fields as ``prior`` with ratios below 1 and ``inner: True`` on each group.

    The bounds are where to start a fit (``Session`` with the N-body model, :func:`system_dynamics` with ``grid``), not
    a measurement: an eccentric companion gives the same variations with less mass; wider pairs and
    several companions are not in the table; sparse times can put the periodogram on an alias. The MCP tool
    ``ttv_companion_estimate`` gives the same numbers.

    >>> e = esl.ttv_companion_estimate(t, err, per=8.8038, mstar=1.0, planet_mass_mjup=0.29)
    >>> print(e.table()); e.prior["mass_mjup"], e.prior["period_days"]
    """
    from .functions import _site_bytes, site_location
    t = [float(x) for x in times]
    obs: Dict[str, Any] = {"times": t, "per": float(per), "mstar": float(mstar)}
    if errs is not None:
        obs["errs"] = [float(x) for x in errs]
    if tmid is not None:
        obs["tmid"] = float(tmid)
    if epochs is not None:
        obs["epochs"] = [int(x) for x in epochs]
    if planet_mass_mjup:
        obs["mIn"] = float(planet_mass_mjup)
    opt: Dict[str, Any] = {"ampFactor": float(amp_factor), "periodFactor": float(period_factor)}
    if max_period_transits:
        opt["maxPeriod"] = float(max_period_transits)
    import base64
    table = base64.b64encode(_site_bytes(site or site_location(), "nbody/ttv_table.eslt", 120)).decode("ascii")
    if inner:
        opt["inner"] = base64.b64encode(_site_bytes(site or site_location(), "nbody/ttv_table_inner.eslt", 120)).decode("ascii")
    if eccentric:
        opt["eccentric"] = base64.b64encode(_site_bytes(site or site_location(), "nbody/ttv_table_ecc.eslt", 120)).decode("ascii")
    r = core.invoke("ttvtable.ttvEstimate", table, obs, opt)
    return TtvEstimate(**r)
