# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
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
5. Dense light curves (rotation.js segmentsFrom, acfPeriod, denseRotation) written again in numpy, astropy's
   LombScargle per segment: on two synthetic light curves made here (a TESS-like one with flares, gaps and masked
   transits; a ground-like one with a few points per night and nightly offsets), whose input is stored with the
   reference, and on the real segments in test/fixtures/dense-rotation/ (TESS PDCSAP, ZTF; written by
   tools/rotation/tess_rotation.mjs and ground_rotation.mjs --fixtures). Writes test/rotation_dense_reference.json.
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


# ---------------------------------------------------------------------------------------------- 5. dense light curves
DENSE = HERE / 'fixtures' / 'dense-rotation'


def jsround(x):
    return int(np.floor(x + 0.5))


def segments_from(parts, bin_=1 / 48, clip=4.0, min_bins=48, flare_window=0.5, origin=None):
    out = []
    for P in parts:
        t, f = np.asarray(P['t'], float), np.asarray(P['f'], float)
        ok = np.isfinite(t) & np.isfinite(f)
        if P.get('mask') is not None:
            ok &= ~np.asarray(P['mask'], bool)
        T, F = t[ok], f[ok]
        if len(T) < min_bins:
            continue
        m = np.median(F)
        o = T[0] if origin is None else origin
        k = np.floor((T - o) / bin_).astype(np.int64)
        edges = np.flatnonzero(np.diff(k)) + 1
        tb = np.array([g.mean() for g in np.split(T, edges)])
        fb = np.array([g.mean() for g in np.split(F, edges)]) / m
        d = np.diff(fb)
        sig = 1.4826 * np.median(np.abs(d - np.median(d))) / np.sqrt(2)
        local = np.array([np.median(fb[np.abs(tb - ti) <= flare_window / 2]) for ti in tb])
        keep = np.ones(len(fb), bool) if not sig > 0 or not np.isfinite(clip) else (fb - local <= clip * sig)
        if keep.sum() >= min_bins:
            out.append({'name': P['name'], 't': tb[keep], 'f': fb[keep]})
    return out


def acf_period(t, f, bin_=1 / 48, pmin=PMIN, smooth=0.12):
    n = jsround((t[-1] - t[0]) / bin_) + 1
    x, v = np.zeros(n), np.zeros(n, bool)
    mu = f.mean()
    k = np.floor((t - t[0]) / bin_ + 0.5).astype(np.int64)
    x[k], v[k] = f - mu, True
    K = n // 2
    r = np.zeros(K)
    for lag in range(K):
        a, b, w = x[:n - lag], x[lag:], v[:n - lag] & v[lag:]
        sxy, sxx, syy = np.sum((a * b)[w]), np.sum((a * a)[w]), np.sum((b * b)[w])
        r[lag] = sxy / np.sqrt(sxx * syy) if sxx > 0 and syy > 0 else 0.0
    s = max(1, jsround(smooth / bin_))
    j = np.arange(-3 * s, 3 * s + 1)
    g = np.exp(-0.5 * (j / s) ** 2)
    sm = np.zeros(K)
    for q in range(K):
        idx = q + j
        use = (idx >= 0) & (idx < K)
        sm[q] = np.sum(g[use] * r[idx[use]]) / np.sum(g[use])
    peaks = []
    for q in range(max(1, int(np.ceil(pmin / bin_))), K - 1):
        if sm[q] > sm[q - 1] and sm[q] >= sm[q + 1] and sm[q] > 0:
            a = q
            while a > 0 and sm[a - 1] < sm[a]:
                a -= 1
            b = q
            while b < K - 1 and sm[b + 1] < sm[b]:
                b += 1
            peaks.append((q * bin_, sm[q] - 0.5 * (sm[a] + sm[b]), sm[q]))
            if len(peaks) == 2:
                break
    if not peaks:
        return None
    p = peaks[1] if len(peaks) == 2 and peaks[1][2] > 1.2 * peaks[0][2] else peaks[0]
    return p[0], p[1]


def dense_rotation(segs, pmin=PMIN, tol=0.1, bin_=1 / 48, min_power=0.4, min_agree=2):
    rows = []
    for S in segs:
        t, f = np.asarray(S['t'], float), np.asarray(S['f'], float)
        span = t[-1] - t[0]
        R = {'name': S['name'], 'n': int(len(t)), 'range': float(np.percentile(f, 95) - np.percentile(f, 5)), 'ls': None, 'lsPower': None, 'acf': None}
        pmax = span / 2
        if pmax > pmin:
            df = 1 / (OVERSAMPLE * span)
            fr = 1 / pmax + df * np.arange(int(np.floor((1 / pmin - 1 / pmax) / df)) + 1)
            pw = LombScargle(t, f, fit_mean=True, center_data=True).power(fr, normalization='standard', method='cython')
            i = int(np.argmax(pw))
            R['ls'], R['lsPower'] = float(1 / fr[i]), float(pw[i])
        a = acf_period(t, f, bin_, pmin)
        if a:
            R['acf'] = float(a[0])
        ls, ac = R['ls'], R['acf']
        R['acfAgrees'] = bool(ls and ac and any(abs(ac / (k * ls) - 1) <= tol for k in (0.5, 1, 2)))
        R['period'] = 2 * ls if (ls and ac and abs(ac / (2 * ls) - 1) <= tol) else ls
        R['detected'] = bool(R['lsPower'] is not None and R['lsPower'] >= min_power and R['acfAgrees'])
        rows.append(R)
    each = [r['period'] for r in rows if r['detected']]
    period = float(np.median(each)) if each else None
    agree = sum(abs(p / period - 1) <= tol for p in each) if period else 0
    return {'period': period, 'detected': len(each), 'agree': int(agree), 'reliable': bool(agree >= min_agree), 'segments': rows}


def synthetic():
    rng = np.random.default_rng(20261218)
    # TESS-like: two 27-day sectors at 20-min cadence with a gap in each, two spot groups (4.3 d), flares, a transit mask
    t = np.concatenate([np.arange(0, 27, 1 / 72), np.arange(400, 427, 1 / 72)])
    t = t[~(((t > 13) & (t < 14.2)) | ((t > 413) & (t < 414.2)))]
    f = 1000 * (1 + 4e-3 * np.sin(2 * np.pi * t / 4.3) + 2.5e-3 * np.sin(4 * np.pi * t / 4.3 + 1) + 6e-4 * rng.standard_normal(len(t)))
    for t0 in rng.uniform(0, 427, 14):
        k = np.flatnonzero((t >= t0) & (t < t0 + 0.08))
        f[k] *= 1 + 0.02 * np.exp(-(t[k] - t0) / 0.02)
    mask = (np.abs(((t - 1.7) % 3.1) - 1.55) > 1.55 - 0.06).astype(int)
    tess = [{'name': f'sector {i + 1}', 't': t[(t >= a) & (t < a + 30)], 'f': f[(t >= a) & (t < a + 30)], 'mask': mask[(t >= a) & (t < a + 30)]} for i, a in enumerate((0, 400))]
    # ground-like: 3 seasons of 150 nights, 0 to 4 points a night, nightly offsets, a 9.7-day spot signal
    tg, fg = [], []
    for season in range(3):
        for night in range(150):
            nn = rng.integers(0, 5)
            if nn == 0:
                continue
            base = 2460000 + 365 * season + night
            tt = base + rng.uniform(0.6, 0.95, nn)
            off = 2e-3 * rng.standard_normal()
            tg += list(tt)
            fg += list(1 + 6e-3 * np.sin(2 * np.pi * tt / 9.7) + off + 3e-3 * rng.standard_normal(nn))
    tg, fg = np.array(tg), np.array(fg)
    ground = [{'name': f'season {i + 1}', 't': tg[(tg >= 2460000 + 365 * i) & (tg < 2460000 + 365 * i + 200)], 'f': fg[(tg >= 2460000 + 365 * i) & (tg < 2460000 + 365 * i + 200)]} for i in range(3)]
    return tess, ground


def dense_main():
    tess, ground = synthetic()
    r6 = lambda a: [round(float(v), 7) for v in a]
    tess_in = [{'name': P['name'], 't': r6(P['t']), 'f': r6(P['f']), 'mask': [int(v) for v in P['mask']]} for P in tess]
    ground_in = [{'name': P['name'], 't': r6(P['t']), 'f': r6(P['f'])} for P in ground]
    out = {'source': 'test/make_rotation_reference.py (numpy, astropy ' + __import__('astropy').__version__ + ')'}
    segT = segments_from(tess_in)
    segG = segments_from(ground_in, bin_=1, origin=0, min_bins=15, clip=np.inf)
    out['synthetic'] = {
        'tess': {'input': tess_in, 'segments': [{'name': g['name'], 'n': int(len(g['t'])), 't': [float(v) for v in g['t'][:5]], 'f': [float(v) for v in g['f'][:5]], 'sum': float(g['f'].sum())} for g in segT],
                 'rotation': dense_rotation(segT), 'truth': 4.3},
        'ground': {'input': ground_in, 'segments': [{'name': g['name'], 'n': int(len(g['t'])), 'sum': float(g['f'].sum())} for g in segG],
                   'rotation': dense_rotation(segG, pmin=2, bin_=1), 'truth': 9.7}}
    out['fixtures'] = {}
    for fx in sorted(DENSE.glob('*.json')):
        F = json.loads(fx.read_text())
        night = fx.name.startswith('ztf_')
        R = dense_rotation(F['segments'], pmin=2 if night else PMIN, bin_=1 if night else 1 / 48)
        R['literature'] = F['literature']
        out['fixtures'][fx.name] = R
        print(f"{fx.name:28s} period {R['period'] or 0:7.3f} d  detected {R['detected']}/{len(R['segments'])}  agree {R['agree']}  reliable {R['reliable']}  literature {F['literature']}")
    for k in ('tess', 'ground'):
        R = out['synthetic'][k]['rotation']
        print(f"synthetic {k}: period {R['period']} detected {R['detected']} of {len(R['segments'])}, truth {out['synthetic'][k]['truth']}")
    (HERE / 'rotation_dense_reference.json').write_text(json.dumps(out))


if __name__ == '__main__':
    main()
    dense_main()
