# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for src/core/survey.js: weighted straight line and parabola through mid-transit times with numpy's
least squares (covariance from the normal equations), chi-square tail probabilities from scipy, on a synthetic series
and on the kept times of two fixtures (test/fixtures/survey/).

    .venv/bin/python test/make_survey_reference.py     (numpy, scipy)
"""
import json
import os

import numpy as np
from scipy import stats

here = os.path.dirname(os.path.abspath(__file__))


def line(E, T, S, order):
    """Weighted polynomial of the given order in E: coefficients, their errors, chi2."""
    A = np.vander(E, order + 1, increasing=True) / S[:, None]
    b = T / S
    coef, *_ = np.linalg.lstsq(A, b, rcond=None)
    cov = np.linalg.inv(A.T @ A)
    chi2 = float(np.sum((b - A @ coef) ** 2))
    return coef, np.sqrt(np.diag(cov)), chi2


def case(name, E, T, S):
    E = np.asarray(E, float); T = np.asarray(T, float); S = np.asarray(S, float)
    w = 1 / S ** 2
    e0 = int(round(float(np.sum(w * E) / np.sum(w))))
    Tc = T - T[0]                                  # numpy on small numbers; T[0] is added back
    c1, s1, x1 = line(E - e0, Tc, S, 1)
    c2, s2, x2 = line(E - e0, Tc, S, 2)
    n = len(E)
    return {"name": name, "epoch": E.tolist(), "t": T.tolist(), "err": S.tolist(), "epoch0": e0,
            "t0": float(c1[0] + T[0]), "per": float(c1[1]), "t0_err": float(s1[0]), "per_err": float(s1[1]), "chi2": x1, "dof": n - 2,
            "p_chi2": float(stats.chi2.sf(x1, n - 2)), "rms_min": float(np.sqrt(np.mean((Tc - c1[0] - c1[1] * (E - e0)) ** 2)) * 1440),
            # P(E) = c1 + 2 c2 E, so dP/dt = 2 c2 / P (days per day)
            "dPdt": float(2 * c2[2] / c2[1]), "dPdt_err": float(2 * s2[2] / c2[1]), "d_bic": float((x2 + 3 * np.log(n)) - (x1 + 2 * np.log(n)))}


def kept(path):
    j = json.load(open(path))
    r = sorted((t for t in j["times"] if not t.get("bad")), key=lambda t: t["epoch"])
    return [t["epoch"] for t in r], [t["bjd_tdb"] for t in r], [t["err"] for t in r]


rs = np.random.RandomState(20261208)
E = np.sort(rs.choice(np.arange(-300, 300), 60, replace=False))
S = rs.uniform(0.0004, 0.002, 60)
T = 2459000.123 + 3.2130578 * E + 0.5 * 3.2130578 * (-4e-9) * E ** 2 + rs.normal(0, 1, 60) * S   # a decaying orbit
out = {"numpy": np.__version__, "scipy": __import__("scipy").__version__,
       "tail": [{"x": x, "k": k, "p": float(stats.chi2.sf(x, k))} for x, k in [(3.841458820694124, 1), (10, 5), (30, 10), (100, 60), (250, 119), (0.5, 3), (1200, 30), (58, 58)]],
       "cases": [case("synthetic decay", E, T, S)] + [case(n, *kept(os.path.join(here, "fixtures", "survey", n + ".json"))) for n in ("WASP-12_b", "TOI-270_c")]}
with open(os.path.join(here, "survey_reference.json"), "w") as fh:
    json.dump(out, fh)
for c in out["cases"]:
    print(c["name"], "P", c["per"], "+-", c["per_err"], "chi2", round(c["chi2"], 2), "p", c["p_chi2"], "dP/dt", c["dPdt"], "+-", c["dPdt_err"], "dBIC", round(c["d_bic"], 2))
