# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""The follow-up analyses through Python (esl.residual_search, esl.system_dynamics): the core's residualSearch
(src/core/searchapi.js) and systemDynamics (src/core/followup.js), the same code as the MCP tools
transit_residual_search and system_dynamics and the survey's tools. Synthetic light curves made here with numpy; no
network. The core's own references are in test/followup.test.mjs."""
import numpy as np
import pytest

import esl

KNOWN = dict(per=3.7, t0=1.3, depth=8000e-6, dur=0.11)       # a deep planet whose transits come up to 150 min early or late
WEAK = dict(per=5.93, t0=2.1, depth=700e-6, dur=0.125)       # the planet to be found in what is left
SIGMA = 1e-3


def _shifted(e):
    return KNOWN["t0"] + e * KNOWN["per"] + (150 / 1440) * np.sin(1.1 * e + 0.6)


def _light_curve(seed=3):
    """Two 27-day sectors at 2-min cadence, white noise; the known planet's box transits at their shifted times, the
    weak planet's on a linear ephemeris. Returns times (BJD), flux and the known planet's mid-transit times."""
    rng = np.random.default_rng(seed)
    t = np.concatenate([np.arange(0, 27, 2 / 1440), np.arange(27.5, 54, 2 / 1440)])
    f = 1 + SIGMA * rng.standard_normal(t.size)
    tcs = np.array([_shifted(e) for e in range(0, 15)])
    for tc in tcs:
        f[np.abs(t - tc) < KNOWN["dur"] / 2] -= KNOWN["depth"]
    ph = (t - WEAK["t0"] + WEAK["per"] / 2) % WEAK["per"] - WEAK["per"] / 2
    f[np.abs(ph) < WEAK["dur"] / 2] -= WEAK["depth"]
    return t + 2459000, f, tcs + 2459000


def _known(times=None):
    k = {"name": "Known b", "period": KNOWN["per"], "t0": 2459000 + KNOWN["t0"], "duration_hours": KNOWN["dur"] * 24}
    if times is not None:
        k["times"] = times
    return [k]


def test_residual_search_finds_the_weaker_planet_once_the_known_one_is_out_at_its_measured_times():
    t, f, tcs = _light_curve()
    r = esl.residual_search((t, f), _known(tcs), pmin=1, pmax=12)
    m = r.masked[0]
    assert m["name"] == "Known b" and m["measured_times"] == 15 and abs(m["largest_departure_min"] - 150) < 5 and m["points"] > 1000
    top = r.peaks[0]
    assert abs(top["per"] / WEAK["per"] - 1) < 1e-3, r.table()
    # white-noise expectation from the injected numbers: depth / sigma * sqrt(points in transit); the trend takes some depth
    n_in = int(np.sum(np.abs((t - 2459000 - WEAK["t0"] + WEAK["per"] / 2) % WEAK["per"] - WEAK["per"] / 2) < WEAK["dur"] / 2))
    expect = WEAK["depth"] / SIGMA * np.sqrt(n_in)
    assert 0.5 * expect < top["snr"] < 1.1 * expect, (top["snr"], expect)
    assert top["snr"] >= 7.1 and top["sde"] >= 7 and r.above_threshold()[0] is top
    assert {"per", "t0", "dur", "depth", "err", "snr", "sde", "transits", "seasons", "near_ratio", "per_transit"} <= set(top)
    assert len(r.spectrum["periods"]) == len(r.spectrum["snr"]) == len(r.spectrum["sde"]) <= 1500
    assert r.pmin == 1 and r.pmax == 12 and r.points > 30000 and abs(r.white / SIGMA - 1) < 0.1
    assert all(l["per"] <= 12 and 0 < l["depth_7_1"] < 1e-3 for l in r.limits) and len(r.limits) >= 5
    assert "taken out" in r.table() and f"P {top['per']:.5f} d" in r.table()
    # subtracted at the measured times, the steps, the flag and the networks' reading
    assert m["removed"] == "subtracted" and abs(m["rms_in"] / m["rms_out"] - 1) < 0.1
    assert [it["step"] for it in r.iterations] == [0, 1, 2]
    assert top["flag"] == "threshold" and top["ml"]["alias"]["true_period"] == "P" and 1 < r.floor_snr < 7.1
    assert all(p["snr"] >= 4 for p in r.candidates()) and r.threshold["flag_snr"] == 4


def test_residual_search_with_the_known_transits_cut_out_at_the_linear_ephemeris_leaves_the_planet_behind():
    t, f, tcs = _light_curve()
    r = esl.residual_search((t, f), _known(), pmin=1, pmax=12, peaks=4, remove="mask", network=False, iterations=0)
    assert r.masked[0]["measured_times"] == 0 and r.masked[0]["largest_departure_min"] == 0 and r.masked[0]["removed"] == "masked"
    assert abs(r.peaks[0]["per"] / WEAK["per"] - 1) > 1e-3 and r.peaks[0]["snr"] > 20, r.table()
    # half of the times: the transits without one get a window wider by the largest measured departure
    some = esl.residual_search((t, f), _known(tcs[::2]), pmin=1, pmax=12, peaks=4, remove="mask", network=False, iterations=0)
    full = esl.residual_search((t, f), _known(tcs), pmin=1, pmax=12, peaks=4, remove="mask", network=False, iterations=0)
    assert some.masked[0]["measured_times"] == 8 and some.masked[0]["points"] > full.masked[0]["points"]
    # subtracting instead: the transits without a measured time are timed here, and the weaker planet leads again
    sub = esl.residual_search((t, f), _known(tcs[::2]), pmin=1, pmax=12, peaks=4, network=False, iterations=0)
    assert sub.masked[0]["removed"] == "subtracted" and sub.masked[0]["fitted_times"] >= 5 and abs(sub.peaks[0]["per"] / WEAK["per"] - 1) < 1e-3, sub.table()


def test_residual_search_calls_nothing_below_the_threshold_a_candidate():
    rng = np.random.default_rng(8)
    t = np.arange(0, 27, 10 / 1440) + 2459000
    r = esl.residual_search((t, 1 + 5e-4 * rng.standard_normal(t.size)), [], pmin=1, pmax=8, flat=True, limit_periods=[2, 4], network=False)
    assert r.masked == [] and r.above_threshold() == [] and len(r.peaks) > 0
    assert "a reason to look" in r.table() and "detection" not in r.table()
    assert [l["per"] for l in r.limits] == [2, 4]
    # 7.1 sigma / sqrt(points in transit) at 2 d: the central duration of a 2-d orbit about a solar-density star is 2.3 h
    want = 7.1 * 5e-4 / np.sqrt(t.size * (2.3 / 24) / 2)
    assert abs(r.limits[0]["depth_7_1"] / want - 1) < 0.3, (r.limits[0], want)
    with pytest.raises(ValueError):
        esl.residual_search((t, np.ones(t.size)), [{"name": "x"}])


STAR = {"mstar": 1.0, "rstar": 1.0}
PAIR = [{"name": "S b", "per": 10, "tmid": 2459001, "ecc": 0.02, "omega": 90, "inc": 90, "mplanet": 0.1, "transiting": True},
        {"name": "S c", "per": 20.4, "tmid": 2459004, "ecc": 0.03, "omega": 40, "inc": 90, "mplanet": 0.3, "transiting": False}]


def test_system_dynamics_compares_simulated_and_measured_timing_variations():
    # "measured": the system's own simulated transit times (the core's N-body), so the two amplitudes must agree
    sim = esl.core.invoke("nbody.nbody", {**STAR, "planets": [{k: p[k] for k in ("per", "tmid", "ecc", "omega", "inc", "mplanet")} for p in PAIR]}, {"tEnd": 2459001 + 610, "transits": True})
    tr = sim["transits"][0]
    times = np.array([tr["t"][str(i)] if isinstance(tr["t"], dict) else tr["t"][i] for i in range(tr["n"])])
    d = esl.system_dynamics(STAR, PAIR, timing={"S b": [(x, 0.0005) for x in times]})
    assert len(d.ttv) == 1 and d.ttv[0]["planet"] == "S b" and d.ttv[0]["status"] == "ok"
    s, m = d.ttv[0]["simulated"], d.ttv[0]["measured"]
    # the amplitude from the times, here: half the peak-to-peak about a straight line
    e = np.arange(times.size)
    oc = (times - np.polyval(np.polyfit(e, times, 1), e)) * 1440
    amp = 0.5 * (oc.max() - oc.min())
    assert m["n"] == times.size and abs(m["half_amplitude_min"] - amp) < 0.05 * amp
    assert abs(s["half_amplitude_min"] / amp - 1) < 0.05 and amp > 60, (s, amp)
    assert d.stability["known"]["stable"] is not False and d.stability["candidates"] == []
    assert "S b" in d.table() and d.timing["S b"]["status"] == "ok"


def test_system_dynamics_tells_where_a_planet_could_not_stay():
    giant = [{"name": "G b", "per": 20, "tmid": 2459000, "mplanet": 1.0, "transiting": True}]
    d = esl.system_dynamics(STAR, giant, candidates=[{"per": 21, "t0": 2459000.5, "depth": 4e-4, "snr": 5}, {"per": 4, "t0": 2459001, "depth": 4e-4}, {"per": 4, "mass_earth": 3}])
    a, b, c = d.stability["candidates"]
    assert a["stable"] is False and a["min_delta_hill"] < 3.46
    assert b["stable"] is not False and b["min_delta_hill"] > 10 and b["snr"] is None
    r_earth = np.sqrt(4e-4) * 109.2
    m_earth = 2.7 * r_earth ** 1.3
    assert abs(b["radius_earth"] - r_earth) < 0.01 and abs(b["mass_earth_assumed"] - m_earth) < 0.06
    # K = 28.4329 m/s (m / MJ) (M / Msun)^(-2/3) (P / yr)^(-1/3)
    assert abs(b["k_ms"] - 28.4329 * (m_earth / 317.83) * (4 / 365.25) ** (-1 / 3)) < 0.006
    assert c["radius_earth"] is None and c["mass_earth_assumed"] == 3
    assert d.ttv == [] and "unstable" in d.table()
    # textbook velocity amplitudes: Jupiter 12.5 m/s, the Earth 0.0894 m/s
    assert abs(esl.core.invoke("followup.rvSemiAmplitude", 1, 1, 4332.59) / 12.5 - 1) < 0.01
    assert abs(esl.core.invoke("followup.rvSemiAmplitude", 1 / 317.83, 1, 365.25) / 0.0894 - 1) < 0.01
    with pytest.raises(ValueError):
        esl.system_dynamics(STAR, giant, timing={"G z": [(1, 0.1)]})
