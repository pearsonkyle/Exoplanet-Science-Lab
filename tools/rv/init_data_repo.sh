#!/bin/sh
# SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
# SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
# SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
# SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
# SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
# One-time set-up of the archive-copy repository from what is in data-src/ now (run from the repository root):
#
#   sh tools/rv/init_data_repo.sh https://github.com/<owner>/Exoplanet-Science-Lab-data.git
#
# Makes data-src/ a git repository with Git LFS for the large files (tools/rv/data-repo/), commits the four archive
# copies (its .gitignore is an allowlist: the opacity and other source folders stay out; they go to the repository's
# releases with tools/data/sources.mjs), and pushes to the given remote (on top of what it holds already: its README, the release tags). After this,
# .github/workflows/archives.yml keeps it up to date monthly. Full set-up: tools/data/README.md.
set -eu
remote="$1"
# refuse to start while the DACE clone is still writing (a half-written index would be committed)
if pgrep -f "clone_dace.py" >/dev/null 2>&1; then echo "clone_dace.py is still running: wait until it has finished"; exit 1; fi
cd data-src
git lfs version >/dev/null
[ -d .git ] || git init -b main
git lfs install --local
git remote get-url origin >/dev/null 2>&1 || git remote add origin "$remote"
# the remote may already have commits (its README, the tags of the source-file releases): build on them
if git fetch origin main 2>/dev/null; then git reset -q origin/main; fi
cp ../tools/rv/data-repo/README.md README.md
cp ../tools/rv/data-repo/gitattributes .gitattributes
cp ../tools/rv/data-repo/gitignore .gitignore
git add .gitattributes .gitignore README.md
for d in dace nea-rv carmenes gaia-rv catalogs tally timing tess; do [ -d "$d" ] && git add "$d"; done
[ -f MANIFEST.json ] && git add MANIFEST.json
git commit -m "Archive copies as of $(date -u +%Y-%m-%d)"
git push -u origin main
