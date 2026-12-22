# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for the survey's fit of one planet in two passbands (src/core/surveyfit.js, globalFit with `also`; the
bands of buildProblem in src/core/model.js): transits of one planet simulated with batman (Kreidberg 2015) as two
missions would see them, a TESS-like one (120 s exposures, 900 ppm, limb darkening 0.36, 0.24) and a Kepler-like one
4,000 d earlier (1,765 s exposures, which batman integrates by supersampling (301 samples: its samples include both ends of the exposure, so few of them act as a longer exposure), 150 ppm, limb darkening 0.47, 0.21), and
what scipy's least squares gives for them together: one Rp/R*, inclination, period and T0, the star's mass and radius
under priors (a/R* from Kepler's law, never fitted), limb darkening of each band under its own prior, a level and a
slope per window solved linearly. Also batman's model at the true values on each mission's own times, so the model in
each band is compared directly. test/surveyfit.test.mjs fits the same windows and compares.

    .venv-validation/bin/python test/make_multiband_reference.py     (batman, numpy, scipy)
"""
import json
import os

import batman
import numpy as np
from scipy.optimize import least_squares

GM_SUN, R_SUN, DAY = 1.3271244e20, 6.957e8, 86400.0
TRUE = dict(rprs=0.085, inc=87.2, per=4.31276, t0=2459500.2817, mstar=0.95, rstar=0.92)
BANDS = [dict(name="TESS", u=[0.36, 0.24], prior=[0.38, 0.22], exp_s=120.0, noise=900e-6, epochs=[-60, -59, -57, -3, -2, 0, 1, 3, 80, 81, 84]),
         dict(name="Kepler", u=[0.47, 0.21], prior=[0.45, 0.23], exp_s=1765.5, noise=150e-6, epochs=list(range(-1010, -940, 5)))]
PRIOR = dict(u_sigma=0.1, mstar=[0.97, 0.05], rstar=[0.91, 0.03])


def ars(per, m, r):
    return (GM_SUN * m * (per * DAY) ** 2 / (4 * np.pi ** 2)) ** (1 / 3) / (r * R_SUN)


def model(t, rprs, inc, per, t0, u1, u2, m, r, exp_s):
    p = batman.TransitParams()
    p.t0, p.per, p.rp, p.a, p.inc, p.ecc, p.w, p.u, p.limb_dark = t0, per, rprs, ars(per, m, r), inc, 0.0, 90.0, [u1, u2], "quadratic"
    if exp_s > 600:
        return batman.TransitModel(p, t, supersample_factor=301, exp_time=exp_s / DAY).light_curve(p)
    return batman.TransitModel(p, t).light_curve(p)


def main():
    rs = np.random.RandomState(20261214)
    a = ars(TRUE["per"], TRUE["mstar"], TRUE["rstar"])
    b = a * np.cos(np.radians(TRUE["inc"]))
    t14 = TRUE["per"] / np.pi * np.arcsin(np.sqrt((1 + TRUE["rprs"]) ** 2 - b ** 2) / a / np.sin(np.radians(TRUE["inc"])))
    wins = []
    for k, B in enumerate(BANDS):
        cad = B["exp_s"] / DAY
        for e in B["epochs"]:
            tc = TRUE["t0"] + e * TRUE["per"]
            t = np.arange(tc - 3 * t14 + rs.uniform(0, cad), tc + 3 * t14, cad)
            x = (t - 0.5 * (t[0] + t[-1])) / (0.5 * (t[-1] - t[0]))
            clean = model(t, TRUE["rprs"], TRUE["inc"], TRUE["per"], TRUE["t0"], B["u"][0], B["u"][1], TRUE["mstar"], TRUE["rstar"], B["exp_s"])
            f = clean * (1 + rs.normal(0, 3e-4) + rs.normal(0, 3e-4) * x) + rs.normal(0, B["noise"], t.size)
            wins.append(dict(band=k, epoch=e, t=t, x=x, f=f, clean=clean, e=np.full(t.size, B["noise"])))

    names = ["rprs", "inc", "per", "t0", "u1_tess", "u2_tess", "u1_kepler", "u2_kepler", "mstar", "rstar"]
    scale = np.array([1e-2, 1.0, 1e-6, 1e-4, 0.1, 0.1, 0.1, 0.1, 0.05, 0.03])
    x0 = np.array([0.08, 88.0, TRUE["per"], TRUE["t0"], *BANDS[0]["prior"], *BANDS[1]["prior"], PRIOR["mstar"][0], PRIOR["rstar"][0]])

    def resid(z):
        th = x0 + z * scale
        out = []
        for w in wins:
            u = th[4:6] if w["band"] == 0 else th[6:8]
            m = model(w["t"], th[0], th[1], th[2], th[3], u[0], u[1], th[8], th[9], BANDS[w["band"]]["exp_s"])
            A = np.vstack([m, m * w["x"]]).T
            c, *_ = np.linalg.lstsq(A, w["f"], rcond=None)
            out.append((w["f"] - A @ c) / w["e"])
        pr = [(th[4 + i] - (BANDS[0]["prior"] + BANDS[1]["prior"])[i]) / PRIOR["u_sigma"] for i in range(4)]
        out.append(np.array(pr + [(th[8] - PRIOR["mstar"][0]) / PRIOR["mstar"][1], (th[9] - PRIOR["rstar"][0]) / PRIOR["rstar"][1]]))
        return np.concatenate(out)

    sol = least_squares(resid, np.zeros(10), x_scale=1.0, diff_step=1e-4, xtol=1e-12, ftol=1e-12)
    cov = np.linalg.inv(sol.jac.T @ sol.jac)
    est, sig = x0 + sol.x * scale, np.sqrt(np.diag(cov)) * scale
    n = sum(w["t"].size for w in wins)
    tr = [TRUE["rprs"], TRUE["inc"], TRUE["per"], TRUE["t0"], *BANDS[0]["u"], *BANDS[1]["u"], TRUE["mstar"], TRUE["rstar"]]
    for k, v, s, t_ in zip(names, est, sig, tr):
        print(f"{k:10s} {v:.7f} ± {s:.2g}   (true {t_}, {(v - t_) / s:+.2f} sigma)")
    chi = [float(np.sum(np.concatenate([sol.fun[:n]])[[i for i, _ in enumerate(range(n))]] ** 2))]
    # chi2 of each band
    parts, k0 = [], 0
    for w in wins:
        parts.append((w["band"], float(np.sum(sol.fun[k0:k0 + w["t"].size] ** 2)))); k0 += w["t"].size
    chi_band = [sum(c for b_, c in parts if b_ == k) for k in range(2)]
    print("chi2", chi[0], chi_band, "points", n)

    here = os.path.dirname(os.path.abspath(__file__))

    def product(k):
        B, W = BANDS[k], [w for w in wins if w["band"] == k]
        return dict(planet="Simulated b", host="Simulated", mission=B["name"], ephemeris=dict(per=TRUE["per"] + (3e-6 if k == 0 else -2e-6), tmid=TRUE["t0"] + (-0.0015 if k == 0 else B["epochs"][5] * TRUE["per"] + 0.001)),
                    ld_prior=dict(law="quadratic", u=B["prior"], sigma=PRIOR["u_sigma"]), shape=dict(rprs=0.08, inc=88.0, ecc=0, omega=90, per=TRUE["per"], ars=float(a)),
                    times=[dict(epoch=w["epoch"], sector=1, bad=[], chi2r=1.0, beta=1.0, exptime_s=B["exp_s"]) for w in W],
                    windows=[dict(epoch=w["epoch"], sector=1, t=np.round(w["t"] - 2457000, 7).tolist(), f=np.round(w["f"], 7).tolist(), e=np.round(w["e"], 7).tolist()) for w in W])

    with open(os.path.join(here, "fixtures", "survey", "multiband_simulated.json"), "w") as fh:
        json.dump(dict(products=[product(0), product(1)]), fh)
    # batman's model at the truth on the first window of each band (the long exposure integrated by batman)
    direct = [dict(band=BANDS[k]["name"], exp_s=BANDS[k]["exp_s"], u=BANDS[k]["u"], t=(w["t"] - 2457000).tolist(), flux=w["clean"].tolist()) for k in range(2) for w in [next(x for x in wins if x["band"] == k)]]
    with open(os.path.join(here, "multiband_reference.json"), "w") as fh:
        json.dump(dict(batman=batman.__version__, true=TRUE, bands=[dict(name=B["name"], u=B["u"], prior=B["prior"], exp_s=B["exp_s"], windows=len(B["epochs"])) for B in BANDS], prior=PRIOR, names=names,
                       estimate=est.tolist(), sigma=sig.tolist(), chi2=chi[0], chi2_band=chi_band, points=n, ars_true=float(a), direct=direct), fh, indent=1)


if __name__ == "__main__":
    main()
