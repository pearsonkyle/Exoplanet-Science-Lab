# SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
"""Reference for TCB -> TDB (src/core/timescale.js tcbToTdb) from astropy (ERFA's dtdb-free linear relation):

    .venv-phot/bin/python -I test/make_tcb_reference.py

Writes test/tcb_reference.json: JD_TCB and the same instant's JD_TDB (two-part, so no precision is lost), over Gaia
DR4's span (2014-2020) and around it.
"""
import json
from pathlib import Path

import astropy
from astropy.time import Time

JD = [2443144.5003725, 2451545.0, 2456863.94, 2457936.875, 2458000.123456, 2458869.4177, 2461000.5]
rows = []
for jd in JD:
    t = Time(jd, format='jd', scale='tcb').tdb
    tcb = Time(jd, format='jd', scale='tcb')
    rows.append({'jd_tcb': jd, 'tdb_jd1': t.jd1, 'tdb_jd2': t.jd2, 'tcb_minus_tdb_s': ((tcb.jd1 - t.jd1) + (tcb.jd2 - t.jd2)) * 86400})
Path(__file__).with_name('tcb_reference.json').write_text(json.dumps({'made_by': 'test/make_tcb_reference.py', 'astropy': astropy.__version__, 'rows': rows}, indent=1))
print(len(rows), 'instants')
