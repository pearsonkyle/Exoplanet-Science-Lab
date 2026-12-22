# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for src/core/timesources.js: HJD_TDB -> BJD_TDB with astropy (independent of the site's own light-time
code). Run: .venv-sed/bin/python -I test/make_timing_reference.py  -> test/timing_reference.json"""
import json, os
import numpy as np
from astropy.time import Time
from astropy.coordinates import SkyCoord, EarthLocation
import astropy.units as u

geo = EarthLocation.from_geocentric(0, 0, 0, unit=u.m)   # times of these catalogues are geocentric before the correction
cases = [(2455000.123456, 97.6366, 29.6723), (2456789.5, 280.0, -45.0), (2458321.75, 10.0, 80.0), (2454400.2, 200.0, 0.0)]
out = []
for hjd, ra, dec in cases:
    c = SkyCoord(ra * u.deg, dec * u.deg)
    jd = Time(hjd, format='jd', scale='tdb', location=geo)
    for _ in range(3):   # JD = HJD - heliocentric light time at JD
        jd = Time(hjd, format='jd', scale='tdb', location=geo) - jd.light_travel_time(c, kind='heliocentric')
        jd = Time(jd.jd, format='jd', scale='tdb', location=geo)
    bjd = jd + jd.light_travel_time(c, kind='barycentric')
    out.append({'hjd_tdb': hjd, 'ra': ra, 'dec': dec, 'bjd_tdb': float(bjd.tdb.jd1) + float(bjd.tdb.jd2)})
here = os.path.dirname(os.path.abspath(__file__))
json.dump({'about': 'HJD_TDB -> BJD_TDB, astropy ' + __import__('astropy').__version__ + ', geocentric', 'cases': out}, open(os.path.join(here, 'timing_reference.json'), 'w'), indent=1)
for o in out: print(o, (o['bjd_tdb'] - o['hjd_tdb']) * 86400, 's')
