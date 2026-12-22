// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The attribution the survey's published files ask for (the condition of LICENSE), as Markdown: one text for the
// survey's README, the catalogue's columns file and every host's report. The papers come from src/validation/refs.js.
import { ATTRIBUTION, REFS } from '../../src/validation/refs.js';

/** "Pearson 2019, AJ, 158, 243, https://doi.org/..." for each required paper. */
export const attributionList = () => ATTRIBUTION.map((k) => `${REFS[k].short}, ${REFS[k].where}, https://doi.org/${REFS[k].doi} ([BibTeX](https://exoplanet.science/attribution/${k}.bib))`);
export const attributionMarkdown = (level = '##') => `${level} Required attribution\n\nWork that uses these results must cite these three papers (a condition of the [licence](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/LICENSE)):\n\n${attributionList().map((l) => `- ${l}`).join('\n')}\n`;
