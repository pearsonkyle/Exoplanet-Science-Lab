# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
# Independent reference for the eccentric layers of the TTV look-up table (src/core/ttvtable.js, ttvCell with eOut):
# REBOUND (IAS15) integrates the same three bodies from the same elements and its mid-transit times of the inner
# planet are written to test/ttvecc_reference.json. test/ttvtable.test.mjs reduces them with twoTermFit and compares
# the amplitude and the periods with the cell's (Wisdom-Holman, 20 steps per orbit).
#
#   .venv-nbody/bin/python test/make_ttvecc_reference.py        (rebound, numpy; about a minute)
#
# The systems are in the cell's units: a star of 1 solar mass, the inner planet at 10 d with its first transit at
# t = 5 d, the companion's conjunction a quarter of its orbit later, periastron at omega = 90 deg, both edge-on.
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_nbody_reference import transit_times
import rebound

MSUN_MJUP = 1047.5655   # the table's constant
CASES = [  # q_in, q_out (fractions of the star), period ratio, companion eccentricity
    (3e-4, 4e-4, 3.921, 0.36),   # WASP-148-like: near 4:1, an eccentric giant
    (3e-5, 1e-4, 2.7, 0.2),
    (3e-5, 3e-5, 1.7, 0.1),
    (3e-4, 1e-3, 3.3, 0.3),
    (3e-5, 1e-4, 2.7, 0.0),      # the circular cell, as a control
]
P, T0, ORBITS = 10.0, 5.0, 400
out = {'rebound': rebound.__version__, 'integrator': 'ias15', 'P': P, 't0': T0, 'orbits': ORBITS, 'phase': 0.25, 'omega': 90, 'cases': []}
for q_in, q_out, ratio, e in CASES:
    system = {'mstar': 1.0, 'epoch': T0, 'planets': [
        {'per': P, 'tmid': T0, 'ecc': 0.0, 'omega': 90.0, 'inc': 90.0, 'mplanet': q_in * MSUN_MJUP},
        {'per': P * ratio, 'tmid': T0 + 0.25 * P * ratio, 'ecc': e, 'omega': 90.0, 'inc': 90.0, 'mplanet': q_out * MSUN_MJUP}]}
    tt, _ = transit_times(system, T0 + (ORBITS + 0.5) * P, 'conjunction')
    out['cases'].append({'q_in': q_in, 'q_out': q_out, 'ratio': ratio, 'ecc': e, 'times': [round(t, 9) for t in tt[0]]})
    print(f'ratio {ratio}, e {e}: {len(tt[0])} transits')
json.dump(out, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ttvecc_reference.json'), 'w'))
