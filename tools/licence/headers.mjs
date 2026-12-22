// SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT
// The licence of every source file, as two SPDX lines at its top (https://spdx.dev/learn/handling-license-info/).
//
//   node tools/licence/headers.mjs            add them where they are missing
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
const WHO = 'SPDX-FileCopyrightText: 2019-2026 Kyle A. Pearson and contributors';

/** The two lines for a file, or null when it takes none. */
export function linesFor(path) {
  const s = STYLE[path.split('.').pop()]; if (!s || SKIP.some((r) => r.test(path))) return null;
  const two = DATA.some((r) => r.test(path)) ? ['Bundled data under the terms of their sources: docs/guide/licences.md'] : [WHO, 'SPDX-License-Identifier: MIT'];
  return two.map((t) => s[0] + t + s[1]);
}
export const hasHeader = (text) => /SPDX-License-Identifier: |Bundled data under the terms of their sources: /.test(text.slice(0, 600));
/** The file's text with the lines added: first, but after a "#!" line, a coding line or the doctype. */
export function withHeader(path, text) {
  const L = linesFor(path); if (!L || hasHeader(text)) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n', lead = (/^(#![^\n]*\n)?(#[^\n]*coding[:=][^\n]*\n)?(<!doctype[^>]*>\r?\n)?/i.exec(text) || [''])[0];
  return lead + L.join(eol) + eol + text.slice(lead.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check'), files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, maxBuffer: 1 << 26 }).toString().split('\0').filter(Boolean);
  let n = 0; const missing = [];
  for (const f of files) { if (!linesFor(f)) continue; let t; try { t = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; } n++; if (hasHeader(t)) continue; missing.push(f); if (!check) writeFileSync(join(ROOT, f), withHeader(f, t)); }
  if (check && missing.length) { console.error(`${missing.length} of ${n} source files without a licence line (node tools/licence/headers.mjs adds it):\n  ${missing.join('\n  ')}`); process.exit(1); }
  console.log(check ? `${n} source files, each with its licence line` : `licence lines added to ${missing.length} of ${n} source files`);
}
