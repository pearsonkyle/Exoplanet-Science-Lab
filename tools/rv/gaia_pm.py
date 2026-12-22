# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Gaia DR3 positions (epoch 2016.0) and proper motions for the stars of a radial-velocity bundle, from VizieR
I/355/gaiadr3 on the CfA mirror (CDS was down on 2026-12-06), so that bundleCone (src/core/rvsources.js) finds a fast
M dwarf from a position of any epoch.

    python3 -I tools/rv/gaia_pm.py stars.csv out.csv      # stars.csv: name, ra, dec (degrees, any epoch 1990-2035)

A star is matched to the brightest Gaia source (G < 16) whose track between 1990 and 2035 passes within 3″ of the given
position: a catalogue position at J2000 or at 2016.0 then finds the same source. Resumable (rows already in out.csv
are kept). Standard library only; four requests at a time.
"""
import csv
import math
import os
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

MIRRORS = ['https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?', 'https://vizier.idia.ac.za/viz-bin/asu-tsv?']
COLS = 'Source,RA_ICRS,DE_ICRS,pmRA,pmDE,Gmag'
EPOCH, TRACK, MATCH = 2016.0, (1990.0, 2035.0), 3.0


def query(ra, dec, radius):
    q = urllib.parse.urlencode({'-source': 'I/355/gaiadr3', '-c': f'{ra:.6f} {dec:+.6f}', '-c.rs': f'{radius:.0f}', '-out': COLS, '-out.max': '500', 'Gmag': '<16'})
    last = None
    for base in MIRRORS + MIRRORS[:1]:
        try:
            req = urllib.request.Request(base + q, headers={'User-Agent': 'esl-rv-bundle-builder'})
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.read().decode('utf-8', 'replace')
        except Exception as e:  # the next mirror
            last = e
    raise RuntimeError(f'no mirror answered: {last}')


def parse(text):
    rows, head = [], None
    for line in text.splitlines():
        if not line.strip() or line.startswith('#'):
            continue
        f = line.split('\t')
        if head is None:
            head = [x.strip() for x in f]
            continue
        if line.startswith('-') or not f[0].strip() or not f[0].strip()[0].isdigit():
            continue
        d = dict(zip(head, (x.strip() for x in f)))
        try:
            rows.append({k: float(d[k]) for k in ('RA_ICRS', 'DE_ICRS', 'Gmag')} | {'pmRA': float(d['pmRA'] or 0), 'pmDE': float(d['pmDE'] or 0), 'Source': d['Source']})
        except (ValueError, KeyError):
            continue
    return rows


def track_sep(ra, dec, s):
    """Arcseconds from (ra, dec) to the closest point of the source's track over TRACK (tangent plane)."""
    c0 = math.cos(math.radians(s['DE_ICRS']))
    dx = ((ra - s['RA_ICRS'] + 540) % 360 - 180) * c0 * 3600
    dy = (dec - s['DE_ICRS']) * 3600
    ux, uy = s['pmRA'] / 1000, s['pmDE'] / 1000
    yr = 0.0 if not (ux or uy) else min(TRACK[1] - EPOCH, max(TRACK[0] - EPOCH, (dx * ux + dy * uy) / (ux * ux + uy * uy)))
    return math.hypot(dx - ux * yr, dy - uy * yr)


def match(name, ra, dec):
    # a cone wide enough for 40 years of the fastest known star (Barnard's, 10.4″/yr) around any epoch's position
    for radius in (30, 420):
        rows = [s for s in parse(query(ra, dec, radius)) if track_sep(ra, dec, s) <= MATCH]
        if rows:
            s = min(rows, key=lambda x: x['Gmag'])
            return [name, f"{s['RA_ICRS']:.7f}", f"{s['DE_ICRS']:+.7f}", f"{s['pmRA']:.2f}", f"{s['pmDE']:.2f}", f"{s['Gmag']:.3f}", s['Source']]
    return None


def main(inp, out):
    done = {}
    if os.path.exists(out):
        with open(out) as fh:
            for r in csv.DictReader(fh):
                done[r['name']] = r
    with open(inp) as fh:
        todo = [r for r in csv.DictReader(fh) if r['name'] not in done]
    missing = []

    def one(r):
        try:
            return r['name'], match(r['name'], float(r['ra']), float(r['dec']))
        except Exception as e:
            return r['name'], e
    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(one, todo))
    write = not os.path.exists(out)
    with open(out, 'a', newline='') as fh:
        w = csv.writer(fh)
        if write:
            w.writerow(['name', 'ra', 'dec', 'pmra', 'pmdec', 'gmag', 'gaia_dr3'])
        for name, m in res:
            if isinstance(m, list):
                w.writerow(m)
            else:
                missing.append(f'{name} ({m})' if m else name)
    print(f'{len(done) + len(res) - len(missing)} stars with Gaia DR3 proper motions; not matched: {", ".join(missing) or "none"}', file=sys.stderr)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
