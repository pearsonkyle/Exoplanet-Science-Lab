# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for the survey's joint fit (src/core/surveyfit.js, jointFit): a simulated planet on an eccentric orbit,
its transits made with batman (Kreidberg 2015) and its radial velocities with radvel (Fulton et al. 2018), two
independent codes, and the parameters and uncertainties scipy's least squares gives for both data sets together
(the same Gaussian priors as residuals; each window's level and slope and each velocity set's zero point solved
linearly; covariance from the Jacobian). a/R* follows from Kepler's law with M*, R* and the planet's mass, and K from
the masses, the period, e and i, both written out here with the IAU nominal constants.
test/surveyfit.test.mjs fits the same windows and velocities and compares.

    .venv-validation/bin/python test/make_jointfit_reference.py     (batman, radvel, numpy, scipy)
"""
import json
import os

import batman
import numpy as np
import radvel
from scipy.optimize import least_squares

GM_SUN, GM_JUP, R_SUN, DAY = 1.3271244e20, 1.2668653e17, 6.957e8, 86400.0
TRUE = dict(rprs=0.095, inc=87.6, per=6.2134, t0=2459000.4321, u1=0.40, u2=0.25, mstar=1.00, rstar=1.00, mplanet=0.80, ecc=0.30, omega=60.0)
PRIOR = dict(u=[0.38, 0.27], u_sigma=0.1, mstar=[1.02, 0.05], rstar=[0.99, 0.03])
NOISE, CADENCE = 900e-6, 120.0 / 86400.0
SETS = [dict(name="Fine", n=35, sigma=6.0, gamma=1200.0, t0=2458700.0, span=500.0), dict(name="Coarse", n=25, sigma=20.0, gamma=-350.0, t0=2459100.0, span=300.0)]


def ars(per, m, mp, r):
    return (GM_SUN * (m + mp * GM_JUP / GM_SUN) * (per * DAY) ** 2 / (4 * np.pi ** 2)) ** (1 / 3) / (r * R_SUN)


def semi_amplitude(per, ecc, inc, mp, m):
    q = mp * GM_JUP / GM_SUN
    return (2 * np.pi * GM_SUN / (per * DAY)) ** (1 / 3) * q * np.sin(np.radians(inc)) / (m + q) ** (2 / 3) / np.sqrt(1 - ecc ** 2)


def transit(t, rprs, inc, per, t0, u1, u2, m, r, mp, ecc, omega):
    p = batman.TransitParams()
    p.t0, p.per, p.rp, p.a, p.inc, p.ecc, p.w, p.u, p.limb_dark = t0, per, rprs, ars(per, m, mp, r), inc, ecc, omega, [u1, u2], "quadratic"
    return batman.TransitModel(p, t).light_curve(p)


def velocity(t, inc, per, t0, m, mp, ecc, omega):
    w = np.radians(omega)
    tp = radvel.orbit.timetrans_to_timeperi(t0, per, ecc, w)
    return radvel.kepler.rv_drive(t, np.array([per, tp, ecc, w, semi_amplitude(per, ecc, inc, mp, m)]))


def main():
    rs = np.random.RandomState(20261212)
    T = TRUE
    a = ars(T["per"], T["mstar"], T["mplanet"], T["rstar"])
    t14 = T["per"] / np.pi / a * 1.3                       # generous: the windows only need to hold the transit
    epochs = [-60, -59, -58, -57, -2, -1, 0, 1, 2, 57, 58, 59]
    wins = []
    for e in epochs:
        tc = T["t0"] + e * T["per"]
        t = np.arange(tc - 3 * t14 + rs.uniform(0, CADENCE), tc + 3 * t14, CADENCE)
        x = (t - 0.5 * (t[0] + t[-1])) / (0.5 * (t[-1] - t[0]))
        f = transit(t, *[T[k] for k in ("rprs", "inc", "per", "t0", "u1", "u2", "mstar", "rstar", "mplanet", "ecc", "omega")]) * (1 + rs.normal(0, 3e-4) + rs.normal(0, 3e-4) * x) + rs.normal(0, NOISE, t.size)
        wins.append(dict(epoch=e, t=t, x=x, f=f, e=np.full(t.size, NOISE)))
    rv = []
    for s in SETS:
        t = np.sort(s["t0"] + rs.uniform(0, s["span"], s["n"]))
        v = velocity(t, T["inc"], T["per"], T["t0"], T["mstar"], T["mplanet"], T["ecc"], T["omega"]) + s["gamma"] + rs.normal(0, s["sigma"], t.size)
        rv.append(dict(name=s["name"], t=t, v=v, e=np.full(t.size, s["sigma"])))

    names = ["rprs", "inc", "per", "t0", "u1", "u2", "mstar", "rstar", "mplanet", "secosw", "sesinw"]
    scale = np.array([1e-2, 1.0, 1e-5, 1e-3, 0.1, 0.1, 0.05, 0.03, 0.05, 0.05, 0.05])
    x0 = np.array([0.1, 87.0, T["per"], T["t0"], PRIOR["u"][0], PRIOR["u"][1], PRIOR["mstar"][0], PRIOR["rstar"][0], 0.7, 0.3, 0.4])
    nlc = sum(w["t"].size for w in wins)
    nrv = sum(s["t"].size for s in rv)

    def resid(z):
        th = x0 + (z - 1) * scale                # z starts at 1: scipy's step is relative to z, and a step from 0 is too small for t0
        rprs, inc, per, t0, u1, u2, m, r, mp, h, k = th
        ecc, om = h * h + k * k, np.degrees(np.arctan2(k, h))
        out = []
        for w in wins:
            mod = transit(w["t"], rprs, inc, per, t0, u1, u2, m, r, mp, ecc, om)
            A = np.vstack([mod, mod * w["x"]]).T
            c, *_ = np.linalg.lstsq(A, w["f"], rcond=None)
            out.append((w["f"] - A @ c) / w["e"])
        for s in rv:
            mod = velocity(s["t"], inc, per, t0, m, mp, ecc, om)
            g = np.sum((s["v"] - mod) / s["e"] ** 2) / np.sum(1 / s["e"] ** 2)
            out.append((s["v"] - mod - g) / s["e"])
        out.append(np.array([(u1 - PRIOR["u"][0]) / PRIOR["u_sigma"], (u2 - PRIOR["u"][1]) / PRIOR["u_sigma"],
                             (m - PRIOR["mstar"][0]) / PRIOR["mstar"][1], (r - PRIOR["rstar"][0]) / PRIOR["rstar"][1]]))
        return np.concatenate(out)

    sol = least_squares(resid, np.ones(len(names)), x_scale=1.0, diff_step=1e-4, xtol=1e-12, ftol=1e-12)
    J = sol.jac
    cov = np.linalg.inv(J.T @ J) * scale[:, None] * scale[None, :]
    est = x0 + (sol.x - 1) * scale
    sig = np.sqrt(np.diag(cov))
    # e, omega and K with their errors, by propagating the covariance
    def derived(th):
        rprs, inc, per, t0, u1, u2, m, r, mp, h, k = th
        e = h * h + k * k
        return np.array([e, np.degrees(np.arctan2(k, h)), semi_amplitude(per, e, inc, mp, m)])
    d0 = derived(est)
    G = np.array([(derived(est + np.eye(len(est))[i] * sig[i] * 1e-3) - d0) / (sig[i] * 1e-3) for i in range(len(est))]).T
    dsig = np.sqrt(np.diag(G @ cov @ G.T))
    for kk, v, s in zip(names, est, sig):
        print(f"{kk:8s} {v:.7f} ± {s:.2g}   (true {T.get(kk, '')})")
    print("e, omega, K", d0, "±", dsig, " true", T["ecc"], T["omega"], semi_amplitude(T["per"], T["ecc"], T["inc"], T["mplanet"], T["mstar"]))
    chi2lc, chi2rv = float(np.sum(sol.fun[:nlc] ** 2)), float(np.sum(sol.fun[nlc:nlc + nrv] ** 2))
    print("chi2 lc", chi2lc, "of", nlc, "rv", chi2rv, "of", nrv)
    here = os.path.dirname(os.path.abspath(__file__))
    product = dict(planet="Simulated e", host="Simulated", ephemeris=dict(per=T["per"] + 2e-5, tmid=T["t0"] - 0.002), ld_prior=dict(law="quadratic", u=PRIOR["u"], sigma=PRIOR["u_sigma"]),
                   shape=dict(rprs=0.1, inc=87.0, ecc=0, omega=90),
                   times=[dict(epoch=w["epoch"], sector=1 + (w["epoch"] > -30) + (w["epoch"] > 30), bad=[], chi2r=1.0, beta=1.0, exptime_s=120) for w in wins],
                   windows=[dict(epoch=w["epoch"], sector=1 + (w["epoch"] > -30) + (w["epoch"] > 30), t=np.round(w["t"] - 2457000, 7).tolist(), f=np.round(w["f"], 7).tolist(), e=np.round(w["e"], 7).tolist()) for w in wins],
                   rv=[dict(name=s["name"], t=np.round(s["t"], 6).tolist(), v=np.round(s["v"], 3).tolist(), e=s["e"].tolist()) for s in rv])
    with open(os.path.join(here, "fixtures", "survey", "joint_simulated.json"), "w") as fh:
        json.dump(product, fh)
    with open(os.path.join(here, "jointfit_reference.json"), "w") as fh:
        json.dump(dict(batman=batman.__version__, radvel=radvel.__version__, true=dict(T, k_ms=float(semi_amplitude(T["per"], T["ecc"], T["inc"], T["mplanet"], T["mstar"]))), prior=PRIOR, names=names,
                       estimate=est.tolist(), sigma=sig.tolist(), derived=dict(names=["ecc", "omega", "k_ms"], estimate=d0.tolist(), sigma=dsig.tolist()),
                       chi2_lc=chi2lc, chi2_rv=chi2rv, points=nlc, velocities=nrv, gammas=[s["gamma"] for s in SETS]), fh, indent=1)


if __name__ == "__main__":
    main()
