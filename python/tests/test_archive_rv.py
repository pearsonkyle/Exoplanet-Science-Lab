# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Archive radial velocities through Python: esl.find_radial_velocities on the bundles kept with the site (offline),
the same search as the web page and the MCP tool (src/core/rvarchive.js)."""
from pathlib import Path

import pytest

import esl

PUBLIC = Path(__file__).resolve().parents[2] / "public"
pytestmark = pytest.mark.skipif(not (PUBLIC / "rv" / "carmenes" / "index.json").exists(), reason="the radial-velocity bundles are not in this checkout")
BUNDLES = ["carmenes-dr1", "nea-literature"]   # no network: only the site's copies


def test_gj436_from_the_bundles_with_its_proper_motion_and_each_exposure_once(tmp_path):
    f = esl.find_radial_velocities("GJ 436 b", sources=BUNDLES, site=str(PUBLIC))
    assert f.name == "GJ 436" and f.pmra is not None and abs(f.pmra - 895) < 5
    ids = {s["id"]: s for s in f.sets}
    assert ids["carmenes-dr1:CARMENES VIS"]["unique"] == 97
    # Maness et al. 2007 republish the HIRES velocities of Butler et al. 2004 and 2006: those come out with none of their own
    assert ids["nea-literature:HIRES · Butler 2004"]["unique"] == 0 and ids["nea-literature:HIRES · Maness 2007"]["unique"] == 59
    picked = f.pick()
    assert [p.name for p in picked] == ["CARMENES VIS", "HIRES · Maness 2007"] and picked[0].source["bibcode"] == "2023A&A...670A.139R"
    text = f.to_csv(tmp_path / "gj436.csv")
    assert "# Credit: Based on data from the CARMENES data archive" in text
    back = esl.read_rv(tmp_path / "gj436.csv")
    assert sorted(len(b.time) for b in back) == [59, 97]
    assert f.credits() and all("CARMENES" in c for c in f.credits())


def test_a_fit_of_the_archive_velocities():
    cat = esl.lookup("GJ 436 b", use="rv")
    f = esl.find_radial_velocities(ra=cat.ra, dec=cat.dec, pmra=cat.pmra, pmdec=cat.pmdec, sources=BUNDLES, site=str(PUBLIC))
    s = cat.session
    s.data.radial_velocity = f.pick()
    s.kepler = True
    s.fit.use = esl.Use(lc=False, rv=True, timing=False)
    s.fit.free = []
    p = s.planets[0].parameters
    s.free("per", esl.Prior.normal(p.per, 1e-4)).free("tmid", esl.Prior.uniform(p.tmid - 0.05, p.tmid + 0.05)).free("mplanet", esl.Prior.uniform(0, 0.4))
    s.free("ecc", esl.Prior.uniform(0, 0.4)).free("omega", esl.Prior.uniform(270, 400))
    for k in (1, 2):
        s.free(f"jit@rv{k}", esl.Prior.uniform(0, 15))
    r = s.run(nlive=150).result
    assert r.converged
    # Trifonov et al. 2018 (A&A 609, A117; 638 velocities of HIRES, HARPS and CARMENES): K = 17.38 m/s, e = 0.152; a 2026
    # fit with ESPRESSO as well gives K = 17.3 +- 0.16 m/s. K does not depend on the stellar mass (the mass does: the
    # catalogue's stellar reference for an RV look-up is Torres et al. 2008, M* = 0.452)
    k, e = r.derived["K"], r["ecc"]
    assert abs(k.median - 17.38) < 3 * (0.5 * (k.plus + k.minus) + 0.16)
    assert abs(e.median - 0.152) < 3 * max(e.plus, e.minus)


def test_unknown_names_and_archives_are_refused():
    with pytest.raises(ValueError):
        esl.find_radial_velocities("Not A Planet 123", sources=BUNDLES, site=str(PUBLIC))
    with pytest.raises(esl.CoreError):
        esl.find_radial_velocities(ra=10.0, dec=10.0, sources=["nope"], site=str(PUBLIC))
