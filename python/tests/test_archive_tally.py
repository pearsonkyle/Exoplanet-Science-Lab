"""The per-planet archive tally through Python: esl.archive_holdings reads archive/tally.json and calls the core's
archivetally.tallyTable, the same table as the Search page and the MCP tool archive_holdings."""
from pathlib import Path

import pytest

import esl

PUBLIC = Path(__file__).resolve().parents[2] / "public"
pytestmark = pytest.mark.skipif(not (PUBLIC / "archive" / "tally.json").exists(), reason="the archive tally is not in this checkout")


def test_gj436b_by_any_spelling():
    a = esl.archive_holdings("gj436b", site=str(PUBLIC))
    b = esl.archive_holdings(["GJ 436"], site=str(PUBLIC))   # by its host
    assert len(a) == 1 and a[0]["planet"] == "GJ 436 b" and a == b
    r = a[0]
    # the Analyze page's search counts 667 distinct exposures; the tally's floor sits just under it
    assert 600 <= r["rv_distinct"] <= 667 < r["rv_listed"] and r["rv_archives"] >= 5 and sum(r["rv"].values()) == r["rv_listed"]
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
