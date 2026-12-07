/* CRMSN — strings.
   One file: the player (tracks.json, collections, shuffle, keys, media session), the music's shape
   (viz/<file>.bin: 24 bands + level, and beats/<file>.json, both precomputed by discog.py), and the
   strings: 24 vibrating strings (a small wave simulation each) that the music shakes band by band and
   that you can strum, grab and pluck, with a plucked-string synth (Karplus–Strong) tuned to a pentatonic
   scale so whatever you play sits with the song. */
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
  const isUI = t => t && t.closest && t.closest('a, button, input, [role="slider"], .row, .top, .dock');

  /* ======================================================================
     the music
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
    if (v.getUint32(0) !== 0x43524d56) return null;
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
    const up = 1 - Math.exp(-dt / .035), down = 1 - Math.exp(-dt / .18);
    for (let i = 0; i < NB; i++) bands[i] += (tgt[i] - bands[i]) * (tgt[i] > bands[i] ? up : down);
    const L = lv || 0;
    M.level += (L - M.level) * (L > M.level ? up : down);
    const b = (tgt[0] + tgt[1] + tgt[2] + tgt[3] + tgt[4]) / 5;
    M.bass += (b - M.bass) * (b > M.bass ? up : down);
    M.bassAvg += (b - M.bassAvg) * (1 - Math.exp(-dt / .45));
    M.beatAge += dt; M.flash *= Math.exp(-dt / .18);
    if (!on) return;
    if (grid) {
      const i = beatIndex(audio.currentTime + .03);
      if (lastBeatIdx === null || Math.abs(i - lastBeatIdx) > 2) lastBeatIdx = i;
      else if (i > lastBeatIdx && i >= 0) { lastBeatIdx = i; fireBeat((((i - grid.bar) % 4 + 4) % 4 === 0 ? 1 : .65) * (.5 + M.bass * .8)); }
    } else if (b > .3 && b - M.bassAvg > .13 && M.beatAge > .3) fireBeat(.6 + b * .5);
  }

  /* ======================================================================
     the voice of the strings: Karplus–Strong plucks, a pentatonic scale, a little room
     ====================================================================== */
  const Voice = (() => {
    let ctx = null, master = null, on = store.get('crmsn-strings-sound') !== '0';
    const cache = new Map();
    const SCALE = [0, 3, 5, 7, 10];                 // minor pentatonic: nothing you play can clash much
    const freq = k => 65.41 * Math.pow(2, (12 * Math.floor(k / 5) + SCALE[k % 5]) / 12);
    function unlock() {
      if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      ctx = new AC();
      master = ctx.createGain(); master.gain.value = .55;
      const wet = ctx.createGain(); wet.gain.value = .32;
      const rev = ctx.createConvolver();
      const len = Math.floor(ctx.sampleRate * 2.6), ir = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
      rev.buffer = ir;
      master.connect(ctx.destination); master.connect(rev); rev.connect(wet); wet.connect(ctx.destination);
    }
    function buffer(k) {
      if (cache.has(k)) return cache.get(k);
      const sr = ctx.sampleRate, f = freq(k), n = Math.max(2, Math.round(sr / f)), len = Math.floor(sr * 2.4);
      const buf = ctx.createBuffer(1, len, sr), out = buf.getChannelData(0), ring = new Float32Array(n);
      let prev = 0;
      for (let i = 0; i < n; i++) { const r = Math.random() * 2 - 1; ring[i] = (r + prev) * .5; prev = r; }   // softened noise burst
      const decay = .9965 + .0028 * (1 - k / 23);
      let idx = 0, peak = 0;
      for (let i = 0; i < len; i++) {
        const nx = (idx + 1) % n, v = ring[idx];
        out[i] = v; peak = Math.max(peak, Math.abs(v));
        ring[idx] = (v + ring[nx]) * .5 * decay;
        idx = nx;
      }
      for (let i = 0; i < len; i++) out[i] /= peak || 1;
      cache.set(k, buf);
      return buf;
    }
    function pluck(k, vel, pan) {
      if (!on || !ctx || ctx.state !== 'running') return;
      const src = ctx.createBufferSource(); src.buffer = buffer(k);
      const g = ctx.createGain(); g.gain.value = clamp(vel, .05, 1) * .5;
      let node = g;
      if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1) * .7; g.connect(p); node = p; }
      src.connect(g); node.connect(master); src.start();
    }
    function set(v) { on = v; store.set('crmsn-strings-sound', v ? '1' : '0'); }
    return { unlock, pluck, set, get on() { return on; }, get ready() { return !!ctx && ctx.state === 'running'; } };
  })();
  ['pointerdown', 'keydown', 'touchend'].forEach(ev => addEventListener(ev, () => Voice.unlock(), { capture: true, passive: true }));
  const soundBtn = $('soundBtn');
  function syncSound() { soundBtn.setAttribute('aria-pressed', Voice.on ? 'true' : 'false'); $('soundLbl').textContent = 'strings: ' + (Voice.on ? 'on' : 'off'); }
  soundBtn.addEventListener('click', () => { Voice.set(!Voice.on); syncSound(); });
  syncSound();

  /* ======================================================================
     the strings
     ====================================================================== */
  const Harp = (() => {
    const cv = $('harp'), ctx = cv.getContext('2d');
    const N = NB, P = 40;
    const S = Array.from({ length: N }, (_, k) => {
      const u = k / (N - 1);
      return { k, u, d: new Float32Array(P), v: new Float32Array(P), K: lerp(55000, 300000, u), damp: lerp(1.1, 2.6, u),
        w: lerp(3.4, 1.1, u), mode: k < 6 ? 1 : k < 16 ? 2 : 3, hz: 5 + k * .55, cool: 0, ax: 0, ay: 0, bx: 0, by: 0, nx: 0, ny: 0, len: 1, energy: 0 };
    });
    let W = 1, H = 1, dpr = 1, T = 0;
    const music = new Float32Array(P);
    function size() {
      W = innerWidth; H = innerHeight; dpr = Math.min(2, devicePixelRatio || 1);
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const narrow = W < 700;
      S.forEach(s => {
        // a fan: wide on the left, gathering toward the right; bass at the bottom
        s.ax = -W * .02; s.ay = H * lerp(narrow ? .96 : .95, narrow ? .1 : .06, s.u);
        s.bx = W * 1.02; s.by = H * lerp(narrow ? .78 : .8, narrow ? .3 : .2, s.u);
        const dx = s.bx - s.ax, dy = s.by - s.ay; s.len = Math.hypot(dx, dy);
        s.nx = -dy / s.len; s.ny = dx / s.len;
      });
    }
    // where a point sits relative to string s: along it (t, 0–1) and across it (signed px, minus how far it's bent there)
    function rel(s, x, y) {
      const dx = s.bx - s.ax, dy = s.by - s.ay;
      const t = ((x - s.ax) * dx + (y - s.ay) * dy) / (s.len * s.len);
      const i = clamp(Math.round(t * (P - 1)), 0, P - 1);
      return { t, i, off: (x - s.ax) * s.nx + (y - s.ay) * s.ny - s.d[i] };
    }
    function bump(s, j, amp, width) {
      for (let i = 1; i < P - 1; i++) {
        const tri = i <= j ? i / Math.max(1, j) : (P - 1 - i) / Math.max(1, P - 1 - j);
        s.d[i] += amp * Math.pow(tri, width);
      }
    }
    const hooks = [];
    function pluck(k, i, amp, sound = true) {
      const s = S[k]; if (!s) return;
      const j = clamp(i, 2, P - 3);
      bump(s, j, amp, 1);
      if (sound) {
        Voice.pluck(k, Math.abs(amp) / 26, (j / (P - 1)) * 2 - 1);
        const x = lerp(s.ax, s.bx, j / (P - 1)), y = lerp(s.ay, s.by, j / (P - 1));
        hooks.forEach(f => f(x, y, k));
      }
    }
    // strum: every string the pointer crosses between two frames gets plucked
    const ptr = { x: -1, y: -1, has: false, t: 0 };
    let grab = null;
    function moved(x, y) {
      const now = performance.now();
      if (ptr.has && !grab) {
        const sp = Math.hypot(x - ptr.x, y - ptr.y) / Math.max(1, now - ptr.t) * 1000;
        for (const s of S) {
          const a = rel(s, ptr.x, ptr.y), b = rel(s, x, y);
          if (a.off * b.off < 0 && b.t > .01 && b.t < .99 && now > s.cool) {
            s.cool = now + 70;
            pluck(s.k, b.i, Math.sign(b.off) * clamp(sp / 70, 5, 30));
          }
        }
      }
      ptr.x = x; ptr.y = y; ptr.has = true; ptr.t = now;
      if (grab) {
        const s = S[grab.k], r = rel(s, x, y);
        grab.amp = clamp(r.off + s.d[grab.i], -170, 170);
      }
    }
    addEventListener('pointermove', e => moved(e.clientX, e.clientY), { passive: true });
    document.addEventListener('pointerleave', () => { ptr.has = false; });
    addEventListener('pointerdown', e => {
      ptr.x = e.clientX; ptr.y = e.clientY; ptr.has = true; ptr.t = performance.now();
      if (isUI(e.target)) return;
      // grab the nearest string, if you're close enough to one
      let best = null;
      for (const s of S) { const r = rel(s, e.clientX, e.clientY); if (r.t > .02 && r.t < .98 && Math.abs(r.off) < 22 && (!best || Math.abs(r.off) < Math.abs(best.off))) best = { k: s.k, i: clamp(r.i, 2, P - 3), off: r.off }; }
      if (best) { grab = { k: best.k, i: best.i, amp: best.off }; e.preventDefault(); }
    });
    const release = () => {
      if (!grab) return;
      const s = S[grab.k], g = grab; grab = null;
      Voice.pluck(g.k, Math.abs(g.amp) / 70 + .1, (g.i / (P - 1)) * 2 - 1);
      hooks.forEach(f => f(lerp(s.ax, s.bx, g.i / (P - 1)), lerp(s.ay, s.by, g.i / (P - 1)), g.k));
    };
    addEventListener('pointerup', release); addEventListener('pointercancel', release);
    // scrolling drags the wall past the strings: they shiver
    let lastScroll = scrollY;
    addEventListener('scroll', () => {
      const ds = scrollY - lastScroll; lastScroll = scrollY;
      if (reduced) return;
      const a = clamp(ds * .05, -4, 4);
      S.forEach(s => { s.v[(P / 2) | 0] += a * 40 * (1.2 - s.u); });
    }, { passive: true });
    // the beat hits the low strings hardest
    beatHooks.push(st => { if (reduced) return; S.forEach(s => { if (s.u < .45) bump(s, ((P - 1) * (.35 + .3 * Math.random())) | 0, st * 9 * (1 - s.u * 1.6) * (Math.random() < .5 ? -1 : 1), 1.4); }); });

    function step(dt) {
      T += dt;
      const SUB = Math.max(4, Math.ceil(dt * 720)), h = dt / SUB;    // small steps keep the stiff treble strings stable
      for (const s of S) {
        const d = s.d, v = s.v;
        if (grab && grab.k === s.k) {
          // held: the string is pulled into a straight-sided V toward the pointer
          for (let i = 0; i < P; i++) { const tri = i <= grab.i ? i / grab.i : (P - 1 - i) / (P - 1 - grab.i); d[i] += (grab.amp * tri - d[i]) * .5; v[i] = 0; }
          continue;
        }
        const damp = Math.exp(-h * s.damp);
        for (let n = 0; n < SUB; n++) {
          for (let i = 1; i < P - 1; i++) v[i] = (v[i] + s.K * (d[i - 1] + d[i + 1] - 2 * d[i]) * h) * damp;
          for (let i = 1; i < P - 1; i++) d[i] += v[i] * h;
        }
      }
    }
    function draw() {
      ctx.clearRect(0, 0, W, H);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const pts = new Float32Array(P * 2);
      for (const s of S) {
        // the music's own vibration, laid over the physics: each string shakes with its band
        const b = bands[s.k], amp = b * lerp(16, 6, s.u) * (reduced ? .3 : 1);
        let e = 0;
        for (let i = 0; i < P; i++) {
          const x = i / (P - 1);
          music[i] = amp * Math.sin(Math.PI * x * s.mode) * Math.sin(T * s.hz * 6.283 + s.k * 1.7);
          const off = s.d[i] + music[i]; e = Math.max(e, Math.abs(off));
          pts[i * 2] = lerp(s.ax, s.bx, x) + s.nx * off; pts[i * 2 + 1] = lerp(s.ay, s.by, x) + s.ny * off;
        }
        s.energy += (e - s.energy) * .3;
        const glow = clamp(s.energy / 22, 0, 1);
        const path = (ox, oy) => { ctx.beginPath(); ctx.moveTo(pts[0] + ox, pts[1] + oy); for (let i = 1; i < P; i++) ctx.lineTo(pts[i * 2] + ox, pts[i * 2 + 1] + oy); };
        // shadow on the wall
        path(7, 12); ctx.strokeStyle = `rgba(45,0,10,${(.22 + glow * .1).toFixed(3)})`; ctx.lineWidth = s.w + 2; ctx.stroke();
        if (glow > .05) { path(0, 0); ctx.strokeStyle = `rgba(255,240,220,${(glow * .16).toFixed(3)})`; ctx.lineWidth = s.w + 7; ctx.stroke(); }
        path(0, 0); ctx.strokeStyle = `rgba(245,232,214,${(.55 + glow * .45).toFixed(3)})`; ctx.lineWidth = s.w + glow * .8; ctx.stroke();
      }
      // pins at the ends
      ctx.fillStyle = 'rgba(245,232,214,.8)';
    }
    function frame(dt) { step(Math.min(dt, 1 / 30)); draw(); }
    return { size, frame, pluck, onPluck: f => hooks.push(f), S, P };
  })();

  // keys A S D F G H J K L pluck nine strings, low to high
  const KEYS = 'asdfghjkl', KEYSTR = [1, 4, 7, 9, 12, 14, 17, 20, 23];
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const i = KEYS.indexOf(e.key.toLowerCase());
    if (i >= 0) Harp.pluck(KEYSTR[i], (Harp.P * (.3 + Math.random() * .4)) | 0, (Math.random() < .5 ? -1 : 1) * 20);
  });

  // the outlined CRMSN fills in wherever a string is plucked behind it
  const letters = [...document.querySelectorAll('.title span')];
  Harp.onPluck((x, y) => {
    letters.forEach(l => {
      const r = l.getBoundingClientRect();
      if (x > r.left - 10 && x < r.right + 10 && y > r.top - 10 && y < r.bottom + 10) { l.classList.add('hit'); setTimeout(() => l.classList.remove('hit'), 90); }
    });
  });
  beatHooks.push(s => { if (s > .7 && !reduced) { const l = letters[(Math.random() * letters.length) | 0]; l.classList.add('hit'); setTimeout(() => l.classList.remove('hit'), 60); } });

  /* ======================================================================
     the seek bar: one more string. The played part is taut and bright; pluck it to jump there
     ====================================================================== */
  const Seek = (() => {
    const el = $('seek'), cv = $('seekCanvas'), ctx = cv.getContext('2d'), tip = $('seekTip');
    const P = 60, d = new Float32Array(P), v = new Float32Array(P);
    let W = 1, H = 1, visible = false, drag = false;
    new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(el);
    function size() { const r = el.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1); W = Math.max(1, r.width); H = Math.max(1, r.height); cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
    beatHooks.push(s => { if (!reduced) for (let i = 1; i < P - 1; i++) v[i] += Math.sin(Math.PI * i / (P - 1)) * s * 120; });
    const frac = e => { const r = el.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    function hit(f, amp) {
      const j = clamp(Math.round(f * (P - 1)), 2, P - 3);
      for (let i = 1; i < P - 1; i++) d[i] += amp * (i <= j ? i / j : (P - 1 - i) / (P - 1 - j));
      Voice.pluck(clamp(Math.round(f * 23), 0, 23), .45, f * 2 - 1);
    }
    el.addEventListener('pointermove', e => { const f = frac(e); tip.style.left = (f * 100) + '%'; tip.textContent = fmt(f * dur()); if (drag && dur()) audio.currentTime = f * dur(); });
    el.addEventListener('pointerdown', e => { if (!dur()) return; drag = true; el.classList.add('drag'); el.setPointerCapture(e.pointerId); const f = frac(e); audio.currentTime = f * dur(); hit(f, 22); });
    const end = () => { drag = false; el.classList.remove('drag'); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    function frame(dt, T) {
      if (!visible) return;
      const sub = Math.max(4, Math.ceil(Math.min(dt, 1 / 30) * 720)), h = Math.min(dt, 1 / 30) / sub, damp = Math.exp(-h * 2.2);
      for (let n = 0; n < sub; n++) {
        for (let i = 1; i < P - 1; i++) v[i] = (v[i] + 250000 * (d[i - 1] + d[i + 1] - 2 * d[i]) * h) * damp;
        for (let i = 1; i < P - 1; i++) d[i] += v[i] * h;
      }
      ctx.clearRect(0, 0, W, H);
      const D = dur(), f = D ? clamp(audio.currentTime / D, 0, 1) : 0, mid = H / 2, x0 = 4, x1 = W - 4;
      const y = i => mid + d[i] + M.level * 5 * Math.sin(Math.PI * i / (P - 1) * 3) * Math.sin(T * 40);
      const X = i => lerp(x0, x1, i / (P - 1));
      const cut = f * (P - 1);
      ctx.lineCap = 'round';
      ctx.beginPath(); for (let i = 0; i < P; i++) i ? ctx.lineTo(X(i) + 5, y(i) + 8) : ctx.moveTo(X(i) + 5, y(i) + 8);
      ctx.strokeStyle = 'rgba(45,0,10,.25)'; ctx.lineWidth = 3; ctx.stroke();
      ctx.beginPath(); for (let i = 0; i < P; i++) i ? ctx.lineTo(X(i), y(i)) : ctx.moveTo(X(i), y(i));
      ctx.strokeStyle = 'rgba(245,232,214,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(X(0), y(0));
      for (let i = 1; i <= Math.floor(cut); i++) ctx.lineTo(X(i), y(i));
      const ci = Math.min(P - 1, Math.floor(cut)), cj = Math.min(P - 1, ci + 1), ca = cut - ci, cx = lerp(X(ci), X(cj), ca), cy = lerp(y(ci), y(cj), ca);
      ctx.lineTo(cx, cy);
      ctx.strokeStyle = '#f5e8d6'; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.fillStyle = '#f5e8d6'; ctx.beginPath(); ctx.arc(cx, cy, 7 + M.flash * 4, 0, 6.283); ctx.fill();
      ctx.fillStyle = '#9e1029'; ctx.beginPath(); ctx.arc(cx, cy, 2.5, 0, 6.283); ctx.fill();
    }
    return { size, frame };
  })();

  /* ======================================================================
     the player
     ====================================================================== */
  let tracks = [], cols = [], current = -1, shuffle = false, wantPlay = false, errors = 0, started = false, tab = 0;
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
      c.name = c.album || (c.vis === 'private' ? c.artist + ' · private' : c.artist) || 'songs';
    });
  }
  const colsEl = $('cols'), listEl = $('list');
  function renderCols() {
    colsEl.innerHTML = '';
    cols.forEach((c, k) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'col'; b.setAttribute('role', 'tab'); b.dataset.k = k;
      b.textContent = c.name; const sm = document.createElement('small'); sm.textContent = c.items.length; b.appendChild(sm);
      b.addEventListener('click', () => { showCol(k); Harp.pluck((k * 5 + 3) % NB, (Harp.P / 2) | 0, 14); });
      colsEl.appendChild(b);
    });
  }
  function showCol(k) {
    tab = k;
    [...colsEl.children].forEach((b, i) => b.setAttribute('aria-selected', i === k ? 'true' : 'false'));
    listEl.innerHTML = '';
    cols[k].items.forEach((i, n) => {
      const t = tracks[i], li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.className = 'row'; b.dataset.i = i;
      b.innerHTML = '<span class="row-n"></span><span class="row-t"></span><span class="row-d"></span>';
      b.children[0].textContent = String(n + 1).padStart(2, '0'); b.children[1].textContent = t.title; b.children[2].textContent = fmt(t.duration);
      li.appendChild(b); listEl.appendChild(li);
    });
    mark();
  }
  listEl.addEventListener('click', e => { const b = e.target.closest('.row'); if (!b) return; const i = +b.dataset.i; if (i === current) toggle(); else load(i, true); });

  function mark() {
    body.classList.toggle('playing', playing());
    const lbl = playing() ? 'Pause' : 'Play';
    $('playBtn').setAttribute('aria-label', lbl); $('dockPlay').setAttribute('aria-label', lbl);
    listEl.querySelectorAll('.row').forEach(r => { const on = +r.dataset.i === current; r.classList.toggle('on', on); on ? r.setAttribute('aria-current', 'true') : r.removeAttribute('aria-current'); });
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing() ? 'playing' : 'paused';
    dock();
  }
  const dur = () => audio.duration || (current >= 0 ? tracks[current].duration : 0) || 0;
  const npTitle = $('npTitle');
  function setTitle(text) {
    npTitle.textContent = '';
    if (reduced) { npTitle.textContent = text; return; }
    text.split(/(\s+|_)/).forEach((w, k) => { if (!w) return; const s = document.createElement('span'); s.className = 'w'; s.textContent = w; s.style.animationDelay = (k * 50) + 'ms'; npTitle.appendChild(s); });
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
    $('npCol').textContent = c.name;
    $('npArtist').textContent = t.artist || '—';
    $('npPos').textContent = (c.items.indexOf(current) + 1) + ' of ' + c.items.length;
    $('npFile').textContent = (t.source || t.file).split('/').pop();
    $('dockTitle').textContent = t.title;
    $('tDur').textContent = fmt(t.duration); $('tCur').textContent = '0:00';
    $('seek').setAttribute('aria-valuemax', String(Math.round(t.duration || 0)));
    document.title = t.title + ' — CRMSN';
    store.set('crmsn-strings-last', t.file);
    loadViz(t.file); loadBeats(t.file);
    if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || 'CRMSN', album: c.name }); } catch (e) {} }
    if (autoplay) { started = true; audio.play().catch(() => {}); }
    if (tab !== colOf.get(current)) showCol(colOf.get(current)); else mark();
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
    $('shuffleBtn').setAttribute('aria-pressed', on ? 'true' : 'false'); store.set('crmsn-strings-shuffle', on ? '1' : '0');
  }
  // a strum across all the strings, low to high, as a song starts
  function strum() { if (reduced) return; for (let k = 0; k < NB; k++) setTimeout(() => Harp.pluck(k, (Harp.P * (.45 + .1 * Math.sin(k))) | 0, 12, false), k * 18); }
  $('playBtn').addEventListener('click', toggle);
  $('dockPlay').addEventListener('click', toggle);
  $('prevBtn').addEventListener('click', () => step(-1));
  $('nextBtn').addEventListener('click', () => step(1));
  $('shuffleBtn').addEventListener('click', () => setShuffle(!shuffle));
  const muteBtn = $('muteBtn');
  muteBtn.addEventListener('click', () => { audio.muted = !audio.muted; });
  audio.addEventListener('volumechange', () => muteBtn.setAttribute('aria-pressed', audio.muted ? 'true' : 'false'));
  $('goBtn').addEventListener('click', () => {
    if (!tracks.length) wantPlay = true; else if (current < 0) load(0, true); else if (!playing()) toggle();
    started = true;
    $('listen').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  });
  audio.addEventListener('play', strum);
  ['play', 'pause', 'ended'].forEach(ev => audio.addEventListener(ev, mark));
  audio.addEventListener('playing', () => { errors = 0; });
  audio.addEventListener('ended', () => step(1));
  audio.addEventListener('error', () => {
    if (!audio.src || current < 0) return;
    $('npPos').textContent = 'couldn\'t load this one' + (started && errors < 4 ? ', skipping…' : '');
    if (started && errors++ < 4) setTimeout(() => step(1), 1400);
  });
  addEventListener('pagehide', () => { if (current >= 0) store.set('crmsn-strings-at', String(Math.floor(audio.currentTime || 0))); });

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

  // the dock hides next to the big player, and on the wall before anything has played
  const dockEl = $('dock');
  let listenSeen = false, wallSeen = true;
  new IntersectionObserver(es => { listenSeen = es[0].isIntersecting; dock(); }, { threshold: .3 }).observe($('listen'));
  new IntersectionObserver(es => { wallSeen = es[0].intersectionRatio > .5; dock(); }, { threshold: [0, .5, 1] }).observe($('wall'));
  function dock() { dockEl.classList.toggle('away', !tracks.length || listenSeen || (wallSeen && !started && !playing())); }
  const navLinks = [...document.querySelectorAll('.nav a')], secs = ['listen', 'songs', 'about'].map($);
  function navOn() { let k = -1; secs.forEach((s, i) => { if (s.getBoundingClientRect().top < innerHeight * .45) k = i; }); navLinks.forEach((a, i) => a.classList.toggle('on', i === k)); }
  addEventListener('scroll', navOn, { passive: true });

  fetch('tracks.json', { cache: 'no-cache' })
    .then(r => r.json())
    .then(d => {
      tracks = (d.tracks || []).filter(t => t.url && t.title && !t.duplicate_of);
      if (!tracks.length) throw new Error('empty');
      group(); renderCols();
      $('sSongs').textContent = tracks.length; $('sCols').textContent = cols.length;
      $('sHours').textContent = (tracks.reduce((s, t) => s + (t.duration || 0), 0) / 3600).toFixed(1);
      Object.entries(d.sources || {}).forEach(([name, url]) => {
        const li = document.createElement('li'), a = document.createElement('a');
        a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = name + ' on soundcloud';
        li.appendChild(a); $('links').appendChild(li);
      });
      setShuffle(store.get('crmsn-strings-shuffle') === '1');
      const lastIdx = tracks.findIndex(t => t.file === store.get('crmsn-strings-last'));
      const first = lastIdx >= 0 ? lastIdx : cols[0].items[0];
      showCol(colOf.get(first));
      load(first, wantPlay, false, lastIdx >= 0 && !wantPlay ? +(store.get('crmsn-strings-at') || 0) : 0);
    })
    .catch(() => { $('none').hidden = false; setTitle('nothing loaded'); });

  /* ======================================================================
     the loop
     ====================================================================== */
  let last = performance.now(), raf = 0, cssL = -1, cssB = -1, lastSec = -1, T = 0;
  function frame(now) {
    raf = 0;
    const dt = Math.min(.05, (now - last) / 1000); last = now; T += dt;
    listen(dt);
    Harp.frame(dt);
    Seek.frame(dt, T);
    const lv = Math.round(M.level * 40) / 40, bt = Math.round(M.flash * 20) / 20;
    if (lv !== cssL) { cssL = lv; root.style.setProperty('--lvl', lv); }
    if (bt !== cssB) { cssB = bt; root.style.setProperty('--beat', bt); }
    if (current >= 0) {
      const sec = Math.floor(audio.currentTime || 0);
      if (sec !== lastSec) {
        lastSec = sec;
        $('tCur').textContent = fmt(sec); $('dockTime').textContent = fmt(sec);
        const sk = $('seek'); sk.setAttribute('aria-valuenow', String(sec)); sk.setAttribute('aria-valuetext', fmt(sec));
      }
    }
    if (!document.hidden) raf = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  function sizeAll() { Harp.size(); Seek.size(); }
  let rT = 0;
  addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(sizeAll, 100); });
  sizeAll(); navOn();
  raf = requestAnimationFrame(frame);
})();
