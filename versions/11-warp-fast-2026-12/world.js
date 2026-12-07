/* =========================================================================
   CRMSN — warp: the world.
   1. a raymarched fractal tunnel, drawn live on the GPU every frame. The song folds it: its 24 bands are
      wrapped around the walls (bass along the floor, hats across the ceiling), its beat sends light down
      the tunnel, its bass breathes the fractal's shape. Three worlds: foam, crystal, lattice.
   2. Sumi (sumi/sumi.vrm) riding through it on a ring of light, dancing on the beat.
   3. you: move to steer, hold to charge and let go to drop, scroll to fold space, grab Sumi to spin her,
      or lead her: her hand reaches for your cursor.
   The DOM side (player, HUD) is warp.js; everything musical arrives through window.crmsn.
   ========================================================================= */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const C = window.crmsn;
const root = document.documentElement;
const $ = id => document.getElementById(id);
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, u) => a + (b - a) * u;
const ease = (dt, tau) => 1 - Math.exp(-dt / tau);
const D = Math.PI / 180, PI = Math.PI;
const MODEL = 'sumi/sumi.vrm?v=1';
const reduced = C.reduced;
const loadNote = $('loadNote');

/* =========================================================================
   renderer
   ========================================================================= */
const canvas = $('gl');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  if (!renderer.capabilities.isWebGL2) throw new Error('webgl2');
} catch (e) {
  root.classList.add('no-gl');
  loadNote.textContent = 'this browser can\'t draw the world, but the music still plays';
  throw e;
}
renderer.setClearColor(0x07000a, 1);
renderer.toneMapping = THREE.NoToneMapping;
let W = innerWidth, H = innerHeight, PR = 1;
const PR_MAX = Math.min(devicePixelRatio || 1, 1.25);
renderer.setPixelRatio(PR);
renderer.setSize(W, H, false);

/* =========================================================================
   1. the fractal: a fullscreen shader into a smaller, float render target
   ========================================================================= */
const FRAG = /* glsl */`
precision highp float;
uniform vec2 uRes;
uniform float uTime, uZ, uFold, uBass, uMid, uHigh, uEnergy, uKick, uPulse, uCharge, uFov, uR, uWorldF;
uniform int uWorld;
uniform float uBands[24];
uniform vec3 uCamPos, uCamX, uCamY, uCamZ;
uniform vec3 uA, uB, uE, uG, uFog;

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec2 path(float z) { return vec2(sin(z * .23) * 1.3 + sin(z * .071) * 1.1, cos(z * .19) * .8 + sin(z * .053) * .7); }

float gTrap;

// foam: an Apollonian packing, bubbles inside bubbles; its constant breathes with the bass
float foam(vec3 p) {
  float s = 1., k = 1.16 + .22 * (.5 + .5 * sin(uFold)) + uBass * .09;
  for (int i = 0; i < 6; i++) {
    p = -1. + 2. * fract(.5 * p + .5);
    float r2 = dot(p, p);
    gTrap = min(gTrap, r2);
    float f = k / max(r2, 1e-4);
    p *= f; s *= f;
  }
  return .25 * abs(p.y) / s;
}
// crystal: an endless Menger sponge, its cuts twisting with the fold and re-cut by the mids and highs
float crystal(vec3 p) {
  float d = -1., s = 1.;
  for (int i = 0; i < 4; i++) {
    vec3 a = mod(p * s, 2.) - 1.;
    s *= 3.;
    vec3 r = abs(1. - 3. * abs(a));
    float da = max(r.x, r.y), db = max(r.y, r.z), dc = max(r.z, r.x);
    float c = (min(da, min(db, dc)) - 1.) / s;
    d = max(d, c);
    gTrap = min(gTrap, dot(a, a) * (.9 + .3 * float(i)));
    p.xy *= rot(.12 * sin(uFold) + uHigh * .08);
    p.yz *= rot(.1 + uMid * .06);
  }
  return d;
}
// lattice: two gyroids woven together, thickening with the bass
float lattice(vec3 p) {
  vec3 q = p * 3.;
  q.xy *= rot(uFold * .3);
  float gy = dot(sin(q), cos(q.yzx));
  float g = abs(gy) - (.07 + .16 * uBass);
  vec3 q2 = q * 2.3 + vec3(0., 0., uTime * .5);
  g += .05 * dot(sin(q2), cos(q2.zxy));
  gTrap = min(gTrap, abs(gy) * 3. + .1);
  return g / 6.;
}
float map(vec3 p) {
  vec2 c = path(p.z);
  vec3 q = p; q.xy -= c;
  float tube = length(q.xy) - uR;
  q.xy *= rot(p.z * .06 + uFold * .25);
  float f;
  if (uWorld == 0) f = foam(q * .62 + vec3(0., 0., 1.7)) / .62;
  else if (uWorld == 1) f = crystal(q * .55 + vec3(1., 1., 0.)) / .55;
  else f = lattice(q);
  return max(f, -tube);
}
vec3 normal(vec3 p, float e) {
  vec2 h = vec2(1., -1.) * e;
  return normalize(h.xyy * map(p + h.xyy) + h.yyx * map(p + h.yyx) + h.yxy * map(p + h.yxy) + h.xxx * map(p + h.xxx));
}

void main() {
  vec2 uv = (gl_FragCoord.xy - .5 * uRes) / uRes.y;
  // a little barrel lens that widens as you charge
  float r2 = dot(uv, uv);
  uv *= 1. + r2 * (.15 + uCharge * .6);
  vec3 rd = normalize(uCamX * uv.x * uFov + uCamY * uv.y * uFov - uCamZ);
  vec3 ro = uCamPos;

  float t = .02, glow = 0., steps = 0.;
  const float FAR = 12.;
  for (int i = 0; i < 64; i++) {
    gTrap = 1e9;
    float d = map(ro + rd * t);
    glow += exp(-max(d, 0.) * 55.);
    if (d < .0012 * t || t > FAR) break;
    t += d * .8;
    steps += 1.;
  }
  vec3 col = vec3(0.);
  float hit = step(t, FAR);
  vec3 p = ro + rd * t;
  if (hit > 0.) {
    gTrap = 1e9; map(p); float tr = gTrap;
    vec3 n = normal(p, .0008 * t + .0004);
    // where on the tunnel's ring this is: 0 along the floor, 1 across the ceiling (bass low, hats high)
    vec2 a2 = p.xy - path(p.z);
    float ang = abs(atan(a2.x, -a2.y)) / 3.14159;
    int bi = int(clamp(ang * 23.99, 0., 23.));
    float band = uBands[bi];
    float ao = clamp(1. - steps / 52., 0., 1.);
    ao *= ao;
    float lc = clamp(dot(n, -rd), 0., 1.);
    float rim = pow(1. - lc, 3.);
    vec3 alb = mix(uA, uB, clamp(sqrt(tr) * .55, 0., 1.));
    col = alb * (.03 + .55 * lc * lc) * ao;
    // the spectrum lights the fractal's veins
    float vein = pow(clamp(1. - tr * .9, 0., 1.), 6.);
    col += uE * (band * band * 2.6 + .03) * (vein * 1.5 + rim * .4) * ao;
    // a ring of light rolls down the tunnel on every beat
    float wave = exp(-abs(t - uPulse * 14.) * 3.) * uKick;
    col += uG * wave * 2.4 * (.4 + band);
    col += uG * rim * (.06 + uHigh * .5) * ao;
  }
  // glow along the ray, tinted by how loud it is
  col += uG * glow * .0035 * (.35 + uEnergy * 1.8 + uCharge * 1.5);
  // fog toward the far end of the tunnel
  float fog = 1. - exp(-t * (.16 - uEnergy * .05));
  col = mix(col, uFog * (1. + uKick * .8), clamp(fog, 0., 1.));
  // a bright core where the tunnel leads
  col += uE * pow(max(dot(rd, -uCamZ), 0.), 60.) * (.4 + uEnergy * 1.5) * (1. - hit * .7);
  gl_FragColor = vec4(col, 1.);
}`;

let FS = 0.42;                                          // the fractal's resolution, as a fraction of the screen's; tuned to the frame rate
const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
rt.texture.minFilter = rt.texture.magFilter = THREE.LinearFilter;
const fU = {
  uRes: { value: new THREE.Vector2(4, 4) }, uTime: { value: 0 }, uZ: { value: 0 }, uFold: { value: 0 },
  uBass: { value: 0 }, uMid: { value: 0 }, uHigh: { value: 0 }, uEnergy: { value: 0 }, uKick: { value: 0 }, uPulse: { value: 9 },
  uCharge: { value: 0 }, uFov: { value: 1 }, uR: { value: .5 }, uWorld: { value: 0 }, uWorldF: { value: 0 },
  uBands: { value: new Float32Array(24) },
  uCamPos: { value: new THREE.Vector3() }, uCamX: { value: new THREE.Vector3(1, 0, 0) }, uCamY: { value: new THREE.Vector3(0, 1, 0) }, uCamZ: { value: new THREE.Vector3(0, 0, 1) },
  uA: { value: new THREE.Color() }, uB: { value: new THREE.Color() }, uE: { value: new THREE.Color() }, uG: { value: new THREE.Color() }, uFog: { value: new THREE.Color() },
};
const fsScene = new THREE.Scene(), fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
{
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const m = new THREE.ShaderMaterial({ uniforms: fU, vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: FRAG, depthTest: false, depthWrite: false });
  const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; fsScene.add(mesh);
}

/* the worlds: each one a fractal and a palette (linear colour: albedo low/high, emission, glow, fog) */
const WORLDS = [
  { name: 'foam',    A: [.32, .01, .05], B: [1, .32, .42], E: [1, .12, .55], G: [.35, .9, 1], F: [.05, 0, .03] },
  { name: 'crystal', A: [.03, .02, .12], B: [.55, .85, 1], E: [1, .05, .2], G: [1, .3, .85], F: [.02, 0, .06] },
  { name: 'lattice', A: [.02, 0, .02], B: [.9, .1, .18], E: [.3, 1, .85], G: [1, .1, .35], F: [.04, 0, .01] },
];
let world = 0;
const pal = { A: new THREE.Color(), B: new THREE.Color(), E: new THREE.Color(), G: new THREE.Color(), F: new THREE.Color() };
const setPal = (k, w) => pal[k].setRGB(w[k][0], w[k][1], w[k][2]);
['A', 'B', 'E', 'G', 'F'].forEach(k => setPal(k, WORLDS[0]));

/* =========================================================================
   the main scene: the fractal as a backdrop, Sumi, her ring, the speed streaks
   ========================================================================= */
const scene = new THREE.Scene();
scene.background = rt.texture;
const camera = new THREE.PerspectiveCamera(30, W / H, 0.05, 80);
const key = new THREE.DirectionalLight(0xffffff, 1.25); key.position.set(.4, 1.2, 2); scene.add(key);
const rimL = new THREE.DirectionalLight(0xff2a6a, 1.4); rimL.position.set(-2, .6, -1.5); scene.add(rimL);
const rimR = new THREE.DirectionalLight(0x5ef3ff, 1.1); rimR.position.set(2, .9, -1.2); scene.add(rimR);
scene.add(new THREE.AmbientLight(0xffffff, .12));

// her ring of light: a hoverboard made of a glowing torus, a soft disc, and ripples that leave it on each beat
const board = new THREE.Group(); scene.add(board);
const glowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.35, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
})();
const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, .5, 2), toneMapped: false });
const ring = new THREE.Mesh(new THREE.TorusGeometry(.36, .011, 8, 96), ringMat);
ring.rotation.x = PI / 2; board.add(ring);
const discMat = new THREE.MeshBasicMaterial({ map: glowTex, color: new THREE.Color(1.2, .2, .6), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const disc = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), discMat);
disc.rotation.x = -PI / 2; disc.position.y = -.005; board.add(disc);
const ripples = [];
for (let i = 0; i < 5; i++) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(.36, .006, 6, 96), new THREE.MeshBasicMaterial({ color: new THREE.Color(.5, 2, 2.4), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  m.rotation.x = PI / 2; m.visible = false; board.add(m); ripples.push({ m, age: 9 });
}
// speed streaks: lines of light rushing past, coloured by the band at their angle
const NS = reduced ? 80 : 420;
const streak = { x: new Float32Array(NS), y: new Float32Array(NS), z: new Float32Array(NS), band: new Uint8Array(NS) };
const sPos = new Float32Array(NS * 6), sCol = new Float32Array(NS * 6);
const sGeo = new THREE.BufferGeometry();
sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3).setUsage(THREE.DynamicDrawUsage));
sGeo.setAttribute('color', new THREE.BufferAttribute(sCol, 3).setUsage(THREE.DynamicDrawUsage));
const streaks = new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
streaks.frustumCulled = false; scene.add(streaks);
function seedStreak(i, zFar) {
  const a = Math.random() * PI * 2, r = 1.1 + Math.pow(Math.random(), .6) * 5;
  streak.x[i] = Math.cos(a) * r; streak.y[i] = Math.sin(a) * r * .75 + .8;
  streak.z[i] = zFar ? -30 - Math.random() * 10 : -40 + Math.random() * 44;
  streak.band[i] = clamp(Math.round((Math.abs(Math.atan2(Math.cos(a), -Math.sin(a))) / PI) * 23), 0, 23);
}
for (let i = 0; i < NS; i++) seedStreak(i, false);

/* =========================================================================
   post: trails (afterimage), bloom, then a lens pass: shockwaves, colour split, flash, vignette
   ========================================================================= */
const composer = new EffectComposer(renderer);
composer.setPixelRatio(PR);
composer.setSize(W, H);
composer.addPass(new RenderPass(scene, camera));
const after = new AfterimagePass(.3); composer.addPass(after);
const bloom = new UnrealBloomPass(new THREE.Vector2(W / 2, H / 2), .5, .35, .86); composer.addPass(bloom);
{ const set = bloom.setSize.bind(bloom); bloom.setSize = (w, h) => set(Math.round(w / 2), Math.round(h / 2)); }   // a glow doesn't need full resolution
const lens = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null }, uAspect: { value: W / H }, uAb: { value: 0 }, uFlash: { value: 0 }, uFlashC: { value: new THREE.Color(1, .1, .3) },
    uSC: { value: new THREE.Vector2(.5, .5) }, uSR: { value: 9 }, uSA: { value: 0 }, uTime: { value: 0 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uAspect, uAb, uFlash, uSR, uSA, uTime; uniform vec3 uFlashC; uniform vec2 uSC;
    varying vec2 vUv;
    void main() {
      vec2 uv = vUv;
      // the shockwave: a ring that bends the picture as it races outward from where you let go
      vec2 d = (uv - uSC) * vec2(uAspect, 1.);
      float r = length(d), ring = exp(-pow((r - uSR) * 9., 2.)) * uSA;
      uv -= normalize(d + 1e-5) * ring * .05 / vec2(uAspect, 1.);
      // colour split, stronger toward the edges and on the beat
      vec2 c = uv - .5, off = c * (uAb + dot(c, c) * .012);
      vec3 col = vec3(texture2D(tDiffuse, uv + off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - off).b);
      col += vec3(1., .5, .9) * ring * .35;
      col = mix(col, uFlashC, uFlash * .85);
      col *= 1. - dot(c, c) * .9;                       // vignette
      col += (fract(sin(dot(vUv * 1000. + uTime, vec2(12.9898, 78.233))) * 43758.5453) - .5) * .035;   // grain
      gl_FragColor = vec4(max(col, 0.), 1.);
      #include <colorspace_fragment>
    }`,
});
composer.addPass(lens);

/* =========================================================================
   flight: the camera rides the tunnel's centre line; you steer within it
   ========================================================================= */
const pathX = z => Math.sin(z * .23) * 1.3 + Math.sin(z * .071) * 1.1;
const pathY = z => Math.cos(z * .19) * .8 + Math.sin(z * .053) * .7;
let Z = 0, speed = .4, fold = 0, foldShown = 0, foldText = '';
const foldEl = $('foldV');
const steer = { x: 0, y: 0, tx: 0, ty: 0 };
const vPos = new THREE.Vector3(), vAhead = new THREE.Vector3(), vF = new THREE.Vector3(), vR = new THREE.Vector3(), vU = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
let bank = 0;
function fly(dt) {
  Z -= speed * dt;
  const R = fU.uR.value;
  vPos.set(pathX(Z) + steer.x * R * .45, pathY(Z) + steer.y * R * .35, Z);
  vAhead.set(pathX(Z - 1.6) + steer.x * R * .9, pathY(Z - 1.6) + steer.y * R * .7, Z - 1.6);
  vF.subVectors(vAhead, vPos).normalize();
  // bank into the tunnel's turns, and into your steering
  const turn = (pathX(Z - 2.5) - pathX(Z)) * .5;
  bank = lerp(bank, clamp(-turn * .35 - steer.x * .22, -.5, .5), ease(dt, .4));
  vR.crossVectors(vF, UP).normalize(); vU.crossVectors(vR, vF).normalize();
  vR.applyAxisAngle(vF, bank); vU.applyAxisAngle(vF, bank);
  fU.uCamPos.value.copy(vPos); fU.uCamX.value.copy(vR); fU.uCamY.value.copy(vU); fU.uCamZ.value.copy(vF).negate();
  fU.uZ.value = Z;
  return turn;
}

/* =========================================================================
   music state, smoothed for the eye
   ========================================================================= */
const S = { bass: 0, mid: 0, high: 0, energy: 0, kick: 0, pulse: 9, flash: 0, charge: 0, drop: 0 };
let beatCount = 0;
C.onBeat((s, down) => {
  S.kick = Math.min(1.4, .6 + s * .6); S.pulse = 0;
  beatCount++;
  rippleOut(down ? 1 : .6);
  // a new world every 16 bars, on the downbeat
  if (down && C.playing && beatCount > 8 && (beatCount % 64) < 4 && !reduced) switchWorld(1, true);
});

let worldT = 0;
function switchWorld(dir, auto) {
  world = (world + dir + WORLDS.length) % WORLDS.length;
  if (!auto) beatCount = 8;
  fU.uWorld.value = world;
  S.flash = 1; worldT = 0;
  lens.uniforms.uFlashC.value.setRGB(...WORLDS[world].E);
  $('worldName').textContent = WORLDS[world].name;
  C.toast((auto ? 'the song folds into ' : 'world: ') + WORLDS[world].name);
}
$('worldBtn').addEventListener('click', () => switchWorld(1));

/* =========================================================================
   2. Sumi
   ========================================================================= */
const sumi = { ready: false, vrm: null, bones: null, hitBox: null, spinV: 0, yaw: 0, tapJoy: 0, jump: 0, jumpV: 0, appear: 0 };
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
  sumi.vrm = vrm; sumi.ready = true;
  C.toast('sumi\'s here', 1400);
}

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
    // wind in her hair: the faster you fly, the harder it streams back
    const wind = clamp(speed * .06, 0, .5);
    for (const j of (vrm.springBoneManager ? vrm.springBoneManager.joints : [])) {
      if (!j.windy) continue;
      j.settings.gravityPower = j.baseGravity + wind;
      j.settings.gravityDir.set(j.baseDir.x * .5 + Math.sin(clock * 7 + j.bone.id) * wind * .4, -0.4, -1).normalize();
    }
    vrm.update(dt);
  }
  return { outer, pivot, bone, headY, update, gesture, joy: () => { joy = 1; } };
}

/* where Sumi is on screen, for picking her up: a box around her projected bones */
const vTmp = new THREE.Vector3();
function sumiBox() {
  if (!sumi.ready) return null;
  const b = danceApi.bone; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const n of [b.head, b.hips, b.leftHand, b.rightHand, b.leftFoot, b.rightFoot, b.leftLowerArm, b.rightLowerArm]) {
    n.getWorldPosition(vTmp).project(camera);
    const x = (vTmp.x * .5 + .5) * W, y = (-vTmp.y * .5 + .5) * H;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const pad = Math.max(16, (y1 - y0) * .1);
  return { x0: x0 - pad, x1: x1 + pad, y0: y0 - pad * 1.6, y1: y1 + pad * .5 };
}
const onSumi = (x, y) => { const b = sumiBox(); return !!b && x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1; };

/* =========================================================================
   3. you
   ========================================================================= */
const ptr = { x: W / 2, y: H / 2, down: false, id: -1, onSumi: false, sx: 0, sy: 0, lx: 0, t0: 0, moved: false, active: false };
let chargeHeld = false;
const isUI = e => e.target !== canvas;
canvas.addEventListener('pointerdown', e => {
  if (!C.entered || (e.pointerType === 'mouse' && e.button !== 0)) return;
  ptr.down = true; ptr.id = e.pointerId; ptr.sx = ptr.lx = e.clientX; ptr.sy = e.clientY; ptr.t0 = performance.now(); ptr.moved = false;
  ptr.onSumi = onSumi(e.clientX, e.clientY);
  canvas.setPointerCapture(e.pointerId);
  if (ptr.onSumi) root.classList.add('sumi-held');
  else { chargeHeld = true; root.classList.add('charging'); }
  moveCharge(e.clientX, e.clientY);
});
addEventListener('pointermove', e => {
  ptr.x = e.clientX; ptr.y = e.clientY; ptr.active = true;
  if (!ptr.down || e.pointerId !== ptr.id) {
    if (e.pointerType === 'mouse' && !isUI(e)) root.classList.toggle('sumi-hover', onSumi(e.clientX, e.clientY));
    // a finger steers only while it's down; a mouse steers wherever it is
    if (e.pointerType === 'mouse' && !isUI(e)) { steer.tx = (e.clientX / W) * 2 - 1; steer.ty = -((e.clientY / H) * 2 - 1); }
    return;
  }
  if (Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) > 6) ptr.moved = true;
  if (ptr.onSumi) { sumi.spinV += (e.clientX - ptr.lx) * .012; ptr.lx = e.clientX; }
  else { steer.tx = (e.clientX / W) * 2 - 1; steer.ty = -((e.clientY / H) * 2 - 1); moveCharge(e.clientX, e.clientY); }
});
const chargeEl = $('charge');
function moveCharge(x, y) { chargeEl.style.setProperty('--cx', x + 'px'); chargeEl.style.setProperty('--cy', y + 'px'); }
let chargeCss = '';
function release(e) {
  if (!ptr.down || e.pointerId !== ptr.id) return;
  ptr.down = false;
  root.classList.remove('sumi-held', 'charging');
  if (ptr.onSumi) {
    if (!ptr.moved && e.type === 'pointerup') { sumi.spinV += 9; if (danceApi) danceApi.gesture(); }
  } else if (chargeHeld) {
    drop(S.charge, e.clientX / W, 1 - e.clientY / H);
  }
  chargeHeld = false;
  if (e.pointerType !== 'mouse') { steer.tx *= .3; steer.ty *= .3; }
}
addEventListener('pointerup', release);
addEventListener('pointercancel', release);
addEventListener('blur', () => { if (ptr.down) release({ pointerId: ptr.id, type: 'pointercancel', clientX: ptr.x, clientY: ptr.y }); });

const DROPS = ['drop', 'DROP!', 'b o o m', 'again!', 'crmsn', 'oh no', 'bass', 'whoa'];
function drop(power, u, v) {
  const p = clamp(power, 0, 1);
  lens.uniforms.uSC.value.set(u, v); lens.uniforms.uSR.value = 0; lens.uniforms.uSA.value = .35 + p * 1.2;
  if (p < .18) return;                                    // a tap is just a ripple
  S.drop = p; S.flash = Math.max(S.flash, p * .9);
  lens.uniforms.uFlashC.value.setRGB(...WORLDS[world].E);
  fold += (Math.random() < .5 ? -1 : 1) * (.4 + p * 1.4);
  sumi.jumpV = 2.2 + p * 2.8; sumi.spinV += (Math.random() < .5 ? -1 : 1) * p * 14;
  if (danceApi) danceApi.joy();
  if (p > .5) C.toast(DROPS[Math.floor(Math.random() * DROPS.length)], 900);
  if (p > .95 && !reduced) switchWorld(1);
}
// scroll: fold space
let foldT = 0;
addEventListener('wheel', e => {
  if (!C.entered || e.target.closest('.drawer')) return;
  fold += clamp(e.deltaY, -120, 120) * .0035;
  root.classList.add('folding'); clearTimeout(foldT); foldT = setTimeout(() => root.classList.remove('folding'), 700);
}, { passive: true });
// two-finger pinch on phones folds too
let pinch0 = 0;
canvas.addEventListener('touchstart', e => { if (e.touches.length === 2) { pinch0 = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); chargeHeld = false; root.classList.remove('charging'); } }, { passive: true });
canvas.addEventListener('touchmove', e => {
  if (e.touches.length !== 2) return;
  const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  fold += (d - pinch0) * .008; pinch0 = d;
  root.classList.add('folding'); clearTimeout(foldT); foldT = setTimeout(() => root.classList.remove('folding'), 700);
}, { passive: true });
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !C.entered) return;
  if (e.key === 'w' || e.key === 'W') switchWorld(1);
});

/* =========================================================================
   lead her: her hand reaches for your cursor, her head and body follow it (no camera, no permissions)
   ========================================================================= */
const lead = { on: false, pose: null };
const leadBtn = $('leadBtn');
leadBtn.addEventListener('click', toggleLead);
function toggleLead() {
  lead.on = !lead.on;
  leadBtn.setAttribute('aria-pressed', lead.on ? 'true' : 'false');
  $('leadLbl').textContent = lead.on ? 'leading her' : 'lead her';
  if (!lead.on) lead.pose = null;
  C.toast(lead.on ? (sumi.ready ? 'she follows your cursor' : 'she\'s on her way…') : 'she\'s dancing on her own again', 1500);
}
const lp = { lu: [.3, -.95, .06], ll: [.18, -.95, .25], ru: [.3, -.95, .06], rl: [.18, -.95, .25], nz: 0, ny: 0, nx: 0, hx: 0, roll: 0, crouch: 0, joy: false };
const HIP_U = [0.6, -0.62, -0.32], HIP_L = [-0.7, -0.2, 0.45];
function leadTick(dt) {
  if (!lead.on || !sumi.ready || !ptr.active) return;
  const b = danceApi.bone;
  (b.upperChest || b.chest).getWorldPosition(vTmp).project(camera);
  const cx = (vTmp.x * .5 + .5) * W, cy = (-vTmp.y * .5 + .5) * H, sc = H * .32;
  const dx = clamp((ptr.x - cx) / sc, -3, 3), dy = clamp(-(ptr.y - cy) / sc, -3, 3);
  const k = ease(dt, .09);
  // your cursor on the right of the screen is her left: that hand reaches, the other goes to her hip
  const n = Math.hypot(Math.abs(dx), dy, .5) || 1, d = [Math.abs(dx) / n, dy / n, .5 / n];
  const bent = [d[0] * .9, d[1] + .08, d[2] + .25];
  const set = (o, v) => { o[0] = lerp(o[0], v[0], k); o[1] = lerp(o[1], v[1], k); o[2] = lerp(o[2], v[2], k); };
  if (dx >= 0) { set(lp.lu, d); set(lp.ll, bent); set(lp.ru, HIP_U); set(lp.rl, HIP_L); }
  else { set(lp.ru, d); set(lp.rl, bent); set(lp.lu, HIP_U); set(lp.ll, HIP_L); }
  lp.nz = lerp(lp.nz, clamp(-dx * 10, -18, 18), k); lp.ny = lerp(lp.ny, clamp(dx * 22, -35, 35), k); lp.nx = lerp(lp.nx, clamp(-dy * 9, -20, 20), k);
  lp.hx = lerp(lp.hx, clamp(dx * .035, -.07, .07), k); lp.roll = lerp(lp.roll, clamp(-dx * 7, -14, 14), k);
  lp.crouch = lerp(lp.crouch, clamp(-dy * .05, 0, .1), k);
  lp.joy = dy > 1.6;                                      // reach way up over her head and she lights up
  lead.pose = lp;
}
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !C.entered) return;
  if (e.key === 'l' || e.key === 'L') toggleLead();
});

/* =========================================================================
   the loop
   ========================================================================= */
let last = 0, time = 0, frameAvg = 16, tuneAt = 0, entered = false, warpIn = 0, fEvery = 1, fCount = 0;
// ?quality=0.5,1.25 pins the fractal's resolution and the pixel density (for testing on different machines)
const qLock = (/[?&]quality=([\d.]+),([\d.]+)/.exec(location.search) || null);
if (qLock) { FS = +qLock[1]; PR = +qLock[2]; renderer.setPixelRatio(PR); composer.setPixelRatio(PR); }
const look = { x: 0, y: 0 };
C.onEnter(() => { entered = true; warpIn = 1; S.flash = .8; lens.uniforms.uFlashC.value.setRGB(1, 1, 1); });

function sizeAll() {
  W = innerWidth; H = innerHeight;
  renderer.setSize(W, H, false); composer.setSize(W, H);
  camera.aspect = W / H; camera.updateProjectionMatrix();
  lens.uniforms.uAspect.value = W / H;
  sizeFractal();
  frameSumi();
}
function sizeFractal() {
  const w = Math.max(64, Math.round(W * PR * FS)), h = Math.max(64, Math.round(H * PR * FS));
  rt.setSize(w, h); fU.uRes.value.set(w, h);
}
// where she stands: lower centre on phones; a bit right of centre on wide screens (the player sits bottom left)
function frameSumi() {
  const wide = W / H > 1.1;
  camera.fov = wide ? 30 : 38; camera.updateProjectionMatrix();
  camera.position.set(0, .95, wide ? 4.3 : 5.0);
  camera.lookAt(0, .9, 0);
  board.position.set(wide ? Math.min(.55, (W / H - 1) * .6) : 0, wide ? -0.05 : .05, 0);
}
let rT = 0;
addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(sizeAll, 80); });
sizeAll();

function update(dt) {
  time += dt;
  const on = C.playing;
  // the music, smoothed
  S.bass = lerp(S.bass, C.bass, ease(dt, .08)); S.mid = lerp(S.mid, C.mid, ease(dt, .12)); S.high = lerp(S.high, C.high, ease(dt, .1));
  S.energy = lerp(S.energy, on ? C.energy : 0, ease(dt, .25));
  S.kick *= Math.exp(-dt / .22); S.pulse += dt; S.flash *= Math.exp(-dt / .25); S.drop *= Math.exp(-dt / .6);
  warpIn *= Math.exp(-dt / .9);
  if (chargeHeld && ptr.down) S.charge = Math.min(1, S.charge + dt / 1.6); else S.charge *= Math.exp(-dt / .08);
  const cc = S.charge < .002 ? '0' : S.charge.toFixed(2);
  if (cc !== chargeCss) { chargeCss = cc; chargeEl.style.setProperty('--charge', cc); }
  // steering, and where Sumi looks
  if (!ptr.active && !reduced) { steer.tx = Math.sin(time * .21) * .35; steer.ty = Math.sin(time * .17) * .2; }
  steer.x = lerp(steer.x, steer.tx, ease(dt, .35)); steer.y = lerp(steer.y, steer.ty, ease(dt, .35));
  const lx = ptr.active ? clamp((ptr.x - W * .5) / (W * .5), -1, 1) : 0, ly = ptr.active ? clamp((ptr.y - H * .4) / (H * .5), -1, 1) : 0;
  look.x = lx; look.y = ly;
  // speed: the song's energy, your charge, the drop
  const base = reduced ? .18 : (entered ? .55 : .3) + S.energy * 2.4 + S.kick * .35;
  const tgt = base + (reduced ? 0 : S.charge * 5 + S.drop * 7 + warpIn * 9);
  speed = lerp(speed, tgt, ease(dt, S.drop > .1 || warpIn > .1 ? .08 : .3));
  const turn = fly(dt);
  // fold: your scroll, plus a slow drift and a nudge from the mids
  foldShown = lerp(foldShown, fold, ease(dt, .25));
  const fv = (foldShown * 100).toFixed(0);
  if (fv !== foldText) { foldText = fv; foldEl.textContent = fv; }
  // palette: ease toward the current world's
  const wd = WORLDS[world];
  for (const k of ['A', 'B', 'E', 'G']) { const c = pal[k], w = wd[k]; c.r = lerp(c.r, w[0], ease(dt, .5)); c.g = lerp(c.g, w[1], ease(dt, .5)); c.b = lerp(c.b, w[2], ease(dt, .5)); }
  pal.F.r = lerp(pal.F.r, wd.F[0], ease(dt, .5)); pal.F.g = lerp(pal.F.g, wd.F[1], ease(dt, .5)); pal.F.b = lerp(pal.F.b, wd.F[2], ease(dt, .5));

  // fractal uniforms
  fU.uTime.value = time; fU.uFold.value = foldShown + time * .02 + S.mid * .15;
  fU.uBass.value = S.bass; fU.uMid.value = S.mid; fU.uHigh.value = S.high; fU.uEnergy.value = S.energy;
  fU.uKick.value = reduced ? S.kick * .3 : S.kick; fU.uPulse.value = S.pulse; fU.uCharge.value = S.charge;
  fU.uFov.value = .85 + S.charge * .45 + S.drop * .3 + warpIn * .5;
  fU.uR.value = .5 + S.bass * .12;
  const bands = fU.uBands.value; for (let i = 0; i < 24; i++) bands[i] = C.bands[i];
  fU.uA.value.copy(pal.A); fU.uB.value.copy(pal.B); fU.uE.value.copy(pal.E); fU.uG.value.copy(pal.G); fU.uFog.value.copy(pal.F);

  // post
  after.uniforms.damp.value = reduced ? 0 : clamp(.3 + S.charge * .55 + S.drop * .5 + warpIn * .5, 0, .9);
  bloom.strength = .45 + S.kick * .35 + S.drop * .7 + S.charge * .35;
  lens.uniforms.uAb.value = reduced ? 0 : .002 + S.kick * .006 + S.charge * .012 + S.drop * .02;
  lens.uniforms.uSR.value += dt * 1.1; lens.uniforms.uSA.value *= Math.exp(-dt / .5);
  lens.uniforms.uFlash.value = reduced ? 0 : S.flash;
  lens.uniforms.uTime.value = time;

  // her ring
  const kk = S.kick;
  ring.scale.setScalar(1 + kk * .12 + S.charge * .25);
  ringMat.color.setRGB(pal.E.r * 3, pal.E.g * 3, pal.E.b * 3);
  discMat.color.setRGB(pal.E.r * (.6 + kk), pal.E.g * (.6 + kk), pal.E.b * (.6 + kk));
  for (const r of ripples) {
    if (!r.m.visible) continue;
    r.age += dt; const u = r.age / 1.1;
    if (u >= 1) { r.m.visible = false; continue; }
    r.m.scale.setScalar(1 + u * 3.5); r.m.material.opacity = (1 - u) * r.amp;
    r.m.material.color.setRGB(pal.G.r * 2.4, pal.G.g * 2.4, pal.G.b * 2.4);
  }
  board.rotation.z = lerp(board.rotation.z, -bank * .6, ease(dt, .2));
  board.rotation.x = lerp(board.rotation.x, .05 + steer.y * .08, ease(dt, .3));
  const hover = Math.sin(time * 1.9) * .025;

  // Sumi
  if (sumi.ready) {
    sumi.appear = Math.min(1, sumi.appear + dt / 1.2);
    const a = sumi.appear, e = 1 - Math.pow(1 - a, 3);
    sumi.jumpV -= dt * 9; sumi.jump = Math.max(0, sumi.jump + sumi.jumpV * dt);
    if (sumi.jump === 0) sumi.jumpV = Math.max(0, sumi.jumpV);
    sumi.spinV *= Math.exp(-dt / .7); sumi.yaw += sumi.spinV * dt;
    if (Math.abs(sumi.spinV) < .4 && !(ptr.down && ptr.onSumi)) sumi.yaw = lerp(sumi.yaw, Math.round(sumi.yaw / (2 * PI)) * 2 * PI, ease(dt, .35));
    danceApi.outer.position.y = sumi.jump + hover;
    danceApi.outer.rotation.y = sumi.yaw + (1 - e) * PI * 3;
    danceApi.outer.scale.setScalar(e);
    danceApi.update(dt, {
      turn: bank, charge: S.charge, air: clamp(sumi.jump * 3, 0, 1), shock: (ptr.down && ptr.onSumi) ? .7 : 0,
      look, mirror: lead.on ? lead.pose : null,
    });
  }
  ring.position.y = hover; disc.position.y = hover - .005;

  // streaks rushing past
  const sp = speed * 6, len = .05 + speed * .35;
  for (let i = 0; i < NS; i++) {
    streak.z[i] += sp * dt;
    if (streak.z[i] > 6) seedStreak(i, true);
    const o = i * 6, b = C.bands[streak.band[i]], br = (.15 + b * 1.6) * clamp((streak.z[i] + 40) / 20, 0, 1);
    sPos[o] = streak.x[i]; sPos[o + 1] = streak.y[i]; sPos[o + 2] = streak.z[i];
    sPos[o + 3] = streak.x[i]; sPos[o + 4] = streak.y[i]; sPos[o + 5] = streak.z[i] - len * (1 + b);
    const c = streak.band[i] < 8 ? pal.E : pal.G;
    sCol[o] = c.r * br * 2; sCol[o + 1] = c.g * br * 2; sCol[o + 2] = c.b * br * 2;
    sCol[o + 3] = 0; sCol[o + 4] = 0; sCol[o + 5] = 0;
  }
  sGeo.attributes.position.needsUpdate = true; sGeo.attributes.color.needsUpdate = true;

  // the camera sways with your steering
  camera.position.x = steer.x * .18; camera.rotation.z = bank * .15;
  leadTick(dt);
  return turn;
}
function rippleOut(amp) {
  const r = ripples.find(r => !r.m.visible) || ripples[0];
  r.m.visible = true; r.age = 0; r.amp = amp;
}

function loop(now) {
  requestAnimationFrame(loop);
  if (document.hidden) { last = 0; return; }
  const ms = last ? now - last : 16; last = now;
  const dt = clamp(ms / 1000, .001, .05);
  if (ms < 100) frameAvg = lerp(frameAvg, ms, .05);    // one hitch (Sumi unpacking, a shader compiling) isn't a slow machine
  // keep it smooth: trade the fractal's resolution against the frame rate (unless ?quality= locked it)
  if (now > tuneAt && !qLock) {
    tuneAt = now + 1500;
    const before = FS, prBefore = PR;
    if (frameAvg > 21) {
      if (PR > 1) PR = 1;
      else if (FS > .2) FS = Math.max(.2, FS * .82);
      else if (fEvery < 2) fEvery = 2;                   // the fractal every other frame: Sumi and the HUD stay smooth
      else if (PR > .75) PR = .75;                       // last resort on a struggling machine
    } else if (frameAvg < 14.5) {
      if (PR < 1) PR = 1;
      else if (fEvery > 1) fEvery = 1;
      else if (FS < .6) FS = Math.min(.6, FS * 1.08);
      else if (PR < PR_MAX) PR = PR_MAX;
    }
    if (PR !== prBefore) { renderer.setPixelRatio(PR); composer.setPixelRatio(PR); sizeAll(); }
    else if (FS !== before) sizeFractal();
  }
  update(dt);
  if (fCount++ % fEvery === 0) { renderer.setRenderTarget(rt); renderer.render(fsScene, fsCam); renderer.setRenderTarget(null); }
  composer.render(dt);
}
requestAnimationFrame(loop);
loadNote.textContent = 'ready';

// Sumi arrives once the page has settled (she's about 12 MB)
if (!(navigator.connection && navigator.connection.saveData)) {
  const go = () => (window.requestIdleCallback || (f => setTimeout(f, 300)))(() => loadSumi().catch(e => console.warn('sumi', e)), { timeout: 2500 });
  if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true });
}
window.__warp = { S, fU, get FS() { return FS; }, switchWorld, drop, get sumi() { return sumi; } };
