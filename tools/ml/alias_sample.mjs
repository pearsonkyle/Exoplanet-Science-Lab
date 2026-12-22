// SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// Example i of an alias pack as the network's input (for tools/ml/worker.mjs).
export function sampleOf(P, i) { return { x: P.X.slice(P.W * i, P.W * (i + 1)), s: P.S.slice(3 * i, 3 * i + 3), y: P.Y[i] }; }
