# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Several planets in one light curve: find one, take its transits out, search again.

    python 12_multi_planet_search.py                     # TOI-270, sectors 3 to 5 (a minute or two; needs the network)
    python 12_multi_planet_search.py "TOI-700" --sectors 1 3 4

A periodogram is dominated by its strongest signal: the planet's own peak, and peaks at every simple ratio of its
period (its aliases), which hide weaker planets. So planets are found one at a time:
1. Search for one signal only (``max_planets=1``).
2. Take its transits out of the light curve (the points within one duration of each mid-transit).
3. Search what is left; repeat until nothing passes the threshold.
4. ``esl.transit_search`` does the same loop by itself (``max_planets=5``): the two must agree.
5. The periodogram with the aliases of the signals taken out (``spectrum['snr_clean']``): what the first search's
   plot would have shown had the planets not been echoing each other.

Should print, for TOI-270 in sectors 3-5: three planets, one per round (c at 5.660 d, d at 11.38 d, b at 3.360 d),
the same three from the automatic search, and a fourth round that finds nothing.
"""
import argparse

import numpy as np

import esl
from _common import Checks, figures_wanted

ap = argparse.ArgumentParser()
ap.add_argument("name", nargs="?", default="TOI-270")
ap.add_argument("--sectors", type=int, nargs="*", default=None)
ap.add_argument("--no-figures", action="store_true")
args = ap.parse_args()
default = args.name == "TOI-270" and args.sectors is None
check = Checks()

lc = esl.tess_light_curves(args.name, sectors=[3, 4, 5] if default else args.sectors)
print(f"{lc.target}: sectors {lc.sectors}")


def without(lc, signals):
    """The light curves without the transits of `signals`: points within one duration of a mid-transit are dropped."""
    parts = []
    for p in lc.parts:
        t = np.asarray(p["t"], float)
        keep = np.ones(t.size, bool)
        for s in signals:
            phase = (t - s.t0 + 0.5 * s.period) % s.period - 0.5 * s.period
            keep &= np.abs(phase) > s.duration_hours / 24
        parts.append({**p, "t": t[keep].tolist(), "f": np.asarray(p["f"], float)[keep].tolist(), "e": (np.asarray(p["e"], float)[keep].tolist() if p.get("e") is not None else None)})
    return lc.model_copy(update={"parts": parts})


# 1-3: one planet a round
found, spectra = [], []
for round_ in range(1, 7):
    res = esl.transit_search(without(lc, found), max_planets=1)
    spectra.append(res.spectrum)
    if not res.found:
        print(f"round {round_}: nothing above SNR 7.1; the strongest peak left is at {res.spectrum['periods'][int(np.argmax(res.spectrum['snr']))]:.3f} d, SNR {max(res.spectrum['snr']):.1f}")
        break
    s = res.found[0]
    found.append(s)
    print(f"round {round_}: P {s.period:.5f} d, {s.depth_ppm:.0f} ppm, SNR {s.snr:.1f}, {s.verdict}" + (f" → {s.known['name']}" if s.known else " → new"))

# 4: the search's own loop
auto = esl.transit_search(lc, max_planets=5)
print(f"\nautomatic search: {len(auto.found)} signals\n{auto.table()}")
same = len(auto.found) == len(found) and all(any(abs(a.period / m.period - 1) < 2e-3 for m in found) for a in auto.found)
check("the search by hand (one planet a round, its transits taken out) and the automatic search find the same periods", same, f"{sorted(round(s.period, 3) for s in found)} against {sorted(round(s.period, 3) for s in auto.found)}")

# 5: the first periodogram, with and without the aliases of what was found
sp = auto.spectrum
removed = sp.get("aliases", [])
print(f"\nthe first periodogram has {len(removed)} peaks that are aliases of the {len(auto.found)} signals, for example " + ", ".join(f"{a['period']:.3f} d ({a['ratio']} of signal {a['signal'] + 1}, SNR {a['snr']:.0f})" for a in sorted(removed, key=lambda a: -a["snr"])[:4]))
if default:
    names = {s.known["name"] for s in found if s.known}
    check("TOI-270 b, c and d are found, one per round", {"TOI-270 b", "TOI-270 c", "TOI-270 d"} <= names, ", ".join(sorted(names)))
    check("their aliases are among the periodogram's peaks, and are taken out of the cleaned one", len(removed) >= 3 and max(sp["snr_clean"]) <= max(sp["snr"]))

out = None if args.no_figures else figures_wanted()
if out:
    import matplotlib.pyplot as plt
    fig, axes = plt.subplots(len(spectra) + 1, 1, figsize=(9, 2.4 * (len(spectra) + 1)), sharex=True)
    for k, (ax, s) in enumerate(zip(axes, spectra), 1):
        ax.plot(s["periods"], s["snr"], lw=0.7, color="#30384c")
        ax.set_ylabel("SNR")
        ax.set_title(f"{lc.target}: round {k}" + (f", found {found[k - 1].period:.3f} d" if k <= len(found) else ", nothing found"), fontsize=10, loc="left")
        for m in found[:k]:
            ax.axvline(m.period, color="#0b6fb8", lw=0.8, ls="--")
    axes[-1].plot(sp["periods"], sp["snr"], lw=0.7, color="#b9bfcc", label="first search")
    axes[-1].plot(sp["periods"], sp["snr_clean"], lw=0.7, color="#30384c", label="aliases of the signals removed")
    axes[-1].set_title(f"{lc.target}: the first periodogram without the aliases", fontsize=10, loc="left")
    axes[-1].legend(frameon=False, fontsize=8)
    axes[-1].set_xscale("log")
    axes[-1].set_xlabel("Period (d)")
    axes[-1].set_ylabel("SNR")
    fig.tight_layout()
    fig.savefig(out / f"{(lc.target or args.name).replace(' ', '_')}_multi_planet.png", dpi=200, facecolor="white")
check.finish()
