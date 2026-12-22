# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""End to end on open TESS candidates, through the Python package (the same core as the page and the MCP tools):
MAST light curves -> esl.transit_search(network=True) -> what is found against the TOIs' ephemerides, the event
network's scores, the alias network's reading, and what is left in the periodogram once the signals are out.

    .venv-py/bin/python tools/ml/toi_e2e.py [--hosts 12] [--sectors 3]     (network: MAST; a few minutes)

The hosts: TOIs the TFOP working group lists as planet candidates (PC), brighter than Tmag 10.5, periods 1 to 12 d,
depths 300 to 5000 ppm; first the stars with two or more such candidates, then single ones, newest TOI first.
Writes tools/ml/toi_e2e.json.
"""
import argparse
import json
import time
from pathlib import Path

import numpy as np

import esl

REPO = Path(__file__).resolve().parents[2]
ap = argparse.ArgumentParser()
ap.add_argument("--hosts", type=int, default=12)
ap.add_argument("--sectors", type=int, default=3)
args = ap.parse_args()

T = json.loads((REPO / "public/catalog-table/toi.json").read_text())
C = [c[0] for c in T["columns"]]
v = lambda x: x[0] if isinstance(x, list) else x
rows = [dict(zip(C, r)) for r in T["rows"]]
disp = lambda r: None if r["tfopwg_disp"] is None else (T["strs"]["tfopwg_disp"] if isinstance(T["strs"], dict) else T["strs"])[r["tfopwg_disp"]]
pc = [r for r in rows if disp(r) == "PC" and v(r["st_tmag"]) and v(r["st_tmag"]) < 10.5 and v(r["pl_orbper"]) and 1 < v(r["pl_orbper"]) < 12 and v(r["pl_trandep"]) and 300 < v(r["pl_trandep"]) < 5000]
by = {}
for r in pc:
    by.setdefault(r["tid"], []).append(r)
multi = sorted((t for t in by if len(by[t]) >= 2), key=lambda t: -max(r["toi"] for r in by[t]))
single = sorted((t for t in by if len(by[t]) == 1), key=lambda t: -by[t][0]["toi"])
hosts = multi[: args.hosts // 2] + single[: args.hosts - min(len(multi), args.hosts // 2)]
print(f"{len(pc)} candidates on {len(by)} stars qualify ({len(multi)} stars with two or more); searching {len(hosts)}")

out = []
for tic in hosts:
    row = {"tic": tic, "tois": [{"toi": r["toi"], "period": v(r["pl_orbper"]), "depth_ppm": v(r["pl_trandep"])} for r in by[tic]]}
    t0 = time.time()
    try:
        lc = esl.tess_light_curves(tic=tic, max_sectors=args.sectors)
        res = esl.transit_search(lc, network=True)
    except Exception as err:  # noqa: BLE001 - a star MAST cannot serve is reported, not fatal
        row["error"] = str(err)[:200]
        print(f"TIC {tic}: {row['error']}")
        out.append(row)
        continue
    sp = res.spectrum
    away = lambda y: max((s for p, s in zip(sp["periods"], y) if all(abs(p / f.period - 1) > 0.02 for f in res.found)), default=0)
    row.update(sectors=lc.sectors, points=res.points, white_ppm=res.noise["white_ppm"], seconds=round(time.time() - t0),
               found=[{"period": s.period, "t0": s.t0, "depth_ppm": s.depth_ppm, "snr": s.snr, "snr_robust": s.snr_robust, "transits": s.transits, "verdict": s.verdict, "flags": s.flags,
                       "known": s.known, "score_median": s.ml["median"], "scores_under_half": s.ml["doubtful"], "transit_snr": s.ml["transit_snr"], "scorable": s.ml["scorable"], "alias_network": s.ml.get("alias")} for s in res.found],
               known=[{"name": k.get("name"), "period": k.get("period"), "snr": k.get("snr"), "verdict": k.get("verdict")} for k in res.known],
               periodogram={"method": sp.get("clean_method"), "alias_peaks": len(sp.get("aliases", [])), "strongest_other_before": away(sp["snr"]), "strongest_other_after": away(sp["snr_clean"]),
                            "left": [q for q in sp["peaks"] if q["is"] == "unexplained" and q.get("snr_left", 0) >= 7.1]})
    out.append(row)
    print(f"\nTIC {tic} ({lc.target}), sectors {lc.sectors}, {res.noise['white_ppm']:.0f} ppm; TOIs: " + ", ".join(f"{r['toi']} {v(r['pl_orbper']):.4f} d {v(r['pl_trandep']):.0f} ppm" for r in by[tic]))
    for s in res.found:
        al = s.ml.get("alias") or {}
        print(f"   found P {s.period:.5f} d, {s.depth_ppm:.0f} ppm, SNR {s.snr:.1f} (robust {s.snr_robust:.1f}), {s.transits} transits: {s.verdict}; " + (f"{s.known['name']}" + ("" if s.known["ratio"] == "1" else f" × {s.known['ratio']}") if s.known else "NOT A TOI") +
              f"; scores median {s.ml['median']:.2f}, {s.ml['doubtful']} under 0.5; alias network {al.get('true_period')} ({al.get('p')})" + (f" [{'; '.join(s.flags)}]" if s.flags else ""))
    for k in res.known:
        if not any(s.known and s.known["name"] == k.get("name") for s in res.found):
            print(f"   not found: {k.get('name')} (P {k.get('period')}): at its ephemeris SNR {k.get('snr')}, {k.get('verdict')}")
    print(f"   periodogram: strongest peak away from the signals {row['periodogram']['strongest_other_before']:.1f} -> {row['periodogram']['strongest_other_after']:.1f} ({row['periodogram']['alias_peaks']} alias peaks)")

ok = [r for r in out if "found" in r]
ntoi = sum(len(r["tois"]) for r in ok)
hit = sum(1 for r in ok for f in r["found"] if f["known"] and f["known"]["ratio"] == "1")
alias = sum(1 for r in ok for f in r["found"] if f["known"] and f["known"]["ratio"] != "1")
new = [(r["tic"], f) for r in ok for f in r["found"] if not f["known"]]
summary = {"hosts": len(ok), "failed": len(out) - len(ok), "tois": ntoi, "found_at_the_toi_period": hit, "found_at_a_ratio": alias, "signals_not_a_toi": len(new)}
print("\n" + json.dumps(summary))
(REPO / "tools/ml/toi_e2e.json").write_text(json.dumps({"built": time.strftime("%Y-%m-%d"), "summary": summary, "stars": out}, indent=1))
