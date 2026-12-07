/* =========================================================================
   CRMSN — little planets.
   Every song is a planet made of its own sound. The song's 24 bands (viz/<file>.bin, the whole song at
   16 frames a second) are laid out as a path spiralling around the globe from the north pole (the start)
   to the south pole (the end): bass is the ridge down the middle of the path, the highs spread out to its
   edges, so loud passages are mountain ranges and quiet ones are plains.
   Sumi stands on "now" and the planet turns under her. Ground you haven't heard is pale; what you have
   heard gets painted, and on every beat (beats/<file>.json) something grows there. The planet remembers
   what you've heard (localStorage), so the garden is still there next time.
   The DOM side (player, HUD) is player.js; everything musical arrives through window.crmsn.
   ========================================================================= */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const C = window.crmsn;
const root = document.documentElement;
const $ = id => document.getElementById(id);
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, u) => a + (b - a) * u;
const ease = (dt, tau) => 1 - Math.exp(-dt / tau);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const D = Math.PI / 180, PI = Math.PI;
const MODEL = 'sumi/sumi.vrm?v=1';
const reduced = C.reduced;
const loadNote = $('loadNote');
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const hashStr = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const rngOf = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

/* =========================================================================
   renderer
   ========================================================================= */
const canvas = $('gl');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  if (!renderer.capabilities.isWebGL2) throw new Error('webgl2');
} catch (e) {
  root.classList.add('no-gl');
  loadNote.textContent = 'this browser can\'t draw the planet, but the music still plays';
  throw e;
}
const PR_MAX = Math.min(devicePixelRatio || 1, 1.5);
let W = innerWidth, H = innerHeight, PR = PR_MAX;
renderer.setPixelRatio(PR);
renderer.setSize(W, H, false);
renderer.toneMapping = THREE.NoToneMapping;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, W / H, 0.05, 400);

/* =========================================================================
   the geometry of a song-planet
   ========================================================================= */
const R = 6, K = 10, PHI0 = .13 * PI, PHI1 = .87 * PI, HMAX = 1.0;
const NB = 24, ROWS = 26, LEVEL_ROW = 24, HEARD_ROW = 25;

// a point on the unit sphere for song position t (0–1) and offset w across the path (−.5 to .5)
function posAt(t, w, out) {
  const x = t * K + w, phi = PHI0 + x / K * (PHI1 - PHI0);
  const c = ((t * K) % 1 + 1) % 1, lam = c * 2 * PI - PI;
  return out.set(Math.sin(phi) * Math.cos(lam), Math.cos(phi), Math.sin(phi) * Math.sin(lam));
}
// and back: a point on the unit sphere → (t, w)
function twAt(p) {
  const phi = Math.acos(clamp(p.y, -1, 1)), c = (Math.atan2(p.z, p.x) + PI) / (2 * PI);
  const x = (phi - PHI0) / (PHI1 - PHI0) * K, n = Math.floor(x - c + .5);
  return { t: (n + c) / K, w: x - (n + c) };
}

/* the song as a texture: one column per moment, rows 0–23 the bands, 24 the level, 25 "heard" */
let N = 512, dat = new Uint8Array(N * ROWS), tex = null, dataFile = '';
function makeTex() {
  if (tex) tex.dispose();
  tex = new THREE.DataTexture(dat, N, ROWS, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  if (pU) { pU.uData.value = tex; }
}
function samp(row, t) {
  const x = clamp(t * N - .5, 0, N - 1), i = Math.floor(x), f = x - i, j = Math.min(i + 1, N - 1);
  return (dat[row * N + i] * (1 - f) + dat[row * N + j] * f) / 255;
}
function bandAt(t, a) {
  const y = clamp(a, 0, 1) * 23, r0 = Math.floor(y), r1 = Math.min(23, r0 + 1), f = y - r0;
  return samp(r0, t) * (1 - f) + samp(r1, t) * f;
}
function heightAt(t, w) {
  if (t < 0 || t > 1) return .03;
  const b = bandAt(t, Math.abs(w) * 2);
  return (.03 + b * HMAX * (1 - Math.abs(w) * 2 * .55)) * (1 - smooth(.25, .5, Math.abs(w)));
}
// before a song's shape arrives (or if it can't): soft seeded hills
function placeholder(seed) {
  N = 512; dat = new Uint8Array(N * ROWS);
  const r = rngOf(seed), ph = [r() * 6, r() * 6, r() * 6];
  for (let i = 0; i < N; i++) for (let k = 0; k < NB; k++) {
    const u = i / N, v = .22 + .16 * Math.sin(u * 40 + ph[0] + k * .3) + .1 * Math.sin(u * 97 + ph[1] - k * .5) + .08 * Math.sin(u * 13 + ph[2]);
    dat[k * N + i] = clamp(v * (1 - k / 40), 0, 1) * 255;
  }
  makeTex();
}
function fromViz(viz) {
  const n = viz.n; N = clamp(n, 64, 8192); dat = new Uint8Array(N * ROWS);
  const f = viz.f, s = viz.stride, nb = viz.nb;
  for (let i = 0; i < N; i++) {
    const o = Math.min(n - 1, Math.floor((i + .5) * n / N)) * s;
    for (let k = 0; k < NB; k++) {
      const v = f[o + Math.floor(k * nb / NB)] / 255;
      dat[k * N + i] = Math.pow(clamp((v - .28) / .72, 0, 1), 1.25) * 255;
    }
    dat[LEVEL_ROW * N + i] = f[o + nb + 1];
  }
  const tmp = new Uint8Array(N);
  for (let k = 0; k < NB; k++) {
    const o = k * N;
    for (let i = 0; i < N; i++) tmp[i] = (dat[o + Math.max(0, i - 1)] + 2 * dat[o + i] + dat[o + Math.min(N - 1, i + 1)]) >> 2;
    dat.set(tmp, o);
  }
  makeTex();
}

/* ---------- what you've heard: painted on the planet, and remembered ---------- */
const BINS = 256;
let heardCount = 0, heardDirty = false, lastCol = -1, upAt = 0;
const heardKey = f => 'crmsn-planet-heard:' + f;
function loadHeard(file) {
  heardCount = 0;
  const hex = C.store.get(heardKey(file));
  if (!hex || hex.length !== BINS / 4) return;
  for (let b = 0; b < BINS; b++) {
    if (!((parseInt(hex[b >> 2], 16) >> (3 - (b & 3))) & 1)) continue;
    const i0 = Math.floor(b * N / BINS), i1 = Math.floor((b + 1) * N / BINS);
    for (let i = i0; i < i1; i++) if (!dat[HEARD_ROW * N + i]) { dat[HEARD_ROW * N + i] = 255; heardCount++; }
  }
}
function saveHeard() {
  if (!dataFile || !heardCount) return;
  let hex = '';
  for (let q = 0; q < BINS / 4; q++) {
    let v = 0;
    for (let j = 0; j < 4; j++) {
      const b = q * 4 + j, i0 = Math.floor(b * N / BINS), i1 = Math.max(i0 + 1, Math.floor((b + 1) * N / BINS));
      let h = 0; for (let i = i0; i < i1; i++) if (dat[HEARD_ROW * N + i]) h++;
      if (h * 2 >= i1 - i0) v |= 1 << (3 - j);
    }
    hex += v.toString(16);
  }
  C.store.set(heardKey(dataFile), hex);
}
function markHeard(i0, i1) {
  for (let i = Math.max(0, i0); i <= Math.min(N - 1, i1); i++) if (!dat[HEARD_ROW * N + i]) { dat[HEARD_ROW * N + i] = 255; heardCount++; heardDirty = true; }
}
addEventListener('pagehide', saveHeard);
setInterval(saveHeard, 15000);

/* =========================================================================
   palettes: every planet gets its own, picked by the song
   ========================================================================= */
const PALETTES = [
  { name: 'strawberry', top: '#8ec5ff', hor: '#ffe3ec', low: '#ff4d6d', mid: '#ffb36b', high: '#7ad9c5', peak: '#fff4d6', blank: '#efe9f3', accent: '#ff2e55', cap: '#ffffff', plants: ['#3fae7a', '#ff7aa2', '#9fd8ff'] },
  { name: 'matcha', top: '#9fd8ff', hor: '#f4ffe6', low: '#2f9e6e', mid: '#b5e06b', high: '#ffd166', peak: '#ffffff', blank: '#eef0e8', accent: '#e0284f', cap: '#ffffff', plants: ['#1f7a55', '#ff8fab', '#c7f0ff'] },
  { name: 'lavender', top: '#7766e0', hor: '#ffc6d9', low: '#c33c7a', mid: '#8b7cf6', high: '#6fe3ff', peak: '#fff1fb', blank: '#e7e3f5', accent: '#ff3d7f', cap: '#fbf7ff', plants: ['#4b3fae', '#ffd166', '#bff6ff'] },
  { name: 'sherbet', top: '#ffb3c7', hor: '#fff3c4', low: '#ff6a4d', mid: '#ffd23f', high: '#5ec8ff', peak: '#ffffff', blank: '#f6efe6', accent: '#ff2e4d', cap: '#ffffff', plants: ['#2bb38a', '#ff5fa2', '#a9e8ff'] },
  { name: 'mint', top: '#4fc3d9', hor: '#e9fff7', low: '#1f9e9e', mid: '#8fe3c2', high: '#ffa3c4', peak: '#ffffff', blank: '#e6f2f0', accent: '#e8174a', cap: '#ffffff', plants: ['#14806f', '#ffb3c6', '#fff3a8'] },
];
let pal = PALETTES[0];
const col = h => new THREE.Color(h);

/* =========================================================================
   the planet
   ========================================================================= */
const planet = new THREE.Group(); scene.add(planet);
const SUN = new THREE.Vector3(.45, .85, .55).normalize();
let pU = null;
pU = {
  uData: { value: null }, uR: { value: R }, uK: { value: K }, uPhi0: { value: PHI0 }, uPhi1: { value: PHI1 }, uHmax: { value: HMAX },
  uNow: { value: 0 }, uNight: { value: 0 }, uSun: { value: SUN }, uCamPos: { value: new THREE.Vector3() },
  uLow: { value: col(pal.low) }, uMid: { value: col(pal.mid) }, uHigh: { value: col(pal.high) }, uPeak: { value: col(pal.peak) },
  uBlank: { value: col(pal.blank) }, uAccent: { value: col(pal.accent) }, uCap: { value: col(pal.cap) },
};
const planetMat = new THREE.ShaderMaterial({
  uniforms: pU,
  vertexShader: /* glsl */`
    uniform sampler2D uData; uniform float uR, uK, uPhi0, uPhi1, uHmax;
    varying vec3 vWorld; varying float vT, vA, vBand, vCap;
    const float PI = 3.14159265;
    void main() {
      vec3 p = normalize(position);
      float phi = acos(clamp(p.y, -1., 1.));
      float c = (atan(p.z, p.x) + PI) / (2. * PI);
      float x = (phi - uPhi0) / (uPhi1 - uPhi0) * uK;
      float n = floor(x - c + .5);
      float t = (n + c) / uK, w = x - (n + c), a = abs(w) * 2.;
      float cap = (t < 0. || t > 1.) ? 1. : 0.;
      float b = cap > .5 ? 0. : texture2D(uData, vec2(t, (a * 23. + .5) / 26.)).r;
      float h = cap > .5 ? .03 : (.03 + b * uHmax * (1. - a * .55)) * (1. - smoothstep(.25, .5, abs(w)));   // a ridge: highest along the bass
      vT = t; vA = a; vBand = b; vCap = cap;
      vec4 wp = modelMatrix * vec4(p * (uR + h), 1.);
      vWorld = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D uData; uniform float uNow, uK, uNight;
    uniform vec3 uSun, uCamPos, uLow, uMid, uHigh, uPeak, uBlank, uAccent, uCap;
    varying vec3 vWorld; varying float vT, vA, vBand, vCap;
    void main() {
      vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
      float d = dot(n, uSun);
      float l = d > .45 ? 1. : d > .02 ? .8 : .62;                    // three tones, like a picture book
      float heard = vCap > .5 ? 1. : texture2D(uData, vec2(vT, 25.5 / 26.)).r;
      vec3 band = vA < .5 ? mix(uLow, uMid, vA * 2.) : mix(uMid, uHigh, vA * 2. - 1.);
      vec3 painted = mix(band, uPeak, smoothstep(.6, .95, vBand));
      vec3 blank = mix(uBlank, band, .22) * (.88 + vBand * .16);   // unheard: a faint sketch of its colours
      vec3 col = mix(blank, painted, smoothstep(.2, .8, heard));
      if (vCap > .5) col = uCap;
      col *= mix(.8, 1., smoothstep(.97, .8, vA));                   // furrows between the turns
      col *= l;
      float dn = abs(vT - uNow) * uK;                                 // how far from now, in turns
      float on = 1. - vCap;
      col = mix(col, uAccent, smoothstep(.0032, .0008, dn) * on * .75);   // the line of now
      col += uAccent * smoothstep(.06, 0., dn) * .12 * on;
      vec3 V = normalize(uCamPos - vWorld);
      col += pow(1. - max(dot(n, V), 0.), 3.) * mix(vec3(.22), vec3(.15, .18, .4), uNight);
      col *= 1. - uNight * .25;
      gl_FragColor = vec4(col, 1.);
      #include <colorspace_fragment>
    }`,
});
const planetMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 600, 360), planetMat);
planetMesh.frustumCulled = false;
planet.add(planetMesh);

/* ---------- the sky: day close up, space when you zoom out ---------- */
const sU = { uTop: { value: col(pal.top) }, uHor: { value: col(pal.hor) }, uSun: { value: SUN }, uNight: { value: 0 }, uTime: { value: 0 } };
const sky = new THREE.Mesh(new THREE.SphereGeometry(200, 32, 16), new THREE.ShaderMaterial({
  uniforms: sU, side: THREE.BackSide, depthWrite: false,
  vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position = p.xyww; }',
  fragmentShader: /* glsl */`
    uniform vec3 uTop, uHor, uSun; uniform float uNight, uTime; varying vec3 vDir;
    float hash(vec3 p) { p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main() {
      vec3 d = normalize(vDir);
      vec3 day = mix(uHor, uTop, smoothstep(-.15, .75, d.y));
      vec3 night = mix(vec3(.12, .07, .22), vec3(.02, .02, .07), smoothstep(-.3, .8, d.y));
      vec3 col = mix(day, night, uNight);
      float s = max(dot(d, uSun), 0.);
      col += vec3(1., .97, .9) * (smoothstep(.9985, .999, s) * (1. - uNight) + pow(s, 12.) * .25 * (1. - uNight));
      vec3 q = d * 160.; vec3 id = floor(q); float h = hash(id);
      float star = step(.993, h) * smoothstep(.45, .0, length(fract(q) - .5)) * (.6 + .4 * sin(uTime * 3. + h * 50.));
      col += star * uNight;
      gl_FragColor = vec4(col, 1.);
      #include <colorspace_fragment>
    }`,
}));
sky.frustumCulled = false; sky.renderOrder = -1; scene.add(sky);

/* ---------- light, for Sumi and the garden ---------- */
const sunLight = new THREE.DirectionalLight(0xffffff, 1.6); sunLight.position.copy(SUN).multiplyScalar(20); scene.add(sunLight);
const hemi = new THREE.HemisphereLight(0xffffff, 0xffd6e0, .9); scene.add(hemi);
const gradientMap = (() => { const t = new THREE.DataTexture(new Uint8Array([90, 180, 255]), 3, 1, THREE.RedFormat); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t; })();

/* =========================================================================
   the garden: one thing grows on every beat you've heard. Trees near the bass ridge, flowers in the
   middle, crystals out where the highs are. They all bop on the beat.
   ========================================================================= */
const bob = { uBounce: { value: 0 }, uTime: { value: 0 } };
function toon(extra = {}) {
  const m = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap, ...extra });
  m.onBeforeCompile = sh => {
    sh.uniforms.uBounce = bob.uBounce; sh.uniforms.uTime = bob.uTime;
    sh.vertexShader = 'uniform float uBounce; uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = instanceMatrix[3].x * 3.1 + instanceMatrix[3].z * 1.7;
        transformed.x += sin(uTime * 1.6 + ph) * transformed.y * .06;
        transformed.y *= 1. + uBounce * (.7 + .3 * sin(ph));
        transformed.xz *= 1. - uBounce * .35;
      #endif`);
  };
  return m;
}
function paint(g, rgb) {
  const n = g.attributes.position.count, c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { c[i * 3] = rgb[0]; c[i * 3 + 1] = rgb[1]; c[i * 3 + 2] = rgb[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
const prep = g => { g = g.index ? g.toNonIndexed() : g; g.deleteAttribute('uv'); return g; };
const GEO = {
  tree: mergeGeometries([
    paint(prep(new THREE.CylinderGeometry(.05, .07, .36, 6).translate(0, .18, 0)), [.42, .28, .24]),
    paint(prep(new THREE.ConeGeometry(.3, .55, 7).translate(0, .58, 0)), [1, 1, 1]),
    paint(prep(new THREE.ConeGeometry(.22, .45, 7).translate(0, .88, 0)), [1, 1, 1]),
  ]),
  flower: mergeGeometries([
    paint(prep(new THREE.CylinderGeometry(.018, .022, .42, 5).translate(0, .21, 0)), [.55, .8, .5]),
    paint(prep(new THREE.DodecahedronGeometry(.12, 0).scale(1, .55, 1).translate(0, .44, 0)), [1, 1, 1]),
    paint(prep(new THREE.IcosahedronGeometry(.05, 0).translate(0, .49, 0)), [1, .92, .45]),
  ]),
  crystal: mergeGeometries([
    paint(prep(new THREE.OctahedronGeometry(.15, 0).scale(1, 2.6, 1).translate(0, .3, 0)), [1, 1, 1]),
    paint(prep(new THREE.OctahedronGeometry(.09, 0).scale(1, 2.4, 1).rotateZ(.5).translate(.12, .18, 0)), [.9, .95, 1]),
  ]),
};
const MAXP = 1400;
const kinds = ['tree', 'flower', 'crystal'];
const inst = {};
for (const k of kinds) {
  const m = new THREE.InstancedMesh(GEO[k], toon(k === 'crystal' ? { emissive: 0x222233 } : {}), MAXP);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.count = 0; m.frustumCulled = false;
  m.setColorAt(0, new THREE.Color(1, 1, 1));
  planet.add(m); inst[k] = m;
}
let plants = [], growing = [], gardenFor = '';
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), _y = new THREE.Vector3(0, 1, 0), _yaw = new THREE.Quaternion();
function buildGarden() {
  const file = C.file, dur = C.duration;
  if (!file || !dur || dataFile !== file) return;
  gardenFor = file + (C.grid ? '+grid' : '');
  const r = rngOf(hashStr(file) ^ 0x5eed);
  plants = []; growing = [];
  const counts = { tree: 0, flower: 0, crystal: 0 };
  const times = [];
  if (C.grid) for (const b of C.grid.beats) times.push(b);
  else for (let x = .25; x < dur; x += .5) times.push(x);
  const pc = pal.plants.map(h => new THREE.Color(h));
  for (const tb of times) {
    const t = tb / dur; if (t < 0 || t > 1) continue;
    const lv = samp(LEVEL_ROW, t);
    if (lv < .2 && r() < .75) continue;
    const many = 1 + (r() < lv * .9 ? 1 : 0);
    for (let j = 0; j < many; j++) {
      const side = r() < .5 ? -1 : 1, aw = .13 + r() * .33, w = side * aw, a = aw * 2;
      const kind = a < .5 ? 'tree' : a < .74 ? 'flower' : 'crystal';
      const b = bandAt(t, a);
      if (b < .1 || counts[kind] >= MAXP) continue;
      const idx = counts[kind]++;
      posAt(t, w, _p);
      const up = _p.clone();
      const pos = up.clone().multiplyScalar(R + heightAt(t, w) - .02);
      const q = new THREE.Quaternion().setFromUnitVectors(_y, up).multiply(_yaw.setFromAxisAngle(_y, r() * PI * 2));
      const size = (kind === 'tree' ? .45 : kind === 'flower' ? .55 : .5) * (.55 + b * 1.1) * (.85 + r() * .3);
      plants.push({ kind, idx, t, pos, q, size, shown: false, born: 0 });
      const c = pc[kinds.indexOf(kind)].clone().offsetHSL((r() - .5) * .08, (r() - .5) * .2, (r() - .5) * .14);
      inst[kind].setColorAt(idx, c);
      inst[kind].setMatrixAt(idx, ZERO);
    }
  }
  for (const k of kinds) { inst[k].count = counts[k]; inst[k].instanceMatrix.needsUpdate = true; if (inst[k].instanceColor) inst[k].instanceColor.needsUpdate = true; }
  showHeardPlants(true);
}
function showHeardPlants(initial) {
  const now = performance.now() / 1000;
  for (const p of plants) {
    if (p.shown) continue;
    const i = clamp(Math.floor(p.t * N), 0, N - 1);
    if (!dat[HEARD_ROW * N + i]) continue;
    p.shown = true; p.born = now + (initial ? Math.random() * .8 : 0);
    growing.push(p);
  }
}
const elastic = x => x >= 1 ? 1 : 1 - Math.pow(2, -9 * x) * Math.cos(x * 9.5);
function tickGarden() {
  if (!growing.length) return;
  const now = performance.now() / 1000;
  const touched = new Set();
  growing = growing.filter(p => {
    const u = clamp((now - p.born) / .9, 0, 1);
    _m.compose(p.pos, p.q, _s.setScalar(p.size * elastic(u)));
    inst[p.kind].setMatrixAt(p.idx, _m); touched.add(p.kind);
    return u < 1;
  });
  for (const k of touched) inst[k].instanceMatrix.needsUpdate = true;
}

/* ---------- clouds drifting over the planet ---------- */
const clouds = new THREE.Group(); planet.add(clouds);
{
  const soft = new THREE.DataTexture(new Uint8Array([200, 235, 255]), 3, 1, THREE.RedFormat); soft.minFilter = soft.magFilter = THREE.NearestFilter; soft.needsUpdate = true;
  const r = rngOf(7), mat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: soft });
  for (let i = 0; i < 9; i++) {
    const parts = [];
    const n = 3 + Math.floor(r() * 3);
    for (let j = 0; j < n; j++) parts.push(prep(new THREE.IcosahedronGeometry(.3 + r() * .26, 2)).scale(1, .7, 1).translate((j - (n - 1) / 2) * .36, r() * .12, (r() - .5) * .3));
    const g = mergeGeometries(parts.map(p => { p.deleteAttribute('normal'); return p; }));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    _p.set(r() - .5, (r() - .5) * 1.4, r() - .5).normalize();
    m.position.copy(_p).multiplyScalar(R + 2.7 + r() * .5);
    m.quaternion.setFromUnitVectors(_y, _p);
    clouds.add(m);
  }
}

/* ---------- confetti, on the big downbeats ---------- */
const NC = reduced ? 0 : 360;
const conf = new THREE.InstancedMesh(new THREE.PlaneGeometry(.07, .12), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), Math.max(1, NC));
conf.frustumCulled = false; conf.count = NC; scene.add(conf);
const cP = Array.from({ length: NC }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), life: 0 }));
for (let i = 0; i < NC; i++) { conf.setMatrixAt(i, ZERO); conf.setColorAt(i, new THREE.Color(1, 1, 1)); }
let cNext = 0;
function burst(n, from) {
  const cols = [pal.accent, pal.low, pal.mid, pal.high, ...pal.plants].map(h => new THREE.Color(h));
  for (let k = 0; k < n && NC; k++) {
    const c = cP[cNext]; conf.setColorAt(cNext, cols[k % cols.length]); cNext = (cNext + 1) % NC;
    c.p.copy(from); c.v.set((Math.random() - .5) * 5, 3.5 + Math.random() * 3.5, (Math.random() - .5) * 4);
    c.w.set(Math.random() * 12, Math.random() * 12, Math.random() * 12); c.life = 2.6;
  }
  if (conf.instanceColor) conf.instanceColor.needsUpdate = true;
}
const _cq = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1), _g = new THREE.Vector3();
function tickConfetti(dt) {
  let any = false;
  for (let i = 0; i < NC; i++) {
    const c = cP[i]; if (c.life <= 0) continue; any = true;
    c.life -= dt;
    _g.copy(c.p).normalize().multiplyScalar(-7);
    c.v.addScaledVector(_g, dt).multiplyScalar(1 - dt * 1.4);
    c.p.addScaledVector(c.v, dt);
    if (c.p.length() < R + .15) { c.p.setLength(R + .15); c.v.set(0, 0, 0); }
    c.r.x += c.w.x * dt; c.r.y += c.w.y * dt; c.r.z += c.w.z * dt;
    _m.compose(c.p, _cq.setFromEuler(c.r), _s.copy(_one).multiplyScalar(c.life > 0 ? Math.min(1, c.life * 2) : 0));
    conf.setMatrixAt(i, c.life > 0 ? _m : ZERO);
  }
  if (any) conf.instanceMatrix.needsUpdate = true;
}

/* =========================================================================
   Sumi
   ========================================================================= */
const board = new THREE.Group(); scene.add(board);
{
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(60,20,50,.35)'); gr.addColorStop(1, 'rgba(60,20,50,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(.9, .9), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  shadow.rotation.x = -PI / 2; shadow.position.y = .02; board.add(shadow); board.userData.shadow = shadow;
}
const sumi = { ready: false, vrm: null, spinV: 0, yaw: 0, jump: 0, jumpV: 0, appear: 0 };
let danceApi = null;
async function loadSumi() {
  const loader = new GLTFLoader();
  loader.register(p => new VRMLoaderPlugin(p));
  const gltf = await loader.loadAsync(MODEL);
  const vrm = gltf.userData.vrm;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  vrm.scene.traverse(o => {
    o.frustumCulled = false;
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material])
      if (/_SKIN/.test(m.name || '') && !m.isOutline) { m.side = THREE.DoubleSide; m.needsUpdate = true; }
  });
  for (const j of (vrm.springBoneManager ? vrm.springBoneManager.joints : [])) {
    j.colliderGroups = j.colliderGroups.filter(g => !/Arm|Hand/.test(g.name || ''));
    const n = j.bone.name, st = j.settings;
    if (/Hair/.test(n)) { st.dragForce = Math.max(st.dragForce, 0.5); st.stiffness *= 1.2; j.windy = true; }
    else if (/Bust/.test(n)) { st.dragForce = 0.7; st.stiffness = 2; }
    else { st.dragForce = Math.max(st.dragForce, 0.3); j.windy = true; }
    j.baseGravity = st.gravityPower || 0; j.baseDir = (st.gravityDir || new THREE.Vector3(0, -1, 0)).clone();
  }
  danceApi = makeDancer(vrm);
  sumi.vrm = vrm; sumi.ready = true; sumi.jump = 2.5; sumi.jumpV = 0;
}

/* her dance engine (the same one she's had since the sketchbook): poses are arm directions and body angles,
   blended move to move on the song's beat grid, with gestures now and then */
function makeDancer(vrm) {
  const outer = new THREE.Group(), pivot = new THREE.Group();
  board.add(outer); outer.add(pivot); pivot.add(vrm.scene);
  const B = n => vrm.humanoid.getNormalizedBoneNode(n);
  const bone = {};
  ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
   'leftShoulder', 'rightShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand',
   'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'].forEach(n => { bone[n] = B(n); });
  const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
  const fingers = { L: [], R: [] }, thumbs = { L: [], R: [] };
  for (const [s, side] of [['L', 'left'], ['R', 'right']]) {
    for (const f of FINGERS) ['Proximal', 'Intermediate', 'Distal'].forEach((j, k) => { const n = B(side + f + j); if (n) fingers[s].push([n, f, k]); });
    ['ThumbProximal', 'ThumbDistal'].forEach(j => { const n = B(side + j); if (n) thumbs[s].push(n); });
  }
  board.updateMatrixWorld(true);
  // measure her in the rest pose, in her own model space (the board may already be moved and tilted)
  const toModel = vrm.scene.matrixWorld.clone().invert();
  const wpos = n => n.getWorldPosition(new THREE.Vector3()).applyMatrix4(toModel);
  const restHips = bone.hips.position.clone();
  const headY = wpos(bone.head).y;
  const dirTo = child => child.position.clone().normalize();
  const rest = {
    lua: dirTo(bone.leftLowerArm), lla: dirTo(bone.leftHand), rua: dirTo(bone.rightLowerArm), rla: dirTo(bone.rightHand),
    lul: dirTo(bone.leftLowerLeg), lll: dirTo(bone.leftFoot), rul: dirTo(bone.rightLowerLeg), rll: dirTo(bone.rightFoot),
  };
  const legA = bone.leftLowerLeg.position.length(), legB = bone.leftFoot.position.length();
  const footL0 = wpos(bone.leftFoot), footR0 = wpos(bone.rightFoot);
  pivot.position.y = headY * .55; vrm.scene.position.y = -headY * .55;   // she spins around her middle

  /* ---------- poses (arms are directions in her chest's frame: x = her left/outward, y = up, z = toward you) ---------- */
  const P = () => ({
    hx: 0, hz: 0, crouch: 0.012, roll: 0, yaw: 0, sx: 0, sy: 0, sz: 0, cx: 0, cz: 0, nx: 0, ny: 0, nz: 0,
    lu: [0.3, -0.95, 0.06], ll: [0.18, -0.95, 0.25], ru: [0.3, -0.95, 0.06], rl: [0.18, -0.95, 0.25],
    lc: 0.35, rc: 0.35, lp: 0, rp: 0, fl: [0, 0, 0], fr: [0, 0, 0],
    lfx: [0, 0, 0, 0, 0], rfx: [0, 0, 0, 0, 0], lfw: 0, rfw: 0,
    lw: [0, 0, -8], rw: [0, 0, 8], wink: 0, beam: 0, lsp: 0, rsp: 0,
  });
  function mix(a, b, u) {
    const o = {};
    for (const k in a) { const p = a[k], q = b[k]; o[k] = Array.isArray(p) ? p.map((v, i) => lerp(v, q[i], u)) : lerp(p, q, u); }
    return o;
  }
  const L3 = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
  function groove(p, t, step) {
    const { amp, s1, bnc } = t;
    p.crouch = 0.018 + bnc * 0.05 * amp;
    p.hx = s1 * 0.045 * amp; p.roll = s1 * 9 * amp; p.sz = -p.roll * 0.85; p.cz = -p.roll * 0.3;
    p.yaw = Math.sin(PI * t.ph / 2) * 8 * amp;
    const k = t.kick * amp, sn = t.snare * amp;
    p.crouch += k * 0.035; p.roll += s1 * k * 4;
    p.cx = bnc * 3 * amp + sn * 6; p.nx = bnc * 5 * amp + k * 6 - 2;
    p.nz = Math.sin(PI * (t.ph - 0.35)) * 7 * amp;
    p.fr[1] = Math.pow(Math.max(0, s1), 4) * 0.06 * amp * step;
    p.fl[1] = Math.pow(Math.max(0, -s1), 4) * 0.06 * amp * step;
    p.lu = [0.32, -0.93, 0.08 - s1 * 0.18 * amp]; p.ru = [0.32, -0.93, 0.08 + s1 * 0.18 * amp];
    p.ll = [0.15, -0.8, 0.45]; p.rl = [0.15, -0.8, 0.45];
  }
  const ONHIP = [[0.6, -0.62, -0.32], [-0.7, -0.2, 0.45]];
  const MOVES = [
    function hips(p, t) { groove(p, t, 0.6); p.hx *= 1.4; p.roll *= 1.5; p.sz *= 1.5; p.lu = p.ru = ONHIP[0]; p.ll = p.rl = ONHIP[1]; p.lc = p.rc = 0.6; },
    function pump(p, t) {
      groove(p, t, 0.8);
      const k = 0.5 + 0.5 * Math.cos(PI * t.ph), up = 0.75 + t.kick * 0.25;
      p.lu = L3([0.35, -0.75, 0.45], [0.3, up, 0.45], k); p.ll = L3([0.05, 0.25, 0.97], [0.1, 0.95, 0.25], k);
      p.ru = L3([0.35, -0.75, 0.45], [0.3, up, 0.45], 1 - k); p.rl = L3([0.05, 0.25, 0.97], [0.1, 0.95, 0.25], 1 - k);
      p.lc = p.rc = 1;
    },
    function wave(p, t) { groove(p, t, 0.5); p.lu = p.ru = [0.5, 0.82, 0.18]; p.ll = [0.12 + t.s1 * 0.3, 0.95, 0.2]; p.rl = [0.12 - t.s1 * 0.3, 0.95, 0.2]; p.lc = p.rc = 0.15; p.nx -= 4; },
    function clap(p, t) { groove(p, t, 0.7); const k = Math.max(t.snare, t.bnc * 0.35); p.lu = p.ru = [0.32, 0.9, 0.28]; p.ll = p.rl = L3([0.6, 0.78, 0.15], [-0.5, 0.82, 0.3], k); p.lc = p.rc = 0.1; p.nx -= 6; },
    function point(p, t) {
      groove(p, t, 0.9); p.roll *= 1.3;
      const q = Math.floor(t.ph / 2) % 2 === 0, k = clamp(Math.sin(PI * (t.ph % 2) / 2) * 2, 0, 1);
      p.ru = q ? L3([0.6, 0.2, 0.75], [0.55, 0.8, 0.25], k) : L3([0.55, 0.8, 0.25], [-0.15, -0.65, 0.75], k);
      p.ru = [p.ru[0], p.ru[1], p.ru[2] + t.snare * 0.35]; p.rl = p.ru.slice(); p.rc = 1; p.rp = 1;
      p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6; p.ny = q ? -10 : 8;
    },
    function idol(p, t) {
      groove(p, t, 1); p.crouch *= 1.3; p.nz *= 1.9; p.nz += (Math.floor(t.ph) % 2 ? 1 : -1) * t.snare * 10;
      p.lu = p.ru = [0.25, -0.82, 0.5]; p.ll = p.rl = [-0.4, 0.7, 0.6]; p.lc = p.rc = 1; p.cx += 3;
    },
    // surfer: low, arms out for balance, leaning with the turns
    function surf(p, t) {
      groove(p, t, 0.3); p.crouch = 0.07 + t.bnc * 0.04 * t.amp; p.roll += t.turn * 25;
      p.lu = [0.8, -0.45 + t.s1 * 0.2, 0.35]; p.ru = [0.8, -0.45 - t.s1 * 0.2, 0.35];
      p.ll = [0.55, 0.05 + t.s1 * 0.3, 0.8]; p.rl = [0.55, 0.05 - t.s1 * 0.3, 0.8]; p.lc = p.rc = 0.2; p.cx += 6;
    },
  ];
  const GESTURES = [
    function peace(p, t) { groove(p, t, 0.3); p.hx *= 0.4; p.roll *= 0.4; p.sz *= 0.4; p.ru = [0.55, -0.45, 0.5]; p.rl = [-0.35, 0.9, -0.1]; p.rw = [-80, 0, 0]; p.rfx = [0, 0, 0.8, 0.8, 0.25]; p.rfw = 1; p.rsp = 40; p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6; p.nz = -10; p.ny = -6; p.wink = 1; },
    function paws(p, t) { groove(p, t, 0.4); p.lu = p.ru = [0.4, -0.4, 0.82]; p.ll = p.rl = [-0.12, 0.97, 0.15]; p.lw = [80, 0, -60]; p.rw = [80, 0, 60]; p.lfx = p.rfx = [0.75, 0.75, 0.75, 0.75, 0.6]; p.lfw = p.rfw = 1; p.nz = 12; },
    function kira(p, t) { groove(p, t, 0.3); p.hx *= 0.4; p.roll *= 0.4; p.sz *= 0.4; p.ru = [0.5, -0.1, 0.86]; p.rl = [-0.3, 0.92, 0.1]; p.rw = [-140, 0, -15]; p.rfx = [0, 0, 0, 0, 0]; p.rfw = 1; p.rsp = 18; p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6; p.nz = -9; p.ny = -5; p.wink = 1; },
    function fingerheart(p, t) { groove(p, t, 0.3); p.hx *= 0.4; p.roll *= 0.4; p.sz *= 0.4; p.ru = [0.45, -0.15, 0.88]; p.rl = [0.1, 0.75, 0.65]; p.rw = [-80, 0, 0]; p.rfx = [0.45, 1, 1, 1, 0.35]; p.rfw = 1; p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6; p.nz = -8; p.wink = 1; },
  ];
  function idle(p, t) {
    const c = t.clock;
    p.hx = Math.sin(c * 0.45) * 0.018; p.roll = Math.sin(c * 0.45) * 3 + t.turn * 12; p.sz = -p.roll * 0.8;
    p.cx = Math.sin(c * 1.7) * 1.2; p.nz = Math.sin(c * 0.3 + 1) * 5; p.nx = 2;
    p.lu = p.ru = [0.22, -0.9, 0.36]; p.ll = p.rl = [-0.55, -0.45, 0.7]; p.lc = p.rc = 0.4;
  }
  // charging: down low, arms swept back, building up
  function charge(p, t) {
    const c = t.clock, q = t.charge, sh = Math.sin(c * 40) * q * 0.012;
    p.crouch = 0.04 + q * 0.16; p.hx = sh; p.cx = 14 * q; p.nx = -10 * q;
    p.lu = p.ru = [0.4, -0.55, -0.75]; p.ll = p.rl = [0.3, -0.3, -0.9]; p.lc = p.rc = 1; p.roll = t.turn * 10;
  }
  // in the air after a drop: star jump
  function star(p, t) {
    p.crouch = 0; p.lu = p.ru = [0.75, 0.2, 0.25]; p.ll = p.rl = [0.7, 0.7, 0.2]; p.lc = p.rc = 0; p.nx = -12; p.beam = 1;
    p.fl = [0.08, 0.06, 0]; p.fr = [0.08, 0.06, 0];
  }

  /* ---------- applying a pose to the bones (unchanged from the sketchbook's Sumi) ---------- */
  const e3 = new THREE.Euler(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
  const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), qInv = new THREE.Quaternion(), mInv = new THREE.Matrix4();
  const DOWN_FWD_L = new THREE.Vector3(0.12, 0, 1).normalize(), DOWN_FWD_R = new THREE.Vector3(-0.12, 0, 1).normalize();
  const rot = (n, x, y, z) => { if (n) n.quaternion.setFromEuler(e3.set(x * D, y * D, z * D)); };
  const mpos = (n, out) => n.getWorldPosition(out).applyMatrix4(mInv);
  const mquat = (n, out) => n.getWorldQuaternion(out).premultiply(qInv);
  function aim(n, restDir, dirModel) {
    mquat(n.parent, q1).invert();
    n.quaternion.setFromUnitVectors(restDir, v4.copy(dirModel).applyQuaternion(q1).normalize());
    n.updateMatrixWorld(true);
  }
  function legIK(upN, loN, footN, rUp, rLo, target, fwd) {
    const hip = mpos(upN, v1), to = v2.subVectors(target, hip);
    const d = clamp(to.length(), Math.abs(legA - legB) + 1e-3, legA + legB - 1e-4);
    to.normalize();
    const ca = clamp((legA * legA + d * d - legB * legB) / (2 * legA * d), -1, 1), sa = Math.sqrt(1 - ca * ca);
    const perp = v3.copy(fwd).addScaledVector(to, -fwd.dot(to)).normalize();
    aim(upN, rUp, to.multiplyScalar(ca).addScaledVector(perp, sa));
    const knee = mpos(loN, v1);
    aim(loN, rLo, v3.subVectors(target, knee).normalize());
    mquat(loN, q2).invert(); footN.quaternion.copy(q2);
  }
  const qs = new THREE.Quaternion(), mBasis = new THREE.Matrix4(), X1 = new THREE.Vector3(1, 0, 0), XN = new THREE.Vector3(-1, 0, 0);
  const v5 = new THREE.Vector3(), v6 = new THREE.Vector3(), v7 = new THREE.Vector3(), MAXUP = 0.2;
  const qSw = new THREE.Quaternion(), qTw = new THREE.Quaternion(), MAXTWIST = 45 * D;
  function armAim(shN, upN, loN, rUp, rLo, u, l, mirror) {
    const sg = mirror ? -1 : 1;
    v1.set(sg * u[0], u[1], u[2]).normalize();
    const lift = clamp(v1.y, 0, 1);
    if (v1.y > MAXUP) {
      let h = Math.hypot(v1.x, v1.z);
      if (h < 0.05) { v1.x = sg; v1.z = 0.2; h = Math.hypot(v1.x, v1.z); }
      const k = Math.sqrt(1 - MAXUP * MAXUP) / h;
      v1.set(v1.x * k, MAXUP, v1.z * k);
    }
    qs.identity();
    if (shN) { shN.quaternion.setFromEuler(e3.set(0, -sg * lift * 6 * D, sg * lift * 16 * D)); qs.copy(shN.quaternion).invert(); }
    const d = v1.applyQuaternion(qs).normalize();
    const f = v2.set(sg * l[0], l[1], l[2]).normalize().applyQuaternion(qs);
    const bend = v3.copy(f).addScaledVector(d, -f.dot(d));
    const dflt = v4.set(0, 0, 1).addScaledVector(d, -d.z);
    if (dflt.lengthSq() < 1e-4) dflt.set(0, -1, 0).addScaledVector(d, d.y);
    bend.addScaledVector(dflt.normalize(), 0.35).normalize();
    const xAxis = sg > 0 ? d : v5.copy(d).negate();
    const yAxis = v6.crossVectors(bend, xAxis).normalize();
    mBasis.makeBasis(xAxis, yAxis, v7.crossVectors(xAxis, yAxis));
    upN.quaternion.setFromRotationMatrix(mBasis).multiply(q2.setFromUnitVectors(rUp, sg > 0 ? X1 : XN));
    qSw.setFromUnitVectors(rUp, d);
    qTw.copy(qSw).invert().multiply(upN.quaternion);
    if (qTw.w < 0) { qTw.x = -qTw.x; qTw.y = -qTw.y; qTw.z = -qTw.z; qTw.w = -qTw.w; }
    const tw = 2 * Math.atan2(qTw.x * rUp.x + qTw.y * rUp.y + qTw.z * rUp.z, qTw.w);
    if (Math.abs(tw) > MAXTWIST) upN.quaternion.copy(qSw).multiply(qTw.setFromAxisAngle(rUp, Math.sign(tw) * MAXTWIST));
    f.applyQuaternion(q1.copy(upN.quaternion).invert());
    loN.quaternion.setFromUnitVectors(rLo, f.normalize());
  }
  const FI = { Index: 0, Middle: 1, Ring: 2, Little: 3 };
  const SPREAD = { Index: 1, Middle: -0.6, Ring: -0.4, Little: -0.8 };
  function hand(side, curl, pointIdx, fx, fw, spread) {
    const sg = side === 'L' ? -1 : 1, ang = [62, 80, 55];
    for (const [n, f, k] of fingers[side]) {
      let c = f === 'Index' && pointIdx ? curl * (1 - pointIdx) : curl * (f === 'Little' ? 1.1 : f === 'Ring' ? 1.05 : 1);
      c = lerp(c, fx[FI[f]], fw);
      rot(n, 0, k === 0 ? -sg * spread * SPREAD[f] : 0, sg * c * ang[k]);
    }
    const tc = lerp(curl, fx[4], fw);
    thumbs[side].forEach((n, k) => rot(n, 0, -sg * tc * (k ? 30 : 22), sg * tc * 12));
  }
  const fl = new THREE.Vector3(), fr = new THREE.Vector3();
  function apply(p, look) {
    bone.hips.position.set(restHips.x + p.hx, restHips.y - p.crouch, restHips.z + p.hz);
    rot(bone.hips, 0, p.yaw, p.roll);
    rot(bone.spine, p.cx * 0.4, p.sy - p.yaw * 0.5, p.sz * 0.6);
    rot(bone.chest, p.cx * 0.6, -p.yaw * 0.3, p.sz * 0.4 + p.cz);
    rot(bone.neck, p.nx * 0.4, p.ny * 0.4, p.nz * 0.4);
    rot(bone.head, p.nx * 0.6 + look.y * 10, p.ny * 0.6 + look.x * 20, p.nz * 0.6);
    armAim(bone.leftShoulder, bone.leftUpperArm, bone.leftLowerArm, rest.lua, rest.lla, p.lu, p.ll, false);
    armAim(bone.rightShoulder, bone.rightUpperArm, bone.rightLowerArm, rest.rua, rest.rla, p.ru, p.rl, true);
    rot(bone.leftHand, p.lw[0], p.lw[1], p.lw[2]); rot(bone.rightHand, p.rw[0], p.rw[1], p.rw[2]);
    hand('L', p.lc, p.lp, p.lfx, p.lfw, p.lsp); hand('R', p.rc, p.rp, p.rfx, p.rfw, p.rsp);
    vrm.scene.updateMatrixWorld(true);
    mInv.copy(vrm.scene.matrixWorld).invert(); vrm.scene.getWorldQuaternion(qInv).invert();
    fl.set(footL0.x + p.fl[0], footL0.y + p.fl[1], footL0.z + p.fl[2]);
    fr.set(footR0.x - p.fr[0], footR0.y + p.fr[1], footR0.z + p.fr[2]);
    legIK(bone.leftUpperLeg, bone.leftLowerLeg, bone.leftFoot, rest.lul, rest.lll, fl, DOWN_FWD_L);
    legIK(bone.rightUpperLeg, bone.rightLowerLeg, bone.rightFoot, rest.rul, rest.rll, fr, DOWN_FWD_R);
  }

  /* ---------- the face ---------- */
  const EM = vrm.expressionManager;
  const has = n => !!(EM && EM.getExpression(n));
  const setE = (n, v) => { if (has(n)) EM.setValue(n, clamp(v, 0, 1)); };
  let joyS = 0, blinkAt = 2, blinkT = 0, smile = 0, mouth = 0, surprise = 0, joy = 0;
  const lookObj = new THREE.Object3D(); scene.add(lookObj);
  if (vrm.lookAt) vrm.lookAt.target = lookObj;
  function face(dt, on, level, pose, shock) {
    blinkAt -= dt;
    if (blinkAt < 0) { blinkT = 0.16; blinkAt = 1.8 + Math.random() * 3.5; }
    blinkT = Math.max(0, blinkT - dt);
    joy = Math.max(0, joy - dt * 1.4);
    smile = lerp(smile, on ? 0.55 : 0.3, ease(dt, .5));
    surprise = lerp(surprise, shock, ease(dt, .12));
    mouth = lerp(mouth, on ? level * 0.45 : 0, ease(dt, .08));
    joyS = lerp(joyS, Math.max(joy, pose.beam), ease(dt, .1));
    const j = joyS * (1 - surprise), w = clamp(pose.wink, 0, 1) * (1 - j);
    setE('happy', j); setE('relaxed', smile * (1 - j) * (1 - surprise)); setE('surprised', surprise * 0.85);
    setE('aa', mouth * (1 - j)); setE('blinkLeft', w);
    setE('blink', j > 0.3 || surprise > 0.3 || w > 0.3 ? 0 : Math.sin(clamp(blinkT / 0.16, 0, 1) * PI));
  }

  /* ---------- the dance clock ---------- */
  let ph = 0, cur = 0, prev = 0, blend = 1, chapter = -1, amp = 0.3, clock = 0, gBar = -1, gEnd = 0, gCur = 0, gW = 0;
  let pose = P(), forceG = -1, mirrorW = 0;
  const t = { ph: 0, amp: 0, s1: 0, bnc: 0, clock: 0, kick: 0, snare: 0, turn: 0, charge: 0 };
  const look = { x: 0, y: 0 };
  function gesture(n) { forceG = n == null ? Math.floor(Math.random() * GESTURES.length) : n; joy = 1; }
  function update(dt, st) {
    const on = C.playing && !reduced;
    clock += dt; t.clock = clock; t.turn = st.turn; t.charge = st.charge;
    const mapped = on ? C.beatAt(C.time + 0.09) : null;
    if (mapped !== null) ph = mapped; else ph += on ? dt / 0.5 : dt / 1.6;
    const beat = 0.5 + 0.5 * Math.cos(2 * PI * ph), back = 0.5 - 0.5 * Math.cos(PI * ph);
    t.kick = on ? beat * beat * beat * 0.6 : 0; t.snare = on ? back * back * back * back * 0.6 : 0;
    t.ph = ph; t.s1 = Math.sin(PI * ph); t.bnc = Math.pow(beat, 1.5);
    amp = lerp(amp, on ? 0.65 + C.level * 0.6 + C.bass * 0.25 : 0, ease(dt, .5)); t.amp = amp;
    const ch = Math.floor(ph / 8);
    if (on && ch !== chapter) {
      chapter = ch; prev = cur; blend = 0;
      let n;
      if (cur !== 0 && Math.random() < 0.35) n = Math.random() < .5 ? 0 : MOVES.length - 1;
      else do { n = 1 + Math.floor(Math.random() * (MOVES.length - 1)); } while (n === cur);
      cur = n;
    }
    const bar = Math.floor(ph / 4);
    if (forceG >= 0) { gCur = forceG; gEnd = Math.max(ph, 0) + 4; forceG = -1; }
    else if (on && bar !== gBar) {
      gBar = bar;
      if (gEnd <= ph && bar % 2 === 1 && Math.random() < 0.25) { gCur = Math.floor(Math.random() * GESTURES.length); gEnd = bar * 4 + 4; }
    }
    gW = lerp(gW, ph < gEnd - 0.4 && st.charge < .05 ? 1 : 0, ease(dt, .15));
    blend = Math.min(1, blend + dt / 1.1);
    let target = P();
    if (on || amp > 0.02) {
      MOVES[cur](target, t);
      if (blend < 1) { const a = P(); MOVES[prev](a, t); target = mix(a, target, blend * blend * (3 - 2 * blend)); }
      if (!on) { const i = P(); idle(i, t); target = mix(i, target, clamp(amp / 0.65, 0, 1)); }
    } else idle(target, t);
    if (gW > 0.005) { const g = P(); GESTURES[gCur](g, t); target = mix(target, g, gW * gW * (3 - 2 * gW)); }
    // leading her: your cursor overrides her arms, head and sway
    mirrorW = lerp(mirrorW, st.mirror ? 1 : 0, ease(dt, .25));
    if (mirrorW > .01 && st.mirror) {
      const m = st.mirror, k = mirrorW;
      target.lu = L3(target.lu, m.lu, k); target.ll = L3(target.ll, m.ll, k); target.ru = L3(target.ru, m.ru, k); target.rl = L3(target.rl, m.rl, k);
      target.nz = lerp(target.nz, m.nz, k); target.ny = lerp(target.ny, m.ny, k); target.nx = lerp(target.nx, m.nx, k);
      target.hx = lerp(target.hx, m.hx, k); target.roll = lerp(target.roll, m.roll, k); target.sz = lerp(target.sz, -m.roll * .8, k);
      target.lc = lerp(target.lc, .25, k); target.rc = lerp(target.rc, .25, k); target.lfw = target.rfw = target.wink = target.rp = 0;
      target.crouch = lerp(target.crouch, target.crouch + m.crouch, k);
      if (m.joy) joy = 1;
    }
    if (st.charge > .02) { const c = P(); charge(c, t); target = mix(target, c, clamp(st.charge * 3, 0, 1)); }
    if (st.air > .01) { const s = P(); star(s, t); target = mix(target, s, st.air); }
    pose = mix(pose, target, ease(dt, st.air > .01 ? .05 : .06));
    look.x = lerp(look.x, st.look.x, ease(dt, .3)); look.y = lerp(look.y, st.look.y, ease(dt, .3));
    lookObj.position.set(look.x * 2.2 + board.position.x, board.position.y + headY - look.y * 1.6, camera.position.z);
    apply(pose, look);
    face(dt, on, C.level, pose, st.shock);
    // a breeze in her hair, stronger when the music's loud
    const wind = .03 + C.level * .05;
    for (const j of (vrm.springBoneManager ? vrm.springBoneManager.joints : [])) {
      if (!j.windy) continue;
      j.settings.gravityPower = j.baseGravity + wind;
      j.settings.gravityDir.set(j.baseDir.x * .5 + Math.sin(clock * 7 + j.bone.id) * wind * .4, -0.4, -1).normalize();
    }
    vrm.update(dt);
  }
  return { outer, pivot, bone, headY, update, gesture, joy: () => { joy = 1; } };
}


const vTmp = new THREE.Vector3();
function sumiBox() {
  if (!sumi.ready) return null;
  const b = danceApi.bone; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const n of [b.head, b.hips, b.leftHand, b.rightHand, b.leftFoot, b.rightFoot]) {
    n.getWorldPosition(vTmp).project(camera);
    const x = (vTmp.x * .5 + .5) * W, y = (-vTmp.y * .5 + .5) * H;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const pad = Math.max(10, (y1 - y0) * .1);
  return { x0: x0 - pad, x1: x1 + pad, y0: y0 - pad * 1.6, y1: y1 + pad * .4 };
}
const onSumi = (x, y) => { const b = sumiBox(); return !!b && x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1; };

/* =========================================================================
   songs arriving
   ========================================================================= */
function applyPalette(file) {
  pal = PALETTES[hashStr(file) % PALETTES.length];
  pU.uLow.value.set(pal.low); pU.uMid.value.set(pal.mid); pU.uHigh.value.set(pal.high); pU.uPeak.value.set(pal.peak);
  pU.uBlank.value.set(pal.blank); pU.uAccent.value.set(pal.accent); pU.uCap.value.set(pal.cap);
  sU.uTop.value.set(pal.top); sU.uHor.value.set(pal.hor);
  hemi.groundColor.set(pal.hor);
  root.style.setProperty('--accent', pal.accent);
  document.body.style.background = pal.hor;
}
let pop = 1, popFrom = 1, popping = false, firstTrack = true;
function newPlanet(file) {
  if (dataFile && dataFile !== file) saveHeard();
  dataFile = file; lastCol = -1;
  plants = []; growing = []; for (const k of kinds) inst[k].count = 0;
  applyPalette(file);
  placeholder(hashStr(file));
  loadHeard(file);
  heardDirty = true;
  if (!firstTrack) { popping = true; pop = 0; sumi.jump = Math.max(sumi.jump, 2.2); sumi.jumpV = 2; }
  firstTrack = false;
}
C.onTrack(t => { if (dataFile !== t.file) newPlanet(t.file); if (C.entered) C.toast('landing on ' + t.title, 1800); });   // (a cached song's shape can arrive first)
C.onViz((file, viz) => {
  if (file !== C.file) return;
  if (dataFile !== file) newPlanet(file);
  if (viz) { fromViz(viz); loadHeard(file); heardDirty = true; }
  loadNote.textContent = 'ready';
  buildGarden();
});
C.onGrid(file => { if (file === C.file && gardenFor !== file + '+grid') buildGarden(); });
placeholder(1);
// the player may have got going before this module (which waits for three.js) was listening
if (C.file) { newPlanet(C.file); if (C.viz) { fromViz(C.viz); loadHeard(C.file); loadNote.textContent = 'ready'; } buildGarden(); }

/* =========================================================================
   you: drag to turn, click to jump there, scroll to zoom
   ========================================================================= */
let zoom = 1, zoomT = 1;                      // 0 = beside Sumi, 1 = the whole planet from space
const userQ = new THREE.Quaternion(), ID = new THREE.Quaternion();
let releasedAt = 0, introYaw = 0;
const ptr = { x: -1, y: -1, down: false, id: -1, sx: 0, sy: 0, lx: 0, ly: 0, moved: false, sumi: false, active: false };
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), outer = new THREE.Sphere(new THREE.Vector3(), R + HMAX + .1), _hit = new THREE.Vector3(), _inv = new THREE.Quaternion(), _loc = new THREE.Vector3();
// where the pointer touches the ground: in through the tallest mountains, then step along the ray until it's below the terrain
function pick(x, y) {
  ndc.set(x / W * 2 - 1, -(y / H) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const sc = planet.scale.x;
  outer.radius = (R + HMAX + .1) * sc;
  if (!ray.ray.intersectSphere(outer, _hit)) return null;
  _inv.copy(planet.quaternion).invert();
  const dir = ray.ray.direction;
  for (let i = 0; i < 160; i++) {
    _loc.copy(_hit).applyQuaternion(_inv);
    const r = _loc.length(), tw = twAt(_loc.normalize());
    if (r <= (R + heightAt(tw.t, tw.w)) * sc) return tw.t >= 0 && tw.t <= 1 ? tw : null;
    if (r < R * sc * .9) return null;
    _hit.addScaledVector(dir, .04);
  }
  return null;
}
const tip = $('tip'), tipT = $('tipT');
canvas.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  ptr.down = true; ptr.id = e.pointerId; ptr.sx = ptr.lx = e.clientX; ptr.sy = ptr.ly = e.clientY; ptr.moved = false;
  ptr.sumi = onSumi(e.clientX, e.clientY);
  canvas.setPointerCapture(e.pointerId);
});
addEventListener('pointermove', e => {
  ptr.x = e.clientX; ptr.y = e.clientY; ptr.active = true;
  if (ptr.down && e.pointerId === ptr.id) {
    if (!ptr.moved && Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) > 5) { ptr.moved = true; root.classList.add('dragging'); }
    if (ptr.moved && !ptr.sumi) {
      const dx = e.clientX - ptr.lx, dy = e.clientY - ptr.ly, k = .0055 * (.6 + zoom * .6);
      userQ.premultiply(_q.setFromAxisAngle(_y, dx * k)).premultiply(_q.setFromAxisAngle(_p.set(1, 0, 0), dy * k)).normalize();
    } else if (ptr.moved && ptr.sumi) sumi.spinV += (e.clientX - ptr.lx) * .02;
    ptr.lx = e.clientX; ptr.ly = e.clientY;
    return;
  }
  if (e.target !== canvas) { root.classList.remove('over-planet', 'sumi-hover'); return; }
  const s = onSumi(e.clientX, e.clientY);
  root.classList.toggle('sumi-hover', s);
  const h = !s && C.duration ? pick(e.clientX, e.clientY) : null;
  root.classList.toggle('over-planet', !!h);
  if (h) { tipT.textContent = fmt(h.t * C.duration); tip.style.setProperty('--tx', e.clientX + 'px'); tip.style.setProperty('--ty', e.clientY + 'px'); }
});
function release(e) {
  if (!ptr.down || e.pointerId !== ptr.id) return;
  ptr.down = false; root.classList.remove('dragging'); releasedAt = performance.now();
  if (ptr.moved || e.type !== 'pointerup') return;
  if (ptr.sumi) { sumi.spinV += 10; sumi.jumpV = Math.max(sumi.jumpV, 2.6); if (danceApi) danceApi.gesture(); return; }
  if (!C.entered) return;
  const h = pick(e.clientX, e.clientY);
  if (h) C.seek(h.t * C.duration);
}
addEventListener('pointerup', release);
addEventListener('pointercancel', release);
addEventListener('wheel', e => { if (e.target === canvas) zoomT = clamp(zoomT + e.deltaY * .0016, 0, 1); }, { passive: true });
let pinch = 0;
canvas.addEventListener('touchstart', e => { if (e.touches.length === 2) pinch = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); }, { passive: true });
canvas.addEventListener('touchmove', e => {
  if (e.touches.length !== 2) return;
  const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  zoomT = clamp(zoomT - (d - pinch) * .004, 0, 1); pinch = d; ptr.moved = true;
}, { passive: true });
const zoomBtn = $('zoomBtn');
function toggleZoom() { zoomT = zoomT > .5 ? 0 : 1; }
zoomBtn.addEventListener('click', toggleZoom);
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !C.entered) return;
  if (e.key === 'z' || e.key === 'Z') toggleZoom();
});
C.onEnter(() => { zoomT = 0; });

/* ---------- the beat ---------- */
let kick = 0;
C.onBeat((s, down) => {
  kick = Math.min(1, .45 + s * .5);
  if (down && C.level > .5 && sumi.ready && !reduced && Math.random() < .55) { board.getWorldPosition(_p); _p.y += 1.1; burst(18 + Math.floor(C.level * 20), _p); }
});

/* =========================================================================
   the loop
   ========================================================================= */
const pq = new THREE.Quaternion(), pqT = new THREE.Quaternion(), M3 = new THREE.Matrix4();
const vUp = new THREE.Vector3(), vAhead = new THREE.Vector3(), vRight = new THREE.Vector3(), vBack = new THREE.Vector3();
const camClose = new THREE.Vector3(), camFar = new THREE.Vector3(), lookClose = new THREE.Vector3(), lookFar = new THREE.Vector3(0, 0, 0), look3 = new THREE.Vector3();
let last = 0, time = 0, frameAvg = 16, tuneAt = 0, tPrev = -1, quick = 0, hS = 0, pctShown = -1;
const look = { x: 0, y: 0 };
const heardEl = $('heardPct');
function aimAt(t) {
  t = clamp(t, 0, .9999);
  posAt(t, 0, vUp); posAt(Math.min(1, t + .002), 0, vAhead);
  vRight.subVectors(vAhead, vUp); vRight.addScaledVector(vUp, -vRight.dot(vUp)).normalize();
  vBack.crossVectors(vRight, vUp);
  M3.makeBasis(vRight, vUp, vBack);
  pqT.setFromRotationMatrix(M3).invert();
}
function size() {
  W = innerWidth; H = innerHeight;
  renderer.setSize(W, H, false);
  camera.aspect = W / H; camera.updateProjectionMatrix();
  const tall = W / H < 1;
  camClose.set(0, R + 2.2, tall ? 9 : 6.8); lookClose.set(0, R + .85, 0);
  camFar.set(0, R * .35, R * (tall ? 6.2 : 4.1));
}
let rT = 0;
addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(size, 80); });
size();

function update(dt) {
  time += dt;
  const dur = C.duration, on = C.playing;
  const tNow = dur ? clamp(C.time / dur, 0, 1) : 0;
  // a jump in time (a click on the planet, the seek bar, a key): she leaps, the planet swings round
  if (tPrev >= 0 && dur && Math.abs((tNow - tPrev) * dur) > 1.5) { quick = 1; sumi.jumpV = Math.max(sumi.jumpV, 4.2); sumi.spinV += (tNow > tPrev ? 1 : -1) * 9; lastCol = -1; }
  tPrev = tNow;
  quick = Math.max(0, quick - dt * .9);

  // paint what's being heard
  if (on && dur) {
    const c = clamp(Math.floor(tNow * N), 0, N - 1);
    if (lastCol >= 0 && c >= lastCol && c - lastCol < 64) markHeard(lastCol, c); else markHeard(c, c);
    lastCol = c;
  } else lastCol = -1;
  const nowMs = performance.now();
  if (heardDirty && nowMs - upAt > 120) { heardDirty = false; upAt = nowMs; if (tex) tex.needsUpdate = true; showHeardPlants(false); }
  const pct = Math.round(heardCount / N * 100);
  if (pct !== pctShown) { pctShown = pct; heardEl.textContent = pct + '%'; }

  // the planet turns so that now is under Sumi's feet
  aimAt(tNow);
  pq.slerp(pqT, ease(dt, quick > 0 ? .35 : .07));
  if (!C.entered) { introYaw += dt * .12; userQ.setFromAxisAngle(_y, introYaw); }
  else if (!ptr.down && nowMs - releasedAt > 1400) userQ.slerp(ID, ease(dt, zoom > .5 ? 5 : 1.1));
  planet.quaternion.multiplyQuaternions(userQ, pq);
  clouds.rotation.y += dt * .02;
  // clouds politely shrink away rather than drift through the camera
  for (const c of clouds.children) { c.getWorldPosition(_p); const d = _p.distanceTo(camera.position); c.scale.setScalar(smooth(3.2, 6, d)); }
  if (popping) { pop = Math.min(1, pop + dt / 1.1); if (pop >= 1) popping = false; }
  planet.scale.setScalar(.02 + .98 * elastic(pop));

  // the camera: beside her, or out in space
  zoom = lerp(zoom, zoomT, ease(dt, .5));
  const z = smooth(0, 1, zoom);
  camera.position.lerpVectors(camClose, camFar, z);
  look3.lerpVectors(lookClose, lookFar, z);
  camera.position.x += look.x * .25 * (1 - z); camera.position.y += -look.y * .15 * (1 - z);
  camera.lookAt(look3);
  sky.position.copy(camera.position);
  const night = smooth(.35, 1, zoom);
  sU.uNight.value = night; sU.uTime.value = time; pU.uNight.value = night;
  pU.uCamPos.value.copy(camera.position);
  pU.uNow.value = tNow;
  hemi.intensity = .9 - night * .3;
  zoomBtn.setAttribute('aria-pressed', zoomT > .5 ? 'true' : 'false');

  // the beat: the garden bops
  kick *= Math.exp(-dt / .16);
  bob.uBounce.value = reduced ? 0 : kick * .16; bob.uTime.value = time;
  tickGarden();
  tickConfetti(dt);

  // where she stands: on the bass ridge, at now
  let hNow = 0;
  if (dur) for (let k = -3; k <= 3; k++) { const tt = clamp(tNow + k * .25 / dur, 0, 1); for (const w of [-.06, 0, .06]) hNow = Math.max(hNow, heightAt(tt, w)); }
  hNow *= planet.scale.x;
  hS = lerp(hS, hNow, ease(dt, hNow > hS ? .05 : .18));
  board.position.set(0, R * planet.scale.x + hS, 0);
  look.x = ptr.active ? clamp((ptr.x - W * .5) / (W * .5), -1, 1) : 0;
  look.y = ptr.active ? clamp((ptr.y - H * .45) / (H * .5), -1, 1) : 0;
  if (sumi.ready) {
    sumi.appear = Math.min(1, sumi.appear + dt / .8);
    sumi.jumpV -= dt * 9; sumi.jump = Math.max(0, sumi.jump + sumi.jumpV * dt);
    if (sumi.jump === 0) sumi.jumpV = Math.max(0, sumi.jumpV);
    sumi.spinV *= Math.exp(-dt / .6); sumi.yaw += sumi.spinV * dt;
    if (Math.abs(sumi.spinV) < .5) sumi.yaw = lerp(sumi.yaw, Math.round(sumi.yaw / (2 * PI)) * 2 * PI, ease(dt, .3));
    danceApi.outer.position.y = sumi.jump;
    danceApi.outer.rotation.y = sumi.yaw;
    danceApi.outer.scale.setScalar(sumi.appear);
    board.userData.shadow.scale.setScalar(1 / (1 + sumi.jump * .6));
    danceApi.update(dt, { turn: 0, charge: 0, air: clamp(sumi.jump * 2.5, 0, 1), shock: ptr.down && ptr.sumi ? .6 : 0, look, mirror: null });
  }
}

function loop(now) {
  requestAnimationFrame(loop);
  if (document.hidden) { last = 0; return; }
  const ms = last ? now - last : 16; last = now;
  const dt = clamp(ms / 1000, .001, .05);
  if (ms < 100) frameAvg = lerp(frameAvg, ms, .05);
  if (now > tuneAt) {
    tuneAt = now + 1500;
    const before = PR;
    if (frameAvg > 21 && PR > .75) PR = Math.max(.75, PR - .25);
    else if (frameAvg < 14.5 && PR < PR_MAX) PR = Math.min(PR_MAX, PR + .25);
    if (PR !== before) { renderer.setPixelRatio(PR); size(); }
  }
  update(dt);
  renderer.render(scene, camera);
}
requestAnimationFrame(loop);

if (!(navigator.connection && navigator.connection.saveData)) {
  const go = () => (window.requestIdleCallback || (f => setTimeout(f, 300)))(() => loadSumi().catch(e => console.warn('sumi', e)), { timeout: 2500 });
  if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true });
}
window.__planet = { get sumi() { return sumi; }, get plants() { return plants.length; }, get PR() { return PR; }, burst, pU };
