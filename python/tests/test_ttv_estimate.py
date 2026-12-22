# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""esl.ttv_companion_estimate: transit times -> the companions that could cause them (the look-up table of
``public/nbody/ttv_table.json``). The reference is the core's own N-body integration of a known companion."""
import numpy as np
import pytest

import esl
from esl.functions import core

MJ = 1047.5655


def _times(ms=0.8, per=5.2, ratio=1.53, q_out=3e-5, n=150):
    sim = core.invoke("nbody.nbody", {"mstar": ms, "rstar": 0.8, "planets": [
        {"per": per, "tmid": 2459000.0, "ecc": 0, "omega": 90, "inc": 90, "mplanet": 3e-5 * ms * MJ},
        {"per": per * ratio, "tmid": 2459000.0 + 0.25 * per * ratio, "ecc": 0, "omega": 90, "inc": 90, "mplanet": q_out * ms * MJ}]},
        {"tEnd": 2459000.0 + (n + 0.5) * per, "transits": True})
    tr = sim["transits"][0]
    return np.asarray(tr["t"], dtype=float)[: tr["n"]]


def test_eccentric_table():
    """The second table (the companion at e = 0 to 0.4): groups tagged with their eccentricity; the circular layer
    still holds a circular companion."""
    import os
    import pytest
    from esl.functions import site_location
    here = site_location()
    if not (isinstance(here, str) and os.path.exists(os.path.join(here, "nbody", "ttv_table_ecc.eslt"))):
        pytest.skip("nbody/ttv_table_ecc.eslt is not in this copy of the site")
    ms, per, ratio, q = 0.8, 5.2, 1.53, 3e-5
    t = _times(ms, per, ratio, q)[::2]
    e = esl.ttv_companion_estimate(t, np.full(t.size, 15 / 86400), per=per, mstar=ms, planet_mass_mjup=3e-5 * ms * MJ, eccentric=True)
    pe, m_true = e.prior_ecc, q * ms * MJ
    assert [b["ecc"] for b in pe["by_ecc"]] == [0, 0.1, 0.2, 0.3, 0.4]
    assert any(m["ecc"] > 0 for m in pe["modes"])
    assert any(m["ecc"] == 0 and m["ratio"][0] - 1e-9 <= ratio <= m["ratio"][1] + 1e-9 and m["mass_mjup"][0] <= m_true <= m["mass_mjup"][1] for m in pe["modes"])


def test_inner_table():
    """A companion inside the orbit (inner=True): the transiting planet is the outer one of the simulated pair, the
    companion at a period ratio of 0.52 is inside a group of prior_inner; without inner=True there is no such field."""
    import os
    from esl.functions import site_location
    here = site_location()
    if not (isinstance(here, str) and os.path.exists(os.path.join(here, "nbody", "ttv_table_inner.eslt"))):
        pytest.skip("nbody/ttv_table_inner.eslt is not in this copy of the site")
    ms, per, ratio, q = 0.8, 9.0, 0.52, 4e-5
    sim = core.invoke("nbody.nbody", {"mstar": ms, "rstar": 0.8, "planets": [
        {"per": per, "tmid": 2459000.0, "ecc": 0, "omega": 90, "inc": 90, "mplanet": 3e-5 * ms * MJ},
        {"per": per * ratio, "tmid": 2459000.0 + 0.25 * per * ratio, "ecc": 0, "omega": 90, "inc": 90, "mplanet": q * ms * MJ}]},
        {"tEnd": 2459000.0 + 150.5 * per, "transits": True})
    tr = sim["transits"][0]
    t = np.asarray(tr["t"], dtype=float)[: tr["n"]][::2]
    e = esl.ttv_companion_estimate(t, np.full(t.size, 15 / 86400), per=per, mstar=ms, planet_mass_mjup=3e-5 * ms * MJ, inner=True)
    pi, m_true = e.prior_inner, q * ms * MJ
    assert pi["inner"] is True and pi["modes"] and all(m["inner"] and m["ratio"][1] < 1 for m in pi["modes"])
    assert e.grid_inner["ratio"][0] < 0.25 and e.grid_inner["ratio"][1] > 0.8
    assert any(m["ratio"][0] - 0.01 <= ratio <= m["ratio"][1] + 0.01 and m["mass_mjup"][0] <= m_true <= m["mass_mjup"][1] for m in pi["modes"])
    assert esl.ttv_companion_estimate(t, np.full(t.size, 15 / 86400), per=per, mstar=ms).prior_inner is None


def test_companion_recovered():
    ms, per, ratio, q = 0.8, 5.2, 1.53, 3e-5
    t = _times(ms, per, ratio, q)[::2]
    e = esl.ttv_companion_estimate(t, np.full(t.size, 15 / 86400), per=per, mstar=ms, planet_mass_mjup=3e-5 * ms * MJ)
    assert e.n == t.size and len(e.terms) == 2 and e.beyond_errors is True
    assert abs(e.ephemeris["per"] / per - 1) < 1e-3
    m_true = q * ms * MJ
    assert any(m["ratio"][0] - 1e-9 <= ratio <= m["ratio"][1] + 1e-9 and m["mass_mjup"][0] <= m_true <= m["mass_mjup"][1] for m in e.prior["modes"])
    assert e.prior["mass_mjup"][0] <= m_true <= e.prior["mass_mjup"][1]
    # the fitted terms reproduce the O − C
    assert np.std(np.asarray(e.oc_min) - e.model(e.epochs)) < 0.5 * np.std(e.oc_min)
    assert "companion" in e.table()


def test_refusals():
    with pytest.raises(Exception):
        esl.ttv_companion_estimate([1.0, 2.0, 3.0], per=1.0, mstar=1.0)
