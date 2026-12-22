# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Positions of the stars of the NASA Exoplanet Archive's radial-velocity tables, from the Sesame name resolver
(SIMBAD, then NED and VizieR) on the CfA VizieR mirror (the CDS site was down on 2026-12-06).

Many of the tables are of stars without a known planet (the completeness samples), so the archive's host table does
not have them. Reads data-src/nea-rv/tbl/*.tbl (their \\STAR_ID), writes data-src/nea-rv/positions.csv
(star_id, ra, dec in ICRS J2000 degrees). Resumable; standard library only:

    python3 -I tools/rv/nea_positions.py
"""
import csv
import glob
import os
import re
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', '..', 'data-src', 'nea-rv')
SESAME = ['https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-oI/SNV?', 'https://cdsweb.u-strasbg.fr/cgi-bin/nph-sesame/-oI/SNV?']


def star_ids():
    out = set()
    for f in glob.glob(os.path.join(SRC, 'tbl', '*.tbl')):
        with open(f, encoding='utf-8', errors='replace') as fh:
            for line in fh:
                m = re.match(r'^\\STAR_ID\s*=\s*["\'](.*)["\']', line)
                if m:
                    out.add(m.group(1).strip().strip("'").strip())
                    break
    return sorted(out)


def resolve(name):
    for base in SESAME:
        try:
            req = urllib.request.Request(base + urllib.parse.quote(name), headers={'User-Agent': 'esl-rv-bundle-builder'})
            with urllib.request.urlopen(req, timeout=60) as r:
                txt = r.read().decode('utf-8', 'replace')
            m = re.search(r'^%J\s+([-+0-9.]+)\s+([-+0-9.]+)', txt, re.M)
            return (float(m.group(1)), float(m.group(2))) if m else None
        except Exception:  # the next mirror
            continue
    return None


def main():
    out = os.path.join(SRC, 'positions.csv')
    done = {}
    if os.path.exists(out):
        with open(out) as fh:
            for row in csv.DictReader(fh):
                done[row['star_id']] = (row['ra'], row['dec'])
    missing = []
    for n in star_ids():
        if n in done:
            continue
        p = resolve(n)
        if p:
            done[n] = p
        else:
            missing.append(n)
        time.sleep(0.2)
    with open(out, 'w', newline='') as fh:
        w = csv.writer(fh)
        w.writerow(['star_id', 'ra', 'dec'])
        for n in sorted(done):
            w.writerow([n, *done[n]])
    print(f'{len(done)} stars placed; not found: {", ".join(missing) or "none"}', file=sys.stderr)


if __name__ == '__main__':
    main()
