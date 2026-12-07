/* CRMSN — magnetic.
   One file: the player (tracks.json, collections, search, shuffle, keys, media session), the music's
   shape (viz/<file>.bin and beats/<file>.json, precomputed by discog.py), the drop of ferrofluid
   (WebGL 2, ray-marched: 32 spikes driven by the music and your cursor, plus droplets you splash off it),
   and the magnetic headline (a variable font whose letters get heavier and wider near your cursor). */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const lerp = (a, b, t) => a + (b - a) * t;
  const root = document.documentElement, body = document.body;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  /* ======================================================================
     the music: loudness in 24 bands, tone, level, and the beat
     ====================================================================== */
  const audio = $('audio');
  const playing = () => !audio.paused && !audio.ended;
  const NB = 24;
  const bands = new Float32Array(NB), tgt = new Float32Array(NB);
  const M = { level: 0, bass: 0, bassAvg: 0, flash: 0, beatAge: 99 };
  const beatHooks = [];
  let viz = null, vizCtl = null;
  const vizCache = new Map();
  function parseViz(buf) {
    if (!buf || buf.byteLength < 16) return null;
    const v = new DataView(buf);
    if (v.getUint32(0) !== 0x43524d56) return null;          // 'CRMV'
    const fps = v.getUint8(5), nb = v.getUint8(6), stride = nb + v.getUint8(7), n = v.getUint32(8, true);
    if (!fps || buf.byteLength < 16 + n * stride) return null;
    return { fps, nb, stride, n, f: new Uint8Array(buf, 16, n * stride) };
  }
  function loadViz(file) {
    if (vizCtl) vizCtl.abort();
    viz = vizCache.get(file) || null;
    if (vizCache.has(file)) return;
    vizCtl = new AbortController();
    fetch('viz/' + encodeURIComponent(file) + '.bin', { signal: vizCtl.signal })
      .then(r => r.ok ? r.arrayBuffer() : null)
      .then(b => { const d = parseViz(b); vizCache.set(file, d); if (audio.dataset.file === file) viz = d; })
      .catch(() => {});
  }
  function sampleViz(t) {
    if (!viz) return null;
    const x = t * viz.fps, i0 = clamp(Math.floor(x), 0, viz.n - 1), i1 = Math.min(i0 + 1, viz.n - 1), a = clamp(x - i0, 0, 1);
    const f = viz.f, s = viz.stride, o0 = i0 * s, o1 = i1 * s;
    const at = k => (f[o0 + k] + (f[o1 + k] - f[o0 + k]) * a) / 255;
    for (let i = 0; i < NB; i++) tgt[i] = Math.pow(clamp((at((i * viz.nb / NB) | 0) - .28) / .72, 0, 1), 1.25);
    return Math.pow(clamp((at(viz.nb + 1) - .25) / .75, 0, 1), 1.15);
  }
  let grid = null, gridFile = '', lastBeatIdx = null;
  function loadBeats(file) {
    grid = null; gridFile = file; lastBeatIdx = null;
    fetch('beats/' + encodeURIComponent(file) + '.json')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d && gridFile === file && Array.isArray(d.beats) && d.beats.length > 3) grid = { bar: d.bar | 0, beats: Float64Array.from(d.beats, x => x / 1000) }; })
      .catch(() => {});
  }
  function beatIndex(t) {
    const b = grid.beats; let lo = 0, hi = b.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m + 1; else hi = m; }
    return lo - 1;
  }
  function fireBeat(s) { M.beatAge = 0; M.flash = 1; beatHooks.forEach(f => f(s)); }
  function listen(dt) {
    const on = playing(), lv = on ? sampleViz(audio.currentTime) : null;
    if (lv === null) tgt.fill(0);
    const up = 1 - Math.exp(-dt / .04), down = 1 - Math.exp(-dt / .2);
    for (let i = 0; i < NB; i++) bands[i] += (tgt[i] - bands[i]) * (tgt[i] > bands[i] ? up : down);
    const L = lv || 0;
    M.level += (L - M.level) * (L > M.level ? up : down);
    const b = (tgt[0] + tgt[1] + tgt[2] + tgt[3] + tgt[4]) / 5;
    M.bass += (b - M.bass) * (b > M.bass ? up : down);
    M.bassAvg += (b - M.bassAvg) * (1 - Math.exp(-dt / .45));
    M.beatAge += dt; M.flash *= Math.exp(-dt / .2);
    if (!on) return;
    if (grid) {
      const i = beatIndex(audio.currentTime + .03);
      if (lastBeatIdx === null || Math.abs(i - lastBeatIdx) > 2) lastBeatIdx = i;
      else if (i > lastBeatIdx && i >= 0) { lastBeatIdx = i; fireBeat((((i - grid.bar) % 4 + 4) % 4 === 0 ? 1 : .7) * (.5 + M.bass * .8)); }
    } else if (b > .3 && b - M.bassAvg > .13 && M.beatAge > .3) fireBeat(.6 + b * .5);
  }

  /* ======================================================================
     the pointer: a magnet
     ====================================================================== */
  const ptr = { x: 0, y: 0, on: false, down: false, downAt: 0, dx: 0, dy: 0, moved: 0 };
  addEventListener('pointermove', e => {
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = e.pointerType === 'mouse' || ptr.down;
    if (ptr.down) ptr.moved += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
  }, { passive: true });
  document.addEventListener('pointerleave', () => { ptr.on = false; });
  addEventListener('blur', () => { ptr.on = false; ptr.down = false; });
  const interactive = t => t.closest && t.closest('a, button, input, [role="slider"], .row, .bar');
  addEventListener('pointerdown', e => {
    if (interactive(e.target)) return;
    ptr.down = true; ptr.on = true; ptr.x = e.clientX; ptr.y = e.clientY; ptr.downAt = performance.now(); ptr.moved = 0;
  });
  addEventListener('pointerup', e => {
    if (!ptr.down) return;
    ptr.down = false;
    if (ptr.moved < 12) Drop.splash(e.clientX, e.clientY, performance.now() - ptr.downAt > 350 ? 1.6 : 1);
    if (e.pointerType !== 'mouse') ptr.on = false;
  });
  addEventListener('pointercancel', () => { ptr.down = false; });

  /* ======================================================================
     where the drop sits: each section names a spot (x, y as fractions of the window, and a size);
     scrolling slides it from one to the next
     ====================================================================== */
  const sections = [...document.querySelectorAll('section[data-blob]')];
  const MOBILE = { top: [.5, .5, .78], play: [.5, .3, .62], index: [.84, .84, .3], about: [.8, .16, .32] };
  let tops = [];
  function anchors() {
    const narrow = innerWidth < 860;
    return sections.map(s => narrow && MOBILE[s.id] ? MOBILE[s.id] : s.dataset.blob.split(' ').map(Number));
  }
  let A = anchors();
  function measure() {
    A = anchors();
    tops = sections.map(s => s.getBoundingClientRect().top + scrollY);
    Drop.size(); Mega.measure();
  }
  function spot() {
    const y = scrollY + innerHeight * .5;
    let i = 0; while (i < tops.length - 1 && y >= tops[i + 1]) i++;
    if (i >= tops.length - 1) return A[A.length - 1];
    const span = tops[i + 1] - tops[i], into = clamp((y - tops[i] - span * .35) / (span * .65), 0, 1);
    const e = into * into * (3 - 2 * into);
    return [lerp(A[i][0], A[i + 1][0], e), lerp(A[i][1], A[i + 1][1], e), lerp(A[i][2], A[i + 1][2], e)];
  }

  /* ======================================================================
     the drop (WebGL 2, ray-marched)
     ====================================================================== */
  const Drop = (() => {
    const cv = $('fluid');
    const gl = cv.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    const NS = 44, ND = 8;
    const none = { ok: false, size() {}, frame() {}, splash() {} };
    if (!gl) return none;

    const VS = `#version 300 es
      void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
    const FS = `#version 300 es
      precision highp float;
      uniform vec2 R, C; uniform float U, T, sq, bound, sharp;
      uniform vec4 S[${NS}]; uniform vec4 D[${ND}];
      out vec4 o;
      float smin(float a, float b, float k){ float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
      float body(vec3 p){
        p.y /= 1. - sq; p.xz /= 1. + sq * .5;
        float r = length(p); vec3 n = p / max(r, 1e-4);
        float s = 0.;
        for (int i = 0; i < ${NS}; i++) { float d = max(dot(n, S[i].xyz), 0.); s += S[i].w * (pow(d, sharp) + .28 * pow(d, 14.)); }
        float wob = .03 * sin(n.x * 4. + T * 1.3) * sin(n.y * 3.5 - T * 1.1) * sin(n.z * 4. + T * .9);
        return (r - 1. - s - wob) * .34;
      }
      float map(vec3 p){
        float d = body(p);
        for (int i = 0; i < ${ND}; i++) { if (D[i].w > 0.) d = smin(d, length(p - D[i].xyz) - D[i].w, .32); }
        return d;
      }
      vec3 nrm(vec3 p){
        const vec2 k = vec2(1, -1); const float h = .0025;
        return normalize(k.xyy * map(p + k.xyy * h) + k.yyx * map(p + k.yyx * h) + k.yxy * map(p + k.yxy * h) + k.xxx * map(p + k.xxx * h));
      }
      vec3 env(vec3 r){
        // a white photo studio: bright ceiling, a darker floor, two softboxes
        float y = r.y;
        vec3 e = mix(vec3(.10, .09, .095), vec3(.92), smoothstep(-.35, .55, y));
        e *= .55 + .45 * smoothstep(.0, .12, abs(y - .04));
        e += 2.2 * smoothstep(.88, .965, dot(r, normalize(vec3(-.45, .62, .64))));
        e += 1.1 * smoothstep(.93, .985, dot(r, normalize(vec3(.78, .28, .56))));
        e += .5 * smoothstep(.6, .95, dot(r, normalize(vec3(0., -.2, 1.))));
        return e;
      }
      void main(){
        vec2 fc = vec2(gl_FragCoord.x, R.y - gl_FragCoord.y);
        vec2 q = (fc - C) / U; q.y = -q.y;
        float px = 1. / U;
        float sh = exp(-pow(q.x / 1.15, 2.) - pow((q.y + 1.5) / .13, 2.)) * .2 + exp(-pow(q.x / 2., 2.) - pow((q.y + 1.5) / .35, 2.)) * .06;
        if (length(q) > bound) { o = vec4(0., 0., 0., sh); return; }
        vec3 ro = vec3(q, 3.), rd = vec3(0., 0., -1.);
        float t = 0., md = 1e9, tm = 0.; bool hit = false;
        for (int i = 0; i < 90; i++) {
          float d = map(ro + rd * t);
          if (d < md) { md = d; tm = t; }
          if (d < px * .3) { hit = true; tm = t; break; }
          t += d; if (t > 6.5) break;
        }
        float a = hit ? 1. : clamp(1. - md / (px * .55), 0., 1.);
        if (a <= 0.) { o = vec4(0., 0., 0., sh); return; }
        vec3 p = ro + rd * tm, n = nrm(p), v = -rd, r = reflect(rd, n);
        float fr = pow(1. - max(dot(n, v), 0.), 4.);
        vec3 tint = vec3(.95, .06, .17);
        vec3 col = vec3(.32, .0, .04) * (.35 + .65 * max(n.y * .5 + .5, 0.));
        col += env(r) * mix(tint, vec3(1.), .12 + fr * .75);
        col += pow(max(dot(r, normalize(vec3(-.45, .62, .64))), 0.), 120.) * 2.;
        float cav = clamp((length(p) - .95) * 2.5, 0., 1.);            // spike tips catch more light than the valleys
        col *= .8 + .35 * cav;
        col = col / (1. + col * .18);
        col = pow(col, vec3(.92));
        o = vec4(col * a, a + sh * (1. - a));
      }`;
    function compile(t, src) { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
    let prog;
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { console.warn('[crmsn] ferrofluid shader failed', e); return none; }
    const u = {}; ['R', 'C', 'U', 'T', 'sq', 'bound', 'sharp', 'S', 'D'].forEach(k => { u[k] = gl.getUniformLocation(prog, k); });
    const vao = gl.createVertexArray();
    root.classList.add('gl');

    // 32 spike directions spread evenly over the sphere (a Fibonacci lattice); the drop slowly turns
    const dirs = [];
    for (let i = 0; i < NS; i++) {
      const y = 1 - 2 * (i + .5) / NS, r = Math.sqrt(1 - y * y), a = i * 2.39996323;
      dirs.push([Math.cos(a) * r, y, Math.sin(a) * r]);
    }
    const bandOf = dirs.map((d, i) => Math.min(NB - 1, Math.floor((1 - (d[1] + 1) / 2) * NB)));   // bass at the bottom, treble on top
    const H = new Float32Array(NS), S = new Float32Array(NS * 4), Dd = new Float32Array(ND * 4);
    const drops = [];
    const st = { x: innerWidth / 2, y: innerHeight / 2, vx: 0, vy: 0, U: 100, sq: 0, sqv: 0, rot: 0, scale: 1, res: Math.min(1.5, devicePixelRatio || 1), slow: 0 };
    let W = 1, Hh = 1;
    function size() {
      W = innerWidth; Hh = innerHeight;
      cv.width = Math.round(W * st.res); cv.height = Math.round(Hh * st.res);
    }
    onBeat(s => { st.sqv += 4.2 * s; });

    // where is the magnet, in the drop's own units (y up), and how strong is it there
    function magnet() {
      if (!ptr.on) return null;
      const mx = (ptr.x - st.x) / st.U, my = -(ptr.y - st.y) / st.U, d = Math.hypot(mx, my);
      const len = Math.hypot(mx, my, .7);
      const pull = (ptr.down ? 1.9 : 1) / (1 + Math.pow(Math.max(0, d - .8) / 2.2, 2));
      return { x: mx / len, y: my / len, z: .7 / len, mx, my, d, pull };
    }
    function splash(x, y, s) {
      if (reduced) s *= .5;
      const mx = (x - st.x) / st.U, my = -(y - st.y) / st.U, d = Math.hypot(mx, my) || 1;
      const n = Math.round(3 + 2 * s);
      for (let i = 0; i < n; i++) {
        const a = Math.atan2(my, mx) + (Math.random() - .5) * 1.1, sp = (2.6 + Math.random() * 2.4) * s * clamp(d / 3, .7, 1.6);
        const dir = [Math.cos(a), Math.sin(a)];
        const drop = { x: dir[0] * .85, y: dir[1] * .85, z: (Math.random() - .5) * .4, vx: dir[0] * sp, vy: dir[1] * sp, vz: (Math.random() - .5) * 1.2,
          r: .1 + Math.random() * .14, age: 0 };
        if (drops.length >= ND) drops.shift();
        drops.push(drop);
      }
      st.sqv -= 2 * s;
    }
    let T = 0;
    function frame(dt) {
      T += dt * (reduced ? .4 : 1);
      // follow the section's spot, a little elastic so it slops around like a liquid
      const [fx, fy, fs] = spot();
      const m = magnet();
      st.scale += (fs - st.scale) * (1 - Math.exp(-dt * 4));
      const base = Math.min(W, Hh) * (W < 860 ? .2 : .19);
      st.U = base * st.scale;
      let tx = fx * W, ty = fy * Hh;
      if (m) { const k = clamp(m.pull, 0, 2) * .3 * st.U / Math.max(1, m.d); tx += m.mx * k * .5; ty -= m.my * k * .5; }
      st.vx += ((tx - st.x) * 38 - st.vx * 9) * dt; st.vy += ((ty - st.y) * 38 - st.vy * 9) * dt;
      st.x += st.vx * dt; st.y += st.vy * dt;
      // the beat squashes it; it springs back
      st.sqv += (-st.sq * 160 - st.sqv * 11) * dt; st.sq = clamp(st.sq + st.sqv * dt, -.18, .22);
      st.rot += dt * (.12 + M.level * .5);
      const cr = Math.cos(st.rot), sr = Math.sin(st.rot);
      // the spikes: music from inside, the magnet from outside
      let maxH = 0;
      for (let i = 0; i < NS; i++) {
        const d = dirs[i], x = d[0] * cr - d[2] * sr, z = d[0] * sr + d[2] * cr, y = d[1];
        let h = .015 + bands[bandOf[i]] * .62 + M.flash * .12 * ((i * 7) % 5) / 4;
        if (!playing()) h += .02 * (1 + Math.sin(T * 1.7 + i * 1.3));
        if (m) { const al = Math.max(0, x * m.x + y * m.y + z * m.z); h += m.pull * .78 * Math.pow(al, 2.4); }
        H[i] += (h - H[i]) * (1 - Math.exp(-dt / (h > H[i] ? .05 : .22)));
        S[i * 4] = x; S[i * 4 + 1] = y; S[i * 4 + 2] = z; S[i * 4 + 3] = H[i];
        maxH = Math.max(maxH, H[i]);
      }
      // droplets: flung out, pulled back by the drop and toward the magnet, then they merge home
      let bound = 1.25 + maxH;
      for (let i = drops.length - 1; i >= 0; i--) {
        const p = drops[i]; p.age += dt;
        const dist = Math.hypot(p.x, p.y, p.z) || 1;
        let ax = -p.x * 7, ay = -p.y * 7, az = -p.z * 7;
        if (m && p.age > .25) { const ddx = m.mx - p.x, ddy = m.my - p.y, dd = Math.hypot(ddx, ddy) + .5; ax += ddx / dd * 9 * m.pull; ay += ddy / dd * 9 * m.pull; }
        const damp = Math.exp(-dt * 2.6);
        p.vx = (p.vx + ax * dt) * damp; p.vy = (p.vy + ay * dt) * damp; p.vz = (p.vz + az * dt) * damp;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if ((p.age > .8 && dist < .95) || p.age > 9) { drops.splice(i, 1); continue; }
        bound = Math.max(bound, dist + p.r + .4);
      }
      for (let i = 0; i < ND; i++) {
        const p = drops[i];
        Dd[i * 4] = p ? p.x : 0; Dd[i * 4 + 1] = p ? p.y : 0; Dd[i * 4 + 2] = p ? p.z : 0; Dd[i * 4 + 3] = p ? p.r : 0;
      }
      // keep it smooth: if the frames are slow, draw fewer pixels
      st.slow = lerp(st.slow, dt, .05);
      if (st.slow > .024 && st.res > .55) { st.res = Math.max(.55, st.res - .15); st.slow = .016; size(); }

      const r = st.res;
      gl.viewport(0, 0, cv.width, cv.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniform2f(u.R, cv.width, cv.height); gl.uniform2f(u.C, st.x * r, st.y * r); gl.uniform1f(u.U, st.U * r);
      gl.uniform1f(u.T, T); gl.uniform1f(u.sq, st.sq); gl.uniform1f(u.bound, bound + .3); gl.uniform1f(u.sharp, 150);
      gl.uniform4fv(u.S, S); gl.uniform4fv(u.D, Dd);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return { ok: true, size, frame, splash };
  })();
  function onBeat(f) { beatHooks.push(f); }

  /* ======================================================================
     the magnetic headline: each letter of CRMSN gets heavier and wider as the magnet comes near
     ====================================================================== */
  const Mega = (() => {
    const el = $('mega'), letters = [...el.children];
    const st = letters.map(() => ({ w: 300, x: 90, tx: 0, ty: 0, cx: 0, cy: 0 }));
    let visible = true;
    new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(el);
    function measure() {
      letters.forEach((l, i) => { l.style.transform = 'none'; const r = l.getBoundingClientRect(); st[i].cx = r.left + r.width / 2; st[i].cy = r.top + r.height / 2 + scrollY; l.style.transform = ''; });
    }
    let T = 0;
    function frame(dt) {
      T += dt;
      if (!visible) return;
      letters.forEach((l, i) => {
        const s = st[i], cy = s.cy - scrollY;
        let f;
        if (ptr.on) { const d = Math.hypot(ptr.x - s.cx, ptr.y - cy); f = Math.exp(-Math.pow(d / (innerWidth * .2), 2)) * (ptr.down ? 1.15 : 1); }
        else f = reduced ? .3 : .3 + .25 * Math.sin(T * 1.1 - i * .8);
        const music = M.level * .5 + M.flash * .25 * (i % 2 ? 1 : .6);
        const w = clamp(150 + 750 * f + 400 * music, 100, 900), x = clamp(60 + 80 * f + 30 * music, 50, 150);
        const k = 1 - Math.exp(-dt * 9);
        s.w += (w - s.w) * k; s.x += (x - s.x) * k;
        const tx = ptr.on ? (ptr.x - s.cx) * f * .07 : 0, ty = ptr.on ? (ptr.y - cy) * f * .07 : 0;
        s.tx += (tx - s.tx) * k; s.ty += (ty - s.ty) * k;
        l.style.setProperty('--w', s.w.toFixed(0)); l.style.setProperty('--x', s.x.toFixed(1));
        l.style.setProperty('--tx', s.tx.toFixed(1) + 'px'); l.style.setProperty('--ty', s.ty.toFixed(1) + 'px');
      });
    }
    return { measure, frame };
  })();

  /* ======================================================================
     the player
     ====================================================================== */
  let tracks = [], cols = [], current = -1, shuffle = false, wantPlay = false, tab = -1, query = '', errors = 0, started = false;
  const colOf = new Map(), history = [], played = new Set();
  const VIS = ['public', 'private'];
  function visibility(t) {
    const folder = (t.source || '').split('/').slice(0, -1).join('/').toLowerCase();
    return /bandcamp/.test(folder) ? 'bandcamp' : /private/.test(folder) ? 'private' : /public/.test(folder) ? 'public' : (t.sharing || 'public');
  }
  function group() {
    const map = new Map(), artists = [];
    tracks.forEach((t, i) => {
      const vis = visibility(t), album = vis === 'bandcamp' ? (t.album || 'Bandcamp') : '', key = t.artist + '|' + vis + '|' + album;
      if (!artists.includes(t.artist)) artists.push(t.artist);
      if (!map.has(key)) map.set(key, { artist: t.artist || '', vis, album, items: [] });
      map.get(key).items.push(i);
    });
    cols = [...map.values()].sort((a, b) => (!!a.album - !!b.album) || artists.indexOf(a.artist) - artists.indexOf(b.artist) || VIS.indexOf(a.vis) - VIS.indexOf(b.vis));
    cols.forEach((c, k) => {
      if (c.album) c.items.sort((x, y) => (tracks[x].track || 0) - (tracks[y].track || 0));
      c.items.forEach(i => colOf.set(i, k));
      c.name = c.album || (c.vis === 'private' ? c.artist + ' (private)' : c.artist) || 'Songs';
    });
  }

  const rowsEl = $('rows'), tabsEl = $('tabs');
  function renderTabs() {
    tabsEl.innerHTML = '';
    [{ name: 'All', n: tracks.length }, ...cols.map(c => ({ name: c.name, n: c.items.length }))].forEach((c, k) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'tab'; b.setAttribute('role', 'tab'); b.dataset.k = k - 1;
      b.textContent = c.name; const sm = document.createElement('small'); sm.textContent = c.n; b.appendChild(sm);
      b.addEventListener('click', () => { tab = k - 1; renderRows(); });
      tabsEl.appendChild(b);
    });
  }
  function renderRows() {
    [...tabsEl.children].forEach(b => b.setAttribute('aria-selected', +b.dataset.k === tab ? 'true' : 'false'));
    const list = (tab < 0 ? cols : [cols[tab]]).flatMap(c => c.items);
    const q = query.trim().toLowerCase();
    const shown = q ? list.filter(i => (tracks[i].title + ' ' + (tracks[i].source || '') + ' ' + cols[colOf.get(i)].name).toLowerCase().includes(q)) : list;
    rowsEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    shown.forEach((i, n) => {
      const t = tracks[i], li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.className = 'row'; b.dataset.i = i;
      b.innerHTML = '<span class="row-n"></span><span class="row-t"></span><span class="row-c"></span><span class="row-len"></span>';
      b.children[0].textContent = String(n + 1).padStart(2, '0');
      b.children[1].textContent = t.title;
      b.children[2].textContent = cols[colOf.get(i)].name;
      b.children[3].textContent = fmt(t.duration);
      li.appendChild(b); frag.appendChild(li);
    });
    rowsEl.appendChild(frag);
    $('none').hidden = shown.length > 0;
    mark();
    requestAnimationFrame(measure);
  }
  rowsEl.addEventListener('click', e => {
    const b = e.target.closest('.row'); if (!b) return;
    const i = +b.dataset.i;
    if (i === current) toggle(); else load(i, true);
    const r = b.getBoundingClientRect();
    Drop.splash(e.clientX || r.left + 60, e.clientY || r.top + r.height / 2, .8);
  });
  $('search').addEventListener('input', e => { query = e.target.value; renderRows(); });

  function mark() {
    body.classList.toggle('playing', playing());
    const lbl = playing() ? 'Pause' : 'Play';
    $('playBtn').setAttribute('aria-label', lbl); $('barPlay').setAttribute('aria-label', lbl);
    rowsEl.querySelectorAll('.row').forEach(r => { const on = +r.dataset.i === current; r.classList.toggle('on', on); on ? r.setAttribute('aria-current', 'true') : r.removeAttribute('aria-current'); });
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing() ? 'playing' : 'paused';
  }
  const npTitle = $('npTitle');
  function setTitle(text) {
    npTitle.textContent = '';
    if (reduced) { npTitle.textContent = text; return; }
    [...text].forEach((ch, k) => {
      const s = document.createElement('span'); s.className = 'ch'; s.textContent = ch;
      s.style.animationDelay = Math.min(k * 22, 600) + 'ms';
      npTitle.appendChild(s);
    });
    npTitle.setAttribute('aria-label', text);
  }
  function load(i, autoplay, back, at) {
    if (!tracks.length) return;
    if (current >= 0 && !back && i !== current) { history.push(current); if (history.length > 200) history.shift(); }
    current = (i + tracks.length) % tracks.length; played.add(current);
    const t = tracks[current], c = cols[colOf.get(current)];
    audio.src = t.url; audio.dataset.file = t.file;
    if (at) audio.addEventListener('loadedmetadata', () => { if (audio.dataset.file === t.file) audio.currentTime = Math.min(at, Math.max(0, (audio.duration || at + 1) - 1)); }, { once: true });
    setTitle(t.title);
    $('npCollection').textContent = c.name;
    $('npArtist').textContent = t.artist || '—';
    $('npPos').textContent = (c.items.indexOf(current) + 1) + ' of ' + c.items.length;
    $('npFile').textContent = (t.source || t.file).split('/').pop();
    $('barTitle').textContent = t.title;
    $('tCur').textContent = '0:00'; $('tDur').textContent = fmt(t.duration);
    $('scrub').setAttribute('aria-valuemax', String(Math.round(t.duration || 0)));
    document.title = t.title + ' — CRMSN';
    store.set('crmsn-magnet-last', t.file);
    loadViz(t.file); loadBeats(t.file);
    if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || 'CRMSN', album: c.name }); } catch (e) {} }
    if (autoplay) { started = true; audio.play().catch(() => {}); }
    mark();
  }
  function toggle() {
    if (!tracks.length) { wantPlay = true; return; }
    if (current < 0) return load(0, true);
    started = true;
    playing() ? audio.pause() : audio.play().catch(() => {});
  }
  function step(dir) {
    if (!tracks.length) return;
    if (shuffle) {
      if (dir < 0 && history.length) return load(history.pop(), true, true);
      let open = tracks.map((_, i) => i).filter(i => i !== current && !played.has(i));
      if (!open.length) { played.clear(); open = tracks.map((_, i) => i).filter(i => i !== current); }
      return load(open[Math.floor(Math.random() * open.length)], true);
    }
    const order = cols.flatMap(c => c.items), pos = order.indexOf(current);
    load(order[(pos + dir + order.length) % order.length], true);
  }
  function setShuffle(on) {
    shuffle = on; played.clear(); history.length = 0; if (current >= 0) played.add(current);
    $('shuffleBtn').setAttribute('aria-pressed', on ? 'true' : 'false'); store.set('crmsn-magnet-shuffle', on ? '1' : '0');
  }
  $('playBtn').addEventListener('click', toggle);
  $('barPlay').addEventListener('click', toggle);
  $('prevBtn').addEventListener('click', () => step(-1));
  $('nextBtn').addEventListener('click', () => step(1));
  $('shuffleBtn').addEventListener('click', () => setShuffle(!shuffle));
  const muteBtn = $('muteBtn');
  muteBtn.addEventListener('click', () => { audio.muted = !audio.muted; });
  audio.addEventListener('volumechange', () => { muteBtn.setAttribute('aria-pressed', audio.muted ? 'true' : 'false'); });
  $('startBtn').addEventListener('click', () => {
    if (!tracks.length) wantPlay = true; else if (current < 0) load(0, true); else if (!playing()) toggle();
    started = true;
    $('play').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  });
  ['play', 'pause', 'ended'].forEach(ev => audio.addEventListener(ev, mark));
  audio.addEventListener('playing', () => { errors = 0; });
  audio.addEventListener('ended', () => step(1));
  audio.addEventListener('error', () => {
    if (!audio.src || current < 0) return;
    $('npFile').textContent = 'couldn\'t load this one' + (started && errors < 4 ? ', skipping…' : '');
    if (started && errors++ < 4) setTimeout(() => step(1), 1400);
  });
  addEventListener('pagehide', () => { if (current >= 0) store.set('crmsn-magnet-at', String(Math.floor(audio.currentTime || 0))); });

  // the scrubber: a drop of the same liquid that stretches when you drag it
  const scrub = $('scrub'), sDrop = $('scrubDrop'), sFill = $('scrubFill'), ghost = $('scrubGhost');
  let dragging = false, dropX = 0, dropV = 0;
  const dur = () => audio.duration || (current >= 0 ? tracks[current].duration : 0) || 0;
  const frac = e => { const r = scrub.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
  scrub.addEventListener('pointermove', e => {
    const f = frac(e); ghost.style.left = (f * 100) + '%'; ghost.textContent = fmt(f * dur());
    if (dragging && dur()) audio.currentTime = f * dur();
  });
  scrub.addEventListener('pointerdown', e => { if (!dur()) return; dragging = true; scrub.classList.add('drag'); scrub.setPointerCapture(e.pointerId); audio.currentTime = frac(e) * dur(); });
  const endDrag = () => { dragging = false; scrub.classList.remove('drag'); };
  scrub.addEventListener('pointerup', endDrag); scrub.addEventListener('pointercancel', endDrag);

  // keys: space always plays / pauses, left / right seek five seconds, 0–9 jump to that tenth of the song
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); toggle(); return; }
    if (current < 0) return;
    const D = dur();
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); audio.currentTime = clamp(audio.currentTime + (e.key === 'ArrowRight' ? 5 : -5), 0, Math.max(0, D - .1)); }
    else if (/^[0-9]$/.test(e.key) && D) audio.currentTime = D * (+e.key) / 10;
  });
  if ('mediaSession' in navigator) {
    const set = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch (e) {} };
    set('play', () => audio.play().catch(() => {})); set('pause', () => audio.pause());
    set('previoustrack', () => step(-1)); set('nexttrack', () => step(1));
    set('seekto', d => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
  }

  // which section the top bar should point at
  const navLinks = [...document.querySelectorAll('.bar-nav a')];
  function navOn() {
    const y = scrollY + innerHeight * .4;
    let k = 0; tops.forEach((t, i) => { if (y >= t) k = i; });
    navLinks.forEach((a, i) => a.classList.toggle('on', i === k));
  }
  addEventListener('scroll', navOn, { passive: true });

  /* ---------- tracks.json ---------- */
  fetch('tracks.json', { cache: 'no-cache' })
    .then(r => r.json())
    .then(d => {
      tracks = (d.tracks || []).filter(t => t.url && t.title && !t.duplicate_of);
      if (!tracks.length) throw new Error('empty');
      group(); renderTabs(); renderRows();
      $('sSongs').textContent = tracks.length; $('sCols').textContent = cols.length;
      $('sHours').textContent = (tracks.reduce((s, t) => s + (t.duration || 0), 0) / 3600).toFixed(1);
      Object.entries(d.sources || {}).forEach(([name, url]) => {
        const li = document.createElement('li'), a = document.createElement('a');
        a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = name + ' on SoundCloud';
        li.appendChild(a); $('links').appendChild(li);
      });
      setShuffle(store.get('crmsn-magnet-shuffle') === '1');
      const lastIdx = tracks.findIndex(t => t.file === store.get('crmsn-magnet-last'));
      load(lastIdx >= 0 ? lastIdx : cols[0].items[0], wantPlay, false, lastIdx >= 0 && !wantPlay ? +(store.get('crmsn-magnet-at') || 0) : 0);
    })
    .catch(() => { $('none').hidden = false; $('none').textContent = 'The songs didn\'t load. Try a refresh.'; setTitle('Nothing loaded'); });

  /* ======================================================================
     the loop
     ====================================================================== */
  let last = performance.now(), raf = 0, cssL = -1, cssB = -1, lastSec = -1;
  function frame(now) {
    raf = 0;
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    listen(dt);
    Drop.frame(dt);
    Mega.frame(dt);
    const lv = Math.round(M.level * 40) / 40, bt = Math.round(M.flash * 20) / 20;
    if (lv !== cssL) { cssL = lv; root.style.setProperty('--lvl', lv); }
    if (bt !== cssB) { cssB = bt; root.style.setProperty('--beat', bt); }
    if (current >= 0) {
      const D = dur(), f = D ? clamp(audio.currentTime / D, 0, 1) : 0;
      const target = f * 100;
      const v = target - dropX; dropV = lerp(dropV, v, .3); dropX = target;
      const stretch = clamp(Math.abs(dropV) * .25, 0, .9);
      sDrop.style.left = target + '%'; sFill.style.width = target + '%';
      sDrop.style.transform = `scale(${(1 + M.flash * .35) * (1 + stretch)}, ${(1 + M.flash * .35) / (1 + stretch * .6)})`;
      const sec = Math.floor(audio.currentTime || 0);
      if (sec !== lastSec) {
        lastSec = sec;
        $('tCur').textContent = fmt(sec); $('barTime').textContent = fmt(sec);
        scrub.setAttribute('aria-valuenow', String(sec)); scrub.setAttribute('aria-valuetext', fmt(sec));
      }
    }
    if (!document.hidden) raf = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  let rT = 0;
  const remeasure = () => { clearTimeout(rT); rT = setTimeout(() => { measure(); navOn(); }, 100); };
  addEventListener('resize', remeasure);
  if ('ResizeObserver' in window) new ResizeObserver(remeasure).observe(document.querySelector('main'));
  measure(); navOn();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(remeasure);
  raf = requestAnimationFrame(frame);
})();
