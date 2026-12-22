# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for the survey's long-baseline timing (baselineAnalysis in src/core/survey.js): the mid-transit times of
WASP-12 b in test/fixtures/survey/wasp12_baseline_times.json fitted with numpy alone, a line and a parabola in the
epoch by weighted least squares (design matrix and normal equations written out here), the errors scaled by
sqrt(chi2/dof) of each fit, dP/dt = 2 c2 / P^2 and the BIC difference with the parabola's scale.

    .venv/bin/python -I test/make_baseline_reference.py     (numpy)
"""
import json
import os

import numpy as np

here = os.path.dirname(os.path.abspath(__file__))
fx = json.load(open(os.path.join(here, "fixtures", "survey", "wasp12_baseline_times.json")))
t = np.array([r["t"] for r in fx["times"]])
e = np.array([r["err"] for r in fx["times"]])
E = np.round((t - fx["ephemeris"]["t0"]) / fx["ephemeris"]["per"])
x = E - np.round(np.sum(E / e ** 2) / np.sum(1 / e ** 2))
y = t - t[0]


def fit(order):
    A = np.vander(x, order + 1, increasing=True) / e[:, None]
    cov = np.linalg.inv(A.T @ A)
    c = cov @ (A.T @ (y / e))
    chi2 = float(np.sum(((y - np.vander(x, order + 1, increasing=True) @ c) / e) ** 2))
    return c, cov, chi2, len(t) - order - 1


c1, v1, chi1, dof1 = fit(1)
c2, v2, chi2, dof2 = fit(2)
s2 = chi2 / dof2
per = c2[1]
dpdt = 2 * c2[2] / per
dpdt_err = 2 * np.sqrt(v2[2, 2] * s2) / per
ms = 365.25 * 86400e3
out = dict(n=len(t), linear=dict(per=float(c1[1]), per_err=float(np.sqrt(v1[1, 1] * chi1 / dof1)), chi2=chi1, dof=dof1),
           quadratic=dict(dPdt_ms_yr=float(dpdt * ms), err_ms_yr=float(dpdt_err * ms), chi2=chi2, dof=dof2, d_bic=float((chi2 - chi1) / s2 + np.log(len(t)))),
           published=dict(yee2020=dict(dPdt_ms_yr=-29.0, err=2.0, q_star=1.75e5, ref="Yee et al. 2020, ApJL 888, L5"), wong2022=dict(dPdt_ms_yr=-29.81, err=0.94, ref="Wong et al. 2022, AJ 163, 175")))
print(json.dumps(out, indent=1))
json.dump(out, open(os.path.join(here, "baseline_reference.json"), "w"), indent=1)
