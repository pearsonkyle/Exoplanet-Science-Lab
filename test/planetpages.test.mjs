// The static planet pages (tools/seo/planets.mjs) rendered from the survey's results in public/survey/ and the
// template planet/index.html: one address per planet, no two alike; a title and description with the numbers; the
// schema.org Dataset parses and points at the CSV; the CSV and the page's table list every transit time; the page's
// links stay inside the site. Checked against the survey files themselves (no other reference applies).
import { readFileSync } from 'node:fs';
import { planetSlug, renderPlanetPages, readSurvey, pm } from '../tools/seo/planets.mjs';

let ok = true; const check = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (info ? '   ' + info : '')); if (!cond) ok = false; };
const root = new URL('../', import.meta.url).pathname;

check('slug: WASP-12 b', planetSlug('WASP-12 b') === 'wasp-12-b');
check('slug: TOI-216.01', planetSlug('TOI-216.01') === 'toi-216-01');
check('slug: HD 191939 b', planetSlug('HD 191939 b') === 'hd-191939-b');
check('slug: Kepler-1625 b (spaces, case)', planetSlug('  Kepler-1625  B ') === 'kepler-1625-b');
check('pm: two significant figures of the smaller error', pm({ median: 1.234567, lo: 1.2335, hi: 1.2356 }) === '1.2346 +0.0010 −0.0011', pm({ median: 1.234567, lo: 1.2335, hi: 1.2356 }));

const { index, systems } = readSurvey(root + 'public/survey');
const tpl = readFileSync(root + 'planet/index.html', 'utf8');
const site = 'https://example.org/';
const { hub, pages } = renderPlanetPages(tpl, index, systems, site);
const planets = systems.flatMap((S) => S.planets.map((P) => ({ S, P })));
check('one page per survey planet', pages.length === planets.length, `${pages.length} pages, ${planets.length} planets`);
check('addresses are distinct', new Set(pages.map((p) => p.slug)).size === pages.length);
check('the list links every page', pages.every((p) => hub.includes(`href="${p.slug}/"`)));
check('the list keeps the template\'s head', hub.includes('<meta name="esl-root" content="../">'));

for (const { S, P } of planets) {
  const pg = pages.find((p) => p.name === P.name), h = pg.html, t = P.timing && P.timing.status === 'ok' ? P.timing : null;
  const title = (h.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const desc = (h.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
  const bad = [];
  if (!title.startsWith(P.name.replace(/&/g, '&amp;') + ': ')) bad.push('title');
  if (desc.length < 80) bad.push('description');
  if (!h.includes('<meta name="esl-root" content="../../">')) bad.push('esl-root');
  if (/(?:href|src)="\.\.\/(?!\.\.\/)(?:src|assets)\//.test(h)) bad.push('asset path one level short');
  if (/href="https?:\/\/(?!example\.org)/.test(h.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ''))) bad.push('link off the site');
  const ldm = h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (t) {
    let ld = null; try { ld = JSON.parse(ldm[1]); } catch { bad.push('JSON-LD'); }
    if (ld && (ld['@type'] !== 'Dataset' || ld.url !== `${site}planet/${pg.slug}/` || ld.distribution[0].contentUrl !== `${site}planet/${pg.slug}/transit_times.csv` || ld.description.length < 50)) bad.push('Dataset');
    const rows = pg.csv.trim().split('\n').filter((l) => !l.startsWith('#')).slice(1);
    if (rows.length !== t.n || rows.length !== t.oc.length) bad.push(`csv rows ${rows.length} of ${t.n}`);
    if (Math.abs(+rows[0].split(',')[1] - t.oc[0].t) > 1e-9) bad.push('csv time');
    const cells = (h.match(/<div class="times">[\s\S]*?<\/table>/) || [''])[0].match(/<tr><td/g) || [];
    if (cells.length !== t.n) bad.push(`table rows ${cells.length} of ${t.n}`);
    if (!h.includes(`TIC ${S.tic}`)) bad.push('TIC');
  } else if (ldm || pg.csv) bad.push('Dataset or CSV without an ephemeris');
  check(`page ${pg.slug}`, !bad.length, bad.join(', ') || `${t ? t.n + ' times' : 'no ephemeris'}; "${title.slice(0, 50)}…"`);
}

const dup = { ...index, systems: [...index.systems, index.systems[0]] };
let threw = false; try { renderPlanetPages(tpl, dup, [...systems, systems[0]], site); } catch { threw = true; }
check('two planets at one address stop the build', threw);

console.log(ok ? '\nall ok' : '\nFAILURES'); process.exit(ok ? 0 : 1);
