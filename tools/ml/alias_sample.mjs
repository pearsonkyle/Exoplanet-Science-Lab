// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Example i of an alias pack as the network's input (for tools/ml/worker.mjs).
export function sampleOf(P, i) { return { x: P.X.slice(P.W * i, P.W * (i + 1)), s: P.S.slice(3 * i, 3 * i + 3), y: P.Y[i] }; }
