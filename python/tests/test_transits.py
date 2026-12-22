# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""The transit search through Python (esl.transit_search, esl.characterize_transit, esl.known_transits): the core's
searchapi, the same code as the MCP tools transit_search and transit_characterize. Synthetic light curves made here
with numpy (no network); the TESS download (esl.tess_light_curves) is exercised by python/examples/10_search_and_vet.py."""
from pathlib import Path

import numpy as np
import pytest

import esl

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "public"


def _light_curve(seed, dips, sigma=1e-3):
    """Two 27-day sectors at 2-min cadence with white noise and box dips [(period, t0, depth, duration_days)]."""
    rng = np.random.default_rng(seed)
    t = np.concatenate([np.arange(0, 27, 2 / 1440), np.arange(27.5, 54, 2 / 1440)])
    f = 1 + sigma * rng.standard_normal(t.size)
    for per, t0, depth, dur in dips:
        ph = (t - t0 + per / 2) % per - per / 2
        f[np.abs(ph) < dur / 2] -= depth
    return t + 2459000, f


def test_a_planet_is_found_and_passes_the_binary_tests():
    t, f = _light_curve(5, [(4.31, 1.9, 1500e-6, 0.11)])
    r = esl.transit_search(t, f, max_planets=2)
    assert len(r.found) == 1, r.table()
    s = r.found[0]
    assert abs(s.period / 4.31 - 1) < 1e-3 and s.verdict == "planet candidate" and not s.eclipsing_binary
    assert abs(s.depth_ppm / 1500 - 1) < 0.2 and s.snr > 20
    assert abs(s.odd_even["depth_sigma"]) < 3 and abs(s.odd_even["dt_sigma"]) < 3
    assert len(r.spectrum["periods"]) <= 1500 and len(r.folds) == 1 and "planet candidate" in r.table()
    v = esl.characterize_transit((t, f), period=4.31, t0=2459001.9)
    assert v.verdict == "planet candidate" and abs(v.period / 4.31 - 1) < 1e-4 and len(v.fold["transit"]["hours"]) > 20
    assert v.transits == len(v.per_transit) >= 10


def test_an_eclipsing_binary_at_half_its_period_fails_odd_even():
    # primary 3000 ppm and secondary 1800 ppm half a period apart: a search finds one signal at half the period
    t, f = _light_curve(8, [(5.6, 1.0, 3000e-6, 0.12), (5.6, 3.8, 1800e-6, 0.12)])
    r = esl.transit_search(t, f, max_planets=1, flat=True)
    s = r.found[0]
    assert abs(s.period / 2.8 - 1) < 1e-3 and s.verdict == "eclipsing binary?" and s.eclipsing_binary
    assert any("odd/even" in x for x in s.reasons)
    v = esl.characterize_transit(t, f, period=2.8, t0=2459001.0, flat=True)
    assert v.verdict == "eclipsing binary?" and abs(v.odd_even["depth_sigma"]) > 5


def test_known_signals_are_matched_and_refitted():
    t, f = _light_curve(9, [(4.31, 1.9, 1500e-6, 0.11), (9.12, 3.3, 2000e-6, 0.14)])
    r = esl.transit_search(t, f, known=[{"name": "X b", "period": 4.31, "t0": 2459001.9}, {"name": "X c", "period": 9.12, "t0": 2459003.3}])
    names = {s.known["name"] for s in r.found if s.known}
    assert names == {"X b", "X c"} and all(k["snr"] > 10 for k in r.known)


def test_bad_input():
    with pytest.raises(ValueError, match="same length"):
        esl.transit_search(np.arange(10.0), np.ones(9))
    t, f = _light_curve(5, [])
    with pytest.raises(ValueError, match="period and t0"):
        esl.characterize_transit(t, f)


@pytest.mark.skipif(not (PUBLIC / "catalog-table" / "toi.json").exists(), reason="the catalogue tables are not in this checkout")
def test_known_transits_of_a_toi_host():
    k = esl.known_transits("TOI-270", site=str(PUBLIC))
    names = {x["name"] for x in k.known}
    assert k.tic and k.rho and k.rho > 1 and {"TOI-270 b", "TOI-270 c", "TOI-270 d"} <= names
    assert all(x["period"] > 0 and x["t0"] > 2450000 for x in k.known)
    assert esl.known_transits(tic=k.tic, site=str(PUBLIC)).host == k.host


@pytest.mark.skipif(not (PUBLIC / "timing" / "index.json").exists(), reason="the timing copy is not in this checkout")
def test_transit_times_name_the_survey_product_and_period():
    # issue #38: the ESL TESS survey measured HD 31221 b as TOI-4597.01
    tt = esl.find_transit_times("HD 31221 b", site=str(PUBLIC))
    assert tt.tess_product == "TOI-4597.01" and abs(tt.period - 4.6663) < 1e-3
    assert esl.find_transit_times("WASP-12 b", site=str(PUBLIC)).tess_product == "WASP-12 b"


@pytest.mark.skipif(not (PUBLIC / "timing" / "index.json").exists(), reason="the timing copy is not in this checkout")
def test_a_planet_with_only_papers_epochs_says_so():
    # 16 Cyg B b: one paper's reference epoch and no individual transit time
    tt = esl.find_transit_times("16 Cyg B b", site=str(PUBLIC))
    with pytest.warns(UserWarning, match="papers=True"):
        t, _, _ = tt.pick()
    assert len(t) == 0 and len(tt.pick(papers=True)[0]) == 1
    # two papers' epochs of the same transit: no period from them, and the error says why
    t, e, _ = esl.find_transit_times("K2-170 c", site=str(PUBLIC)).pick(papers=True)
    with pytest.raises(Exception, match="one transit"):
        esl.fit_ephemeris(t, e, period=12.400047, t_ref=float(t.min()))


@pytest.mark.skipif(not (PUBLIC / "catalog-eu" / "planets.json").exists(), reason="the Encyclopaedia snapshot is not in this checkout")
def test_lookup_falls_back_to_the_encyclopaedia():
    # HD 31221 b is not in the NASA snapshot; Rp/R* = 1.32 R_Jup / 1.55 R_Sun = 0.087514 (exoplanet.eu values)
    s = esl.lookup("HD 31221 b", catalog=str(PUBLIC / "catalog"))
    assert s is not None and s.catalogue == "exoplanet.eu" and s.host == "HD 31221" and abs(s.ra - 73.704) < 1e-3
    assert abs(s.session.planets[0].parameters.rprs - 0.087514) < 2e-5
    assert esl.lookup("WASP-12 b", catalog=str(PUBLIC / "catalog")).catalogue == "nasa"
    assert esl.lookup("Nowhere-9 b", catalog=str(PUBLIC / "catalog")) is None


def test_the_networks_score_every_transit_and_the_aliases_leave_the_periodogram():
    t, f = _light_curve(5, [(4.31, 1.9, 1500e-6, 0.11)])
    plain, r = esl.transit_search(t, f, max_planets=2), esl.transit_search(t, f, max_planets=2, network=True)
    assert len(r.found) == 1 and abs(r.found[0].period - plain.found[0].period) < 1e-6 and r.found[0].verdict == plain.found[0].verdict
    assert plain.found[0].ml is None
    ml = r.found[0].ml
    assert ml["model"] and len(ml["transits"]) == r.found[0].transits and ml["median"] > 0.8 and all(0 <= q["score"] <= 1 for q in ml["transits"])
    sp = np.asarray(r.spectrum["snr"]), np.asarray(r.spectrum["snr_clean"])
    away = np.abs(np.asarray(r.spectrum["periods"]) / r.found[0].period - 1) > 0.02
    assert r.spectrum["clean_method"] == "residual" and len(r.spectrum["aliases"]) >= 3
    assert sp[0][away].max() > 15 and sp[1][away].max() < 7.1 and sp[1].max() == sp[0].max()
    assert any(q["is"] == "signal" for q in r.spectrum["peaks"]) and any(q["is"] == "alias" for q in r.spectrum["peaks"])
    # a third of the period: the event network sees a transit at about one epoch in three
    v = esl.characterize_transit((t, f), period=4.31 / 3, t0=2459001.9, network=True)
    frac = np.mean([q["score"] > 0.5 for q in v.ml["transits"]])
    assert 0.2 < frac < 0.5, frac


def test_a_classifier_is_trained_validated_saved_and_used_by_the_search(tmp_path):
    c = esl.train_classifier(steps=250, validate=2000)
    v = c.validation
    by = {b["label"]: b for b in v["bins"]}
    assert c.parameters == 21034 and c.examples == 250 * 64 and v["examples"] == 2000 and v["false_alarms"] <= 0.015
    assert by["2–3"]["recall"] < 0.4 and by["16–24"]["recall"] > 0.9 and by["16–24"]["lo"] <= by["16–24"]["recall"] <= by["16–24"]["hi"]
    assert "depth × √" in v["snr_note"] and c.validation_csv.splitlines()[3].startswith("snr_from,snr_to") and "SNR" in c.table()
    path = c.save(tmp_path / "mine.eslm")
    t, f = _light_curve(5, [(4.31, 1.9, 1500e-6, 0.11)])
    for net in (path, c):
        r = esl.transit_search(t, f, max_planets=1, network=net)
        assert len(r.found) == 1 and "trained" in r.found[0].ml["model"] and r.found[0].ml["median"] > 0.8
    with pytest.raises(ValueError):
        esl.train_classifier("kepler")
    with pytest.raises(Exception):
        esl.transit_search(t, f, network=str(tmp_path / "nothing.eslm"))
