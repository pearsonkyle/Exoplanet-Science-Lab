# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""SED fitting through Python: the same star as test/sed.test.mjs fits in JavaScript."""
from pathlib import Path

import pytest

import esl

PUBLIC = Path(__file__).resolve().parents[2] / "public"
pytestmark = pytest.mark.skipif(not (PUBLIC / "stellar" / "phoenix.esls").exists(), reason="the stellar spectra are not in this checkout")


def test_hd209458_against_interferometry():
    mags = {"Gaia BP": (7.793284, 0.002848), "Gaia G": (7.521246, 0.002776), "Gaia RP": (7.080288, 0.003844), "Tycho BT": (8.334, 0.017), "Tycho VT": (7.699, 0.012),
            "2MASS J": (6.591, 0.020), "2MASS H": (6.366, 0.038), "2MASS Ks": (6.308, 0.026), "WISE W3": (6.320, 0.016), "WISE W4": (6.265, 0.053)}
    r = esl.star_fit(mags, parallax=(20.7694, 0.0266), logg=(4.28, 0.1), feh=(0.0, 0.1), public=PUBLIC)
    p = r["parameters"]
    assert r["converged"] and len(r["bands"]) == 10
    assert abs(p["theta_mas"]["median"] / 0.2254 - 1) < 0.04          # Boyajian et al. 2015: 0.2254 +- 0.0072 mas
    assert abs(p["teff"]["median"] - 6092) < 120                      # 6092 +- 103 K
    assert 1.10 < p["rstar"]["median"] < 1.25 and p["lum"]["median"] > 1.5
    assert any(b["name"] == "Gaia G" and b["system"] == "Vega" for b in esl.star_bands())
    with pytest.raises(esl.CoreError):
        esl.star_fit({"Gaia G": (7.5, 0.01)}, public=PUBLIC)             # fewer than three magnitudes


DATA = Path(__file__).resolve().parents[2] / "test" / "data" / "xp"


def test_xp_from_the_archive_row_and_a_fit_with_the_spectrum():
    """The archive's continuous row becomes the sampled spectrum VizieR serves (exact covariance in the core); HD 209458
    fitted with its XP spectrum (saved from VizieR) as on the Star page. No network."""
    import csv
    import json
    row = next(csv.DictReader(open(DATA / "gaiaxpy_dr3_continuous.csv")))
    sampling = json.loads((PUBLIC / "stellar" / "xp_dr3_sampling.json").read_text())
    got = esl.core.invoke("xp.xpFromContinuous", sampling, row)
    vz = sorted([float(v) for v in l.split("\t")[4:7]] for l in open(DATA / f"vz_{row['source_id']}.tsv") if l.strip())
    assert max(abs(got["flux"][i] / v[1] - 1) for i, v in enumerate(vz)) < 5e-7
    assert max(abs(got["err"][i] / v[2] - 1) for i, v in enumerate(vz)) < 5e-7
    spec = esl.core.invoke("xp.parseXpTsv", (DATA / "bench_hd209458.tsv").read_text())[0]
    mags = {"Gaia BP": (7.793284, 0.002848), "Gaia G": (7.521246, 0.002776), "Gaia RP": (7.080288, 0.003844), "Tycho BT": (8.334, 0.017), "Tycho VT": (7.699, 0.012),
            "2MASS J": (6.591, 0.020), "2MASS H": (6.366, 0.038), "2MASS Ks": (6.308, 0.026), "WISE W3": (6.320, 0.016), "WISE W4": (6.265, 0.053)}
    r = esl.star_fit(mags, parallax=(20.7694, 0.0266), logg=(4.28, 0.1), feh=(0.0, 0.1), av_max=0, public=PUBLIC, xp={"spectrum": spec, "from": "VizieR I/355/xpsample"})
    p = r["parameters"]
    assert r["converged"] and r["xp"]["n"] == 246 and len(r["xp"]["model"]) == 343      # G = 7.5 < 8: 360 to 850 nm
    assert abs(p["theta_mas"]["median"] / 0.2254 - 1) < 0.03 and abs(p["teff"]["median"] - 6092) < 100
    assert 0.01 < p["xp_sys"]["median"] < 0.03                                        # the CALSPEC level, 1.8 %
