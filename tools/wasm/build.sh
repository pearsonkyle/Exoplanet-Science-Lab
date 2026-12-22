#!/bin/sh
# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
# Builds public/wasm/mix.wasm from tools/wasm/mix.rs. Needs rustc with the wasm32-unknown-unknown target
# (rustup target add wasm32-unknown-unknown). The binary is committed, so the app and the tests need no Rust.
set -e
cd "$(dirname "$0")/../.."
mkdir -p public/wasm
rustc --target wasm32-unknown-unknown -C opt-level=3 -C panic=abort -C strip=symbols --crate-type cdylib -o public/wasm/mix.wasm tools/wasm/mix.rs
ls -l public/wasm/mix.wasm
