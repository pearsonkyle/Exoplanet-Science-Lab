# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for src/core/transitsearch.js: astropy's BoxLeastSquares (Kovacs et al. 2002, as implemented by
astropy.timeseries) on the synthetic light curve of test/transitsearch_data.mjs (BOX_CASE: one 27-d sector, 2-min
cadence, white noise 1000 ppm, a 1000 ppm box transit of 2.5 h every 3.7 d).
Run: node test/transitsearch_data.mjs > /tmp/box.csv && .venv-sed/bin/python -I test/make_transitsearch_reference.py /tmp/box.csv
-> test/transitsearch_reference.json"""
import json, os, sys
import numpy as np
from astropy.timeseries import BoxLeastSquares

d = np.loadtxt(sys.argv[1], delimiter=',', skiprows=1)
t, f = d[:, 0], d[:, 1]
sigma = 1.4826 * np.median(np.abs(np.diff(f) - np.median(np.diff(f)))) / np.sqrt(2)   # as transitsearch.js: first differences
bls = BoxLeastSquares(t, f, dy=np.full_like(f, sigma))
periods = np.exp(np.linspace(np.log(1.0), np.log(13.0), 200000))
res = bls.power(periods, [1.5 / 24, 2.0 / 24, 2.5 / 24, 3.0 / 24, 3.5 / 24], objective='snr', oversample=20)
i = int(np.argmax(res.power))
st = bls.compute_stats(res.period[i], res.duration[i], res.transit_time[i])
# the depth's white-noise SNR at the true box, for the analytic comparison
true = bls.compute_stats(3.7, 2.5 / 24, 1.3)
out = {
    'source': 'astropy.timeseries.BoxLeastSquares %s, objective snr, 200000 log-spaced periods 1-13 d, durations 1.5-3.5 h' % __import__('astropy').__version__,
    'sigma': float(sigma), 'n': int(len(t)),
    'best': {'period': float(res.period[i]), 'duration': float(res.duration[i]), 't0': float(res.transit_time[i]), 'depth': float(res.depth[i]),
             'depth_err': float(res.depth_err[i]), 'depth_snr': float(res.depth_snr[i]), 'transits': int(np.sum(st['per_transit_count'] > 0))},
    'at_truth': {'depth': float(true['depth'][0]), 'depth_err': float(true['depth'][1])},
}
json.dump(out, open(os.path.join(os.path.dirname(__file__), 'transitsearch_reference.json'), 'w'), indent=1)
print(json.dumps(out, indent=1))
