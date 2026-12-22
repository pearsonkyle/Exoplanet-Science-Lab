# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
# The Analyze page on names outside the NASA archive's snapshot and on archive edge cases, at desktop and phone sizes
# (issue #38 and its audit): a planet only the Exoplanet Encyclopaedia lists opens from the URL and from the start page;
# its published times and the ESL TESS survey's windows (under its TOI name) load; a planet with only papers' reference
# epochs says so without emptying the timing list; a directly imaged planet with no stellar reference opens; an
# unknown name is refused. Needs the dev server (ESL_BASE) and Playwright.
#   ESL_BASE=http://localhost:5173 .venv/bin/python test/catalog_names_check.py /tmp/esl-names
import os, sys
from playwright.sync_api import sync_playwright

out = sys.argv[1] if len(sys.argv) > 1 else '/tmp/esl-names'
BASE = os.environ.get('ESL_BASE', 'http://127.0.0.1:8765').rstrip('/')
CHROME = {'executable_path': '/usr/bin/google-chrome'} if os.path.exists('/usr/bin/google-chrome') else {}
fails = 0


def check(name, cond, info=''):
    global fails
    print(('ok   ' if cond else 'FAIL ') + name + (('   ' + str(info)) if info else ''))
    fails += 0 if cond else 1


def run(b, label, viewport, mobile):
    pg = b.new_page(viewport=viewport, is_mobile=mobile, has_touch=mobile); errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    S = lambda expr: pg.evaluate('(() => { const S = window.__esl.S; return ' + expr + '; })()')

    def open_(q, wait=2500):
        pg.goto(BASE + '/analyze/?' + q); pg.wait_for_function('window.__esl && window.__esl.S', timeout=30000); pg.wait_for_timeout(wait)

    def timing_tab():
        pg.evaluate("document.querySelector('.tabs [data-tab=timing]').click()"); pg.wait_for_timeout(300)

    # 1. a planet only the Encyclopaedia lists, from the URL
    open_('planet=HD%2031221%20b')
    check(f'[{label}] HD 31221 b opens from the Exoplanet Encyclopaedia, labelled as such', S('S.name') == 'HD 31221' and (S('(S.sources || {}).catalogue') == 'exoplanet.eu') and 'Encyclopaedia' in S('S.note'),
          f"{S('S.name')}: {S('S.note')[:80]}")
    timing_tab(); pg.evaluate("document.querySelector('.timingpub button').click()"); pg.wait_for_timeout(2500)
    n = S('S.timing.rows.length')
    check(f'[{label}] its published times load (the ESL TESS survey\'s 9, measured as TOI-4597.01)', n == 9, f'{n} rows')
    pg.evaluate("[...document.querySelectorAll('.timingpub button')].find((x) => /TESS transit windows/.test(x.textContent)).click()"); pg.wait_for_timeout(6000)
    pts = S('S.data && S.data.t ? S.data.t.length : 0'); nm = S('S.data && S.data.name')
    check(f'[{label}] the survey\'s TESS windows load as the light curve (found under the TOI name)', pts > 1000, f'{pts} points, {nm}')
    pg.screenshot(path=f'{out}_{label}_hd31221.png')

    # 2. only papers' reference epochs: a note, and the list is left as it was
    open_('planet=16%20Cyg%20B%20b&tt=find', 4000)
    note = pg.evaluate("(document.getElementById('timingpub') || {}).textContent || ''")
    check(f'[{label}] 16 Cyg B b: "only papers\' reference epochs" is said, the list is not emptied by an empty load', 'reference epoch' in note and S('S.timing.rows.length') == 0, note[:90])
    pg.evaluate("document.getElementById('timingpapers').click(); document.querySelector('.timingpub button').click()"); pg.wait_for_timeout(1500)
    check(f'[{label}] ticking "include papers\' reference epochs" loads it', S('S.timing.rows.length') == 1)

    # 3. a directly imaged planet with no stellar reference (the start page showed a null star before)
    open_('planet=G%20196-3%20b')
    intro = pg.evaluate("document.getElementById('intro').innerText")
    check(f'[{label}] G 196-3 b: the start page shows the system and says there is no stellar reference', 'no stellar reference' in intro, intro[intro.find('Star'):][:90])
    pg.evaluate("[...document.querySelectorAll('#intro button')].find((x) => /Use these parameters/.test(x.textContent)).click()"); pg.wait_for_timeout(1500)
    check(f'[{label}] ... and opens', S('S.name') == 'G 196-3')

    # 4. typed on the start page: an Encyclopaedia planet opens, an unknown name is refused
    open_('', 1500)
    pg.evaluate("(() => { const i = document.getElementById('intro'); if (i.hidden) document.querySelector('[aria-label^=\"Start page\"], button[title^=\"Start page\"]').click(); })()"); pg.wait_for_timeout(400)
    pg.evaluate("(() => { if (!document.getElementById('isearch')) { const c = document.querySelector('#intro .icard.analyze'); if (c) c.click(); } })()"); pg.wait_for_timeout(400)
    pg.fill('#isearch', 'WASP-143 b'); pg.press('#isearch', 'Enter'); pg.wait_for_timeout(3000)
    check(f'[{label}] WASP-143 b typed on the start page opens from the Encyclopaedia', S('S.name') == 'WASP-143' and pg.evaluate("document.getElementById('intro').hidden"), S('S.name'))
    open_('planet=Nowhere-9%20b', 2500)
    msg = pg.evaluate("document.getElementById('intro').innerText")
    check(f'[{label}] an unknown name is refused on the start page', 'not in the catalog snapshot' in msg)
    check(f'[{label}] no page errors', not errors, errors[:3])
    pg.close()


with sync_playwright() as p:
    b = p.chromium.launch(**CHROME, args=['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    run(b, 'desktop', {'width': 1440, 'height': 900}, False)
    run(b, 'phone', {'width': 390, 'height': 844}, True)
    b.close()
print('all passed' if not fails else f'{fails} failed')
sys.exit(1 if fails else 0)
