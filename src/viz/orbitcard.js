// The star and its planets in 3D on a page other than the analyzer: the analyzer's own scene (scene.js; fallback2d.js
// where WebGL or three.js is missing) under the analyzer's own controls (stage.css: the camera buttons, the Earth
// inset, the transport with "Transit" and "Full orbit" and the clock), drag to turn, scroll or pinch to zoom. three.js is fetched only when the figure comes into view, and the motion stops while it is out of
// view or when the reader asks for reduced motion.
//
//   mountOrbitView(box, { teff, rstar, name, planets: [{ name, per, tmid, ars, rprs, inc, ecc, omega }] }) -> { stop() }
//   rstar (solar radii) sizes the planets' class (Jupiter-, Neptune-, Earth-size); teff colours the star.
import './stage.css';
import './orbitcard.css';
import { orbitElements, eventTimes, phaseClock } from '../core/kepler.js';
import { planetClass } from '../core/derive.js';

const RE_PER_RSUN = 109.1;                                                         // Earth radii in a solar radius
const fin = Number.isFinite;

/** The planets the view can draw (period, a/R★ and Rp/R★ known), each with its orbital elements and its look. */
export function drawablePlanets(planets, { teff, rstar } = {}) {
  return planets.filter((p) => p && p.per > 0 && p.ars > 1 && p.rprs > 0).map((p) => {
    const el = orbitElements({ per: p.per, tmid: p.tmid || 0, ars: p.ars, inc: fin(p.inc) ? p.inc : 90, ecc: p.ecc || 0, omega: p.omega || 0 });
    const rpEarth = fin(rstar) ? p.rprs * rstar * RE_PER_RSUN : NaN, teq = fin(teff) ? teff * Math.sqrt(1 / (2 * p.ars)) : NaN;
    const look = fin(rpEarth) ? planetClass(rpEarth, fin(teq) ? teq : 0).key : 'neptune';
    return { el, rprs: p.rprs, name: p.name, look, per: p.per, tmid: p.tmid || 0, t14: eventTimes({ per: p.per, tmid: p.tmid || 0, ars: p.ars, inc: fin(p.inc) ? p.inc : 90, ecc: p.ecc || 0, omega: p.omega || 0, rprs: p.rprs }).t14 };
  });
}

const COLOURS = ['#ffb454', '#5fd4ff', '#8ff0b8', '#ff7ab8', '#c8a8ff', '#f0e68c'];

export function mountOrbitView(box, sys) {
  const list = drawablePlanets(sys.planets || [], sys);
  if (!list.length) { box.innerHTML = '<p class="note">No planet here has a period, a/R★ and Rp/R★ to draw its orbit with.</p>'; return { stop() {} }; }
  const p0 = list[0], transits = p0.t14 > 0;                                      // the first planet is the one followed, as in the analyzer
  box.classList.add('orbitcard');
  box.innerHTML = `<div class="oc-stage"><div class="oc-viz" role="img" aria-label="${(sys.name || 'The system').replace(/"/g, '&quot;')}: the star and ${list.length === 1 ? 'its planet' : `its ${list.length} planets`} to scale. Drag to turn, scroll or pinch to zoom."></div><div class="oc-labels"></div>`
    + `<div class="hud hud-tl"><div class="seg" data-role="view" role="group" aria-label="Camera"><button type="button" data-view="free" class="on">Orbit</button><button type="button" data-view="earth">From Earth</button><button type="button" data-view="top">Top down</button></div></div>`
    + `<div class="inset-frame"><span>As seen from Earth · true scale</span></div>`
    + `<div class="hud hud-b"><button type="button" class="chip oc-play" aria-label="Play or pause"></button><div class="seg" data-role="loop" role="group" aria-label="Animation range"><button type="button" data-loop="transit"${transits ? '' : ' disabled'}>Transit</button><button type="button" data-loop="orbit">Full orbit</button></div>`
    + `<span class="mono stage-clock" aria-label="Time from mid-transit and orbital phase"></span></div><p class="oc-loading note">Loading the 3D view…</p></div>`;
  const q = (s) => box.querySelector(s), vizEl = q('.oc-viz'), labels = q('.oc-labels'), inset = q('.inset-frame'), play = q('.oc-play'), clockEl = q('.stage-clock');
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let viz = null, raf = 0, visible = false, playing = !reduce, stopped = false, loop = transits ? 'transit' : 'orbit', last = 0;
  // the analyzer's ranges and default rates: a transit (±1.5 durations about mid-transit) in about 12 s, an orbit in about 20 s
  const range = () => (loop === 'transit' ? [p0.tmid - 1.5 * p0.t14, p0.tmid + 1.5 * p0.t14] : [p0.tmid - p0.per / 2, p0.tmid + p0.per / 2]);
  const rate = () => (loop === 'transit' ? (3 * p0.t14) / 12 : p0.per / 20);       // days of the model per second
  let t = range()[0];
  const show = () => { if (viz) viz.setTime(t); clockEl.textContent = phaseClock(t, p0.tmid, p0.per); };
  const sync = () => { play.textContent = playing ? '❚❚' : '▶'; play.setAttribute('aria-pressed', String(playing)); box.querySelectorAll('[data-loop]').forEach((b) => b.classList.toggle('on', b.dataset.loop === loop)); };
  const step = (ms) => {
    raf = 0; if (stopped || !viz) return;
    if (playing && last) { const [a, b] = range(); t += Math.min(0.1, (ms - last) / 1000) * rate(); if (t > b || t < a) t = a; }
    last = ms; show();
    if (visible && playing) raf = requestAnimationFrame(step);
  };
  const go = () => { if (!raf && viz && visible) { last = 0; raf = requestAnimationFrame(step); } };
  play.addEventListener('click', () => { playing = !playing; sync(); go(); });
  box.querySelectorAll('[data-loop]').forEach((b) => b.addEventListener('click', () => { loop = b.dataset.loop; t = loop === 'transit' ? range()[0] : p0.tmid - 0.15 * p0.per; sync(); show(); go(); }));
  box.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    if (!viz) return; viz.setView(b.dataset.view);
    box.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('on', x === b));
  }));
  sync(); show();
  const system = () => ({ el: list[0].el, rprs: list[0].rprs, teff: sys.teff || 5600, name: list[0].name, look: list[0].look, claret: [0.6, 0, 0, 0],
    planets: list.length > 1 ? list.map((p, i) => ({ el: p.el, rprs: p.rprs, name: p.name, look: p.look, active: i === 0, color: COLOURS[i % COLOURS.length] })) : undefined });
  async function load() {
    const fallback = async (err) => {
      vizEl.innerHTML = '';
      const { createFallbackViz } = await import('./fallback2d.js');
      viz = createFallbackViz(vizEl, labels, inset, /webgl|context/i.test(String(err)) ? 'WebGL is not available' : 'three.js could not be loaded');
      viz.setSystem(system()); go();
    };
    try { const { createViz } = await import('./scene.js'); viz = await createViz(vizEl, labels, inset, fallback); viz.setSystem(system()); }
    catch (err) { await fallback(err); }
    const ld = box.querySelector('.oc-loading'); if (ld) ld.remove();
    show(); go();
  }
  // start when the figure is (nearly) on screen; run only while it is
  const io = new IntersectionObserver((es) => {
    visible = es.some((e) => e.isIntersecting);
    if (visible && !viz && !load.started) { load.started = true; load(); }
    if (visible) go();
  }, { rootMargin: '200px' });
  io.observe(box);
  return { stop() { stopped = true; io.disconnect(); if (raf) cancelAnimationFrame(raf); } };
}
