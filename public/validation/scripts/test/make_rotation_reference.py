"""Reference values for test/rotation.test.mjs (Gaia DR4 rotation and variability, src/core/rotation.js).

    .venv-sed/bin/python -I test/make_rotation_reference.py      (numpy, astropy)

Independent of the JavaScript, from the same epoch rows (test/fixtures/gaia-dr4/, written by
tools/rotation/build_rotation.mjs --fixtures from Gaia DR4's bulk repository):

1. The light curve per band with the rule of rotation.js written again in numpy: finite positive flux and error,
   g_n_obs > 0 for G, BP/RP without phot_ccd_proc_flags bit 13, kept within 6 robust deviations (1.4826 MAD, at least
   3 median errors) of the median; errors 2.5/ln10 sigma_F/F; times BJD(TCB) - 2455197.5 -> TDB by astropy.time.
2. Each 300-day window's weighted mean taken out; astropy's LombScargle (floating mean, standard normalisation) per
   band (method 'cython': exact; astropy's default on a regular grid is the approximate 'fast' one) on the grid 1/60 to 1/0.2 per day in steps of 1/(10 x span of G); the three bands' periodograms averaged; the
   period of the highest peak; Baluev's FAP of G's periodogram there (astropy false_alarm_probability).
3. Per band: rms = sqrt(max(0, (1.4826 MAD)^2 - median err^2)), the 5th-95th percentile range, and the peak-to-peak
   of the least-squares sinusoid at the period (astropy's LombScargle.model_parameters).
4. Literature periods from dense light curves (each paper's value), to which test and validation.md compare.
"""
import json
import pathlib

import numpy as np
from astropy.time import Time
from astropy.timeseries import LombScargle

HERE = pathlib.Path(__file__).parent
FIX = HERE / 'fixtures' / 'gaia-dr4'
CLIP, WINDOW, PMIN, PMAX, OVERSAMPLE = 6.0, 300.0, 0.2, 60.0, 10

LITERATURE = {
    'HD 189733': [11.953, 0.009, 'Henry & Winn 2008, AJ 135, 68 (ground photometry, 3 seasons)'],
    'AU Mic': [4.863, 0.010, 'Plavchan et al. 2020, Nature 582, 497 (TESS, SuperWASP)'],
    'V1298 Tau': [2.865, 0.012, 'David et al. 2019, AJ 158, 79 (K2)'],
    'TOI-837': [3.004, 0.053, 'Bouma et al. 2020, AJ 160, 239 (TESS)'],
    'Kepler-17': [11.89, 0.15, 'Desert et al. 2011, ApJS 197, 14 (Kepler)'],
    'CoRoT-2': [4.522, 0.024, 'Lanza et al. 2009, A&A 493, 193 (CoRoT)'],
    'K2-33': [6.29, 0.17, 'Mann et al. 2016, AJ 152, 61 (K2, MEarth)'],
    'WASP-10': [11.91, 0.05, 'Smith et al. 2009, MNRAS 398, 1827 (ground photometry)'],
}


def band(rows, b):
    t, m, e = [], [], []
    for r in rows:
        time, F, dF, mag = r.get(f'{b}_obs_time'), r.get(f'{b}_flux'), r.get(f'{b}_flux_error'), r.get(f'{b}_mag')
        if time is None or F is None or dF is None or mag is None:
            continue
        if not (np.isfinite(time) and np.isfinite(F) and np.isfinite(dF) and np.isfinite(mag) and F > 0 and dF > 0):
            continue
        if b == 'g' and not (r.get('g_n_obs') or 0) > 0:
            continue
        flags = r.get('phot_ccd_proc_flags') or []
        fl = flags[10] if b == 'bp' and len(flags) > 10 else flags[11] if b == 'rp' and len(flags) > 11 else 0
        if (fl or 0) & (1 << 13):
            continue
        t.append(time), m.append(mag), e.append(2.5 / np.log(10) * dF / F)
    t, m, e = np.array(t), np.array(m, dtype=float), np.array(e, dtype=float)
    med = np.median(m)
    s = max(1.4826 * np.median(np.abs(m - med)), 3 * np.median(e))
    k = np.abs(m - med) <= CLIP * s
    t, m, e = t[k], m[k], e[k]
    o = np.argsort(t)
    tdb = Time(t[o] + 2455197.5, format='jd', scale='tcb').tdb.jd
    return tdb, m[o], e[o], int((~k).sum())


def detrend(t, y, e):
    out = np.empty_like(y)
    k = np.floor((t - t[0]) / WINDOW)
    for w in np.unique(k):
        s = k == w
        out[s] = y[s] - np.average(y[s], weights=1 / e[s] ** 2)
    return out


def main():
    stars = json.loads((FIX / 'stars.json').read_text())['stars']
    out = {}
    for name, s in stars.items():
        rows = json.loads((FIX / s['file']).read_text())['rows']
        L = {B: band(rows, B.lower()) for B in ('G', 'BP', 'RP')}
        tG = L['G'][0]
        span = tG[-1] - tG[0]
        df = 1 / (OVERSAMPLE * span)
        f = 1 / PMAX + df * np.arange(int(np.floor((1 / PMIN - 1 / PMAX) / df)) + 1)
        use = [B for B in ('G', 'BP', 'RP') if len(L[B][0]) >= 20]
        per = {}
        for B in use:
            t, m, e, _ = L[B]
            per[B] = LombScargle(t, detrend(t, m, e), e, fit_mean=True, center_data=True).power(f, normalization='standard', method='cython')
        avg = np.mean([per[B] for B in use], axis=0)
        i = int(np.argmax(avg))
        P = 1 / f[i]
        tG, mG, eG, _ = L['G']
        lsG = LombScargle(tG, detrend(tG, mG, eG), eG, fit_mean=True, center_data=True)
        fap = float(lsG.false_alarm_probability(per['G'][i], method='baluev', maximum_frequency=f[-1], minimum_frequency=f[0]))
        var = {}
        for B in ('G', 'BP', 'RP'):
            t, m, e, rej = L[B]
            sd = 1.4826 * np.median(np.abs(m - np.median(m)))
            rms = float(np.sqrt(max(0.0, sd ** 2 - np.median(e) ** 2)))
            th = LombScargle(t, detrend(t, m, e), e, fit_mean=True, center_data=True).model_parameters(1 / P)
            var[B] = {'n': int(len(t)), 'rejected_by_clip': rej, 'rms': rms, 'ptp': float(np.percentile(m, 95) - np.percentile(m, 5)),
                      'ptp_fit': float(2 * np.hypot(th[1], th[2])), 'median': float(np.median(m)), 't0': float(t[0]), 't_last': float(t[-1])}
        # spot checks of the periodogram itself: G's power at five frequencies, and the averaged power at its peak
        pick = [0, len(f) // 7, len(f) // 3, len(f) // 2, len(f) - 1]
        out[name] = {'dr4': s['dr4'], 'nfreq': int(len(f)), 'period': float(P), 'power': float(avg[i]), 'fap_g': fap,
                     'g_power_at': [[float(f[j]), float(per['G'][j])] for j in pick], 'bands': use, 'variability': var,
                     'dr4_period': (s.get('rotation') or {}).get('best_rotation_period'), 'literature': LITERATURE.get(name)}
        lit = LITERATURE.get(name)
        print(f"{name:10s} P = {P:8.3f} d  FAP(G) = {fap:.1e}  lit = {lit[0] if lit else '-'}  rms G/BP/RP = "
              + '/'.join(f"{1e3 * var[B]['rms']:.1f}" for B in ('G', 'BP', 'RP')) + ' mmag')
    (HERE / 'rotation_reference.json').write_text(json.dumps({'source': 'test/make_rotation_reference.py (numpy, astropy ' + __import__('astropy').__version__ + ')', 'stars': out}, indent=1))


if __name__ == '__main__':
    main()
