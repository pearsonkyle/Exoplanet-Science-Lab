# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Requests to outside services are asked again a limited number of times (esl.functions._http, MAST in transits)."""
import io
import json
import urllib.error
import urllib.request

import pytest

from esl import functions as F
from esl import transits as T


class _R:
    def __init__(self, b): self.b = b
    def read(self): return self.b
    def __enter__(self): return self
    def __exit__(self, *a): pass


def _script(monkeypatch, steps):
    calls, it = [], iter(steps)

    def urlopen(req, timeout=None):
        calls.append(timeout)
        x = next(it)
        if isinstance(x, Exception):
            raise x
        return _R(x)
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr("time.sleep", lambda s: None)
    return calls


def _err(code):
    return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(b""))


def test_passing_failures_are_asked_again(monkeypatch):
    calls = _script(monkeypatch, [_err(503), urllib.error.URLError("reset"), b"ok"])
    assert F._http("https://exoplanet.science/x") == b"ok" and len(calls) == 3


def test_final_statuses_are_not(monkeypatch):
    for code in (403, 404):
        calls = _script(monkeypatch, [_err(code), b"never"])
        with pytest.raises(urllib.error.HTTPError):
            F._http("https://exoplanet.science/x")
        assert len(calls) == 1


def test_the_limit_holds(monkeypatch):
    calls = _script(monkeypatch, [_err(500)] * 20)
    with pytest.raises(urllib.error.HTTPError):
        F._http("https://a/x", tries=99)
    assert len(calls) == F.RETRY_MAX
    calls = _script(monkeypatch, [TimeoutError()] * 20)
    with pytest.raises(TimeoutError, match="did not answer in 3 tries"):
        F._http("https://a/x")
    assert len(calls) == 3


def test_mast(monkeypatch):
    rq = urllib.request.Request("https://mast.stsci.edu/x")
    calls = _script(monkeypatch, [_err(404), b"file"])          # MAST's 404 for a file that is there
    assert T._read(rq, 90) == b"file" and len(calls) == 2
    _script(monkeypatch, [json.dumps({"status": s}).encode() for s in ("ERROR", "EXECUTING")] + [json.dumps({"status": "COMPLETE", "data": [1]}).encode()])
    assert T._mast({"service": "x"}, 300) == [1]
    calls = _script(monkeypatch, [TimeoutError()] * 20)
    with pytest.raises(TimeoutError, match="MAST did not answer"):
        T._mast({"service": "x"}, 300)
    assert sum(calls) <= 300                                     # the tries share the caller's timeout
