// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The survey's systems into the data repository (pearsonkyle/Exoplanet-Science-Lab-data), stored two ways:
//   plain git       systems/<host>/: system.json, report.md, times.csv, timing/, figures/, <mission>/fit/, <mission>/timing/
//                   (about 50 kB a host), systems/index.json, systems/assets.json, systems/README.md
//   release assets  one <host>.tar per host with what is large: <mission>/products/*.json.gz (the timing products with
//                   the windows' flux), <mission>/lightcurve.csv.gz, <mission>/residual.json (the search with its
//                   periodogram). GitHub allows 1,000 assets a release, so the hosts are spread over eight releases,
//                   systems-0 … systems-7, by a hash of the folder name; assets.json says where each host's archive
//                   is, its size and SHA-256.
//
//   node tools/survey/publish_systems.mjs [--store data-src/systems] [--limit N] [--dry-run] [--no-push] [--hosts "A,B"]
//   node tools/survey/publish_systems.mjs fetch "WASP-47" [--store DIR]     the archive of one host, checked, unpacked in place
//
// Resumable: a host whose large files have not changed since its archive was uploaded is not uploaded again. Only
// paths under systems/ (and the allow-list line of .gitignore) are committed: other changes in the checkout are left
// alone. A host a batch is still working on (its folder in --work, comma-separated for several batches) is left for the next run. Needs gh, logged in.
import { attributionMarkdown } from './attribution.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
const REPO = fileURLToPath(new URL('../../', import.meta.url)), arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; }, has = (k) => process.argv.includes(k);
const STORE = arg('--store', join(REPO, 'data-src/systems')), DATA = join(STORE, '..'), WORK = arg('--work', '/tmp/esl-systems').split(','), GH = 'pearsonkyle/Exoplanet-Science-Lab-data', RELEASES = 8;
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }, slug = (h) => h.replace(/[^\w.-]+/g, '_');
const sh = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts }); return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') }; };
/** The release a host's archive is in: a hash of its folder name, so the answer never depends on the other hosts. */
export const releaseOf = (folder) => `systems-${parseInt(createHash('sha256').update(folder).digest('hex').slice(0, 8), 16) % RELEASES}`;
/** What goes into the archive (large) and what stays in git. */
export const isLarge = (rel) => /^[^/]+\/products\//.test(rel) || /^[^/]+\/shallow\/products\//.test(rel) || /^[^/]+\/lightcurve\.csv\.gz$/.test(rel) || /^[^/]+\/residual\.json$/.test(rel);
const walk = (d, base = '') => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name), base + e.name + '/') : [base + e.name])).sort();
const sha256 = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const assetsF = join(STORE, 'assets.json'), A = read(assetsF) || { format: 'esl-systems-assets', repository: GH, hosts: {} };

if (process.argv[2] === 'fetch') {
  const folder = slug(process.argv[3] || ''), rec = A.hosts[folder]; if (!rec) { console.error(`no archive recorded for ${process.argv[3]} in ${assetsF}`); process.exit(1); }
  const tmp = join(tmpdir(), 'esl-systems-fetch'); mkdirSync(tmp, { recursive: true });
  const r = sh('gh', ['release', 'download', rec.release, '-R', GH, '-p', rec.asset, '-D', tmp, '--clobber']); if (!r.ok) { console.error(r.out); process.exit(1); }
  if (sha256(join(tmp, rec.asset)) !== rec.sha256) { console.error('SHA-256 does not match assets.json'); process.exit(1); }
  const x = sh('tar', ['-xf', join(tmp, rec.asset), '-C', STORE]); rmSync(join(tmp, rec.asset)); console.log(x.ok ? `unpacked ${rec.asset} (${(rec.bytes / 1e6).toFixed(1)} MB) into ${join(STORE, folder)}` : x.out); process.exit(x.ok ? 0 : 1);
}

const dry = has('--dry-run'), want = arg('--hosts') ? new Set(arg('--hosts').split(',').map((s) => slug(s.trim()))) : null;
let folders = readdirSync(STORE, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('_') && existsSync(join(STORE, e.name, 'system.json')) && !WORK.some((w) => existsSync(join(w, e.name))) && (!want || want.has(e.name))).map((e) => e.name).sort();
const tmp = join(tmpdir(), 'esl-systems-publish'); mkdirSync(tmp, { recursive: true });
const have = new Map();   // release -> Set of asset names (asked once per release)
const assetsOf = (tag) => { if (have.has(tag)) return have.get(tag); const r = sh('gh', ['release', 'view', tag, '-R', GH, '--json', 'assets']); let set = null; if (r.ok) set = new Set(JSON.parse(r.out).assets.map((a) => a.name));
  else if (!dry) { const c = sh('gh', ['release', 'create', tag, '-R', GH, '--title', `ESL survey systems, part ${tag.split('-')[1]}`, '--notes', 'Per host: the timing products (windows and times), the light curves as used and the residual searches of the ESL survey. systems/assets.json in the repository says which archive holds which host, with its SHA-256; the small files (reports, tables, figures, fits) are in systems/<host>/ of the repository. Raw photometry stays at MAST.']); if (!c.ok) throw new Error(c.out); set = new Set(); }
  have.set(tag, set || new Set()); return have.get(tag); };
let up = 0, same = 0, bytes = 0, n = 0;
for (const folder of folders) {
  if (arg('--limit') && up >= +arg('--limit')) break;
  const dir = join(STORE, folder), large = walk(dir).filter(isLarge); if (!large.length) continue;
  const sig = createHash('sha256'); for (const f of large) { sig.update(f); sig.update(readFileSync(join(dir, f))); } const content = sig.digest('hex'), old = A.hosts[folder], tag = releaseOf(folder), asset = `${folder}.tar`;
  n++;
  if (old && old.content === content && old.release === tag && (dry || assetsOf(tag).has(asset))) { same++; continue; }
  if (dry) { console.log(`would upload ${asset} to ${tag} (${large.length} files)`); up++; continue; }
  const tarF = join(tmp, asset), t = sh('tar', ['-cf', tarF, '-C', STORE, ...large.map((f) => `${folder}/${f}`)]); if (!t.ok) { console.log(`${folder}: tar failed: ${t.out.slice(0, 200)}`); continue; }
  assetsOf(tag); let r = null; for (let k = 0; k < 3 && !(r && r.ok); k++) r = sh('gh', ['release', 'upload', tag, tarF, '-R', GH, '--clobber']);
  if (!r.ok) { console.log(`${folder}: upload failed: ${r.out.slice(0, 200)}`); rmSync(tarF, { force: true }); continue; }
  const size = statSync(tarF).size; A.hosts[folder] = { host: (read(join(dir, 'system.json')) || {}).host || folder, release: tag, asset, bytes: size, sha256: sha256(tarF), content, files: large.length, uploaded: new Date().toISOString().slice(0, 10) };
  rmSync(tarF); assetsOf(tag).add(asset); up++; bytes += size; if (up % 20 === 0) { writeFileSync(assetsF, JSON.stringify(A)); console.log(`  ${up} uploaded (${(bytes / 1e6).toFixed(0)} MB)`); }
}
console.log(`${n} hosts with large files: ${up} ${dry ? 'to upload' : 'uploaded'} (${(bytes / 1e6).toFixed(0)} MB), ${same} unchanged`);
if (dry) process.exit(0);
A.built = new Date().toISOString().slice(0, 10); writeFileSync(assetsF, JSON.stringify(A));

// ---- the small files: index, README, ignore rules, one commit of systems/ only ----
sh(process.execPath, [join(REPO, 'tools/survey/systems.mjs'), '--index', '--store', STORE]);
writeFileSync(join(STORE, '.gitignore'), '# large files are release assets (assets.json; tools/survey/publish_systems.mjs in the app repository)\n/_log/\n/_held/\n/*/*/products/\n/*/*/shallow/products/\n/*/*/lightcurve.csv.gz\n/*/*/residual.json\n# ZTF light curves as fetched from IRSA (tools/survey/rotation.mjs keeps only the nights, ztf_nights.csv.gz)\n/*/ztf/\n');
writeFileSync(join(STORE, 'README.md'), `# ESL survey: one folder per host, every mission

Each host of a known transiting planet through the ESL survey on its TESS, Kepler and K2 light curves
(\`tools/survey/system.mjs\` of the app repository; method and checks in its \`docs/guide/validation.md\`).

| File | Content |
|---|---|
| \`report.md\`, \`figures/\` | tables, O − C, folded transits, periodograms (SVG; the folds' numbers as CSV) |
| \`system.json\` | everything the report says, as numbers |
| \`times.csv\` | every mid-transit time of every planet and mission (BJD_TDB), with its flags |
| \`timing/<planet>.json\` | the times of all missions on one line: ephemeris, O − C, period search |
| \`<mission>/fit/\`, \`<mission>/timing/\` | the global fit and the ephemeris from that mission alone |
| \`rotation.json\` | the star's rotation: each TESS sector and ZTF field season (periodogram, autocorrelation, detection), the period and where it came from (\`tools/survey/rotation.mjs\`) |
| \`ztf_nights.csv.gz\` | ZTF photometry binned per night, the planets' transits masked, the nights the ZTF periods were measured on (ZTF: Samuel Oschin 48-inch Telescope, Palomar Observatory; NSF and the ZTF partners; data from IRSA, NASA/IPAC). IRSA's own tables are not copied |

The large files of a host are one archive among this repository's release assets: the timing products with the
windows' flux (\`<mission>/products/<planet>.json.gz\`), the light curve as used (\`<mission>/lightcurve.csv.gz\`) and
the search with the known planets subtracted (\`<mission>/residual.json\`). \`assets.json\` gives each host's release,
file name, size and SHA-256; \`node tools/survey/publish_systems.mjs fetch "<host>"\` downloads, checks and unpacks
one. \`index.json\` lists the systems; \`catalogue.csv\` is the survey as one table, a row per planet (columns in \`CATALOGUE.md\`). Raw photometry stays at MAST.

A dip listed in a report is a candidate to look at, never a detection. Reports are made by a program and most have
not been read by a person.

${attributionMarkdown()}`);
const gi = join(DATA, '.gitignore'), giText = readFileSync(gi, 'utf8'); if (!/^!\/systems\/$/m.test(giText)) writeFileSync(gi, giText.replace(/^!\/survey\/$/m, '!/survey/\n!/systems/'));
const g = (...a) => sh('git', ['-C', DATA, ...a]);
// the page files (systems/<host>/page.json.gz) are read by the site from raw.githubusercontent.com: plain git, not LFS
// (the checkout sends *.json.gz to LFS, and the raw address then serves a pointer)
const ga = join(DATA, '.gitattributes'), gaText = existsSync(ga) ? readFileSync(ga, 'utf8') : ''; if (!/^systems\/\*\* !filter/m.test(gaText)) writeFileSync(ga, gaText.replace(/\n*$/, '\n') + '# the survey\'s systems: plain git, the site reads the page files from raw.githubusercontent.com\nsystems/** !filter !diff !merge -text\n');
g('add', '--', '.gitattributes'); g('add', '--renormalize', '--', 'systems');
g('add', '--', 'systems', '.gitignore'); const staged = g('diff', '--cached', '--name-only', '--', 'systems', '.gitignore', '.gitattributes').out.trim().split('\n').filter(Boolean);
if (!staged.length) { console.log('nothing new to commit'); process.exit(0); }
const c = g('commit', '-m', `Survey systems: ${Object.keys(A.hosts).length} hosts (reports, times, fits, figures; large files as release assets)`, '--', 'systems', '.gitignore', '.gitattributes'); console.log(c.out.trim().split('\n').slice(0, 2).join(' | '));
if (!has('--no-push')) { const p = g('push', 'origin', 'HEAD'); console.log(p.ok ? 'pushed' : `push failed: ${p.out.slice(0, 300)}`); }
