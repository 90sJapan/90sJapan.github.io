/* CRMSN — the descent.
   One file: the player (tracks.json, shoals, shuffle, keys, media session), the music's shape
   (viz/<file>.bin and beats/<file>.json, both precomputed by discog.py), the water (WebGL: light,
   caustics, the refracted wordmark, marine snow, the vent), the medusa who pulses on the beat, the
   seek chain, and the sparks / bubbles layer. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const lerp = (a, b, t) => a + (b - a) * t;
  const root = document.documentElement, body = document.body;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  /* ======================================================================
     what the music is doing right now
     ====================================================================== */
  const audio = $('audio');
  const playing = () => !audio.paused && !audio.ended;
  const NB = 24;
  const bands = new Float32Array(NB), tgt = new Float32Array(NB);
  const M = { level: 0, bass: 0, bassAvg: 0, energy: 0, tone: .35, flash: 0, beatAge: 99, beatStrength: 0, beatCount: 0 };
  const beatHooks = [];
  const onBeat = f => beatHooks.push(f);

  // viz/<file>.bin: 'CRMV', version, fps, bands, extras (tone, level), frame count, then uint8 frames
  let viz = null, vizCtl = null;
  const vizCache = new Map();
  function parseViz(buf) {
    if (!buf || buf.byteLength < 16) return null;
    const v = new DataView(buf);
    if (v.getUint32(0) !== 0x43524d56) return null;
    const fps = v.getUint8(5), nb = v.getUint8(6), stride = nb + v.getUint8(7), n = v.getUint32(8, true);
    if (!fps || buf.byteLength < 16 + n * stride) return null;
    return { fps, nb, stride, n, f: new Uint8Array(buf, 16, n * stride) };
  }
  function loadViz(file) {
    if (vizCtl) vizCtl.abort();
    viz = null;
    if (vizCache.has(file)) { viz = vizCache.get(file); Chain.build(); return; }
    Chain.build();
    vizCtl = new AbortController();
    fetch('viz/' + encodeURIComponent(file) + '.bin', { signal: vizCtl.signal })
      .then(r => r.ok ? r.arrayBuffer() : null)
      .then(b => { const d = parseViz(b); vizCache.set(file, d); if (audio.dataset.file === file) { viz = d; Chain.build(); } })
      .catch(() => {});
  }
  function sampleViz(t) {
    if (!viz) { tgt.fill(0); return null; }
    const x = t * viz.fps, i0 = clamp(Math.floor(x), 0, viz.n - 1), i1 = Math.min(i0 + 1, viz.n - 1), a = clamp(x - i0, 0, 1);
    const f = viz.f, s = viz.stride, o0 = i0 * s, o1 = i1 * s;
    const at = k => (f[o0 + k] + (f[o1 + k] - f[o0 + k]) * a) / 255;
    for (let i = 0; i < NB; i++) tgt[i] = Math.pow(clamp((at((i * viz.nb / NB) | 0) - .28) / .72, 0, 1), 1.25);
    return { tone: at(viz.nb), level: Math.pow(clamp((at(viz.nb + 1) - .25) / .75, 0, 1), 1.15) };
  }

  // beats/<file>.json: the beat grid, so every pulse lands exactly on the music, even after a seek
  let grid = null, gridFile = '', lastBeatIdx = null;
  function loadBeats(file) {
    grid = null; gridFile = file; lastBeatIdx = null;
    fetch('beats/' + encodeURIComponent(file) + '.json')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d || gridFile !== file || !Array.isArray(d.beats) || d.beats.length < 4) return;
        grid = { bar: d.bar | 0, beats: Float64Array.from(d.beats, x => x / 1000), period: 60 / (d.bpm || 120) };
      })
      .catch(() => {});
  }
  function beatIndex(t) {
    const b = grid.beats; let lo = 0, hi = b.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m + 1; else hi = m; }
    return lo - 1;
  }
  function fireBeat(strength) {
    M.beatAge = 0; M.beatStrength = clamp(strength, .3, 1.2); M.flash = 1; M.beatCount++;
    beatHooks.forEach(f => f(M.beatStrength));
  }
  function listen(dt) {
    const on = playing();
    const s = on ? sampleViz(audio.currentTime) : null;
    if (!s) tgt.fill(0);
    const up = 1 - Math.exp(-dt / .045), down = 1 - Math.exp(-dt / .18);
    let e = 0;
    for (let i = 0; i < NB; i++) { const v = tgt[i]; bands[i] += (v - bands[i]) * (v > bands[i] ? up : down); e += bands[i]; }
    M.energy = e / NB;
    const lv = s ? s.level : 0;
    M.level += (lv - M.level) * (lv > M.level ? up : down);
    if (s && s.level > .06) M.tone += (s.tone - M.tone) * (1 - Math.exp(-dt / .7));
    const b = (tgt[0] + tgt[1] + tgt[2] + tgt[3] + tgt[4]) / 5;
    M.bass += (b - M.bass) * (b > M.bass ? up : down);
    M.bassAvg += (b - M.bassAvg) * (1 - Math.exp(-dt / .45));
    M.beatAge += dt; M.flash *= Math.exp(-dt / .22);
    if (!on) return;
    if (grid) {
      const i = beatIndex(audio.currentTime + .03);
      if (lastBeatIdx === null || Math.abs(i - lastBeatIdx) > 2) lastBeatIdx = i;       // just loaded or seeked: don't fire
      else if (i > lastBeatIdx && i >= 0) {
        lastBeatIdx = i;
        const downbeat = ((i - grid.bar) % 4 + 4) % 4 === 0;
        fireBeat((downbeat ? 1 : .72) * (.55 + M.bass * .8));
      }
    } else if (b > .3 && b - M.bassAvg > .13 && M.beatAge > .3) fireBeat(.6 + b * .5);
  }

  /* ======================================================================
     where you are: scroll -> depth
     ====================================================================== */
  const zones = [...document.querySelectorAll('.zone')];
  const DEPTHS = [0, 200, 1000, 4000, 6000, 10935];
  const TEMPS = [22, 14, 4.5, 2.0, 1.6, 2.4];            // the trench floor is a touch warmer: pressure heats the water
  const gaugeLinks = [...document.querySelectorAll('.gauge-stops a')];
  let stops = [], maxScroll = 1;
  const view = { W: innerWidth, H: innerHeight, dpr: Math.min(1.75, devicePixelRatio || 1), scroll: scrollY, Z: 0, depth: 0, zone: -1 };
  function measure() {
    view.W = innerWidth; view.H = innerHeight; view.dpr = Math.min(1.75, devicePixelRatio || 1);
    maxScroll = Math.max(1, document.documentElement.scrollHeight - innerHeight);
    stops = zones.map(z => Math.min(z.getBoundingClientRect().top + scrollY, maxScroll));
    stops.push(maxScroll);
    for (let i = 1; i < stops.length; i++) if (stops[i] <= stops[i - 1]) stops[i] = stops[i - 1] + 1;
    Sea.layout(); Fx.size(); Medusa.size(); Chain.size();
    readDepth(true);
  }
  function piece(s, values) {
    for (let i = 0; i < stops.length - 1; i++) if (s < stops[i + 1]) return lerp(values[i], values[i + 1], clamp((s - stops[i]) / (stops[i + 1] - stops[i]), 0, 1));
    return values[values.length - 1];
  }
  const ZS = [0, .2, .4, .6, .8, 1];
  const rDepth = $('rDepth'), rAtm = $('rAtm'), rTemp = $('rTemp'), rLight = $('rLight'), gaugeBob = $('gaugeBob'), gaugeFill = $('gaugeFill');
  let shownDepth = -1;
  function readDepth(force) {
    const s = view.scroll = scrollY;
    view.Z = piece(s, ZS);
    view.depth = piece(s, DEPTHS);
    let z = 0; for (let i = 0; i < zones.length; i++) if (s >= stops[i] - view.H * .35) z = i;
    const stop = view.Z > .97 ? zones.length : z;      // the last mark on the gauge is the very bottom
    if (z !== view.zone || stop !== view.stop) {
      view.zone = z; view.stop = stop;
      $('hudZone').textContent = zones[z].dataset.name; $('hudZoneNick').textContent = zones[z].dataset.nick;
      gaugeLinks.forEach((a, i) => a.classList.toggle('on', i === stop));
    }
    const d = Math.round(view.depth);
    if (d === shownDepth && !force) return;
    shownDepth = d;
    rDepth.textContent = d.toLocaleString('en-US').replace(/,/g, ' ');
    rAtm.textContent = Math.round(1 + d / 10.06).toLocaleString('en-US').replace(/,/g, ' ');
    rTemp.textContent = piece(s, TEMPS).toFixed(1);
    const light = 100 * Math.exp(-d / 38);
    rLight.textContent = light >= 10 ? light.toFixed(0) : light >= .01 ? light.toFixed(2) : light > 1e-6 ? light.toExponential(0) : '0';
    gaugeBob.style.top = (view.Z * 100) + '%'; gaugeFill.style.height = (view.Z * 100) + '%';
  }
  addEventListener('scroll', () => readDepth(false), { passive: true });

  /* ======================================================================
     the pointer: your red lamp
     ====================================================================== */
  const ptr = { x: -1e4, y: -1e4, px: -1e4, py: -1e4, t: 0, moved: 0 };
  addEventListener('pointermove', e => {
    const now = performance.now();
    if (ptr.t) {
      const dt = Math.max(1, now - ptr.t), dx = e.clientX - ptr.x, dy = e.clientY - ptr.y, sp = Math.hypot(dx, dy) / dt * 1000;
      if (e.pointerType === 'mouse' && sp > 380 && view.Z > .12 && !reduced) Fx.wake(e.clientX, e.clientY, dx, dy, sp);
    }
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = now; ptr.moved = now;
    Lamp.move(e.clientX, e.clientY);
  }, { passive: true });
  document.addEventListener('pointerleave', () => { ptr.x = ptr.y = -1e4; });
  addEventListener('pointerdown', e => {
    if (e.target.closest('a, button, [role="slider"], .medusa-wrap, .row')) return;
    Fx.burst(e.clientX, e.clientY, 1);
  });

  /* ======================================================================
     the water (WebGL 2)
     ====================================================================== */
  const Sea = (() => {
    const cv = $('sea');
    const gl = cv.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) return { ok: false, layout() {}, frame() {}, burst() {}, word() {} };

    const VS_BG = `#version 300 es
      void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
    const NOISE = `
      float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
        return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * vn(p); p = p * 2.03 + 17.1; a *= .5; } return s; }`;
    const FS_BG = `#version 300 es
      precision highp float;
      uniform vec2 R; uniform float T, Z, L, B, scroll, tone;
      uniform vec2 Mo; uniform vec4 hero; uniform sampler2D word; uniform vec4 beat; uniform vec3 vent;
      out vec4 o;
      ${NOISE}
      float caus(vec2 p, float t){
        vec2 w = vec2(fbm(p * .8 + vec2(0., t * .11)), fbm(p * .8 + vec2(5.2, -t * .09)));
        float v = vn(p * 1.7 + w * 2.4 + t * .07);
        float v2 = vn(p * 2.9 - w * 1.6 - t * .05 + 3.);
        return pow(1. - abs(v * 2. - 1.), 7.) + .6 * pow(1. - abs(v2 * 2. - 1.), 9.);
      }
      vec3 waterAt(float z){
        vec3 a = vec3(.040, .235, .310), b = vec3(.010, .078, .110), c = vec3(.004, .022, .034), d = vec3(.0012, .005, .010), e = vec3(.0003, .0008, .0016);
        z = clamp(z, 0., 1.);
        return z < .2 ? mix(a, b, z / .2) : z < .4 ? mix(b, c, (z - .2) / .2) : z < .6 ? mix(c, d, (z - .4) / .2) : mix(d, e, (z - .6) / .4);
      }
      void main(){
        vec2 fc = gl_FragCoord.xy, uv = fc / R;
        float asp = R.x / R.y;
        float py = (R.y - fc.y) + scroll;
        float zz = Z + (.5 - uv.y) * .06;
        float sun = exp(-max(zz, 0.) * 9.);
        vec3 col = waterAt(zz);
        col += vec3(.06, .22, .27) * sun * pow(uv.y, 1.5) * .7;
        // shafts of light from a sun that wanders a little
        vec2 sp = vec2(uv.x * asp, uv.y), src = vec2(asp * .5 + sin(T * .035) * .35 * asp, 1.35);
        vec2 dd = sp - src; float ang = atan(dd.x, -dd.y);
        float rays = fbm(vec2(ang * 9., T * .07)) * fbm(vec2(ang * 17. + 3., -T * .05 + 2.));
        rays = smoothstep(.12, .5, rays) * smoothstep(1.9, .25, length(dd));
        col += vec3(.42, .78, .82) * rays * sun * .42;
        // caustics, shallow only
        float cs = caus(vec2(fc.x, py * .7) / (R.y * .32), T);
        col += vec3(.45, .85, .9) * cs * sun * .16 * (.35 + uv.y);
        // the wordmark, under the water: wobbling, split, lit by caustics
        vec2 wuv = (vec2(fc.x, R.y - fc.y + scroll) - hero.xy) / hero.zw;
        if (wuv.x > 0. && wuv.y > 0. && wuv.x < 1. && wuv.y < 1.) {
          vec2 q = wuv * vec2(hero.z / hero.w, 1.) * 3.;
          vec2 wob = (vec2(fbm(q + T * .22), fbm(q - T * .19 + 7.)) - .5) * (.016 + L * .012);
          float ca = .0022 + L * .007 + B * .004;
          vec4 tr = texture(word, wuv + wob + vec2(ca, 0.)), tg = texture(word, wuv + wob), tb = texture(word, wuv + wob - vec2(ca, ca * .5));
          vec4 tx = vec4(tr.r, tg.g, tb.b, tg.a);
          float cw = caus(q * .9, T * 1.4);
          col = col * (1. - tx.a * .92) + tx.rgb * (.78 + cw * 1.5 + L * .55 + B * .35);
        }
        // your lamp: red, and only worth anything in the dark
        vec2 m = vec2(Mo.x, R.y - Mo.y);
        float md = length(fc - m) / R.y;
        float deep = smoothstep(.08, .6, Z);
        col += vec3(1., .1, .18) * exp(-md * md * 16.) * (.012 + .11 * deep);
        col += vec3(1., .25, .3) * exp(-md * md * 260.) * (.01 + .06 * deep);
        // a soft ring of light on each beat
        vec2 bo = vec2(beat.x, R.y - beat.y);
        float bd = length(fc - bo) / R.y, rr = beat.z * .85;
        col += vec3(1., .14, .24) * exp(-pow((bd - rr) / .03, 2.)) * exp(-beat.z * 2.) * .07 * beat.w * (.25 + deep);
        // the deep breathes with the music
        col += vec3(.55, .02, .07) * L * deep * .05 * (1.15 - uv.y);
        // the vent at the bottom of the trench
        float vs = smoothstep(.7, .95, Z);
        if (vs > 0.) {
          vec2 vp = vec2((fc.x - vent.x) / R.y, (vent.y - py) / R.y);
          float wig = (fbm(vec2(vp.y * 3.5 - T * .5, T * .13)) - .5) * .32 * max(vp.y, 0.);
          float w = .025 + max(vp.y, 0.) * .2;
          float plume = exp(-pow((vp.x + wig) / w, 2.)) * exp(-max(vp.y, 0.) * 1.9) * (.45 + .8 * fbm(vec2(vp.x * 9., vp.y * 7. - T * 1.1))) * step(-.01, vp.y);
          col += mix(vec3(1., .38, .1), vec3(.9, .04, .14), clamp(vp.y * 1.6, 0., 1.)) * plume * .5 * (1. + vent.z) * vs;
          col += vec3(1., .16, .07) * exp(-length(vp) * 5.5) * .32 * (1. + vent.z * .7) * vs;
        }
        float vig = 1. - .6 * pow(length((uv - .5) * vec2(1., .85)) * 1.3, 2.6);
        col *= clamp(vig, .25, 1.);
        col += (h21(fc + fract(T * 7.) * 91.) - .5) / 160.;
        o = vec4(max(col, 0.), 1.);
      }`;
    const VS_PT = `#version 300 es
      precision highp float;
      in vec4 seed;
      uniform vec2 R; uniform float T, scroll, Z, L, dpr;
      uniform vec2 Mo; uniform vec4 beat; uniform vec4 bursts[4];
      out float vA; out vec3 vC;
      float ring(vec2 p, vec2 c, float age, float sp, float w){
        if (age < 0. || age > 4.) return 0.;
        float d = length(p - c); return exp(-pow((d - age * sp) / w, 2.)) * exp(-age * 1.4);
      }
      void main(){
        float layer = seed.z * seed.z;
        float par = mix(.1, 1.3, layer);
        float Hh = R.y * 1.4;
        float y = seed.y * Hh + T * R.y * (.004 + .013 * layer) - scroll * par;
        y = mod(y, Hh) - R.y * .2;
        float x = seed.x * R.x + sin(T * (.13 + seed.w * .3) + seed.w * 40.) * 18. * dpr * (.3 + layer);
        vec2 p = vec2(x, y), d = p - Mo; float dm = length(d);
        p += d / max(dm, 1.) * 34. * dpr * exp(-dm / (80. * dpr)) * (.2 + layer);
        float lamp = exp(-pow(dm / (190. * dpr), 2.));
        float g = ring(p, beat.xy, beat.z, R.y * .8, 46. * dpr) * beat.w;
        for (int i = 0; i < 4; i++) g += ring(p, bursts[i].xy, bursts[i].z, R.y * .5, 36. * dpr) * bursts[i].w;
        float flick = .5 + .5 * sin(T * (1.5 + seed.w * 5.) + seed.w * 100.);
        float deep = smoothstep(.1, .55, Z);
        float ambient = mix(.5, .07, deep) * mix(.35, 1., layer);
        float bio = (g * 1.5 + L * .5 * flick * step(.55, seed.w)) * mix(.35, 1., deep);
        vA = ambient + lamp * mix(.2, .95, deep) + bio;
        vec3 hot = seed.w > .93 ? vec3(.33, .93, 1.) : vec3(1., .15, .28);
        vC = mix(vec3(.72, .86, .9), hot, clamp(lamp * deep * 1.3 + bio * 1.6, 0., 1.));
        gl_PointSize = mix(1., 3.6, layer) * dpr * (1. + min(bio, 1.2) * 1.3 + lamp * .6);
        gl_Position = vec4(p.x / R.x * 2. - 1., 1. - p.y / R.y * 2., 0., 1.);
      }`;
    const FS_PT = `#version 300 es
      precision mediump float;
      in float vA; in vec3 vC; out vec4 o;
      void main(){ float d = length(gl_PointCoord - .5); float a = smoothstep(.5, 0., d); o = vec4(vC * a * a * vA, 0.); }`;

    function prog(vs, fs) {
      const p = gl.createProgram();
      [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([t, src]) => {
        const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      });
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, name); }
      return { p, u };
    }
    let bg, pt;
    try { bg = prog(VS_BG, FS_BG); pt = prog(VS_PT, FS_PT); }
    catch (e) { console.warn('[crmsn] water shaders failed', e); return { ok: false, layout() {}, frame() {}, burst() {}, word() {} }; }

    const COUNT = finePointer ? 2600 : 1300;
    const seeds = new Float32Array(COUNT * 4), r = rng(1998);
    for (let i = 0; i < seeds.length; i++) seeds[i] = r();
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pt.p, 'seed'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
    const emptyVao = gl.createVertexArray();

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    const heroBox = [0, 0, 1, 1], ventPos = [0, 0];
    const bursts = new Float32Array(16); for (let i = 0; i < 4; i++) bursts[i * 4 + 2] = 99;
    let burstI = 0;

    // the wordmark, drawn into a texture exactly where the (transparent) <h1> sits, so the water can bend it
    const wc = document.createElement('canvas');
    function word() {
      const hero = $('surface'), h1 = $('wordmark'), d = view.dpr;
      const hr = hero.getBoundingClientRect(), wr = h1.getBoundingClientRect();
      const sc = Math.min(d, 2048 / Math.max(1, hr.width));
      wc.width = Math.max(1, Math.round(hr.width * sc)); wc.height = Math.max(1, Math.round(hr.height * sc));
      const c = wc.getContext('2d'), cs = getComputedStyle(h1);
      c.clearRect(0, 0, wc.width, wc.height);
      c.font = `${cs.fontStyle} ${cs.fontWeight} ${parseFloat(cs.fontSize) * sc}px ${cs.fontFamily}`;
      if ('letterSpacing' in c) c.letterSpacing = (parseFloat(cs.letterSpacing) || 0) * sc + 'px';
      c.textAlign = 'center'; c.textBaseline = 'alphabetic';
      const m = c.measureText('CRMSN');
      const cx = (wr.left - hr.left + wr.width / 2) * sc, cy = (wr.top - hr.top + wr.height / 2) * sc;
      const by = cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
      c.shadowColor = 'rgba(255, 30, 70, .85)'; c.shadowBlur = 70 * sc; c.fillStyle = '#d4002a';
      c.fillText('CRMSN', cx, by);
      c.shadowBlur = 0;
      const g = c.createLinearGradient(0, by - m.actualBoundingBoxAscent, 0, by + m.actualBoundingBoxDescent);
      g.addColorStop(0, '#ff6b82'); g.addColorStop(.55, '#ff2b4e'); g.addColorStop(1, '#8c0019');
      c.fillStyle = g; c.fillText('CRMSN', cx, by);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, wc);
      heroBox[0] = (hr.left + scrollX) * d; heroBox[1] = (hr.top + scrollY) * d; heroBox[2] = hr.width * d; heroBox[3] = hr.height * d;
    }
    function layout() {
      const d = view.dpr;
      cv.width = Math.round(view.W * d); cv.height = Math.round(view.H * d);
      word();
      const v = $('vent').getBoundingClientRect();
      ventPos[0] = (v.left + v.width / 2) * d; ventPos[1] = (v.top + v.height / 2 + scrollY) * d;
    }
    function burst(x, y, s) {
      const d = view.dpr, k = (burstI++ % 4) * 4;
      bursts[k] = x * d; bursts[k + 1] = y * d; bursts[k + 2] = 0; bursts[k + 3] = s;
    }
    function frame(dt, T, beatO, ventK) {
      for (let i = 0; i < 4; i++) bursts[i * 4 + 2] += dt;
      const d = view.dpr, W = cv.width, H = cv.height;
      gl.viewport(0, 0, W, H);
      gl.disable(gl.BLEND);
      gl.useProgram(bg.p); gl.bindVertexArray(emptyVao);
      const u = bg.u;
      gl.uniform2f(u.R, W, H); gl.uniform1f(u.T, T); gl.uniform1f(u.Z, view.Z); gl.uniform1f(u.L, M.level); gl.uniform1f(u.B, M.bass);
      gl.uniform1f(u.scroll, scrollY * d); gl.uniform1f(u.tone, M.tone);
      gl.uniform2f(u.Mo, ptr.x * d, ptr.y * d);
      gl.uniform4f(u.hero, heroBox[0], heroBox[1], heroBox[2], heroBox[3]);
      gl.uniform4f(u.beat, beatO[0] * d, beatO[1] * d, M.beatAge, reduced ? 0 : M.beatStrength);
      gl.uniform3f(u.vent, ventPos[0], ventPos[1], ventK);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(u.word, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(pt.p); gl.bindVertexArray(vao);
      const v = pt.u;
      gl.uniform2f(v.R, W, H); gl.uniform1f(v.T, T); gl.uniform1f(v.scroll, scrollY * d); gl.uniform1f(v.Z, view.Z);
      gl.uniform1f(v.L, M.level); gl.uniform1f(v.dpr, d); gl.uniform2f(v.Mo, ptr.x * d, ptr.y * d);
      gl.uniform4f(v.beat, beatO[0] * d, beatO[1] * d, M.beatAge, reduced ? 0 : M.beatStrength);
      gl.uniform4fv(v.bursts, bursts);
      gl.drawArrays(gl.POINTS, 0, COUNT);
    }
    root.classList.add('gl');
    return { ok: true, layout, frame, burst, word };
  })();

  /* ======================================================================
     sparks and bubbles, on top of everything
     ====================================================================== */
  const Fx = (() => {
    const cv = $('fx'), ctx = cv.getContext('2d');
    const sparks = [], bubbles = [];
    let d = 1;
    function size() { d = Math.min(2, devicePixelRatio || 1); cv.width = Math.round(innerWidth * d); cv.height = Math.round(innerHeight * d); ctx.setTransform(d, 0, 0, d, 0, 0); }
    const hue = () => Math.random() < .14 ? [89, 240, 255] : [255, 43 + Math.random() * 40, 78 + Math.random() * 40];
    function spark(x, y, vx, vy, life, r) { if (sparks.length < 600) sparks.push({ x, y, vx, vy, life, age: 0, r, c: hue() }); }
    function burst(x, y, s) {
      Sea.burst(x, y, s);
      if (reduced) return;
      const n = Math.round(34 * s);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, v = (60 + Math.random() * 260) * s;
        spark(x, y, Math.cos(a) * v, Math.sin(a) * v, .7 + Math.random() * .9, .8 + Math.random() * 1.8);
      }
    }
    function wake(x, y, dx, dy, sp) {
      const n = Math.min(4, Math.floor(sp / 500) + 1);
      for (let i = 0; i < n; i++) {
        const t = Math.random();
        spark(x - dx * t, y - dy * t, (Math.random() - .5) * 40 - dx * .5, (Math.random() - .5) * 40 - dy * .5, .5 + Math.random() * .7, .6 + Math.random() * 1.4);
      }
    }
    function bubble(x, y, n, spread = 20) {
      if (reduced) n = Math.min(n, 4);
      for (let i = 0; i < n && bubbles.length < 260; i++) {
        bubbles.push({ x: x + (Math.random() - .5) * spread, y: y + (Math.random() - .5) * spread * .4, r: 1.5 + Math.random() ** 2 * 7,
          vy: -(50 + Math.random() * 110), ph: Math.random() * 6.28, w: .6 + Math.random() * 1.4, delay: Math.random() * .5 * (n / 10) });
      }
    }
    function frame(dt) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      if (!sparks.length && !bubbles.length) return;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i]; p.age += dt;
        if (p.age >= p.life) { sparks.splice(i, 1); continue; }
        const k = Math.exp(-dt * 3.2); p.vx *= k; p.vy *= k; p.vy -= 8 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
        const a = (1 - p.age / p.life), fl = .6 + .4 * Math.sin(p.age * 40 + i);
        ctx.fillStyle = `rgba(${p.c[0]},${p.c[1] | 0},${p.c[2] | 0},${(a * a * .9 * fl).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (1 + (1 - a)), 0, 6.283); ctx.fill();
        ctx.fillStyle = `rgba(${p.c[0]},${p.c[1] | 0},${p.c[2] | 0},${(a * .12).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 5, 0, 6.283); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = 1;
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i];
        if (b.delay > 0) { b.delay -= dt; continue; }
        b.ph += dt * 3 * b.w; b.y += b.vy * dt; b.vy *= Math.exp(-dt * .2); b.vy -= 26 * dt;
        b.x += Math.sin(b.ph) * b.w * 18 * dt * (b.r / 3);
        if (b.y < -20) { bubbles.splice(i, 1); continue; }
        const sq = 1 + Math.sin(b.ph * 1.7) * .08;
        ctx.strokeStyle = 'rgba(190, 236, 255, .45)';
        ctx.beginPath(); ctx.ellipse(b.x, b.y, b.r * sq, b.r / sq, 0, 0, 6.283); ctx.stroke();
        ctx.fillStyle = 'rgba(220, 248, 255, .55)';
        ctx.beginPath(); ctx.arc(b.x - b.r * .35, b.y - b.r * .35, Math.max(.6, b.r * .22), 0, 6.283); ctx.fill();
      }
    }
    return { size, burst, wake, bubble, frame, busy: () => sparks.length || bubbles.length };
  })();

  /* ======================================================================
     the medusa: a jellyfish who swims on the beat.
     24 tentacles = the music's 24 bands; the bell contracts on every beat and pushes her up
     ====================================================================== */
  const Medusa = (() => {
    const wrap = $('medusaWrap'), cv = $('medusa'), ctx = cv.getContext('2d');
    let W = 1, H = 1, d = 1, visible = false, ready = false;
    const NT = 24, K = 15, NA = 4, KA = 22;
    const J = { x: 0, y: 0, vx: 0, vy: 0, ang: 0, R: 90, c: 0, pulseAge: 9, pulseS: 1, idle: 0, flash: 0 };
    const mk = k => ({ x: new Float32Array(k), y: new Float32Array(k), ox: new Float32Array(k), oy: new Float32Array(k), len: 1 });
    const tents = Array.from({ length: NT }, () => mk(K)), arms = Array.from({ length: NA }, () => mk(KA));
    const lp = { x: -1e4, y: -1e4, in: false, t: 0 };
    const rnd = rng(23);
    const tLen = Array.from({ length: NT }, () => 1.9 + rnd() * 1.1);
    new IntersectionObserver(es => { visible = es[0].isIntersecting; }, { rootMargin: '80px' }).observe(wrap);

    function size() {
      const r = wrap.getBoundingClientRect();
      d = Math.min(2, devicePixelRatio || 1); W = Math.max(1, r.width); H = Math.max(1, r.height);
      cv.width = Math.round(W * d); cv.height = Math.round(H * d); ctx.setTransform(d, 0, 0, d, 0, 0);
      J.R = clamp(Math.min(W, H) * .16, 48, 120);
      if (!ready) { ready = true; J.x = W / 2; J.y = H * .3; hang(); }
    }
    function hang() {
      const geo = shape();
      tents.forEach((t, i) => { t.len = J.R * tLen[i] / K; const a = geo.anchor(i); for (let j = 0; j < K; j++) { t.x[j] = t.ox[j] = a[0]; t.y[j] = t.oy[j] = a[1] + j * t.len; } });
      arms.forEach((t, i) => { t.len = J.R * 2.2 / KA; const a = geo.arm(i); for (let j = 0; j < KA; j++) { t.x[j] = t.ox[j] = a[0]; t.y[j] = t.oy[j] = a[1] + j * t.len; } });
    }
    // the bell, in her own frame (rim centre at 0,0; up is -y), turned and placed in the canvas
    function shape() {
      const a = J.R * (1 - .2 * J.c), b = J.R * .82 * (1 + .14 * J.c), ca = Math.cos(J.ang), sa = Math.sin(J.ang);
      const w = (lx, ly) => [J.x + lx * ca - ly * sa, J.y + lx * sa + ly * ca];
      return {
        a, b, w,
        anchor: i => { const u = -1 + 2 * (i + .5) / NT; return w(u * a * .96, J.R * .05 * (1 - u * u) + J.R * .06); },
        arm: i => w((i - (NA - 1) / 2) * a * .16, J.R * .02)
      };
    }
    function pulse(s) { J.pulseAge = 0; J.pulseS = s; J.flash = 1; J.idle = 0; }
    onBeat(s => { if (visible) pulse(s); });

    wrap.addEventListener('pointermove', e => { const r = wrap.getBoundingClientRect(); lp.x = e.clientX - r.left; lp.y = e.clientY - r.top; lp.in = true; lp.t = performance.now(); });
    wrap.addEventListener('pointerleave', () => { lp.in = false; lp.x = lp.y = -1e4; });
    wrap.addEventListener('pointerdown', e => {
      const r = wrap.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      lp.x = x; lp.y = y; lp.in = true; lp.t = performance.now();
      const g = shape(), c = g.w(0, -g.b * .45);
      if (Math.hypot(x - c[0], y - c[1]) < J.R * 1.1) { pulse(1.25); Fx.burst(e.clientX, e.clientY, .8); }
      else Fx.bubble(e.clientX, e.clientY, 6, 10);
    });

    function step(dt, T) {
      // the pulse: snap shut, ease open
      J.pulseAge += dt;
      const pa = J.pulseAge;
      const c = pa < .13 ? Math.sin(pa / .13 * Math.PI / 2) : Math.exp(-(pa - .13) * 4.2);
      J.c = c * clamp(J.pulseS, .4, 1.25);
      if (pa < dt * 1.5) { const imp = 38 + 62 * J.pulseS; J.vx += Math.sin(J.ang) * imp; J.vy -= Math.cos(J.ang) * imp; }
      // when nothing is playing she still breathes
      J.idle += dt;
      if (!playing() && J.idle > 2.6) { J.idle = 0; pulse(.55); }
      if (playing() && M.beatAge > 2.5 && J.idle > 1.6) { J.idle = 0; pulse(.6); }
      J.flash *= Math.exp(-dt / .3);
      // swim: toward your light if it's in the water with her, otherwise back home
      const follow = lp.in && performance.now() - lp.t < 4000;
      const tx = follow ? lp.x : W / 2 + Math.sin(T * .21) * W * .12, ty = follow ? lp.y - J.R * .5 : H * .32 + Math.sin(T * .17) * H * .05;
      const dx = tx - J.x, dy = ty - J.y, dist = Math.hypot(dx, dy);
      const want = clamp(Math.atan2(dx, -dy), -.6, .6) * clamp(dist / (J.R * 2), 0, 1) + Math.sin(T * .5) * .05;
      J.ang += (want - J.ang) * (1 - Math.exp(-dt * 1.4));
      J.vx += dx * .55 * dt; J.vy += dy * .7 * dt + 14 * dt;
      const drag = Math.exp(-dt * 1.7); J.vx *= drag; J.vy *= drag;
      J.x += J.vx * dt; J.y += J.vy * dt;
      const m = J.R * 1.9;
      if (J.x < m) J.vx += (m - J.x) * 4 * dt; if (J.x > W - m) J.vx -= (J.x - W + m) * 4 * dt;
      if (J.y < m) J.vy += (m - J.y) * 4 * dt; if (J.y > H - J.R * 2.6) J.vy -= (J.y - H + J.R * 2.6) * 4 * dt;

      const g = shape(), sub = dt > .02 ? 2 : 1, h = dt / sub;
      for (let s = 0; s < sub; s++) {
        tents.forEach((t, i) => rope(t, K, g.anchor(i), T, i, h, .935, 1.7));
        arms.forEach((t, i) => rope(t, KA, g.arm(i), T, i + 40, h, .92, 2));
      }
      return g;
    }
    function rope(t, k, a, T, i, h, damp, heavy) {
      t.x[0] = a[0]; t.y[0] = a[1];
      const grav = 520 * heavy * h * h, sway = 14 * h;
      for (let j = 1; j < k; j++) {
        const vx = (t.x[j] - t.ox[j]) * damp, vy = (t.y[j] - t.oy[j]) * damp;
        t.ox[j] = t.x[j]; t.oy[j] = t.y[j];
        let fx = Math.sin(T * 1.3 + j * .38 + i * .7) * sway * (j / k);
        const ddx = t.x[j] - lp.x, ddy = t.y[j] - lp.y, dd = ddx * ddx + ddy * ddy;
        if (dd < 4900) { const q = (1 - Math.sqrt(dd) / 70) * 2.2; t.x[j] += ddx / (Math.sqrt(dd) + 1) * q; t.y[j] += ddy / (Math.sqrt(dd) + 1) * q; }
        t.x[j] += vx + fx; t.y[j] += vy + grav;
      }
      for (let j = 1; j < k; j++) {
        const dx = t.x[j] - t.x[j - 1], dy = t.y[j] - t.y[j - 1], dl = Math.hypot(dx, dy) || 1;
        t.x[j] = t.x[j - 1] + dx / dl * t.len; t.y[j] = t.y[j - 1] + dy / dl * t.len;
      }
    }
    function curve(t, k) {
      ctx.beginPath(); ctx.moveTo(t.x[0], t.y[0]);
      for (let j = 1; j < k - 1; j++) ctx.quadraticCurveTo(t.x[j], t.y[j], (t.x[j] + t.x[j + 1]) / 2, (t.y[j] + t.y[j + 1]) / 2);
      ctx.lineTo(t.x[k - 1], t.y[k - 1]);
    }
    function frame(dt, T) {
      if (!visible || !ready) return;
      const g = step(Math.min(dt, 1 / 30), T);
      const L = M.level, tone = M.tone, fl = J.flash;
      const R = 255, G = Math.round(40 + tone * 70), Bc = Math.round(75 + tone * 90);
      const col = a => `rgba(${R},${G},${Bc},${clamp(a, 0, 1).toFixed(3)})`;
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      // halo
      const hc = g.w(0, -g.b * .4);
      const halo = ctx.createRadialGradient(hc[0], hc[1], 0, hc[0], hc[1], J.R * 1.9);
      halo.addColorStop(0, col(.1 + L * .22 + fl * .14)); halo.addColorStop(1, col(0));
      ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(hc[0], hc[1], J.R * 1.9, 0, 6.283); ctx.fill();
      // tentacles: each one is a band of the music
      ctx.lineCap = 'round';
      tents.forEach((t, i) => {
        const band = bands[Math.min(NB - 1, Math.floor(Math.abs(i - (NT - 1) / 2) * 2))] || 0;   // low end in the middle
        curve(t, K);
        ctx.strokeStyle = col(.05 + band * .22); ctx.lineWidth = 5 + band * 6; ctx.stroke();
        ctx.strokeStyle = col(.22 + band * .78); ctx.lineWidth = .8 + band * 1.3; ctx.stroke();
        if (band > .15) { ctx.fillStyle = col(band); ctx.beginPath(); ctx.arc(t.x[K - 1], t.y[K - 1], 1 + band * 2.4, 0, 6.283); ctx.fill(); }
      });
      // oral arms: frilled ribbons
      arms.forEach((t, i) => {
        for (let j = 1; j < KA; j++) {
          const u = j / KA, wv = (1 - u) * J.R * .1 * (1 + .45 * Math.sin(j * .9 - T * 2.6 + i));
          ctx.strokeStyle = col(.1 + L * .25 + (1 - u) * .12); ctx.lineWidth = Math.max(.6, wv);
          ctx.beginPath(); ctx.moveTo(t.x[j - 1], t.y[j - 1]); ctx.lineTo(t.x[j], t.y[j]); ctx.stroke();
        }
      });
      // the bell
      const a = g.a, b = g.b, P = [];
      for (let k = 0; k <= 40; k++) { const th = Math.PI + Math.PI * k / 40; P.push(g.w(Math.cos(th) * a, Math.sin(th) * b * (1 + .08 * Math.sin(th * 2)))); }
      for (let k = 0; k <= 36; k++) { const u = 1 - 2 * k / 36; P.push(g.w(u * a, J.R * .07 * (1 - u * u) + Math.abs(Math.sin(k * Math.PI / 3)) * J.R * .035)); }
      ctx.beginPath(); P.forEach((p, k) => k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath();
      const top = g.w(0, -b), fill = ctx.createRadialGradient(hc[0], hc[1], J.R * .1, top[0], top[1] + b * .5, J.R * 1.15);
      fill.addColorStop(0, col(.16 + L * .3 + fl * .3)); fill.addColorStop(.7, col(.06 + L * .08)); fill.addColorStop(1, col(.2 + fl * .2));
      ctx.fillStyle = fill; ctx.fill();
      ctx.strokeStyle = col(.5 + fl * .4); ctx.lineWidth = 1.2; ctx.stroke();
      // inner bell and radial canals
      ctx.beginPath();
      for (let k = 0; k <= 30; k++) { const th = Math.PI + Math.PI * k / 30, p = g.w(Math.cos(th) * a * .78, Math.sin(th) * b * .7 + J.R * .04); k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }
      ctx.strokeStyle = col(.16 + fl * .15); ctx.lineWidth = 1; ctx.stroke();
      for (let k = 1; k < 8; k++) {
        const th = Math.PI + Math.PI * k / 8, s = g.w(Math.cos(th) * a * .12, -b * .9), e = g.w(Math.cos(th) * a * .98, Math.sin(th) * b * .15 + J.R * .03);
        const m = g.w(Math.cos(th) * a * .7, Math.sin(th) * b * .78);
        ctx.beginPath(); ctx.moveTo(s[0], s[1]); ctx.quadraticCurveTo(m[0], m[1], e[0], e[1]);
        ctx.strokeStyle = col(.1 + L * .12); ctx.stroke();
      }
      // four glowing horseshoes in the middle, they light up with the bass
      for (let k = 0; k < 4; k++) {
        const ox = (k - 1.5) * a * .22, cc = g.w(ox, -b * .38);
        ctx.beginPath(); ctx.ellipse(cc[0], cc[1], a * .085, b * .13, J.ang, Math.PI * .68, Math.PI * 2.32);   // horseshoe, open at the bottom
        ctx.strokeStyle = col(.08 + M.bass * .25 + fl * .12); ctx.lineWidth = 7; ctx.stroke();
        ctx.strokeStyle = col(.35 + M.bass * .6 + fl * .3); ctx.lineWidth = 1.6; ctx.stroke();
      }
      // rim lights
      for (let i = 0; i < NT; i++) {
        const p = tents[i], v = bands[i] || 0;
        ctx.fillStyle = col(.3 + v * .7 + fl * .2); ctx.beginPath(); ctx.arc(p.x[0], p.y[0], 1.1 + v * 2.2, 0, 6.283); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    function center() {
      if (!visible || !ready) return null;
      const r = wrap.getBoundingClientRect(), g = shape(), c = g.w(0, -g.b * .4);
      return [r.left + c[0], r.top + c[1]];
    }
    return { size, frame, center, pulse };
  })();

  /* ======================================================================
     the seek chain: the song as a string of glowing beads, each one as loud as that stretch of the song
     ====================================================================== */
  const Chain = (() => {
    const el = $('chain'), cv = $('chainCanvas'), ctx = cv.getContext('2d'), tip = $('chainTip');
    let W = 1, H = 1, d = 1, beads = new Float32Array(60), hover = -1, drag = false, visible = false;
    new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(el);
    function size() {
      const r = el.getBoundingClientRect(); d = Math.min(2, devicePixelRatio || 1); W = Math.max(1, r.width); H = Math.max(1, r.height);
      cv.width = Math.round(W * d); cv.height = Math.round(H * d); ctx.setTransform(d, 0, 0, d, 0, 0);
      build();
    }
    function build() {
      const n = clamp(Math.floor(W / 10), 30, 150);
      beads = new Float32Array(n);
      if (!viz) { const r = rng(hash(audio.dataset.file || 'x')); for (let i = 0; i < n; i++) beads[i] = .18 + r() * .1; return; }
      let mx = 0;
      for (let i = 0; i < n; i++) {
        const a = Math.floor(i * viz.n / n), b = Math.max(a + 1, Math.floor((i + 1) * viz.n / n));
        let s = 0; for (let k = a; k < b; k++) s += viz.f[k * viz.stride + viz.nb + 1];
        beads[i] = s / (b - a); mx = Math.max(mx, beads[i]);
      }
      for (let i = 0; i < n; i++) beads[i] = Math.pow(beads[i] / (mx || 1), 2.2);
    }
    const dur = () => audio.duration || (current >= 0 ? tracks[current].duration : 0) || 0;
    const xOf = i => 8 + i * (W - 16) / (beads.length - 1);
    function frame(T) {
      if (!visible) return;
      ctx.clearRect(0, 0, W, H);
      const n = beads.length, D = dur(), f = D ? audio.currentTime / D : 0, px = 8 + f * (W - 16), mid = H / 2;
      const amp = playing() ? 4 : 1.5;
      const yOf = i => mid + Math.sin(i * .22 + T * 1.3) * amp;
      ctx.beginPath(); for (let i = 0; i < n; i++) i ? ctx.lineTo(xOf(i), yOf(i)) : ctx.moveTo(xOf(i), yOf(i));
      ctx.strokeStyle = 'rgba(233,238,241,.1)'; ctx.lineWidth = 1; ctx.stroke();
      for (let i = 0; i < n; i++) {
        const x = xOf(i), y = yOf(i), v = beads[i], done = x <= px, r = 1 + v * 3.6 * (H / 64);
        const near = Math.abs(x - px) < (W / n);
        if (done) {
          ctx.fillStyle = `rgba(255,43,78,${(.1 + v * .16).toFixed(3)})`; ctx.beginPath(); ctx.arc(x, y, r * 2.4, 0, 6.283); ctx.fill();
          ctx.fillStyle = `rgba(255,${80 + (v * 90) | 0},${110 + (v * 60) | 0},${(.55 + v * .45).toFixed(3)})`;
        } else ctx.fillStyle = `rgba(233,238,241,${(.14 + v * .3 + (i === hover ? .4 : 0)).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(x, y, near ? r + 2 + M.bass * 4 : r, 0, 6.283); ctx.fill();
      }
      // the playhead
      ctx.fillStyle = 'rgba(255,240,244,.95)'; ctx.beginPath(); ctx.arc(px, mid + Math.sin(T * 1.3) * amp * .3, 2.5, 0, 6.283); ctx.fill();
    }
    function at(e) { const r = el.getBoundingClientRect(); return clamp((e.clientX - r.left - 8) / (r.width - 16), 0, 1); }
    function seekTo(f) { const D = dur(); if (!D) return; audio.currentTime = f * D; Fx.burst(el.getBoundingClientRect().left + 8 + f * (W - 16), el.getBoundingClientRect().top + H / 2, .35); }
    el.addEventListener('pointermove', e => {
      const f = at(e); hover = Math.round(f * (beads.length - 1));
      tip.style.left = (8 + f * (W - 16)) + 'px'; tip.textContent = fmt(f * dur());
      if (drag) audio.currentTime = f * dur();
    });
    el.addEventListener('pointerleave', () => { hover = -1; });
    el.addEventListener('pointerdown', e => { if (!dur()) return; drag = true; el.classList.add('dragging'); el.setPointerCapture(e.pointerId); seekTo(at(e)); });
    const end = () => { drag = false; el.classList.remove('dragging'); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    return { size, build, frame };
  })();

  /* ======================================================================
     the red lamp section: the words are only lit where your light falls
     ====================================================================== */
  const Lamp = (() => {
    const targets = [document.querySelector('.lamp .big'), document.querySelector('.lamp-text')];
    const sec = $('abyss');
    let near = false;
    if (finePointer) root.classList.add('lit');
    new IntersectionObserver(es => { near = es[0].isIntersecting; }).observe(sec);
    function move(x, y) {
      if (!near || !finePointer) return;
      targets.forEach(t => { const r = t.getBoundingClientRect(); t.style.setProperty('--mx', (x - r.left) + 'px'); t.style.setProperty('--my', (y - r.top) + 'px'); });
    }
    return { move };
  })();

  /* ======================================================================
     the player
     ====================================================================== */
  let tracks = [], shoals = [], current = -1, shuffle = false, wantPlay = false, openShoal = 0, started = false, errors = 0;
  const shoalOf = new Map();
  const history = [], played = new Set();
  const playBtn = $('playBtn'), tPlay = $('tPlay'), shuffleBtn = $('shuffleBtn'), muteBtn = $('muteBtn');
  const nowTitle = $('nowTitle'), chainEl = $('chain');
  const VIS = ['public', 'private'];
  function visibility(t) {
    const folder = (t.source || '').split('/').slice(0, -1).join('/').toLowerCase();
    return /bandcamp/.test(folder) ? 'bandcamp' : /private/.test(folder) ? 'private' : /public/.test(folder) ? 'public' : (t.sharing || 'public');
  }
  function group() {
    const map = new Map(), artists = [];
    tracks.forEach((t, i) => {
      const vis = visibility(t), album = vis === 'bandcamp' ? (t.album || 'bandcamp') : '', key = t.artist + '|' + vis + '|' + album;
      if (!artists.includes(t.artist)) artists.push(t.artist);
      if (!map.has(key)) map.set(key, { key, artist: t.artist || '', vis, album, items: [] });
      map.get(key).items.push(i);
    });
    shoals = [...map.values()].sort((a, b) => (!!a.album - !!b.album) || artists.indexOf(a.artist) - artists.indexOf(b.artist) || VIS.indexOf(a.vis) - VIS.indexOf(b.vis));
    shoals.forEach((s, k) => {
      if (s.album) s.items.sort((x, y) => (tracks[x].track || 0) - (tracks[y].track || 0));
      s.items.forEach(i => shoalOf.set(i, k));
      s.name = s.album || s.artist || 'tracks';
      s.sub = s.album ? s.artist + ' · bandcamp' : s.vis === 'private' ? 'private' : 'soundcloud';
    });
  }

  // a radiolarian for every shoal: a little glass skeleton grown from the shoal's name
  function glyph(seed) {
    const r = rng(hash(seed)), n = 5 + Math.floor(r() * 9), R0 = 6 + r() * 3, spike = 5 + r() * 7, rings = 1 + Math.floor(r() * 3);
    let s = '<svg viewBox="-20 -20 40 40" aria-hidden="true"><g class="glyph">';
    for (let k = 0; k < rings; k++) s += `<circle r="${(R0 * (1 - k * .32)).toFixed(2)}"/>`;
    const poly = [];
    for (let k = 0; k < n; k++) {
      const a = k / n * Math.PI * 2 + r() * .1, c = Math.cos(a), sn = Math.sin(a), L = R0 + spike * (.6 + r() * .4);
      s += `<line x1="${(c * R0).toFixed(2)}" y1="${(sn * R0).toFixed(2)}" x2="${(c * L).toFixed(2)}" y2="${(sn * L).toFixed(2)}"/>`;
      if (r() < .45) s += `<circle cx="${(c * L).toFixed(2)}" cy="${(sn * L).toFixed(2)}" r="1.1"/>`;
      poly.push((c * (R0 + spike * .45)).toFixed(2) + ',' + (sn * (R0 + spike * .45)).toFixed(2));
    }
    if (r() < .5) s += `<polygon points="${poly.join(' ')}"/>`;
    return s + '</g></svg>';
  }

  const shoalsEl = $('shoals'), tracksEl = $('tracks');
  function renderShoals() {
    shoalsEl.innerHTML = '';
    shoals.forEach((s, k) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'shoal'; b.setAttribute('role', 'tab'); b.id = 'shoal' + k;
      b.setAttribute('aria-controls', 'jar');
      b.innerHTML = glyph(s.key) + '<span><span class="shoal-name"></span><span class="shoal-n"></span></span>';
      b.querySelector('.shoal-name').textContent = s.name;
      b.querySelector('.shoal-n').textContent = s.items.length + (s.items.length === 1 ? ' song' : ' songs') + ' · ' + s.sub;
      b.addEventListener('click', () => openShoalAt(k, true));
      shoalsEl.appendChild(b);
    });
    shoalsEl.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.stopPropagation(); e.preventDefault();
      const k = (openShoal + (e.key === 'ArrowRight' ? 1 : -1) + shoals.length) % shoals.length;
      openShoalAt(k, true); $('shoal' + k).focus();
    });
  }
  function openShoalAt(k, user) {
    openShoal = k;
    [...shoalsEl.children].forEach((b, i) => { b.setAttribute('aria-selected', i === k ? 'true' : 'false'); b.tabIndex = i === k ? 0 : -1; });
    $('jar').setAttribute('aria-labelledby', 'shoal' + k);
    tracksEl.innerHTML = '';
    const s = shoals[k];
    s.items.forEach((i, n) => {
      const t = tracks[i], li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.className = 'row'; b.dataset.i = i;
      b.innerHTML = '<span class="row-n"></span><span class="row-t"></span><span class="row-d"></span>';
      b.querySelector('.row-n').textContent = String(n + 1).padStart(2, '0');
      b.querySelector('.row-t').textContent = t.title;
      b.querySelector('.row-d').textContent = fmt(t.duration);
      b.addEventListener('click', e => {
        if (i === current) toggle(); else load(i, true);
        Fx.bubble(e.clientX || innerWidth / 2, e.clientY || innerHeight / 2, 5, 16);
      });
      li.appendChild(b); tracksEl.appendChild(li);
    });
    mark();
    if (user) requestAnimationFrame(measure);
  }
  function mark() {
    body.classList.toggle('playing', playing());
    const lbl = playing() ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-label', lbl); tPlay.setAttribute('aria-label', lbl);
    tracksEl.querySelectorAll('.row').forEach(r => { const on = +r.dataset.i === current; r.classList.toggle('on', on); on ? r.setAttribute('aria-current', 'true') : r.removeAttribute('aria-current'); });
    [...shoalsEl.children].forEach((b, k) => b.classList.toggle('live', k === shoalOf.get(current)));
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing() ? 'playing' : 'paused';
  }

  function load(i, autoplay, back, at) {
    if (!tracks.length) return;
    if (current >= 0 && !back && current !== i) { history.push(current); if (history.length > 200) history.shift(); }
    current = (i + tracks.length) % tracks.length;
    played.add(current);
    const t = tracks[current], s = shoals[shoalOf.get(current)];
    audio.src = t.url; audio.dataset.file = t.file;
    if (at) audio.addEventListener('loadedmetadata', () => { if (audio.dataset.file === t.file) audio.currentTime = Math.min(at, (audio.duration || at + 1) - 1); }, { once: true });
    nowTitle.textContent = t.title;
    nowTitle.classList.remove('arrive'); void nowTitle.offsetWidth; nowTitle.classList.add('arrive');
    $('nowNum').textContent = String(s.items.indexOf(current) + 1).padStart(3, '0');
    $('nowOf').textContent = 'of ' + String(s.items.length).padStart(3, '0');
    $('nowArtist').textContent = t.artist || '—';
    $('nowList').textContent = s.name === t.artist ? s.sub : s.name;
    $('nowFile').textContent = (t.source || t.file).split('/').pop();
    $('tTitle').textContent = t.title;
    $('tCur').textContent = '0:00'; $('tDur').textContent = fmt(t.duration);
    chainEl.setAttribute('aria-valuemax', String(Math.round(t.duration || 0)));
    document.title = t.title + ' — CRMSN';
    store.set('crmsn-descent-last', t.file);
    loadViz(t.file); loadBeats(t.file);
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || 'CRMSN', album: s.name }); } catch (e) {}
    }
    if (autoplay) { started = true; audio.play().catch(() => {}); }
    if (openShoal !== shoalOf.get(current)) openShoalAt(shoalOf.get(current));
    else mark();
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
    const order = shoals.flatMap(s => s.items), pos = order.indexOf(current);
    load(order[(pos + dir + order.length) % order.length], true);
  }
  function setShuffle(on) {
    shuffle = on; played.clear(); history.length = 0; if (current >= 0) played.add(current);
    shuffleBtn.setAttribute('aria-pressed', on ? 'true' : 'false'); store.set('crmsn-descent-shuffle', on ? '1' : '0');
  }
  const bubbleFrom = el => { const r = el.getBoundingClientRect(); Fx.bubble(r.left + r.width / 2, r.top + r.height / 2, 10, r.width * .6); };
  playBtn.addEventListener('click', () => { toggle(); bubbleFrom(playBtn); });
  tPlay.addEventListener('click', () => { toggle(); bubbleFrom(tPlay); });
  $('prevBtn').addEventListener('click', () => step(-1));
  $('nextBtn').addEventListener('click', () => step(1));
  $('tNext').addEventListener('click', () => step(1));
  shuffleBtn.addEventListener('click', () => setShuffle(!shuffle));
  muteBtn.addEventListener('click', () => { audio.muted = !audio.muted; });
  audio.addEventListener('volumechange', () => { muteBtn.setAttribute('aria-pressed', audio.muted ? 'true' : 'false'); muteBtn.setAttribute('aria-label', audio.muted ? 'Unmute' : 'Mute'); });
  ['play', 'pause', 'ended'].forEach(ev => audio.addEventListener(ev, () => { mark(); tether(); }));
  audio.addEventListener('playing', () => { errors = 0; });
  audio.addEventListener('ended', () => step(1));
  audio.addEventListener('error', () => {
    if (!audio.src || current < 0) return;
    $('nowFile').textContent = 'this one didn\'t come up from the deep. ' + (started && errors < 4 ? 'trying the next…' : '');
    if (started && errors++ < 4) setTimeout(() => step(1), 1400);
  });
  addEventListener('pagehide', () => { if (current >= 0) store.set('crmsn-descent-at', String(Math.floor(audio.currentTime || 0))); });

  $('descendBtn').addEventListener('click', e => {
    bubbleFrom(e.currentTarget);
    Fx.burst(e.clientX || innerWidth / 2, e.clientY || innerHeight / 2, 1.2);
    if (!tracks.length) wantPlay = true; else if (current < 0) load(0, true); else if (!playing()) toggle();
    started = true;
    setTimeout(() => $('now').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' }), 180);
  });
  $('ascendBtn').addEventListener('click', () => {
    let n = 0;
    const id = setInterval(() => { Fx.bubble(Math.random() * innerWidth, innerHeight + 10, 4, 30); if (++n > 24) clearInterval(id); }, 70);
    scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });
  let ventKick = 0;
  $('vent').addEventListener('click', e => {
    ventKick = 1.5;
    const r = e.currentTarget.getBoundingClientRect();
    Fx.bubble(r.left + r.width / 2, r.top + r.height / 2, 26, 26);
    Fx.burst(r.left + r.width / 2, r.top + r.height / 2, .9);
  });

  // keys: space always plays / pauses, left / right seek five seconds, 0–9 jump to that tenth of the song
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); toggle(); return; }
    if (current < 0) return;
    const D = audio.duration || tracks[current].duration || 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      if (e.target.closest && e.target.closest('.shoals')) return;
      e.preventDefault(); audio.currentTime = clamp(audio.currentTime + (e.key === 'ArrowRight' ? 5 : -5), 0, Math.max(0, D - .1));
    } else if (/^[0-9]$/.test(e.key) && D) { audio.currentTime = D * (+e.key) / 10; }
  });

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession, set = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) {} };
    set('play', () => audio.play().catch(() => {})); set('pause', () => audio.pause());
    set('previoustrack', () => step(-1)); set('nexttrack', () => step(1));
    set('seekto', d => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
    set('seekbackward', () => { audio.currentTime = Math.max(0, audio.currentTime - 10); });
    set('seekforward', () => { audio.currentTime += 10; });
  }

  // the tether hides when the big console is on screen, and on the surface before anything has played
  const tetherEl = $('tether');
  let consoleSeen = false, heroSeen = true;
  new IntersectionObserver(es => { consoleSeen = es[0].isIntersecting; tether(); }, { threshold: .35 }).observe($('console'));
  new IntersectionObserver(es => { heroSeen = es[0].intersectionRatio > .5; tether(); }, { threshold: [0, .5, 1] }).observe($('surface'));
  function tether() { tetherEl.classList.toggle('away', !tracks.length || consoleSeen || (heroSeen && !started && !playing())); }

  /* ---------- tracks.json ---------- */
  fetch('tracks.json', { cache: 'no-cache' })
    .then(r => r.json())
    .then(d => {
      tracks = (d.tracks || []).filter(t => t.url && t.title && !t.duplicate_of);
      if (!tracks.length) throw new Error('empty');
      group(); renderShoals();
      const hrs = tracks.reduce((s, t) => s + (t.duration || 0), 0) / 3600;
      $('catCount').textContent = tracks.length + ' songs in ' + shoals.length + ' shoals. Pick a shoal, then a song.';
      $('hSongs').textContent = tracks.length; $('hShoals').textContent = shoals.length; $('hHours').textContent = hrs.toFixed(1);
      const lines = $('lines');
      Object.entries(d.sources || {}).forEach(([name, url]) => {
        const li = document.createElement('li'), a = document.createElement('a');
        a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = name + ' on soundcloud';
        li.appendChild(a); lines.appendChild(li);
      });
      setShuffle(store.get('crmsn-descent-shuffle') === '1');
      const lastFile = store.get('crmsn-descent-last'), lastIdx = tracks.findIndex(t => t.file === lastFile);
      const first = lastIdx >= 0 ? lastIdx : shoals[0].items[0];
      openShoalAt(shoalOf.get(first));
      load(first, wantPlay, false, lastIdx >= 0 && !wantPlay ? +(store.get('crmsn-descent-at') || 0) : 0);
      tether();
      requestAnimationFrame(measure);
    })
    .catch(() => { $('trackEmpty').hidden = false; $('catCount').textContent = 'the nets came up empty'; nowTitle.textContent = 'nothing came up'; });

  /* ======================================================================
     the loop
     ====================================================================== */
  let last = performance.now(), T = 0, cssL = -1, cssB = -1, raf = 0;
  const tCur = $('tCur'), tTime = $('tTime'), tFill = $('tFill');
  let lastSec = -1;
  function frame(now) {
    raf = 0;
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    T += dt * (reduced ? .35 : 1);
    listen(dt);
    ventKick *= Math.exp(-dt / .8);
    let bo = Medusa.center();
    if (!bo) bo = performance.now() - ptr.moved < 3000 && ptr.x > -1e3 ? [ptr.x, ptr.y] : [innerWidth / 2, innerHeight * .55];
    Medusa.frame(dt, T);
    Sea.frame(dt, T, bo, ventKick + M.bass * .6);
    Fx.frame(dt);
    Chain.frame(T);
    const lv = Math.round(M.level * 50) / 50, bt = Math.round(M.flash * 20) / 20;
    if (lv !== cssL) { cssL = lv; root.style.setProperty('--lvl', lv); }
    if (bt !== cssB) { cssB = bt; root.style.setProperty('--beat', bt); }
    if (current >= 0) {
      const sec = Math.floor(audio.currentTime || 0);
      if (sec !== lastSec) {
        lastSec = sec;
        tCur.textContent = tTime.textContent = fmt(sec);
        chainEl.setAttribute('aria-valuenow', String(sec)); chainEl.setAttribute('aria-valuetext', fmt(sec));
      }
      const D = audio.duration || tracks[current].duration || 0;
      tFill.style.width = (D ? audio.currentTime / D * 100 : 0) + '%';
    }
    if (!document.hidden) raf = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } });

  let rT = 0;
  addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(measure, 120); });
  if ('ResizeObserver' in window) new ResizeObserver(() => { clearTimeout(rT); rT = setTimeout(measure, 120); }).observe(document.querySelector('main'));
  measure();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { measure(); });
  raf = requestAnimationFrame(frame);
})();
