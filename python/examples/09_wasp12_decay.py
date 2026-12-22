# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""The orbital decay of WASP-12 b from every published mid-transit time the site keeps (TESS and the literature,
each transit once), as in the web page's example "Orbital decay of WASP-12 b from the published times".

Should print (docs/guide/validation.md, "Published mid-transit times"):
    228 times from 2008 to 2023 (the site's own TESS times, esl-tess, and the literature Ivshina & Winn 2022 compiled;
    without esl-tess: 189 times to 2021 from Ivshina & Winn and Wang et al. 2024, dP/dt -28.6 +- 1.0)
    dP/dt = -31.1 +- 0.8 ms/yr, chi2/dof 1.12, against Wang et al. 2024's -30.19 +- 0.92 ms/yr
    with the NASA archive's per-paper reference epochs added: dP/dt pulled to about -28, chi2/dof about 2.6
"""
import numpy as np

import esl
from _common import Checks, figures_wanted, repo

check = Checks()
tt = esl.find_transit_times("WASP-12 b", site=str(repo() / "public"))
print(tt.table())

t, err, labels = tt.pick()                                          # unique per-transit times
lin = esl.fit_ephemeris(t, err, period=1.0914203, t_ref=float(t.min()))
quad = esl.fit_ephemeris(t, err, epochs=lin.epochs, order=2)
dp, sdp = quad.dPdt_ms_per_year, quad.dPdtErr * 365.25 * 86400e3
yr = lambda jd: 2000 + (jd - 2451544.5) / 365.25
print(f"{len(t)} times, {int(yr(t.min()))} to {int(yr(t.max()))}; P = {lin.per:.9f} d; dP/dt = {dp:.2f} +- {sdp:.2f} ms/yr, chi2/dof {quad.chi2 / quad.dof:.2f}, delta BIC {lin.bic - quad.bic:.0f}")
z = (dp - -30.19) / np.hypot(sdp, 0.92)
check("each TESS transit once: Wang et al.'s times of transits Ivshina & Winn measured are left out", sum(1 for r in tt.times if r["source"] == "wang2024" and not r["unique"]) > 30)
check("the period shrinks: dP/dt within 2 sigma of Wang et al. 2024 (-30.19 +- 0.92 ms/yr)", abs(z) < 2, f"{dp:.2f} +- {sdp:.2f} ms/yr ({z:.1f} sigma)")
check("the quadratic ephemeris is strongly preferred and fits (chi2/dof < 1.5)", lin.bic - quad.bic > 100 and quad.chi2 / quad.dof < 1.5)

tp, ep, _ = tt.pick(papers=True)                                    # the reference epochs of the papers too
lp = esl.fit_ephemeris(tp, ep, period=1.0914203, t_ref=float(tp.min()))
qp = esl.fit_ephemeris(tp, ep, epochs=lp.epochs, order=2)
print(f"with the papers' reference epochs ({len(tp)} times): dP/dt = {qp.dPdt_ms_per_year:.2f} ms/yr, chi2/dof {qp.chi2 / qp.dof:.2f}")
check("the papers' reference epochs (fits to several transits) do not fit as single times", qp.chi2 / qp.dof > 2)

out = figures_wanted()
if out:
    import esl.plot
    esl.plot.ephemeris(quad, t, err).savefig(out / "wasp12_decay_oc.png", dpi=150)
    tt.to_csv(out / "wasp12_transit_times.csv")
check.finish()
