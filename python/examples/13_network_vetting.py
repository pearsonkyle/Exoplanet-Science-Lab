# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""The neural networks in the search: a score for every transit, and a second opinion on the period.

    python 13_network_vetting.py                       # TOI-270, sectors 3 to 5 (a minute or two; needs the network)
    python 13_network_vetting.py "TOI-1233" --sectors 10 11

Two small networks, trained on transits injected into real TESS light curves (the site's Classifier page trains the
first in your browser; docs/guide/validation.md "Neural vetting" has their numbers), join the search with
``network=True``:
- the **event network** looks at one dip at a time (64 bins over ±3 durations, with a mask of the bins that have no
  data) and scores it between 0 (noise) and 1 (a transit). A planet's transits should score alike; a signal whose
  SNR comes from one or two bad stretches has a few high scores and many low ones. Only where one transit
  stands out of the noise, though (``ml['scorable']``: SNR of one transit at least 4): a shallow planet found from
  sixty transits has sixty low scores and is no worse for it.
- the **alias network** looks at a signal folded at its period, at half and a third of an orbit on, and at its odd,
  even and every-third epochs, and says whether the true period is this one, or 1/2, 1/3, 2 or 3 times it. It is
  asked after the search's own rules, and its proposal is taken only if the fit there has a higher SNR.
The verdict of each signal stays with the rules: the scores are a second opinion.

1. The search with the networks, each signal with its transits' scores.
2. A wrong period on purpose: a planet presented at a third of its period, which the search's rules have no case for.
3. The peaks of the periodogram, named: a signal, an alias of one, or what the network makes of the rest.

Figures (in output/): <star>_network.png (the periodogram with and without aliases; the flattened photometry with the
in-transit points coloured by signal; the score of each transit under it), <star>_transits_ranked.png (every transit
from the best score to the worst) and <star>_alias_views.png (signal 1 folded at a third of its period and at its
period, all epochs and every third epoch, each panel with the event network's score of its transits).

Should print, for TOI-270: three planets (c and d with every transit near 1; b, 900 ppm, with a few of its 17
transits under 0.5: one shallow transit is near the noise); TOI-270 c presented at a third of its period read as
"3P" by the alias network; and no peak above SNR 7.1 once the three planets are out.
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

# 1: the search, with and without the networks
plain = esl.transit_search(lc)
res = esl.transit_search(lc, network=True)
for k, s in enumerate(res.found, 1):
    sc = np.array([q["score"] for q in s.ml["transits"]])
    print(f"signal {k}: P {s.period:.5f} d, SNR {s.snr:.1f}, {s.verdict}" + (f" ({s.known['name']})" if s.known else " (new)"))
    print(f"   event network: {len(sc)} transits scored, median {np.median(sc):.2f}, lowest {sc.min():.2f}, {int((sc < 0.5).sum())} under 0.5")
    if not s.ml["scorable"]:
        print(f"      (one transit has SNR {s.ml['transit_snr']}: too shallow to judge singly, low scores are expected)")
check("with the networks the search reports the same periods and verdicts, and a score for every transit",
      len(res.found) == len(plain.found) and all(abs(a.period / b.period - 1) < 1e-4 and a.verdict == b.verdict and a.ml for a, b in zip(res.found, plain.found)))

# 2: a planet presented at a third of its period (vetted exactly there: refine=False), then read by the networks
if res.found:
    s = res.found[0]
    # without the catalogue: with it the star's known planets are masked as "other planets", this one's transits included
    blind = lc.model_copy(update={"known": None})
    third = esl.characterize_transit(blind, period=s.period / 3, t0=s.t0, duration_hours=s.duration_hours, refine=False, network=True)
    sc = np.array([q["score"] for q in third.ml["transits"]])
    al = third.ml["alias"]
    frac = float((sc > 0.5).mean())
    print(f"\n{s.period:.4f} d presented at a third of it ({s.period / 3:.4f} d): SNR {third.snr:.1f} from {third.transits} epochs, verdict '{third.verdict}'" + (f" [{'; '.join(third.flags)}]" if third.flags else ""))
    print(f"   event network: {int((sc > 0.5).sum())} of {len(sc)} epochs look like a transit (a true period would have nearly all of them)")
    print(f"   alias network: the true period is {al['true_period']} = {al['period']:.4f} d (probability {al['p']:.2f})")
    if default:
        check("at a third of the period about one epoch in three scores as a transit", 0.2 < frac < 0.5, f"{100 * frac:.0f}%")
        check("the alias network names the true period (3P)", al["true_period"] == "3P" and abs(al["period"] / s.period - 1) < 1e-3 and al["p"] > 0.9, f"{al['true_period']}, p {al['p']}")

# 3: the periodogram's peaks, named
print("\nthe strongest peaks of the first periodogram:")
for q in res.spectrum["peaks"]:
    what = {"signal": f"signal {q.get('signal', 0) + 1}", "alias": f"alias of signal {q.get('signal', 0) + 1} (× {q.get('ratio')})"}.get(q["is"], "unexplained")
    if q.get("network"):
        n = q["network"]
        what += f"; network: {'its own period' if n['true_period'] == 'P' else 'an alias, true period ' + format(n['period'], '.4f') + ' d'} (p {n['p']:.2f})"
    if q.get("snr_left") is not None:
        what += f"; SNR {q['snr_left']:.1f} once the signals are out"
    print(f" {q['period']:9.4f} d  {what}")
# worth a look: a peak that is no signal and no alias, and still stands once the signals' transits are out
left = [q for q in res.spectrum["peaks"] if q["is"] == "unexplained" and q.get("snr_left", 0) >= 7.1]
sp = res.spectrum
away = [v for p, v in zip(sp["periods"], sp["snr_clean"]) if all(abs(p / s.period - 1) > 0.02 for s in res.found)]
print(f"the periodogram without the aliases ({sp['clean_method']}): the strongest peak away from the signals has SNR {max(away):.1f} ({max(v for p, v in zip(sp['periods'], sp['snr']) if all(abs(p / s.period - 1) > 0.02 for s in res.found)):.1f} before)")
if default:
    names = {s.known["name"] for s in res.found if s.known}
    check("TOI-270 b, c and d are found and their transits score as transits (median over 0.8)", {"TOI-270 b", "TOI-270 c", "TOI-270 d"} <= names and all(s.ml["median"] > 0.8 for s in res.found), ", ".join(f"{s.known['name'] if s.known else s.period}: {s.ml['median']}" for s in res.found))
    check("no peak is left above SNR 7.1 once the three planets are out", not left and max(away) < 7.1, f"strongest {max(away):.1f}")
elif left:
    print("worth a look: " + ", ".join(f"{q['period']:.4f} d (SNR {q['snr_left']} once the signals are out)" for q in left))

out = None if args.no_figures else figures_wanted()
if out and res.found:
    import matplotlib.pyplot as plt
    sp, stem, colors = res.spectrum, (lc.target or args.name).replace(" ", "_"), ["#0b6fb8", "#d1570f", "#2a8f4f", "#8a4fbf", "#b8a40b"]
    # the light curve as the search saw it: flattened, the found transits masked from the trend
    t, f, _ = lc.flattened(signals=[{"per": s.period, "t0": s.t0, "dur": s.duration_hours / 24} for s in res.found])
    tb, ppm = t - 2457000, (f - 1) * 1e6

    # figure 1: the periodogram, the photometry with every transit marked, and the score of each transit under it
    fig, (a, b, c) = plt.subplots(3, 1, figsize=(10, 9.5), gridspec_kw={"height_ratios": [1, 1.15, 0.85]})
    a.plot(sp["periods"], sp["snr"], lw=0.7, color="#b9bfcc", label="periodogram")
    a.plot(sp["periods"], sp["snr_clean"], lw=0.7, color="#30384c", label="aliases of the signals removed")
    for k, s in enumerate(res.found):
        a.axvline(s.period, color=colors[k % 5], lw=0.8, ls="--")
    a.set_xscale("log"); a.set_xlabel("Period (d)"); a.set_ylabel("SNR"); a.legend(frameon=False, fontsize=8)
    a.set_title(f"{lc.target}: transit search", fontsize=10, loc="left")
    b.plot(tb, ppm, ".", ms=1, color="#c4c9d4", rasterized=True, label="flattened flux")
    for k, s in enumerate(res.found):
        ph = (t - s.t0 + 0.5 * s.period) % s.period - 0.5 * s.period
        inside = np.abs(ph) < 0.5 * s.duration_hours / 24
        b.plot(tb[inside], ppm[inside], ".", ms=2.5, color=colors[k % 5], rasterized=True, label=f"signal {k + 1}: {s.period:.3f} d, {s.depth_ppm:.0f} ppm")
    lo = -1.6 * max(s.depth_ppm for s in res.found)
    b.set_ylim(lo, -0.9 * lo); b.set_ylabel("Flux − 1 (ppm)"); b.legend(frameon=False, fontsize=8, ncol=4, loc="upper left", markerscale=3)
    b.set_title(f"{lc.target}: the photometry, in-transit points coloured by signal", fontsize=10, loc="left")
    for k, s in enumerate(res.found):
        tc, sc = np.array([q["tc"] for q in s.ml["transits"]]) - 2457000, np.array([q["score"] for q in s.ml["transits"]])
        c.vlines(tc, 0, sc, color=colors[k % 5], lw=0.6, alpha=0.5)
        c.plot(tc, sc, "o", ms=4.5, color=colors[k % 5], label=f"signal {k + 1}" + ("" if s.ml["scorable"] else f" (one transit at SNR {s.ml['transit_snr']}: shallow)"))
    c.axhline(0.5, color="#888", lw=0.6, ls=":")
    c.set_ylim(-0.05, 1.3); c.set_xlim(b.get_xlim()); c.set_xlabel("Time (BJD_TDB − 2457000)"); c.set_ylabel("Event network score")
    c.legend(frameon=False, fontsize=8, ncol=3, loc="upper left")
    c.set_title(f"{lc.target}: the event network's score of each transit above", fontsize=10, loc="left")
    fig.tight_layout()
    fig.savefig(out / f"{stem}_network.png", dpi=200, facecolor="white")

    # figure 2: every transit, from the best score to the worst
    every = sorted(((q["score"], k, q) for k, s in enumerate(res.found) for q in s.ml["transits"]), key=lambda x: -x[0])
    ncol = 6
    nrow = -(-len(every) // ncol)
    fig, axes = plt.subplots(nrow, ncol, figsize=(12, 1.75 * nrow + 0.9), sharey=True, squeeze=False)
    for ax in axes.ravel()[len(every):]:
        ax.axis("off")
    for ax, (score, k, q) in zip(axes.ravel(), every):
        s = res.found[k]
        dur = s.duration_hours / 24
        w = np.abs(t - q["tc"]) < 3 * dur
        x, y = (t[w] - q["tc"]) * 24, ppm[w]
        ax.plot(x, y, ".", ms=2, color="#b9bfcc", rasterized=True)
        edges = np.linspace(-3 * s.duration_hours, 3 * s.duration_hours, 19)
        idx = np.digitize(x, edges) - 1
        mid = [(0.5 * (edges[i] + edges[i + 1]), y[idx == i].mean()) for i in range(18) if (idx == i).sum() >= 3]
        if mid:
            ax.plot(*zip(*mid), "o-", ms=2.5, lw=0.8, color=colors[k % 5])
        ax.axvspan(-0.5 * s.duration_hours, 0.5 * s.duration_hours, color=colors[k % 5], alpha=0.08, lw=0)
        ax.axhline(-s.depth_ppm, color=colors[k % 5], lw=0.5, ls=":")
        ax.set_xlim(-3 * s.duration_hours, 3 * s.duration_hours); ax.set_ylim(lo, -0.9 * lo)
        ax.set_title(f"{score:.2f}   signal {k + 1}, epoch {q['epoch']}", fontsize=7.5, color=colors[k % 5], pad=2)
        ax.tick_params(labelsize=6.5)
    for ax in axes[:, 0]:
        ax.set_ylabel("Flux − 1 (ppm)", fontsize=7.5)
    for ax in axes[-1]:
        ax.set_xlabel("Time from mid-transit (h)", fontsize=7.5)
    fig.suptitle(f"{lc.target}: every transit by the event network's score, best to worst (±3 durations; points, and bins of a third of a duration; dotted: the fitted depth)\n"
                 + "   ".join(f"signal {k + 1}: {s.period:.3f} d, {s.depth_ppm:.0f} ppm, one transit at SNR {s.ml['transit_snr']}" for k, s in enumerate(res.found)), fontsize=9, x=0.01, y=0.995, va="top", ha="left")
    fig.tight_layout(rect=(0, 0, 1, 1 - 0.55 / (1.75 * nrow + 0.9)))
    fig.savefig(out / f"{stem}_transits_ranked.png", dpi=200, facecolor="white")

    # figure 3: signal 1 folded at a third of its period (top) and at its period (bottom): all epochs, then every third
    # epoch on its own. At a wrong period the dip is in one set of epochs only; at the right one, in all three. Each
    # panel's title has the event network's score of the transits in it (the median, 0 to 1).
    s = res.found[0]
    fig, axes = plt.subplots(2, 4, figsize=(12, 5.4), sharey=True)
    for row, (per, label, scored) in enumerate([(s.period / 3, f"shown at P/3 = {s.period / 3:.3f} d", third.ml["transits"]), (s.period, f"shown at P = {s.period:.3f} d", s.ml["transits"])]):
        ep = np.round((t - s.t0) / per).astype(int)
        hrs = (t - s.t0 - ep * per) * 24
        w = np.abs(hrs) < 3 * s.duration_hours
        e0 = int(ep.min())                                                    # the first epoch with data is "the 1st"
        qe = np.array([int(round((q["tc"] - s.t0) / per)) - e0 for q in scored])
        qs = np.array([q["score"] for q in scored])
        sets = [(w, np.ones(qe.size, bool), "all epochs")] + [(w & ((ep - e0) % 3 == m), qe % 3 == m, f"epochs {m + 1}, {m + 4}, {m + 7}, …") for m in range(3)]
        for col, (sel, which, name) in enumerate(sets):
            ax = axes[row, col]
            ax.plot(hrs[sel], ppm[sel], ".", ms=1.5, color="#b9bfcc", rasterized=True)
            edges = np.linspace(-3 * s.duration_hours, 3 * s.duration_hours, 25)
            idx = np.digitize(hrs[sel], edges) - 1
            mid = [(0.5 * (edges[i] + edges[i + 1]), ppm[sel][idx == i].mean()) for i in range(24) if (idx == i).sum() >= 3]
            ax.plot(*zip(*mid), "o-", ms=2.5, lw=0.9, color=colors[0], label="binned")
            score = f"transit score {np.median(qs[which]):.2f} (median of {int(which.sum())})" if which.any() else "no transit scored"
            ax.set_ylim(lo, -0.9 * lo); ax.set_title(f"{name}\n{score}", fontsize=8.5)
            if col == 0:
                ax.set_ylabel("Flux − 1 (ppm)"); ax.legend(frameon=False, fontsize=7, loc="lower left")
                ax.text(-0.14, 1.34, label, transform=ax.transAxes, fontsize=10, fontweight="bold", ha="left").set_in_layout(False)
            if row == 1:
                ax.set_xlabel("Time from mid-transit (h)")
    fig.suptitle(f"{lc.target}: signal 1 folded at a third of its period and at its period", fontsize=10, x=0.01, ha="left")
    fig.tight_layout(rect=(0, 0, 1, 0.93), h_pad=4.2)
    fig.savefig(out / f"{stem}_alias_views.png", dpi=200, facecolor="white")
check.finish()
