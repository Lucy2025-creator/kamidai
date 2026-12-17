// @ts-nocheck
// KAMIDAI 3D diorama stage: cel-shaded floating shrine arena, procedural cel characters, theatrical VFX.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CARD_MAP } from '../../game/cards.js';
import { unitRole, unitRoleInfo } from '../../game/engine.js';
import { buildCharacter, resolveModelKind, HERO_TOKENS, toon } from './characters';
import { createKayKitFigure } from './gltfCharacters';

// Three-line formation: slots 0-1 = front row (left/right), slot 2 = mid row (centre),
// slots 3-4 = back row (left/right). Same 5 slots, same order, only the 3D coordinates changed.
export const SLOT_X = [-1.55, 1.55, 0, -1.55, 1.55];
export const SIDE_Z = { player: 1.95, enemy: -1.95 };
export const SLOT_Z = [1.95, 1.95, 2.95, 3.95, 3.95];
export const SLOT_SCALE = [1, 1, 0.94, 0.86, 0.86];
export const slotWorldZ = (side, slot) => (side === 'player' ? 1 : -1) * (SLOT_Z[slot] || 1.95);
export const LEADER_ANCHOR = { player: new THREE.Vector3(0, 1.5, 4.9), enemy: new THREE.Vector3(0, 1.6, -4.9) };

const THEMES = {
  blade: { top: 0x070917, mid: 0x241637, horizon: 0xb43e55, below: 0x1b0d1b, petal: 0xff9fb8, accent: 0xffcf7a, moon: 0xffe7c2 },
  shrine: { top: 0x0a0a22, mid: 0x2c1c4a, horizon: 0xc65f7d, below: 0x1d1023, petal: 0xffb4cd, accent: 0xffd6e2, moon: 0xfff0d4 },
  oni: { top: 0x0c0710, mid: 0x321226, horizon: 0xb4432a, below: 0x1d0b0d, petal: 0xff8c5a, accent: 0xffc45c, moon: 0xffdca8 },
  onmyo: { top: 0x05071c, mid: 0x14164a, horizon: 0x4a4fbe, below: 0x0b0c24, petal: 0xa8b8ff, accent: 0x7ce8ff, moon: 0xe8f0ff },
  shinobi: { top: 0x030d16, mid: 0x0b2638, horizon: 0x1a6a77, below: 0x05121a, petal: 0x7fe7d3, accent: 0x46d8bd, moon: 0xe2fff6 },
  neutral: { top: 0x0a0a22, mid: 0x2c1c4a, horizon: 0xc65f7d, below: 0x1d1023, petal: 0xffb4cd, accent: 0xffd6e2, moon: 0xfff0d4 },
};

const MOTIF_COLORS = {
  flame: 0xff8a3c, oni: 0xff6a4a, thunder: 0x8fe6ff, star: 0xc6b4ff, talisman: 0xd0a6ff, moon: 0xffe3a8, sakura: 0xff9fbd,
  fox: 0xffb45e, blade: 0xffe0c2, armor: 0xffc36e, club: 0xff7a4a, bell: 0xffe3a8, shrine: 0xff9a8a, poison: 0x8fe071,
  kunai: 0x9fe6d6, shinobi: 0x7de0c5, shadow: 0x8a86ff, shuriken: 0x9fe6e2, lantern: 0xffb45e, ghost: 0xcbb8ff,
  travel: 0xffcf8a, bamboo: 0x8fe0a2, paper: 0xffe8c8, curse: 0xd94f8a,
};

// ---------------- texture helpers ----------------
const texCache = new Map();
function glowTexture(hex) {
  const key = 'glow' + hex;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = 128; c.height = 128; const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.28, rgbaStr(hex, 0.95)); g.addColorStop(0.6, rgbaStr(hex, 0.35)); g.addColorStop(1, rgbaStr(hex, 0));
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; texCache.set(key, t); return t;
}
// Round status badges floating above 3D pieces (燃/毒/冻/伤/弱/盾).
function statusIconTexture(glyph, color) {
  const key = 'st:' + glyph + ':' + color;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = 96; c.height = 96; const x = c.getContext('2d');
  x.clearRect(0, 0, 96, 96);
  const g = x.createRadialGradient(48, 44, 4, 48, 48, 46);
  g.addColorStop(0, 'rgba(26,20,38,0.96)'); g.addColorStop(0.72, 'rgba(18,14,28,0.95)'); g.addColorStop(1, 'rgba(18,14,28,0.55)');
  x.fillStyle = g; x.beginPath(); x.arc(48, 48, 43, 0, Math.PI * 2); x.fill();
  x.lineWidth = 5; x.strokeStyle = color; x.globalAlpha = 0.95; x.beginPath(); x.arc(48, 48, 40, 0, Math.PI * 2); x.stroke();
  x.globalAlpha = 1; x.fillStyle = '#fff8ef'; x.font = 'bold 46px "Microsoft YaHei", "Microsoft YaHei UI", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.shadowColor = color; x.shadowBlur = 10; x.fillText(glyph, 48, 50);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; texCache.set(key, t); return t;
}
function cloudTexture() {
  const key = 'cloud';
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = 256; c.height = 128; const x = c.getContext('2d');
  const puffs = [[70, 78, 46], [120, 60, 58], [172, 74, 48], [196, 90, 34], [44, 92, 32], [136, 92, 56]];
  for (const [cx, cy, r] of puffs) {
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.55, 'rgba(255,235,245,0.55)'); g.addColorStop(1, 'rgba(255,220,240,0)');
    x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; texCache.set(key, t); return t;
}
function petalTexture() {
  const key = 'petal';
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = 32; c.height = 32; const x = c.getContext('2d');
  x.fillStyle = '#ffd7e6'; x.beginPath(); x.ellipse(16, 16, 7, 12, 0.6, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#ff9fbe'; x.beginPath(); x.ellipse(18, 18, 4, 7, 0.6, 0, Math.PI * 2); x.fill();
  const t = new THREE.CanvasTexture(c); texCache.set(key, t); return t;
}
function talismanTexture(txt = '符', color = '#d9c4ff') {
  const key = 'tal' + txt + color;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = 64; c.height = 96; const x = c.getContext('2d');
  x.fillStyle = '#fff2da'; x.fillRect(4, 4, 56, 88); x.strokeStyle = color; x.lineWidth = 4; x.strokeRect(7, 7, 50, 82);
  x.fillStyle = color; x.font = "700 44px 'STKaiti','KaiTi',serif"; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(txt, 32, 44);
  x.lineWidth = 3; x.strokeStyle = color; x.beginPath(); x.moveTo(20, 72); x.quadraticCurveTo(32, 62, 44, 72); x.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; texCache.set(key, t); return t;
}
function floorTexture() {
  const key = 'floor';
  if (texCache.has(key)) return texCache.get(key);
  const S = 1024; const c = document.createElement('canvas'); c.width = S; c.height = S; const x = c.getContext('2d');
  x.fillStyle = '#1a1a30'; x.fillRect(0, 0, S, S);
  const cx = S / 2, cy = S / 2;
  const g = x.createRadialGradient(cx, cy, 20, cx, cy, S * 0.5);
  g.addColorStop(0, '#34335c'); g.addColorStop(0.55, '#252547'); g.addColorStop(1, '#141428');
  x.fillStyle = g; x.beginPath(); x.arc(cx, cy, S * 0.5, 0, Math.PI * 2); x.fill();
  // stone tile rings
  x.strokeStyle = 'rgba(140,150,200,0.12)'; x.lineWidth = 2;
  for (let r = 90; r < 505; r += 82) { x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.stroke(); }
  for (let i = 0; i < 24; i++) { const a = i * Math.PI / 12; x.beginPath(); x.moveTo(cx + Math.cos(a) * 60, cy + Math.sin(a) * 60); x.lineTo(cx + Math.cos(a) * 505, cy + Math.sin(a) * 505); x.stroke(); }
  // gold rings
  for (const [r, w, a] of [[180, 5, 0.55], [462, 7, 0.7], [486, 2, 0.45]]) { x.strokeStyle = `rgba(232,188,114,${a})`; x.lineWidth = w; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.stroke(); }
  // central seal
  x.fillStyle = 'rgba(150,26,44,0.85)'; x.beginPath(); x.arc(cx, cy, 74, 0, Math.PI * 2); x.fill();
  x.strokeStyle = 'rgba(255,220,160,0.8)'; x.lineWidth = 4; x.beginPath(); x.arc(cx, cy, 74, 0, Math.PI * 2); x.stroke();
  x.fillStyle = '#ffe6b5'; x.font = "700 86px 'STKaiti','KaiTi',serif"; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('神', cx, cy + 6);
  // star lines
  x.strokeStyle = 'rgba(255,214,150,0.28)'; x.lineWidth = 3;
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 + Math.PI / 8; x.beginPath(); x.moveTo(cx + Math.cos(a) * 190, cy + Math.sin(a) * 190); x.lineTo(cx + Math.cos(a) * 455, cy + Math.sin(a) * 455); x.stroke(); }
  // wave motif outer
  x.strokeStyle = 'rgba(124,232,255,0.24)'; x.lineWidth = 4;
  for (let r = 410; r < 450; r += 12) {
    x.beginPath();
    for (let a = 0; a <= 64; a++) { const ang = a / 64 * Math.PI * 2; const rr = r + Math.sin(ang * 12) * 6; const px = cx + Math.cos(ang) * rr, py = cy + Math.sin(ang) * rr; if (a === 0) x.moveTo(px, py); else x.lineTo(px, py); }
    x.stroke();
  }
  // split line (under / over side) warm glow
  const lg = x.createLinearGradient(0, cy - 20, 0, cy + 20); lg.addColorStop(0, 'rgba(255,120,90,0)'); lg.addColorStop(0.5, 'rgba(255,140,100,0.45)'); lg.addColorStop(1, 'rgba(255,120,90,0)');
  x.fillStyle = lg; x.fillRect(80, cy - 20, S - 160, 40);
  // subtle noise
  for (let i = 0; i < 1800; i++) { x.fillStyle = `rgba(255,255,255,${Math.random() * 0.035})`; const px = Math.random() * S, py = Math.random() * S; if (Math.hypot(px - cx, py - cy) < 505) x.fillRect(px, py, 2, 2); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; texCache.set(key, t); return t;
}
function rgbaStr(hex, a) { const n = typeof hex === 'number' ? hex : parseInt(String(hex).replace('#', ''), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; }
function hexCss(hex) { return '#' + (typeof hex === 'number' ? hex : parseInt(String(hex).replace('#', ''), 16)).toString(16).padStart(6, '0'); }

// ---------------- Stage3D ----------------
export class Stage3D {
  constructor(canvas, opts: any = {}) {
    this.canvas = canvas;
    this.mode = opts.mode || 'battle';
    this.heroId = opts.heroId || 'shrine';
    this.quality = opts.quality || 'high';
    this.onSlots = opts.onSlots || null;
    this.units = new Map();
    this.fx = [];
    this.scheduled = [];
    this.tweens = [];
    this.petals = [];
    this.pads = [];
    this.highlights = null;
    this.highlightMode = 'none';
    this.clock = 0;
    this.shake = 0;
    this.mouse = { x: 0, y: 0 };
    this.disposed = false;
    this.paused = false;
    this.reduced = false;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer = renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality === 'low' ? 1 : this.quality === 'medium' ? 1.5 : 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;

    const scene = new THREE.Scene(); this.scene = scene;
    scene.fog = new THREE.FogExp2(0x171329, 0.0115);
    const camera = new THREE.PerspectiveCamera(this.mode === 'home' ? 34 : 38, 16 / 9, 0.1, 160);
    this.camera = camera;
    this.theme = { ...THEMES[this.heroId] || THEMES.shrine };
    this.camBase = new THREE.Vector3();
    this.camTarget = new THREE.Vector3();
    this.camLook = new THREE.Vector3();
    // Battle camera is pulled back slightly to frame the deeper 3-row board (front/mid/back).
    this.camBase.copy(this.mode === 'home' ? new THREE.Vector3(0.2, 4.3, 13.2) : new THREE.Vector3(0, 11.15, 15.45));
    this.camLook.copy(this.mode === 'home' ? new THREE.Vector3(0.1, 2.35, 0.0) : new THREE.Vector3(0, -0.55, 0.62));
    camera.position.copy(this.camBase); camera.lookAt(this.camLook);

    // lights
    this.hemi = new THREE.HemisphereLight(0xa9b6ff, 0x3a2136, 0.85); scene.add(this.hemi);
    const moon = new THREE.DirectionalLight(0xffe4c2, 1.85);
    moon.position.set(8, 14, 9); moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048); moon.shadow.camera.left = -12; moon.shadow.camera.right = 12; moon.shadow.camera.top = 12; moon.shadow.camera.bottom = -12; moon.shadow.camera.near = 1; moon.shadow.camera.far = 40; moon.shadow.bias = -0.0006; moon.shadow.normalBias = 0.03;
    scene.add(moon); this.moonLight = moon;
    const rim = new THREE.DirectionalLight(0x7fbcff, 1.05); rim.position.set(-8, 6, -9); scene.add(rim);
    const fill = new THREE.DirectionalLight(0xff9a7a, 0.45); fill.position.set(-5, 4, 8); scene.add(fill);
    this.lanternLights = [];

    this.buildEnvironment();
    if (this.mode === 'home') this.buildHomeHero();
    this.setupPost();
    this.attachEvents();

    this._last = performance.now();
    this._loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this._loop);
    this.resize();
    // delayed projection callback after layout
    setTimeout(() => { this.resize(); this.emitSlots(); }, 60);
  }

  // ---------- environment ----------
  buildEnvironment() {
    const scene = this.scene, th = this.theme;
    // sky
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(th.top) }, mid: { value: new THREE.Color(th.mid) }, horizon: { value: new THREE.Color(th.horizon) }, below: { value: new THREE.Color(th.below) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 below; varying vec3 vP;
        void main(){ vec3 d = normalize(vP); float h = d.y;
          vec3 col = mix(horizon, mid, smoothstep(0.0, 0.32, h));
          col = mix(col, top, smoothstep(0.25, 0.8, h));
          col = mix(col, below, smoothstep(0.01, -0.35, h));
          // warm glow around horizon
          float gl = exp(-abs(h - 0.03) * 14.0);
          col += horizon * gl * 0.22;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(90, 32, 20), this.skyMat); sky.renderOrder = -10; scene.add(sky);
    // stars
    const starGeo = new THREE.BufferGeometry();
    const sp = [];
    for (let i = 0; i < 420; i++) {
      const theta = Math.random() * Math.PI * 2, phi = Math.acos(0.12 + Math.random() * 0.86);
      const r = 70;
      sp.push(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi) + 4, r * Math.sin(phi) * Math.sin(theta));
    }
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    const starMat = new THREE.PointsMaterial({ color: 0xffe9c8, size: 0.38, sizeAttenuation: true, transparent: true, opacity: 0.8, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    this.stars = new THREE.Points(starGeo, starMat); scene.add(this.stars);

    // moon & halo (grouped so home and battle cameras can frame it differently)
    const moonGroup = new THREE.Group(); moonGroup.position.set(this.mode === 'home' ? 6.4 : -15, this.mode === 'home' ? 13.2 : 12.5, -42); scene.add(moonGroup); this.moonGroup = moonGroup;
    this.moonMesh = new THREE.Mesh(new THREE.CircleGeometry(6.0, 64), new THREE.MeshBasicMaterial({ color: th.moon, fog: false }));
    this.moonMesh.position.set(0, 0, 0); moonGroup.add(this.moonMesh);
    // subtle moon shading craters
    const craterMat = new THREE.MeshBasicMaterial({ color: 0xe6d2b8, transparent: true, opacity: 0.35, fog: false });
    for (const [x, y, r] of [[-2.2, 1.8, 1.1], [1.6, -2.2, 0.8], [2.6, 2.4, 0.5], [-1.2, -2.6, 0.65]]) {
      const cr = new THREE.Mesh(new THREE.CircleGeometry(r, 24), craterMat); cr.position.set(x, y, 0.1); moonGroup.add(cr);
    }
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(th.moon), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.55, fog: false }));
    halo.position.set(0, 0, -1); halo.scale.set(34, 34, 1); moonGroup.add(halo); this.halo = halo;
    // halo ring
    const ring = new THREE.Mesh(new THREE.RingGeometry(7.4, 7.55, 80), new THREE.MeshBasicMaterial({ color: th.accent, transparent: true, opacity: 0.35, side: THREE.DoubleSide, fog: false, blending: THREE.AdditiveBlending }));
    ring.position.set(0, 0, -0.2); moonGroup.add(ring); this.moonRing = ring;

    // distant mountain layers (planes as silhouettes) + fuji
    const m1 = new THREE.MeshBasicMaterial({ color: 0x1d1938, fog: true }); const m2 = new THREE.MeshBasicMaterial({ color: 0x2a2048, fog: true }); const m3 = new THREE.MeshBasicMaterial({ color: 0x382a58, fog: true });
    const mkCone = (x, z, r, h, mat, y = -2) => { const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 9), mat); m.position.set(x, y + h / 2, z); scene.add(m); return m; };
    mkCone(-28, -46, 24, 20, m1); mkCone(18, -48, 22, 16, m1); mkCone(-2, -52, 16, 11, m1);
    // fuji
    mkCone(-13, -32, 11.5, 14, m2, -1.5);
    const snow = new THREE.Mesh(new THREE.ConeGeometry(3.9, 4.8, 9), new THREE.MeshBasicMaterial({ color: 0xe8e2f2, fog: true }));
    snow.position.set(-13, 10.1, -32); scene.add(snow);
    mkCone(19, -34, 12, 12, m3, -2); mkCone(4, -38, 8, 8, m3, -2);
    // distant hills
    const hillGeo = new THREE.ConeGeometry(18, 11, 8); for (const [x, z] of [[-34, -22], [34, -25], [26, -35]]) { const h = new THREE.Mesh(hillGeo, m1); h.position.set(x, 1.5, z); h.rotation.y = 0.4; scene.add(h); }

    // clouds sea + sky
    const cloudTex = cloudTexture();
    for (let i = 0; i < 20; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, transparent: true, opacity: 0.2 + Math.random() * 0.14, depthWrite: false, color: new THREE.Color(i % 3 === 0 ? 0x4a3c70 : 0x2f3560), fog: false }));
      const angle = Math.random() * Math.PI * 2, rad = 17 + Math.random() * 15;
      sp.position.set(Math.cos(angle) * rad * 1.15, -9.5 + Math.random() * 2.8, Math.min(-4, Math.sin(angle) * rad - 8));
      const s = 8 + Math.random() * 6; sp.scale.set(s * 2.1, s * 0.72, 1); sp.userData.drift = 0.05 + Math.random() * 0.08; sp.userData.phase = Math.random() * 6;
      scene.add(sp); this.clouds = this.clouds || []; this.clouds.push(sp);
    }

    // pagoda
    const pagoda = new THREE.Group(); pagoda.position.set(-9.3, 1.5, -14.5); pagoda.rotation.y = 0.28; scene.add(pagoda);
    const redMat = toon(0x6f1c2b); const roofMat = toon(0x1a2544); const goldMat = toon(0xe8b458); const winMat = new THREE.MeshBasicMaterial({ color: 0xffd07a });
    partBox(pagoda, 4.2, 0.5, 3.6, 0, 0.25, 0, toon(0x1a1b30));
    for (let i = 0; i < 4; i++) {
      const w = 3.3 - i * 0.5, h = 1.65 - i * 0.14, d = 2.7 - i * 0.35, y = 0.5 + i * 2.15;
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), redMat); body.position.set(0, y + h / 2, 0); body.castShadow = true; pagoda.add(body);
      // upper wooden gallery
      const rail = new THREE.Mesh(new THREE.BoxGeometry(w + 0.5, 0.14, d + 0.5), toon(0x3b1a26)); rail.position.set(0, y + h * 0.55, 0); pagoda.add(rail);
      // windows
      for (let k = -1; k <= 1; k++) {
        if (i === 0 && k === 0) continue;
        const win = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.62), winMat); win.position.set(k * w * 0.28, y + h * 0.45, d / 2 + 0.01); pagoda.add(win);
      }
      const door = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 1.05), new THREE.MeshBasicMaterial({ color: 0xffc56e })); door.position.set(0, y + 0.58, d / 2 + 0.011); if (i === 0) pagoda.add(door);
      // roof
      const roof = new THREE.Mesh(new THREE.ConeGeometry(w * 0.98, 1.0, 4), roofMat); roof.position.set(0, y + h + 0.42, 0); roof.rotation.y = Math.PI / 4; roof.scale.z = d / w; roof.castShadow = true; pagoda.add(roof);
      const eave = new THREE.Mesh(new THREE.BoxGeometry(w * 1.62, 0.1, d * 1.62), goldMat); eave.position.set(0, y + h + 0.03, 0); eave.scale.z = 1; pagoda.add(eave);
    }
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.1, 2.8, 8), goldMat); spire.position.set(0, 10.7, 0); pagoda.add(spire);
    for (let i = 0; i < 4; i++) { const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28 - i * 0.04, 0.045, 5, 14), goldMat); ring.position.set(0, 10.0 + i * 0.42, 0); ring.rotation.x = Math.PI / 2; pagoda.add(ring); }
    const pLight = new THREE.PointLight(0xffb45e, 20, 22, 2); pLight.position.set(0, 3, 3); pagoda.add(pLight);

    // torii
    const torii = new THREE.Group(); torii.position.set(8.2, 1.2, -11.2); torii.rotation.y = -0.32; torii.scale.setScalar(1.45); scene.add(torii);
    const verm = toon(0xd93b33), black = toon(0x15121c), tGold = toon(0xf0c06a);
    for (const s of [-1, 1]) {
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 5.2, 12), verm); pillar.position.set(s * 2.1, 2.6, 0); pillar.castShadow = true; torii.add(pillar);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.55, 0.5, 12), black); base.position.set(s * 2.1, 0.25, 0); torii.add(base);
    }
    partBox(torii, 5.8, 0.34, 0.42, 0, 4.4, 0, verm); partBox(torii, 5.0, 0.3, 0.36, 0, 3.4, 0, verm);
    const top1 = new THREE.Mesh(new THREE.BoxGeometry(6.9, 0.38, 0.62), black); top1.position.set(0, 5.25, 0); torii.add(top1);
    const top2 = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.3, 0.7), verm); top2.position.set(0, 5.55, 0); torii.add(top2);
    for (const s of [-1, 1]) { const tip = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.8, 4), black); tip.position.set(s * 3.55, 5.62, 0); tip.rotation.z = s * -0.6; torii.add(tip); }
    partBox(torii, 0.7, 0.9, 0.2, 0, 4.4, 0.28, black); partBox(torii, 0.5, 0.64, 0.23, 0, 4.4, 0.3, tGold);
    const tLight = new THREE.PointLight(0xff7a5e, 24, 25, 2); tLight.position.set(0, 2.2, 2); torii.add(tLight);

    // floating island arena
    const island = new THREE.Group(); scene.add(island); this.island = island;
    const rock = new THREE.Mesh(new THREE.ConeGeometry(6.4, 7.5, 12), toon(0x151326)); rock.position.y = -4.75; rock.rotation.y = 0.3; rock.rotation.x = Math.PI; island.add(rock);
    // fix cone orientation by rotation x PI (base on top)
    const base = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 6.5, 1.3, 64), toon(0x1a1a30)); base.position.y = -0.68; base.receiveShadow = false; base.castShadow = false; island.add(base);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(7.55, 0.11, 8, 96), new THREE.MeshBasicMaterial({ color: 0xdca85c })); rim.position.y = -0.04; rim.rotation.x = Math.PI / 2; island.add(rim);
    const rim2 = new THREE.Mesh(new THREE.TorusGeometry(7.35, 0.06, 8, 96), new THREE.MeshBasicMaterial({ color: 0xffd58e, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending })); rim2.position.y = 0.0; rim2.rotation.x = Math.PI / 2; island.add(rim2);
    this.arenaRim = rim2;
    const floorTex = floorTexture();
    const floor = new THREE.Mesh(new THREE.CircleGeometry(7.35, 64), new THREE.MeshBasicMaterial({ map: floorTex, color: 0xffffff }));
    // brighten floor slightly so shrine runes & lane markings read clearly
    floor.material.color.setHex(0xa8addb);
    floor.rotation.x = -Math.PI / 2; floor.position.y = 0.0; island.add(floor); this.floor = floor;
    const shadowPlane = new THREE.Mesh(new THREE.CircleGeometry(7.35, 64), new THREE.ShadowMaterial({ opacity: 0.34 }));
    shadowPlane.rotation.x = -Math.PI / 2; shadowPlane.position.y = 0.018; shadowPlane.receiveShadow = true; island.add(shadowPlane);
    // subtle 3-row tactical lane guides on the shrine floor
    for (const [z, col, op] of [[1.95, 0x5fe0d0, 0.24], [2.95, 0x76c7e8, 0.16], [3.95, 0x8fb6ff, 0.14], [-1.95, 0xff7f6a, 0.24], [-2.95, 0xff9f7a, 0.16], [-3.95, 0xffb38a, 0.14]]) {
      const lane = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 0.045), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false }));
      lane.rotation.x = -Math.PI / 2; lane.position.set(0, 0.025, z); island.add(lane);
    }
    // center energy line
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xffa35c, transparent: true, opacity: 0.78, blending: THREE.AdditiveBlending, depthWrite: false });
    const line = new THREE.Mesh(new THREE.BoxGeometry(11.8, 0.035, 0.075), lineMat); line.position.set(0, 0.045, 0); island.add(line); this.divider = line;
    const line2 = new THREE.Mesh(new THREE.BoxGeometry(11.8, 0.03, 0.22), new THREE.MeshBasicMaterial({ color: 0xff7a4a, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending, depthWrite: false })); line2.position.set(0, 0.04, 0); island.add(line2);
    // shrine balustrade posts around the rim
    const postMat = toon(0x4a2334), postGold = toon(0xebb962);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
      if (Math.abs(Math.sin(a)) > 0.92 && Math.cos(a) > 0) continue; // keep front camera sightline clear
      const px = Math.cos(a) * 7.42, pz = Math.sin(a) * 7.42;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.78, 8), postMat); post.position.set(px, 0.39, pz); island.add(post);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.135, 8, 6), postGold); cap.position.set(px, 0.82, pz); island.add(cap);
    }
    // second sakura tree on right flank for balanced framing
    const treeR = new THREE.Group(); treeR.position.set(7.4, 0.1, -3.6); treeR.rotation.y = 2.1; treeR.scale.setScalar(0.84); island.add(treeR);
    const trunkR = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 3.6, 7), toon(0x3c2630)); trunkR.position.y = 1.8; trunkR.rotation.z = -0.14; treeR.add(trunkR);
    for (const [x, y, z, r, c] of [[0.4, 3.6, 0, 1.35, 0xffa6c4], [-0.7, 3.9, 0.4, 1.1, 0xffc0d6], [1.0, 3.3, -0.4, 0.95, 0xff8eb4]]) {
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), toon(c, 0x7a2b48, 0.22)); b.position.set(x, y, z); b.scale.y = 0.78; treeR.add(b);
    }
    // floating rocks
    for (const [x, y, z, s] of [[-8.8, -2.2, -2.5, 1.2], [8.6, -3.0, -4.2, 1.5], [-6.5, -4.2, 4.4, 0.8], [7.4, -2.0, 4.2, 0.75], [-10.2, -1.0, -6.5, 0.9]]) {
      const r = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), toon(0x1d1a33)); r.position.set(x, y, z); r.rotation.set(x, y, z); r.castShadow = true; island.add(r);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(s * 0.65, s * 1.5, 5), toon(0x5a3a52)); cap.position.set(x, y + s * 0.7, z); cap.rotation.y = x; island.add(cap);
    }

    // slot pads
    const mkPad = (side, slot, color) => {
      const g = new THREE.Group(); g.position.set(SLOT_X[slot], 0.04, slotWorldZ(side, slot)); g.scale.setScalar(SLOT_SCALE[slot] || 1); island.add(g);
      const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.72, 0.82, 40), ringMat); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012; g.add(ring);
      const innerMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const inner = new THREE.Mesh(new THREE.CircleGeometry(0.7, 40), innerMat); inner.rotation.x = -Math.PI / 2; g.add(inner);
      const diamondMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
      for (let i = 0; i < 4; i++) { const d = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.11), diamondMat); const a = i * Math.PI / 2 + Math.PI / 4; d.position.set(Math.cos(a) * 1.02, 0.02, Math.sin(a) * 1.02); d.rotation.x = -Math.PI / 2; d.rotation.z = a; g.add(d); }
      this.pads.push({ side, slot, color, ringMat, innerMat, diamondMat, phase: slot * 1.3 + (side === 'player' ? 0 : 2.2) });
    };
    for (let s = 0; s < 5; s++) { mkPad('enemy', s, 0xff7f6a); mkPad('player', s, 0x5fe0d0); }

    // sakura tree
    const tree = new THREE.Group(); tree.position.set(-7.0, 0.1, -1.8); tree.scale.setScalar(1.0); island.add(tree);
    const trunkMat = toon(0x3c2630); const leafMats = [toon(0xffa6c4, 0x7a2b48, 0.25), toon(0xffc0d6, 0x7a2b48, 0.18), toon(0xff8eb4, 0x7a2b48, 0.22)];
    const trunkPts = [[0, 0, 0], [0.15, 1.3, 0.1], [-0.25, 2.5, 0.15], [-0.65, 3.4, 0.0], [-1.3, 3.9, -0.2], [-0.1, 3.8, 0.4], [0.6, 4.2, 0.1]];
    const segs = [[0, 1], [1, 2], [2, 3], [3, 4], [3, 5], [5, 6]];
    for (const [a, b] of segs) {
      const pa = new THREE.Vector3(...trunkPts[a]), pb = new THREE.Vector3(...trunkPts[b]);
      const len = pa.distanceTo(pb); const m = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.19, len, 7), trunkMat);
      m.position.copy(pa).lerp(pb, 0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pb.clone().sub(pa).normalize()); m.castShadow = true; tree.add(m);
    }
    for (const [x, y, z, r, mi] of [[-1.7, 4.1, -0.2, 1.25, 0], [-0.1, 4.9, 0.3, 1.5, 1], [1.1, 4.4, 0, 1.15, 0], [-0.6, 4.0, 0.9, 1.0, 2], [-2.2, 3.5, 0.5, 0.8, 2], [0.9, 3.6, -0.7, 0.95, 1], [0.2, 5.5, -0.2, 0.95, 1], [-1.2, 5.1, -0.5, 0.9, 2]]) {
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), leafMats[mi]); blob.position.set(x, y, z); blob.scale.y = 0.8; blob.castShadow = true; tree.add(blob);
    }
    // hanging lantern in tree
    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffc56e })); lantern.scale.y = 1.25; lantern.position.set(1.5, 3.85, 0.3); tree.add(lantern);
    const lcord = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.6, 4), trunkMat); lcord.position.set(1.5, 4.38, 0.3); tree.add(lcord);
    const treeLight = new THREE.PointLight(0xffb15e, 10, 12, 2); treeLight.position.set(1.4, 3.7, 0.6); tree.add(treeLight);

    // stone lanterns
    const mkStoneLantern = (x, z, flip = 1) => {
      const g = new THREE.Group(); g.position.set(x, 0, z); island.add(g);
      const stone = toon(0x8a8fa8); const stDark = toon(0x5a5e78);
      partBox(g, 0.9, 0.22, 0.9, 0, 0.11, 0, stDark); partBox(g, 0.36, 0.9, 0.36, 0, 0.65, 0, stone); partBox(g, 0.8, 0.16, 0.8, 0, 1.16, 0, stDark);
      const lightBox = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.52, 0.56), new THREE.MeshBasicMaterial({ color: 0xffcf7e })); lightBox.position.set(0, 1.52, 0); g.add(lightBox);
      for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) partBox(g, 0.09, 0.58, 0.09, dx * 0.32, 1.52, dz * 0.32, stDark);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(0.72, 0.45, 4), stDark); roof.position.set(0, 2.02, 0); roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), stone); cap.position.set(0, 2.3, 0); g.add(cap);
      const pl = new THREE.PointLight(0xffb45e, 16, 12, 2); pl.position.set(0, 1.6, 0.3); g.add(pl); this.lanternLights.push(pl);
      return g;
    };
    mkStoneLantern(-6.3, 3.5); mkStoneLantern(6.3, 3.5); mkStoneLantern(-6.3, -3.5); mkStoneLantern(6.3, -3.5);

    // foreground framing rocks/flowers
    for (const [x, z, s] of [[-8.5, 6.5, 1.0], [8.8, 6.0, 1.3], [9.4, 2.0, 0.8]]) {
      const rock2 = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), toon(0x1b1830)); rock2.position.set(x, -0.4, z); rock2.rotation.set(1, x, 2); rock2.castShadow = true; scene.add(rock2);
    }

    // petals (instanced)
    const petalGeo = new THREE.PlaneGeometry(0.14, 0.09);
    const petalMat = new THREE.MeshBasicMaterial({ map: petalTexture(), transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false });
    const N = this.quality === 'low' ? 40 : 110;
    this.petalMesh = new THREE.InstancedMesh(petalGeo, petalMat, N); this.petalMesh.frustumCulled = false; scene.add(this.petalMesh);
    for (let i = 0; i < N; i++) {
      this.petals.push({ x: (Math.random() - 0.5) * 26, y: Math.random() * 12 + 1, z: -7 + Math.random() * 16, speed: 0.28 + Math.random() * 0.5, phase: Math.random() * 6.28, sway: 0.5 + Math.random() * 1.2, spin: (Math.random() - 0.5) * 2, rot: Math.random() * 6.28, scale: 0.6 + Math.random() * 0.9 });
    }
    this._pm = new THREE.Matrix4(); this._pq = new THREE.Quaternion(); this._pe = new THREE.Euler(); this._pv = new THREE.Vector3(); this._ps = new THREE.Vector3();
    this.updatePetals(0);
  }

  buildHomeHero() {
    // hero showcase
    const heroMap = { blade: ['samurai', {}], shrine: ['miko', {}], oni: ['oni', {}], onmyo: ['onmyoji', {}], shinobi: ['shinobi', {}] };
    const spec = heroMap[this.heroId] || ['miko', {}];
    const root = createKayKitFigure(spec[0], this.heroId, 7, { ...spec[1], hero: true, variant: 'a' }) || buildCharacter(spec[0], this.heroId, 7, spec[1]);
    root.scale.setScalar(1.32); root.position.set(0.6, 0.05, 1.5); root.rotation.y = -0.25;
    this.scene.add(root);
    if (root.userData.built?.armR) root.userData.built.armR.userData.bz = root.userData.built.armR.rotation.z;
    this.homeHero = { root, built: root.userData.built, spec, phase: 0, rotate: 0 };
    // extra hero aura ring
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.3, 1.45, 48), new THREE.MeshBasicMaterial({ color: this.theme.accent, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(0.6, 0.07, 1.5); this.scene.add(ring); this.homeRing = ring;
  }

  setupPost() {
    this.usePost = this.quality !== 'low';
    if (!this.usePost) return;
    try {
      const composer = new EffectComposer(this.renderer);
      composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(1280, 720), 0.24, 0.58, 0.86);
      composer.addPass(this.bloom);
      composer.addPass(new OutputPass());
      this.composer = composer;
    } catch (e) { console.warn('postprocessing unavailable', e); this.composer = null; }
  }

  attachEvents() {
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this._ro = null;
    if (window.ResizeObserver) { this._ro = new ResizeObserver(() => this.resize()); this._ro.observe(this.canvas); }
    this._onMouse = (e) => { this.mouse.x = (e.clientX / window.innerWidth - 0.5) * 2; this.mouse.y = (e.clientY / window.innerHeight - 0.5) * 2; };
    if (this.mode === 'home') window.addEventListener('pointermove', this._onMouse);
  }

  resize() {
    if (this.disposed) return;
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.composer) { this.composer.setSize(w, h); }
    this.emitSlots();
  }

  emitSlots() {
    if (!this.onSlots) return;
    this.camera.updateMatrixWorld();
    const out = { player: [], enemy: [], ground: { player: [], enemy: [] } };
    for (const side of ['player', 'enemy']) {
      for (let slot = 0; slot < 5; slot++) {
        const v = new THREE.Vector3(SLOT_X[slot], 1.05, slotWorldZ(side, slot)).project(this.camera);
        out[side].push({ x: (v.x * 0.5 + 0.5) * 100, y: (-v.y * 0.5 + 0.5) * 100 });
        const g = new THREE.Vector3(SLOT_X[slot], 0.12, slotWorldZ(side, slot)).project(this.camera);
        out.ground[side].push({ x: (g.x * 0.5 + 0.5) * 100, y: (-g.y * 0.5 + 0.5) * 100 });
      }
    }
    this.slotProjection = out;
    this.onSlots(out);
  }
  projectSlots() { return this.slotProjection || null; }
  projectPoint(vec) {
    const v = vec.clone().project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * 100, y: (-v.y * 0.5 + 0.5) * 100 };
  }

  // ---------- theme switch ----------
  setHero(heroId) {
    if (!THEMES[heroId]) return;
    this.heroId = heroId; this.theme = { ...THEMES[heroId] };
    if (this.skyMat) {
      this.skyMat.uniforms.top.value.setHex(this.theme.top); this.skyMat.uniforms.mid.value.setHex(this.theme.mid);
      this.skyMat.uniforms.horizon.value.setHex(this.theme.horizon); this.skyMat.uniforms.below.value.setHex(this.theme.below);
      this.moonMesh.material.color.setHex(this.theme.moon);
      if (this.arenaRim) this.arenaRim.material.color.setHex(this.theme.accent);
      if (this.homeRing) this.homeRing.material.color.setHex(this.theme.accent);
      if (this.halo) this.halo.material.map = glowTexture(this.theme.moon);
    }
    if (this.mode === 'home' && this.homeHero) {
      const parent = this.homeHero.root.parent; if (parent) parent.remove(this.homeHero.root);
      this.buildHomeHero();
    }
  }

  // ---------- units ----------
  unitPos(side, slot) { return new THREE.Vector3(SLOT_X[slot], 0.05, slotWorldZ(side, slot)); }
  leaderPos(side) { return LEADER_ANCHOR[side].clone(); }

  syncUnits(state, opts: any = {}) {
    if (!state) return;
    const seen = new Set();
    for (const side of ['player', 'enemy']) {
      const sideState = state.sides?.[side]; if (!sideState) continue;
      for (let slot = 0; slot < 5; slot++) {
        const u = sideState.board[slot];
        if (!u || u.hp <= 0) continue;
        const key = `${side}:${slot}`; seen.add(key);
        let rec = this.units.get(key);
        if (rec && rec.uid === u.uid) { rec.unit = u; this.updateUnitStatus(rec, u); continue; }
        if (rec) this.removeUnit(key, rec, true);
        this.addUnit(key, side, slot, u, sideState.heroId, opts);
      }
    }
    for (const [key, rec] of Array.from(this.units.entries())) {
      if (!seen.has(key)) this.removeUnit(key, rec, false);
    }
  }

  addUnit(key, side, slot, unit, sideHeroId, opts: any = {}) {
    const card = CARD_MAP[unit.cardId];
    if (!card) return;
    const [kind, kindOpts] = resolveModelKind(card, unit);
    const role = unitRole(unit);
    const roleInfo = unitRoleInfo(unit);
    const seed = (card.seed || 1) + slot * 17 + (side === 'player' ? 3 : 0);
    let pal = null;
    // enemy units could be tinted slightly cooler to distinguish? keep natural; enemy aura red.
    const heroForPal = card.hero === 'special' ? sideHeroId : card.hero;
    const built = createKayKitFigure(kind, heroForPal, seed, { ...kindOpts, isToken: !!unit.token, side, role }) || buildCharacter(kind, heroForPal, seed, { ...kindOpts, role });
    const base = this.unitPos(side, slot);
    let scale = 0.82 + Math.min(7, card.cost || 0) * 0.045 + (card.rarity === 3 ? 0.07 : 0);
    if (unit.token) scale *= 0.9;
    if (kind === 'paper') scale *= 0.95;
    if (built.userData.built?.gltf) scale *= 0.94;
    // Role silhouette scale: guards read as bulkier, assassins as lighter.
    if (role === 'guard') scale *= 1.08;
    else if (role === 'assassin') scale *= 0.94;
    else if (role === 'archer') scale *= 0.97;
    built.scale.setScalar(0.001);
    built.position.copy(base);
    // both sides face the camera while idle; attack tweens turn the attacker toward its target
    built.rotation.y = 0;
    this.scene.add(built);
    const rec = {
      key, side, slot, uid: unit.uid, unit, card, root: built, kind, built: built.userData.built, base, sideHeroId,
      targetScale: scale, spawnT: 0, spawnDur: 0.45, action: false, seed, role, roleInfo,
      paletteColor: (HERO_TOKENS[heroForPal] || HERO_TOKENS.neutral).accent,
    };
    this.units.set(key, rec);
    if (built.userData.built.armR) built.userData.built.armR.userData.bz = built.userData.built.armR.rotation.z;
    // legendary aura
    if (card.rarity === 3 || card.type === 'unit' && card.rarity >= 2) {
      const aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(rec.paletteColor), blending: THREE.AdditiveBlending, transparent: true, opacity: 0.55, depthWrite: false }));
      aura.scale.set(3.2, 3.2, 1); aura.position.set(0, 1.1, 0); built.add(aura); rec.aura = aura;
    } else {
      // Every 3D piece gets a subtle hero-coloured aura so pieces read as distinct characters on the board.
      const aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(rec.paletteColor), blending: THREE.AdditiveBlending, transparent: true, opacity: 0.24, depthWrite: false }));
      aura.scale.set(2.25, 2.25, 1); aura.position.set(0, 0.55, 0); built.add(aura); rec.aura = aura;
    }
    if (unit.token) { /* tokens slightly smaller aura */ }
    // Team-colored ground ring so friend vs foe reads at a glance
    const teamColor = side === 'player' ? 0x5fe0d0 : 0xff6b5a;
    const teamRing = new THREE.Mesh(
      new THREE.RingGeometry(0.44, 0.53, 32),
      new THREE.MeshBasicMaterial({ color: teamColor, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    teamRing.rotation.x = -Math.PI / 2; teamRing.position.y = 0.045; teamRing.renderOrder = 3;
    built.add(teamRing); rec.teamRing = teamRing;
    // Role-coloured ground ring (all pieces, including procedural fox/paper/guardian models).
    if (!unit.token) {
      const ringColor = parseInt(String(roleInfo.color || '#ffe3b0').replace('#', ''), 16);
      const ringMat = new THREE.MeshBasicMaterial({ color: ringColor, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.58, 0.7, 36), ringMat);
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; ring.renderOrder = 3;
      built.add(ring); rec.roleRing = ring;
      // Tiny role glyph billboard at the ring's front edge for instant read on the board.
      const badgeMat = new THREE.SpriteMaterial({ map: statusIconTexture(roleInfo.glyph, roleInfo.color), transparent: true, depthTest: false, depthWrite: false });
      const badge = new THREE.Sprite(badgeMat); badge.scale.set(0.34, 0.34, 1); badge.position.set(0.58, 0.3, 0.42); badge.renderOrder = 26;
      built.add(badge); rec.roleBadge = badge;
    }
    this.updateUnitStatus(rec, unit);
    if (!opts.silent) {
      this.summonFx(base, side, rec.paletteColor);
    }
  }

  // Status effects are shown directly on the 3D piece: floating badges above the piece and a coloured aura.
  updateUnitStatus(rec, unit) {
    const st = [];
    if ((unit.shield || 0) > 0) st.push({ k: 'shield', glyph: '盾', color: '#8fd8ff', hex: 0x8fd8ff });
    if ((unit.status?.burn || 0) > 0) st.push({ k: 'burn', glyph: '燃', color: '#ff9145', hex: 0xff7a30 });
    if ((unit.status?.poison || 0) > 0) st.push({ k: 'poison', glyph: '毒', color: '#8fe66f', hex: 0x6fdc54 });
    if ((unit.status?.frost || 0) > 0) st.push({ k: 'frost', glyph: '冻', color: '#9fe6ff', hex: 0x7fdfff });
    if ((unit.status?.vuln || 0) > 0) st.push({ k: 'vuln', glyph: '伤', color: '#ff7777', hex: 0xff5a5a });
    if ((unit.status?.weak || 0) > 0) st.push({ k: 'weak', glyph: '弱', color: '#b3a5cc', hex: 0x9b8bb8 });
    const key = st.map((s) => s.k).join('|');
    if (rec._statusKey === key) return;
    rec._statusKey = key;
    for (const sp of rec.statusSprites || []) { if (sp.parent) sp.parent.remove(sp); if (sp.material) sp.material.dispose?.(); }
    rec.statusSprites = [];
    if (rec.statusAura) { if (rec.statusAura.parent) rec.statusAura.parent.remove(rec.statusAura); rec.statusAura.material?.dispose?.(); rec.statusAura = null; }
    if (!st.length) return;
    const cols = Math.min(3, st.length);
    st.forEach((s, i) => {
      const mat = new THREE.SpriteMaterial({ map: statusIconTexture(s.glyph, s.color), transparent: true, depthTest: false, depthWrite: false });
      const sp = new THREE.Sprite(mat);
      sp.scale.set(0.52, 0.52, 1);
      const col = i % 3, row = Math.floor(i / 3);
      const bx = (col - (cols - 1) / 2) * 0.46;
      const by = 2.34 + row * 0.44;
      sp.position.set(bx, by, 0.02); sp.renderOrder = 30; sp.userData.baseY = by;
      rec.root.add(sp); rec.statusSprites.push(sp);
    });
    const primary = st[0];
    const aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(primary.hex), blending: THREE.AdditiveBlending, transparent: true, opacity: 0.42, depthWrite: false }));
    aura.scale.set(2.5, 2.5, 1); aura.position.set(0, 0.8, 0); aura.renderOrder = 2;
    rec.root.add(aura); rec.statusAura = aura;
  }

  removeUnit(key, rec, immediate) {
    this.units.delete(key);
    if (!rec.root.parent) return;
    const root = rec.root;
    if (immediate) { root.parent.remove(root); return; }
    // death burst & fall away
    const pos = root.position.clone().add(new THREE.Vector3(0, 1.0, 0));
    this.burst(pos, rec.paletteColor, 16, { speed: 3.2, size: 0.22, ttl: 0.65, gravity: 2.2 });
    this.spawnSprite(pos, rec.paletteColor, 4.2, 0.45, 0.55);
    const baseY = root.position.y, baseScale = root.scale.x;
    this.addTween(0.42, (k) => {
      root.scale.setScalar(baseScale * (1 - k));
      root.position.y = baseY + k * 0.6;
      root.rotation.z = k * 1.0;
    }, () => { if (root.parent) root.parent.remove(root); });
  }

  // ---------- highlights ----------
  setHighlights(targets, mode = 'none') {
    this.highlights = targets ? new Set(targets.map((t) => `${t.side}:${t.slot}`)) : null;
    this.highlightMode = mode;
  }

  // ---------- generic VFX primitives ----------
  addFx(obj, ttl, update) {
    this.scene.add(obj);
    this.fx.push({ obj, t: 0, ttl, update, dead: false });
  }
  spawnSprite(pos, color, size = 2.5, ttl = 0.45, opacity = 0.9, opts: any = {}) {
    const mat = new THREE.SpriteMaterial({ map: glowTexture(color), color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity, fog: false });
    const sp = new THREE.Sprite(mat); sp.position.copy(pos); sp.scale.setScalar(size * (opts.startScale || 0.25)); sp.renderOrder = 20;
    const target = size, start = size * (opts.startScale || 0.25);
    this.addFx(sp, ttl, (e, k) => {
      const s = start + (target - start) * (1 - Math.pow(1 - k, 2.2));
      sp.scale.setScalar(s); mat.opacity = opacity * (1 - k * k);
      if (opts.move) sp.position.copy(pos).addScaledVector(opts.move, k);
    });
    return sp;
  }
  ringFx(pos, color, radius = 1.8, ttl = 0.42, horizontal = false, width = 0.12) {
    const geo = new THREE.RingGeometry(1 - width, 1, 48);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const m = new THREE.Mesh(geo, mat); m.position.copy(pos);
    if (horizontal) m.rotation.x = -Math.PI / 2; else m.quaternion.copy(this.camera.quaternion);
    m.renderOrder = 15;
    this.addFx(m, ttl, (e, k) => {
      const s = 0.25 + (radius - 0.25) * (1 - Math.pow(1 - k, 2));
      m.scale.setScalar(s); mat.opacity = 0.95 * (1 - k) ** 1.2;
    });
  }
  burst(pos, color, count = 18, opts: any = {}) {
    const n = this.quality === 'low' ? Math.ceil(count * 0.6) : count;
    const positions = new Float32Array(n * 3), vels = [];
    for (let i = 0; i < n; i++) {
      positions[i * 3] = pos.x + (Math.random() - 0.5) * 0.4; positions[i * 3 + 1] = pos.y + (Math.random() - 0.5) * 0.4; positions[i * 3 + 2] = pos.z + (Math.random() - 0.5) * 0.4;
      const a = Math.random() * Math.PI * 2, el = Math.random() * Math.PI - Math.PI / 2;
      const sp = (opts.speed || 4) * (0.35 + Math.random() * 0.9);
      vels.push({ x: Math.cos(a) * Math.cos(el) * sp, y: (opts.upBiased ? Math.abs(Math.sin(el)) * sp + 1.2 : Math.sin(el) * sp), z: Math.sin(a) * Math.cos(el) * sp * 0.6 });
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ color, size: opts.size || 0.22, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, fog: false });
    const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 18;
    const g = opts.gravity ?? 6; const ttl = opts.ttl || 0.6;
    this.addFx(pts, ttl, (e, k) => {
      const arr = geo.attributes.position.array; const dt = e.dt;
      for (let i = 0; i < n; i++) { arr[i * 3] += vels[i].x * dt; arr[i * 3 + 1] += vels[i].y * dt; arr[i * 3 + 2] += vels[i].z * dt; vels[i].y -= g * dt; }
      geo.attributes.position.needsUpdate = true; mat.opacity = 1 - Math.pow(k, 2.2);
    });
  }
  petalsBurst(pos, color = 0xffa6c4, count = 14) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({ map: petalTexture(), color, transparent: true, opacity: 0.95, depthWrite: false, fog: false });
      const sp = new THREE.Sprite(mat); sp.position.copy(pos).add(new THREE.Vector3((Math.random() - 0.5) * 1.2, Math.random() * 0.8, (Math.random() - 0.5) * 0.6));
      sp.scale.setScalar(0.28 + Math.random() * 0.25); sp.material.rotation = Math.random() * 6.28;
      const v = new THREE.Vector3((Math.random() - 0.5) * 3.5, 1 + Math.random() * 2.6, (Math.random() - 0.5) * 2.2);
      const rotSpeed = (Math.random() - 0.5) * 8;
      this.addFx(sp, 0.8 + Math.random() * 0.4, (e, k) => {
        const dt = e.dt; sp.position.addScaledVector(v, dt); v.y -= 2.2 * dt; v.multiplyScalar(0.985); mat.rotation += rotSpeed * dt; mat.opacity = 0.95 * (1 - k * k);
      });
    }
  }
  talismanBurst(pos, color = '#f2d9ff', count = 10) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({ map: talismanTexture(['符', '雷', '星', '封', '破'][i % 5], '#6b3bd6'), transparent: true, opacity: 0.95, depthWrite: false, fog: false });
      const sp = new THREE.Sprite(mat); const a = (i / count) * Math.PI * 2 + Math.random() * 0.5; const r = 0.5 + Math.random() * 0.6;
      sp.position.copy(pos).add(new THREE.Vector3(Math.cos(a) * r, (Math.random() - 0.5) * 0.9, Math.sin(a) * r * 0.5));
      sp.scale.set(0.42, 0.64, 1); sp.material.rotation = (Math.random() - 0.5) * 0.9;
      const orbit = 2.2 + Math.random() * 1.8, rise = 1.2 + Math.random() * 1.3, ph = Math.random() * 6;
      this.addFx(sp, 0.7 + Math.random() * 0.3, (e, k) => {
        const t = this.clock * orbit + ph; sp.position.x += Math.cos(t) * e.dt * 1.2; sp.position.z += Math.sin(t) * e.dt * 0.7; sp.position.y += rise * e.dt; sp.material.opacity = 0.95 * (1 - k * k);
      });
    }
  }
  slashFx(pos, color = 0xfff2d8, accent = 0xffb85c, scale = 1.0, angle = 0.4, opts: any = {}) {
    const start = Math.random() * 0.9 - 0.45;
    for (let i = 0; i < 2; i++) {
      const geo = new THREE.RingGeometry(0.55 + i * 0.13, 0.92 + i * 0.14, 40, 1, start + i * 0.2, Math.PI * 0.62);
      const mat = new THREE.MeshBasicMaterial({ color: i === 0 ? color : accent, transparent: true, opacity: 0.95, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
      const m = new THREE.Mesh(geo, mat); m.position.copy(pos); m.rotation.z = angle + (i ? 0.2 : -0.15); m.scale.setScalar(0.4);
      if (opts.vertical) m.rotation.x = 0.6;
      m.renderOrder = 17; const rot = (Math.random() - 0.5) * 1.4;
      this.addFx(m, 0.32 + i * 0.06, (e, k) => { const s = (0.4 + 1.15 * (1 - Math.pow(1 - k, 2.4))) * scale; m.scale.setScalar(s); m.rotation.z += rot * e.dt; mat.opacity = 0.95 * (1 - k) ** 1.4; });
    }
  }
  lightningFx(target, color = 0x9fe8ff) {
    const sky = new THREE.Vector3(target.x + (Math.random() - 0.5) * 2.5, 11, target.z - 1.2);
    for (let n = 0; n < 2; n++) {
      const pts = []; const N = 9;
      for (let i = 0; i <= N; i++) {
        const t = i / N; const p = sky.clone().lerp(target, t);
        const j = Math.sin(t * Math.PI) * (0.7 + Math.random() * 0.9);
        p.x += (Math.random() - 0.5) * j; p.z += (Math.random() - 0.5) * j * 0.6;
        pts.push(p.x, p.y, p.z);
      }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const mat = new THREE.LineBasicMaterial({ color: n === 0 ? color : 0xffffff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, linewidth: 2 });
      const line = new THREE.Line(geo, mat); const ttl = 0.36; let flick = 0;
      this.addFx(line, ttl, (e, k) => { flick += e.dt; mat.opacity = (Math.sin(flick * 60) > 0 ? 0.95 : 0.35) * (1 - k * 0.6); });
    }
    this.spawnSprite(target, color, 4.6, 0.32, 0.85);
    this.ringFx(target, color, 2.2, 0.34);
    this.shake = Math.max(this.shake, 0.16);
  }
  paperBurst(pos, count = 8) { this.talismanBurst(pos, '#f2d9ff', count); }
  leavesBurst(pos, color = 0x9fe6a8, count = 12) { this.burst(pos, color, count, { speed: 2.8, upBiased: true, gravity: 2.5, ttl: 0.75, size: 0.18 }); }
  wolfFire(pos, color = 0xffb45e, size = 2.2) { this.spawnSprite(pos, color, size, 0.42, 0.8); this.burst(pos, color, 10, { speed: 2.6, upBiased: true, gravity: -0.6, ttl: 0.5, size: 0.18 }); }
  iceBurst(pos) { this.burst(pos, 0xa8e8ff, 16, { speed: 3.2, gravity: 3.6, ttl: 0.6, size: 0.2 }); this.ringFx(pos, 0x9fe6ff, 1.6, 0.36); }
  healFx(pos, color = 0x9fe6a8) { this.spawnSprite(pos, color, 2.4, 0.5, 0.55); this.burst(pos, color, 12, { speed: 1.4, upBiased: true, gravity: -3.2, ttl: 0.8, size: 0.16 }); }
  shieldFx(pos, color = 0x8fe6ff) { this.spawnSprite(pos, color, 3.2, 0.5, 0.55); this.ringFx(pos, color, 1.15, 0.42, false, 0.06); }
  buffFx(pos, color = 0xffd58e) { this.ringFx(pos, color, 1.2, 0.4, false, 0.07); this.burst(pos, color, 10, { speed: 1.8, upBiased: true, gravity: -1.8, ttl: 0.6, size: 0.15 }); }
  poisonFx(pos) { this.burst(pos, 0x8fe071, 14, { speed: 2.0, upBiased: true, gravity: -1.2, ttl: 0.75, size: 0.2 }); }
  summonFx(pos, side, color) {
    const c = side === 'player' ? 0x6fe6d6 : 0xff8a6e;
    this.ringFx(pos.clone().setY(0.08), c, 1.45, 0.5, true, 0.08);
    this.ringFx(pos.clone().setY(0.08), color, 1.0, 0.42, true, 0.05);
    this.burst(pos.clone().add(new THREE.Vector3(0, 0.25, 0)), c, 12, { speed: 2.4, upBiased: true, gravity: -1.2, ttl: 0.55, size: 0.16 });
  }
  cardPlayFx(cardId, side, targetPos, upgraded) {
    const card = CARD_MAP[cardId]; if (!card) return;
    const color = MOTIF_COLORS[card.motif] || 0xffd9a0;
    const caster = side === 'player' ? new THREE.Vector3(0, 1.2, 5.8) : new THREE.Vector3(0, 1.2, -5.8);
    const dest = targetPos || new THREE.Vector3(0, 1.3, side === 'player' ? -1.6 : 1.6);
    const dur = 0.26;
    // projectile glow
    const sp = this.spawnSprite(caster, color, 2.0, 0.32, 0.9, { move: dest.clone().sub(caster).multiplyScalar(1.0), startScale: 0.35 });
    this.schedule(0.24, () => {
      this.spawnSprite(dest, color, 3.4, 0.36, 0.8);
      this.ringFx(dest, color, 2.0, 0.38);
      if (card.motif === 'flame' || card.motif === 'oni') this.burst(dest, color, 14, { speed: 3.2, upBiased: true, gravity: -1, ttl: 0.55, size: 0.2 });
      else if (card.motif === 'fox' || card.motif === 'sakura') { this.petalsBurst(dest, 0xffa6c4, 8); this.sparkBurstSimple(dest, color, 10); }
      else if (card.motif === 'talisman' || card.motif === 'star') this.talismanBurst(dest, '#f2d9ff', 5);
      else this.burst(dest, color, 12, { speed: 3.0, gravity: 2, ttl: 0.5, size: 0.18 });
    });
    if (upgraded) this.ringFx(targetPos || dest, 0xffe08a, 2.4, 0.5);
  }
  sparkBurstSimple(pos, color, count) { this.burst(pos, color, count, { speed: 3.2, ttl: 0.5, size: 0.16 }); }

  // ---------- attack cinematics ----------
  attackImpact(rec, targetPos, ev) {
    const kind = rec.kind, built = rec.built, c = rec.paletteColor;
    if (kind === 'samurai') {
      this.slashFx(targetPos, 0xfff6e0, c, 1.15, Math.random() * 1.2 - 0.6, { vertical: Math.random() < 0.4 });
      this.slashFx(targetPos.clone().add(new THREE.Vector3(0.2, 0.1, 0)), c, 0xffffff, 0.85, Math.random() * 1.2 - 0.6);
      this.spawnSprite(targetPos, 0xffe6bd, 3.6, 0.3, 0.85);
      this.burst(targetPos, c, 12, { speed: 3.4, ttl: 0.5, size: 0.17 });
    } else if (kind === 'shinobi') {
      this.slashFx(targetPos, 0xd8fff7, c, 1.05, 0.2);
      this.slashFx(targetPos, 0xffffff, 0x9f8cff, 0.9, -0.9);
      this.spawnSprite(targetPos, c, 3.0, 0.26, 0.7);
      this.burst(targetPos, 0x9febe1, 12, { speed: 3.8, ttl: 0.45, size: 0.15 });
    } else if (kind === 'oni') {
      this.ringFx(targetPos, 0xff8a4a, 2.6, 0.44, true, 0.14);
      this.spawnSprite(targetPos, 0xff7a3c, 4.6, 0.34, 0.9);
      this.burst(targetPos, 0xffb05c, 22, { speed: 4.6, upBiased: true, gravity: 7, ttl: 0.65, size: 0.24 });
      this.shake = Math.max(this.shake, 0.24);
    } else if (kind === 'guardian') {
      this.burst(targetPos, c, 14, { speed: 3.2, ttl: 0.5, size: 0.18 });
      this.ringFx(targetPos, c, 1.8, 0.36);
    } else if (kind === 'miko') {
      this.spawnSprite(targetPos, c, 4.2, 0.5, 0.8);
      this.ringFx(targetPos, c, 2.3, 0.5, false, 0.09);
      this.ringFx(targetPos, 0xfff3da, 1.6, 0.44, false, 0.06);
      this.petalsBurst(targetPos, 0xffb4cd, 12);
    } else if (kind === 'onmyoji' || (kind === 'paper' && built.floaters.length)) {
      if (rec.card.motif === 'thunder' || rec.sideHeroId === 'onmyo') this.lightningFx(targetPos, 0x9fe8ff);
      else { this.talismanBurst(targetPos, '#f2d9ff', 10); this.spawnSprite(targetPos, c, 3.8, 0.4, 0.8); this.ringFx(targetPos, c, 2.0, 0.42); }
      this.burst(targetPos, c, 10, { speed: 3.0, ttl: 0.5, size: 0.16 });
    } else if (kind === 'fox') {
      this.spawnSprite(targetPos, 0xffb45e, 4.4, 0.46, 0.9);
      this.wolfFire(targetPos, 0xffb45e, 3.0);
      this.petalsBurst(targetPos, 0xffa6c4, 10);
      this.ringFx(targetPos, 0xffb45e, 2.0, 0.4);
    } else { // paper/imp
      this.talismanBurst(targetPos, '#f2d9ff', 5); this.spawnSprite(targetPos, c, 3.4, 0.4, 0.8); this.burst(targetPos, c, 10, { speed: 2.8, ttl: 0.45, size: 0.16 });
    }
    if (ev.damage >= 7) this.shake = Math.max(this.shake, 0.2);
    else this.shake = Math.max(this.shake, 0.08);
  }

  triggerGltfAttack(rec, ev, targetPos) {
    const kind = rec.kind, built = rec.built, root = rec.root, base = rec.base.clone();
    const baseRot = root.rotation.y;
    const to = targetPos.clone().sub(base);
    const flatDir = new THREE.Vector3(to.x, 0, to.z);
    const flatDist = flatDir.length() || 0.001; flatDir.normalize();
    const faceAngle = Math.atan2(flatDir.x, flatDir.z);
    const faceDelta = ((faceAngle - baseRot + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    const cast = !!built.castOnly;
    rec.action = true;
    const basePos = root.position.clone();
    const clip = built.attackClip || '1H_Melee_Attack_Chop';
    const animDur = cast ? 0.86 : 0.74;
    try { built.playAction(clip, animDur); } catch (e) {}
    let fxDone = false;
    const doImpact = () => { if (fxDone) return; fxDone = true; this.attackImpact(rec, targetPos.clone(), ev); };
    const dashPos = cast ? base.clone().addScaledVector(flatDir, 0.12) : base.clone().addScaledVector(flatDir, Math.max(0, flatDist - 1.22));
    this.addTween(0.14, (k) => {
      root.position.copy(base).addScaledVector(flatDir, -(cast ? 0.06 : 0.15) * k); root.position.y = base.y + 0.04 * k;
      root.rotation.y = baseRot + faceDelta * k;
    }, () => {
      this.addTween(cast ? 0.18 : 0.17, (k) => {
        const e = 1 - Math.pow(1 - k, 3);
        root.position.copy(base).lerp(dashPos, e); root.position.y = base.y + (cast ? 0.16 : 0.1) * Math.sin(k * Math.PI);
        if (kind === 'oni') root.position.y = base.y + Math.sin(k * Math.PI) * 0.55;
      }, () => {
        doImpact();
        this.addTween(cast ? 0.12 : 0.1, () => {}, () => {
          this.addTween(cast ? 0.22 : 0.24, (k) => {
            const e = 1 - Math.pow(1 - k, 2);
            root.position.copy(dashPos).lerp(base, e); root.position.y = base.y + 0.08 * Math.sin(k * Math.PI);
            root.rotation.y = faceAngle + (baseRot - faceAngle) * e;
          }, () => {
            root.position.copy(basePos); root.rotation.set(0, baseRot, 0);
            rec.action = false;
            try { built.playIdle(0.22); } catch (e) {}
          });
        });
      });
    });
    return Math.round((0.14 + (cast ? 0.18 : 0.17) + (cast ? 0.12 : 0.1) + (cast ? 0.22 : 0.24)) * 1000) + 80;
  }

  triggerAttack(ev) {
    // ev: {side, slot, uid, target:{side, slot, leader}, damage}
    const rec = this.units.get(`${ev.side}:${ev.slot}`);
    const tgt = ev.target || {};
    let targetPos;
    if (tgt.leader) targetPos = this.leaderPos(tgt.side);
    else { const tr = this.units.get(`${tgt.side}:${tgt.slot}`); targetPos = tr ? tr.root.position.clone().add(new THREE.Vector3(0, 1.0, 0)) : new THREE.Vector3(SLOT_X[tgt.slot], 1.1, slotWorldZ(tgt.side, tgt.slot)); }
    targetPos = targetPos.clone();
    if (!rec) { this.impactAt(targetPos, 0xffd9a0, 2.0); return 520; }
    const kind = rec.kind, built = rec.built, root = rec.root, base = rec.base.clone();
    if (built && built.gltf) return this.triggerGltfAttack(rec, ev, targetPos);
    const baseRot = root.rotation.y;
    const to = targetPos.clone().sub(base); const dist = to.length();
    const dir = to.clone().normalize();
    const faceAngle = Math.atan2(dir.x, dir.z);
    const impactMs = 330, totalMs = 610;
    const accent = rec.paletteColor;
    rec.action = true;
    const basePos = root.position.clone();
    const baseArmR = built.armR ? built.armR.rotation.clone() : null;
    const baseArmL = built.armL ? built.armL.rotation.clone() : null;
    const melee = ['samurai', 'shinobi', 'oni', 'guardian'].includes(kind) && (kind !== 'oni' || !built.small);
    let fxDone = false;
    const doImpact = () => {
      if (fxDone) return; fxDone = true;
      this.attackImpact(rec, targetPos, ev);
    };
    const travel = melee ? 0.56 : 0.12;
    const dashPos = melee ? base.clone().addScaledVector(dir, Math.max(0, dist - 1.25)) : base.clone().addScaledVector(dir, 0.25);
    // face target
    root.rotation.y = faceAngle;
    this.addTween(0.14, (k) => { // windup
      root.position.copy(base).addScaledVector(dir, -0.18 * k); root.position.y = base.y + 0.06 * k;
      if (built.armR) { built.armR.rotation.x = baseArmR.x - 1.1 * k; built.armR.rotation.z = baseArmR.z - 0.2 * k; }
      if (built.armL) { built.armL.rotation.x = baseArmL.x + 0.4 * k; }
      root.rotation.y = baseRot + ((faceAngle - baseRot + Math.PI * 3) % (Math.PI * 2) - Math.PI) * k;
    }, () => {
      const durIn = melee ? 0.16 : 0.2;
      this.addTween(durIn, (k) => {
        const e = 1 - Math.pow(1 - k, 3);
        root.position.copy(base).lerp(dashPos, e); root.position.y = base.y + (melee ? 0.1 * Math.sin(k * Math.PI) : 0.25 * Math.sin(k * Math.PI));
        if (kind === 'oni' && melee) { root.position.y = base.y + Math.sin(k * Math.PI) * 0.75; root.rotation.z = Math.sin(k * Math.PI) * -0.25; }
        if (built.armR) { built.armR.rotation.x = baseArmR.x + (kind === 'oni' ? 1.6 : 1.9) * e; built.armR.rotation.z = baseArmR.z + 0.25 * e; }
        if (built.armL) built.armL.rotation.x = baseArmL.x - 0.4 * e;
      }, () => {
        doImpact();
        const hold = melee ? 0.12 : 0.3;
        this.addTween(hold, (k) => {
          if (kind === 'onmyoji' && built.armR) built.armR.rotation.x = baseArmR.x + 1.5 + k * 0.2;
          if (kind === 'miko' && built.armR) built.armR.rotation.x = baseArmR.x + 1.2 + k * 0.3;
        }, () => {
          this.addTween(0.2, (k) => {
            const e = 1 - (1 - k) ** 2;
            root.position.copy(dashPos).lerp(base, e); root.position.y = base.y + 0.12 * Math.sin(k * Math.PI);
            root.rotation.z = 0;
            if (built.armR) { built.armR.rotation.x = baseArmR.x + 1.2 * (1 - e); built.armR.rotation.z = baseArmR.z + 0.2 * (1 - e); }
            if (built.armL) built.armL.rotation.x = baseArmL.x - 0.3 * (1 - e);
            root.rotation.y = baseRot + ((faceAngle - baseRot + Math.PI * 3) % (Math.PI * 2) - Math.PI) * (1 - e);
          }, () => {
            root.position.copy(basePos); root.rotation.set(0, baseRot, 0); root.position.y = base.y;
            if (built.armR && baseArmR) built.armR.rotation.copy(baseArmR);
            if (built.armL && baseArmL) built.armL.rotation.copy(baseArmL);
            rec.action = false;
          });
        });
      });
    });
    return melee ? 620 : 860;
  }
  impactAt(pos, color, size = 1.8) {
    this.spawnSprite(pos, color, size + 1.8, 0.34, 0.85); this.ringFx(pos, color, size, 0.36); this.burst(pos, color, 12, { speed: 3.0, ttl: 0.5, size: 0.18 });
  }

  // event-driven VFX
  playEventFx(ev) {
    if (!ev) return;
    switch (ev.type) {
      case 'play': {
        let targetPos = null;
        if (ev.target && !ev.target.leader) { const rec = this.units.get(`${ev.target.side}:${ev.target.slot}`); targetPos = rec ? rec.root.position.clone().add(new THREE.Vector3(0, 1.1, 0)) : new THREE.Vector3(SLOT_X[ev.target.slot], 1.2, slotWorldZ(ev.target.side, ev.target.slot)); }
        this.cardPlayFx(ev.cardId, ev.side, targetPos, ev.upgraded);
        break;
      }
      case 'damage': {
        const t = ev.target; if (!t) break;
        if (t.leader) {
          const pos = this.leaderPos(t.side).add(new THREE.Vector3(0, 0.3, 0));
          this.spawnSprite(pos, ev.reason === 'poison' ? 0x8fe071 : ev.reason === 'burn' ? 0xff8a3c : 0xff7a6a, 3.8, 0.36, 0.75);
          if (ev.amt >= 5) this.shake = Math.max(this.shake, Math.min(0.3, 0.06 + ev.amt * 0.015));
        } else {
          const rec = this.units.get(`${t.side}:${t.slot}`);
          const pos = rec ? rec.root.position.clone().add(new THREE.Vector3(0, 1.05, 0)) : new THREE.Vector3(SLOT_X[t.slot], 1.15, slotWorldZ(t.side, t.slot));
          const col = ev.reason === 'burn' ? 0xff8a3c : ev.reason === 'poison' ? 0x8fe071 : ev.reason === 'thorns' ? 0xff8a6e : ev.reason === 'thunder' ? 0x9fe8ff : 0xffe0b8;
          if (ev.reason === 'attack' || ev.reason === 'retaliation') {
            this.sparkBurstSimple(pos, col, ev.amt >= 6 ? 14 : 8);
            if (ev.amt >= 6) this.burst(pos, 0xffffff, 6, { speed: 2.2, ttl: 0.4, size: 0.14 });
            if (ev.amt >= 5) this.shake = Math.max(this.shake, Math.min(0.28, 0.05 + ev.amt * 0.02));
          } else if (ev.reason === 'burn' || ev.reason === 'poison' || ev.reason === 'thorns' || ev.reason === 'thunder') {
            this.burst(pos, col, 8, { speed: 2.0, upBiased: true, gravity: 1.5, ttl: 0.5, size: 0.16 });
          } else {
            this.spawnSprite(pos, col, 2.2, 0.3, 0.6); this.burst(pos, col, 8, { speed: 2.2, ttl: 0.42, size: 0.15 });
          }
        }
        break;
      }
      case 'heal': { const t = ev.target; const pos = t?.leader ? this.leaderPos(t.side).add(new THREE.Vector3(0, 0.2, 0)) : this.unitAnchor(t); this.healFx(pos); break; }
      case 'shield': { const t = ev.target; const pos = t?.leader ? this.leaderPos(t.side) : this.unitAnchor(t); this.shieldFx(pos); break; }
      case 'buff': { const t = ev.target; if (!t) break; this.buffFx(t.leader ? this.leaderPos(t.side) : this.unitAnchor(t)); break; }
      case 'status': {
        const t = ev.target; if (!t) break; const pos = t.leader ? this.leaderPos(t.side) : this.unitAnchor(t);
        const colors = { frost: 0x9fe8ff, burn: 0xff8a3c, poison: 0x8fe071, vuln: 0xff9fb8, weak: 0xb8a8ff };
        this.spawnSprite(pos, colors[ev.status] || 0xffffff, 2.4, 0.36, 0.7); this.burst(pos, colors[ev.status] || 0xffffff, 8, { speed: 1.8, upBiased: true, gravity: 0.8, ttl: 0.55, size: 0.16 });
        break;
      }
      case 'keyword': { const pos = this.unitAnchor(ev.target); if (pos) this.buffFx(pos, 0xffe08a); break; }
      case 'attack': { this.triggerAttack(ev); break; }
      case 'command': {
        const pos = this.unitAnchor({ side: ev.side, slot: ev.slot });
        const col = ev.kind === 'hold' ? 0x8fe6ff : ev.kind === 'charge' ? 0xff9a5c : 0xffd45c;
        if (pos) { this.ringFx(pos, col, 1.55, 0.36, false, 0.07); this.spawnSprite(pos, col, 2.2, 0.3, 0.65); }
        break;
      }
      case 'move': {
        const pos = this.unitAnchor({ side: ev.side, slot: ev.to });
        if (pos) this.ringFx(pos.clone().setY(0.1), 0x8fe6d8, 1.3, 0.34, true, 0.06);
        break;
      }
      case 'ward': { const pos = this.unitAnchor(ev.target); if (pos) { this.shieldFx(pos, 0xffe08a); this.ringFx(pos, 0xffe08a, 1.8, 0.4); } break; }
      default: break;
    }
  }
  unitAnchor(ref) {
    if (!ref) return new THREE.Vector3(0, 1.2, 0);
    const rec = this.units.get(`${ref.side}:${ref.slot}`);
    if (rec) return rec.root.position.clone().add(new THREE.Vector3(0, 1.05, 0));
    return new THREE.Vector3(SLOT_X[ref.slot], 1.1, slotWorldZ(ref.side, ref.slot));
  }
  unitAnchorPct(ref) {
    const pos = this.unitAnchor(ref); return this.projectPoint(pos);
  }
  leaderAnchorPct(side) { return this.projectPoint(this.leaderPos(side).add(new THREE.Vector3(0, 0.4, 0))); }

  // ---------- tween / schedule ----------
  addTween(dur, update, done) { this.tweens.push({ t: 0, dur: Math.max(0.001, dur), update, done, dead: false }); }
  schedule(delay, fn) { this.scheduled.push({ t: delay, fn }); }

  // ---------- per-frame updates ----------
  updatePetals(dt) {
    const m = this._pm, q = this._pq, e = this._pe, v = this._pv, s = this._ps, mesh = this.petalMesh; if (!mesh) return;
    for (let i = 0; i < this.petals.length; i++) {
      const p = this.petals[i];
      p.y -= p.speed * dt; p.x += Math.sin(this.clock * 0.6 + p.phase) * p.sway * dt + dt * 0.25; p.z += Math.cos(this.clock * 0.4 + p.phase) * 0.25 * dt;
      if (p.y < -1.5) { p.y = 11 + Math.random() * 2; p.x = (Math.random() - 0.5) * 26; }
      if (p.x > 13) p.x = -13;
      p.rot += p.spin * dt;
      e.set(p.rot, p.rot * 0.6, p.rot * 0.3); q.setFromEuler(e); v.set(p.x, p.y, p.z); s.setScalar(p.scale); m.compose(v, q, s); mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  updateUnitIdle(rec, t, dt) {
    if (rec.spawnT < rec.spawnDur) {
      rec.spawnT += dt; const k = Math.min(1, rec.spawnT / rec.spawnDur); const e = 1 + 0.18 * Math.sin(k * Math.PI) + (k >= 1 ? 0 : -0.9 * (1 - k) ** 2);
      const sc = rec.targetScale * (k >= 1 ? 1 : Math.max(0.001, k < 0.75 ? (k / 0.75) * 1.15 : 1.15 - (k - 0.75) * 0.6));
      rec.root.scale.setScalar(sc);
    }
    const built = rec.built;
    if (built && built.gltf && built.mixer) built.mixer.update(dt);
    if (built && !rec.action) {
      const hover = built.hover;
      const base = rec.base;
      rec.root.position.x = base.x + Math.sin(t * 1.2 + rec.seed) * 0.03;
      rec.root.position.z = base.z;
      rec.root.position.y = base.y + (hover ? 0.18 + Math.sin(t * 2.1 + rec.seed) * 0.14 : Math.abs(Math.sin(t * 1.5 + rec.seed)) * 0.035);
      if (built.body) { built.body.rotation.z = Math.sin(t * 1.1 + rec.seed) * 0.025; built.body.position.y = hover ? 0 : Math.sin(t * 2.0 + rec.seed) * 0.02; }
      if (built.head) { built.head.rotation.y = Math.sin(t * 0.8 + rec.seed) * 0.16; built.head.rotation.z = Math.sin(t * 1.3 + rec.seed) * 0.03; }
      if (built.armL) built.armL.rotation.z = Math.sin(t * 1.2 + rec.seed) * 0.04;
      if (built.armR) { built.armR.rotation.z = (built.armR.userData.bz ?? built.armR.rotation.z) + Math.sin(t * 1.25 + rec.seed) * 0.045; }
      if (built.tails) built.tails.forEach((tail, i) => { tail.rotation.y = Math.sin(t * 1.6 + i * 1.2 + rec.seed) * 0.25; tail.rotation.x = Math.sin(t * 1.1 + i + rec.seed) * 0.06; });
    } else if (built && rec.action) {
      // keep x/z near animated; nothing
    }
    if (built && built.floaters && built.floaters.length) {
      for (const f of built.floaters) {
        if (!f.mesh.parent) continue;
        if (f.base) {
          const bx = f.base.x, by = f.base.y, bz = f.base.z;
          f.mesh.position.x = bx + Math.cos(t * 1.7 + f.phase) * (f.radius || 0.08) * 2.2;
          f.mesh.position.y = by + Math.sin(t * 2.0 + f.phase) * (f.radius || 0.08) * 1.4;
          f.mesh.position.z = bz + Math.sin(t * 1.4 + f.phase) * (f.radius || 0.08);
        }
      }
    }
    if (rec.aura) { rec.aura.material.opacity = 0.42 + Math.sin(t * 2.2 + rec.seed) * 0.12; }
    if (rec.statusSprites) {
      for (let i = 0; i < rec.statusSprites.length; i++) {
        const sp = rec.statusSprites[i];
        sp.position.y = (sp.userData.baseY || 2.1) + Math.sin(t * 2.3 + i * 1.7 + rec.seed) * 0.055;
        sp.material.opacity = 0.82 + Math.sin(t * 3 + i) * 0.12;
      }
    }
    if (rec.statusAura) rec.statusAura.material.opacity = 0.34 + Math.sin(t * 3.1 + rec.seed) * 0.12;
  }

  update(dt) {
    this.clock += dt; const t = this.clock;
    // scheduled
    for (const s of this.scheduled) s.t -= dt;
    const due = this.scheduled.filter((s) => s.t <= 0); this.scheduled = this.scheduled.filter((s) => s.t > 0);
    for (const s of due) { try { s.fn(); } catch (e) { console.warn(e); } }
    // fx
    for (const f of this.fx) {
      f.t += dt; const k = Math.min(1, f.t / f.ttl);
      try { f.update({ dt }, k); } catch (e) {}
      if (f.t >= f.ttl) f.dead = true;
    }
    for (const f of this.fx) if (f.dead) { this.scene.remove(f.obj); if (f.obj.material) f.obj.material.dispose?.(); if (f.obj.geometry && f.obj.isMesh) f.obj.geometry.dispose?.(); }
    this.fx = this.fx.filter((f) => !f.dead);
    // tweens
    for (const tw of this.tweens) {
      tw.t += dt; const k = Math.min(1, tw.t / tw.dur);
      try { tw.update(k); } catch (e) {}
      if (tw.t >= tw.dur) { tw.dead = true; try { tw.done?.(); } catch (e) {} }
    }
    this.tweens = this.tweens.filter((tw) => !tw.dead);
    // units
    for (const rec of this.units.values()) this.updateUnitIdle(rec, t, dt);
    // home hero
    if (this.mode === 'home' && this.homeHero) {
      const h = this.homeHero, b = h.built;
      if (b.gltf && b.mixer) b.mixer.update(dt);
      h.root.position.y = 0.05 + Math.abs(Math.sin(t * 1.4)) * 0.03;
      h.root.rotation.y = -0.25 + Math.sin(t * 0.5) * 0.12;
      if (b.body) b.body.rotation.z = Math.sin(t * 1.1) * 0.025;
      if (b.head) b.head.rotation.y = Math.sin(t * 0.7) * 0.15;
      if (b.armR) b.armR.rotation.z = (b.armR.userData.bz ?? b.armR.rotation.z) + Math.sin(t * 1.2) * 0.035;
      if (this.homeRing) { this.homeRing.material.opacity = 0.38 + Math.sin(t * 1.8) * 0.14; this.homeRing.rotation.z = t * 0.2; }
      if (b.tails) b.tails.forEach((tail, i) => { tail.rotation.y = Math.sin(t * 1.6 + i * 1.2) * 0.25; });
      if (b.floaters && b.floaters.length) {
        for (const f of b.floaters) {
          if (!f.mesh.parent || !f.base) continue;
          f.mesh.position.x = f.base.x + Math.cos(t * 1.7 + f.phase) * (f.radius || 0.08) * 2.2;
          f.mesh.position.y = f.base.y + Math.sin(t * 2.0 + f.phase) * (f.radius || 0.08) * 1.4;
          f.mesh.position.z = f.base.z + Math.sin(t * 1.4 + f.phase) * (f.radius || 0.08);
          f.mesh.rotation.y = Math.sin(t * 0.9 + f.phase) * 0.35;
        }
      }
    }
    // petals & clouds
    this.updatePetals(dt);
    if (this.clouds) for (const c of this.clouds) { c.position.x += c.userData.drift * dt * 1.4; if (c.position.x > 24) c.position.x = -24; }
    if (this.stars) this.stars.rotation.y = t * 0.004;
    // pads
    for (const p of this.pads) {
      const key = `${p.side}:${p.slot}`;
      let glow = 0.42 + 0.14 * Math.sin(t * 2.2 + p.phase);
      if (this.highlights && this.highlights.has(key)) glow = 0.9 + 0.3 * Math.sin(t * 7);
      else if (this.highlights && this.highlightMode === 'targeting') glow *= 0.3;
      p.ringMat.opacity = glow; p.innerMat.opacity = glow * 0.25; p.diamondMat.opacity = glow * 0.6;
    }
    if (this.divider) this.divider.material.opacity = 0.6 + Math.sin(t * 2.6) * 0.18;
    if (this.arenaRim) this.arenaRim.material.opacity = 0.45 + Math.sin(t * 1.7) * 0.15;
    if (this.halo) this.halo.material.opacity = 0.5 + Math.sin(t * 0.9) * 0.06;
    for (let i = 0; i < this.lanternLights.length; i++) { const pl = this.lanternLights[i]; pl.intensity = 14 + Math.sin(t * 3.7 + i * 1.8) * 3 + Math.sin(t * 7.1 + i) * 1.5; }
    if (this.moonLight) this.moonLight.intensity = 2.45 + Math.sin(t * 0.8) * 0.08;
    // camera
    const cam = this.camera; const bx = this.camBase.x, by = this.camBase.y, bz = this.camBase.z;
    if (this.mode === 'home') {
      const ox = Math.sin(t * 0.22) * 0.35 + this.mouse.x * 0.35, oy = Math.sin(t * 0.18) * 0.12 - this.mouse.y * 0.16;
      cam.position.set(bx + ox, by + oy, bz); cam.lookAt(this.camLook.x + this.mouse.x * 0.35, this.camLook.y, this.camLook.z);
    } else {
      this.shake *= Math.pow(0.0008, dt);
      const sh = this.shake;
      const sx = (Math.random() - 0.5) * sh * 2.2, sy = (Math.random() - 0.5) * sh * 1.8;
      cam.position.set(bx + sx, by + sy + Math.sin(t * 0.35) * 0.05, bz); cam.lookAt(this.camLook);
    }
    cam.updateMatrixWorld();
  }

  loop(now) {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this._loop);
    const dt = Math.min(0.05, Math.max(0.001, (now - this._last) / 1000)); this._last = now;
    if (!this.paused) this.update(dt);
    if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
  }

  setPaused(p) { this.paused = p; }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this._onResize);
    if (this.mode === 'home') window.removeEventListener('pointermove', this._onMouse);
    if (this._ro) this._ro.disconnect();
    try { this.composer?.dispose?.(); } catch (e) {}
    try { this.renderer.dispose(); } catch (e) {}
    try { this.scene.clear(); } catch (e) {}
    this.units.clear(); this.fx = []; this.tweens = []; this.scheduled = [];
  }
}

function partBox(parent, w, h, d, x, y, z, mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m;
}
