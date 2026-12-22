#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Offline copy of DACE's public radial-velocity time series (University of Geneva).

Talks to the public DACE Spectroscopy API directly over HTTPS (the endpoints that
dace-query 3.0 uses; no dace-query code is copied or imported). No API key is
read or sent: only rows visible to anonymous users are downloaded.

Phases (see tools/dace/README.md):
  index   page through the raw-frame catalogue (/search/, frames with RVs) by
          observation time and write one gzipped page per request to
          <out>/frames/; the target list is aggregated from these pages.
  fetch   for each target, GET /target/<name>/timeseries/radial-velocities with
          no filters (every instrument, DRS version and RV source) and write the
          API response unchanged, wrapped with metadata, to <out>/targets/.
  index-file  rebuild <out>/index.json and <out>/index.csv from what is on disk.
  all     index, then fetch, then index-file.

Everything is resumable: frame pages already written are not fetched again,
targets with a file (or a recorded 404) are skipped.

Run with the dace venv (it has requests):
  .venv-dace/bin/python -I tools/dace/clone_dace.py all
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import hashlib
import json
import math
import os
import re
import shutil
import signal
import sys
import time
import urllib.parse
from collections import Counter, defaultdict
from pathlib import Path

import requests

BASE = 'https://spectroscopy-webapp-pg.obsuksprd2.unige.ch/'
USER_AGENT = 'esl-research-client/0.1 (offline archive of public RV data; python-requests)'
REPO = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO / 'data-src' / 'dace'
NAN_SENTINEL = 1.0e6   # cursor value meaning: numeric pages done, sweep frames without a start time

STOP = False


def _on_sigint(signum, frame):
    global STOP
    if STOP:
        raise KeyboardInterrupt
    STOP = True
    print('\nInterrupt: finishing the current request, then stopping (Ctrl-C again to abort).',
          file=sys.stderr)


def utcnow() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


class Client:
    """Sequential, polite HTTP client with retries and exponential backoff."""

    def __init__(self, sleep: float, log, retries: int = 5):
        self.s = requests.Session()
        # Accept + User-Agent only; never an Authorization header.
        self.s.headers.update({'Accept': 'application/json', 'User-Agent': USER_AGENT})
        self.sleep = sleep
        self.retries = retries
        self.log = log
        self.last = 0.0

    def get(self, endpoint: str, params: dict, timeout=(30, 900)):
        """Return (status, json or None, seconds, bytes). 404 is a normal answer."""
        url = BASE + endpoint
        delay = 10.0
        for attempt in range(1, self.retries + 1):
            wait = self.sleep - (time.time() - self.last)
            if wait > 0:
                time.sleep(wait)
            t0 = time.time()
            try:
                r = self.s.get(url, params=params, timeout=timeout)
                self.last = time.time()
                secs = self.last - t0
                if r.status_code == 200:
                    return 200, r.json(), secs, len(r.content)
                if r.status_code in (400, 401, 403, 404):
                    return r.status_code, None, secs, len(r.content)
                msg = f'HTTP {r.status_code}: {r.text[:200]!r}'
            except (requests.RequestException, ValueError) as e:
                self.last = time.time()
                msg = f'{type(e).__name__}: {e}'
            self.log(f'  attempt {attempt}/{self.retries} failed for {endpoint}: {msg}')
            if attempt < self.retries:
                ra = None
                try:
                    ra = float(r.headers.get('Retry-After'))  # type: ignore[name-defined]
                except Exception:
                    pass
                time.sleep(max(delay, ra or 0))
                delay = min(delay * 3, 600)
        raise RuntimeError(f'giving up on {endpoint} after {self.retries} attempts: {msg}')


def columns(resp: dict) -> dict:
    """API 'parameters' list -> {name: values}; expands run-length 'occurrences'
    and adds name_err from minErrorValues, as dace-query does."""
    out = {}
    for p in resp.get('parameters', []):
        vals = next((p[k] for k in ('doubleValues', 'floatValues', 'intValues', 'stringValues',
                                    'boolValues') if k in p), [])
        occ = p.get('occurrences')
        if occ:
            vals = [v for v, n in zip(vals, occ) for _ in range(n)]
        out[p['variableName']] = vals
        err = p.get('minErrorValues')
        if err is not None:
            out[p['variableName'] + '_err'] = ([v for v, n in zip(err, occ) for _ in range(n)]
                                               if occ else err)
    return out


def load_target(path) -> dict:
    """Read a saved target file: {'meta': ..., 'columns': {name: list}, 'schema': {...}}."""
    with gzip.open(path, 'rt') as f:
        d = json.load(f)
    schema = {p['variableName']: {k: p.get(k) for k in ('label', 'group', 'unit', 'description')}
              for p in d['response'].get('parameters', [])}
    return {'meta': d['meta'], 'columns': columns(d['response']), 'schema': schema}


def safe_name(name: str) -> str:
    s = re.sub(r'[^A-Za-z0-9+._-]+', '_', name).strip('_') or 'target'
    return f'{s[:80]}__{hashlib.sha1(name.encode()).hexdigest()[:8]}'


def fnum(v):
    try:
        x = float(v)
        return None if math.isnan(x) else x
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- index phase

def frame_pages(out: Path):
    return sorted((out / 'frames').glob('page-*.json.gz'))


def run_index(cl: Client, out: Path, page_size: int, max_pages: int | None, log):
    """Page /search/ (frames with RVs, all categories) by obs_start_mjd ascending."""
    (out / 'frames').mkdir(parents=True, exist_ok=True)
    pages = frame_pages(out)
    cursor, seen_at_cursor, done = 0.0, set(), False
    if pages:
        with gzip.open(pages[-1], 'rt') as f:
            last = json.load(f)
        cursor = last['next_cursor']
        seen_at_cursor = set(last['ids_at_cursor'])
        done = last.get('final', False)
    if done:
        log(f'index: complete already ({len(pages)} pages)')
        return
    n = len(pages)
    fetched = 0
    while not STOP and (max_pages is None or fetched < max_pages):
        nan_sweep = cursor >= NAN_SENTINEL
        filt = {'has_rv': {'is': True}}
        if not nan_sweep:
            filt['obs_start_mjd'] = {'min': cursor, 'max': NAN_SENTINEL - 1}
        # The final sweep sorts descending: frames without a start time (NULL) come first.
        params = {'limit': str(page_size), 'filters': json.dumps(filt),
                  'sort': json.dumps({'obs_start_mjd': 'desc' if nan_sweep else 'asc'})}
        code, resp, secs, nbytes = cl.get('search/', params)
        if code == 404:
            resp = {'parameters': []}
        elif code != 200:
            raise RuntimeError(f'search returned HTTP {code}')
        cols = columns(resp)
        ids = cols.get('spectrum_id', [])
        mjd = cols.get('obs_start_mjd', [])
        if nan_sweep:
            keep = [i for i, m in enumerate(mjd) if fnum(m) is None]
        else:
            keep = [i for i, s in enumerate(ids) if s not in seen_at_cursor]
        nrows = len(ids)
        final = False
        if nan_sweep:
            final = True
            if len(keep) >= page_size:
                log(f'WARNING: {nrows} frames without obs_start_mjd hit the page size; '
                    'raise --page-size to get them all')
            next_cursor, ids_at = cursor, []
        elif nrows < page_size:
            next_cursor, ids_at = NAN_SENTINEL, []   # numeric part done; NaN sweep next
        else:
            next_cursor = max(fnum(m) for m in mjd if fnum(m) is not None)
            ids_at = [s for s, m in zip(ids, mjd) if fnum(m) == next_cursor]
            if next_cursor == cursor:
                ids_at = list(seen_at_cursor | set(ids_at))
            if not keep:
                raise RuntimeError(f'no progress at obs_start_mjd={cursor}: more than '
                                   f'{page_size} frames share it; raise --page-size')
        page = {'fetched_utc': utcnow(), 'endpoint': BASE + 'search/', 'params': params,
                'cursor': cursor, 'next_cursor': next_cursor, 'ids_at_cursor': ids_at,
                'final': final, 'n_new': len(keep),
                'columns': {k: [v[i] for i in keep] for k, v in cols.items()},
                'schema': {p['variableName']: {k: p.get(k) for k in ('unit', 'description')}
                           for p in resp.get('parameters', [])}}
        n += 1
        fetched += 1
        tmp = out / 'frames' / f'page-{n:05d}.json.gz.part'
        with gzip.open(tmp, 'wt') as f:
            json.dump(page, f, separators=(',', ':'))
        tmp.rename(out / 'frames' / f'page-{n:05d}.json.gz')
        log(f'index page {n}: {len(keep)} new frames (mjd {cursor:.5f} ->'
            f' {next_cursor if next_cursor < NAN_SENTINEL else "NaN sweep"}),'
            f' {secs:.1f} s, {nbytes/1e6:.1f} MB')
        cursor, seen_at_cursor = next_cursor, set(ids_at)
        if final:
            log('index: complete')
            return


def targets_from_frames(out: Path) -> dict:
    """Aggregate frame pages into {target_name: info}."""
    T = defaultdict(lambda: {'catnames': Counter(), 'instruments': Counter(), 'n_frames': 0,
                             'ra_deg': None, 'dec_deg': None, 'mjd_first': None, 'mjd_last': None})
    for pth in frame_pages(out):
        with gzip.open(pth, 'rt') as f:
            c = json.load(f)['columns']
        for i in range(len(c.get('spectrum_id', []))):
            name = (c['target_name'][i] or '').strip() or (c['target_catname'][i] or '').strip()
            if not name:
                continue
            t = T[name]
            t['n_frames'] += 1
            t['instruments'][c['instrument_name'][i]] += 1
            cat = (c['target_catname'][i] or '').strip()
            if cat:
                t['catnames'][cat] += 1
            if t['ra_deg'] is None and fnum(c['ra_deg'][i]) is not None:
                t['ra_deg'], t['dec_deg'] = fnum(c['ra_deg'][i]), fnum(c['dec_deg'][i])
            m = fnum(c['obs_start_mjd'][i])
            if m is not None:
                t['mjd_first'] = m if t['mjd_first'] is None else min(t['mjd_first'], m)
                t['mjd_last'] = m if t['mjd_last'] is None else max(t['mjd_last'], m)
    return T


# ---------------------------------------------------------------- fetch phase

def read_fetch_log(out: Path) -> dict:
    res = {}
    p = out / 'fetch.jsonl'
    if p.exists():
        for line in p.open():
            if line.strip():
                r = json.loads(line)
                res[r['target']] = r
    return res


def summarize(cols: dict) -> dict:
    n = len(cols.get('rv', []))
    series = Counter()
    for i in range(n):
        drs = 'DRS-{}.{}.{}-{}'.format(*(cols.get(k, [None] * n)[i] for k in
                                         ('version_major', 'version_minor', 'version_patch',
                                          'rv_extraction_method')))
        series[f"{cols['instrument_name'][i]}|{drs}|{cols['source_product_file_ext'][i]}"] += 1
    pub = sorted({b for b in cols.get('pub_bibcode', []) if b})
    ra = next((fnum(x) for x in cols.get('ra_deg', []) if fnum(x) is not None), None)
    dec = next((fnum(x) for x in cols.get('dec_deg', []) if fnum(x) is not None), None)
    cat = Counter(x for x in cols.get('target_catname', []) if x).most_common(1)
    priv = sum(1 for x in cols.get('status_public', []) if x is False)
    return {'n_rows': n, 'series': dict(series), 'pub_bibcodes': pub, 'ra_deg': ra, 'dec_deg': dec,
            'dace_name': cat[0][0] if cat else None,
            'target_ids': sorted({x for x in cols.get('target_id', []) if x is not None}),
            'n_not_public': priv}


def fetch_one(cl: Client, out: Path, target: str, aliases: list[str], log) -> dict:
    tried = []
    for name in [target] + [a for a in aliases if a != target]:
        tried.append(name)
        ep = 'target/' + urllib.parse.quote(name, safe='') + '/timeseries/radial-velocities'
        params = {'limit': '10000000', 'filters': '{}', 'sort': '{}'}
        code, resp, secs, nbytes = cl.get(ep, params)
        if code != 200:
            log(f'  {name!r}: HTTP {code} after {secs:.1f} s')
            continue
        cols = columns(resp)
        summ = summarize(cols)
        meta = {'target': target, 'query_name': name, 'fetched_utc': utcnow(),
                'url': BASE + ep, 'params': params, 'client': USER_AGENT, 'seconds': round(secs, 2),
                'response_bytes': nbytes, **summ,
                'acknowledgement': 'Data from DACE (https://dace.unige.ch), University of Geneva; '
                                   'cite the original data papers (pub_bibcode) and instrument teams.'}
        fname = safe_name(target) + '.json.gz'
        (out / 'targets').mkdir(parents=True, exist_ok=True)
        tmp = out / 'targets' / (fname + '.part')
        with gzip.open(tmp, 'wt', compresslevel=6) as f:
            json.dump({'meta': meta, 'response': resp}, f, separators=(',', ':'))
        tmp.rename(out / 'targets' / fname)
        meta_log = {k: meta[k] for k in ('target', 'query_name', 'fetched_utc', 'seconds',
                                         'response_bytes', 'n_rows', 'ra_deg', 'dec_deg',
                                         'dace_name', 'target_ids', 'n_not_public')}
        return {**meta_log, 'status': 'ok', 'file': f'targets/{fname}',
                'file_bytes': (out / 'targets' / fname).stat().st_size,
                'series': summ['series'], 'pub_bibcodes': summ['pub_bibcodes']}
    return {'target': target, 'status': 'no_rv' if code in (404,) else f'http_{code}',
            'tried': tried, 'fetched_utc': utcnow()}


def run_fetch(cl: Client, out: Path, targets: list[tuple[str, list[str]]], limit, retry_missing,
              log):
    done = read_fetch_log(out)
    todo, seen = [], set()
    for name, aliases in targets:
        if name in seen:
            continue
        seen.add(name)
        r = done.get(name)
        if r and r['status'] == 'ok' and (out / r['file']).exists():
            continue
        if r and r['status'] != 'ok' and not retry_missing:
            continue
        todo.append((name, aliases))
    if limit is not None:
        todo = todo[:limit]
    log(f'fetch: {len(todo)} targets to do ({len(targets)} listed, {len(done)} in fetch.jsonl)')
    t_start = time.time()
    fails = 0
    with (out / 'fetch.jsonl').open('a') as flog:
        for k, (name, aliases) in enumerate(todo, 1):
            if STOP:
                log('stopped on request')
                break
            t0 = time.time()
            try:
                rec = fetch_one(cl, out, name, aliases, log)
                fails = 0
            except RuntimeError as e:
                fails += 1
                log(f'  ERROR {name!r}: {e}')
                if fails >= 5:
                    log('five targets in a row failed: stopping (rerun to resume)')
                    return 2
                continue
            rec['wall_seconds'] = round(time.time() - t0, 2)
            flog.write(json.dumps(rec) + '\n')
            flog.flush()
            el = time.time() - t_start
            log(f'[{k}/{len(todo)}] {name}: {rec["status"]}, {rec.get("n_rows", 0)} rows, '
                f'{rec["wall_seconds"]:.1f} s, {rec.get("file_bytes", 0)/1e3:.0f} kB'
                f' (eta {el / k * (len(todo) - k) / 3600:.1f} h)')
    return 0


def frame_ids(out: Path, folder='frames') -> dict:
    """{target_name: set(spectrum_id)} from a folder of frame pages."""
    ids = defaultdict(set)
    for pth in sorted((out / folder).glob('page-*.json.gz')):
        with gzip.open(pth, 'rt') as f:
            c = json.load(f)['columns']
        for i, sid in enumerate(c.get('spectrum_id', [])):
            name = (c['target_name'][i] or '').strip() or (c['target_catname'][i] or '').strip()
            if name:
                ids[name].add(sid)
    return ids


def run_update(cl: Client, out: Path, page_size: int, max_hours: float, log):
    """The monthly refresh. Frames turn public a year after they are taken, so new data can carry any date: the
    whole frame list is indexed again (about 40 pages), and a target is stale when it has a spectrum_id it did not
    have. Then, within max_hours: stale and never-fetched targets, then the targets fetched longest ago (a rolling
    refresh, for velocities DACE adds without frames: papers, new pipeline versions)."""
    t_end = time.time() + max_hours * 3600
    old = frame_ids(out)
    new_dir = out / 'frames.new'
    if new_dir.exists():
        for f in new_dir.glob('*'):
            f.unlink()
    new_dir.mkdir(exist_ok=True)
    tmp_out = out / '.reindex'
    if tmp_out.exists():
        shutil.rmtree(tmp_out)
    tmp_out.mkdir()
    (tmp_out / 'frames').symlink_to(new_dir.resolve(), target_is_directory=True)
    run_index(cl, tmp_out, page_size, None, log)
    shutil.rmtree(tmp_out)
    pages = sorted(new_dir.glob('page-*.json.gz'))
    with gzip.open(pages[-1], 'rt') as f:
        if not json.load(f).get('final'):
            raise RuntimeError('the new index did not complete; frames/ kept as it was')
    new = frame_ids(out, 'frames.new')
    stale = sorted(t for t, ids in new.items() if ids - old.get(t, set()))
    gone = sum(1 for t in old if t not in new)
    backup = out / 'frames.prev'
    if backup.exists():
        shutil.rmtree(backup)
    (out / 'frames').rename(backup)
    new_dir.rename(out / 'frames')
    shutil.rmtree(backup)
    log(f'update: {sum(len(v) for v in new.values())} public frames, {len(new)} targets; '
        f'{len(stale)} with new frames; {gone} no longer listed (their files are kept)')
    info = targets_from_frames(out)
    done = read_fetch_log(out)
    alias = lambda t: [c for c, _ in info[t]['catnames'].most_common(2)] if t in info else []
    never = [t for t in info if t not in done]
    oldest = sorted((r for r in done.values() if r.get('status') == 'ok'), key=lambda r: r.get('fetched_utc', ''))
    order, seen = [], set()
    for t in stale + never + [r['target'] for r in oldest]:
        if t not in seen:
            seen.add(t)
            order.append(t)
    log(f'update: {len(stale)} stale, {len(never)} never fetched; then the oldest, until {max_hours} h are spent')
    fails, n = 0, 0
    with (out / 'fetch.jsonl').open('a') as flog:
        for t in order:
            if STOP or time.time() > t_end:
                log('update: time budget spent' if not STOP else 'stopped on request')
                break
            try:
                rec = fetch_one(cl, out, t, alias(t), log)
                fails = 0
            except RuntimeError as e:
                fails += 1
                log(f'  ERROR {t!r}: {e}')
                if fails >= 5:
                    log('five targets in a row failed: stopping')
                    return 2
                continue
            flog.write(json.dumps(rec) + '\n')
            flog.flush()
            n += 1
            if n % 100 == 0:
                log(f'update: {n} targets refreshed')
    log(f'update: {n} targets refreshed this run')
    return 0


def write_index(out: Path, frames_info: dict, log):
    done = read_fetch_log(out)
    rows = []
    for name in sorted(set(frames_info) | set(done)):
        fi = frames_info.get(name, {})
        r = done.get(name, {'status': 'pending'})
        ins = Counter()
        for key, n in r.get('series', {}).items():
            ins[key.split('|')[0]] += n
        rows.append({
            'target': name, 'status': r['status'], 'dace_name': r.get('dace_name'),
            'header_names': [c for c, _ in fi.get('catnames', Counter()).most_common(5)],
            'ra_deg': r.get('ra_deg') if r.get('ra_deg') is not None else fi.get('ra_deg'),
            'dec_deg': r.get('dec_deg') if r.get('dec_deg') is not None else fi.get('dec_deg'),
            'n_frames': fi.get('n_frames'), 'frame_instruments': dict(fi.get('instruments', {})),
            'n_rv_rows': r.get('n_rows'), 'rv_instruments': dict(ins),
            'series': r.get('series'), 'pub_bibcodes': r.get('pub_bibcodes'),
            'file': r.get('file'), 'file_bytes': r.get('file_bytes'),
            'fetched_utc': r.get('fetched_utc')})
    idx = {'generated_utc': utcnow(), 'source': BASE, 'n_targets': len(rows),
           'n_ok': sum(r['status'] == 'ok' for r in rows),
           'n_rv_rows': sum(r['n_rv_rows'] or 0 for r in rows),
           'acknowledgement': ACK, 'targets': rows}
    with (out / 'index.json').open('w') as f:
        json.dump(idx, f, indent=1)
    with (out / 'index.csv').open('w', newline='') as f:
        w = csv.writer(f)
        w.writerow(['target', 'status', 'dace_name', 'ra_deg', 'dec_deg', 'n_frames', 'n_rv_rows',
                    'rv_instruments', 'file'])
        for r in rows:
            w.writerow([r['target'], r['status'], r['dace_name'] or '', r['ra_deg'], r['dec_deg'],
                        r['n_frames'] or '', r['n_rv_rows'] or '',
                        ';'.join(f'{k}:{v}' for k, v in sorted(r['rv_instruments'].items())),
                        r['file'] or ''])
    log(f'index: {idx["n_targets"]} targets, {idx["n_ok"]} downloaded, {idx["n_rv_rows"]} RV rows')


ACK = ('This publication makes use of The Data & Analysis Center for Exoplanets (DACE), which is a '
       'facility based at the University of Geneva (CH) dedicated to extrasolar planets data '
       'visualisation, exchange and analysis. DACE is a platform of the Swiss National Centre of '
       'Competence in Research (NCCR) PlanetS, federating the Swiss expertise in Exoplanet '
       'research. The DACE platform is available at https://dace.unige.ch.')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument('phase', choices=['index', 'fetch', 'index-file', 'all', 'update'])
    ap.add_argument('--out', type=Path, default=DEFAULT_OUT)
    ap.add_argument('--sleep', type=float, default=2.0, help='seconds between requests (2)')
    ap.add_argument('--page-size', type=int, default=10000, help='frames per /search/ page')
    ap.add_argument('--index-pages', type=int, default=None, help='stop the index after N pages')
    ap.add_argument('--limit', type=int, default=None, help='fetch at most N targets this run')
    ap.add_argument('--targets', nargs='*', default=None,
                    help='fetch these names instead of the enumerated list\n(--targets alone + --targets-file: only the file)')
    ap.add_argument('--targets-file', type=Path, default=None,
                    help='extra names, one per line (e.g. publication-only stars)')
    ap.add_argument('--order', choices=['name', 'frames'], default='name',
                    help='fetch order: by name, or most frames first')
    ap.add_argument('--retry-missing', action='store_true',
                    help='retry targets recorded as 404 / error')
    ap.add_argument('--max-hours', type=float, default=5.0,
                    help='update: stop fetching after this many hours (5; a GitHub job ends at 6)')
    a = ap.parse_args(argv)

    if 'DACE_API_KEY' in os.environ:
        print('note: DACE_API_KEY is ignored; this tool only downloads public data', file=sys.stderr)
    a.out.mkdir(parents=True, exist_ok=True)
    logf = (a.out / 'clone.log').open('a')

    def log(msg):
        line = f'{utcnow()} {msg}'
        print(line, flush=True)
        logf.write(line + '\n')
        logf.flush()

    signal.signal(signal.SIGINT, _on_sigint)
    cl = Client(a.sleep, log)
    log(f'start: {" ".join(sys.argv[1:])}')
    rc = 0
    try:
        if a.phase == 'update':
            rc = run_update(cl, a.out, a.page_size, a.max_hours, log)
            write_index(a.out, targets_from_frames(a.out), log)
            log(f'end (exit {rc})')
            return rc
        if a.phase in ('index', 'all') and a.targets is None:
            run_index(cl, a.out, a.page_size, a.index_pages, log)
        if a.phase in ('fetch', 'all'):
            if a.targets is not None:     # explicit names (may be empty with --targets-file)
                targets = [(t, []) for t in a.targets]
            else:
                info = targets_from_frames(a.out)
                if not info:
                    log('no frame pages yet: run the index phase first')
                    return 1
                names = sorted(info, key=(lambda t: -info[t]['n_frames']) if a.order == 'frames'
                               else (lambda t: t.lower()))
                targets = [(t, [c for c, _ in info[t]['catnames'].most_common(2)]) for t in names]
            if a.targets_file:
                have = {t for t, _ in targets}
                targets += [(t.strip(), []) for t in a.targets_file.read_text().splitlines()
                            if t.strip() and not t.startswith('#') and t.strip() not in have]
            rc = run_fetch(cl, a.out, targets, a.limit, a.retry_missing, log)
        if a.phase in ('index-file', 'fetch', 'all'):
            write_index(a.out, targets_from_frames(a.out), log)
    except RuntimeError as e:
        log(f'stopped: {e} (rerun the same command to resume)')
        rc = 2
    except KeyboardInterrupt:
        log('aborted')
        rc = 130
    log(f'end (exit {rc})')
    return rc


if __name__ == '__main__':
    sys.exit(main())
