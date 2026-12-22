// SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// The attribution the survey's published files ask for (the condition of LICENSE), as Markdown: one text for the
// survey's README, the catalogue's columns file and every host's report. The papers come from src/validation/refs.js.
import { ATTRIBUTION, REFS } from '../../src/validation/refs.js';

/** "Pearson 2019, AJ, 158, 243, https://doi.org/..." for each required paper. */
export const attributionList = () => ATTRIBUTION.map((k) => `${REFS[k].short}, ${REFS[k].where}, https://doi.org/${REFS[k].doi}`);
export const attributionMarkdown = (level = '##') => `${level} Required attribution\n\nWork that uses these results must cite these three papers (a condition of the [licence](https://github.com/pearsonkyle/Exoplanet-Science-Lab/blob/main/LICENSE)):\n\n${attributionList().map((l) => `- ${l}`).join('\n')}\n`;
