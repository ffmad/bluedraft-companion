(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const d = JSON.parse($('data').textContent);
  $('data').remove();
  const pic = $('picture'),
    seek = $('seek'),
    toggle = $('toggle'),
    scene = d.scene;
  const duration = d.len / d.rate;
  const english = (word) => word.charAt(0).toUpperCase() + word.slice(1).replaceAll(/[-_]/g, ' ');
  const label = (x) => String(x).padStart(2, '0');
  const stamp = (t) =>
    label(Math.floor(t / 60)) + ':' + label(Math.floor(t % 60)) + '.' + (Math.floor(t * 10 + 1e-5) % 10);
  const modeButtons = [...document.querySelectorAll('[data-mode]')];
  const eventIndex = new Map(scene.events.map((e) => [e.id, e]));
  const triggers = new Map(
    (Array.isArray(scene.source?.triggers) ? scene.source.triggers : [])
      .filter((t) => typeof t?.id === 'string')
      .map((t) => [t.id, t]),
  );
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const track = (v) => (Array.isArray(v[0]) ? v : [[0, ...v]]);
  const get = (raw, t) => {
    const a = track(raw);
    let j = a.length - 1;
    while (j && a[j][0] > t) j--;
    if (j === a.length - 1 || a[j][0] >= t) return a[j].slice(1);
    const k = (t - a[j][0]) / (a[j + 1][0] - a[j][0]);
    return a[j].slice(1).map((v, i) => v + (a[j + 1][i + 1] - v) * k);
  };
  const marker = (svg) =>
    '<svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor"><path d="' + svg + '"/></svg>';
  const play = marker('M4 1 19 10 4 19Z'),
    pause = marker('M4 2h4v16H4zM12 2h4v16h-4z');
  let mode = 1,
    ctx,
    buffers,
    players = [],
    masterStart = 0,
    prepared,
    pending = false,
    latencyFrames = 0;
  $('title').textContent = d.title;
  document.title = d.title + ' · BlueDraft';
  $('caption').textContent =
    d.frameCount +
    ' frames  /  ' +
    d.rate / 1000 +
    ' kHz stereo   ·   ' +
    (scene.source?.assembly ? 'Motion follows the rig. Assembly accents are authored. ' : '') +
    'Use headphones to compare. Space plays or pauses.';
  $('count').textContent = label(d.cues.length);
  if (!d.score) {
    modeButtons[0].disabled = true;
    modeButtons[0].title = 'No soundtrack on source';
  }
  const cueNodes = d.cues.map((c, index) => {
    const b = document.createElement('button');
    b.className = 'cue';
    const source = eventIndex.get(c.id),
      trigger = triggers.get(c.id);
    const when = document.createElement('span');
    when.className = 'meter';
    when.textContent = c.at.toFixed(2) + 's';
    const name = document.createElement('span'),
      heading = document.createElement('b'),
      sub = document.createElement('small');
    heading.textContent = english(c.id);
    const type =
      trigger?.kind === 'motion' && Number.isFinite(trigger.distance_m)
        ? ' · ' + (trigger.distance_m * 100).toFixed(1) + ' cm travel'
        : trigger?.kind === 'editorial'
          ? ' · Accent'
          : '';
    sub.textContent = english(source.voice) + (c.carry ? ' · In progress' : '') + type;
    name.append(heading, sub);
    const icon = document.createElement('span');
    icon.innerHTML = marker('M4 4 15 10 4 16Z');
    b.append(when, name, icon);
    b.addEventListener('click', () => {
      jump(c.at, true);
      if (innerWidth <= 640) document.querySelector('main').scrollIntoView({ block: 'start' });
    });
    $('list').appendChild(b);
    return b;
  });
  if (!d.cues.length) $('list').textContent = 'No active cues in this cut.';
  function paint(node) {
    const dpi = Math.min(devicePixelRatio, 2);
    const { width: w, height: h } = node.getBoundingClientRect();
    const a = Math.round(w * dpi),
      b = Math.round(h * dpi);
    if (node.width !== a || node.height !== b) {
      node.width = a;
      node.height = b;
    }
    const g = node.getContext('2d');
    g.setTransform(dpi, 0, 0, dpi, 0, 0);
    g.clearRect(0, 0, w, h);
    return { w, h, g };
  }
  function drawWave() {
    const { w, h, g } = paint($('signal'));
    for (let i = 0; i < 2; i++) {
      const center = (h * (i + 0.5)) / 2;
      const wave = d.envelopes[i],
        color = i ? '#98edbf' : '#a5b3b6';
      g.fillStyle = color;
      g.globalAlpha = (i === 0 ? mode === 2 : mode === 0) ? 0.23 : 0.86;
      g.fillRect(0, center, w, 1);
      for (let x = 0; x < w; x += 2) {
        const a = Math.floor((x / w) * wave.length),
          end = Math.min(Math.ceil(((x + 2) / w) * wave.length), wave.length);
        let k = 0;
        for (let j = a; j < end; j++) k = Math.max(k, wave[j]);
        const v = (k * h) / (4 * 255);
        g.fillRect(x, center - v, 1.35, v * 2);
      }
    }
    g.globalAlpha = 0.45;
    g.fillStyle = '#e7ba78';
    for (const c of d.cues) {
      const x = (c.at / duration) * w;
      g.fillRect(x, h * 0.5 + 3, 1, h * 0.47 - 3);
      g.fillRect(x - 1, h * 0.5 + 3, 3, 3);
    }
    g.globalAlpha = 1;
  }
  const trail = track(scene.listener.position);
  const points = [...trail, ...scene.events.flatMap((e) => track(e.position))];
  const ext = (i) => {
    let a = Infinity,
      b = -Infinity;
    for (const p of points) {
      a = Math.min(p[i], a);
      b = Math.max(p[i], b);
    }
    return [a - 0.29, b + 0.29];
  };
  const [minX, maxX] = ext(1),
    [minZ, maxZ] = ext(3);
  function drawRoom(t, active) {
    const { w, h, g } = paint($('map'));
    const k = Math.min((h - 32) / (maxZ - minZ), (w - 27) / (maxX - minX));
    const x = (v) => w * 0.5 + k * (v - (minX + maxX) * 0.5),
      y = (v) => h * 0.5 + k * (v - (minZ + maxZ) * 0.5);
    const dot = (a, b, r, c) => {
      g.beginPath();
      g.arc(a, b, r, 0, Math.PI * 2);
      g.fillStyle = c;
      g.fill();
    };
    for (let a = 13; a < w; a += 14) for (let b = 14; b < h; b += 14) dot(a, b, 0.8, '#25312e');
    const unit = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(
      (r) => r * k >= 18,
    );
    if (unit && w >= 230) {
      const v = unit * k;
      g.font = '10px Menlo, monospace';
      g.fillStyle = '#879e92';
      g.textAlign = 'right';
      g.fillText(unit + ' m', w - 13, h - 19);
      g.fillRect(w - 13 - v, h - 12, v, 1);
      g.fillRect(w - 13 - v, h - 15, 1, 5);
      g.fillRect(w - 14, h - 15, 1, 5);
    }
    g.lineWidth = 1;
    for (const box of scene.obstacles || []) {
      g.fillStyle = '#59625f80';
      g.fillRect(
        x(box.min[0]),
        y(box.min[2]),
        k * (box.max[0] - box.min[0]),
        k * (box.max[2] - box.min[2]),
      );
    }
    g.beginPath();
    for (const p of trail) g.lineTo(x(p[1]), y(p[3]));
    g.strokeStyle = '#699086';
    g.setLineDash([3, 3]);
    g.stroke();
    g.setLineDash([]);
    const seg = d.segments.find((s) => s.start <= t && s.end > t) ?? d.segments.at(-1);
    const world = seg.sourceStart + t - seg.start;
    if (world < 0) {
      $('distance').textContent = 'Build replay';
      return;
    }
    const origin = get(scene.listener.position, world),
      right = get(scene.listener.right || [1, 0, 0], world);
    const px = x(origin[0]),
      py = y(origin[2]);
    let distance;
    for (const e of scene.events) {
      const p = get(e.position, world);
      const a = x(p[0]),
        b = y(p[2]),
        hot = active?.id === e.id;
      if (!hot) dot(a, b, 2.4, '#676352');
    }
    if (active) {
      const p = get(eventIndex.get(active.id).position, world);
      const a = x(p[0]),
        b = y(p[2]);
      g.beginPath();
      g.moveTo(px, py);
      g.lineTo(a, b);
      g.strokeStyle = '#e3ba78ad';
      g.stroke();
      dot(a, b, 7, '#dfa95632');
      dot(a, b, 3.7, '#eeb977');
      distance = Math.hypot(...p.map((v, i) => v - origin[i]));
    }
    g.save();
    g.translate(px, py);
    g.rotate(Math.atan2(right[2], right[0]));
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(-10, -18);
    g.lineTo(10, -18);
    g.closePath();
    g.fillStyle = '#aaf4d445';
    g.fill();
    g.restore();
    dot(px, py, 5, '#102324');
    dot(px, py, 3.5, '#a9efcc');
    $('distance').textContent =
      distance == null
        ? 'Monitor'
        : distance.toFixed(2) + ' m  ·  ' + (distance / 0.343).toFixed(1) + ' ms';
  }
  let highlighted = -2,
    showInitial = true;
  function repaint() {
    const t = clamp(pic.currentTime || 0, 0, duration);
    seek.value = t;
    $('progress').style.left = (t / duration) * 100 + '%';
    $('time').innerHTML = stamp(t) + ' <span>/ ' + stamp(duration) + '</span>';
    const hot = d.cues.map((c) => c.spans.some((s) => s.begin <= t && s.end > t));
    const index = hot.lastIndexOf(true);
    if (index !== highlighted) {
      highlighted = index;
      $('active').textContent = index === -1 ? '' : english(d.cues[index].id);
      $('active').style.color = '#a9efcc';
      cueNodes.forEach((node, j) => node.classList.toggle('current', hot[j]));
    } else
      cueNodes.forEach((node, j) => {
        if (node.classList.contains('current') !== hot[j]) node.classList.toggle('current', hot[j]);
      });
    drawRoom(t, d.cues[index]);
  }
  function buttons() {
    const playing = !pic.paused && !pic.ended;
    toggle.innerHTML = playing ? pause : play;
    toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('initial').hidden = playing || !showInitial;
  }
  async function decode(text) {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    const raw = new DataView(await new Response(stream).arrayBuffer());
    if (raw.byteLength !== d.len * 4) throw Error('Bad stem size');
    const b = ctx.createBuffer(2, d.len, d.rate);
    for (let channel = 0; channel < 2; channel++) {
      const arr = b.getChannelData(channel);
      for (let i = 0; i < d.len; i++) arr[i] = raw.getInt16(i * 4 + channel * 2, true) / 32767;
    }
    return b;
  }
  function level(i) {
    return Number(i === 0 ? mode !== 2 : mode !== 0);
  }
  function setMode(n) {
    if (!d.score && n === 0) return;
    mode = n;
    modeButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(n === i)));
    for (const [i, p] of players.entries()) {
      const f = p.g.gain;
      f.cancelScheduledValues(ctx.currentTime);
      f.setTargetAtTime(level(i), ctx.currentTime, 0.008);
    }
    drawWave();
  }
  modeButtons.forEach((b, i) => b.addEventListener('click', () => setMode(i)));
  function silence() {
    for (const p of players) {
      p.s.stop();
      p.s.disconnect();
      p.g.disconnect();
    }
    players = [];
  }
  function sync(mediaTime = pic.currentTime, target = ctx?.currentTime) {
    if (!buffers || pic.seeking || pic.paused || pic.ended || pic.readyState < 2 || ctx.state !== 'running')
      return;
    silence();
    const now = ctx.currentTime;
    masterStart = target - mediaTime;
    const when = Math.max(now, masterStart);
    const t = when - masterStart;
    if (t >= duration) return;
    for (const [i, b] of buffers.entries()) {
      const s = ctx.createBufferSource(),
        g = ctx.createGain();
      s.buffer = b;
      g.gain.value = level(i);
      s.connect(g);
      g.connect(ctx.destination);
      s.start(when, t);
      players.push({ s, g });
    }
    latencyFrames = 0;
  }
  let loop,
    priorCheck = 0,
    frameClock = typeof pic.requestVideoFrameCallback === 'function',
    lastFrame = -Infinity;
  function stampAt(pts) {
    const now = ctx.currentTime,
      stamp = ctx.getOutputTimestamp?.();
    if (stamp?.contextTime > 0 && Math.abs(pts - stamp.performanceTime) < 350)
      return stamp.contextTime + (pts - stamp.performanceTime) / 1000;
    return now + (pts - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
  }
  let resetFrame = true;
  function onFrame(now, frame) {
    pic.requestVideoFrameCallback(onFrame);
    lastFrame = now;
    if (!ctx || !buffers || pic.paused || pic.seeking || pic.ended || ctx.state !== 'running') return;
    if (Math.abs(frame.mediaTime - pic.currentTime) > 0.15) return;
    if (resetFrame) {
      resetFrame = false;
      if (pic.currentTime > 0.075) return;
    }
    const at = stampAt(frame.expectedDisplayTime);
    const delta = at - masterStart - frame.mediaTime;
    if (!players.length || (Math.abs(delta) > 0.026 && ++latencyFrames > 3)) sync(frame.mediaTime, at);
    else if (Math.abs(delta) <= 0.026) latencyFrames = 0;
  }
  if (frameClock) pic.requestVideoFrameCallback(onFrame);
  function tick(now) {
    repaint();
    if (pic.paused || pic.ended) return;
    if (now - priorCheck >= 100 && !pic.seeking && ctx && (!frameClock || now - lastFrame > 180)) {
      priorCheck = now;
      const drift = ctx.currentTime - masterStart - pic.currentTime;
      if (!players.length) sync();
      else if (Math.abs(drift) > 0.055) {
        if (++latencyFrames >= 2) sync();
      } else latencyFrames = 0;
    }
    loop = requestAnimationFrame(tick);
  }
  async function start() {
    if (pending) return;
    pending = true;
    try {
      if (!ctx) ctx = new AudioContext({ sampleRate: d.rate });
      const ready = ctx.resume();
      if (!prepared) prepared = Promise.all(d.sound.map(decode));
      $('status').textContent = buffers ? '' : 'Preparing stems…';
      await ready;
      buffers = await prepared;
      d.sound = null;
      if (pic.ended || pic.currentTime >= duration - 0.005) pic.currentTime = 0;
      await pic.play();
      $('status').textContent = '';
      showInitial = false;
      buttons();
    } catch (err) {
      $('status').textContent = 'Use the MP4 link for the combined track. ' + err.message;
    } finally {
      pending = false;
    }
  }
  function onToggle() {
    if (pic.paused) start();
    else pic.pause();
  }
  function jump(t, play) {
    silence();
    pic.currentTime = clamp(t - (play ? 0.16 : 0), 0, duration);
    repaint();
    if (play && pic.paused) start();
  }
  function next(dir) {
    const t = pic.currentTime;
    const current = d.cues.findLastIndex((e) => e.at <= t + 0.165);
    const c = d.cues[current + dir];
    jump(c?.at ?? (dir > 0 ? duration - 0.01 : 0), true);
  }
  toggle.addEventListener('click', onToggle);
  pic.addEventListener('click', onToggle);
  $('previous').addEventListener('click', () => next(-1));
  $('next').addEventListener('click', () => next(1));
  seek.max = duration;
  seek.addEventListener('input', () => jump(+seek.value, false));
  addEventListener('keydown', (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.code === 'Space' && !e.target.closest('button,input')) {
      e.preventDefault();
      onToggle();
    }
    if (['1', '2', '3'].includes(e.key)) setMode(Number(e.key) - 1);
  });
  pic.addEventListener('playing', () => {
    buttons();
    priorCheck = performance.now();
    if (!frameClock) sync();
    cancelAnimationFrame(loop);
    loop = requestAnimationFrame(tick);
  });
  pic.addEventListener('seeking', () => {
    resetFrame = true;
    silence();
  });
  pic.addEventListener('waiting', silence);
  pic.addEventListener('seeked', () => {
    repaint();
    priorCheck = performance.now();
    if (!frameClock) sync();
  });
  for (const k of ['pause', 'ended'])
    pic.addEventListener(k, () => {
      silence();
      cancelAnimationFrame(loop);
      buttons();
      repaint();
    });
  pic.addEventListener('error', () => {
    $('status').textContent = 'Keep this page next to mix.mp4.';
  });
  pic.addEventListener('loadeddata', () => {
    buttons();
    repaint();
  });
  addEventListener('resize', () => {
    drawWave();
    repaint();
  });
  buttons();
  repaint();
  drawWave();
  pic.src = 'mix.mp4';
})();
