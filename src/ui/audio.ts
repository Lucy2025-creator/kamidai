// @ts-nocheck
// Hybrid soundscape for KAMIDAI.
// Real, freely licensed music & SFX files live in public/audio/ (see public/audio/CREDITS.md).
// The original procedural WebAudio engine (koto/shamisen plucks, taiko hits, impact synthesis) is kept
// intact as a complete fallback: if a file is missing, cannot be decoded, or audio APIs are unavailable,
// the synthesised sound takes over silently. Nothing in here may throw or reject unhandled.
// Public API (unchanged): unlockAudio(), setVolumes(music, sfx), startMusic(theme?), stopMusic(),
// setMusicTheme(theme), sfx(name, arg?).
let ctx = null;
let masterGain = null, sfxGain = null, musicGain = null;
let musicTimer = null, musicOn = false, currentTheme = 'shrine';
let musicVol = 0.45, sfxVol = 0.7;

function ensure() {
  if (ctx) return ctx;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    masterGain = ctx.createGain(); masterGain.gain.value = 1; masterGain.connect(ctx.destination);
    sfxGain = ctx.createGain(); sfxGain.gain.value = sfxVol * 0.85; sfxGain.connect(masterGain);
    musicGain = ctx.createGain(); musicGain.gain.value = musicVol * 0.3; musicGain.connect(masterGain);
  } catch (e) { ctx = null; }
  return ctx;
}

function tone(o) {
  const c = ctx; if (!c) return;
  const t0 = c.currentTime + (o.delay || 0);
  const osc = c.createOscillator(); const g = c.createGain();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(o.freq, t0);
  if (o.slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, o.slideTo), t0 + o.dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.gain ?? 0.2), t0 + (o.attack ?? 0.008));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  let node = osc;
  if (o.lowpass) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lowpass; osc.connect(f); node = f; }
  node.connect(g); g.connect(o.dest || sfxGain);
  osc.start(t0); osc.stop(t0 + o.dur + 0.03);
}
function noise(o) {
  const c = ctx; if (!c) return;
  const t0 = c.currentTime + (o.delay || 0);
  const len = Math.max(0.05, o.dur + 0.05);
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * len), c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, o.decay ?? 1.6);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = o.filterType || 'bandpass'; f.frequency.setValueAtTime(o.freq || 1000, t0); f.Q.value = o.q ?? 0.8;
  if (o.sweep) f.frequency.exponentialRampToValueAtTime(Math.max(60, o.sweep), t0 + o.dur);
  const g = c.createGain(); g.gain.setValueAtTime(o.gain ?? 0.3, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  src.connect(f); f.connect(g); g.connect(o.dest || sfxGain);
  src.start(t0); src.stop(t0 + o.dur + 0.05);
}

const SCALE = [293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25, 783.99, 880.0];
const PATTERNS = {
  shrine: [0, 2, 4, 3, 5, 4, 2, 1, 0, 2, 5, 6, 4, 3, 2, 1],
  blade: [3, 2, 4, 3, 5, 3, 2, 0, 3, 2, 4, 5, 3, 2, 1, 0],
  oni: [0, 0, 3, 2, 0, 0, 4, 3, 0, 2, 3, 4, 2, 0, 1, 0],
  onmyo: [5, 4, 3, 5, 6, 4, 3, 2, 5, 6, 7, 6, 4, 3, 2, 1],
  shinobi: [4, 5, 4, 2, 3, 5, 4, 2, 6, 5, 4, 2, 3, 4, 2, 0],
};
function pluck(freq, when, gain = 0.16, dest = musicGain) {
  const c = ctx; if (!c) return;
  const t0 = c.currentTime + when;
  for (const [mult, type, g] of [[1, 'triangle', 1], [2, 'sine', 0.35], [3.01, 'sine', 0.12]]) {
    const o = c.createOscillator(); const gg = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq * mult, t0);
    gg.gain.setValueAtTime(0.0001, t0); gg.gain.exponentialRampToValueAtTime(gain * g, t0 + 0.012); gg.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.6 / mult + 0.3);
    o.connect(gg); gg.connect(dest); o.start(t0); o.stop(t0 + 2.2);
  }
}
let tickCount = 0;
function musicTick() {
  if (!ctx || !musicOn) return;
  const pat = PATTERNS[currentTheme] || PATTERNS.shrine;
  const idx = pat[tickCount % pat.length];
  const note = SCALE[idx % SCALE.length];
  pluck(note, 0, 0.14);
  if (tickCount % 4 === 0) pluck(SCALE[0] / 2, 0, 0.16);
  if (tickCount % 8 === 4) pluck(note * 1.5, 0.28, 0.08);
  if (tickCount % 4 === 2) pluck(note * 2, 0.5, 0.055);
  if (tickCount % 8 === 0 || tickCount % 8 === 3) {
    const c = ctx; const t0 = c.currentTime;
    const o = c.createOscillator(); const g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(62, t0); o.frequency.exponentialRampToValueAtTime(42, t0 + 0.28);
    g.gain.setValueAtTime(0.35, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.4); o.connect(g); g.connect(musicGain); o.start(t0); o.stop(t0 + 0.45);
  }
  tickCount++;
}

// ---------------------------------------------------------------------------
// Small helpers shared by the file-based audio layer
// ---------------------------------------------------------------------------
function clamp01(v) { return v > 0 ? (v < 1 ? v : 1) : 0; }
function nowMs() {
  try { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); } catch (e) { return Date.now(); }
}
function assetUrl(rel) {
  let base = './';
  try {
    // Vite replaces import.meta.env.BASE_URL with the configured base ('./' in vite.config.ts).
    if (import.meta.env && import.meta.env.BASE_URL) base = import.meta.env.BASE_URL;
  } catch (e) { /* raw import / tests: keep './' */ }
  if (base.charAt(base.length - 1) !== '/') base += '/';
  return base + 'audio/' + rel;
}
let oggSupport = null;
function canPlayOgg() {
  if (oggSupport !== null) return oggSupport;
  oggSupport = false;
  try {
    if (typeof Audio === 'undefined') return false;
    let probe = null;
    try { probe = (typeof document !== 'undefined' && document.createElement) ? document.createElement('audio') : null; } catch (e) { probe = null; }
    if (!probe) { try { probe = new Audio(); } catch (e) { probe = null; } }
    if (!probe) return false;
    if (typeof probe.canPlayType !== 'function') { oggSupport = true; return true; }
    oggSupport = !!probe.canPlayType('audio/ogg; codecs="vorbis"');
  } catch (e) { oggSupport = false; }
  return oggSupport;
}
function setElVolume(el, v) {
  try { el.volume = clamp01(v); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Background music files (HTMLAudioElement, looped, cross-faded)
// ---------------------------------------------------------------------------
const MUSIC_MASTER = 0.7;      // keeps real music at a background level (old synth path used 0.3 * slider)
const MUSIC_FADE_MS = 900;     // cross-fade duration
const MUSIC_RAMP_MS = 50;      // gain ramp tick
// trim normalises each track's measured integrated loudness (~-16 LUFS for 'calm') before MUSIC_MASTER,
// so the loud, compressed battle loops do not blow out the speakers when switching from the calm track.
const MUSIC_TRACKS = {
  calm: { src: 'music/calm_hot_springs_town.ogg', trim: 0.99 },   // Hot Springs Town — Kistol — CC0
  battle: { src: 'music/battle_epic_battle_j.ogg', trim: 0.42 },  // EpicBattle_J (loop) — PeriTune — CC BY 4.0
  boss: { src: 'music/boss_kengeki.ogg', trim: 0.37 },            // Kengeki (loop) — PeriTune — CC BY 4.0
};
const THEME_MOOD = { shrine: 'calm', onmyo: 'calm', blade: 'battle', shinobi: 'battle', oni: 'boss' };
function moodForTheme(theme) { return THEME_MOOD[theme] || 'calm'; }

const musicTracks = Object.create(null); // mood -> { el, trim, cur, failed, blocked, playPending }
let realActiveMood = null;   // mood currently asked to play through a file
let synthFallback = false;   // true while the WebAudio synth is standing in for files
let musicTicker = null;
let lastRampAt = 0;
let themeExplicit = false;   // a caller pinned the theme (startMusic('blade') / setMusicTheme)
let screenObserver = null;
let preloadTimer = null;
let preloadDone = false;
let duckUntil = 0, duckLevel = 1;

function autoThemeFromScreen() {
  try {
    if (typeof document === 'undefined' || !document.querySelector) return 'shrine';
    const root = document.querySelector('.app-root');
    const cls = root && typeof root.className === 'string' ? root.className : '';
    // App.tsx renders <div className={`app-root screen-${screen}`}>; '.' never appears in the class list.
    return /(?:^|\s)screen-battle(?:\s|$)/.test(cls) ? 'blade' : 'shrine';
  } catch (e) { return 'shrine'; }
}
function onScreenChange() {
  if (themeExplicit) return;
  const next = autoThemeFromScreen();
  if (next === currentTheme) return;
  currentTheme = next;
  if (musicOn) syncMusicSource();
}
function ensureScreenObserver() {
  if (screenObserver || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  try {
    const root = document.querySelector && document.querySelector('.app-root');
    if (root) {
      screenObserver = new MutationObserver(onScreenChange);
      screenObserver.observe(root, { attributes: true, attributeFilter: ['class'] });
      return;
    }
    if (!document.body) return;
    // App shell not mounted yet: wait for .app-root, then observe its class list.
    screenObserver = new MutationObserver(() => {
      const r = document.querySelector && document.querySelector('.app-root');
      if (!r) return;
      try { screenObserver.disconnect(); } catch (e) { /* ignore */ }
      screenObserver = new MutationObserver(onScreenChange);
      screenObserver.observe(r, { attributes: true, attributeFilter: ['class'] });
      onScreenChange();
    });
    screenObserver.observe(document.body, { childList: true, subtree: true });
  } catch (e) { screenObserver = null; }
}

function ensureTrack(mood) {
  if (musicTracks[mood]) return musicTracks[mood];
  const def = MUSIC_TRACKS[mood];
  if (!def || typeof Audio === 'undefined') return null;
  const t = { mood, el: null, trim: def.trim || 1, cur: 0, failed: false, blocked: false, playPending: false };
  musicTracks[mood] = t;
  try {
    if (!canPlayOgg()) { t.failed = true; return t; }
    const el = new Audio();
    el.preload = 'auto';
    el.loop = true;
    el.autoplay = false;
    try { el.volume = 0; } catch (e) { /* start silent; the ramp ticker fades us in */ }
    try { el.playsInline = true; } catch (e) { /* ignore */ }
    el.addEventListener('error', () => failTrack(t));
    el.src = assetUrl(def.src);
    t.el = el;
  } catch (e) { t.failed = true; t.el = null; }
  return t;
}
function failTrack(t) {
  if (!t || t.failed) return;
  t.failed = true; t.cur = 0;
  try { if (t.el) t.el.pause(); } catch (e) { /* ignore */ }
  if (realActiveMood === t.mood && musicOn) {
    realActiveMood = null;
    synthFallback = true;
    startSynth();
  }
}
function tryPlay(t) {
  if (!t || !t.el || t.failed || t.playPending) return;
  t.playPending = true;
  try {
    const p = t.el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => { t.playPending = false; t.blocked = false; })
        .catch((err) => {
          t.playPending = false;
          const name = err && err.name;
          if (name === 'NotAllowedError') { t.blocked = true; return; } // autoplay gate: retry on next gesture
          if (name === 'AbortError') return;                            // interrupted by pause/switch
          failTrack(t);
        });
    } else { t.playPending = false; }
  } catch (e) { t.playPending = false; failTrack(t); }
}
function retryBlockedMusic() {
  if (!musicOn || synthFallback || !realActiveMood) return;
  const t = musicTracks[realActiveMood];
  if (t && t.el && !t.failed && t.blocked) { t.blocked = false; tryPlay(t); }
}
function startSynth() {
  if (!ctx || musicTimer) return;
  musicTimer = setInterval(musicTick, 980);
  musicTick();
}
function stopSynth() {
  if (musicTimer) clearInterval(musicTimer);
  musicTimer = null;
}
function ensureRampTicker() {
  if (musicTicker || typeof setInterval === 'undefined') return;
  lastRampAt = nowMs();
  musicTicker = setInterval(realMusicTick, MUSIC_RAMP_MS);
}
function stopRampTicker() {
  if (musicTicker) clearInterval(musicTicker);
  musicTicker = null;
}
function currentDuck(now) { return now < duckUntil ? duckLevel : 1; }
function realMusicTick() {
  const now = nowMs();
  let dt = now - lastRampAt;
  lastRampAt = now;
  if (!(dt > 0) || dt > 500) dt = MUSIC_RAMP_MS;
  const duck = currentDuck(now);
  let anyLive = false;
  for (const mood in musicTracks) {
    const t = musicTracks[mood];
    if (!t || !t.el || t.failed) continue;
    const live = musicOn && !synthFallback && realActiveMood === mood;
    const want = live ? clamp01(musicVol * MUSIC_MASTER * t.trim * duck) : 0;
    const step = dt / MUSIC_FADE_MS;
    if (t.cur < want) t.cur = Math.min(want, t.cur + step);
    else if (t.cur > want) t.cur = Math.max(want, t.cur - step);
    setElVolume(t.el, t.cur);
    if (t.cur > 0.0005) anyLive = true;
    if (live) {
      if (t.el.paused && !t.blocked && !t.playPending && t.cur > 0.0005) tryPlay(t);
    } else if (t.cur <= 0.0005) {
      if (!t.el.paused) { try { t.el.pause(); } catch (e) { /* ignore */ } }
      t.blocked = false;
    }
  }
  const keepTicking = musicOn && !synthFallback && !!realActiveMood;
  if (!anyLive && !keepTicking) stopRampTicker();
}
function duckMusic(factor, ms) {
  if (!musicOn || synthFallback) return;
  const now = nowMs();
  if (now < duckUntil && factor >= duckLevel) return; // an existing, deeper duck wins
  duckLevel = clamp01(factor);
  duckUntil = now + Math.max(0, ms || 0);
  ensureRampTicker();
}
function warmSfx(names) {
  try {
    if (!canPlayOgg()) return;
    for (let i = 0; i < names.length; i++) {
      const name = names[i]; const def = SFX_FILES[name]; if (!def) continue;
      const v = sfxVariant(name, 0);
      if (v && !v.failed && v.pool.length === 0) {
        const a = makeAudioEl(v.src);
        if (a) { a.addEventListener('error', () => { v.failed = true; }); v.pool.push(a); }
      }
    }
  } catch (e) { /* ignore */ }
}
function schedulePreload(activeMood) {
  if (preloadDone || preloadTimer || typeof setTimeout === 'undefined') return;
  preloadDone = true;
  // Lazily preload the other tracks + common UI SFX once the first track is running.
  preloadTimer = setTimeout(() => {
    preloadTimer = null;
    try {
      for (const mood in MUSIC_TRACKS) { if (mood !== activeMood && !musicTracks[mood]) ensureTrack(mood); }
    } catch (e) { /* ignore */ }
    warmSfx(['click', 'hover', 'select', 'draw', 'play', 'hit', 'slash', 'heavy']);
  }, 1200);
}
function syncMusicSource() {
  if (!musicOn) return;
  const mood = moodForTheme(currentTheme);
  if (realActiveMood === mood && !synthFallback && musicTracks[mood] && !musicTracks[mood].failed) {
    ensureRampTicker();
    retryBlockedMusic();
    return;
  }
  const t = ensureTrack(mood);
  if (t && !t.failed) {
    realActiveMood = mood;
    synthFallback = false;
    stopSynth();
    ensureRampTicker();
    tryPlay(t);
    schedulePreload(mood);
    return;
  }
  // No playable file for this mood -> original procedural music engine.
  realActiveMood = null;
  synthFallback = true;
  startSynth();
}

// ---------------------------------------------------------------------------
// Real SFX files (per-name variant pools, round-robin, lazy element creation)
// ---------------------------------------------------------------------------
const SFX_MASTER = 0.85; // matches the synth path's sfxVol * 0.85
// name -> { files: [[relativePath, per-file trim], ...], voices: max simultaneous copies, gain?, duck?: [factor, ms] }
// per-file trim values come from measuring each clip's integrated loudness (see CREDITS.md / report).
const SFX_FILES = {
  click: { files: [['sfx/click_1.ogg', 0.9], ['sfx/click_2.ogg', 0.9]], voices: 2 },
  hover: { files: [['sfx/hover.ogg', 0.6]], voices: 2 },
  select: { files: [['sfx/select.ogg', 0.9]], voices: 2 },
  error: { files: [['sfx/error.ogg', 0.85]], voices: 2 },
  play: { files: [['sfx/play.ogg', 0.95]], voices: 2 },
  draw: { files: [['sfx/draw.ogg', 1.0]], voices: 3 },
  slash: { files: [['sfx/slash_1.ogg', 0.36], ['sfx/slash_2.ogg', 0.6]], voices: 3 },
  attack: { files: [['sfx/slash_1.ogg', 0.36], ['sfx/slash_2.ogg', 0.6]], voices: 3 },
  hit: { files: [['sfx/hit_1.ogg', 1.0], ['sfx/hit_2.ogg', 1.0]], voices: 3 },
  heavy: { files: [['sfx/heavy_1.ogg', 1.0], ['sfx/heavy_2.ogg', 1.0]], voices: 3 },
  heal: { files: [['sfx/heal.ogg', 0.7]], voices: 2 },
  shield: { files: [['sfx/shield_1.ogg', 0.5], ['sfx/shield_2.ogg', 0.52]], voices: 3 },
  summon: { files: [['sfx/summon.ogg', 1.0]], voices: 2 },
  fire: { files: [['sfx/fire.ogg', 0.7]], voices: 3 },
  thunder: { files: [['sfx/thunder.ogg', 1.0]], voices: 2 },
  ice: { files: [['sfx/ice.ogg', 0.8]], voices: 2 },
  poison: { files: [['sfx/poison.ogg', 1.0]], voices: 2 },
  death: { files: [['sfx/death.ogg', 0.92]], voices: 2 },
  victory: { files: [['sfx/victory.ogg', 1.0]], voices: 1, duck: [0.3, 3200] },
  defeat: { files: [['sfx/defeat.ogg', 0.8]], voices: 1, duck: [0.25, 7600] },
  winFight: { files: [['sfx/victory.ogg', 1.0]], voices: 1, duck: [0.3, 3200] },
  coin: { files: [['sfx/coin.ogg', 1.0]], voices: 3 },
  pack: { files: [['sfx/pack_open.ogg', 1.0]], voices: 2 },
  open: { files: [['sfx/pack_open.ogg', 1.0]], voices: 2 },
  reveal: { files: [['sfx/reveal_1.ogg', 0.95], ['sfx/reveal_2.ogg', 1.0]], voices: 4 },
  achievement: { files: [['sfx/achievement.ogg', 1.0]], voices: 1, duck: [0.45, 4500] },
  upgrade: { files: [['sfx/upgrade.ogg', 0.95]], voices: 1, duck: [0.6, 2500] },
  step: { files: [['sfx/step.ogg', 0.8]], voices: 2 },
};
const sfxVariants = Object.create(null); // name -> [{ src, trim, pool: [Audio], next, failed }]
const sfxCounters = Object.create(null); // name -> variant round-robin counter
function sfxVariant(name, index) {
  const def = SFX_FILES[name];
  if (!def) return null;
  let list = sfxVariants[name];
  if (!list) {
    list = sfxVariants[name] = def.files.map((f) => ({ src: f[0], trim: f[1] == null ? 1 : f[1], pool: [], next: 0, failed: false }));
  }
  return list[index % list.length];
}
function makeAudioEl(src) {
  if (typeof Audio === 'undefined') return null;
  try {
    const a = new Audio();
    a.preload = 'auto';
    a.src = assetUrl(src);
    return a;
  } catch (e) { return null; }
}
function playSfxFile(name, arg) {
  const def = SFX_FILES[name];
  if (!def || !canPlayOgg()) return false;
  const total = def.files.length;
  let idx = 0;
  if (name === 'reveal') {
    idx = (arg | 0) >= 2 ? (1 % total) : 0; // rare reveals use the brighter gem chime
  } else {
    const n = sfxCounters[name] = (sfxCounters[name] || 0) + 1;
    idx = (n - 1) % total;
  }
  const boost = name === 'reveal' ? 1 + Math.min(3, Math.max(0, arg | 0)) * 0.04 : 1;
  for (let attempt = 0; attempt < total; attempt++) {
    const v = sfxVariant(name, (idx + attempt) % total);
    if (!v || v.failed) continue;
    let voice = null;
    for (let k = 0; k < v.pool.length; k++) {
      const a = v.pool[k];
      if (a.paused || a.ended) { voice = a; break; }
    }
    if (!voice && v.pool.length < (def.voices || 2)) {
      const a = makeAudioEl(v.src);
      if (!a) { v.failed = true; continue; }
      a.addEventListener('error', () => { v.failed = true; });
      v.pool.push(a);
      voice = a;
    }
    if (!voice) { voice = v.pool[v.next % v.pool.length]; v.next++; }
    try { if (voice.currentTime > 0.001) voice.currentTime = 0; } catch (e) { /* ignore */ }
    setElVolume(voice, clamp01(sfxVol * SFX_MASTER * (v.trim || 1) * (def.gain == null ? 1 : def.gain) * boost));
    const fallback = () => { try { SFX[name]?.(arg || 0); } catch (e) { /* ignore */ } };
    try {
      const p = voice.play();
      if (p && typeof p.then === 'function') {
        p.catch((err) => {
          const n = err && err.name;
          if (n === 'AbortError') return;              // interrupted by a retrigger; harmless
          if (n !== 'NotAllowedError') v.failed = true; // missing/undecodable file: never try it again
          fallback();                                   // ...and play the synth version instead
        });
      }
      return true;
    } catch (e) {
      v.failed = true; // try the next variant, or fall through to synth
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
export function unlockAudio() {
  const c = ensure();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
  ensureScreenObserver();
  retryBlockedMusic();
}
export function setVolumes(music, sfx) {
  if (music != null) {
    musicVol = clamp01(Number(music));
    if (musicGain) musicGain.gain.value = musicVol * 0.3;
    if (musicOn && realActiveMood && musicTracks[realActiveMood]) ensureRampTicker();
  }
  if (sfx != null) {
    sfxVol = clamp01(Number(sfx));
    if (sfxGain) sfxGain.gain.value = sfxVol * 0.85;
  }
}
export function startMusic(theme) {
  const explicit = typeof theme === 'string' && theme.length > 0;
  if (explicit) { currentTheme = theme; themeExplicit = true; }
  else if (!themeExplicit) { currentTheme = autoThemeFromScreen(); }
  ensureScreenObserver();
  const c = ensure();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
  if (!c && typeof Audio === 'undefined') return; // truly headless: stay silent, no timers
  if (musicOn) { syncMusicSource(); return; }
  musicOn = true; tickCount = 0;
  syncMusicSource();
}
export function stopMusic() {
  musicOn = false;
  stopSynth();
  realActiveMood = null;
  if (musicTicker) {
    ensureRampTicker(); // let real tracks fade out, then the ticker pauses them and stops itself
  } else {
    for (const mood in musicTracks) {
      const t = musicTracks[mood];
      if (!t) continue;
      t.cur = 0;
      if (t.el) { try { t.el.pause(); } catch (e) { /* ignore */ } }
      t.blocked = false;
    }
  }
}
export function setMusicTheme(theme) {
  currentTheme = theme || 'shrine';
  themeExplicit = true;
  if (musicOn) syncMusicSource();
}

const SFX = {
  click() { tone({ freq: 660, dur: 0.07, type: 'triangle', gain: 0.14 }); tone({ freq: 990, dur: 0.05, type: 'sine', gain: 0.08, delay: 0.02 }); },
  hover() { tone({ freq: 880, dur: 0.05, type: 'sine', gain: 0.05 }); },
  select() { tone({ freq: 523, dur: 0.09, type: 'triangle', gain: 0.13 }); tone({ freq: 784, dur: 0.11, type: 'sine', gain: 0.1, delay: 0.04 }); },
  error() { tone({ freq: 180, dur: 0.16, type: 'sawtooth', gain: 0.1, slideTo: 120 }); },
  play() { noise({ freq: 700, dur: 0.28, gain: 0.16, sweep: 2600, q: 0.7 }); tone({ freq: 392, dur: 0.12, type: 'triangle', gain: 0.12, delay: 0.04 }); tone({ freq: 587, dur: 0.2, type: 'sine', gain: 0.11, delay: 0.08 }); },
  draw() { noise({ freq: 2400, dur: 0.1, gain: 0.08, q: 1 }); },
  slash() { noise({ freq: 2800, dur: 0.18, gain: 0.3, sweep: 500, q: 1.4 }); tone({ freq: 1320, dur: 0.12, type: 'sawtooth', gain: 0.08, slideTo: 300 }); },
  hit() { noise({ freq: 260, dur: 0.16, gain: 0.38, filterType: 'lowpass' }); tone({ freq: 130, dur: 0.16, type: 'sine', gain: 0.3, slideTo: 55 }); },
  heavy() { noise({ freq: 170, dur: 0.32, gain: 0.5, filterType: 'lowpass' }); tone({ freq: 95, dur: 0.32, type: 'sine', gain: 0.4, slideTo: 38 }); tone({ freq: 50, dur: 0.2, type: 'square', gain: 0.1, delay: 0.02 }); },
  heal() { [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f, dur: 0.3, type: 'sine', gain: 0.1, delay: i * 0.06 })); },
  shield() { tone({ freq: 300, dur: 0.25, type: 'triangle', gain: 0.12, slideTo: 620 }); noise({ freq: 4200, dur: 0.14, gain: 0.06, q: 2 }); },
  summon() { const c = ctx; if (!c) return; for (let i = 0; i < 4; i++) tone({ freq: 500 + i * 140, dur: 0.16, type: 'triangle', gain: 0.08, delay: i * 0.04 }); noise({ freq: 1200, dur: 0.24, gain: 0.1, sweep: 2600, q: 2 }); },
  fire() { noise({ freq: 380, dur: 0.38, gain: 0.32, filterType: 'lowpass', sweep: 140 }); noise({ freq: 1800, dur: 0.22, gain: 0.12, q: 0.8 }); },
  thunder() { noise({ freq: 5200, dur: 0.1, gain: 0.32, filterType: 'highpass' }); noise({ freq: 150, dur: 0.5, gain: 0.45, filterType: 'lowpass' }); tone({ freq: 70, dur: 0.4, type: 'sawtooth', gain: 0.12, slideTo: 36, delay: 0.02 }); },
  ice() { tone({ freq: 1800, dur: 0.2, type: 'sine', gain: 0.1, slideTo: 2600 }); noise({ freq: 4800, dur: 0.22, gain: 0.12, filterType: 'highpass' }); },
  poison() { tone({ freq: 240, dur: 0.28, type: 'sine', gain: 0.12, slideTo: 150 }); noise({ freq: 900, dur: 0.22, gain: 0.08, q: 2 }); },
  death() { tone({ freq: 260, dur: 0.32, type: 'triangle', gain: 0.16, slideTo: 80 }); noise({ freq: 500, dur: 0.22, gain: 0.14 }); },
  victory() { [523, 659, 784, 1047, 1319].forEach((f, i) => { tone({ freq: f, dur: 0.55, type: 'triangle', gain: 0.17, delay: i * 0.12 }); tone({ freq: f / 2, dur: 0.5, type: 'sine', gain: 0.1, delay: i * 0.12 }); }); noise({ freq: 120, dur: 0.5, gain: 0.28, filterType: 'lowpass' }); },
  defeat() { [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, dur: 0.55, type: 'triangle', gain: 0.16, delay: i * 0.18, lowpass: 800 })); noise({ freq: 100, dur: 0.7, gain: 0.25, filterType: 'lowpass' }); },
  coin() { tone({ freq: 1320, dur: 0.08, type: 'square', gain: 0.06 }); tone({ freq: 1760, dur: 0.12, type: 'triangle', gain: 0.09, delay: 0.05 }); },
  pack() { noise({ freq: 1200, dur: 0.3, gain: 0.2, sweep: 4200, q: 0.8 }); tone({ freq: 660, dur: 0.2, type: 'triangle', gain: 0.12, delay: 0.1 }); },
  reveal(rarity = 0) { const base = [392, 523, 659, 784][rarity] || 392; tone({ freq: base, dur: 0.35, type: 'triangle', gain: 0.14 }); tone({ freq: base * 1.5, dur: 0.4, type: 'sine', gain: 0.1, delay: 0.06 }); if (rarity >= 2) { [0, 0.08, 0.16].forEach((d, i) => tone({ freq: 1200 + i * 300, dur: 0.4, type: 'sine', gain: 0.08, delay: 0.15 + d })); } if (rarity === 3) { noise({ freq: 300, dur: 0.6, gain: 0.25, filterType: 'lowpass' }); [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f * 1.5, dur: 0.6, type: 'triangle', gain: 0.1, delay: 0.2 + i * 0.07 })); } },
  achievement() { [659, 784, 1047, 1319].forEach((f, i) => tone({ freq: f, dur: 0.5, type: 'triangle', gain: 0.15, delay: i * 0.1 })); },
  upgrade() { tone({ freq: 440, dur: 0.18, type: 'triangle', gain: 0.14, slideTo: 880 }); tone({ freq: 880, dur: 0.3, type: 'sine', gain: 0.1, delay: 0.15 }); },
  step() { tone({ freq: 300, dur: 0.08, type: 'triangle', gain: 0.1 }); },
  winFight() { [392, 523, 659, 784].forEach((f, i) => tone({ freq: f, dur: 0.4, type: 'triangle', gain: 0.14, delay: i * 0.08 })); },
};

export function sfx(name, arg = 0) {
  if (typeof name !== 'string') return;
  let c = null;
  try { c = ensure(); } catch (e) { c = null; }
  if (c && c.state === 'suspended') {
    try { const p = c.resume(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { /* ignore */ }
  }
  retryBlockedMusic();
  const def = SFX_FILES[name];
  if (def && def.duck) { try { duckMusic(def.duck[0], def.duck[1]); } catch (e) { /* ignore */ } }
  try {
    if (playSfxFile(name, arg)) return;
  } catch (e) { /* fall through to synth */ }
  try { SFX[name]?.(arg || 0); } catch (e) { /* ignore audio errors */ }
}
