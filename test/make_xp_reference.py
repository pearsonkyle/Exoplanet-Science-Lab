# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference values for test/xp.test.mjs (Gaia DR3 XP spectra in the SED fit, src/core/xp.js).

    .venv-sed/bin/python -I test/make_xp_reference.py           (numpy, scipy, astropy)

Three parts, each independent of the JavaScript:

1. Sampled spectra and their covariance from the continuous representation. GaiaXPy's test file of two DR3 sources
   (test/data/xp/gaiaxpy_dr3_continuous.csv, BSD-3, github.com/gaia-dpci/GaiaXPy) gives coefficients, errors and
   correlations; with the sampling matrices and merge weights (public/stellar/xp_dr3_sampling.json, from VizieR
   I/355/xpsamp and I/355/xpmerge) they give the sampled flux and its full covariance, which must equal the flux and
   errors VizieR serves (I/355/xpsample, test/data/xp/vz_<source>.tsv).
2. The XP line-spread width and systematic errors, measured on CALSPEC standards (Bohlin et al. 2014; the STIS files
   in data-src/calspec/, archive.stsci.edu/hlsps/reference-atlases/cdbs/current_calspec/): each spectrum is binned to
   the stellar grid's bins (src/core/stellarspec.js: edges 0.1 * 55^(i/420) micron), smoothed by a Gaussian whose
   FWHM is fitted per band (log FWHM quadratic in wavelength), merged with the XP weights and compared with the star's
   XP spectrum; then the residuals' covariance is fitted (short- and long-scale Gaussian kernels, maximum likelihood).
3. Likelihood values (chi-square and log determinant) by direct Cholesky factorisation, for the eigen-decomposed
   likelihood of xp.js to equal.
Writes test/xp_reference.json and test/data/xp/calspec_xp.json (three stars' binned CALSPEC and XP spectra).
"""
import csv, glob, json, math, os, re, urllib.parse, urllib.request
import numpy as np
from astropy.io import fits
from scipy.optimize import least_squares, minimize
from scipy.special import erf

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
DATA = os.path.join(HERE, 'data', 'xp'); CAL = os.path.join(ROOT, 'data-src', 'calspec')
S = json.load(open(os.path.join(ROOT, 'public', 'stellar', 'xp_dr3_sampling.json')))
lam = np.array(S['wl_nm'], float); n, nb = len(lam), S['nBasis']
W = {'BP': np.array(S['weightBP']), 'RP': np.array(S['weightRP'])}
A = {b: W[b][:, None] * np.array(S[b]).reshape(n, nb) for b in W}
arr = lambda s: np.array([float(x) for x in s.strip('()[]').split(',')])
out = {}

# ---- 1. flux and covariance from coefficients ----------------------------------------------------------------------
def from_coefficients(r):
    f = np.zeros(n); C = np.zeros((n, n))
    for b in ('BP', 'RP'):
        c, e, cor = arr(r[b.lower() + '_coefficients']), arr(r[b.lower() + '_coefficient_errors']), arr(r[b.lower() + '_coefficient_correlations'])
        k = len(c); M = np.eye(k); M[np.tril_indices(k, -1)] = cor; M = M + np.tril(M, -1).T   # lower triangle, row by row
        f += A[b][:, :k] @ c; C += A[b][:, :k] @ (np.outer(e, e) * M) @ A[b][:, :k].T
    return f, C
def vizier(path, col0):
    x = np.array([[float(v) for v in l.split('\t')[col0:col0 + 3]] for l in open(path) if l.strip()]); return x[np.argsort(x[:, 0])]
cont = []
for r in csv.DictReader(open(os.path.join(DATA, 'gaiaxpy_dr3_continuous.csv'))):
    f, C = from_coefficients(r); v = vizier(os.path.join(DATA, f"vz_{r['source_id']}.tsv"), 4)
    df = np.abs(f / v[:, 1] - 1).max(); de = np.abs(np.sqrt(np.diag(C)) / v[:, 2] - 1).max()
    print(f"{r['source_id']}: sampled flux vs VizieR max |rel diff| {df:.1e}, errors {de:.1e}")
    cont.append(dict(source_id=r['source_id'], flux=list(f), err=list(np.sqrt(np.diag(C))), vizier_flux_maxrel=df, vizier_err_maxrel=de, _C=C))
out['continuous'] = [{k: v for k, v in c.items() if k != '_C'} for c in cont]

# ---- 2. line-spread width and systematics on CALSPEC ---------------------------------------------------------------
E = 1e3 * 0.1 * 55 ** (np.arange(421) / 420)              # grid edges, nm
I0, I1 = int(np.searchsorted(E, 250)), int(np.searchsorted(E, 1200)) - 1   # bins wholly inside 250-1200 nm
lo, hi = E[I0:I1], E[I0 + 1:I1 + 1]
NAMES = {'gd71': 'GD 71', 'gd153': 'GD 153', 'lds749b': 'LDS 749B', 'feige110': 'Feige 110', 'grw_70d5824': 'GRW +70 5824', 'wd0308_565': 'WD 0308-565',
         'vb8': 'VB 8', '16cygb': '16 Cyg B', 'bd60d1753': 'BD+60 1753', '1757132': '2MASS J17571324+6703409', '1808347': '2MASS J18083474+6927286'}
def get(u):
    with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'esl-xp-reference'}), timeout=120) as r: return r.read().decode()
def match(fits_name):   # CALSPEC star -> Gaia DR3 source -> XP sampled spectrum, cached in data-src/calspec/xp_<key>.tsv
    k = fits_name.split('_stis')[0]; p = os.path.join(CAL, f'xp_{k}.tsv'); meta = os.path.join(CAL, f'xp_{k}.json')
    if os.path.exists(meta): return k, json.load(open(meta))
    name = NAMES.get(k) or re.sub(r'^hd0*(\d+)$', r'HD \1', k)
    s = get('https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-oI/SNV?' + urllib.parse.quote(name))
    m = re.search(r'%J\s+([\d.]+)\s+([-+\d.]+)', s); pm = re.search(r'%P\s+([-\d.]+)\s+([-\d.]+)', s)
    if not m: return k, None
    ra, de = float(m[1]), float(m[2]); pr, pd = (float(pm[1]), float(pm[2])) if pm else (0, 0)
    ra16, de16 = ra + pr * 16 / 3.6e6 / math.cos(math.radians(de)), de + pd * 16 / 3.6e6
    t = get(f'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=I/355/gaiadr3&-out=Source,RA_ICRS,DE_ICRS,Gmag&-c={ra16:.6f}%20{de16:+.6f}&-c.rs=8&-sort=Gmag&-out.add=_r')
    rows = [l.split('\t') for l in t.split('\n') if re.match(r'^\s*[\d.]+\t\d', l)]
    if not rows: return k, None
    r = rows[0]; sid = r[1].strip()
    x = get(f'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=I/355/xpsample&-out.all&-out.max=2000&-c={float(r[2]):.7f}%20{float(r[3]):+.7f}&-c.rs=0.3')
    x = [l for l in x.split('\n') if len(l.split('\t')) > 2 and l.split('\t')[1].strip() == sid]
    info = dict(name=name, source_id=sid, G=float(r[4])) if len(x) == n else None
    if info: open(p, 'w').write('\n'.join(x) + '\n')
    json.dump(info, open(meta, 'w')); return k, info
def binned(fits_name):   # CALSPEC flux (erg s^-1 cm^-2 A^-1) -> mean W m^-2 nm^-1 in each grid bin
    d = fits.getdata(os.path.join(CAL, fits_name), 1); w = d['WAVELENGTH'] / 10; fl = d['FLUX'] * 1e-2
    cum = np.concatenate([[0], np.cumsum(0.5 * (fl[1:] + fl[:-1]) * np.diff(w))]); C = lambda x: np.interp(x, w, cum)
    return (C(hi) - C(lo)) / (hi - lo), (lo >= w[0]) & (hi <= w[-1])
def G(fwhm):   # Gaussian line-spread function at each sample, integrated over each bin, rows normalised
    s = (fwhm / (2 * math.sqrt(2 * math.log(2))))[:, None]
    K = 0.5 * (erf((hi[None] - lam[:, None]) / (math.sqrt(2) * s)) - erf((lo[None] - lam[:, None]) / (math.sqrt(2) * s)))
    return K / K.sum(1, keepdims=True)
xB, xR = (lam - 330) / 350, (lam - 640) / 380
fwhm = lambda p: (np.exp(p[0] + p[1] * xB + p[2] * xB ** 2), np.exp(p[3] + p[4] * xR + p[5] * xR ** 2))
def model(p, f): fb, fr = fwhm(p); return W['BP'] * (G(fb) @ f) + W['RP'] * (G(fr) @ f)

stars = []
for fn in sorted(os.path.basename(f) for f in glob.glob(os.path.join(CAL, '*.fits'))):
    k, info = match(fn)
    if not info: print(f'{k}: no Gaia XP spectrum'); continue
    f, ok = binned(fn); mid = np.sqrt(lo * hi)
    if not ok[(mid > 320) & (mid < 1040)].all(): print(f'{k}: CALSPEC does not cover 320-1040 nm'); continue
    x = vizier(os.path.join(CAL, f'xp_{k}.tsv'), 4); stars.append(dict(key=k, fits=fn, f=f, y=x[:, 1], e=x[:, 2], **info))
use = (lam >= 340) & (lam <= 1000)
fit = [s for s in stars if s['G'] >= 6.5]           # brighter stars saturate parts of the XP spectra
def resid(p):
    out_ = []
    for s in fit:
        mo = model(p, s['f']); r = s['y'] / mo; ok = use & (s['y'] > 5 * s['e']); out_.append(((r / np.median(r[ok]) - 1) / np.hypot(s['e'] / s['y'], 0.02))[ok])
    return np.concatenate(out_)
sol = least_squares(resid, [math.log(10), 1.0, 0, math.log(15), 0.3, 0], loss='soft_l1', f_scale=2.0); p = sol.x
chi = lambda q: float(np.mean(resid(q) ** 2))
fb, fr = fwhm(p); at = lambda L: int(np.argmin(abs(lam - L)))
out['lsf'] = dict(p=list(p), stars=len(fit), chi2_per_point=chi(p), chi2_unsmoothed=chi([math.log(0.2), 0, 0, math.log(0.2), 0, 0]), chi2_scaled_0p7=chi(p + np.log([0.7, 1, 1, 0.7, 1, 1]) * [1, 0, 0, 1, 0, 0]),
                  chi2_scaled_1p3=chi(p + np.log([1.3, 1, 1, 1.3, 1, 1]) * [1, 0, 0, 1, 0, 0]), fwhm_bp={str(L): float(fb[at(L)]) for L in (340, 400, 500, 600, 640)}, fwhm_rp={str(L): float(fr[at(L)]) for L in (640, 700, 800, 900, 1000)})
print('line-spread FWHM (nm): BP', {k: round(v, 1) for k, v in out['lsf']['fwhm_bp'].items()}, 'RP', {k: round(v, 1) for k, v in out['lsf']['fwhm_rp'].items()})
print(f"chi2 per point: fitted {out['lsf']['chi2_per_point']:.2f}, unsmoothed {out['lsf']['chi2_unsmoothed']:.2f}, width x0.7 {out['lsf']['chi2_scaled_0p7']:.2f}, x1.3 {out['lsf']['chi2_scaled_1p3']:.2f} ({len(fit)} stars)")

u = (lam >= 360) & (lam <= 1000); L = lam[u]; dd = L[:, None] - L[None]
res = [s for s in fit if s['key'] != 'vb8']          # VB 8 (M7) has no blue flux to speak of
R = []
for s in res: r = s['y'] / model(p, s['f']); R.append(r / np.median(r[u]) - 1)
R = np.array(R)
def nll(q):
    ss, ls, sl, ll, w = np.exp(q); K = ss ** 2 * np.exp(-dd ** 2 / (2 * ls ** 2)) + sl ** 2 * np.exp(-dd ** 2 / (2 * ll ** 2)) + w ** 2 * np.eye(len(L)); tot = 0
    for s, r in zip(res, R):
        c = np.linalg.cholesky(K + np.diag((s['e'] / s['y'])[u] ** 2)); z = np.linalg.solve(c, r[u] - r[u].mean()); tot += 0.5 * z @ z + np.log(np.diag(c)).sum()
    return tot
q = minimize(nll, np.log([0.02, 2.6, 0.01, 100, 0.005]), method='Nelder-Mead', options=dict(maxiter=4000, xatol=1e-4, fatol=1e-3)).x
ss, ls, sl, ll, wh = map(float, np.exp(q))
nll_short = minimize(lambda t: nll(np.array([t[0], t[1], math.log(1e-6), math.log(100), t[2]])), q[[0, 1, 4]], method='Nelder-Mead', options=dict(maxiter=2000)).fun   # no long-scale part
out['systematics'] = dict(stars=len(res), short_rms=ss, short_len_nm=ls, long_rms=sl, long_len_nm=ll, white_rms=wh, nll=float(nll(q)), nll_without_long=float(nll_short),
                          mean_residual={f'{a}-{b}': float(R[:, (lam >= a) & (lam < b)].mean()) for a, b in ((336, 360), (360, 400), (400, 500), (500, 600), (600, 700), (700, 800), (800, 900), (900, 960), (960, 1021))},
                          rms_336_1020=float(np.median(R.std(1))), rms_360_1000=float(np.median(R[:, u].std(1))), rms_400_950=float(np.median(R[:, (lam >= 400) & (lam <= 950)].std(1))))
print(f'systematics: short {ss:.4f} over {ls:.2f} nm, long {sl:.4f} over {ll:.0f} nm, white {wh:.4f}; -lnL {nll(q):.1f}, without the long part {nll_short:.1f}')
print('median rms per star: 336-1020 %.3f, 360-1000 %.3f, 400-950 %.3f' % (out['systematics']['rms_336_1020'], out['systematics']['rms_360_1000'], out['systematics']['rms_400_950']))

# ---- 3. likelihood values by direct factorisation ------------------------------------------------------------------
# covariance = C_stat + floor^2 D^2 + gamma^2 D K D, K = exp(-d^2 / 2 ls^2) + phi exp(-d^2 / 2 ll^2), phi = (long/short)^2,
# D = diag(max(f_obs, e)); residual vectors: the flux times fixed shapes
FLOOR = 1e-3; phi = (sl / ss) ** 2; d2 = (lam[:, None] - lam[None]) ** 2
K = np.exp(-d2 / (2 * ls ** 2)) + phi * np.exp(-d2 / (2 * ll ** 2))
shapes = {'tilt3pc': 0.03 * (lam - 678) / 342, 'wave100': 0.02 * np.sin(2 * np.pi * lam / 100), 'wave15': 0.01 * np.sin(2 * np.pi * lam / 15), 'bump': 0.05 * np.exp(-0.5 * ((lam - 450) / 20) ** 2)}
def lik(Cs, f, e, g, mask):
    Dg = np.maximum(f, e); C = Cs + np.diag((FLOOR * Dg) ** 2) + g * g * Dg[:, None] * K * Dg[None]; C = C[np.ix_(mask, mask)]
    c = np.linalg.cholesky(C); res_ = {}
    for k, sh in shapes.items(): z = np.linalg.solve(c, (f * sh)[mask]); res_[k] = float(z @ z)
    return dict(chi2=res_, logdet=float(2 * np.log(np.diag(c)).sum()))
mask = (lam >= 360) & (lam <= 1000)
out['likelihood'] = dict(floor=FLOOR, phi=phi, range_nm=[360, 1000], cases=[])
for c in cont:
    f, e = np.array(c['flux']), np.array(c['err'])
    for g in (0.005, 0.02, 0.05):
        out['likelihood']['cases'].append(dict(source_id=c['source_id'], gamma=g, exact=lik(c['_C'], f, e, g, mask), diagonal=lik(np.diag(e ** 2), f, e, g, mask)))
for cs in out['likelihood']['cases'][:3]: print(cs['source_id'][:6], 'gamma', cs['gamma'], 'tilt chi2 exact %.1f diagonal %.1f' % (cs['exact']['chi2']['tilt3pc'], cs['diagonal']['chi2']['tilt3pc']))

# three stars for the forward operator test: a white dwarf, an A star, a solar twin
pick = [s for s in stars if s['key'] in ('gd71', 'hd37725', 'hd115169')]
json.dump(dict(grid_first_bin=I0, stars=[dict(key=s['key'], name=s['name'], source_id=s['source_id'], G=s['G'], binned=list(s['f']), xp_flux=list(s['y']), xp_err=list(s['e']), model=list(model(p, s['f']))) for s in pick]),
          open(os.path.join(DATA, 'calspec_xp.json'), 'w'))
out['calspec_stars'] = [dict(key=s['key'], name=s['name'], source_id=s['source_id'], G=s['G']) for s in stars]
json.dump(out, open(os.path.join(HERE, 'xp_reference.json'), 'w'), indent=1); print('wrote test/xp_reference.json and test/data/xp/calspec_xp.json')
