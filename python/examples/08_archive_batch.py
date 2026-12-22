# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""A batch over planets: catalogue values, every public radial-velocity archive, one fit each, one table.

For each planet: ``esl.lookup`` gives the star and orbit with wide priors, ``esl.find_radial_velocities`` the
velocities of every archive (HIRES, HARPS, Lick through VizieR and ESO; DACE, CARMENES, Gaia DR4 and the NASA
archive's curves from the site's copies) with each exposure counted once, and a Keplerian fit of period, mid-transit
time, planet mass, eccentricity (as sqrt(e) cos w, sqrt(e) sin w) and one jitter per instrument. Each planet gets a folder with the velocities (CSV, with papers and
credits), the fitted session (opens in the web application) and a Markdown report; ``summary.csv`` has one row each.

    python 08_archive_batch.py "51 Peg b" "HD 189733 b" "GJ 436 b" --out batch_rv --nlive 200

A planet that fails (not in the catalogue, too few velocities) is reported in the table and the batch goes on.
Run again with the same --out: planets already done are skipped (delete a folder to redo it).

With no names it checks itself offline: GJ 436 b from the site's own copies (CARMENES DR1 and the NASA archive's
curves), against Trifonov et al. 2018 (A&A 609, A117): K = 17.38 m/s, e = 0.152.
"""
import argparse
import csv
import json
import sys
import time
from pathlib import Path

import esl
from esl import Prior, Use

FIELDS = ["planet", "status", "seconds", "archives", "sets", "points", "per_d", "per_err", "K_ms", "K_err", "ecc", "ecc_err", "mplanet_mjup", "mplanet_err",
          "ln_Z", "converged", "credits", "message"]


def slug(name: str) -> str:
    return "".join(c if c.isalnum() else "_" for c in name.lower()).strip("_")


def prior_of(planet, key, fallback):
    p = (planet.model_extra or {}).get("suggested_priors", {}).get(key)
    return Prior(type=p["type"], a=p["a"], b=p["b"]) if p else fallback


def fit_one(name: str, out: Path, nlive: int, min_points: int, sources=None) -> dict:
    row = {"planet": name, "status": "failed"}
    t0 = time.time()
    try:
        cat = esl.lookup(name, use="rv")
        if cat is None:
            raise ValueError("not in the catalogue snapshot")
        s = cat.session
        found = esl.find_radial_velocities(ra=cat.ra, dec=cat.dec, pmra=cat.pmra, pmdec=cat.pmdec, sources=sources)
        found.name = cat.host
        sets = found.pick(min_points=min_points)
        row["archives"] = ";".join(sorted({x.source["source"] for x in sets}))
        row["sets"], row["points"] = len(sets), sum(len(x.time) for x in sets)
        row["credits"] = len(found.credits())
        if row["points"] < 10:
            raise ValueError(f"{row['points']} unique velocities: too few to fit")
        out.mkdir(parents=True, exist_ok=True)
        found.to_csv(out / "velocities.csv", min_points=min_points)

        # the planet that was named, alone (others of the system stay at their catalogue values only if listed)
        letter = cat.planet.split()[-1] if cat.planet else s.planets[0].letter
        s.planets = [p for p in s.planets if p.letter == letter] or s.planets[:1]
        p = s.planets[0]
        s.data.radial_velocity = sets
        s.kepler = True
        s.fit.use = Use(lc=False, rv=True, timing=False)
        s.fit.free = []
        per, tmid = p.parameters.per, p.parameters.tmid
        s.free("per", prior_of(p, "per", Prior.uniform(per * 0.99, per * 1.01)))
        s.free("tmid", prior_of(p, "tmid", Prior.uniform(tmid - 0.1 * per, tmid + 0.1 * per)))
        s.free("mplanet", Prior.uniform(0, max(5 * (p.parameters.mplanet or 1), 0.1)))
        # eccentric orbits: a circular fit of an eccentric planet biases K (GJ 436 b, e = 0.15: 2 sigma low). Uniform
        # priors on sqrt(e) cos w and sqrt(e) sin w are uniform in e and w; e < 0.8 keeps periastron outside the star
        s.free("secosw", Prior.uniform(-0.9, 0.9)).free("sesinw", Prior.uniform(-0.9, 0.9))
        for k in range(1, len(sets) + 1):
            s.free(f"jit@rv{k}", Prior.uniform(0, 100))
        s.fit.sampler.nlive = nlive

        r = s.run()
        r.save(out / "session.json")
        (out / "report.md").write_text(r.to_markdown(session_file="session.json"), encoding="utf-8")
        res = r.result
        err = lambda q: 0.5 * (q.plus + q.minus)  # noqa: E731
        row["per_d"], row["per_err"] = res["per"].median, err(res["per"])
        row["mplanet_mjup"], row["mplanet_err"] = res["mplanet"].median, err(res["mplanet"])
        for key, a, b in (("K", "K_ms", "K_err"), ("ecc", "ecc", "ecc_err")):
            q = res.derived.get(key)
            if q:
                row[a], row[b] = q.median, err(q)
        row["ln_Z"], row["converged"] = round(res.logZ, 2), res.converged
        row["status"] = "ok" if res.converged else "not converged"
    except Exception as e:  # noqa: BLE001 - one planet's failure is a row of the table
        row["message"] = str(e)[:300]
    row["seconds"] = round(time.time() - t0, 1)
    return row


def self_check(nlive: int) -> int:
    """GJ 436 b from the bundles only (no network): the fit must find Trifonov et al. 2018's orbit."""
    import tempfile
    ok = True

    def check(label, cond, info):
        nonlocal ok
        ok = ok and cond
        print(f"{'ok  ' if cond else 'FAIL'} {label}: {info}")

    with tempfile.TemporaryDirectory() as tmp:
        row = fit_one("GJ 436 b", Path(tmp) / "gj_436_b", nlive, 5, sources=["carmenes-dr1", "nea-literature"])
        check("GJ 436 b fitted from the site's copies", row["status"] == "ok", f"{row.get('status')}, {row.get('sets', 0)} sets, {row.get('points', 0)} points {row.get('message', '')}")
        if row["status"] == "ok":
            k, ke, e, ee = row["K_ms"], row["K_err"], row["ecc"], row["ecc_err"]
            check("K against Trifonov et al. 2018 (17.38 m/s)", abs(k - 17.38) < 3 * (ke + 0.16), f"{k:.2f} +- {ke:.2f} m/s")
            check("e against Trifonov et al. 2018 (0.152)", abs(e - 0.152) < 3 * ee, f"{e:.3f} +- {ee:.3f}")
            check("velocities written with their papers and credits", "# Credit:" in (Path(tmp) / "gj_436_b" / "velocities.csv").read_text(), "velocities.csv")
    print("all checks passed" if ok else "some checks failed")
    return 0 if ok else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("planets", nargs="*", help="planet names; or --list FILE")
    ap.add_argument("--list", help="a text file with one planet name per line")
    ap.add_argument("--out", default="batch_rv", help="output folder (default batch_rv)")
    ap.add_argument("--nlive", type=int, default=200, help="live points per fit (default 200)")
    ap.add_argument("--min-points", type=int, default=5, help="leave out sets with fewer unique velocities (default 5)")
    ap.add_argument("--sources", help="only these archives, comma-separated ids (dace, carmenes-dr1, harps-rvbank2024, ...; default every archive)")
    ap.add_argument("--no-figures", action="store_true", help=argparse.SUPPRESS)   # the examples' common flag; this one draws none
    a = ap.parse_args(argv)
    names = list(a.planets) + ([l.strip() for l in Path(a.list).read_text().splitlines() if l.strip() and not l.startswith("#")] if a.list else [])
    if not names:
        sys.exit(self_check(a.nlive))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for i, name in enumerate(names, 1):
        folder = out / slug(name)
        done = folder / "row.json"
        if done.exists():
            rows.append(json.loads(done.read_text()))
            print(f"[{i}/{len(names)}] {name}: done before, skipped", file=sys.stderr)
            continue
        row = fit_one(name, folder, a.nlive, a.min_points, sources=a.sources.split(",") if a.sources else None)
        if row["status"] != "failed":
            folder.mkdir(parents=True, exist_ok=True)
            done.write_text(json.dumps(row))
        rows.append(row)
        print(f"[{i}/{len(names)}] {name}: {row['status']} in {row['seconds']} s ({row.get('sets', 0)} sets, {row.get('points', 0)} points){' - ' + row['message'] if row.get('message') else ''}", file=sys.stderr)
    with open(out / "summary.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    print(f"{sum(r['status'] == 'ok' for r in rows)} of {len(rows)} fitted; table in {out / 'summary.csv'}")
    return rows


if __name__ == "__main__":
    main()
