# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Browser check of the analyzer's autosave (src/ui/autosave.js): fits and the run history survive a page change and a
reload in the same tab; a new tab starts clean; ?fresh starts clean.

  npm run dev, then  ESL_BASE=http://localhost:5173 .venv/bin/python test/autosave_check.py
"""
import os, sys
from playwright.sync_api import sync_playwright

B = os.environ.get('ESL_BASE', 'http://localhost:5173').rstrip('/')
CHROME = {'executable_path': '/usr/bin/google-chrome'} if os.path.exists('/usr/bin/google-chrome') else {}
READY = 'window.__esl && window.__esl.api && window.__esl.autosave'
STATE = """() => { const S = window.__esl.S; return { runs: S.runs.map((r) => [r.id, r.dataId === S.dataId, Math.round(r.logZ * 1000)]),
  fit: S.fit ? S.fit.id : null, rprs: S.values.rprs, intro: !document.querySelector('#intro').hidden, stat: document.querySelector('#pstat').textContent }; }"""
fails = []
def check(ok, what):
    print(('ok    ' if ok else 'FAIL  ') + what)
    if not ok: fails.append(what)

with sync_playwright() as p:
    br = p.chromium.launch(**CHROME, args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader']); pg = br.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    def open_(path):
        pg.goto(B + path); pg.wait_for_function(READY, timeout=60000); pg.wait_for_timeout(1500)
    open_('/analyze/?skipintro')
    pg.evaluate("() => { window.__esl.S.sampler.nlive = 60; }")
    pg.evaluate("async () => { await window.__esl.api.run(); window.__esl.api.setFree('ecc', false); await window.__esl.api.run(); }")
    before = pg.evaluate(STATE)
    check(len(before['runs']) == 2 and before['fit'] == 2, f'two runs made: {before["runs"]}')

    pg.goto(B + '/plan/'); pg.wait_for_timeout(1500)
    open_('/analyze/')
    after = pg.evaluate(STATE)
    check(after['runs'] == before['runs'], f'run history back after analyze -> plan -> analyze: {after["runs"]}')
    check(after['fit'] == 2 and after['rprs'] == before['rprs'], f'current fit and values back: run #{after["fit"]}')
    check(not after['intro'], 'start page not shown over the restored analysis')
    cmp = pg.evaluate("() => window.__esl.api.compare(1, 2)")
    check(cmp.get('comparable') is True, 'the restored runs compare with each other (same data)')
    check(pg.evaluate("() => window.__esl.api.restoreRun(1) && window.__esl.S.fit.id") == 1, 'restoreRun(1) works on a restored run')

    pg.reload(); pg.wait_for_function(READY, timeout=60000); pg.wait_for_timeout(1500)   # straight away: the page-hide copy
    rel = pg.evaluate(STATE)
    check(rel['fit'] == 1 and len(rel['runs']) == 2, f'reload right after a change keeps it: run #{rel["fit"]}, {len(rel["runs"])} runs')

    open_('/analyze/?fresh&skipintro')
    check(pg.evaluate(STATE)['fit'] is None, '?fresh starts clean')
    pg2 = br.new_page(); pg2.goto(B + '/analyze/?skipintro'); pg2.wait_for_function(READY, timeout=60000); pg2.wait_for_timeout(1500)
    s2 = pg2.evaluate(STATE)
    check(not s2['runs'] and s2['fit'] is None, 'a new tab starts clean')
    check(not errs, f'no page errors {errs[:3]}')
    br.close()
print(f'{len(fails)} failed' if fails else 'all ok'); sys.exit(1 if fails else 0)
