# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Search a star's TESS light curves for transiting planets, vet each signal for an eclipsing binary, then measure
and test its transit times: everything the site does to an object of interest, from Python.

    python 10_search_and_vet.py                     # TOI-270, sectors 3 to 5 (about a minute; needs the network)
    python 10_search_and_vet.py "TOI-700" --sectors 1 3 4

1. ``esl.known_transits``: the star's TIC id, density and its known planets and TOIs (the site's catalogue tables).
2. ``esl.tess_light_curves``: one light curve per sector from MAST (SPOC 2-min first, then TESS-SPOC, then QLP).
3. ``esl.transit_search``: the periodogram, each signal found measured with its transits masked from the trend,
   matched to the known planets; each signal gets the odd/even test (odd and even transits fitted apart: depths and
   mid-times) and a search for a secondary eclipse at any phase, and a verdict.
4. ``esl.characterize_transit``: one ephemeris vetted (a TOI, or a signal of the search), the other planets masked.
5. ``esl.find_transit_times`` and ``esl.tess_product``: the mid-transit times of the ESL TESS survey (times detected
   under 3σ are marked bad and left out) and its odd/even test of the windows; a TOI the survey flags is shown.
6. ``esl.fit_ephemeris`` and ``esl.periodogram``: a linear ephemeris and a Lomb-Scargle search of its residuals for
   transit-timing variations.

Should print, for TOI-270 in sectors 3-5 (docs/guide/validation.md, "Transit search"):
    three planet candidates matched to TOI-270 c (5.660 d, SNR about 55), d (11.380 d) and b (3.360 d), none
    flagged by odd/even or a secondary eclipse; TOI-270 c's TESS and published times varying by about 13 min (c and
    d are near the 2:1 resonance, super-period about 1,100 d; the periodogram's peak, about 2,400 d, is near the span
    of the times, which come in a few clusters of sectors, so the period of the variation is not pinned down by them);
    TOI-319.01 flagged by the survey's odd/even test (depths, about 13σ)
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
sectors = [3, 4, 5] if default else args.sectors
check = Checks()

# 1-2: what is known at the star, and its TESS light curves
known = esl.known_transits(args.name)
print(f"{known.host}: TIC {known.tic}, density {known.rho and round(known.rho, 2)} solar; known: " + ", ".join(f"{k['name']} ({k['period']:.4f} d)" for k in known.known))
lc = esl.tess_light_curves(args.name, sectors=sectors)
print(f"{len(lc.parts)} sectors: {lc.sectors}")

# 3: the search
res = esl.transit_search(lc)
print(f"\n{res.points} points over {res.span_days:.0f} d, {res.trial_periods} trial periods, {res.seconds:.0f} s\n{res.table()}")
for k in res.known:
    print(f"  refitted at the catalogue's ephemeris: {k['name']}: SNR {k['snr']}, {k['depth_ppm']} ppm → {k['verdict']}")

# 4: each signal vetted at its own ephemeris (a known one by name, the others masked)
vet = {}
for s in res.found:
    v = esl.characterize_transit(lc, signal=s.known["name"]) if s.known else esl.characterize_transit(lc, period=s.period, t0=s.t0, duration_hours=s.duration_hours)
    vet[s.known["name"] if s.known else f"P {s.period:.4f}"] = v
    sec = v.secondary or {}
    print(f"  {v.name or 'new'}: {v}; deepest secondary {sec.get('depth_ppm', 0):.0f} ± {sec.get('err_ppm', 0):.0f} ppm at phase {sec.get('phase', float('nan')):.3f}")

if default:
    names = {s.known["name"] for s in res.found if s.known}
    check("the search finds TOI-270 b, c and d and matches each to the catalogue", {"TOI-270 b", "TOI-270 c", "TOI-270 d"} <= names, ", ".join(sorted(names)))
    check("each is a planet candidate: odd and even transits agree (depth and time under 3σ), no secondary eclipse",
          all(v.verdict == "planet candidate" and abs(v.odd_even["depth_sigma"]) < 3 and abs(v.odd_even["dt_sigma"]) < 3 for v in vet.values()),
          "; ".join(f"{n}: {v.odd_even['depth_sigma']:+.1f}σ, {v.odd_even['dt_sigma']:+.1f}σ" for n, v in vet.items()))

# 5: the transit times of the ESL TESS survey, and its odd/even test
target = next((s.known["name"] for s in res.found if s.known), None)
if target:
    tt = esl.find_transit_times(target)
    prod = esl.tess_product(target)
    print(f"\n{target}: {len(tt.times)} published times; {'a TOI' if tt.candidate else 'confirmed'}; survey odd/even {tt.odd_even}")
    if prod:
        t, e = prod.good_times()
        print(f"  ESL TESS survey: {len(prod.times)} transits, {len(t)} good; marked bad: {prod.bad_reasons() or 'none'}")
        oe = prod.odd_even()
        if oe:
            print(f"  odd/even of the windows: depths {oe['depth_sigma']:+.1f}σ, O − C {oe['dt_sigma']:+.1f}σ ({oe['odd']['n']} odd, {oe['even']['n']} even windows)")
        # 6: ephemeris and timing variations
        tp, ep, _ = tt.pick()
        if len(tp) >= 5:
            eph = esl.fit_ephemeris(tp, ep, period=next(k["period"] for k in known.known if k["name"] == target), t_ref=float(tp.min()))
            pg = esl.periodogram(tp, ep, epochs=eph.epochs, period=eph.per, t_ref=float(tp.min()))
            print(f"  ephemeris: P {eph.per:.7f} ± {eph.err['per']:.7f} d from {len(tp)} times, χ²/dof {eph.chi2 / max(eph.dof, 1):.2f}; timing periodogram: {pg.verdict}")
            # TOI-270 c and d are near the 2:1 resonance: their transit times vary over the super-period 1/|2/P_d − 1/P_c|
            pc, pd = (next(k["period"] for k in known.known if k["name"] == n) for n in ("TOI-270 c", "TOI-270 d")) if default else (None, None)
            if default:
                sup = 1 / abs(2 / pd - 1 / pc)
                print(f"  near-resonant super-period of c and d: {sup:.0f} d; the times span {tp.max() - tp.min():.0f} d")
                check("TOI-270 c's times do not fit a linear ephemeris and the Lomb-Scargle search finds a significant timing variation (c and d are near 2:1)",
                      eph.chi2 / max(eph.dof, 1) > 3 and pg.significant, f"χ²/dof {eph.chi2 / max(eph.dof, 1):.1f}; {pg.verdict.split('.')[0]}")
        if default:
            check("no time the survey keeps for TOI-270 c is detected under 3σ, and its odd/even test passes", (oe is None or not oe["flags"]) and not (tt.odd_even or {}).get("flagged"))

# an object the survey flags: TOI-319.01, whose odd and even transits differ in depth
if default:
    flagged = esl.find_transit_times("TOI-319.01")
    print(f"\nTOI-319.01: survey odd/even {flagged.odd_even}")
    check("the survey flags TOI-319.01 as a possible eclipsing binary (odd and even depths differ by over 3σ)", flagged.candidate and flagged.odd_even and flagged.odd_even["flagged"] and abs(flagged.odd_even["depth_sigma"]) > 10,
          f"{flagged.odd_even['depth_sigma']:+.1f}σ")

out = None if args.no_figures else figures_wanted()
if out:
    res.plot(out / f"{known.host or args.name}_search.png".replace(" ", "_"))
check.finish()
