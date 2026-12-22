// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The licence of every source file, as SPDX lines at its top (who, the licence, and the papers to cite) (https://spdx.dev/learn/handling-license-info/).
//
//   node tools/licence/headers.mjs            add them where they are missing, or bring an older line up to date
//   node tools/licence/headers.mjs --check    exit 1 and list the files without them (CI)
//
// Files with a comment syntax get the lines; JSON, tables, notebooks and binaries cannot, and are covered by LICENSE and
// docs/guide/licences.md. Files that hold other people's numbers as code (DATA) get a line pointing at those terms
// instead of an MIT label. Files a tool writes and checks byte for byte (SKIP) are left as the tool writes them.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SLASH = ['// ', ''], HASH = ['# ', ''], CSS = ['/* ', ' */'], XML = ['<!-- ', ' -->'];
const STYLE = { js: SLASH, mjs: SLASH, rs: SLASH, py: HASH, sh: HASH, yml: HASH, toml: HASH, css: CSS, html: XML, vue: XML };
export const SKIP = [/^python\/esl\/_core\//, /^python\/esl\/_version\.py$/, /^src\/methods\/results\.generated\.js$/];
export const DATA = [/^src\/data\//, /^src\/core\/(optical|passbands)\.js$/];
/** The licence of the project's own files: MIT with the attribution condition written out in LICENSE. */
export const LICENCE_ID = 'MIT AND LicenseRef-ESL-Attribution';
const WHO = 'SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors';
const CITE = [['Pearson, Palafox & Griffith 2018', '10.1093/mnras/stx2761'], ['Pearson 2019', '10.3847/1538-3881/ab4e1c'], ['Pearson et al. 2022', '10.3847/1538-3881/ac8dee']]
  .map(([who, doi]) => `SPDX-FileComment: Required citation: ${who}, https://doi.org/${doi}`);

/** The lines for a file, or null when it takes none. */
export function linesFor(path) {
  const s = STYLE[path.split('.').pop()]; if (!s || SKIP.some((r) => r.test(path))) return null;
  const lines = DATA.some((r) => r.test(path)) ? ['Bundled data under the terms of their sources: docs/guide/licences.md'] : [WHO, 'SPDX-License-Identifier: ' + LICENCE_ID, ...CITE];
  return lines.map((t) => s[0] + t + s[1]);
}
const OWN = /SPDX-FileCopyrightText: 2019\S* Kyle A\. Pearson|SPDX-License-Identifier: MIT|SPDX-FileComment: (Using this\?|Required citation)|Bundled data under the terms of their sources: /;
const top = (text) => text.split(/\r?\n/, 10);
/** Whether a file has its lines, as they are today (true for a file that takes none). */
export const hasHeader = (path, text) => (linesFor(path) || []).every((l) => top(text).includes(l));
/** The file's text with today's lines: first, but after a "#!" line, a coding line or the doctype. Older ones are replaced. */
export function withHeader(path, text) {
  const L = linesFor(path); if (!L || hasHeader(path, text)) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n', rows = text.split(eol), bare = [...rows.slice(0, 10).filter((l) => !OWN.test(l)), ...rows.slice(10)].join(eol);
  const lead = (/^(#![^\n]*\n)?(#[^\n]*coding[:=][^\n]*\n)?(<!doctype[^>]*>\r?\n)?/i.exec(bare) || [''])[0];
  return lead + L.join(eol) + eol + bare.slice(lead.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check'), files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, maxBuffer: 1 << 26 }).toString().split('\0').filter(Boolean);
  let n = 0; const missing = [];
  for (const f of files) { if (!linesFor(f)) continue; let t; try { t = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; } n++; if (hasHeader(f, t)) continue; missing.push(f); if (!check) writeFileSync(join(ROOT, f), withHeader(f, t)); }
  if (check && missing.length) { console.error(`${missing.length} of ${n} source files without today's licence lines (node tools/licence/headers.mjs adds it):\n  ${missing.join('\n  ')}`); process.exit(1); }
  console.log(check ? `${n} source files, each with its licence lines` : `licence lines written in ${missing.length} of ${n} source files`);
}
