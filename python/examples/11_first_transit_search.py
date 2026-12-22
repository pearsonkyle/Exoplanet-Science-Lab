# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""A first transit search: one star, one sector, one planet.

    python 11_first_transit_search.py                 # WASP-121, sector 7 (about half a minute; needs the network)
    python 11_first_transit_search.py "WASP-18" --sectors 2

The steps every search has:
1. ``esl.tess_light_curves``: the star's light curves from MAST (one per sector).
2. ``esl.transit_search``: each sector is flattened, then every period is tried with a transit-shaped template; the
   result is a periodogram (signal-to-noise against period) and the signals above the threshold (SNR 7.1), each
   measured again with its transits masked from the trend.
3. Read a signal: period, depth, SNR (with the correlated noise), the robust SNR (the strongest transit left out:
   a signal that is one bad stretch falls), how many transits, and the verdict of the eclipsing-binary tests.
4. Compare with what is known at the star: the search matches each signal to the catalogue's planets and TOIs.

Next: 12_multi_planet_search.py (several planets, found one at a time), 13_network_vetting.py (the neural networks).

Should print, for WASP-121 in sector 7: one planet candidate at 1.2749 d matched to WASP-121 b, about 16,000 ppm deep, SNR about 140.
"""
import argparse

import esl
from _common import Checks, figures_wanted

ap = argparse.ArgumentParser()
ap.add_argument("name", nargs="?", default="WASP-121")
ap.add_argument("--sectors", type=int, nargs="*", default=None)
ap.add_argument("--no-figures", action="store_true")
args = ap.parse_args()
default = args.name == "WASP-121" and args.sectors is None
check = Checks()

# 1: the light curves
lc = esl.tess_light_curves(args.name, sectors=[7] if default else args.sectors)
print(f"{lc.target}: TIC {lc.tic}, sectors {lc.sectors}")

# 2: the search
res = esl.transit_search(lc)
print(f"{res.points} points over {res.span_days:.0f} d; white noise {res.noise['white_ppm']:.0f} ppm a point; {res.trial_periods} trial periods in {res.seconds:.0f} s")

# 3: what was found
for k, s in enumerate(res.found, 1):
    print(f"signal {k}: P {s.period:.5f} d, T0 {s.t0:.4f}, duration {s.duration_hours:.2f} h, depth {s.depth_ppm:.0f} ± {s.depth_err_ppm:.0f} ppm")
    print(f"   SNR {s.snr:.1f} (robust {s.snr_robust:.1f}) from {s.transits} transits → {s.verdict}" + (f" [{'; '.join(s.flags)}]" if s.flags else ""))
    # 4: is it known?
    print(f"   {'matches ' + s.known['name'] if s.known else 'not in the catalogue: a new signal'}")
if not res.found:
    print("nothing above SNR 7.1: a planet may still be there (too shallow, too few transits, or a period over half the span)")

if default:
    s = res.found[0] if res.found else None
    check("WASP-121 b is found at its period, a planet candidate, matched to the catalogue", bool(s) and abs(s.period / 1.27492 - 1) < 1e-3 and s.verdict == "planet candidate" and bool(s.known) and s.known["name"] == "WASP-121 b",
          f"P {s.period:.5f} d, {s.depth_ppm:.0f} ppm, SNR {s.snr:.0f}" if s else "nothing found")

out = None if args.no_figures else figures_wanted()
if out:
    res.plot(out / f"{(lc.target or args.name).replace(' ', '_')}_first_search.png")
check.finish()
