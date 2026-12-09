// The star and its planets in 3D on a page other than the analyzer: the analyzer's own scene (scene.js; fallback2d.js
// where WebGL or three.js is missing), its three cameras, the planets moving along their orbits, drag to turn, scroll
// or pinch to zoom. three.js is fetched only when the figure comes into view, and the motion stops while it is out of
// view or when the reader asks for reduced motion.
//
//   mountOrbitView(box, { teff, rstar, name, planets: [{ name, per, tmid, ars, rprs, inc, ecc, omega }] }) -> { stop() }
//   rstar (solar radii) sizes the planets' class (Jupiter-, Neptune-, Earth-size); teff colours the star.
import './orbitcard.css';
import { orbitElements } from '../core/kepler.js';
import { planetClass } from '../core/derive.js';

const RE_PER_RSUN = 109.1;                                                         // Earth radii in a solar radius
const fin = Number.isFinite;

/** The planets the view can draw (period, a/R★ and Rp/R★ known), each with its orbital elements and its look. */
export function drawablePlanets(planets, { teff, rstar } = {}) {
  return planets.filter((p) => p && p.per > 0 && p.ars > 1 && p.rprs > 0).map((p) => {
    const el = orbitElements({ per: p.per, tmid: p.tmid || 0, ars: p.ars, inc: fin(p.inc) ? p.inc : 90, ecc: p.ecc || 0, omega: p.omega || 0 });
    const rpEarth = fin(rstar) ? p.rprs * rstar * RE_PER_RSUN : NaN, teq = fin(teff) ? teff * Math.sqrt(1 / (2 * p.ars)) : NaN;
    const look = fin(rpEarth) ? planetClass(rpEarth, fin(teq) ? teq : 0).key : 'neptune';
    return { el, rprs: p.rprs, name: p.name, look, per: p.per, tmid: p.tmid || 0 };
  });
}

const COLOURS = ['#ffb454', '#5fd4ff', '#8ff0b8', '#ff7ab8', '#c8a8ff', '#f0e68c'];

export function mountOrbitView(box, sys) {
  const list = drawablePlanets(sys.planets || [], sys);
  if (!list.length) { box.innerHTML = '<p class="note">No planet here has a period, a/R★ and Rp/R★ to draw its orbit with.</p>'; return { stop() {} }; }
  box.classList.add('orbitcard');
  box.innerHTML = `<div class="oc-stage"><div class="oc-viz" role="img" aria-label="${(sys.name || 'The system').replace(/"/g, '&quot;')}: the star and ${list.length === 1 ? 'its planet' : `its ${list.length} planets`} to scale. Drag to turn, scroll or pinch to zoom."></div><div class="oc-labels"></div>`
    + `<div class="oc-inset" hidden><span>As seen from Earth · true scale</span></div>`
    + `<div class="oc-bar"><div class="seg" role="group" aria-label="Camera"><button type="button" data-view="free" class="on">Orbit</button><button type="button" data-view="earth">From Earth</button><button type="button" data-view="top">Top down</button></div>`
    + `<button type="button" class="oc-play" aria-pressed="true">Pause</button></div><p class="oc-loading note">Loading the 3D view…</p></div>`;
  const vizEl = box.querySelector('.oc-viz'), labels = box.querySelector('.oc-labels'), inset = box.querySelector('.oc-inset'), play = box.querySelector('.oc-play');
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let viz = null, raf = 0, visible = false, playing = !reduce, stopped = false;
  // time: the innermost planet goes round once every 12 s; paused, the clock stands still
  const inner = list.reduce((a, b) => (b.per < a.per ? b : a));
  let t = inner.tmid - inner.per * 0.15, last = 0;
  const rate = inner.per / 12;                                                      // days of the model per second
  play.textContent = playing ? 'Pause' : 'Play'; play.setAttribute('aria-pressed', String(playing));
  const step = (ms) => {
    raf = 0; if (stopped || !viz) return;
    if (playing && last) t += Math.min(0.1, (ms - last) / 1000) * rate;
    last = ms; viz.setTime(t);
    if (visible && playing) raf = requestAnimationFrame(step);
  };
  const go = () => { if (!raf && viz && visible) { last = 0; raf = requestAnimationFrame(step); } };
  play.addEventListener('click', () => { playing = !playing; play.textContent = playing ? 'Pause' : 'Play'; play.setAttribute('aria-pressed', String(playing)); go(); });
  box.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    if (!viz) return; viz.setView(b.dataset.view);
    box.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
    inset.hidden = true;
  }));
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
    viz.setTime(t); go();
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
