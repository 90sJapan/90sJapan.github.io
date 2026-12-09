/* =========================================================================
   CRMSN — the sketchbook.
   One file: the player (tracks.json, playlists, shuffle, keys), the music's
   analysis (viz/<file>.bin, precomputed by discog.py), and everything drawn
   by hand on top of it — the drawing machine, the pencil waveform, the ink
   that follows the cursor, the doodles you stamp on the paper and the
   watercolour that splashes on the beat.
   ========================================================================= */
(function () {
  'use strict';
  const root = document.documentElement;
  const $ = id => document.getElementById(id);
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const fmt = s => isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00';
  let raf = 0, last = 0;                            // the one animation loop (bottom of the file)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
  // "hold still": a switch on the page that stops everything moving (and Sumi) to save the phone's battery
  // and keep it from lagging. the music, the seek bars and the controls carry on as normal.
  let still = store.get('crmsn-still') === '1';
  const calm = () => reduced || still;
  root.classList.toggle('still', still);

  /* ---------- the hand: seeded jitter, so a line wobbles the same way until the next "frame" of the drawing ---------- */
  let seed = 1;
  function rnd() {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  const jit = r => (rnd() - 0.5) * 2 * r;
  let tick = 0;                                     // the drawing "boils" at ~7 fps, like hand-drawn animation
  if (!reduced) setInterval(() => { if (still) return; tick++; root.dataset.boil = String(tick % 3); }, 140);

  // a pencil line: two quick passes that never quite agree
  function sline(c, x1, y1, x2, y2, r) {
    r = r == null ? 1.4 : r;
    for (let p = 0; p < 2; p++) {
      c.moveTo(x1 + jit(r), y1 + jit(r));
      c.quadraticCurveTo((x1 + x2) / 2 + jit(r * 1.6), (y1 + y2) / 2 + jit(r * 1.6), x2 + jit(r), y2 + jit(r));
    }
  }
  // a hand-drawn circle: wobbly radius, starts and ends in slightly different places
  function scircle(c, x, y, rad, r, passes) {
    r = r == null ? rad * 0.05 : r;
    for (let p = 0; p < (passes || 2); p++) {
      const a0 = rnd() * 6.283, n = 14, over = 0.15 + rnd() * 0.25;
      for (let i = 0; i <= n; i++) {
        const a = a0 + (i / n) * (6.283 + over), rr = rad + jit(r);
        const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
        i ? c.lineTo(px, py) : c.moveTo(px, py);
      }
    }
  }

  /* ---------- crayons: pencil grey until the music plays, then colour ---------- */
  const CRAYONS = [[239, 59, 44], [47, 98, 255], [255, 194, 26], [20, 163, 127], [255, 79, 160], [255, 138, 31]];
  const GREYS = CRAYONS.map(c => { const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; const v = l * 0.62 + 50; return [v, v, v]; });
  let colorAmt = 0, colorTarget = 0;
  function crayon(i, a) {
    i = ((i % 6) + 6) % 6;
    const c = CRAYONS[i], g = GREYS[i], u = colorAmt;
    return 'rgba(' + ((g[0] + (c[0] - g[0]) * u) | 0) + ',' + ((g[1] + (c[1] - g[1]) * u) | 0) + ',' + ((g[2] + (c[2] - g[2]) * u) | 0) + ',' + (a == null ? 1 : a).toFixed(3) + ')';
  }
  const INK = a => 'rgba(29,27,26,' + (a == null ? 1 : a).toFixed(3) + ')';
  const PAPER = '#fffdf6';
  const lerp = (a, b, u) => a + (b - a) * u;

  const CRAYON_MODES = ['auto', 'on', 'off'];
  let crayonMode = CRAYON_MODES.includes(store.get('crmsn-crayons')) ? store.get('crmsn-crayons') : 'auto';
  function syncColor() {
    const on = crayonMode === 'on' || (crayonMode === 'auto' && playing());
    root.classList.toggle('in-color', on);
    colorTarget = on ? 1 : 0;
    $('crayonName').textContent = { auto: 'auto', on: 'colour', off: 'pencil' }[crayonMode];
    $('crayonBtn').setAttribute('aria-label', 'Colour: ' + { auto: 'follows the music', on: 'always on', off: 'pencil only' }[crayonMode]);
    kick();
  }
  function syncStill() {
    root.classList.toggle('still', still);
    if (still) root.dataset.boil = '0';
    $('stillName').textContent = still ? 'resume motion' : 'pause motion';
    $('stillBtn').setAttribute('aria-pressed', still ? 'true' : 'false');
    kick();
  }
  $('stillBtn').addEventListener('click', () => { still = !still; store.set('crmsn-still', still ? '1' : '0'); syncStill(); });
  $('crayonBtn').addEventListener('click', () => {
    crayonMode = CRAYON_MODES[(CRAYON_MODES.indexOf(crayonMode) + 1) % 3];
    store.set('crmsn-crayons', crayonMode); syncColor();
  });

  /* ---------- the music's shape: viz/<file>.bin (24 bands + tone + level, ~16 fps) ---------- */
  const audio = $('audio');
  const playing = () => !audio.paused && !audio.ended;
  const N = 24;
  const cur = new Float32Array(N), peak = new Float32Array(N), peakV = new Float32Array(N), tgt = new Float32Array(N);
  let data = null, fetchCtl = null, tone = 0.35, level = 0, energy = 0, bass = 0, bassAvg = 0, clock = 0;
  const vizCache = new Map();
  function parse(buf) {
    if (buf.byteLength < 16) return null;
    const v = new DataView(buf);
    if (v.getUint32(0) !== 0x43524d56) return null;   // 'CRMV'
    const fps = v.getUint8(5), bands = v.getUint8(6), stride = bands + v.getUint8(7), n = v.getUint32(8, true);
    if (buf.byteLength < 16 + n * stride) return null;
    return { fps, bands, stride, n, frames: new Uint8Array(buf, 16, n * stride) };
  }
  /* ---------- the beat map: beats/<file>.json (tempo, beat grid, which beat starts the bar), made by discog.py.
     Everything that moves in time with the music (the drawing machine's pens, Sumi) reads the beat from here,
     straight from the playback position, so nothing drifts and seeking can't put anything off the beat. ---------- */
  let grid = null, gridFile = '';
  function loadBeats(file) {
    grid = null; gridFile = file;
    fetch('beats/' + encodeURIComponent(file) + '.json')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d || gridFile !== file || !d.beats || d.beats.length < 4) return;
        grid = { bar: d.bar | 0, bpm: d.bpm, period: 60 / d.bpm, beats: steady(Float64Array.from(d.beats, x => x / 1000)) };
        kick();
      })
      .catch(() => {});
  }
  function steady(b) {                                  // iron out beat-to-beat wobble: each beat = a line fit through its 9 neighbours
    const n = b.length, out = new Float64Array(n), R = 4;
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - R), hi = Math.min(n - 1, i + R);
      let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
      for (let j = lo; j <= hi; j++) { sx += j; sy += b[j]; sxx += j * j; sxy += j * b[j]; m++; }
      const den = m * sxx - sx * sx, slope = den ? (m * sxy - sx * sy) / den : 0;
      out[i] = (sy - slope * sx) / m + slope * i;
    }
    for (let i = 1; i < n; i++) if (out[i] <= out[i - 1]) out[i] = out[i - 1] + 1e-3;
    return out;
  }
  // beats since the first downbeat at song time t (fractional; whole numbers are beats, multiples of 4 are bar starts)
  function beatAt(t) {
    if (!grid) return null;
    const b = grid.beats, n = b.length;
    let lo = 0, hi = n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m + 1; else hi = m; }
    const i = lo - 1;
    const x = i < 0 ? (t - b[0]) / grid.period : i >= n - 1 ? n - 1 + (t - b[n - 1]) / grid.period : i + (t - b[i]) / (b[i + 1] - b[i]);
    return x - grid.bar;
  }
  // the drawings' clock: the song's beat when there's a map, otherwise a steady 120 bpm so they still keep time
  let beatNow = 0, freeBeat = 0;
  function tickBeat(dt) {
    const b = playing() ? beatAt(audio.currentTime + 0.03) : null;
    if (b !== null) { beatNow = b; freeBeat = b; }
    else { freeBeat += dt * (playing() ? 2 : 0.5); beatNow = freeBeat; }
  }

  function loadViz(t) {
    loadBeats(t.file);
    if (fetchCtl) fetchCtl.abort();
    data = null; $('vizHint').hidden = true;
    const key = t.file;
    const done = d => { data = d; $('vizHint').hidden = !!d; wave.build(); wave.draw(); kick(); };
    if (vizCache.has(key)) return done(vizCache.get(key));
    wave.build(); wave.draw();
    fetchCtl = new AbortController();
    fetch('viz/' + encodeURIComponent(key) + '.bin', { signal: fetchCtl.signal })
      .then(r => r.ok ? r.arrayBuffer() : null)
      .then(buf => { const d = buf ? parse(buf) : null; vizCache.set(key, d); if (audio.dataset.file === key) done(d); })
      .catch(() => {});
  }
  function sample(t) {
    if (!data) { tgt.fill(0); return { tone: null, level: 0 }; }
    const x = t * data.fps, f0 = clamp(Math.floor(x), 0, data.n - 1), f1 = Math.min(f0 + 1, data.n - 1), a = clamp(x - f0, 0, 1);
    const fr = data.frames, s = data.stride, o0 = f0 * s, o1 = f1 * s;
    for (let i = 0; i < N; i++) {
      const b = (i * data.bands / N) | 0;
      const raw = (fr[o0 + b] + (fr[o1 + b] - fr[o0 + b]) * a) / 255;
      tgt[i] = Math.pow(clamp((raw - 0.3) / 0.7, 0, 1), 1.3);
    }
    const tn = (fr[o0 + data.bands] + (fr[o1 + data.bands] - fr[o0 + data.bands]) * a) / 255;
    const lv = (fr[o0 + data.bands + 1] + (fr[o1 + data.bands + 1] - fr[o0 + data.bands + 1]) * a) / 255;
    return { tone: tn, level: Math.pow(clamp((lv - 0.25) / 0.75, 0, 1), 1.2) };
  }
  let lastBeat = 0;
  function listen(dt, now) {
    const on = playing();
    const s = on ? sample(audio.currentTime) : { tone: null, level: 0 };
    if (!on) tgt.fill(0);
    const up = 1 - Math.exp(-dt / 0.045), down = 1 - Math.exp(-dt / 0.16);
    energy = 0;
    for (let i = 0; i < N; i++) {
      const v = tgt[i];
      cur[i] += (v - cur[i]) * (v > cur[i] ? up : down);
      if (cur[i] >= peak[i]) { peak[i] = cur[i]; peakV[i] = 0; }
      else { peakV[i] += 2.4 * dt; peak[i] = Math.max(cur[i], peak[i] - peakV[i] * dt); }
      energy += cur[i];
    }
    energy /= N;
    level += (s.level - level) * (s.level > level ? up : down);
    if (s.tone !== null && s.level > 0.06) tone += (s.tone - tone) * (1 - Math.exp(-dt / 0.6));
    // a beat: the low end jumps well above where it's been sitting
    const b = (tgt[0] + tgt[1] + tgt[2] + tgt[3] + tgt[4]) / 5;
    bass = b; bassAvg += (b - bassAvg) * (1 - Math.exp(-dt / 0.45));
    if (on && b > 0.3 && b - bassAvg > 0.13 && now - lastBeat > 300) { lastBeat = now; onBeat(b); }
    clock += dt;
  }

  /* ---------- the paper layers: watercolour (behind) and the pen trail (on top) ---------- */
  const layers = {};
  ['splash', 'ink'].forEach(id => { const c = $(id); layers[id] = { c, ctx: c.getContext('2d'), W: 0, H: 0 }; });
  function sizeLayers() {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    for (const k in layers) {
      const L = layers[k]; L.W = innerWidth; L.H = innerHeight;
      L.c.width = Math.round(L.W * dpr); L.c.height = Math.round(L.H * dpr); L.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }
  sizeLayers(); addEventListener('resize', sizeLayers);

  const beatHooks = [];
  let splashDirty = false, flash = 0, boltFrom = 0, lastSplash = 0;
  function onBeat(strength) {
    flash = 1; boltFrom = Math.floor(Math.random() * 6); beatHooks.forEach(f => f(strength));
    const now = performance.now();
    if (calm() || now - lastSplash < 1000) return;
    lastSplash = now;
    // a watercolour bloom somewhere on the page: several thin, ragged washes stacked up
    const L = layers.splash, x = Math.random() * L.W, y = Math.random() * L.H;
    const R = (50 + Math.random() * 110) * (0.7 + strength), col = Math.floor(Math.random() * 6);
    const ctx = L.ctx; seed = (Math.random() * 1e9) | 0;
    for (let layer = 0; layer < 6; layer++) {
      ctx.beginPath();
      const n = 22, rr = R * (0.72 + layer * 0.07);
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * 6.283, d = rr * (0.78 + jit(0.22));
        const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d * 0.86;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = crayon(col, colorAmt > 0.3 ? 0.055 : 0.03); ctx.fill();
    }
    ctx.lineWidth = 1.2; ctx.strokeStyle = crayon(col, colorAmt > 0.3 ? 0.18 : 0.08); ctx.stroke();   // the dried edge
    // a few flicked drops
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * 6.283, d = R * (1.1 + Math.random() * 0.8);
      ctx.beginPath(); ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 2 + Math.random() * 5, 0, 6.283);
      ctx.fillStyle = crayon(col, 0.14); ctx.fill();
    }
    splashDirty = true;
  }
  function fadeSplash(dt) {
    if (!splashDirty) return;
    const L = layers.splash, ctx = L.ctx;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,' + Math.min(1, dt * 0.3).toFixed(4) + ')'; ctx.fillRect(0, 0, L.W, L.H);
    ctx.globalCompositeOperation = 'source-over';
  }

  // the pen that follows the mouse
  const trail = [];
  let trailDirty = false;
  if (!reduced) addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || still) return;
    trail.push({ x: e.clientX, y: e.clientY, t: performance.now() });
    if (trail.length > 80) trail.shift();
    kick();
  }, { passive: true });
  function drawTrail(now) {
    while (trail.length && now - trail[0].t > 650) trail.shift();
    const L = layers.ink, ctx = L.ctx;
    if (!trail.length && !trailDirty) return;
    ctx.clearRect(0, 0, L.W, L.H); trailDirty = trail.length > 1;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1], b = trail[i], age = (now - b.t) / 650;
      const sp = Math.hypot(b.x - a.x, b.y - a.y);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.lineWidth = clamp(3.2 - sp * 0.06, 0.8, 3.2) * (1 - age * 0.6);
      ctx.strokeStyle = colorAmt > 0.05 ? crayon(Math.floor(tone * 6 + i / 25), (1 - age) * 0.9) : INK((1 - age) * 0.75);
      ctx.stroke();
    }
  }

  /* ---------- stamps: click the bare paper and a doodle draws itself there ---------- */
  const DOODLES = [
    ['M50 8 L61 38 L94 39 L68 59 L78 92 L50 72 L22 92 L32 59 L6 39 L39 38 Z'],
    ['M50 50 c 0 -6, 8 -6, 8 0 c 0 10, -16 10, -16 0 c 0 -16, 24 -16, 24 0 c 0 22, -32 22, -32 0 c 0 -28, 40 -28, 40 0'],
    ['M50 84 C 20 62, 6 44, 16 26 C 26 10, 46 16, 50 32 C 54 16, 74 10, 84 26 C 94 44, 80 62, 50 84 Z'],
    ['M58 6 L30 52 L50 52 L40 94 L74 40 L54 40 L66 6 Z'],
    ['M38 78 V 22 L 78 12 V 68', 'M26 78 a 12 9 -20 1 0 24 0 a 12 9 -20 1 0 -24 0 M66 68 a 12 9 -20 1 0 24 0 a 12 9 -20 1 0 -24 0'],
    ['M50 50 C 30 20, 70 20, 50 50 C 80 30, 80 70, 50 50 C 70 80, 30 80, 50 50 C 20 70, 20 30, 50 50 Z', 'M50 56 C 54 70, 46 84, 50 98 M50 80 C 60 74, 66 76, 70 70'],
    ['M50 34 C 60 34, 66 42, 66 50 C 66 60, 58 66, 50 66 C 40 66, 34 58, 34 50 C 34 40, 42 34, 52 35', 'M50 6 V 22 M50 78 V 94 M6 50 H 22 M78 50 H 94 M19 19 l 11 11 M70 70 l 11 11 M19 81 l 11 -11 M70 30 l 11 -11'],
    ['M24 66 C 8 66, 8 44, 26 44 C 26 24, 52 20, 58 38 C 66 26, 90 32, 84 52 C 96 56, 92 72, 78 70 Z', 'M34 78 l -4 10 M54 78 l -4 10 M74 78 l -4 10'],
    ['M8 50 C 30 20, 70 20, 92 50 C 70 80, 30 80, 8 50 Z', 'M50 38 C 58 38, 62 44, 62 50 C 62 58, 56 62, 50 62 C 42 62, 38 56, 38 50 C 38 43, 44 38, 52 39 M48 48 l 4 4'],
    ['M6 50 C 18 20, 30 80, 42 50 S 66 20, 78 50 S 94 70, 96 50'],
    ['M20 20 L 80 80 M80 20 L 20 80 M50 10 V 90 M10 50 H 90'],
    ['M30 30 C 30 18, 46 14, 50 26 C 54 14, 70 18, 70 30 M22 52 C 30 76, 70 76, 78 52 Z', 'M40 40 v 2 M60 40 v 2'],
  ];
  const stamps = $('stamps');
  document.addEventListener('click', e => {
    if (e.button !== 0 || e.target.closest('button, a, canvas, .card, .sumi, .tape, .tabs, .note, [role="slider"], .turntable, .doodle, .title')) return;
    if (window.getSelection && String(window.getSelection())) return;
    stamp(e.pageX, e.pageY);
    if (playing()) onBeat(0.5);
  });
  function stamp(px, py, which, size) {
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    size = size || 46 + Math.random() * 70;
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('width', size); svg.setAttribute('height', size);
    svg.classList.add('stamp', 'boil');
    svg.style.left = px + 'px'; svg.style.top = py + 'px';
    svg.style.setProperty('--r', ((Math.random() - 0.5) * 50).toFixed(1) + 'deg');
    if (colorAmt > 0.3) svg.style.setProperty('--sc', crayon(Math.floor(Math.random() * 6)));
    DOODLES[which == null ? Math.floor(Math.random() * DOODLES.length) : which].forEach(d => {
      const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('pathLength', '1'); svg.appendChild(p);
    });
    stamps.appendChild(svg);
    while (stamps.children.length > 30) stamps.firstChild.remove();
    setTimeout(() => svg.remove(), 5400);
  }

  /* ---------- dragging along a seek bar, without stealing swipes ----------
     a mouse scrubs the moment it presses. a finger only scrubs once it's clearly sliding sideways, or on a quick
     tap; a swipe up or down (scrolling, or the iPhone's swipe home) is let go untouched, and a cancelled touch
     never seeks -- it used to, which is how going home skipped the song. */
  function scrubGesture(el, frac, on) {
    let id = null, x0 = 0, y0 = 0, t0 = 0, live = false;
    const grab = () => { try { el.setPointerCapture(id); } catch (err) {} };
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !on.ok()) return;
      id = e.pointerId; x0 = e.clientX; y0 = e.clientY; t0 = performance.now();
      live = e.pointerType !== 'touch';
      if (live) { e.preventDefault(); grab(); on.move(frac(e)); }
    });
    el.addEventListener('pointermove', e => {
      if (e.pointerId !== id) return;
      if (!live) {
        const dx = Math.abs(e.clientX - x0), dy = Math.abs(e.clientY - y0);
        if (dy > 8 && dy >= dx) { id = null; return; }          // up or down: not ours
        if (dx < 10) return;
        live = true; grab();
      }
      on.move(frac(e));
    });
    el.addEventListener('pointerup', e => {
      if (e.pointerId !== id) return;
      id = null;
      if (live) { live = false; return on.end(); }
      const tap = Math.abs(e.clientX - x0) < 10 && Math.abs(e.clientY - y0) < 10;
      if (tap && performance.now() - t0 < 450) { on.move(frac(e)); on.end(); }   // a tap: jump there
    });
    el.addEventListener('pointercancel', e => {
      if (e.pointerId !== id) return;
      id = null; if (live) { live = false; on.cancel(); }
    });
  }

  /* ---------- the pencil waveform: also the seek bar ---------- */
  const wave = (function () {
    const el = $('wave'), ctx = el.getContext('2d');
    let W = 0, H = 0, bars = null, hover = -1, scrub = -1;
    const PITCH = 4;
    const dur = () => isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (track() && track().duration) || 0;
    function build() {
      const n = Math.max(1, Math.floor(W / PITCH)), out = new Float32Array(n);
      if (!data) { for (let i = 0; i < n; i++) out[i] = 0.18 + 0.06 * Math.sin(i * 0.7); bars = out; return; }
      const fr = data.frames, s = data.stride, L = data.bands + 1, per = data.n / n;
      let mx = 0.001;
      for (let i = 0; i < n; i++) {
        const a = Math.floor(i * per), b = Math.min(data.n, Math.max(a + 1, Math.floor((i + 1) * per)));
        let lv = 0; for (let f = a; f < b; f++) if (fr[f * s + L] > lv) lv = fr[f * s + L];
        out[i] = Math.pow(10, -1.5 * (1 - lv / 255)); if (out[i] > mx) mx = out[i];
      }
      for (let i = 0; i < n; i++) out[i] /= mx;
      bars = out;
    }
    function draw() {
      if (!W || !bars) return;
      ctx.clearRect(0, 0, W, H);
      const d = dur(), pos = scrub >= 0 ? scrub : d ? clamp(audio.currentTime / d, 0, 1) : 0;
      const px = pos * W, hx = hover >= 0 ? hover * W : -1, mid = H / 2, k = bookOf(current);
      ctx.lineCap = 'round';
      for (let i = 0; i < bars.length; i++) {
        seed = i * 9973 + 17;                        // fixed per bar: the waveform is drawn once, it doesn't boil
        const x = i * PITCH + 2, h = Math.max(2, bars[i] * (mid - 6));
        const played = x <= px, hov = hx >= 0 && x > Math.min(px, hx) && x <= Math.max(px, hx);
        ctx.beginPath(); sline(ctx, x, mid - h, x + jit(1), mid + h, 0.8);
        ctx.lineWidth = played ? 2.6 : 1.3;
        ctx.strokeStyle = played ? crayon(k) : hov ? INK(0.6) : INK(0.32);
        ctx.stroke();
      }
      // the baseline, ruled by hand
      seed = 4242; ctx.beginPath(); sline(ctx, 0, mid, W, mid, 1); ctx.lineWidth = 1; ctx.strokeStyle = INK(0.35); ctx.stroke();
      if (d) {                                      // the playhead: a pencil standing on the line
        const x = Math.round(px);
        ctx.beginPath(); ctx.moveTo(x, 6); ctx.lineTo(x, H - 4); ctx.lineWidth = 2; ctx.strokeStyle = INK(0.9); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - 6, 0); ctx.lineTo(x + 6, 0); ctx.lineTo(x, 10); ctx.closePath();
        ctx.fillStyle = crayon(2); ctx.fill(); ctx.lineWidth = 1.5; ctx.stroke();
      }
    }
    function resize() {
      const r = el.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
      el.width = Math.round(W * dpr); el.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      build(); draw();
    }
    new ResizeObserver(resize).observe(el);
    const at = e => clamp((e.clientX - el.getBoundingClientRect().left) / W, 0, 1);
    const scrubTo = f => { scrub = f; $('timeCur').textContent = $('tapeCur').textContent = fmt(f * dur()); draw(); };
    scrubGesture(el, at, {
      ok: () => !!dur(), move: scrubTo,
      end: () => { const f = scrub; scrub = -1; if (dur()) audio.currentTime = f * dur(); draw(); },
      cancel: () => { scrub = -1; $('timeCur').textContent = fmt(audio.currentTime); draw(); }
    });
    el.addEventListener('pointermove', e => { if (scrub < 0 && e.pointerType === 'mouse') { hover = at(e); draw(); } });
    el.addEventListener('pointerleave', () => { hover = -1; draw(); });
    el.addEventListener('keydown', e => {
      const d = dur(); if (!d) return;
      const jump = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -30, PageUp: 30 }[e.key];
      if (jump !== undefined) audio.currentTime = clamp(audio.currentTime + jump, 0, d);
      else if (e.key === 'Home') audio.currentTime = 0;
      else if (e.key === 'End') audio.currentTime = d;
      else return;
      e.preventDefault(); draw();
    });
    return { build, draw, scrubbing: () => scrub >= 0 };
  })();

  /* ---------- the drawing machine: the music draws itself ---------- */
  const machine = (function () {
    const el = $('viz'), ctx = el.getContext('2d'), modesEl = $('vizModes');
    let W = 0, H = 0, inView = false;
    const MODES = [
      { id: 'sun', name: 'crayon sun' },
      { id: 'plotter', name: 'pen plotter' },
      { id: 'garden', name: 'wildflowers' },
      { id: 'spiro', name: 'ink spiral' },
    ];
    let mode = MODES.some(m => m.id === store.get('crmsn-sketch-viz')) ? store.get('crmsn-sketch-viz') : 'sun';
    let spiro = { th: 0, x: null, y: null };

    function paper(a) { ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = a == null ? PAPER : 'rgba(255,253,246,' + a + ')'; ctx.fillRect(0, 0, W, H); }
    function band(k, per) { let g = 0; for (let i = k * per; i < k * per + per; i++) g += cur[i]; return g / per; }
    function words(text, x, y, size) {
      ctx.font = '600 ' + size + 'px Caveat, cursive'; ctx.textAlign = 'center'; ctx.fillStyle = INK(0.55); ctx.fillText(text, x, y);
    }

    // the crayon sun: every band of the music is a ray (low notes at the top, high at the bottom, mirrored
    // left and right), drawn longer the louder it is, with a tick where it last peaked. The sun itself
    // swells on each beat and glows warmer the brighter the song sounds.
    function sun() {
      paper();
      const on = playing(), b = beatNow, f = b - Math.floor(b);
      const cx = W / 2, cy = H * 0.47, M = Math.min(W, H * 1.15);
      const pulse = on ? Math.exp(-f * 5) * (0.35 + bass * 0.65) : 0;
      const core = M * (0.1 + level * 0.03 + pulse * 0.035), inner = core + M * 0.035, reach = M * 0.36;
      seed = tick * 17;
      ctx.lineCap = 'round';
      for (let side = -1; side <= 1; side += 2) for (let i = 0; i < N; i++) {
        const a = -Math.PI / 2 + side * (i + 0.5) / N * Math.PI, ca = Math.cos(a), sa = Math.sin(a);
        const len = M * 0.015 + cur[i] * reach, pk = inner + M * 0.015 + peak[i] * reach + 5;
        ctx.beginPath(); sline(ctx, cx + ca * inner, cy + sa * inner, cx + ca * (inner + len), cy + sa * (inner + len), 1.2);
        ctx.lineWidth = 2 + cur[i] * 5; ctx.strokeStyle = on ? crayon(Math.floor(i / 4), 0.5 + cur[i] * 0.5) : INK(0.4); ctx.stroke();
        if (on && peak[i] > 0.04) {                  // where the ray last reached, falling back slowly
          ctx.beginPath(); sline(ctx, cx + ca * pk - sa * 4, cy + sa * pk + ca * 4, cx + ca * pk + sa * 4, cy + sa * pk - ca * 4, 0.6);
          ctx.lineWidth = 1.6; ctx.strokeStyle = INK(0.7); ctx.stroke();
        }
      }
      // the sun: yellow going orange-red as the sound gets brighter, a hand-drawn outline round it
      ctx.beginPath(); scircle(ctx, cx, cy, core, core * 0.04, 1);
      ctx.fillStyle = crayon(tone > 0.55 ? 5 : 2, 0.5 + level * 0.4); ctx.fill();
      if (tone > 0.7) { ctx.fillStyle = crayon(0, (tone - 0.7) * 1.5); ctx.fill(); }
      ctx.beginPath(); scircle(ctx, cx, cy, core, core * 0.05, 2); ctx.lineWidth = 2; ctx.strokeStyle = INK(0.85); ctx.stroke();
      ctx.font = '600 ' + Math.max(18, H * 0.05) + 'px Caveat, cursive'; ctx.textAlign = 'left'; ctx.fillStyle = INK(0.55);
      ctx.fillText(!on ? 'press play and the sun comes up' : grid ? Math.round(grid.bpm) + ' bpm · beat ' + ((((Math.floor(b) % 4) + 4) % 4) + 1) + ' of 4' : 'keeping time at 120 bpm', 16, H - 16);
    }

    // a pen plotter on beat paper: the paper moves a fixed distance per beat, so every beat has its own ruled
    // line (bars get a heavier one, numbered), and the pen kicks on each beat and dips on 2 and 4
    const trace = []; let plotPrev = null;
    function plotter() {
      paper();
      const mid = H * 0.5, pen = W * 0.82, PXB = clamp(W / 9, 46, 120), on = playing(), b = beatNow;
      if (plotPrev === null || b < plotPrev - 0.25 || b - plotPrev > 8) trace.length = 0;
      plotPrev = b;
      const X = bb => pen - (b - bb) * PXB;
      ctx.font = '600 ' + Math.max(15, H * 0.035) + 'px Caveat, cursive'; ctx.textAlign = 'center';
      for (let k = Math.ceil(b - pen / PXB); k <= Math.floor(b + (W - pen) / PXB); k++) {
        const x = X(k), barLine = ((k % 4) + 4) % 4 === 0;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H);
        ctx.lineWidth = barLine ? 2 : 1; ctx.strokeStyle = barLine ? crayon(3, 0.5) : crayon(3, 0.2); ctx.stroke();
        if (barLine && grid && on) { ctx.fillStyle = INK(0.45); ctx.fillText(String(Math.floor(k / 4) + 1), x, 22); }
      }
      ctx.beginPath(); for (let y = mid % 40; y < H; y += 40) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.lineWidth = 1; ctx.strokeStyle = crayon(3, 0.12); ctx.stroke();
      // where the pen is: a kick on each beat that rings out, a dip on 2 and 4, the hats as a fine shiver
      const f = b - Math.floor(b), beatIdx = ((Math.floor(b) % 4) + 4) % 4;
      let hi = 0; for (let i = 16; i < N; i++) hi += cur[i]; hi /= (N - 16);
      const A = on ? clamp(0.18 + bass * 0.55 + level * 0.35, 0, 1) : 0.03;
      let v = A * Math.exp(-f * 6) * Math.cos(f * 2 * Math.PI * 2.5);
      if (beatIdx % 2 === 1) v -= A * 0.55 * Math.exp(-f * 9) * Math.sin(Math.min(1, f * 4) * Math.PI);
      if (f > 0.5) v += hi * 0.18 * Math.exp(-(f - 0.5) * 12) * Math.cos((f - 0.5) * 40);
      v += Math.sin(clock * 53) * hi * 0.03;
      v = clamp(v, -1, 1);
      trace.push([b, v]);
      while (trace.length && X(trace[0][0]) < -10) trace.shift();
      const amp = H * 0.4;
      ctx.beginPath();
      trace.forEach((p, i) => { const x = X(p[0]), y = mid - p[1] * amp; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.strokeStyle = INK(0.9); ctx.stroke();
      ctx.beginPath();                                // the big swings get gone over again in red
      for (let i = 1; i < trace.length; i++) {
        if (Math.abs(trace[i][1]) < 0.35) continue;
        ctx.moveTo(X(trace[i - 1][0]), mid - trace[i - 1][1] * amp); ctx.lineTo(X(trace[i][0]), mid - trace[i][1] * amp);
      }
      ctx.lineWidth = 4; ctx.strokeStyle = crayon(0, 0.7); ctx.stroke();
      const py = mid - v * amp;                       // the pen on its arm
      seed = tick * 7;
      ctx.beginPath(); sline(ctx, pen, py, W * 0.98, py - 30, 1.2); ctx.lineWidth = 3; ctx.strokeStyle = INK(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pen, py); ctx.lineTo(pen + 16, py - 9); ctx.lineTo(pen + 12, py - 16); ctx.closePath();
      ctx.fillStyle = crayon(0); ctx.fill(); ctx.lineWidth = 1.5; ctx.stroke();
      ctx.font = '600 ' + Math.max(18, H * 0.05) + 'px Caveat, cursive'; ctx.textAlign = 'left'; ctx.fillStyle = INK(0.55);
      ctx.fillText(!on ? 'pen resting' : grid ? Math.round(grid.bpm) + ' bpm · bar ' + (Math.floor(b / 4) + 1) + ', beat ' + (beatIdx + 1) : 'keeping time at 120 bpm', 16, H - 16);
    }

    function garden() {
      paper();
      const ground = H * 0.88, gap = W / (N + 1);
      seed = tick * 31;
      ctx.beginPath(); sline(ctx, 0, ground, W, ground, 2); ctx.lineWidth = 1.8; ctx.strokeStyle = INK(0.85); ctx.stroke();
      for (let i = 0; i < N; i++) {
        seed = tick * 31 + i * 101;
        const bx = gap * (i + 1), hgt = H * (0.1 + cur[i] * 0.62 + (i % 3) * 0.02);
        const sway = Math.sin(clock * 1.4 + i * 0.6) * (4 + level * 26);
        const tx = bx + sway, ty = ground - hgt;
        // stem and a leaf
        ctx.beginPath(); ctx.moveTo(bx, ground); ctx.quadraticCurveTo(bx + jit(3), ground - hgt * 0.5, tx, ty);
        ctx.lineWidth = 2; ctx.strokeStyle = crayon(3, 0.95); ctx.stroke();
        const lx = bx + sway * 0.4, ly = ground - hgt * 0.4, side = i % 2 ? 1 : -1;
        ctx.beginPath(); ctx.moveTo(lx, ly); ctx.quadraticCurveTo(lx + side * 14, ly - 14, lx + side * 22, ly - 4); ctx.quadraticCurveTo(lx + side * 12, ly + 4, lx, ly);
        ctx.fillStyle = crayon(3, 0.35); ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = INK(0.7); ctx.stroke();
        // the head: a closed bud when it's quiet, petals that open with the band
        const open = clamp(peak[i] * 1.4, 0, 1), petals = 5 + (i % 3), pr = 5 + open * Math.min(gap * 0.75, 26);
        if (open < 0.08) {
          ctx.beginPath(); ctx.ellipse(tx, ty - 6, 5, 9, sway * 0.02, 0, 6.283);
          ctx.fillStyle = crayon(i, 0.4); ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = INK(0.85); ctx.stroke();
          continue;
        }
        const spin = clock * 0.4 * (i % 2 ? 1 : -1);
        for (let p = 0; p < petals; p++) {
          const a = spin + p / petals * 6.283;
          ctx.beginPath(); ctx.ellipse(tx + Math.cos(a) * pr * 0.6, ty + Math.sin(a) * pr * 0.6, pr * 0.55, pr * 0.3, a, 0, 6.283);
          ctx.fillStyle = crayon(i, 0.75); ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = INK(0.85); ctx.stroke();
        }
        ctx.beginPath(); scircle(ctx, tx, ty, Math.max(3, pr * 0.28), 0.8, 1);
        ctx.fillStyle = crayon(2); ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = INK(); ctx.stroke();
      }
      if (!playing()) words('the seeds are waiting for a song', W / 2, H * 0.97, Math.max(18, Math.min(W, H) * 0.045));
    }

    function spiral(dt) {
      paper(0.035);                                 // ink slowly soaks back into the paper
      const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.3;
      const r = R * (0.22 + tone * 0.5), d = r * (0.35 + level * 1.3 + energy * 0.6);
      const steps = 6, speed = playing() ? 1.6 + energy * 6 : 0.4;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let s = 0; s < steps; s++) {
        spiro.th += dt * speed / steps;
        const th = spiro.th, rot = clock * 0.08;
        let x = (R - r) * Math.cos(th) + d * Math.cos((R - r) / r * th), y = (R - r) * Math.sin(th) - d * Math.sin((R - r) / r * th);
        const X = cx + x * Math.cos(rot) - y * Math.sin(rot), Y = cy + x * Math.sin(rot) + y * Math.cos(rot);
        if (spiro.x !== null) {
          ctx.beginPath(); ctx.moveTo(spiro.x, spiro.y); ctx.lineTo(X, Y);
          ctx.lineWidth = 1 + level * 3.5;
          ctx.strokeStyle = level > 0.02 ? crayon(Math.floor(tone * 12 + clock * 0.2), 0.9) : INK(0.7);
          ctx.stroke();
        }
        spiro.x = X; spiro.y = Y;
      }
    }

    const DRAW = { sun, plotter, garden, spiro: spiral };
    function frame(dt) {
      if (!inView || !W) return;
      DRAW[mode](dt);
    }
    function setMode(id) {
      mode = id; store.set('crmsn-sketch-viz', id);
      modesEl.querySelectorAll('.mode').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === id ? 'true' : 'false'));
      paper(); spiro = { th: 0, x: null, y: null }; kick();
    }
    MODES.forEach(m => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'mode'; b.dataset.mode = m.id; b.textContent = m.name;
      b.addEventListener('click', () => setMode(m.id));
      modesEl.appendChild(b);
    });
    el.addEventListener('click', () => setMode(MODES[(MODES.findIndex(m => m.id === mode) + 1) % MODES.length].id));
    new ResizeObserver(() => {
      const r = el.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
      el.width = Math.round(W * dpr); el.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paper(); spiro.x = null; kick();
    }).observe(el);
    new IntersectionObserver(es => { inView = es[0].isIntersecting; kick(); }).observe(el);
    setMode(mode);
    return { frame, visible: () => inView, animates: () => true };
  })();

  /* ---------- the dancer ---------- */
  const dancer = (function () {
    const el = $('dancer'), q = s => el.querySelector(s);
    const body = q('.dn-body'), al = q('.dn-arm-l'), ar = q('.dn-arm-r'), ll = q('.dn-leg-l'), lr = q('.dn-leg-r'), head = q('.dn-head'), face = q('.dn-face');
    let ph = 0, inView = false;
    new IntersectionObserver(es => { inView = es[0].isIntersecting; kick(); }).observe(el);
    return {
      frame(dt) {
        if (!inView || calm()) return;
        const on = playing(), amp = on ? 12 + level * 55 : 4, sp = on ? 5 + energy * 7 : 1.4;
        ph += dt * sp;
        const s = Math.sin(ph), c = Math.cos(ph * 2);
        body.setAttribute('transform', 'translate(' + (s * amp * 0.12).toFixed(1) + ' ' + (Math.abs(c) * -amp * 0.18).toFixed(1) + ') rotate(' + (s * amp * 0.12).toFixed(1) + ' 60 104)');
        al.setAttribute('transform', 'rotate(' + (-amp * 0.9 * Math.sin(ph + 0.4) - (on ? 20 : 0)).toFixed(1) + ' 60 60)');
        ar.setAttribute('transform', 'rotate(' + (amp * 0.9 * Math.sin(ph + 2.1) + (on ? 20 : 0)).toFixed(1) + ' 60 60)');
        ll.setAttribute('transform', 'rotate(' + (amp * 0.45 * Math.max(0, s)).toFixed(1) + ' 60 104)');
        lr.setAttribute('transform', 'rotate(' + (-amp * 0.45 * Math.max(0, -s)).toFixed(1) + ' 60 104)');
        const nod = 'rotate(' + (bass * 18 * Math.sin(ph * 2)).toFixed(1) + ' 60 46)';
        head.setAttribute('transform', nod); face.setAttribute('transform', nod);
      },
    };
  })();


  /* ---------- the player ---------- */
  const player = $('player'), desk = $('trackList');
  const playBtn = $('playBtn'), titleEl = $('playerTitle'), tapeTitle = $('tapeTitle'), tapeFill = $('tapeFill');
  const shuffleBtn = $('shuffleBtn'), scopeSwitch = $('scopeSwitch'), waveEl = $('wave');
  let tracks = [], books = [], current = -1, shuffle = false, scope = store.get('crmsn-scope') === 'list' ? 'list' : 'all', wantPlay = false;
  const played = new Set(), history = [];
  const track = () => tracks[current];
  const LIST_ORDER = ['public', 'private', 'bandcamp'];
  function visibility(t) {
    const folder = (t.source || '').split('/').slice(0, -1).join('/').toLowerCase();
    return /bandcamp/.test(folder) ? 'bandcamp' : /private/.test(folder) ? 'private' : /public/.test(folder) ? 'public' : (t.sharing || 'public');
  }
  const bookIndex = new Map();                      // track index -> which sketchbook (and so which crayon)
  const bookOf = i => bookIndex.has(i) ? bookIndex.get(i) : 0;

  function render() {
    const groups = [];
    tracks.forEach((t, i) => {
      const name = t.artist || '', vis = visibility(t);
      let g = groups.find(x => x.name === name && x.vis === vis);
      if (!g) { g = { name, vis, items: [] }; groups.push(g); }
      g.items.push(i);
    });
    const artists = [...new Set(groups.map(g => g.name))];
    groups.sort((a, b) => (a.vis === 'bandcamp') - (b.vis === 'bandcamp') || artists.indexOf(a.name) - artists.indexOf(b.name) || LIST_ORDER.indexOf(a.vis) - LIST_ORDER.indexOf(b.vis));
    books = groups;
    desk.innerHTML = '';
    groups.forEach((g, k) => {
      g.items.forEach(i => bookIndex.set(i, k));
      const split = groups.some(x => x !== g && x.name === g.name);
      const card = document.createElement('article');
      card.className = 'card';
      card.style.setProperty('--book', 'var(--c' + (k % 6 + 1) + ')');
      card.style.setProperty('--rot', ((k % 2 ? 1 : -1) * (0.6 + (k * 7 % 5) * 0.4)).toFixed(1) + 'deg');
      card.style.setProperty('--tape-x', (18 + (k * 23) % 50) + '%');
      card.style.setProperty('--tape-r', ((k % 2 ? 4 : -5) + (k % 3)) + 'deg');
      const head = document.createElement('div'); head.className = 'card-head';
      const h = document.createElement('h3'); h.className = 'card-name';
      h.innerHTML = '<span class="ink-dot" aria-hidden="true"></span>';
      h.appendChild(document.createTextNode(g.name || 'tracks'));
      if (split) { const tag = document.createElement('span'); tag.className = 'card-tag'; tag.textContent = g.vis; h.appendChild(tag); }
      const albums = new Set(g.items.map(i => tracks[i].album || ''));
      if (albums.size === 1 && !albums.has('')) { const al = document.createElement('span'); al.className = 'card-album'; al.textContent = [...albums][0]; h.appendChild(al); }
      const count = document.createElement('span'); count.className = 'card-count';
      count.textContent = g.items.length + (g.items.length === 1 ? ' song' : ' songs');
      head.appendChild(h); head.appendChild(count); card.appendChild(head);
      const ol = document.createElement('ol');
      const separate = albums.size > 1;
      let lastAlbum = null, n = 0;
      g.items.forEach(i => {
        const t = tracks[i];
        if (separate && (t.album || '') !== lastAlbum) {
          lastAlbum = t.album || ''; n = 0;
          const sep = document.createElement('li'); sep.className = 'sep'; sep.setAttribute('aria-hidden', 'true');
          const len = g.items.filter(j => (tracks[j].album || '') === lastAlbum).length;
          sep.innerHTML = '<span></span><span></span>';
          sep.children[0].textContent = lastAlbum || 'singles'; sep.children[1].textContent = len + (len === 1 ? ' song' : ' songs');
          ol.appendChild(sep);
        }
        const li = document.createElement('li');
        li.innerHTML = '<button type="button" class="row"><span class="row-num"></span><span class="row-title"></span>' +
          '<span class="row-eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="row-len"></span></button>';
        const b = li.firstChild; b.dataset.index = i;
        b.querySelector('.row-num').textContent = String(++n).padStart(2, '0');
        b.querySelector('.row-title').textContent = t.title;
        b.querySelector('.row-len').textContent = t.duration ? fmt(t.duration) : '';
        b.addEventListener('click', () => (i === current ? toggle() : load(i, true)));
        b.addEventListener('contextmenu', e => { e.preventDefault(); menu.open(i, b, e); });
        ol.appendChild(li);
      });
      card.appendChild(ol);
      desk.appendChild(card);
      seen.observe(card);
    });
  }

  const RING = 'M4 22 C 4 6, 60 2, 96 12 C 104 22, 80 38, 40 37 C 12 36, 0 28, 6 16 C 12 8, 30 5, 46 5';
  function mark() {
    desk.querySelectorAll('.row').forEach(b => {
      const i = Number(b.dataset.index), isCur = i === current;
      if (isCur && !b.classList.contains('is-current')) {     // circle it, freshly drawn
        b.insertAdjacentHTML('beforeend', '<svg class="row-ring" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="' + RING + '"/></svg>');
      } else if (!isCur && b.classList.contains('is-current')) { const r = b.querySelector('.row-ring'); if (r) r.remove(); }
      b.classList.toggle('is-current', isCur);
      b.classList.toggle('is-playing', isCur && playing());
      if (isCur) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    root.classList.toggle('is-playing', playing());
    playBtn.setAttribute('aria-label', playing() ? 'Pause' : 'Play');
    $('discBtn').setAttribute('aria-label', playing() ? 'Pause' : 'Play');
    syncColor();
  }
  function reveal(i) {
    const b = desk.querySelector('.row[data-index="' + i + '"]'); if (!b) return;
    const li = b.parentElement, ol = li.parentElement, top = li.offsetTop, bottom = top + li.offsetHeight;
    if (top < ol.scrollTop || bottom > ol.scrollTop + ol.clientHeight) ol.scrollTo({ top: top - (ol.clientHeight - li.offsetHeight) / 2, behavior: 'smooth' });
  }

  function load(i, autoplay, back) {
    if (current >= 0 && !back) history.push(current);
    if (history.length > 200) history.shift();
    current = (i + tracks.length) % tracks.length;
    played.add(current);
    const t = tracks[current], k = bookOf(current), g = books[k];
    audio.src = t.url; audio.dataset.file = t.file;
    titleEl.textContent = t.title;
    titleEl.classList.remove('redraw'); void titleEl.offsetWidth; titleEl.classList.add('redraw');
    tapeTitle.textContent = t.title;
    $('playerFile').textContent = (t.source || t.file).split('/').pop();
    $('nowList').textContent = g ? (g.name || 'tracks') + (books.some(x => x !== g && x.name === g.name) ? ' · ' + g.vis : '') : '—';
    $('nowNum').textContent = g ? (g.items.indexOf(current) + 1) + ' of ' + g.items.length : '—';
    $('nowFmt').textContent = (t.file.split('.').pop() || '').toUpperCase();
    $('timeCur').textContent = $('tapeCur').textContent = '0:00'; $('timeDur').textContent = $('tapeDur').textContent = fmt(t.duration || 0);
    player.style.setProperty('--book', 'var(--c' + (k % 6 + 1) + ')');
    waveEl.setAttribute('aria-valuemax', String(Math.round(t.duration || 0)));
    waveEl.setAttribute('aria-valuenow', '0'); waveEl.setAttribute('aria-valuetext', '0:00');
    loadViz(t);
    msNowPlaying();
    if (autoplay) audio.play().catch(() => {});
    mark(); reveal(current); showQueue();
  }
  function toggle() {
    if (!tracks.length) { wantPlay = true; return; }
    if (current < 0) return load(0, true);
    playing() ? audio.pause() : audio.play().catch(() => {});
  }

  const groupOf = i => bookOf(i);
  function pool() {
    const all = tracks.map((_, i) => i);
    return scope === 'list' && current >= 0 ? all.filter(i => groupOf(i) === groupOf(current)) : all;
  }
  // shuffle is planned ahead, so "up next" shows what will really play
  let plan = [];
  function fillPlan(c, want) {
    plan = plan.filter(i => i !== current && c.includes(i));
    while (plan.length < want) {
      let open = c.filter(i => i !== current && !played.has(i) && !plan.includes(i));
      if (!open.length) open = c.filter(i => i !== current && !plan.includes(i));   // next time round
      if (!open.length) break;
      plan.push(open[Math.floor(Math.random() * open.length)]);
    }
  }
  const bookOrder = c => books.flatMap(g => g.items).filter(i => c.includes(i));   // the order on the desk, not file order
  // what plays after this song: the picked queue first, then the book order or the shuffle plan
  function upcoming(max) {
    const out = queue.slice(0, max), c = pool();
    if (current < 0 || !c.length || out.length >= max) return out;
    const room = max - out.length;
    if (shuffle) { fillPlan(c, Math.min(room, c.length - 1)); return out.concat(plan.slice(0, room)); }
    const order = bookOrder(c), pos = order.indexOf(current);
    for (let k = 1; k < order.length && out.length < max; k++) out.push(order[(pos + k) % order.length]);
    return out;
  }
  function step(dir) {
    if (dir > 0 && queue.length) return load(queue.shift(), true);
    const c = pool(); if (!c.length) return;
    if (shuffle) {
      if (dir < 0 && history.length) return load(history.pop(), true, true);
      if (c.every(i => played.has(i))) { played.clear(); played.add(current); }   // been round them all
      fillPlan(c, 1);
      return load(plan.length ? plan.shift() : c[0], true);
    }
    const order = bookOrder(c), pos = order.indexOf(current);
    load(order[(pos + dir + order.length) % order.length], true);
  }
  function setShuffle(on) {
    shuffle = on; played.clear(); history.length = 0; plan = []; if (current >= 0) played.add(current);
    shuffleBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    showQueue();
  }
  function setScope(v) {
    scope = v; played.clear(); history.length = 0; plan = []; if (current >= 0) played.add(current);
    scopeSwitch.setAttribute('aria-checked', v === 'list' ? 'true' : 'false');
    store.set('crmsn-scope', v);
    showQueue();
  }
  /* ---------- the queue: songs you've picked to play next, ahead of the book order or shuffle ---------- */
  const queue = [], queueEl = $('queue'), queueList = $('queueList'), queueClear = $('queueClear');
  function enqueue(i, front) {
    if (front) queue.unshift(i); else queue.push(i);
    showQueue();
  }
  function showQueue() {
    const next = upcoming(20);
    queueEl.hidden = !next.length;
    queueClear.hidden = !queue.length;
    queueList.innerHTML = '';
    next.forEach((i, n) => {
      const picked = n < queue.length, li = document.createElement('li');
      if (!picked) li.className = 'queue-auto';
      li.innerHTML = '<button type="button" class="queue-play"></button>' + (picked ? '<button type="button" class="queue-x">×</button>' : '');
      const play = li.firstChild, t = tracks[i];
      play.textContent = t.title;
      play.title = (t.artist ? t.artist + ' · ' : '') + 'play it now';
      play.addEventListener('click', () => {
        if (picked) queue.splice(n, 1);
        else if (shuffle) plan = plan.slice(plan.indexOf(i) + 1);   // skip ahead to it
        load(i, true);
      });
      if (picked) {
        li.lastChild.setAttribute('aria-label', 'Remove ' + t.title + ' from the queue');
        li.lastChild.addEventListener('click', () => { queue.splice(n, 1); showQueue(); });
      }
      queueList.appendChild(li);
    });
    // a little "next" / "+2" note beside each queued song in the sketchbooks
    desk.querySelectorAll('.row').forEach(b => {
      const n = queue.indexOf(Number(b.dataset.index));
      if (n < 0) delete b.dataset.q; else b.dataset.q = n === 0 ? 'next' : '+' + (n + 1);
    });
  }
  queueClear.addEventListener('click', () => { queue.length = 0; showQueue(); });

  const menu = (function () {
    const el = $('ctxMenu'), items = [...el.querySelectorAll('[role="menuitem"]')];
    let which = -1, from = null;
    function open(i, row, e) {
      which = i; from = row; el.hidden = false;
      const r = row.getBoundingClientRect();
      // from the mouse where it was clicked; from the keyboard (menu key, shift+F10), under the song
      const x = e.clientX || e.clientY ? e.clientX : r.left + 40, y = e.clientX || e.clientY ? e.clientY : r.bottom;
      const w = el.offsetWidth, h = el.offsetHeight;
      el.style.left = Math.min(x, innerWidth - w - 8) + 'px';
      el.style.top = (y + h > innerHeight - 8 ? Math.max(8, y - h) : y) + 'px';
      items[0].focus({ preventScroll: true });
    }
    function close(refocus) {
      if (el.hidden) return;
      el.hidden = true;
      if (refocus && from) from.focus({ preventScroll: true });
      which = -1; from = null;
    }
    el.addEventListener('click', e => {
      const b = e.target.closest('[role="menuitem"]'); if (!b || which < 0) return;
      const i = which, act = b.dataset.act;
      close(true);
      if (act === 'now') load(i, true);
      else if (current < 0 && !playing()) load(i, true);   // nothing on yet: just play it
      else enqueue(i, act === 'next');
    });
    el.addEventListener('keydown', e => {
      const k = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(k + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1].focus(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(true); }
      else if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); if (k >= 0) items[k].click(); }   // not play / pause
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.preventDefault();                     // not seek
    });
    document.addEventListener('pointerdown', e => { if (!el.contains(e.target)) close(false); }, true);
    document.addEventListener('contextmenu', e => { if (!e.target.closest('.row') && !el.contains(e.target)) close(false); });
    document.addEventListener('scroll', () => close(false), { capture: true, passive: true });   // the page or a sketchbook's list
    addEventListener('resize', () => close(false));
    addEventListener('blur', () => close(false));
    return { open, close };
  })();

  shuffleBtn.addEventListener('click', () => setShuffle(!shuffle));
  scopeSwitch.addEventListener('click', () => setScope(scope === 'list' ? 'all' : 'list'));
  setShuffle(false); setScope(scope);

  playBtn.addEventListener('click', toggle);
  $('discBtn').addEventListener('click', toggle);
  $('prevBtn').addEventListener('click', () => tracks.length && step(-1));
  $('nextBtn').addEventListener('click', () => tracks.length && step(1));
  $('startBtn').addEventListener('click', () => {
    if (!tracks.length) wantPlay = true; else if (current < 0) load(0, true); else audio.play().catch(() => {});
    $('now').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  });
  // volume: hover the speaker (or tap it, or tab to it) and a pencil-line slider slides out beside it
  const vol = $('vol'), volBtn = $('volBtn'), volRange = $('volRange');
  const savedVol = parseFloat(store.get('crmsn-volume'));
  audio.volume = isFinite(savedVol) ? clamp(savedVol, 0, 1) : 1;
  function showVol() {
    const v = audio.muted ? 0 : audio.volume;
    volRange.value = String(Math.round(v * 100));
    volRange.style.setProperty('--v', (v * 100).toFixed(1) + '%');
    volRange.setAttribute('aria-valuetext', Math.round(v * 100) + '%');
    volBtn.dataset.level = v === 0 ? '0' : v < 0.5 ? '1' : '2';
  }
  volRange.addEventListener('input', () => {
    audio.muted = false; audio.volume = Number(volRange.value) / 100;
    store.set('crmsn-volume', String(audio.volume));
  });
  volBtn.addEventListener('click', () => { vol.classList.add('open'); volRange.focus(); });
  document.addEventListener('pointerdown', e => { if (!vol.contains(e.target)) vol.classList.remove('open'); });
  volRange.addEventListener('keydown', e => { if (e.key === 'Escape') { vol.classList.remove('open'); volBtn.focus(); } });
  audio.addEventListener('volumechange', showVol);
  showVol();

  /* ---------- the lock screen and Control Center: previous / next song instead of ±15 s ----------
     giving the phone previoustrack / nexttrack (and no seekbackward / seekforward) is what swaps its skip-15
     buttons for skip-song ones. seekto plus the position state makes its scrubber draggable. */
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;
  if (ms) {
    const on = (a, f) => { try { ms.setActionHandler(a, f); } catch (err) {} };
    on('play', () => { if (current < 0) toggle(); else audio.play().catch(() => {}); });
    on('pause', () => audio.pause());
    on('previoustrack', () => step(-1));
    on('nexttrack', () => step(1));
    on('seekbackward', null); on('seekforward', null);
    on('seekto', e => { if (e.fastSeek && 'fastSeek' in audio) audio.fastSeek(e.seekTime); else seekTo(() => e.seekTime); });
  }
  function msPosition() {
    if (!ms || !ms.setPositionState) return;
    const d = audio.duration;
    try { if (isFinite(d) && d > 0) ms.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: clamp(audio.currentTime, 0, d) }); } catch (err) {}
  }
  function msNowPlaying() {
    if (!ms || current < 0 || typeof MediaMetadata === 'undefined') return;
    const t = track(), g = books[bookOf(current)];
    ms.metadata = new MediaMetadata({ title: t.title, artist: t.artist || 'crmsn', album: g ? g.name || '' : '' });
  }
  ['loadedmetadata', 'durationchange', 'play', 'pause', 'seeked', 'ratechange'].forEach(ev => audio.addEventListener(ev, msPosition));
  audio.addEventListener('play', () => { msNowPlaying(); if (ms) ms.playbackState = 'playing'; });
  audio.addEventListener('pause', () => { if (ms) ms.playbackState = 'paused'; });

  ['play', 'pause', 'ended'].forEach(ev => audio.addEventListener(ev, () => { mark(); kick(); }));
  audio.addEventListener('ended', () => step(1));

  // the songs stream from GitHub as big WAVs through download links that expire, so a dropped connection
  // or a stale link stops the <audio> with an error (or leaves it stuck waiting for data that never comes).
  // Pick the same song back up where it stopped, with a fresh link, and keep playing if it was playing
  let wantOn = false, retries = 0, stuck = 0, lastT = -1;
  audio.addEventListener('play', () => { wantOn = true; });
  audio.addEventListener('pause', () => { if (!audio.error) wantOn = false; });
  audio.addEventListener('playing', () => { retries = 0; stuck = 0; });
  function recover() {
    if (current < 0 || retries >= 6) return;
    const i = current, at = audio.currentTime || 0;
    retries++; stuck = 0;
    setTimeout(() => {
      if (current !== i) return;
      const go = wantOn;   // checked now, so a pause in the meantime sticks
      audio.src = tracks[i].url;
      audio.addEventListener('loadedmetadata', () => {
        if (current !== i) return;
        try { audio.currentTime = at; } catch (e) {}
        if (go) audio.play().catch(() => {});
      }, { once: true });
    }, 600 * retries);
  }
  audio.addEventListener('error', recover);
  setInterval(() => {
    const t = audio.currentTime;
    if (wantOn && !audio.paused && !audio.ended && !audio.seeking && t === lastT) {
      if (++stuck >= 4) recover();   // ~12 s with no progress
    } else stuck = 0;
    lastT = t;
  }, 3000);
  audio.addEventListener('loadedmetadata', () => { $('timeDur').textContent = $('tapeDur').textContent = fmt(audio.duration); waveEl.setAttribute('aria-valuemax', String(Math.round(audio.duration || 0))); });
  function onTime() {
    const d = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (tapeScrub < 0) { tapeFill.style.width = d ? (audio.currentTime / d * 100).toFixed(2) + '%' : '0'; $('tapeCur').textContent = fmt(audio.currentTime); }
    tapeBar.setAttribute('aria-valuenow', d ? String(Math.round(audio.currentTime / d * 100)) : '0');
    tapeBar.setAttribute('aria-valuetext', fmt(audio.currentTime) + ' of ' + fmt(d));
    if (wave.scrubbing()) return;
    $('timeCur').textContent = fmt(audio.currentTime);
    waveEl.setAttribute('aria-valuenow', String(Math.round(audio.currentTime)));
    waveEl.setAttribute('aria-valuetext', fmt(audio.currentTime));
    wave.draw();
  }
  ['timeupdate', 'seeked', 'durationchange', 'emptied'].forEach(ev => audio.addEventListener(ev, onTime));

  // the masking-tape progress line is a seek bar too: click or drag along it
  const tapeBar = $('tapeBar');
  let tapeScrub = -1;
  const tapeFrac = e => { const r = tapeBar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
  const tapeShow = f => { tapeFill.style.width = (f * 100).toFixed(2) + '%'; const d = isFinite(audio.duration) ? audio.duration : 0; $('tapeCur').textContent = fmt(f * d); };
  scrubGesture(tapeBar, tapeFrac, {
    ok: () => current >= 0,
    move: f => { tapeScrub = f; tapeShow(f); tapeBar.classList.add('is-scrubbing'); },
    end: () => { const f = tapeScrub; tapeScrub = -1; tapeBar.classList.remove('is-scrubbing'); if (f >= 0) seekTo(d => f * d); },
    cancel: () => { tapeScrub = -1; tapeBar.classList.remove('is-scrubbing'); onTime(); }
  });
  tapeBar.addEventListener('keydown', e => {
    const k = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key];
    if (k === undefined && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault(); e.stopPropagation();
    seekTo(d => e.key === 'Home' ? 0 : e.key === 'End' ? d : audio.currentTime + k);
  });

  /* ---------- keys: space plays / pauses, ← → seek 5 s, 0–9 jump to that tenth of the song ---------- */
  function seekTo(f) {
    if (current < 0) return;
    const d = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track().duration || 0;
    if (!d) return;
    audio.currentTime = clamp(f(d), 0, Math.max(0, d - 0.25));
  }
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    const k = e.key;
    if (k === ' ' || k === 'Spacebar') { e.preventDefault(); if (!e.repeat) toggle(); }
    else if (k === 'ArrowRight' || k === 'ArrowLeft') { e.preventDefault(); seekTo(() => audio.currentTime + (k === 'ArrowRight' ? 5 : -5)); }
    else if (k.length === 1 && k >= '0' && k <= '9') { e.preventDefault(); seekTo(d => d * +k / 10); }
  });
  document.addEventListener('keyup', e => { if ((e.key === ' ' || e.key === 'Spacebar') && e.target.tagName === 'BUTTON') e.preventDefault(); });

  /* ---------- things arrive as you scroll to them ---------- */
  const seen = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add('seen'); seen.unobserve(en.target); } }), { threshold: 0.15 });
  document.querySelectorAll('.spread').forEach(s => seen.observe(s));
  const tabs = document.querySelectorAll('.tab');
  const here = new IntersectionObserver(es => es.forEach(en => {
    if (en.isIntersecting) tabs.forEach(a => a.classList.toggle('is-here', a.getAttribute('href') === '#' + en.target.id));
  }), { rootMargin: '-45% 0px -50% 0px' });
  document.querySelectorAll('.spread').forEach(s => here.observe(s));

  /* ---------- one loop for everything that moves ---------- */
  function frame(now) {
    raf = 0;
    const dt = last ? clamp((now - last) / 1000, 0.001, 0.05) : 0.016; last = now;
    if (!still) { listen(dt, now); tickBeat(dt); }
    const ca = colorAmt; colorAmt += (colorTarget - colorAmt) * (1 - Math.exp(-dt / 0.7));
    if (Math.abs(colorAmt - colorTarget) < 0.002) colorAmt = colorTarget;
    if (ca !== colorAmt && !playing()) wave.draw();
    flash = Math.max(0, flash - dt * 3.5);
    if (!still) { machine.frame(dt); dancer.frame(dt); }
    drawTrail(now); fadeSplash(dt);
    // holding still, the loop only runs to finish a colour fade or the pen trail
    const busy = still ? colorAmt !== colorTarget || trail.length || trailDirty :
      playing() || energy > 0.003 || trail.length || trailDirty || colorAmt !== colorTarget || flash > 0 ||
      (!reduced && (machine.visible() && machine.animates())) || (!reduced && dancerVisible());
    if (busy && !document.hidden) raf = requestAnimationFrame(frame); else last = 0;
  }
  const dancerVisible = (() => { let v = false; new IntersectionObserver(es => { v = es[0].isIntersecting; }).observe($('dancer')); return () => v; })();
  function kick() { if (!raf) raf = requestAnimationFrame(frame); }
  document.addEventListener('visibilitychange', kick);

  /* ---------- tracks.json ---------- */
  const lnCount = $('lnCount'), lnFirst = $('lnFirst');
  fetch('tracks.json', { cache: 'no-cache' })
    .then(r => r.json())
    .then(d => {
      tracks = (d.tracks || []).filter(t => t.url && t.title && !t.duplicate_of);
      if (!tracks.length) { $('trackEmpty').hidden = false; lnCount.textContent = 'a blank page, for now.'; return; }
      player.hidden = false;
      render();
      const mins = Math.round(tracks.reduce((s, t) => s + (t.duration || 0), 0) / 60);
      lnCount.textContent = tracks.length + ' songs across ' + books.length + ' sketchbooks — about ' +
        (mins >= 90 ? Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min' : mins + ' min') + ' of music.';
      const first = books[0].items[0];
      lnFirst.textContent = tracks[first].title;
      load(first, wantPlay);
    })
    .catch(() => { $('trackEmpty').hidden = false; lnCount.textContent = 'the pages got stuck together. try a refresh.'; });

  /* ---------- what the 3D dancer (sumi.js) listens to ---------- */
  window.crmsn = {
    get playing() { return playing(); }, get level() { return level; }, get energy() { return energy; },
    get bass() { return bass; }, get tone() { return tone; }, get color() { return colorAmt; },
    get file() { return audio.dataset.file || ''; }, get time() { return audio.currentTime; },
    beatAt, get bpm() { return grid ? grid.bpm : 0; },
    bands: cur, reduced, get still() { return still; }, store, stamp, onBeat: f => beatHooks.push(f)
  };

  syncStill(); syncColor(); kick();
})();
