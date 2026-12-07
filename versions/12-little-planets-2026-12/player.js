/* CRMSN — little planets. The page's DOM half: the player (tracks.json, collections, shuffle, keys, media session),
   the music's shape (viz/<file>.bin: 24 bands + level for the whole song; beats/<file>.json: the beat grid, both
   precomputed by discog.py) and the HUD. planet.js (the 3D planet, its garden, Sumi) only listens, through
   window.crmsn. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const root = document.documentElement, body = document.body;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  /* ======================================================================
     the music's shape
     ====================================================================== */
  const audio = $('audio');
  const playing = () => !audio.paused && !audio.ended;
  const NB = 24;
  const bands = new Float32Array(NB), tgt = new Float32Array(NB);
  const M = { level: 0, bass: 0, mid: 0, high: 0, energy: 0, bassAvg: 0, flash: 0, beatAge: 99 };
  const beatHooks = [], trackHooks = [], vizHooks = [], gridHooks = [];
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
    if (vizCache.has(file)) { vizHooks.forEach(f => f(file, viz)); return; }
    vizCtl = new AbortController();
    fetch('viz/' + encodeURIComponent(file) + '.bin', { signal: vizCtl.signal })
      .then(r => r.ok ? r.arrayBuffer() : null)
      .then(b => { const d = parseViz(b); vizCache.set(file, d); if (audio.dataset.file === file) { viz = d; vizHooks.forEach(f => f(file, d)); } })
      .catch(e => { if (e && e.name !== 'AbortError' && audio.dataset.file === file) vizHooks.forEach(f => f(file, null)); });
  }
  function sampleViz(t) {
    if (!viz) return null;
    const x = t * viz.fps, i0 = clamp(Math.floor(x), 0, viz.n - 1), i1 = Math.min(i0 + 1, viz.n - 1), a = clamp(x - i0, 0, 1);
    const f = viz.f, s = viz.stride, o0 = i0 * s, o1 = i1 * s;
    const at = k => (f[o0 + k] + (f[o1 + k] - f[o0 + k]) * a) / 255;
    for (let i = 0; i < NB; i++) tgt[i] = Math.pow(clamp((at((i * viz.nb / NB) | 0) - .28) / .72, 0, 1), 1.25);
    return Math.pow(clamp((at(viz.nb + 1) - .25) / .75, 0, 1), 1.15);
  }

  // the beat map: every beat's time, ironed flat, so anything can ask "how many beats in are we?" straight from the playhead
  let grid = null, gridFile = '', lastBeatIdx = null;
  function steady(b) {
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
  function loadBeats(file) {
    grid = null; gridFile = file; lastBeatIdx = null;
    fetch('beats/' + encodeURIComponent(file) + '.json')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d && gridFile === file && Array.isArray(d.beats) && d.beats.length > 3) { grid = { bar: d.bar | 0, bpm: d.bpm, period: 60 / d.bpm, beats: steady(Float64Array.from(d.beats, x => x / 1000)) }; gridHooks.forEach(f => f(file, grid)); } })
      .catch(() => {});
  }
  function beatIndex(t) {
    const b = grid.beats; let lo = 0, hi = b.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m + 1; else hi = m; }
    return lo - 1;
  }
  // beats since the first downbeat at song time t (fractional; multiples of 4 are bar starts)
  function beatAt(t) {
    if (!grid) return null;
    const b = grid.beats, n = b.length, i = beatIndex(t);
    const x = i < 0 ? (t - b[0]) / grid.period : i >= n - 1 ? n - 1 + (t - b[n - 1]) / grid.period : i + (t - b[i]) / (b[i + 1] - b[i]);
    return x - grid.bar;
  }
  function fireBeat(s, down) { M.beatAge = 0; M.flash = 1; beatHooks.forEach(f => f(s, down)); }
  function listen(dt) {
    const on = playing(), lv = on ? sampleViz(audio.currentTime) : null;
    if (lv === null) tgt.fill(0);
    const up = 1 - Math.exp(-dt / .035), down = 1 - Math.exp(-dt / .18);
    let e = 0, lo = 0, mi = 0, hi = 0;
    for (let i = 0; i < NB; i++) {
      bands[i] += (tgt[i] - bands[i]) * (tgt[i] > bands[i] ? up : down);
      e += bands[i]; if (i < 5) lo += bands[i]; else if (i < 15) mi += bands[i]; else hi += bands[i];
    }
    const L = lv || 0;
    M.level += (L - M.level) * (L > M.level ? up : down);
    M.energy = e / NB; M.mid = mi / 10; M.high = hi / 9;
    const b = lo / 5;
    M.bass += (b - M.bass) * (b > M.bass ? up : down);
    M.bassAvg += (b - M.bassAvg) * (1 - Math.exp(-dt / .45));
    M.beatAge += dt; M.flash *= Math.exp(-dt / .18);
    if (!on) return;
    if (grid) {
      const i = beatIndex(audio.currentTime + .03);
      if (lastBeatIdx === null || Math.abs(i - lastBeatIdx) > 2) lastBeatIdx = i;
      else if (i > lastBeatIdx && i >= 0) {
        lastBeatIdx = i;
        const down = (((i - grid.bar) % 4 + 4) % 4) === 0;
        fireBeat((down ? 1 : .65) * (.5 + M.bass * .8), down);
      }
    } else if (b > .3 && b - M.bassAvg > .13 && M.beatAge > .3) fireBeat(.6 + b * .5, false);
  }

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
      b.addEventListener('click', () => showCol(k));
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
    $('playBtn').setAttribute('aria-label', playing() ? 'Pause' : 'Play');
    listEl.querySelectorAll('.row').forEach(r => { const on = +r.dataset.i === current; r.classList.toggle('on', on); on ? r.setAttribute('aria-current', 'true') : r.removeAttribute('aria-current'); });
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing() ? 'playing' : 'paused';
  }
  const dur = () => audio.duration || (current >= 0 ? tracks[current].duration : 0) || 0;
  const npTitle = $('npTitle');
  function setTitle(text) {
    npTitle.textContent = '';
    npTitle.setAttribute('aria-label', text);
    if (reduced) { npTitle.textContent = text; return; }
    [...text].forEach((ch, k) => {
      const s = document.createElement('span'); s.className = 'ch'; s.setAttribute('aria-hidden', 'true');
      s.textContent = ch === ' ' ? ' ' : ch; s.style.animationDelay = (k * 22) + 'ms';
      npTitle.appendChild(s);
    });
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
    $('npMeta').textContent = (t.artist || '—') + ' · ' + (c.items.indexOf(current) + 1) + ' of ' + c.items.length;
    $('tDur').textContent = fmt(t.duration); $('tCur').textContent = '0:00';
    $('seek').setAttribute('aria-valuemax', String(Math.round(t.duration || 0)));
    document.title = t.title + ' — CRMSN';
    store.set('crmsn-planet-last', t.file);
    loadViz(t.file); loadBeats(t.file);
    if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || 'CRMSN', album: c.name }); } catch (e) {} }
    if (autoplay) { started = true; audio.play().catch(() => {}); }
    trackHooks.forEach(f => f(t));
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
    $('shuffleBtn').setAttribute('aria-pressed', on ? 'true' : 'false'); store.set('crmsn-planet-shuffle', on ? '1' : '0');
  }
  $('playBtn').addEventListener('click', toggle);
  $('prevBtn').addEventListener('click', () => step(-1));
  $('nextBtn').addEventListener('click', () => step(1));
  $('shuffleBtn').addEventListener('click', () => setShuffle(!shuffle));
  const muteBtn = $('muteBtn');
  muteBtn.addEventListener('click', () => { audio.muted = !audio.muted; });
  audio.addEventListener('volumechange', () => muteBtn.setAttribute('aria-pressed', audio.muted ? 'true' : 'false'));
  ['play', 'pause', 'ended'].forEach(ev => audio.addEventListener(ev, mark));
  audio.addEventListener('playing', () => { errors = 0; });
  audio.addEventListener('ended', () => step(1));
  audio.addEventListener('error', () => {
    if (!audio.src || current < 0) return;
    $('npMeta').textContent = 'couldn\'t load this one' + (started && errors < 4 ? ', skipping…' : '');
    if (started && errors++ < 4) setTimeout(() => step(1), 1400);
  });
  addEventListener('pagehide', () => { if (current >= 0) store.set('crmsn-planet-at', String(Math.floor(audio.currentTime || 0))); });

  /* ---------- the seek bar ---------- */
  const seek = $('seek'), seekFill = $('seekFill'), seekTip = $('seekTip');
  function seekTo(clientX) {
    const r = seek.getBoundingClientRect(), D = dur();
    if (!D) return;
    audio.currentTime = clamp((clientX - r.left) / r.width, 0, 1) * Math.max(0, D - .1);
  }
  let seeking = false;
  seek.addEventListener('pointerdown', e => { seeking = true; seek.setPointerCapture(e.pointerId); seekTo(e.clientX); e.stopPropagation(); });
  seek.addEventListener('pointermove', e => {
    const r = seek.getBoundingClientRect(), f = clamp((e.clientX - r.left) / r.width, 0, 1);
    seekTip.textContent = fmt(f * dur()); seekTip.style.left = (f * 100) + '%';
    if (seeking) seekTo(e.clientX);
  });
  seek.addEventListener('pointerup', () => { seeking = false; });
  seek.addEventListener('pointercancel', () => { seeking = false; });
  seek.addEventListener('keydown', e => {
    const D = dur(); if (!D) return;
    if (e.key === 'Home') { audio.currentTime = 0; e.preventDefault(); }
    else if (e.key === 'End') { audio.currentTime = Math.max(0, D - 1); e.preventDefault(); }
  });

  /* ---------- keys ---------- */
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.code === 'Space' || e.key === ' ') {
      if (e.target.closest && e.target.closest('button')) return;   // a focused button already handles space
      e.preventDefault(); if (!root.classList.contains('entered')) enter(); else toggle(); return;
    }
    if (e.key === 'Escape') { closeDrawer(); return; }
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

  /* ---------- the intro gate, the drawer ---------- */
  function enter() {
    if (root.classList.contains('entered')) return;
    root.classList.add('entered');
    $('intro').setAttribute('aria-hidden', 'true');
    if (!tracks.length) wantPlay = true; else if (current < 0) load(0, true); else if (!playing()) toggle();
    started = true;
    enterHooks.forEach(f => f());
    setTimeout(() => $('playBtn').focus({ preventScroll: true }), 50);
  }
  const enterHooks = [];
  $('enterBtn').addEventListener('click', enter);
  const drawer = $('drawer');
  let opener = null;
  function openDrawer(pane, from) {
    opener = from || null;
    drawer.dataset.pane = pane;
    drawer.classList.add('open'); drawer.removeAttribute('inert'); drawer.setAttribute('aria-hidden', 'false');
    document.querySelectorAll('[data-open]').forEach(b => b.setAttribute('aria-expanded', b.dataset.open === pane ? 'true' : 'false'));
    $(pane === 'songs' ? 'songsH' : 'aboutH').focus({ preventScroll: true });
    if (pane === 'songs') { const on = listEl.querySelector('.row.on'); if (on) on.scrollIntoView({ block: 'center' }); }
  }
  function closeDrawer() {
    if (!drawer.classList.contains('open')) return;
    drawer.classList.remove('open'); drawer.setAttribute('inert', ''); drawer.setAttribute('aria-hidden', 'true');
    document.querySelectorAll('[data-open]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    if (opener) opener.focus({ preventScroll: true });
  }
  document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => {
    if (drawer.classList.contains('open') && drawer.dataset.pane === b.dataset.open) closeDrawer(); else openDrawer(b.dataset.open, b);
  }));
  $('closeDrawer').addEventListener('click', closeDrawer);

  /* ---------- toasts: little lines of news in the middle of the screen ---------- */
  const toastEl = $('toast');
  let toastT = 0;
  function toast(text, ms = 1600) {
    toastEl.textContent = text; toastEl.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), ms);
  }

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
        a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = name + ' on soundcloud ↗';
        li.appendChild(a); $('links').appendChild(li);
      });
      setShuffle(store.get('crmsn-planet-shuffle') === '1');
      const lastIdx = tracks.findIndex(t => t.file === store.get('crmsn-planet-last'));
      const first = lastIdx >= 0 ? lastIdx : cols[0].items[0];
      showCol(colOf.get(first));
      load(first, wantPlay, false, lastIdx >= 0 && !wantPlay ? +(store.get('crmsn-planet-at') || 0) : 0);
    })
    .catch(() => { $('none').hidden = false; setTitle('nothing loaded'); });

  /* ======================================================================
     the loop (the DOM side only; planet.js runs its own)
     ====================================================================== */
  let last = performance.now(), lastSec = -1, cssB = -1, lastFill = '';
  // the beat only moves the player bar: set it there, not on the whole page
  const beatEls = [document.querySelector('.dock')];
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    listen(dt);
    const D = dur(), f = D ? clamp(audio.currentTime / D, 0, 1) : 0;
    const fill = 'scaleX(' + f.toFixed(4) + ')';
    if (fill !== lastFill) { lastFill = fill; seekFill.style.transform = fill; }
    const bt = Math.round(M.flash * 10) / 10;
    if (bt !== cssB) { cssB = bt; for (const el of beatEls) el.style.setProperty('--beat', bt); }
    if (current >= 0) {
      const sec = Math.floor(audio.currentTime || 0);
      if (sec !== lastSec) {
        lastSec = sec; $('tCur').textContent = fmt(sec);
        seek.setAttribute('aria-valuenow', String(sec)); seek.setAttribute('aria-valuetext', fmt(sec));
      }
    }
  }
  requestAnimationFrame(frame);

  /* ---------- what the planet listens to ---------- */
  window.crmsn = {
    get playing() { return playing(); }, get level() { return M.level; }, get energy() { return M.energy; },
    get bass() { return M.bass; }, get mid() { return M.mid; }, get high() { return M.high; }, get flash() { return M.flash; },
    get time() { return audio.currentTime; }, get bpm() { return grid ? grid.bpm : 0; }, get entered() { return root.classList.contains('entered'); },
    get duration() { return dur(); }, get file() { return audio.dataset.file || ''; }, get grid() { return grid; }, get viz() { return viz; },
    seek: s => { const D = dur(); if (!D) return; audio.currentTime = clamp(s, 0, Math.max(0, D - .1)); if (!playing()) { started = true; audio.play().catch(() => {}); } },
    bands, beatAt, reduced, store, toast, toggle, next: () => step(1),
    onBeat: f => beatHooks.push(f), onTrack: f => trackHooks.push(f), onEnter: f => enterHooks.push(f),
    onViz: f => vizHooks.push(f), onGrid: f => gridHooks.push(f)
  };
})();
