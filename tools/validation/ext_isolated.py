# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
# Runs one adapter from codes.py on one case in a process of its own, because some compiled kernels can take the
# interpreter down (PyAstronomy's occultnl does for small planets):  python ext_isolated.py <adapter name>  < case.json  > flux.json
import json, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, codes
c = json.load(sys.stdin)
y = codes.LC[sys.argv[1]](c, np.asarray(c['t'], float))
sys.stdout.write('\nRESULT ' + json.dumps(None if y is None else np.asarray(y, float).tolist()))
