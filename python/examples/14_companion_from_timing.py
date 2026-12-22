# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Which companion could cause a planet's timing variations? The look-up table of three-body simulations, then the
bounds it gives an N-body search, on TOI-2202 b: the web page's example "A hidden companion from timing: table,
search, fit" and docs/guide/ttv-table.md.

Should print (docs/guide/validation.md, "A companion from timing: the look-up table"):
    18 times: rms 21.3 min about a line, 2.8 min after the terms
    strongest term ±35 min every 178 d
    largest group: period ratio 2.116 to 2.200, 0.29 to 1.1 M_Jup (published c: ratio 2.071, 0.369 M_Jup)
"""
import esl
from _common import Checks, repo

check = Checks()
site = str(repo() / "public")
tt = esl.find_transit_times("TOI-2202 b", site=site)
t, err, _ = tt.pick()
e = esl.ttv_companion_estimate(t, err, per=11.9126075, mstar=0.841, planet_mass_mjup=0.904, site=site)
print(e.table())

check("the times scatter beyond their errors, and two terms take the scatter from over 20 min to under 4", e.beyond_errors is True and e.rms_line_min > 20 and e.rms_fit_min < 4,
      f"{e.rms_line_min:.1f} -> {e.rms_fit_min:.1f} min")
top = e.prior["modes"][0]
check("the largest group is just outside the 2:1 resonance and its masses bracket the published planet c (0.369 M_Jup)",
      2.0 < top["ratio"][0] < 2.2 and top["mass_mjup"][0] < 0.369 < top["mass_mjup"][1], f"ratio {top['ratio'][0]:.3f} to {top['ratio'][1]:.3f}, {top['mass_mjup'][0]:.2f} to {top['mass_mjup'][1]:.2f} M_Jup")
check("the published period ratio (2.071) is within 0.05 of that group: a circular table places a resonant pair a little off",
      abs(top["ratio"][0] - 24.6744 / 11.9126075) < 0.05)
print("These are starting bounds for an N-body fit (esl.Session with the N-body model), not a measurement.")
check.finish()
