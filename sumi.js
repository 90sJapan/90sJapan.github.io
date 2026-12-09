/* =========================================================================
   Sumi, in 3D. A VRM (sumi/sumi.vrm) on a small transparent canvas that
   floats over the page. She dances to whatever's playing — the beat she
   locks onto comes from sketch.js (window.crmsn) — and you can pick her up
   and carry her anywhere. If she doesn't load she tries again a bit later,
   and if the phone takes her drawing surface away she's put back on a new one.
   ========================================================================= */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const C = window.crmsn;
const root = document.documentElement;
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, u) => a + (b - a) * u;
const D = Math.PI / 180, PI = Math.PI;
// her outfits: the same Sumi in different clothes, picked from the tags under her feet (remembered),
// or with ?outfit=cyber in the address
const OUTFITS = { dress: 'sumi/sumi-dress.vrm?v=1', cyber: 'sumi/sumi-cyber.vrm?v=1', cardigan: 'sumi/sumi.vrm?v=1' };
const OUTFIT_KEY = 'crmsn-sumi-outfit';
function firstOutfit() {
  const q = new URLSearchParams(location.search).get('outfit');
  if (OUTFITS[q]) return q;
  const s = C && C.store.get(OUTFIT_KEY);
  return OUTFITS[s] ? s : 'dress';
}

function whenIdle(f) { (window.requestIdleCallback || (g => setTimeout(g, 300)))(f, { timeout: 3000 }); }
// a slow or dropped connection can stop her model loading: try again a few times, waiting longer each time
let tries = 0;
if (C && !(navigator.connection && navigator.connection.saveData)) {
  const go = () => whenIdle(() => start().catch(() => { if (++tries < 5) setTimeout(go, 2500 * tries); }));
  if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true });
}

async function start() {
  const reduced = C.reduced;

  /* ---------- the stage: a fixed box with a transparent canvas ---------- */
  const wrap = document.createElement('div');
  wrap.className = 'sumi';
  let canvas = null, renderer = null, gl = null;
  const tip = document.createElement('span');
  tip.className = 'wf-tip'; tip.setAttribute('aria-hidden', 'true'); tip.textContent = 'drag me anywhere ↓';
  // her closet: one tag per outfit, beside her
  const closet = document.createElement('div');
  closet.className = 'sumi-closet'; closet.setAttribute('role', 'group'); closet.setAttribute('aria-label', "Sumi's outfit");
  for (const name of Object.keys(OUTFITS)) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'sumi-tag'; b.dataset.outfit = name; b.textContent = name;
    closet.append(b);
  }
  // phones take a page's WebGL away when they're short of memory or the tab's been in the background.
  // three.js puts it back when the browser offers to; if it doesn't within a few seconds, she gets a new canvas
  let lostAt = 0;
  function surface() {
    const c = document.createElement('canvas');
    c.setAttribute('aria-hidden', 'true');
    const r = new THREE.WebGLRenderer({ canvas: c, alpha: true, antialias: true, preserveDrawingBuffer: true });
    r.setClearColor(0x000000, 0);
    c.addEventListener('webglcontextlost', () => { if (c === canvas) lostAt = performance.now(); });
    c.addEventListener('webglcontextrestored', () => { if (c === canvas) { lostAt = 0; repaint(); } });
    if (canvas) { canvas.replaceWith(c); c.style.filter = canvas.style.filter; renderer.dispose(); } else wrap.prepend(c);
    canvas = c; renderer = r; gl = r.getContext(); lostAt = 0;
  }
  surface();
  wrap.append(tip, closet);
  document.body.appendChild(wrap);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(20, 0.6, 0.1, 30);
  const sun = new THREE.DirectionalLight(0xffffff, PI);
  sun.position.set(0.6, 1.4, 2).normalize();
  scene.add(sun);

  /* ---------- her ---------- */
  const loader = new GLTFLoader();
  loader.register(p => new VRMLoaderPlugin(p));
  const loadOutfit = async name => {
    const gltf = await loader.loadAsync(OUTFITS[name]);
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    return gltf.userData.vrm;
  };
  let outfit = firstOutfit(), vrm;
  try { vrm = await loadOutfit(outfit); }
  catch (e) {
    try { if (outfit === 'dress') throw e; outfit = 'dress'; vrm = await loadOutfit(outfit); }
    catch (e2) { wrap.remove(); renderer.dispose(); renderer.forceContextLoss(); throw e2; }
  }

  // outer: hops, spins and squashes (around her feet); pivot: swings from where you hold her
  const outer = new THREE.Group(), pivot = new THREE.Group();
  scene.add(outer); outer.add(pivot);

  const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
  const bone = {}, fingers = { L: [], R: [] }, thumbs = { L: [], R: [] }, rest = {};
  const restHips = new THREE.Vector3(), footL0 = new THREE.Vector3(), footR0 = new THREE.Vector3();
  let headY = 1.3, legA = 0.4, legB = 0.4, EM = null;
  const look = new THREE.Object3D(); scene.add(look);

  // put a loaded model on stage: tune it, find her bones and measure her in the rest pose
  function install(v) {
    v.scene.traverse(o => { o.frustumCulled = false; });
    // VRoid deleted the skin under her clothes on export (the backs of her hands sit inside the long sleeves);
    // drawing the skin's inner side too fills those holes when a gesture turns a hand out of the sleeve
    v.scene.traverse(o => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material])
        if (/_SKIN/.test(m.name || '') && !m.isOutline) { m.side = THREE.DoubleSide; m.needsUpdate = true; }
    });
    // smooth edges. VRoid cuts hair strands, lace and hems out of textures, which multisampling doesn't smooth:
    // alpha-to-coverage does (same cut-off, so nothing turns see-through). Its outline is ~1 px wide in world
    // units, which breaks into dots at her size: swap it for an even ink line, drawn in screen space like a pen
    v.scene.traverse(o => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (m.alphaTest > 0) m.alphaToCoverage = true;
        if (m.isOutline) {
          m.outlineWidthMode = 'screenCoordinates'; m.outlineWidthFactor = 0.0032;
          m.outlineWidthMultiplyTexture = null; m.outlineLightingMixFactor = 0;
          if (m.outlineColorFactor) m.outlineColorFactor.set(0x3a2a2c);
        }
        m.needsUpdate = true;
      }
    });
    // physics, retuned for dancing: VRoid's defaults are set up for standing still
    for (const j of (v.springBoneManager ? v.springBoneManager.joints : [])) {
      // arms and hands don't push the hair: with her hands up by her head they'd shove it around
      j.colliderGroups = j.colliderGroups.filter(g => !/Arm|Hand/.test(g.name || ''));
      const n = j.bone.name, st = j.settings;
      if (/Hair/.test(n)) { st.dragForce = Math.max(st.dragForce, 0.55); st.stiffness *= 1.3; }   // sways, doesn't whip
      else if (/Bust/.test(n)) { st.dragForce = 0.7; st.stiffness = 2; }                          // keep it still
      else st.dragForce = Math.max(st.dragForce, 0.3);                                            // strings settle
    }
    const B = n => v.humanoid.getNormalizedBoneNode(n);
    ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
     'leftShoulder', 'rightShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand',
     'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'].forEach(n => { bone[n] = B(n); });
    for (const [sd, side] of [['L', 'left'], ['R', 'right']]) {
      fingers[sd].length = 0; thumbs[sd].length = 0;
      for (const f of FINGERS) ['Proximal', 'Intermediate', 'Distal'].forEach((j, k) => { const n = B(side + f + j); if (n) fingers[sd].push([n, f, k]); });
      ['ThumbProximal', 'ThumbDistal'].forEach(j => { const n = B(side + j); if (n) thumbs[sd].push(n); });
    }
    // measured in her own frame, before she joins the stage (so a spin or a swing in progress doesn't skew it)
    v.scene.position.set(0, 0, 0); v.scene.updateMatrixWorld(true);
    const wpos = n => n.getWorldPosition(new THREE.Vector3());
    restHips.copy(bone.hips.position);
    headY = wpos(bone.head).y;
    const dirTo = child => child.position.clone().normalize();
    Object.assign(rest, {
      lua: dirTo(bone.leftLowerArm), lla: dirTo(bone.leftHand), rua: dirTo(bone.rightLowerArm), rla: dirTo(bone.rightHand),
      lul: dirTo(bone.leftLowerLeg), lll: dirTo(bone.leftFoot), rul: dirTo(bone.rightLowerLeg), rll: dirTo(bone.rightFoot),
    });
    legA = bone.leftLowerLeg.position.length(); legB = bone.leftFoot.position.length();
    footL0.copy(wpos(bone.leftFoot)); footR0.copy(wpos(bone.rightFoot));
    pivot.position.y = headY; v.scene.position.y = -headY;     // she swings from about head height
    EM = v.expressionManager;
    if (v.lookAt) v.lookAt.target = look;
    pivot.add(v.scene);
  }
  install(vrm);

  /* ---------- framing: feet at the bottom, room above for raised arms ---------- */
  let W = 0, H = 0;
  const bottom = -0.04, fov = 20;
  function size() {
    const top = headY + 0.72;
    W = wrap.clientWidth; H = wrap.clientHeight;
    renderer.setPixelRatio(Math.min(2.5, (window.devicePixelRatio || 1) * 1.25));   // a touch of supersampling: finer hair and lace
    renderer.setSize(W, H, false);
    camera.aspect = W / H; camera.fov = fov;
    const visH = top - bottom, dist = visH / 2 / Math.tan(fov / 2 * D);
    camera.position.set(0, (top + bottom) / 2 + 0.12, dist);
    camera.lookAt(0, (top + bottom) / 2, 0);
    camera.updateProjectionMatrix();
  }

  /* ---------- where she stands (shared with the 2D girl) ---------- */
  let x = 0, y = 0;
  // the box is far wider than she is (so she can swing and fling her arms without hitting its edges);
  // what's kept on screen is her, not the box
  function place() {
    const w = wrap.offsetWidth, h = wrap.offsetHeight, half = h * 0.12;
    x = clamp(x, half - w / 2, innerWidth - half - w / 2); y = clamp(y, -h * 0.25, innerHeight - h * 0.85);
    wrap.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
  }
  const save = () => C.store.set('crmsn-sumi', JSON.stringify([(x + wrap.offsetWidth / 2) / innerWidth, y / innerHeight]));
  {
    let p = null; try { p = JSON.parse(C.store.get('crmsn-sumi')); } catch (e) {}
    const w = wrap.offsetWidth, h = wrap.offsetHeight;
    if (Array.isArray(p)) { x = p[0] * innerWidth - w / 2; y = p[1] * innerHeight; }
    else { x = Math.max(8, innerWidth * 0.03) + h * 0.15 - w / 2; y = innerHeight - h - (innerWidth < 860 ? 64 : 84); }
    if (C.store.get('crmsn-girl-tip') === '1') tip.classList.add('gone');
  }
  size(); place();
  addEventListener('resize', () => { size(); place(); });

  /* ---------- picking her up: only where she's actually drawn ---------- */
  const px = new Uint8Array(7 * 7 * 4);
  function hit(cx, cy) {
    const r = canvas.getBoundingClientRect();
    if (cx < r.left || cx >= r.right || cy < r.top || cy >= r.bottom) return false;
    const sx = Math.floor((cx - r.left) * canvas.width / r.width), sy = Math.floor((r.bottom - cy) * canvas.height / r.height);
    gl.readPixels(clamp(sx - 3, 0, canvas.width - 7), clamp(sy - 3, 0, canvas.height - 7), 7, 7, gl.RGBA, gl.UNSIGNED_BYTE, px);
    for (let i = 3; i < px.length; i += 4) if (px[i] > 60) return true;
    return false;
  }
  let drag = null, vx = 0, swallow = false, hover = false;
  // a press only counts as picking her up once you move, or keep holding; a quick click is just a click
  // (otherwise every click would flash the held pose and the surprised face for a moment, mid-spin too)
  const HOLD = 0.28;
  let carried = false;
  const isCarried = () => !!drag && (drag.moved || performance.now() - drag.t0 > HOLD * 1000);
  let dangle = 0, dangleV = 0, squash = 0, lookX = 0, lookY = 0, ptr = null;
  // spinning: every tap winds her up by one more full turn (up to a dozen), so quick taps add up instead of restarting
  const TURN = 2 * PI, SPIN_DECEL = 16, SPIN_MAX = 32;
  let spinA = 0, spinV = 0, spinTo = 0, hop = 0, heldY = 0, squashAmp = 0.1;
  const spinning = () => spinTo > 0;              // a spin is on until it has landed (landing resets it to 0)
  function windUp(turns) {
    const base = spinning() ? spinTo : Math.ceil(spinA / TURN - 1e-6) * TURN;
    spinTo = Math.min(base + TURN * turns, spinA + TURN * 12);
  }
  const setHover = h => { if (h !== hover) { hover = h; root.classList.toggle('sumi-hover', h); } };
  function down(e) {
    if (drag || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest && e.target.closest('.sumi-closet') || !hit(e.clientX, e.clientY)) return;
    e.preventDefault(); e.stopPropagation();
    drag = { id: e.pointerId, dx: e.clientX - x, dy: e.clientY - y, sx: e.clientX, sy: e.clientY, lx: e.clientX, t: performance.now(), t0: performance.now(), moved: false };
    swallow = true; root.classList.add('sumi-held');
  }
  function move(e) {
    ptr = [e.clientX, e.clientY];
    if (!drag) { if (e.pointerType === 'mouse') setHover(hit(e.clientX, e.clientY)); return; }
    if (e.pointerId !== drag.id) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) { up({ pointerId: drag.id, type: 'pointercancel' }); return; }   // the button came up somewhere we didn't hear
    e.preventDefault();
    const now = performance.now(), dt = Math.max(1, now - drag.t) / 1000;
    vx = lerp(vx, (e.clientX - drag.lx) / dt, 0.35); drag.t = now; drag.lx = e.clientX;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) drag.moved = true;
    if (drag.moved) { x = e.clientX - drag.dx; y = e.clientY - drag.dy; place(); }
  }
  function up(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved, quick = performance.now() - drag.t0 <= HOLD * 1000; drag = null; vx = 0; carried = false;
    root.classList.remove('sumi-held');
    if (moved || !quick) { squash = 1; squashAmp = 0.1; save(); tip.classList.add('gone'); C.store.set('crmsn-girl-tip', '1'); }
    else if (e.type === 'pointerup' && quick) {      // a tap: she spins (each one winds her up a turn more), and leaves a heart behind
      windUp(1); joy = 1;
      const r = wrap.getBoundingClientRect();
      C.stamp(r.left + scrollX + r.width * (0.42 + Math.random() * 0.16), r.top + scrollY + r.height * 0.08, 2, 40 + Math.random() * 20);
    }
    setTimeout(() => { swallow = false; }, 0);
  }
  document.addEventListener('pointerdown', down, true);
  addEventListener('pointermove', move, true);
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', up, true);
  addEventListener('blur', () => { if (drag) up({ pointerId: drag.id, type: 'pointercancel' }); });
  document.addEventListener('click', e => { if (swallow) { e.preventDefault(); e.stopPropagation(); swallow = false; } }, true);
  // on touch screens, holding her shouldn't scroll the page
  document.addEventListener('touchstart', e => { const t = e.touches[0]; if (t && hit(t.clientX, t.clientY)) e.preventDefault(); }, { capture: true, passive: false });
  document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { capture: true, passive: false });

  /* ---------- the beat: lock onto the kicks sketch.js hears ---------- */
  let ph = 0, period = 0.5, lastBeatAt = 0, joy = 0;
  C.onBeat(() => {
    const now = performance.now() / 1000, iv = now - lastBeatAt;
    lastBeatAt = now;
    if (iv > 0.25 && iv < 2.5) {
      let p = iv; while (p < 0.38) p *= 2; while (p > 0.8) p /= 2;
      period += (p - period) * 0.25;
    }
    if (!C.bpm) ph += (Math.round(ph) - ph) * 0.4;    // only steer by ear when there's no beat map for this song
    if (Math.random() < 0.25) joy = 1;
  });

  // the beat itself comes from sketch.js (C.beatAt), which loads each song's beat map
  const SMOOTH = 0.06, LEAD = 0.03;                     // look ahead by the smoothing lag, and move a touch early

  /* ---------- poses ----------
     Arms are directions in her chest's frame (x = her left, y = up, z = toward you); the right arm's x is mirrored.
     Legs are solved so her feet stay planted (fl / fr nudge a foot: [x, lift, z]). Angles are degrees. */
  const P = () => ({
    hx: 0, hz: 0, crouch: 0.012, roll: 0, yaw: 0, sx: 0, sy: 0, sz: 0, cx: 0, cz: 0, nx: 0, ny: 0, nz: 0,
    lu: [0.3, -0.95, 0.06], ll: [0.18, -0.95, 0.25], ru: [0.3, -0.95, 0.06], rl: [0.18, -0.95, 0.25],
    lc: 0.35, rc: 0.35, lp: 0, rp: 0, fl: [0, 0, 0], fr: [0, 0, 0],
    // per-finger shapes for gestures: curl of [index, middle, ring, little, thumb], blended in by lfw / rfw
    lfx: [0, 0, 0, 0, 0], rfx: [0, 0, 0, 0, 0], lfw: 0, rfw: 0,
    lw: [0, 0, -8], rw: [0, 0, 8],                       // wrists (degrees)
    wink: 0, beam: 0,                                    // left-eye wink, and a smile the pose asks for
    lsp: 0, rsp: 0,                                      // finger spread (degrees), for a V sign
  });
  function mix(a, b, u) {
    const o = {};
    for (const k in a) { const p = a[k], q = b[k]; o[k] = Array.isArray(p) ? [lerp(p[0], q[0], u), lerp(p[1], q[1], u), lerp(p[2], q[2], u)] : lerp(p, q, u); }
    return o;
  }
  const L3 = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];

  // the groove under every move: bounce on the beat, hips swing over two beats, head bobs
  function groove(p, t, step) {
    const { amp, s1, bnc } = t;
    p.crouch = 0.018 + bnc * 0.05 * amp;
    p.hx = s1 * 0.045 * amp; p.roll = s1 * 9 * amp; p.sz = -p.roll * 0.85; p.cz = -p.roll * 0.3;
    p.yaw = Math.sin(PI * t.ph / 2) * 8 * amp;
    const k = t.kick * amp, sn = t.snare * amp;
    p.crouch += k * 0.035; p.roll += s1 * k * 4;          // every beat: drop into the knees
    p.cx = bnc * 3 * amp + sn * 6; p.nx = bnc * 5 * amp + k * 6 - 2;   // 2 and 4: a chest pop
    p.nz = Math.sin(PI * (t.ph - 0.35)) * 7 * amp;
    p.fr[1] = Math.pow(Math.max(0, s1), 4) * 0.06 * amp * step;
    p.fl[1] = Math.pow(Math.max(0, -s1), 4) * 0.06 * amp * step;
    p.lu = [0.32, -0.93, 0.08 - s1 * 0.18 * amp]; p.ru = [0.32, -0.93, 0.08 + s1 * 0.18 * amp];
    p.ll = [0.15, -0.8, 0.45]; p.rl = [0.15, -0.8, 0.45];
  }
  const MOVES = [
    // hands on hips, big hip sway
    function hips(p, t) {
      groove(p, t, 0.6); p.hx *= 1.4; p.roll *= 1.5; p.sz *= 1.5;
      p.lu = p.ru = [0.6, -0.62, -0.32]; p.ll = p.rl = [-0.7, -0.2, 0.45]; p.lc = p.rc = 0.6;
    },
    // fist pumps, one arm per beat
    function pump(p, t) {
      groove(p, t, 0.8);
      const k = 0.5 + 0.5 * Math.cos(PI * t.ph), up = 0.75 + t.kick * 0.25;   // arm to arm, one per beat, reaching higher on each
      p.lu = L3([0.35, -0.75, 0.45], [0.3, up, 0.45], k); p.ll = L3([0.05, 0.25, 0.97], [0.1, 0.95, 0.25], k);
      p.ru = L3([0.35, -0.75, 0.45], [0.3, up, 0.45], 1 - k); p.rl = L3([0.05, 0.25, 0.97], [0.1, 0.95, 0.25], 1 - k);
      p.lc = p.rc = 1;
    },
    // both hands up, waving with the sway
    function wave(p, t) {
      groove(p, t, 0.5);
      p.lu = [0.5, 0.82, 0.18]; p.ru = [0.5, 0.82, 0.18];
      p.ll = [0.12 + t.s1 * 0.3, 0.95, 0.2]; p.rl = [0.12 - t.s1 * 0.3, 0.95, 0.2];
      p.lc = p.rc = 0.15; p.nx -= 4;
    },
    // clapping over her head on every beat
    function clap(p, t) {
      groove(p, t, 0.7);
      const k = Math.max(t.snare, t.bnc * 0.35);         // hands meet on 2 and 4
      p.lu = p.ru = [0.32, 0.9, 0.28];
      p.ll = p.rl = L3([0.6, 0.78, 0.15], [-0.5, 0.82, 0.3], k);
      p.lc = p.rc = 0.1; p.nx -= 6;
    },
    // disco: point up to one side, then down across, every two beats
    function point(p, t) {
      groove(p, t, 0.9); p.roll *= 1.3;
      const q = Math.floor(t.ph / 2) % 2 === 0, k = clamp(Math.sin(PI * (t.ph % 2) / 2) * 2, 0, 1);
      p.ru = q ? L3([0.6, 0.2, 0.75], [0.55, 0.8, 0.25], k) : L3([0.55, 0.8, 0.25], [-0.15, -0.65, 0.75], k);
      p.ru = [p.ru[0], p.ru[1], p.ru[2] + t.snare * 0.35];  // jab on 2 and 4
      p.rl = p.ru.slice(); p.rc = 1; p.rp = 1;
      p.lu = [0.6, -0.62, -0.32]; p.ll = [-0.7, -0.2, 0.45]; p.lc = 0.6;
      p.ny = q ? -10 : 8;
    },
    // idol: fists by her chin, head tilting side to side, little hops
    function idol(p, t) {
      groove(p, t, 1); p.crouch *= 1.3; p.nz *= 1.9;
      p.nz += (Math.floor(t.ph) % 2 ? 1 : -1) * t.snare * 10;   // head flick on 2 and 4
      p.lu = p.ru = [0.25, -0.82, 0.5]; p.ll = p.rl = [-0.4, 0.7, 0.6]; p.lc = p.rc = 1;
      p.cx += 3;
    },
  ];
  // kawaii gestures: now and then she holds one for a bar in the middle of a dance (preview: ?sumi-test, __sumi.gesture = 0..3)
  const ONHIP = [[0.6, -0.62, -0.32], [-0.7, -0.2, 0.45]];
  const GESTURES = [
    // peace sign by her eye, with a wink and a head tilt toward it
    function peace(p, t) {
      groove(p, t, 0.3); p.hx *= 0.4; p.roll *= 0.4; p.sz *= 0.4;
      p.ru = [0.55, -0.45, 0.5]; p.rl = [-0.35, 0.9, -0.1]; p.rw = [-80, 0, 0];   // palm toward you
      p.rfx = [0, 0, 0.8, 0.8, 0.25]; p.rfw = 1; p.rsp = 40;
      p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6;
      p.nz = -10; p.ny = -6; p.wink = 1;
    },
    // cat paws: loose fists up by her cheeks, wrists bent down, head tilted
    function paws(p, t) {
      groove(p, t, 0.4);
      p.lu = p.ru = [0.4, -0.4, 0.82]; p.ll = p.rl = [-0.12, 0.97, 0.15];
      p.lw = [80, 0, -60]; p.rw = [80, 0, 60];
      p.lfx = p.rfx = [0.75, 0.75, 0.75, 0.75, 0.6]; p.lfw = p.rfw = 1;
      p.nz = 12;
    },
    // "kira": one open hand framing her eye, palm to you, fingers spread, with a wink; other hand on her hip
    function kira(p, t) {
      groove(p, t, 0.3); p.hx *= 0.4; p.roll *= 0.4; p.sz *= 0.4;
      p.ru = [0.5, -0.1, 0.86]; p.rl = [-0.3, 0.92, 0.1]; p.rw = [-140, 0, -15];
      p.rfx = [0, 0, 0, 0, 0]; p.rfw = 1; p.rsp = 18;
      p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6;
      p.nz = -9; p.ny = -5; p.wink = 1;
    },
    // finger heart: thumb and index crossed, held out toward you, other hand on her hip
    function fingerheart(p, t) {
      groove(p, t, 0.3); p.hx *= 0.4; p.roll *= 0.4; p.sz *= 0.4;
      p.ru = [0.45, -0.15, 0.88]; p.rl = [0.1, 0.75, 0.65]; p.rw = [-80, 0, 0];
      p.rfx = [0.45, 1, 1, 1, 0.35]; p.rfw = 1;
      p.lu = ONHIP[0]; p.ll = ONHIP[1]; p.lc = 0.6;
      p.nz = -8; p.wink = 1;
    },
  ];
  // standing about, waiting for music: breathing, weight shifting, hands loosely together in front
  function idle(p, t) {
    const c = t.clock;
    p.hx = Math.sin(c * 0.45) * 0.018; p.roll = Math.sin(c * 0.45) * 3; p.sz = -p.roll * 0.8;
    p.cx = Math.sin(c * 1.7) * 1.2; p.nz = Math.sin(c * 0.3 + 1) * 5; p.nx = 2;
    p.lu = p.ru = [0.22, -0.9, 0.36]; p.ll = p.rl = [-0.55, -0.45, 0.7]; p.lc = p.rc = 0.4;
  }
  // the base position she settles into when the page holds still: standing easy, facing you, head level
  const REST_T = { clock: 0 };
  function standEasy(p) { idle(p, REST_T); p.nz = 0; }
  function held(p, t) {
    const c = t.clock;
    // arms flapping out at her sides (never overhead: the big cardigan sleeves balloon up there)
    const a = Math.sin(c * 13), b = Math.sin(c * 12 + 1.3);
    p.crouch = 0; p.lu = [0.42, -0.86 + a * 0.06, 0.28]; p.ru = [0.42, -0.86 + b * 0.06, 0.28];
    p.ll = [0.3, -0.35 + a * 0.45, 0.85]; p.rl = [0.3, -0.35 + b * 0.45, 0.85];
    p.lc = p.rc = 0.25; p.nx = -6;
  }

  /* ---------- applying a pose to the bones ---------- */
  const e3 = new THREE.Euler(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
  const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), qInv = new THREE.Quaternion(), mInv = new THREE.Matrix4();
  const DOWN_FWD_L = new THREE.Vector3(0.12, 0, 1).normalize(), DOWN_FWD_R = new THREE.Vector3(-0.12, 0, 1).normalize();
  const rot = (n, x, y, z) => { if (n) n.quaternion.setFromEuler(e3.set(x * D, y * D, z * D)); };
  const mpos = (n, out) => n.getWorldPosition(out).applyMatrix4(mInv);
  const mquat = (n, out) => n.getWorldQuaternion(out).premultiply(qInv);
  function aim(n, restDir, dirModel) {                  // point a bone along a model-space direction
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
    mquat(loN, q2).invert(); footN.quaternion.copy(q2);  // keep the foot flat
  }
  const qs = new THREE.Quaternion(), mBasis = new THREE.Matrix4(), X1 = new THREE.Vector3(1, 0, 0), XN = new THREE.Vector3(-1, 0, 0);
  const v5 = new THREE.Vector3(), v6 = new THREE.Vector3(), v7 = new THREE.Vector3(), MAXUP = 0.2;
  const qSw = new THREE.Quaternion(), qTw = new THREE.Quaternion(), MAXTWIST = 45 * D;    // upper arm: at most ~12° above level
  function armAim(shN, upN, loN, rUp, rLo, u, l, mirror) {
    const sg = mirror ? -1 : 1;
    v1.set(sg * u[0], u[1], u[2]).normalize();
    // past shoulder height the shoulder itself lifts and the forearm does the reaching; raising the upper arm
    // any higher drags the oversized cardigan up with it and balloons the sleeves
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
    // the elbow only ever bends one way: build the upper arm's frame so the forearm folds toward local +z,
    // the way a T-posed arm's elbow brings the hand forward. (A plain shortest-arc rotation lets the upper arm's
    // twist flip from one frame to the next, and lets the elbow bend backwards.)
    const bend = v3.copy(f).addScaledVector(d, -f.dot(d));
    const dflt = v4.set(0, 0, 1).addScaledVector(d, -d.z);       // straight arm: elbow crease faces forward
    if (dflt.lengthSq() < 1e-4) dflt.set(0, -1, 0).addScaledVector(d, d.y);
    bend.addScaledVector(dflt.normalize(), 0.35).normalize();   // a steady crease while the arm passes through straight
    const xAxis = sg > 0 ? d : v5.copy(d).negate();              // the right arm's rest direction is -x
    const yAxis = v6.crossVectors(bend, xAxis).normalize();
    mBasis.makeBasis(xAxis, yAxis, v7.crossVectors(xAxis, yAxis));
    upN.quaternion.setFromRotationMatrix(mBasis).multiply(q2.setFromUnitVectors(rUp, sg > 0 ? X1 : XN));
    // but don't twist the upper arm too far from a plain swing: past ~45° the shoulder pokes through the cardigan
    qSw.setFromUnitVectors(rUp, d);
    qTw.copy(qSw).invert().multiply(upN.quaternion);              // a pure twist about the arm's own axis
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
  function apply(p, t) {
    bone.hips.position.set(restHips.x + p.hx, restHips.y - p.crouch, restHips.z + p.hz);
    rot(bone.hips, 0, p.yaw, p.roll);
    rot(bone.spine, p.cx * 0.4, p.sy - p.yaw * 0.5, p.sz * 0.6);
    rot(bone.chest, p.cx * 0.6, -p.yaw * 0.3, p.sz * 0.4 + p.cz);
    rot(bone.neck, p.nx * 0.4, p.ny * 0.4, p.nz * 0.4);
    rot(bone.head, p.nx * 0.6 + lookY * 10, p.ny * 0.6 + lookX * 20, p.nz * 0.6);
    armAim(bone.leftShoulder, bone.leftUpperArm, bone.leftLowerArm, rest.lua, rest.lla, p.lu, p.ll, false);
    armAim(bone.rightShoulder, bone.rightUpperArm, bone.rightLowerArm, rest.rua, rest.rla, p.ru, p.rl, true);
    rot(bone.leftHand, p.lw[0], p.lw[1], p.lw[2]); rot(bone.rightHand, p.rw[0], p.rw[1], p.rw[2]);
    hand('L', p.lc, p.lp, p.lfx, p.lfw, p.lsp); hand('R', p.rc, p.rp, p.rfx, p.rfw, p.rsp);
    if (carried) {                                    // carried: legs kicking in the air
      const c = t.clock;
      rot(bone.leftUpperLeg, -15 + Math.sin(c * 9) * 28, 0, 4); rot(bone.leftLowerLeg, 35 + Math.sin(c * 9 + 1.2) * 25, 0, 0);
      rot(bone.rightUpperLeg, -15 + Math.sin(c * 9 + PI) * 28, 0, -4); rot(bone.rightLowerLeg, 35 + Math.sin(c * 9 + PI + 1.2) * 25, 0, 0);
      rot(bone.leftFoot, 20, 0, 0); rot(bone.rightFoot, 20, 0, 0);
      return;
    }
    vrm.scene.updateMatrixWorld(true);
    mInv.copy(vrm.scene.matrixWorld).invert(); vrm.scene.getWorldQuaternion(qInv).invert();
    fl.set(footL0.x + p.fl[0], footL0.y + p.fl[1], footL0.z + p.fl[2]);
    fr.set(footR0.x - p.fr[0], footR0.y + p.fr[1], footR0.z + p.fr[2]);
    legIK(bone.leftUpperLeg, bone.leftLowerLeg, bone.leftFoot, rest.lul, rest.lll, fl, DOWN_FWD_L);
    legIK(bone.rightUpperLeg, bone.rightLowerLeg, bone.rightFoot, rest.rul, rest.rll, fr, DOWN_FWD_R);
  }
  /* ---------- the face ---------- */
  const has = n => !!(EM && EM.getExpression(n));
  const setE = (n, v) => { if (has(n)) EM.setValue(n, clamp(v, 0, 1)); };
  let joyS = 0, blinkAt = 2, blinkT = 0, smile = 0, mouth = 0, surprise = 0;
  function face(dt, on, level) {
    if (!resting) blinkAt -= dt; else blinkAt = Math.max(blinkAt, 0.5);   // settling still: no blink caught half-shut
    if (blinkAt < 0) { blinkT = 0.16; blinkAt = 1.8 + Math.random() * 3.5; }
    blinkT = Math.max(0, blinkT - dt);
    joy = Math.max(0, joy - dt * 1.4);
    smile = lerp(smile, on ? 0.55 : 0.3, 1 - Math.exp(-dt / 0.5));
    surprise = lerp(surprise, carried ? 1 : 0, 1 - Math.exp(-dt / 0.12));
    mouth = lerp(mouth, on && !carried ? level * 0.45 : 0, 1 - Math.exp(-dt / 0.08));
    joyS = lerp(joyS, Math.max(joy, spinning() ? 1 : 0, pose.beam), 1 - Math.exp(-dt / 0.1));
    const j = joyS * (1 - surprise), w = clamp(pose.wink, 0, 1) * (1 - j);
    setE('happy', j);
    setE('relaxed', smile * (1 - j) * (1 - surprise));
    setE('surprised', surprise * 0.85);
    setE('aa', mouth * (1 - j));
    setE('blinkLeft', w);
    setE('blink', j > 0.3 || surprise > 0.3 || w > 0.3 ? 0 : Math.sin(clamp(blinkT / 0.16, 0, 1) * PI));
  }

  /* ---------- crayons on or off: she's in colour only when the page is ---------- */
  let gray = -1;
  function tint() {
    const g = +(1 - C.color).toFixed(2);
    if (g !== gray) { gray = g; canvas.style.filter = g ? 'grayscale(' + g + ') contrast(' + (1 + g * 0.12).toFixed(2) + ')' : ''; }
  }

  /* ---------- the loop ---------- */
  let cur = 0, prev = 0, blend = 1, chapter = -1, amp = 0.3, clock = 0, last = 0, acc = 0;
  let resting = false, restFor = 0;                // holding still: how long she's been settling into her base pose
  let pose = P();
  let gBar = -1, gEnd = 0, gCur = -1, gW = 0;      // the gesture being held, until which beat, and how far it's blended in
  const dbg = { move: -1, play: false, gesture: -1 };
  if (/[?&]sumi-test\b/.test(location.search)) window.__sumi = dbg;
  dbg.vrm = vrm;
  dbg.info = () => ({ grid: !!C.bpm, bpm: Math.round(C.bpm), ph: +ph.toFixed(2), kick: +t.kick.toFixed(2), snare: +t.snare.toFixed(2), move: cur });
  const t = { ph: 0, amp: 0, s1: 0, bnc: 0, clock: 0, kick: 0, snare: 0 };
  function update(dt) {
    carried = isCarried();
    resting = !!C.still && !carried && !spinning();
    const on = (C.playing || dbg.play) && !reduced && !C.still;
    clock += dt; t.clock = clock;
    const mapped = on ? C.beatAt(C.time + LEAD + SMOOTH) : null;
    if (mapped !== null) ph = mapped;
    else ph += on ? dt / period : dt / 1.6;
    // she dances to the pulse, not to individual hits: a pop on every beat and a bigger one on 2 and 4,
    // evenly spaced whatever the drums are doing (a build-up of rolling kicks doesn't make her twitch)
    // all rounded curves (no spikes), so her body never jerks and her hair doesn't whip
    const beat = 0.5 + 0.5 * Math.cos(2 * PI * ph), back = 0.5 - 0.5 * Math.cos(PI * ph);
    t.kick = on ? beat * beat * beat * 0.6 : 0;
    t.snare = on ? back * back * back * back * 0.6 : 0;
    t.ph = ph; t.s1 = Math.sin(PI * ph); t.bnc = Math.pow(beat, 1.5);
    amp = lerp(amp, on ? 0.65 + C.level * 0.6 + C.bass * 0.25 : 0, 1 - Math.exp(-dt / 0.5));
    t.amp = amp;

    // a new move every eight beats
    const ch = Math.floor(ph / 8);
    if (on && ch !== chapter) {
      chapter = ch; prev = cur; blend = 0;
      // hands on hips is her signature: it comes back every other move or so (more on quieter songs)
      let n;
      if (cur !== 0 && Math.random() < (C.energy < 0.12 ? 0.65 : 0.45)) n = 0;
      else do { n = 1 + Math.floor(Math.random() * (MOVES.length - 1)); } while (n === cur);
      cur = n;
    }
    if (dbg.move >= 0) cur = prev = dbg.move;
    // a gesture: on a bar line (never the first bar of a move), now and then, held for one bar
    const bar = Math.floor(ph / 4);
    if (on && bar !== gBar) {
      gBar = bar;
      if (gEnd <= ph && bar % 2 === 1 && Math.random() < 0.3) {
        let n; do { n = Math.floor(Math.random() * GESTURES.length); } while (n === gCur && GESTURES.length > 1);
        gCur = n; gEnd = bar * 4 + 4;
      }
    }
    if (!on || carried) gEnd = 0;
    // (before a song's first beat the phase is negative: that mustn't count as inside a gesture nobody picked)
    gW = lerp(gW, gCur >= 0 && gEnd > 0 && ph < gEnd - 0.4 ? 1 : 0, 1 - Math.exp(-dt / 0.15));
    blend = Math.min(1, blend + dt / 1.1);
    let target = P();
    if (dbg.gesture >= 0) { GESTURES[dbg.gesture](target, t); if (dbg.tweak) Object.assign(target, dbg.tweak); }
    else if (carried || dbg.held) held(target, t);
    else if (resting) standEasy(target);
    else if (on || amp > 0.02) {
      MOVES[cur](target, t);
      if (blend < 1) { const a = P(); MOVES[prev](a, t); target = mix(a, target, blend * blend * (3 - 2 * blend)); }
      if (!on) { const i = P(); idle(i, t); target = mix(i, target, clamp(amp / 0.65, 0, 1)); }
    } else idle(target, t);
    if (gW > 0.005 && gCur >= 0 && dbg.gesture < 0 && !carried) { const g = P(); GESTURES[gCur](g, t); target = mix(target, g, gW * gW * (3 - 2 * gW)); }
    pose = mix(pose, target, 1 - Math.exp(-dt / (carried ? 0.08 : SMOOTH)));

    // where she's looking: at your cursor
    let lx = 0, ly = 0;
    if (ptr && !resting) {
      const r = wrap.getBoundingClientRect();
      lx = clamp((ptr[0] - (r.left + r.width / 2)) / 500, -1, 1); ly = clamp((ptr[1] - (r.top + r.height * 0.2)) / 500, -1, 1);
    }
    lookX = lerp(lookX, lx, 1 - Math.exp(-dt / 0.3)); lookY = lerp(lookY, ly, 1 - Math.exp(-dt / 0.3));
    look.position.set(lookX * 2.2, headY - lookY * 1.6, camera.position.z);

    // the whole of her: swinging from your hand, squashing as she lands, spinning when tapped
    dangleV += ((clamp(-vx * 0.0009, -0.5, 0.5) * (carried ? 1 : 0)) - dangle) * 60 * dt - dangleV * 6 * dt;
    dangle += dangleV * dt;
    squash = Math.max(0, squash - dt * 3);
    // the spin eases in, and brakes evenly so she stops facing you exactly on a whole turn
    // (no step here may jump: speed, height and squash all arrive at rest continuously)
    if (spinning()) {
      // mid-click (not yet carried) she keeps her speed: the turn that click adds is already on its way
      const pending = drag && !carried ? TURN : 0;
      const end = spinTo + pending, rem = Math.max(0, end - spinA);
      const want = Math.min(Math.sqrt(2 * SPIN_DECEL * rem), SPIN_MAX);
      if (spinV < want) {                              // speeding up: ease into it
        spinV += (want - spinV) * (1 - Math.exp(-dt / 0.12));
        spinA = Math.min(spinA + spinV * dt, end);
      } else {                                         // braking: exactly constant deceleration, so speed reaches 0 right at the end
        const r = Math.max(0, Math.sqrt(rem) - Math.sqrt(SPIN_DECEL / 2) * dt);
        spinA = end - r * r; spinV = Math.sqrt(2 * SPIN_DECEL) * r;
      }
      if (!pending && spinA > spinTo) spinTo = Math.ceil(spinA / TURN - 1e-6) * TURN;   // a press became a pick-up mid-spin
      if (spinTo - spinA <= 1e-4 && !pending) { spinA = spinTo = spinV = 0; squash = 1; squashAmp = 0.05; }   // landed (a whole turn: same angle as 0)
    }
    hop += (clamp(spinV / 14, 0, 1) - hop) * (1 - Math.exp(-dt / 0.12));
    heldY += ((carried ? 0.06 : 0) - heldY) * (1 - Math.exp(-dt / 0.06));
    const sq = Math.sin(squash * PI) * squashAmp;      // starts and ends at 0: never pops
    pivot.rotation.z = dangle;
    outer.rotation.y = spinA;
    outer.position.y = Math.sin(hop * PI * 0.5) * 0.16 + heldY;
    outer.scale.set(1 + sq * 0.5, 1 - sq, 1 + sq * 0.5);
    outer.updateMatrixWorld(true);

    apply(pose, t);
    face(dt, on, C.level);
    vrm.update(dt);
    tint();
  }
  // draw her once as she is (after her drawing surface comes back, even if the page is holding still)
  function repaint() { size(); renderer.render(scene, camera); }
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden) { last = 0; return; }
    if (lostAt) {
      if (now - lostAt < 3000) return;
      try { surface(); repaint(); } catch (e) { lostAt = now; }
      return;
    }
    let dt = last ? (now - last) / 1000 : 0.016; last = now;
    dt = clamp(dt, 0.001, 0.1);
    // the page holding still: she eases back to her base pose (hair and all settle too), then drawing stops
    // altogether until the motion's back on or someone picks her up
    restFor = C.still && !drag && !spinning() ? restFor + dt : 0;
    if (restFor > 2.5) { last = 0; return; }
    // full speed while she dances or is held; half speed standing about; a few frames a second with reduced motion
    const fps = (reduced && !drag && !spinning()) ? 12 : (C.playing || drag || spinning() || squash > 0) ? 60 : 30;
    acc += dt;
    if (acc < 1 / fps - 0.004) return;
    const step = Math.min(acc, 0.05); acc = 0;
    update(step);
    renderer.render(scene, camera);
  }
  /* ---------- her closet: change outfits at any time ---------- */
  let changing = null;
  const tags = [...closet.querySelectorAll('.sumi-tag')];
  const markTags = () => tags.forEach(b => {
    const on = b.dataset.outfit === outfit;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.classList.toggle('is-loading', b.dataset.outfit === changing);
  });
  async function wear(name) {
    if (!OUTFITS[name] || name === outfit || changing) return;
    changing = name; markTags();
    let next = null;
    try { next = await loadOutfit(name); } catch (e) {}
    changing = null;
    if (!next) { markTags(); C.toast && C.toast("that outfit didn't load"); return; }
    // the new clothes go on, and she twirls to show them off
    pivot.remove(vrm.scene); VRMUtils.deepDispose(vrm.scene);
    vrm = next; dbg.vrm = vrm; install(vrm);
    outfit = name; C.store.set(OUTFIT_KEY, name);
    size(); windUp(1); joy = 1;
    markTags();
  }
  closet.addEventListener('click', e => { const b = e.target.closest('.sumi-tag'); if (b) wear(b.dataset.outfit); });
  markTags();

  update(0.016); renderer.render(scene, camera);
  root.classList.add('has-sumi');
  requestAnimationFrame(() => wrap.classList.add('is-ready'));
  requestAnimationFrame(loop);
}
