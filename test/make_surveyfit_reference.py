# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for the survey's global fit (src/core/surveyfit.js): a simulated TESS product made with batman
(Kreidberg 2015), an independent transit model, and the parameters and uncertainties scipy's least squares gives for
it (same priors as Gaussian residuals, each window's baseline solved linearly, covariance from the Jacobian).
a/R* is not fitted there either: it follows from Kepler's law with M* and R*, written out here with the IAU nominal
constants. test/surveyfit.test.mjs fits the same windows and compares.

    .venv-validation/bin/python test/make_surveyfit_reference.py     (batman, numpy, scipy)
"""
import json
import os

import batman
import numpy as np
from scipy.optimize import least_squares

GM_SUN, R_SUN, DAY = 1.3271244e20, 6.957e8, 86400.0
TRUE = dict(rprs=0.105, inc=86.3, per=3.2134, t0=2459000.4321, u1=0.40, u2=0.25, mstar=1.00, rstar=1.00)
PRIOR = dict(u=[0.38, 0.27], u_sigma=0.1, mstar=[1.02, 0.05], rstar=[0.99, 0.03])
NOISE, CADENCE = 900e-6, 120.0 / 86400.0


def ars(per, m, r):
    return (GM_SUN * m * (per * DAY) ** 2 / (4 * np.pi ** 2)) ** (1 / 3) / (r * R_SUN)


def model(t, rprs, inc, per, t0, u1, u2, m, r):
    p = batman.TransitParams()
    p.t0, p.per, p.rp, p.a, p.inc, p.ecc, p.w, p.u, p.limb_dark = t0, per, rprs, ars(per, m, r), inc, 0.0, 90.0, [u1, u2], "quadratic"
    return batman.TransitModel(p, t).light_curve(p)


def main():
    rs = np.random.RandomState(20261208)
    a = ars(TRUE["per"], TRUE["mstar"], TRUE["rstar"])
    b = a * np.cos(np.radians(TRUE["inc"]))
    t14 = TRUE["per"] / np.pi * np.arcsin(np.sqrt((1 + TRUE["rprs"]) ** 2 - b ** 2) / a / np.sin(np.radians(TRUE["inc"])))
    epochs = [-112, -110, -109, -106, -105, -3, -2, 0, 1, 4, 5, 110, 111, 113, 116]
    wins = []
    for e in epochs:
        tc = TRUE["t0"] + e * TRUE["per"]
        t = np.arange(tc - 3 * t14 + rs.uniform(0, CADENCE), tc + 3 * t14, CADENCE)
        x = (t - 0.5 * (t[0] + t[-1])) / (0.5 * (t[-1] - t[0]))
        f = model(t, **{k: TRUE[k] for k in ("rprs", "inc", "per", "t0", "u1", "u2")}, m=TRUE["mstar"], r=TRUE["rstar"]) * (1 + rs.normal(0, 3e-4) + rs.normal(0, 3e-4) * x) + rs.normal(0, NOISE, t.size)
        wins.append(dict(epoch=e, t=t, x=x, f=f, e=np.full(t.size, NOISE)))

    names = ["rprs", "inc", "per", "t0", "u1", "u2", "mstar", "rstar"]
    scale = np.array([1e-2, 1.0, 1e-5, 1e-3, 0.1, 0.1, 0.05, 0.03])
    x0 = np.array([0.1, 87.0, TRUE["per"], TRUE["t0"], PRIOR["u"][0], PRIOR["u"][1], PRIOR["mstar"][0], PRIOR["rstar"][0]])

    def resid(z):
        th = x0 + z * scale
        out = []
        for w in wins:
            m = model(w["t"], *th)
            A = np.vstack([m, m * w["x"]]).T            # a level and a slope of each window, solved linearly
            c, *_ = np.linalg.lstsq(A, w["f"], rcond=None)
            out.append((w["f"] - A @ c) / w["e"])
        out.append(np.array([(th[4] - PRIOR["u"][0]) / PRIOR["u_sigma"], (th[5] - PRIOR["u"][1]) / PRIOR["u_sigma"],
                             (th[6] - PRIOR["mstar"][0]) / PRIOR["mstar"][1], (th[7] - PRIOR["rstar"][0]) / PRIOR["rstar"][1]]))
        return np.concatenate(out)

    sol = least_squares(resid, np.zeros(8), x_scale=1.0, diff_step=1e-4, xtol=1e-12, ftol=1e-12)
    J = sol.jac
    cov = np.linalg.inv(J.T @ J)
    est = x0 + sol.x * scale
    sig = np.sqrt(np.diag(cov)) * scale
    n = sum(w["t"].size for w in wins)
    for k, v, s, tr in zip(names, est, sig, [TRUE[k] for k in names]):
        print(f"{k:6s} {v:.7f} ± {s:.2g}   (true {tr})")
    print("chi2", float(np.sum(sol.fun[:n] ** 2)), "points", n, "a/R*", ars(est[2], est[6], est[7]))
    here = os.path.dirname(os.path.abspath(__file__))
    product = dict(planet="Simulated b", host="Simulated", ephemeris=dict(per=TRUE["per"] + 2e-5, tmid=TRUE["t0"] - 0.002), ld_prior=dict(law="quadratic", u=PRIOR["u"], sigma=PRIOR["u_sigma"]),
                   shape=dict(rprs=0.1, inc=87.0, ecc=0, omega=90),
                   times=[dict(epoch=w["epoch"], sector=1 + (w["epoch"] > -50) + (w["epoch"] > 50), bad=[], chi2r=1.0, beta=1.0, exptime_s=120) for w in wins],
                   windows=[dict(epoch=w["epoch"], sector=1 + (w["epoch"] > -50) + (w["epoch"] > 50), t=np.round(w["t"] - 2457000, 7).tolist(), f=np.round(w["f"], 7).tolist(), e=np.round(w["e"], 7).tolist()) for w in wins])
    with open(os.path.join(here, "fixtures", "survey", "global_simulated.json"), "w") as fh:
        json.dump(product, fh)
    with open(os.path.join(here, "surveyfit_reference.json"), "w") as fh:
        json.dump(dict(batman=batman.__version__, true=TRUE, prior=PRIOR, names=names, estimate=est.tolist(), sigma=sig.tolist(), chi2=float(np.sum(sol.fun[:n] ** 2)), points=n,
                       ars=float(ars(est[2], est[6], est[7])), ars_true=float(a), t14_true_h=float(24 * t14)), fh, indent=1)


if __name__ == "__main__":
    main()
