# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for the survey's fit of a whole system (systemFit of src/core/surveyfit.js): two planets of one star,
simulated with batman (Kreidberg 2015), each planet's windows holding its own transit only (as the timing products
hold them, the other planets divided out), and the parameters and uncertainties scipy's least squares gives when both
are fitted with one star: one M* and R* under their priors (each planet's a/R* from Kepler's law, IAU nominal
constants), one pair of limb-darkening coefficients, each window's level and slope solved linearly.
test/surveyfit.test.mjs fits the same windows with systemFit and compares.

    .venv-validation/bin/python test/make_systemfit_reference.py     (batman, numpy, scipy)
"""
import json
import os

import batman
import numpy as np
from scipy.optimize import least_squares

GM_SUN, R_SUN, DAY = 1.3271244e20, 6.957e8, 86400.0
STAR = dict(u1=0.40, u2=0.25, mstar=0.90, rstar=0.85)
PLANETS = [dict(name="Simulated b", rprs=0.060, inc=87.6, per=2.6311, t0=2459000.2210, epochs=[-60, -59, -57, -56, -2, -1, 0, 2, 3, 55, 56, 58]),
           dict(name="Simulated c", rprs=0.032, inc=88.6, per=7.0473, t0=2459003.5170, epochs=[-22, -21, -20, 0, 1, 2, 20, 21, 22])]
PRIOR = dict(u=[0.38, 0.27], u_sigma=0.1, mstar=[0.92, 0.05], rstar=[0.84, 0.03])
NOISE, CADENCE = 700e-6, 120.0 / 86400.0


def ars(per, m, r):
    return (GM_SUN * m * (per * DAY) ** 2 / (4 * np.pi ** 2)) ** (1 / 3) / (r * R_SUN)


def model(t, rprs, inc, per, t0, u1, u2, m, r):
    p = batman.TransitParams()
    # times relative to BJD 2457000, as the products store them (a step of 1e-7 d in T0 is then not lost to rounding)
    p.t0, p.per, p.rp, p.a, p.inc, p.ecc, p.w, p.u, p.limb_dark = t0 - 2457000, per, rprs, ars(per, m, r), inc, 0.0, 90.0, [u1, u2], "quadratic"
    return batman.TransitModel(p, t - 2457000).light_curve(p)


def main():
    rs = np.random.RandomState(20261218)
    wins = []
    for j, P in enumerate(PLANETS):
        a = ars(P["per"], STAR["mstar"], STAR["rstar"])
        b = a * np.cos(np.radians(P["inc"]))
        t14 = P["per"] / np.pi * np.arcsin(np.sqrt((1 + P["rprs"]) ** 2 - b ** 2) / a / np.sin(np.radians(P["inc"])))
        for e in P["epochs"]:
            tc = P["t0"] + e * P["per"]
            t = np.arange(tc - 3 * t14 + rs.uniform(0, CADENCE), tc + 3 * t14, CADENCE)
            x = (t - 0.5 * (t[0] + t[-1])) / (0.5 * (t[-1] - t[0]))
            f = model(t, P["rprs"], P["inc"], P["per"], P["t0"], STAR["u1"], STAR["u2"], STAR["mstar"], STAR["rstar"]) * (1 + rs.normal(0, 3e-4) + rs.normal(0, 3e-4) * x) + rs.normal(0, NOISE, t.size)
            wins.append(dict(planet=j, epoch=e, t=t, x=x, f=f, e=np.full(t.size, NOISE)))

    names = [f"{k}_{j}" for j in range(2) for k in ("rprs", "inc", "per", "t0")] + ["u1", "u2", "mstar", "rstar"]
    x0 = np.array([0.055, 87.3, PLANETS[0]["per"], PLANETS[0]["t0"], 0.035, 88.3, PLANETS[1]["per"], PLANETS[1]["t0"], PRIOR["u"][0], PRIOR["u"][1], PRIOR["mstar"][0], PRIOR["rstar"][0]])
    scale = np.array([1e-2, 1.0, 1e-5, 1e-3, 1e-2, 1.0, 1e-5, 1e-3, 0.1, 0.1, 0.05, 0.03])

    def resid(z):
        th = x0 + z * scale
        out = []
        for w in wins:
            j = w["planet"]
            m = model(w["t"], th[4 * j], th[4 * j + 1], th[4 * j + 2], th[4 * j + 3], th[8], th[9], th[10], th[11])
            A = np.vstack([m, m * w["x"]]).T
            c, *_ = np.linalg.lstsq(A, w["f"], rcond=None)
            out.append((w["f"] - A @ c) / w["e"])
        out.append(np.array([(th[8] - PRIOR["u"][0]) / PRIOR["u_sigma"], (th[9] - PRIOR["u"][1]) / PRIOR["u_sigma"],
                             (th[10] - PRIOR["mstar"][0]) / PRIOR["mstar"][1], (th[11] - PRIOR["rstar"][0]) / PRIOR["rstar"][1]]))
        return np.concatenate(out)

    # the Jacobian by central differences with a fixed step in the scaled parameters (scipy's relative step lost the
    # T0 columns of this problem near the end of the solve)
    def jac(z, h=1e-3):
        cols = []
        for i in range(len(z)):
            d = np.zeros(len(z)); d[i] = h
            cols.append((resid(z + d) - resid(z - d)) / (2 * h))
        return np.array(cols).T

    sol = least_squares(resid, np.zeros(len(x0)), jac=jac, xtol=1e-12, ftol=1e-12)
    J = jac(sol.x)
    cov = np.linalg.inv(J.T @ J)
    est = x0 + sol.x * scale
    sig = np.sqrt(np.diag(cov)) * scale
    n = sum(w["t"].size for w in wins)
    for k, v, s in zip(names, est, sig):
        print(f"{k:8s} {v:.7f} ± {s:.2g}")
    print("chi2", float(np.sum(sol.fun[:n] ** 2)), "points", n)
    here = os.path.dirname(os.path.abspath(__file__))
    products = []
    for j, P in enumerate(PLANETS):
        mine = [w for w in wins if w["planet"] == j]
        products.append(dict(planet=P["name"], host="Simulated", ephemeris=dict(per=P["per"] + 1e-5, tmid=P["t0"] - 0.001), ld_prior=dict(law="quadratic", u=PRIOR["u"], sigma=PRIOR["u_sigma"]),
                             shape=dict(rprs=P["rprs"] * 0.9, inc=88.0, ecc=0, omega=90),
                             times=[dict(epoch=w["epoch"], sector=1, bad=[], chi2r=1.0, beta=1.0, exptime_s=120) for w in mine],
                             windows=[dict(epoch=w["epoch"], sector=1, t=np.round(w["t"] - 2457000, 7).tolist(), f=np.round(w["f"], 7).tolist(), e=np.round(w["e"], 7).tolist()) for w in mine]))
    with open(os.path.join(here, "fixtures", "survey", "system_simulated.json"), "w") as fh:
        json.dump(dict(products=products), fh)
    with open(os.path.join(here, "systemfit_reference.json"), "w") as fh:
        json.dump(dict(batman=batman.__version__, star=STAR, planets=[{k: v for k, v in P.items() if k != "epochs"} for P in PLANETS], prior=PRIOR, names=names,
                       estimate=est.tolist(), sigma=sig.tolist(), chi2=float(np.sum(sol.fun[:n] ** 2)), points=n), fh, indent=1)


if __name__ == "__main__":
    main()
