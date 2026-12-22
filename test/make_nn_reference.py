# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
"""Reference for src/core/nn.js: the same network written independently in numpy (padded arrays, sliding windows and
einsum instead of loops), its outputs and loss on sequences with gaps, and the derivative of the loss with respect to
every parameter by central differences in float64. test/nn.test.mjs loads the weights and compares.

    .venv/bin/python test/make_nn_reference.py     (numpy)
"""
import json
import os

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

SPECS = [{
    "input": {"channels": 2, "length": 17, "scalars": 3},
    "layers": [
        {"type": "conv", "out": 4, "k": 5}, {"type": "relu"}, {"type": "pool", "k": 2},
        {"type": "conv", "out": 6, "k": 3}, {"type": "relu"}, {"type": "gpool"}, {"type": "scalars"},
        {"type": "dense", "out": 8}, {"type": "relu"}, {"type": "dense", "out": 4},
    ],
}, {  # the 2018 kind: convolution, pooling, then the sequence flattened
    "input": {"channels": 2, "length": 17, "scalars": 0},
    "layers": [
        {"type": "conv", "out": 3, "k": 3}, {"type": "relu"}, {"type": "pool", "k": 3}, {"type": "flatten"},
        {"type": "dense", "out": 5}, {"type": "relu"}, {"type": "dense", "out": 4},
    ],
}]


def conv(x, m, W, b):
    """Partial convolution: x [C, L], m [L] bool, W [O, C, K], b [O] -> y [O, L], valid [L]."""
    K = W.shape[2]
    h = K // 2
    xp = np.pad(np.where(m, x, 0.0), ((0, 0), (h, h)))
    win = sliding_window_view(xp, K, axis=1)                                  # [C, L, K]
    cnt = sliding_window_view(np.pad(m.astype(float), (h, h)), K).sum(axis=1)  # [L]
    ok = cnt > 0
    y = np.einsum("ock,clk->ol", W, win) * np.where(ok, K / np.maximum(cnt, 1), 0.0) + b[:, None]
    return np.where(ok, y, 0.0), ok


def pool(x, m, k):
    C, L = x.shape
    Lo = -(-L // k)
    xp = np.full((C, Lo * k), -np.inf)
    xp[:, :L] = np.where(m, x, -np.inf)
    mp = np.zeros(Lo * k, bool)
    mp[:L] = m
    ok = mp.reshape(Lo, k).any(axis=1)
    y = xp.reshape(C, Lo, k).max(axis=2)
    return np.where(ok, y, 0.0), ok


def gpool(x, m):
    if not m.any():
        return np.zeros(2 * x.shape[0])
    return np.concatenate([x[:, m].mean(axis=1), x[:, m].max(axis=1)])


def forward(SPEC, P, x, m, s):
    v = x
    for k, ls in enumerate(SPEC["layers"]):
        t = ls["type"]
        if t == "conv":
            v, m = conv(v, m, P[f"{k}.conv.W"], P[f"{k}.conv.b"])
        elif t == "relu":
            v = np.maximum(v, 0.0)
        elif t == "pool":
            v, m = pool(v, m, ls["k"])
        elif t == "gpool":
            v = gpool(v, m)
        elif t == "flatten":
            v = np.where(m, v, 0.0).ravel()
        elif t == "scalars":
            v = np.concatenate([v, s])
        elif t == "dense":
            v = P[f"{k}.dense.W"] @ v + P[f"{k}.dense.b"]
    return v


def loss(SPEC, P, case):
    z = forward(SPEC, P, case["x"], case["m"], case["s"])
    z = z - z.max()
    return -case["w"] * (z[case["y"]] - np.log(np.exp(z).sum()))


def one(SPEC, rs):
    C, L, S = SPEC["input"]["channels"], SPEC["input"]["length"], SPEC["input"]["scalars"]
    P, c, v = {}, C, 0
    ln = L
    for k, ls in enumerate(SPEC["layers"]):
        if ls["type"] == "conv":
            P[f"{k}.conv.W"] = rs.normal(0, 0.5, (ls["out"], c, ls["k"]))
            P[f"{k}.conv.b"] = rs.normal(0, 0.3, ls["out"])
            c = ls["out"]
        elif ls["type"] == "pool":
            ln = -(-ln // ls["k"])
        elif ls["type"] == "gpool":
            v = 2 * c
        elif ls["type"] == "flatten":
            v = c * ln
        elif ls["type"] == "scalars":
            v += S
        elif ls["type"] == "dense":
            P[f"{k}.dense.W"] = rs.normal(0, 0.5, (ls["out"], v))
            P[f"{k}.dense.b"] = rs.normal(0, 0.3, ls["out"])
            v = ls["out"]

    masks = {
        "no gaps": np.ones(L, bool),
        "gaps": np.array([1, 1, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1], bool),   # one gap wider than both kernels
        "edges missing": np.array([0, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0], bool),
        "one point": np.array([0] * 9 + [1] + [0] * 7, bool),
        "no data": np.zeros(L, bool),
    }
    cases = []
    for n, (name, m) in enumerate(masks.items()):
        cases.append({"name": name, "x": rs.normal(0, 1, (C, L)), "m": m, "s": rs.normal(0, 1, S), "y": n % 4, "w": 1.0 + 0.5 * n})

    out = {"spec": SPEC, "params": {k: {"shape": list(a.shape), "v": a.ravel().tolist()} for k, a in P.items()}, "cases": []}
    eps = 1e-6
    for case in cases:
        grad = {}
        for k, a in P.items():
            g = np.zeros(a.size)
            flat = a.reshape(-1)           # a view: the perturbation is seen by forward
            for i in range(a.size):
                keep = flat[i]
                flat[i] = keep + eps
                lp = loss(SPEC, P, case)
                flat[i] = keep - eps
                lm = loss(SPEC, P, case)
                flat[i] = keep
                g[i] = (lp - lm) / (2 * eps)
            grad[k] = g.tolist()
        out["cases"].append({"name": case["name"], "x": case["x"].ravel().tolist(), "m": case["m"].astype(int).tolist(), "s": case["s"].tolist(),
                             "y": case["y"], "w": case["w"], "logits": forward(SPEC, P, case["x"], case["m"], case["s"]).tolist(), "loss": float(loss(SPEC, P, case)), "grad": grad})
        print(f'{case["name"]:14s} loss {loss(SPEC, P, case):.6f}  logits {np.round(forward(SPEC, P, case["x"], case["m"], case["s"]), 4)}')
    return out


def main():
    rs = np.random.RandomState(20261207)
    out = {"numpy": np.__version__, "nets": [one(spec, rs) for spec in SPECS]}
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "nn_reference.json")
    with open(path, "w") as fh:
        json.dump(out, fh)
    print("wrote", path, os.path.getsize(path), "bytes")


if __name__ == "__main__":
    main()
