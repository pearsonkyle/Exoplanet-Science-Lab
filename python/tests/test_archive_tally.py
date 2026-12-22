# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""The per-planet archive tally through Python: esl.archive_holdings reads archive/tally.json and calls the core's
archivetally.tallyTable, the same table as the Search page and the MCP tool archive_holdings."""
from pathlib import Path

import numpy as np
import pytest

import esl

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "public"
pytestmark = pytest.mark.skipif(not (PUBLIC / "archive" / "tally.json").exists(), reason="the archive tally is not in this checkout")


def test_gj436b_by_any_spelling():
    a = esl.archive_holdings("gj436b", site=str(PUBLIC))
    b = esl.archive_holdings(["GJ 436"], site=str(PUBLIC))   # by its host
    assert len(a) == 1 and a[0]["planet"] == "GJ 436 b" and a == b
    r = a[0]
    # the Analyze page's search counts 808 distinct exposures (2026-12-07, with DACE and Gaia DR4); the tally's floor sits under it
    assert 600 <= r["rv_distinct"] <= 808 < r["rv_listed"] and r["rv_archives"] >= 5 and sum(r["rv"].values()) == r["rv_listed"]
    assert r["spectra"] >= 5 and r["transmission"] + r["emission"] <= r["spectra"]


def test_filters_sorting_and_bad_input():
    rows = esl.archive_holdings(min_rv=100, min_spectra=10, site=str(PUBLIC))
    assert len(rows) >= 10 and all(x["rv_distinct"] >= 100 and x["spectra"] >= 10 for x in rows)
    assert [x["rv_distinct"] for x in rows] == sorted((x["rv_distinct"] for x in rows), reverse=True)
    assert len(esl.archive_holdings(min_rv=100, limit=3, site=str(PUBLIC))) == 3
    with pytest.raises(ValueError, match="none of"):
        esl.archive_holdings("Not A Planet 9", site=str(PUBLIC))
    with pytest.raises(ValueError, match="whole number"):
        esl.archive_holdings(min_rv=-1, site=str(PUBLIC))


TIMING = PUBLIC / "timing" / "index.json"


@pytest.mark.skipif(not TIMING.exists(), reason="the published mid-transit times are not built in this checkout")
def test_published_transit_times_each_transit_once(tmp_path):
    tt = esl.find_transit_times("wasp12b", site=str(PUBLIC))
    assert tt.planet == "WASP-12 b"
    t, err, labels = tt.pick()
    assert len(t) >= 180 and np.all(np.diff(t) > 0) and np.all(err > 0) and not any(s.startswith("nea-ps") for s in labels)
    assert len(tt.pick(papers=True)[0]) > len(t) and len(tt.pick(whole=True)[0]) > len(t)
    text = tt.to_csv(tmp_path / "w12.csv")
    assert "# bjd_tdb,err_days,source" in text and "Ivshina" in text
    rows = esl.archive_holdings("WASP-12 b", site=str(PUBLIC))
    # the transits the timing copy counts for it (189 from the catalogues; 228 with our own TESS times, esl-tess)
    import json
    entry = next(p for p in json.loads(TIMING.read_text())["planets"] if p[0] == "WASP-12 b")
    assert rows[0]["transit_times"] == sum(entry[6][:3]) >= 189 and rows[0]["transit_times_by"]["ivshina2022"] > 100
    assert rows[0]["transit_times"] == rows[0]["transit_times_tess"] + rows[0]["transit_times_kepler"] + rows[0]["transit_times_literature"]
    assert all(r["transit_times"] >= 300 for r in esl.archive_holdings(min_times=300, limit=5, site=str(PUBLIC)))
    with pytest.raises(ValueError, match="no published mid-transit times"):
        esl.find_transit_times("Not A Planet 9", site=str(PUBLIC))


def test_tess_product_from_the_data_repository_layout(tmp_path):
    """esl.tess_product reads a packed product (tools/tess/pack_products.mjs) and checks its SHA-256; the windows read
    back as a light curve; a planet the survey has not measured is None."""
    import json
    import subprocess
    out = tmp_path / "out"
    out.mkdir()
    win = lambda k, tc: {"epoch": k, "sector": 20, "t": [tc - 0.1 + i * 0.004 for i in range(50)],
                         "f": [0.99 if abs(-0.1 + i * 0.004) < 0.04 else 1.0 for i in range(50)], "e": [0.001] * 50}
    (out / "Test-1_b.json").write_text(json.dumps({
        "format": "esl-tess-times", "version": "esl-tess 0.1", "built": "2026-12-07", "planet": "Test-1 b", "host": "Test-1",
        "method": "synthetic", "shape": {"rprs": 0.1}, "files": [{"sector": 20, "author": "SPOC", "cadence": 120, "name": "x.fits"}],
        "times": [{"epoch": 0, "bjd_tdb": 2458850.0, "err": 5e-4, "bad": []}, {"epoch": 1, "bjd_tdb": 2458852.0, "err": 5e-4, "bad": ["low signal"]}],
        "windows": [win(0, 1850.0), win(1, 1852.0)]}))
    subprocess.run(["node", str(ROOT / "tools/tess/pack_products.mjs"), "--src", str(tmp_path)], check=True, capture_output=True)
    p = esl.tess_product("test1b", bases=[str(tmp_path / "products") + "/"])
    t, f, e = p.light_curve()
    assert p.planet == "Test-1 b" and len(t) == 50 and abs(t[0] - (2457000 + 1849.9)) < 1e-9
    tt, err = p.good_times()
    assert list(tt) == [2458850.0]
    lc = esl.read_light_curve(p.to_csv())
    assert len(lc.time) == 50
    assert esl.tess_product("Other-9 b", bases=[str(tmp_path / "products") + "/"]) is None
    bad = tmp_path / "products" / "Test-1_b.json.gz"
    b = bytearray(bad.read_bytes())
    b[-9] ^= 0xFF
    bad.write_bytes(bytes(b))
    with pytest.raises(RuntimeError, match="checksum"):
        esl.tess_product("Test-1 b", bases=[str(tmp_path / "products") + "/"])


def test_survey_system_from_the_site_copy(tmp_path):
    """esl.survey_system reads the site's survey/ (looked at by hand) and then a data-repository copy (unreviewed), by
    host, planet or TIC, through the core's surveyapi.surveySummary: the same numbers as the page and the MCP tool."""
    import json
    if not (PUBLIC / "survey" / "index.json").exists():
        pytest.skip("no survey in this checkout")
    s = esl.survey_system("wasp148b", sites=[str(PUBLIC)], bases=[])
    p = s.planet("WASP-148 b")
    assert s.host == "WASP-148" and not s.unreviewed and p["fit"]["all_transits"]["rprs"]["value"] > 0.05 and p["ephemeris"]["per"] > 8.8
    assert all(x["open"]["page"] == "photometry" for x in s.followup["prominent"]) and "WASP-148 b" in s.facts
    repo = tmp_path / "repo"
    (repo / "systems").mkdir(parents=True)
    sys7 = json.loads((PUBLIC / "survey" / "systems" / "115524421.json").read_text())
    sys7.update(host="Other", tic=7)
    (repo / "index.json").write_text(json.dumps({"systems": [{"tic": 7, "host": "Other", "planets": ["Other b"]}]}))
    (repo / "systems" / "7.json").write_text(json.dumps(sys7))
    o = esl.survey_system("TIC 7", sites=[str(PUBLIC)], bases=[str(repo) + "/"])
    assert o.host == "Other" and o.unreviewed
    assert esl.survey_system("Not A Star 123", sites=[str(PUBLIC)], bases=[str(repo) + "/"]) is None
