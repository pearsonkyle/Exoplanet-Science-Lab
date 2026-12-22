#!/usr/bin/env node
// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Source files of the build tools, backed up as release assets of the data repository (tools/data/README.md).
//
//   node tools/data/sources.mjs status                      what is here, its size, whether it may be published
//   node tools/data/sources.mjs publish [--dry-run] [--only a,b] [--include hitran-cia,...] [--tag sources-YYYY-MM-DD]
//   node tools/data/sources.mjs fetch [id ...] [--tag t] [--force]
//
// The catalogue is tools/data/sources.json. publish packs each source (a folder as one .tar.gz, or large files one
// asset each), and creates a release `sources-<date>` on the data repository with `gh` (logged in as someone who can
// write there). A source whose files are unchanged since the last release is not uploaded again: SOURCES.json, an
// asset of every release, says for each source which release holds its assets, so a release is always complete.
// Sources marked redistribute "check" are left out unless named in --include. fetch downloads from the newest
// release (no login needed: the repository is public), checks every SHA-256 and unpacks into place; files that
// already match are skipped.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CAT = JSON.parse(readFileSync(join(ROOT, 'tools/data/sources.json'), 'utf8'));
const REPO = process.env.DATA_REPO || CAT.repo;
const PREFIX = 'sources-';
// GitHub's addresses; a local server can stand in for both in a test
const API = process.env.SOURCES_API || 'https://api.github.com', WEB = process.env.SOURCES_WEB || 'https://github.com';

const argv = process.argv.slice(2), cmd = argv[0];
const opt = (name, dflt) => { const i = argv.indexOf('--' + name); return i < 0 ? dflt : argv[i + 1]; };
const flag = name => argv.includes('--' + name);
const list = s => (s || '').split(',').map(x => x.trim()).filter(Boolean);
const VALUED = ['--tag', '--only', '--include', '--stage'];
const rest = argv.slice(1), positional = rest.filter((a, i) => !a.startsWith('--') && !VALUED.includes(rest[i - 1]));

const where = s => s.path.startsWith('~/') ? join(homedir(), s.path.slice(2)) : join(ROOT, s.path);
const wild = pat => new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
const skipName = n => n === '.DS_Store' || n.startsWith('._') || n.endsWith('.part');
const mb = n => (n / 1048576).toFixed(n < 1048576 * 10 ? 1 : 0) + ' MB';

// top-level entries of a source, then every file under them (relative to the source's folder), sorted
function entries(s) {
  const dir = where(s);
  if (!existsSync(dir)) return null;
  const re = wild(s.match);
  return readdirSync(dir).filter(n => re.test(n) && !skipName(n)).sort();
}
function files(s) {
  const dir = where(s), top = entries(s), out = [];
  if (!top) return null;
  const walk = rel => {
    const p = join(dir, rel), st = statSync(p);
    if (st.isDirectory()) for (const n of readdirSync(p).sort()) { if (!skipName(n)) walk(join(rel, n)); }
    else out.push({ rel, size: st.size });
  };
  top.forEach(walk);
  return out;
}
async function sha256(path) {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}
// the files of a source with their hashes, and one hash over all of them (what decides whether to upload again)
async function contents(s) {
  const fs = files(s);
  if (!fs) return null;
  for (const f of fs) f.sha256 = await sha256(join(where(s), f.rel));
  const all = createHash('sha256');
  for (const f of fs) all.update(`${f.rel}\0${f.size}\0${f.sha256}\n`);
  return { files: fs, hash: all.digest('hex'), size: fs.reduce((a, f) => a + f.size, 0) };
}

function gh(args, { input, quiet } = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', input, maxBuffer: 1 << 28, stdio: [input ? 'pipe' : 'ignore', 'pipe', quiet ? 'pipe' : 'inherit'] });
  if (r.error) throw new Error('gh is needed for publish (https://cli.github.com): ' + r.error.message);
  return r;
}
async function releases() {
  const r = await fetch(`${API}/repos/${REPO}/releases?per_page=100`, { headers: { accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for the releases of ${REPO}`);
  return (await r.json()).filter(x => x.tag_name.startsWith(PREFIX) && !x.draft);
}
async function manifestOf(rel) {
  const a = rel && rel.assets.find(x => x.name === 'SOURCES.json');
  if (!a) return null;
  const r = await fetch(`${WEB}/${REPO}/releases/download/${rel.tag_name}/SOURCES.json`);
  if (!r.ok) throw new Error(`SOURCES.json of ${rel.tag_name}: ${r.status}`);
  return r.json();
}
async function latest(tag) {
  const rs = await releases();
  const rel = tag ? rs.find(x => x.tag_name === tag) : rs.filter(x => /^sources-/.test(x.tag_name)).sort((a, b) => b.tag_name.localeCompare(a.tag_name))[0];   // (the repository also has the survey's releases, systems-N)
  if (tag && !rel) throw new Error(`no release ${tag} on ${REPO}`);
  return { rel, manifest: await manifestOf(rel) };
}

async function status() {
  let prev = null;
  try { prev = (await latest()).manifest; } catch (e) { console.log(`(could not read the releases of ${REPO}: ${e.message})`); }
  console.log(`data repository ${REPO}; newest source release: ${prev ? prev.tag : 'none'}\n`);
  for (const s of CAT.sources) {
    const fs = files(s);
    const p = prev && prev.sources.find(x => x.id === s.id);
    const here = fs ? `${fs.length} files, ${mb(fs.reduce((a, f) => a + f.size, 0))}` : 'not here';
    const there = p ? `released in ${[...new Set(p.assets.map(a => a.tag))].join(', ')}` : 'not released';
    console.log(`${s.id.padEnd(20)} ${here.padEnd(22)} ${s.redistribute === 'yes' ? 'may publish' : 'CHECK terms'}   ${there}`);
  }
}

async function publish() {
  const dry = flag('dry-run'), only = list(opt('only')), include = list(opt('include'));
  const tag = opt('tag', PREFIX + new Date().toISOString().slice(0, 10));
  const stage = resolve(opt('stage', join(tmpdir(), 'esl-sources', tag)));
  for (const id of [...only, ...include]) if (!CAT.sources.some(s => s.id === id)) throw new Error(`no source "${id}" in tools/data/sources.json`);
  const { manifest: prev } = await latest().catch(e => { if (dry) { console.log(`(releases not read: ${e.message})`); return {}; } throw e; });
  if (prev && prev.tag === tag) throw new Error(`release ${tag} exists: give another --tag`);
  mkdirSync(stage, { recursive: true });

  const out = { tag, repo: REPO, created: new Date().toISOString(), about: CAT.about, sources: [] }, upload = [];
  for (const s of CAT.sources) {
    const old = prev && prev.sources.find(x => x.id === s.id);
    const chosen = !only.length || only.includes(s.id);
    const allowed = s.redistribute === 'yes' || include.includes(s.id) || !!old;   // once published, it stays
    const { id, path, match, pack, what, origin, licence, credit, used_by, redistribute } = s;
    const meta = { id, path, match, pack, what, origin, licence, credit, used_by, redistribute };
    if (!allowed) { console.log(`${id}: left out (terms to check; --include ${id} once decided)`); continue; }
    const c = chosen ? await contents(s) : null;
    if (!c) {
      if (old) { out.sources.push(old); console.log(`${id}: ${chosen ? 'not here' : 'not chosen'}, kept from ${old.assets[0].tag}`); }
      else console.log(`${id}: ${chosen ? 'not here' : 'not chosen'}, never released`);
      continue;
    }
    const entry = { ...meta, size: c.size, hash: c.hash, files: c.files };
    if (old && old.hash === c.hash) {
      out.sources.push({ ...entry, assets: old.assets });
      console.log(`${id}: unchanged since ${old.assets[0].tag}`);
      continue;
    }
    if (pack === 'files') {
      entry.assets = c.files.map(f => ({ name: basename(f.rel), size: f.size, sha256: f.sha256, tag, unpack: 'file', rel: f.rel }));
      for (const f of c.files) upload.push(join(where(s), f.rel));
    } else {
      const name = `${id}.tar.gz`, file = join(stage, name);
      const env = { ...process.env, COPYFILE_DISABLE: '1', GZIP: '-n' };
      const extra = process.platform === 'darwin' ? ['--no-mac-metadata', '--no-xattrs'] : [];
      const r = spawnSync('tar', [...extra, '-czf', file, '-C', where(s), '--', ...entries(s)], { env, stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`tar failed for ${id}`);
      entry.assets = [{ name, size: statSync(file).size, sha256: await sha256(file), tag, unpack: 'tar' }];
      upload.push(file);
    }
    for (const a of entry.assets) if (a.size >= 2 ** 31) throw new Error(`${a.name} is ${mb(a.size)}: release assets must be under 2 GiB`);
    out.sources.push(entry);
    console.log(`${id}: ${old ? 'changed' : 'new'}, ${entry.assets.length} asset(s), ${mb(entry.assets.reduce((a, x) => a + x.size, 0))}`);
  }
  const names = upload.map(p => basename(p));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new Error(`two assets named ${dup}`);
  if (!upload.length) { console.log('\nnothing changed: no release made'); return; }

  const mpath = join(stage, 'SOURCES.json');
  writeFileSync(mpath, JSON.stringify(out, null, 1) + '\n');
  const notes = [`Source files of [Exoplanet Science Lab](https://github.com/pearsonkyle/Exoplanet-Science-Lab)'s build tools, ${tag.slice(PREFIX.length)}.`,
    'Fetch them with `node tools/data/sources.mjs fetch` in that repository (SHA-256 checked). Sources unchanged since an earlier release keep their assets there; SOURCES.json lists every file and where it is.', '',
    '| Source | What | Size | Licence | Cite | In |', '|---|---|---|---|---|---|',
    ...out.sources.map(e => `| ${e.id} | ${e.what} ([origin](${(e.origin.match(/https?:\/\/\S+?(?=[ ,;)]|$)/) || [''])[0]})) | ${mb(e.size)} | ${e.licence} | ${e.credit} | ${[...new Set(e.assets.map(a => a.tag))].join(', ')} |`), '',
    'The data belong to their authors; the licence of each source is its own and nothing here is relicensed. Copies are kept so the build can be repeated if a service changes or goes away.'].join('\n');
  writeFileSync(join(stage, 'NOTES.md'), notes + '\n');
  const total = upload.reduce((a, p) => a + statSync(p).size, 0);
  console.log(`\n${upload.length} files to upload (${mb(total)}) and SOURCES.json; staged in ${stage}`);
  if (dry) { console.log('dry run: nothing uploaded'); return; }

  if (gh(['release', 'view', tag, '--repo', REPO], { quiet: true }).status !== 0) {
    const r = gh(['release', 'create', tag, '--repo', REPO, '--title', `Source files ${tag.slice(PREFIX.length)}`, '--notes-file', join(stage, 'NOTES.md')]);
    if (r.status !== 0) throw new Error('gh release create failed');
  }
  // one file at a time, skipping what an interrupted run already uploaded: run publish again with the same --tag
  const have = new Set(JSON.parse(gh(['release', 'view', tag, '--repo', REPO, '--json', 'assets'], { quiet: true }).stdout || '{"assets":[]}').assets.map(a => a.name));
  for (const [i, p] of upload.entries()) {
    if (have.has(basename(p))) continue;
    console.log(`[${i + 1}/${upload.length}] ${basename(p)} (${mb(statSync(p).size)})`);
    for (let k = 0; ; k++) {
      if (gh(['release', 'upload', tag, p, '--repo', REPO, '--clobber']).status === 0) break;
      if (k === 2) throw new Error(`upload of ${basename(p)} failed three times; run publish again with --tag ${tag}`);
    }
  }
  if (gh(['release', 'upload', tag, mpath, '--repo', REPO, '--clobber']).status !== 0) throw new Error('upload of SOURCES.json failed');
  console.log(`\nreleased ${tag} on ${REPO}`);
}

async function download(url, file, sha) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${r.status}`);
      const h = createHash('sha256');
      const tee = Readable.fromWeb(r.body);
      tee.on('data', b => h.update(b));
      await pipeline(tee, createWriteStream(file));
      const got = h.digest('hex');
      if (got !== sha) throw new Error(`SHA-256 ${got.slice(0, 12)}… is not ${sha.slice(0, 12)}…`);
      return;
    } catch (e) {
      rmSync(file, { force: true });
      if (k === 2) throw new Error(`${basename(file)}: ${e.message}`);
      console.log(`  retry (${e.message})`);
    }
  }
}

async function fetchSources() {
  const { rel, manifest } = await latest(opt('tag'));
  if (!manifest) throw new Error(`no source release on ${REPO} yet (node tools/data/sources.mjs publish)`);
  const want = positional, force = flag('force');
  for (const id of want) if (!manifest.sources.some(s => s.id === id)) throw new Error(`no source "${id}" in ${manifest.tag} (has: ${manifest.sources.map(s => s.id).join(', ')})`);
  console.log(`from ${REPO} ${rel.tag_name}`);
  for (const s of manifest.sources) {
    if (want.length && !want.includes(s.id)) continue;
    const dir = where(s);
    // already here and equal?
    const missing = s.files.filter(f => { const p = join(dir, f.rel); return !existsSync(p) || statSync(p).size !== f.size; });
    if (!force && !missing.length) {
      let same = true;
      for (const f of s.files) if (await sha256(join(dir, f.rel)) !== f.sha256) { same = false; break; }
      if (same) { console.log(`${s.id}: up to date in ${relative(ROOT, dir) || dir}`); continue; }
    }
    console.log(`${s.id}: ${mb(s.assets.reduce((a, x) => a + x.size, 0))} -> ${s.path}  (${s.licence}; cite ${s.credit})`);
    mkdirSync(dir, { recursive: true });
    for (const a of s.assets) {
      const url = `${WEB}/${REPO}/releases/download/${a.tag}/${encodeURIComponent(a.name)}`;
      if (a.unpack === 'file') {
        const dest = join(dir, a.rel);
        if (!force && existsSync(dest) && statSync(dest).size === a.size && await sha256(dest) === a.sha256) continue;
        mkdirSync(dirname(dest), { recursive: true });
        await download(url, dest + '.part', a.sha256);
        renameSync(dest + '.part', dest);
      } else {
        const tmp = join(tmpdir(), `esl-${a.tag}-${a.name}`);
        await download(url, tmp, a.sha256);
        const r = spawnSync('tar', ['-xzf', tmp, '-C', dir], { stdio: 'inherit' });
        rmSync(tmp, { force: true });
        if (r.status !== 0) throw new Error(`tar could not unpack ${a.name}`);
      }
    }
  }
}

const run = { status, publish, fetch: fetchSources }[cmd];
if (!run) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => !/^\/\/ SPDX-/.test(l)).slice(1, 16).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(cmd ? 1 : 0); }
run().catch(e => { console.error('error: ' + e.message); process.exit(1); });
