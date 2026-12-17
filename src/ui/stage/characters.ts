// @ts-nocheck
// Procedural cel-shaded anime figurines for the battlefield and home diorama.
import * as THREE from 'three';

// ---------- shared toon resources ----------
let _gradient = null;
export function gradientMap() {
  if (_gradient) return _gradient;
  const steps = [105, 168, 220, 255];
  const data = new Uint8Array(steps.length * 4);
  steps.forEach((v, i) => { data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255; });
  const tex = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  _gradient = tex;
  return tex;
}
const matCache = new Map();
export function toon(color, emissive = 0x000000, intensity = 0) {
  const key = `${color}|${emissive}|${intensity}`;
  if (matCache.has(key)) return matCache.get(key);
  const m = new THREE.MeshToonMaterial({ color, gradientMap: gradientMap(), emissive, emissiveIntensity: intensity });
  matCache.set(key, m);
  return m;
}
let _outline = null;
export function outlineMat() {
  if (_outline) return _outline;
  _outline = new THREE.MeshBasicMaterial({ color: 0x0b0712, side: THREE.BackSide });
  return _outline;
}
const glowCache = new Map();
export function glowMat(color, opacity = 1) {
  const key = `${color}|${opacity}`;
  if (glowCache.has(key)) return glowCache.get(key);
  const m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
  glowCache.set(key, m);
  return m;
}

// geometry cache
const geoCache = new Map();
function G(key, make) { if (!geoCache.has(key)) geoCache.set(key, make()); return geoCache.get(key); }
const sphere = (r = 1, ws = 12, hs = 10) => G(`sp${r}|${ws}|${hs}`, () => new THREE.SphereGeometry(r, ws, hs));
const box = (w, h, d) => G(`bx${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d));
const cyl = (rt, rb, h, seg = 10, open = false) => G(`cy${rt}|${rb}|${h}|${seg}|${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
const cone = (r, h, seg = 10) => G(`co${r}|${h}|${seg}`, () => new THREE.ConeGeometry(r, h, seg));
const capsule = (r, len, rs = 8) => G(`ca${r}|${len}|${rs}`, () => new THREE.CapsuleGeometry(r, len, 4, rs));
const torus = (r, t, rs = 6, ts = 18, arc = Math.PI * 2) => G(`to${r}|${t}|${rs}|${ts}|${arc}`, () => new THREE.TorusGeometry(r, t, rs, ts, arc));

// part helper
function part(parent, geometry, material, x, y, z, opts: any = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  if (opts.rot) mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
  if (opts.scale) mesh.scale.set(opts.scale[0], opts.scale[1], opts.scale[2]);
  mesh.castShadow = opts.cast !== false;
  parent.add(mesh);
  if (opts.outline) {
    const o = new THREE.Mesh(geometry, outlineMat());
    const s = 1 + opts.outline;
    o.scale.set(s, s, s);
    o.castShadow = false;
    mesh.add(o);
  }
  return mesh;
}
const OUT = 0.055;
const OUTS = 0.045;

// ---------- palettes ----------
export const HERO_TOKENS = {
  blade: { main: 0xb73242, dark: 0x261420, light: 0xffd9b0, accent: 0xffcf7a, accent2: 0xff6b6b, hair: 0x1a1119, skin: 0xffdfc4, cloth: 0x1e2230, gold: 0xf3c36b },
  shrine: { main: 0xe988a8, dark: 0x34162a, light: 0xfff3e2, accent: 0xffd6e2, accent2: 0xff9fbd, hair: 0x1c1320, skin: 0xffe5d2, cloth: 0xb8324e, gold: 0xf4c879 },
  oni: { main: 0xe8642c, dark: 0x211016, light: 0xffc45c, accent: 0xffd15c, accent2: 0xff4b2e, hair: 0xf2eadc, skin: 0xf05a32, cloth: 0x2a151c, gold: 0xf2be62 },
  onmyo: { main: 0x5f57d6, dark: 0x131634, light: 0xcfe3ff, accent: 0x7ce8ff, accent2: 0xb09cff, hair: 0x161426, skin: 0xffe3cc, cloth: 0x221d4a, gold: 0xf1ca7a },
  shinobi: { main: 0x1c5a66, dark: 0x0a1820, light: 0xcff7ee, accent: 0x46d8bd, accent2: 0xb28cff, hair: 0x15161f, skin: 0xffdcc2, cloth: 0x101d28, gold: 0xe6c276 },
  neutral: { main: 0x8a654c, dark: 0x1d1822, light: 0xffe4c2, accent: 0xe7b579, accent2: 0xffd79c, hair: 0x231a22, skin: 0xffdcc0, cloth: 0x2f2630, gold: 0xeec27a },
};
function palFor(heroId) { return HERO_TOKENS[heroId] || HERO_TOKENS.neutral; }
function shade(color, amt) { const c = new THREE.Color(color); c.offsetHSL(0, 0, amt); return c.getHex(); }
function mixColor(a, b, t) { return new THREE.Color(a).lerp(new THREE.Color(b), t).getHex(); }

let _paperTexCache = new Map();
export function paperTexture(glyph = '符', accent = '#b91d2c') {
  const key = glyph + accent;
  if (_paperTexCache.has(key)) return _paperTexCache.get(key);
  const c = document.createElement('canvas'); c.width = 256; c.height = 384;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff2da'; ctx.fillRect(0, 0, 256, 384);
  ctx.strokeStyle = accent; ctx.lineWidth = 12; ctx.strokeRect(14, 14, 228, 356);
  ctx.strokeStyle = accent; ctx.lineWidth = 3; ctx.strokeRect(28, 28, 200, 328);
  ctx.fillStyle = accent; ctx.font = "700 170px 'STKaiti','KaiTi',serif"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(glyph, 128, 165);
  ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.strokeStyle = accent;
  ctx.beginPath(); ctx.moveTo(88, 286); ctx.quadraticCurveTo(128, 250, 168, 286); ctx.quadraticCurveTo(190, 306, 128, 310); ctx.quadraticCurveTo(74, 314, 104, 338); ctx.stroke();
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  _paperTexCache.set(key, tex); return tex;
}

// eyes / face helper
function addEyes(head, { color = 0x1a1118, y = 0.0, z = 0.4, x = 0.155, size = 0.075, highlight = 0xffffff, angry = false, glow = null }) {
  for (const s of [-1, 1]) {
    const eyeMat = glow ? new THREE.MeshBasicMaterial({ color: glow }) : toon(color);
    part(head, G('eyeGeo', () => new THREE.SphereGeometry(1, 10, 8)), eyeMat, s * x, y, z, { scale: [size * 0.82, size * 1.15, 0.035], cast: false });
    if (!glow) part(head, G('eyeHi', () => new THREE.SphereGeometry(1, 8, 6)), toon(highlight), s * x + 0.02, y + 0.035, z + 0.035, { scale: [0.026, 0.032, 0.02], cast: false });
    // brow
    part(head, box(0.16, 0.03, 0.03), toon(0x24151c), s * x, y + 0.15, z - 0.015, { rot: [0, 0, angry ? s * 0.32 : s * 0.08], cast: false });
  }
}

function addBaseLimbs(group, p, legLen = 0.42, slim = 1, mat = null, bootMat = null) {
  const m = mat || toon(p.cloth);
  const bm = bootMat || toon(p.dark);
  for (const s of [-1, 1]) {
    part(group, capsule(0.115 * slim, legLen - 0.12), m, s * 0.17 * slim, 0.34, 0, { outline: OUTS });
    part(group, box(0.24 * slim, 0.16, 0.34), bm, s * 0.17 * slim, 0.09, 0.04, { outline: OUTS });
  }
}

function makeHead(group, p, y = 1.62, opts: any = {}) {
  const g = new THREE.Group(); g.position.set(0, y, 0); group.add(g);
  const r = opts.r || 0.42;
  part(g, sphere(r, 16, 12), toon(p.skin), 0, 0, 0, { scale: [1, 0.94, 0.95], outline: OUT });
  return g;
}

// standard hair cap
function hairCap(head, color, r = 0.43, opts: any = {}) {
  const mat = toon(color);
  part(head, sphere(r + 0.03, 16, 12), mat, 0, 0.07, -0.05, { scale: [1.02, 0.95, 1.0], outline: OUT });
  // bangs
  const bangZ = r * 0.83;
  const bangMat = mat;
  for (const [x, w, h, rz] of [[-0.24, 0.2, 0.26, 0.35], [-0.06, 0.22, 0.3, 0.1], [0.14, 0.22, 0.26, -0.18], [0.3, 0.18, 0.22, -0.4]]) {
    part(head, cone(0.11, h, 6), bangMat, x, 0.22 - h * 0.3, bangZ, { rot: [0.32, 0, -rz], scale: [w / 0.2, 1, 0.55], cast: false });
  }
  if (opts.sideLocks) {
    for (const s of [-1, 1]) part(head, capsule(0.085, 0.42, 6), mat, s * (r + 0.02), -0.2, 0.12, { rot: [0, 0, s * 0.12], outline: OUTS });
  }
  if (opts.long) {
    part(head, capsule(0.3, 0.75, 8), mat, 0, -0.55, -0.26, { scale: [1.08, 1, 0.62], outline: OUTS });
  }
  return mat;
}

// ============ samurai ============
function buildSamurai(p, seed, opts: any = {}) {
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const heavy = opts.heavy || false;
  const main = opts.main ?? p.main, dark = opts.dark ?? p.dark, accent = opts.accent ?? p.accent;
  addBaseLimbs(body, { cloth: dark, dark: p.dark });
  // hakama
  part(body, cyl(0.3, 0.46, 0.52, 10), toon(dark), 0, 0.55, 0, { outline: OUT });
  part(body, box(0.09, 0.5, 0.04), toon(accent), -0.18, 0.55, 0.38, { cast: false });
  part(body, box(0.09, 0.5, 0.04), toon(accent), 0.18, 0.55, 0.38, { cast: false });
  // torso
  part(body, capsule(0.31, 0.42, 10), toon(main), 0, 1.06, 0, { scale: [1.05, 1, 0.86], outline: OUT });
  part(body, cyl(0.36, 0.37, 0.13, 10), toon(opts.belt ?? p.gold), 0, 0.8, 0, { scale: [1, 1, 0.86], outline: OUTS, cast: false });
  // chest crest + plates
  part(body, cyl(0.11, 0.11, 0.04, 8), toon(accent), 0, 1.12, 0.285, { rot: [Math.PI / 2, 0, 0], cast: false });
  if (heavy) {
    part(body, box(0.62, 0.34, 0.12), toon(shade(dark, 0.06)), 0, 1.05, 0.27, { outline: OUTS });
    part(body, box(0.5, 0.06, 0.05), toon(accent), 0, 1.16, 0.34, { cast: false });
    part(body, box(0.5, 0.06, 0.05), toon(accent), 0, 0.98, 0.34, { cast: false });
  }
  // shoulder pads
  for (const s of [-1, 1]) {
    part(body, box(0.34, 0.15, 0.38), toon(heavy ? dark : main), s * 0.48, 1.34, 0, { rot: [0, 0, s * -0.28], outline: OUTS });
    part(body, box(0.24, 0.05, 0.3), toon(accent), s * 0.52, 1.39, 0, { rot: [0, 0, s * -0.28], cast: false });
  }
  // arms
  const armL = new THREE.Group(); armL.position.set(-0.42, 1.28, 0); body.add(armL);
  part(armL, capsule(0.11, 0.42, 8), toon(main), -0.04, -0.3, 0.05, { rot: [0.35, 0, -0.15], outline: OUTS });
  part(armL, box(0.16, 0.14, 0.18), toon(p.dark), -0.06, -0.56, 0.18, { outline: OUTS });
  const armR = new THREE.Group(); armR.position.set(0.42, 1.28, 0); body.add(armR);
  part(armR, capsule(0.11, 0.4, 8), toon(main), 0.05, -0.26, 0.14, { rot: [0.75, 0, 0.18], outline: OUTS });
  part(armR, box(0.16, 0.14, 0.18), toon(p.dark), 0.08, -0.44, 0.38, { outline: OUTS });
  // katana in right hand
  const weapon = new THREE.Group(); weapon.position.set(0.1, -0.46, 0.42); armR.add(weapon);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.32, 0.025), new THREE.MeshToonMaterial({ color: 0xf2f8ff, gradientMap: gradientMap(), emissive: 0x7a9bbd, emissiveIntensity: 0.25 }));
  blade.position.set(0, 0.7, 0.0); blade.rotation.x = -0.22; blade.castShadow = true; weapon.add(blade);
  part(weapon, cyl(0.035, 0.035, 0.1, 8), toon(p.gold), 0, 0.06, 0, { rot: [Math.PI / 2, 0, 0], cast: false });
  part(weapon, box(0.07, 0.32, 0.07), toon(0x1b1118), 0, -0.1, 0, { cast: false });
  weapon.rotation.x = 0.35; weapon.rotation.z = -0.15;
  // head
  const head = makeHead(body, p, 1.72);
  hairCap(head, opts.hair ?? p.hair, 0.42, { sideLocks: true });
  // topknot
  part(head, sphere(0.15, 10, 8), toon(opts.hair ?? p.hair), -0.05, 0.48, -0.08, { scale: [1.25, 1, 1.1], outline: OUTS });
  part(head, cyl(0.1, 0.1, 0.06, 8), toon(accent), -0.02, 0.38, -0.08, { cast: false });
  addEyes(head, { y: 0.02, z: 0.385, angry: true });
  // mouth
  part(head, box(0.12, 0.025, 0.02), toon(0x8a3a3a), 0, -0.17, 0.385, { cast: false });
  // headband
  part(head, cyl(0.435, 0.435, 0.075, 16, true), toon(accent), 0, 0.22, 0, { scale: [1, 1, 0.96], cast: false });
  return { root, body, head, armL, armR, weapon, floaters: [], kind: 'samurai', hover: false };
}

// ============ miko ============
function buildMiko(p, seed, opts: any = {}) {
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  const white = 0xfff6e8, red = opts.red ?? 0xc23a4f, accent = opts.accent ?? p.accent, gold = p.gold;
  addBaseLimbs(body, { cloth: red, dark: 0x2a1420 });
  part(body, cyl(0.33, 0.5, 0.66, 12), toon(red), 0, 0.52, 0, { outline: OUT });
  // pleats
  for (const x of [-0.28, -0.1, 0.1, 0.28]) part(body, box(0.035, 0.58, 0.03), toon(shade(red, -0.05)), x, 0.5, 0.35 + (Math.abs(x) < 0.2 ? 0.07 : 0), { cast: false });
  part(body, capsule(0.3, 0.38, 10), toon(white), 0, 1.07, 0, { scale: [1.02, 1, 0.82], outline: OUT });
  // red collar
  for (const s of [-1, 1]) part(body, box(0.07, 0.36, 0.05), toon(red), s * 0.11, 1.24, 0.25, { rot: [0.12, 0, s * 0.42], cast: false });
  part(body, cyl(0.34, 0.35, 0.16, 12), toon(red), 0, 0.82, 0, { scale: [1, 1, 0.84], outline: OUTS });
  part(body, cyl(0.35, 0.35, 0.045, 12), toon(gold), 0, 0.86, 0, { scale: [1.01, 1, 0.85], cast: false });
  // big bow at back waist
  for (const s of [-1, 1]) part(body, box(0.34, 0.24, 0.08), toon(red), s * 0.28, 0.92, -0.38, { rot: [0, s * -0.3, s * 0.25], outline: OUTS });
  part(body, sphere(0.1, 8, 6), toon(gold), 0, 0.92, -0.4, { cast: false });
  // wide sleeves
  const armL = new THREE.Group(); armL.position.set(-0.36, 1.26, 0); body.add(armL);
  part(armL, capsule(0.12, 0.4, 8), toon(white), -0.1, -0.28, 0.04, { rot: [0.3, 0, -0.32], outline: OUT });
  part(armL, box(0.3, 0.44, 0.2), toon(white), -0.22, -0.5, 0.06, { rot: [0.2, 0, -0.3], outline: OUTS });
  part(armL, box(0.3, 0.07, 0.22), toon(red), -0.25, -0.7, 0.12, { rot: [0.2, 0, -0.3], cast: false });
  part(armL, sphere(0.085, 8, 6), toon(p.skin), -0.2, -0.58, 0.14, { cast: false });
  const armR = new THREE.Group(); armR.position.set(0.36, 1.26, 0); body.add(armR);
  part(armR, capsule(0.12, 0.38, 8), toon(white), 0.1, -0.24, 0.14, { rot: [0.72, 0, 0.3], outline: OUT });
  part(armR, box(0.3, 0.42, 0.2), toon(white), 0.22, -0.42, 0.2, { rot: [0.35, 0, 0.28], outline: OUTS });
  part(armR, box(0.3, 0.07, 0.22), toon(red), 0.26, -0.6, 0.25, { rot: [0.35, 0, 0.28], cast: false });
  part(armR, sphere(0.085, 8, 6), toon(p.skin), 0.2, -0.47, 0.34, { cast: false });
  // gohei wand or bell
  const weapon = new THREE.Group(); weapon.position.set(0.22, -0.48, 0.38); armR.add(weapon);
  const useGohei = (seed % 3) !== 0;
  if (useGohei) {
    part(weapon, cyl(0.028, 0.028, 1.2, 6), toon(0xd9b17a), 0, 0.45, 0, { cast: true });
    // paper streamers
    const paperMat = new THREE.MeshToonMaterial({ color: 0xfff9ec, gradientMap: gradientMap(), side: THREE.DoubleSide });
    for (let i = 0; i < 3; i++) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.5), paperMat);
      strip.position.set((i - 1) * 0.09, 0.82 - i * 0.05, 0.04 + i * 0.03); strip.rotation.y = (i - 1) * 0.35; strip.rotation.z = (i - 1) * 0.2; strip.castShadow = true; weapon.add(strip);
    }
    part(weapon, box(0.2, 0.04, 0.04), toon(red), 0, 1.06, 0, { cast: false });
  } else {
    part(weapon, cyl(0.03, 0.03, 0.5, 6), toon(0xd9b17a), 0, 0.2, 0, {});
    part(weapon, sphere(0.2, 12, 10), toon(gold, 0xd9a94c, 0.35), 0, 0.56, 0, { outline: OUTS });
    part(weapon, sphere(0.055, 8, 6), toon(0x3a2116), 0, 0.42, 0.15, { cast: false });
    part(weapon, box(0.18, 0.05, 0.18), toon(red), 0, 0.72, 0, { cast: false });
  }
  weapon.rotation.x = 0.1;
  const head = makeHead(body, p, 1.72);
  hairCap(head, opts.hair ?? p.hair, 0.42, { long: true, sideLocks: true });
  // big ribbon
  for (const s of [-1, 1]) part(head, box(0.26, 0.2, 0.06), toon(accent), s * 0.28, 0.34, -0.12, { rot: [0, 0, s * 0.45], outline: OUTS });
  part(head, sphere(0.09, 8, 6), toon(red), 0, 0.36, -0.06, { outline: OUTS });
  // red hair ornament
  part(head, sphere(0.075, 8, 6), toon(red), 0.32, 0.1, 0.25, { cast: false });
  addEyes(head, { y: 0.0, z: 0.385 });
  part(head, box(0.09, 0.025, 0.02), toon(0xc44a5b), 0, -0.17, 0.383, { cast: false });
  // blush
  for (const s of [-1, 1]) part(head, sphere(0.06, 8, 6), toon(0xff9a9a), s * 0.27, -0.1, 0.32, { scale: [1, 0.55, 0.2], cast: false });
  return { root, body, head, armL, armR, weapon, floaters: [], kind: 'miko', hover: false };
}

// ============ oni ============
function buildOni(p, seed, opts: any = {}) {
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  const small = !!opts.small;
  const skin = 0xef5a31, skinDark = 0xb83a20, vest = 0x24131c, hair = 0xf4eddc, horn = 0xffe8b0, accent = opts.accent ?? 0xffd15c;
  addBaseLimbs(body, { cloth: vest, dark: 0x1b0d12 }, 0.44, 1.12);
  // fur / waist
  part(body, cyl(0.37, 0.52, 0.52, 10), toon(vest), 0, 0.54, 0, { outline: OUT });
  for (const [x, rz] of [[-0.4, 0.4], [-0.2, 0.2], [0, 0], [0.2, -0.2], [0.4, -0.4]]) {
    part(body, cone(0.13, 0.3, 6), toon(shade(vest, 0.08)), x, 0.3, 0.24, { rot: [0, 0, rz], scale: [1, 1, 0.5], cast: false });
  }
  // torso
  part(body, capsule(0.38, 0.46, 10), toon(skin), 0, 1.1, 0, { scale: [1.08, 1, 0.9], outline: OUT });
  part(body, box(0.56, 0.5, 0.07), toon(vest), 0, 1.14, 0.28, { outline: OUTS });
  // abs / chest lines and gold necklace
  part(body, box(0.1, 0.42, 0.05), toon(accent), 0, 1.1, -0.32, { rot: [0, 0, 0.6], cast: false });
  for (let i = 0; i < 3; i++) part(body, sphere(0.055, 8, 6), toon(accent), (i - 1) * 0.16, 1.3 - Math.abs(i - 1) * 0.03, 0.35, { cast: false });
  part(body, torus(0.3, 0.04, 6, 16), toon(accent), 0, 1.3, 0.1, { rot: [1.35, 0, 0], cast: false });
  // shoulders
  for (const s of [-1, 1]) {
    part(body, sphere(0.22, 10, 8), toon(skinDark), s * 0.52, 1.38, 0, { outline: OUTS });
    part(body, cone(0.12, 0.3, 7), toon(horn), s * 0.58, 1.56, 0, { rot: [0, 0, s * -0.5], outline: OUTS });
  }
  const armL = new THREE.Group(); armL.position.set(-0.52, 1.34, 0); body.add(armL);
  part(armL, capsule(0.15, 0.44, 8), toon(skin), -0.04, -0.3, 0.05, { rot: [0.25, 0, -0.3], outline: OUT });
  part(armL, sphere(0.16, 10, 8), toon(skinDark), -0.12, -0.58, 0.14, { outline: OUTS });
  const armR = new THREE.Group(); armR.position.set(0.52, 1.34, 0); body.add(armR);
  part(armR, capsule(0.15, 0.44, 8), toon(skin), 0.04, -0.28, 0.12, { rot: [0.6, 0, 0.25], outline: OUT });
  part(armR, sphere(0.16, 10, 8), toon(skinDark), 0.1, -0.5, 0.32, { outline: OUTS });
  // weapon kanabo
  const weapon = new THREE.Group(); weapon.position.set(0.12, -0.5, 0.36); armR.add(weapon);
  if (!small) {
    part(weapon, cyl(0.11, 0.16, 1.42, 8), toon(0x4a2a2a), 0, 0.55, 0, { outline: OUT });
    part(weapon, cyl(0.045, 0.055, 0.4, 6), toon(0x231318), 0, -0.26, 0, { cast: false });
    for (let i = 0; i < 14; i++) {
      const a = i * 1.8, yy = -0.02 + (i % 5) * 0.22;
      part(weapon, sphere(0.05, 6, 5), toon(accent), Math.cos(a) * 0.15, yy, Math.sin(a) * 0.15, { cast: false });
    }
    part(weapon, cyl(0.18, 0.18, 0.08, 8), toon(accent), 0, 1.28, 0, { cast: false });
    weapon.rotation.x = 0.42;
  } else {
    part(weapon, sphere(0.16, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffa63c }), 0, 0.1, 0, { cast: false });
  }
  const head = makeHead(body, p, 1.78, { r: 0.46 });
  // wild hair
  const hairMat = toon(hair);
  for (const [x, y, z, s, rx, rz] of [[0, 0.42, -0.1, 0.26, 0, 0], [-0.28, 0.34, -0.06, 0.2, 0, 0.5], [0.28, 0.34, -0.06, 0.2, 0, -0.5], [-0.12, 0.5, 0.06, 0.18, -0.4, 0.3], [0.14, 0.48, 0.04, 0.17, -0.35, -0.3], [0, 0.15, -0.35, 0.3, 0, 0], [-0.34, 0.08, -0.22, 0.2, 0, 0.6], [0.34, 0.08, -0.22, 0.2, 0, -0.6]]) {
    part(head, cone(s, s * 2.1, 7), hairMat, x, y, z, { rot: [rx || -0.2, 0, rz || 0], cast: true });
  }
  part(head, sphere(0.43, 14, 10), hairMat, 0, 0.1, -0.14, { scale: [1, 0.9, 0.8], outline: OUT });
  // horns
  for (const s of [-1, 1]) {
    part(head, cone(0.12, 0.44, 8), toon(horn), s * 0.27, 0.46, 0.08, { rot: [0.15, 0, s * -0.36], outline: OUTS });
    part(head, cone(0.055, 0.22, 6), toon(horn), s * 0.31, 0.68, 0.08, { rot: [0.1, 0, s * -0.72], cast: false });
  }
  addEyes(head, { y: 0.0, z: 0.42, x: 0.165, size: 0.07, glow: 0xffe17a, angry: true });
  // eyebrows
  for (const s of [-1, 1]) part(head, box(0.22, 0.045, 0.04), toon(0x2a1215), s * 0.17, 0.16, 0.4, { rot: [0, 0, s * 0.36], cast: false });
  // mouth + fangs
  part(head, box(0.26, 0.06, 0.03), toon(0x2a0c10), 0, -0.18, 0.4, { cast: false });
  for (const s of [-1, 1]) part(head, cone(0.045, 0.13, 5), toon(0xfff6e0), s * 0.12, -0.13, 0.42, { rot: [0, 0, 0], cast: false });
  return { root, body, head, armL, armR, weapon, floaters: [], kind: 'oni', hover: false, small };
}

// ============ onmyoji ============
function buildOnmyoji(p, seed, opts: any = {}) {
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  const robe = 0x4c45b8, robeLight = 0x79d9ee, dark = 0x181a3a, accent = p.accent ?? 0x7ce8ff, gold = p.gold;
  addBaseLimbs(body, { cloth: dark, dark: 0x101228 });
  // long robe skirt
  part(body, cyl(0.34, 0.64, 0.92, 12), toon(robe), 0, 0.6, 0, { outline: OUT });
  // robe hem & panel
  part(body, cyl(0.65, 0.66, 0.12, 12), toon(dark), 0, 0.2, 0, { outline: OUTS });
  part(body, box(0.24, 0.8, 0.04), toon(robeLight), 0, 0.62, 0.5, { rot: [-0.12, 0, 0], outline: OUTS });
  for (const yy of [0.4, 0.58, 0.76, 0.94]) part(body, sphere(0.045, 6, 5), toon(gold), 0, yy, 0.54 - (yy - 0.4) * 0.14, { cast: false });
  // torso
  part(body, capsule(0.31, 0.4, 10), toon(robe), 0, 1.1, 0, { scale: [1.02, 1, 0.82], outline: OUT });
  // crossed collar
  for (const s of [-1, 1]) part(body, box(0.065, 0.42, 0.04), toon(robeLight), s * 0.09, 1.22, 0.26, { rot: [0.1, 0, s * 0.48], cast: false });
  part(body, cyl(0.34, 0.35, 0.15, 12), toon(dark), 0, 0.84, 0, { scale: [1, 1, 0.85], outline: OUTS });
  part(body, box(0.16, 0.12, 0.05), toon(gold), 0, 0.84, 0.29, { cast: false });
  // arms & sleeves
  const armL = new THREE.Group(); armL.position.set(-0.36, 1.28, 0); body.add(armL);
  part(armL, capsule(0.11, 0.4, 8), toon(robe), -0.1, -0.25, 0.08, { rot: [0.38, 0, -0.3], outline: OUT });
  part(armL, box(0.34, 0.52, 0.22), toon(robe), -0.2, -0.45, 0.14, { rot: [0.25, 0, -0.22], outline: OUTS });
  part(armL, box(0.34, 0.08, 0.24), toon(robeLight), -0.25, -0.68, 0.2, { rot: [0.25, 0, -0.22], cast: false });
  part(armL, sphere(0.08, 8, 6), toon(p.skin), -0.18, -0.55, 0.2, { cast: false });
  // talisman in left hand
  const talLeft = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.36), new THREE.MeshBasicMaterial({ map: paperTexture('符', '#b91d2c'), side: THREE.DoubleSide }));
  talLeft.position.set(-0.22, -0.7, 0.32); talLeft.rotation.set(-0.2, -0.3, 0.15); armL.add(talLeft);
  const armR = new THREE.Group(); armR.position.set(0.36, 1.28, 0); body.add(armR);
  part(armR, capsule(0.11, 0.38, 8), toon(robe), 0.1, -0.22, 0.16, { rot: [0.7, 0, 0.3], outline: OUT });
  part(armR, box(0.34, 0.5, 0.22), toon(robe), 0.22, -0.36, 0.26, { rot: [0.42, 0, 0.22], outline: OUTS });
  part(armR, box(0.34, 0.08, 0.24), toon(robeLight), 0.27, -0.52, 0.36, { rot: [0.42, 0, 0.22], cast: false });
  part(armR, sphere(0.08, 8, 6), toon(p.skin), 0.2, -0.43, 0.4, { cast: false });
  // fan
  const weapon = new THREE.Group(); weapon.position.set(0.24, -0.42, 0.44); armR.add(weapon);
  const fanColors = [0xfff3dc, accent, 0xfff3dc, gold, 0xfff3dc, accent, 0xfff3dc];
  for (let i = 0; i < 7; i++) {
    const wedge = new THREE.Mesh(new THREE.CircleGeometry(0.42, 6, i * (Math.PI / 14), Math.PI / 14), new THREE.MeshToonMaterial({ color: fanColors[i], gradientMap: gradientMap(), side: THREE.DoubleSide }));
    wedge.rotation.z = 0; wedge.position.set(0, 0, i * 0.002); wedge.castShadow = true; weapon.add(wedge);
  }
  part(weapon, sphere(0.055, 8, 6), toon(gold), 0, 0, 0.02, { cast: false });
  const fanRim = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.46, 16, 1, 0, Math.PI), toon(gold)); fanRim.position.z = 0.02; weapon.add(fanRim);
  weapon.rotation.x = 0.25; weapon.rotation.y = -0.25;
  // floating talismans
  const floaters = [];
  for (let i = 0; i < 2; i++) {
    const t = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.32), new THREE.MeshBasicMaterial({ map: paperTexture(i ? '雷' : '星', '#7a3bd6'), side: THREE.DoubleSide }));
    t.position.set(0.86 + i * 0.12, 1.45 + i * 0.28, 0.1 - i * 0.3); t.rotation.set(0.2, 0.4, 0.2 - i * 0.5); t.castShadow = true; root.add(t); floaters.push({ mesh: t, phase: i * 2.1, base: t.position.clone(), radius: 0.1 });
  }
  const head = makeHead(body, p, 1.72);
  hairCap(head, 0x191726, 0.42, { long: true, sideLocks: true });
  // eboshi hat
  const hat = new THREE.Group(); hat.position.set(0, 0.34, -0.06); hat.rotation.x = -0.2; hat.rotation.z = -0.06; head.add(hat);
  part(hat, cyl(0.28, 0.3, 0.34, 10), toon(0x18172a), 0, 0.12, 0, { outline: OUT });
  part(hat, box(0.42, 0.42, 0.3), toon(0x18172a), 0, 0.5, -0.06, { rot: [0.16, 0, 0], outline: OUT });
  part(hat, box(0.46, 0.07, 0.34), toon(gold), 0, 0.3, -0.02, { rot: [0.16, 0, 0], cast: false });
  addEyes(head, { y: 0.0, z: 0.385, size: 0.07 });
  // face markings
  for (const s of [-1, 1]) part(head, box(0.16, 0.03, 0.03), toon(0xc94a6a), s * 0.2, 0.1, 0.39, { rot: [0, 0, s * 0.3], cast: false });
  part(head, box(0.09, 0.025, 0.02), toon(0xa84257), 0, -0.17, 0.385, { cast: false });
  return { root, body, head, armL, armR, weapon, floaters, kind: 'onmyoji', hover: false };
}

// ============ shinobi ============
function buildShinobi(p, seed, opts: any = {}) {
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  const suit = 0x162436, suitLight = 0x27425a, accent = p.accent ?? 0x3ad6b3, accent2 = p.accent2 ?? 0xb68cff, metal = 0xcdd8e2;
  addBaseLimbs(body, { cloth: suit, dark: 0x0b111a });
  // wrap legs
  for (const s of [-1, 1]) part(body, box(0.25, 0.08, 0.3), toon(suitLight), s * 0.17, 0.32, 0.1, { cast: false });
  part(body, capsule(0.28, 0.4, 10), toon(suit), 0, 1.06, 0, { scale: [1.03, 1, 0.85], outline: OUT });
  // chest straps
  part(body, box(0.08, 0.64, 0.04), toon(accent), 0, 1.08, 0.26, { rot: [0, 0, 0.55], cast: false });
  part(body, box(0.08, 0.64, 0.04), toon(accent), 0, 1.08, 0.26, { rot: [0, 0, -0.55], cast: false });
  part(body, cyl(0.3, 0.31, 0.13, 12), toon(0x2b1f2f), 0, 0.83, 0, { scale: [1, 1, 0.86], outline: OUTS });
  // belt pouches and shuriken
  part(body, box(0.18, 0.2, 0.16), toon(0x3a2a34), 0.3, 0.8, 0.1, { outline: OUTS });
  for (let i = 0; i < 3; i++) part(body, sphere(0.05, 6, 5), toon(metal), 0.38 + (i % 2) * 0.08, 0.93 + i * 0.1, 0.06, { cast: false });
  // scarf
  const scarf = new THREE.Group(); scarf.position.set(0, 1.36, 0); body.add(scarf);
  part(scarf, torus(0.3, 0.075, 6, 14), toon(accent), 0, 0.02, 0, { rot: [1.3, 0, 0], cast: false });
  part(scarf, box(0.16, 0.58, 0.06), toon(accent), -0.24, -0.18, -0.36, { rot: [0.4, 0.2, 0.35], outline: OUTS });
  part(scarf, box(0.12, 0.44, 0.05), toon(accent2), -0.36, -0.26, -0.32, { rot: [0.2, 0.4, 0.6], cast: false });
  // arms
  const armL = new THREE.Group(); armL.position.set(-0.39, 1.27, 0); body.add(armL);
  part(armL, capsule(0.1, 0.42, 8), toon(suit), -0.04, -0.28, 0.06, { rot: [0.4, 0, -0.2], outline: OUT });
  part(armL, box(0.18, 0.14, 0.18), toon(suitLight), -0.07, -0.55, 0.2, { outline: OUTS });
  part(armL, box(0.2, 0.06, 0.2), toon(accent), -0.07, -0.62, 0.2, { cast: false });
  const armR = new THREE.Group(); armR.position.set(0.39, 1.27, 0); body.add(armR);
  part(armR, capsule(0.1, 0.4, 8), toon(suit), 0.05, -0.25, 0.14, { rot: [0.75, 0, 0.22], outline: OUT });
  part(armR, box(0.18, 0.14, 0.18), toon(suitLight), 0.08, -0.43, 0.36, { outline: OUTS });
  part(armR, box(0.2, 0.06, 0.2), toon(accent), 0.08, -0.5, 0.36, { cast: false });
  // kunai
  const weapon = new THREE.Group(); weapon.position.set(0.1, -0.44, 0.42); armR.add(weapon);
  const blade = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.44, 4), new THREE.MeshToonMaterial({ color: 0xeaf4fc, gradientMap: gradientMap(), emissive: 0x5b7d95, emissiveIntensity: 0.25 }));
  blade.position.y = 0.36; blade.castShadow = true; weapon.add(blade);
  part(weapon, box(0.07, 0.26, 0.07), toon(0x1a1118), 0, 0.04, 0, { cast: false });
  part(weapon, torus(0.07, 0.025, 5, 10), toon(metal), 0, -0.13, 0, { rot: [Math.PI / 2, 0, 0], cast: false });
  weapon.rotation.x = 0.25;
  // head
  const head = makeHead(body, p, 1.7);
  // hood/hair
  part(head, sphere(0.455, 16, 12), toon(0x141a26), 0, 0.07, -0.05, { scale: [1.02, 0.96, 1.0], outline: OUT });
  // headband
  part(head, cyl(0.445, 0.445, 0.1, 16, true), toon(accent), 0, 0.2, 0, { scale: [1, 1, 0.96], cast: false });
  part(head, box(0.24, 0.15, 0.05), toon(metal), 0, 0.2, 0.39, { cast: false });
  part(head, box(0.12, 0.05, 0.055), toon(0x27313a), 0, 0.2, 0.41, { cast: false });
  // face mask
  part(head, sphere(0.4, 14, 10), toon(suit), 0, -0.16, 0.04, { scale: [1, 0.6, 0.95], outline: OUTS });
  // eyes area skin
  part(head, box(0.58, 0.2, 0.1), toon(p.skin), 0, 0.03, 0.34, { cast: false });
  addEyes(head, { y: 0.03, z: 0.4, x: 0.16, size: 0.07, angry: true });
  // bangs
  for (const [x, rz] of [[-0.22, 0.3], [-0.05, 0.05], [0.16, -0.25]]) part(head, cone(0.1, 0.24, 6), toon(0x141a26), x, 0.26, 0.38, { rot: [0.3, 0, rz], scale: [1, 1, 0.5], cast: false });
  return { root, body, head, armL, armR, weapon, floaters: [], kind: 'shinobi', hover: false };
}

// ============ fox / kitsune ============
function buildFox(p, seed, opts: any = {}) {
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  const white = 0xfff7ec, robe = opts.robe ?? 0xf5a8c0, red = 0xc2374d, gold = p.gold, accent = opts.accent ?? 0xffcf7a, hair = 0xf6efe2;
  const small = !!opts.small;
  if (small) {
    // floating little fox spirit
    body.position.y = 0.95;
    part(body, sphere(0.3, 14, 10), toon(white), 0, 0, 0, { scale: [1.1, 0.85, 1.35], outline: OUT });
    part(body, sphere(0.25, 14, 10), toon(white), 0, 0.22, 0.34, { scale: [1, 0.95, 0.95], outline: OUT });
    part(body, cone(0.09, 0.24, 6), toon(white), -0.15, 0.48, 0.3, { rot: [0, 0, 0.25], outline: OUTS });
    part(body, cone(0.09, 0.24, 6), toon(white), 0.15, 0.48, 0.3, { rot: [0, 0, -0.25], outline: OUTS });
    part(body, cone(0.055, 0.16, 6), toon(0xffb3c4), -0.15, 0.47, 0.34, { rot: [0, 0, 0.25], cast: false });
    part(body, cone(0.055, 0.16, 6), toon(0xffb3c4), 0.15, 0.47, 0.34, { rot: [0, 0, -0.25], cast: false });
    for (const s of [-1, 1]) part(body, sphere(0.035, 6, 5), toon(0x1f121a), s * 0.09, 0.24, 0.57, { scale: [1, 1.2, 0.5], cast: false });
    part(body, sphere(0.03, 6, 5), toon(0x1f121a), 0, 0.17, 0.6, { cast: false });
    // tails
    for (let i = 0; i < 3; i++) {
      const t = new THREE.Group(); t.position.set((i - 1) * 0.16, 0.0, -0.32); body.add(t);
      part(t, cone(0.13, 0.55, 8), toon(white), (i - 1) * 0.06, 0.1, -0.24, { rot: [-1.1, 0, (i - 1) * -0.4], outline: OUTS });
      part(t, cone(0.1, 0.62, 8), toon(opts.tailTip ?? 0xff9fb8), (i - 1) * 0.06, 0.16, -0.32, { rot: [-1.1, 0, (i - 1) * -0.4], scale: [0.62, 0.55, 0.62], cast: false });
    }
    // glowing orb
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), new THREE.MeshBasicMaterial({ color: opts.orb ?? 0xffb45e }));
    orb.position.set(0.34, 0.42, 0.36); body.add(orb);
    return { root, body, head: body, armL: null, armR: null, weapon: null, floaters: [{ mesh: orb, phase: 0.7, base: orb.position.clone(), radius: 0.08 }], kind: 'fox', hover: true, small: true };
  }
  addBaseLimbs(body, { cloth: red, dark: 0x261422 });
  part(body, cyl(0.32, 0.5, 0.6, 12), toon(red), 0, 0.52, 0, { outline: OUT });
  for (const x of [-0.28, -0.09, 0.09, 0.28]) part(body, box(0.04, 0.52, 0.03), toon(shade(red, -0.05)), x, 0.5, 0.35 + (Math.abs(x) < 0.2 ? 0.07 : 0), { cast: false });
  part(body, capsule(0.3, 0.38, 10), toon(white), 0, 1.07, 0, { scale: [1.02, 1, 0.82], outline: OUT });
  part(body, box(0.72, 0.12, 0.5), toon(robe), 0, 1.2, 0.02, { scale: [1, 1, 0.85], outline: OUTS });
  part(body, cyl(0.35, 0.35, 0.16, 12), toon(gold), 0, 0.83, 0, { scale: [1, 1, 0.85], outline: OUTS });
  // obi bow
  for (const s of [-1, 1]) part(body, box(0.34, 0.26, 0.09), toon(robe), s * 0.27, 0.92, -0.38, { rot: [0, s * -0.3, s * 0.22], outline: OUTS });
  // arms with huge sleeves
  const armL = new THREE.Group(); armL.position.set(-0.36, 1.26, 0); body.add(armL);
  part(armL, capsule(0.11, 0.4, 8), toon(white), -0.1, -0.26, 0.05, { rot: [0.32, 0, -0.3], outline: OUT });
  part(armL, box(0.32, 0.5, 0.2), toon(white), -0.22, -0.48, 0.08, { rot: [0.2, 0, -0.28], outline: OUTS });
  part(armL, box(0.32, 0.09, 0.22), toon(robe), -0.26, -0.71, 0.14, { rot: [0.2, 0, -0.28], cast: false });
  part(armL, sphere(0.08, 8, 6), toon(p.skin), -0.18, -0.58, 0.16, { cast: false });
  const armR = new THREE.Group(); armR.position.set(0.36, 1.26, 0); body.add(armR);
  part(armR, capsule(0.11, 0.38, 8), toon(white), 0.1, -0.24, 0.14, { rot: [0.7, 0, 0.3], outline: OUT });
  part(armR, box(0.32, 0.48, 0.2), toon(white), 0.22, -0.4, 0.22, { rot: [0.4, 0, 0.28], outline: OUTS });
  part(armR, box(0.32, 0.09, 0.22), toon(robe), 0.27, -0.6, 0.3, { rot: [0.4, 0, 0.28], cast: false });
  part(armR, sphere(0.08, 8, 6), toon(p.skin), 0.2, -0.46, 0.36, { cast: false });
  // fan / fox-fire orb
  const weapon = new THREE.Group(); weapon.position.set(0.24, -0.44, 0.42); armR.add(weapon);
  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffb45e }));
  orb.position.y = 0.16; weapon.add(orb);
  part(weapon, torus(0.24, 0.03, 5, 16, Math.PI * 1.4), new THREE.MeshBasicMaterial({ color: accent }), 0, 0.16, 0, { rot: [Math.PI / 2.6, 0.2, 0], cast: false });
  // tails behind
  const tails = [];
  for (let i = 0; i < 3; i++) {
    const t = new THREE.Group(); t.position.set((i - 1) * 0.22, 0.62, -0.38); body.add(t);
    for (let j = 0; j < 3; j++) part(t, sphere(0.19 - j * 0.025, 10, 8), toon(white), (i - 1) * 0.05 * j, 0.12 + j * 0.26, -0.16 - j * 0.14, { scale: [1, 1.12, 1], outline: j === 0 ? OUTS : 0 });
    part(t, sphere(0.15, 8, 6), toon(opts.tailTip ?? 0xff9fb8), (i - 1) * 0.15, 0.78, -0.58, { scale: [1, 1.1, 1], cast: false });
    tails.push(t);
  }
  // head with fox ears
  const head = makeHead(body, p, 1.72);
  hairCap(head, hair, 0.42, { long: true, sideLocks: true });
  for (const s of [-1, 1]) {
    part(head, cone(0.17, 0.5, 7), toon(hair), s * 0.28, 0.52, 0.02, { rot: [0.05, 0, s * -0.28], outline: OUT });
    part(head, cone(0.1, 0.34, 6), toon(0xffb3c4), s * 0.28, 0.5, 0.1, { rot: [0.05, 0, s * -0.28], scale: [0.7, 0.82, 0.7], cast: false });
  }
  // fox mask on side
  const mask = new THREE.Group(); mask.position.set(0.4, 0.18, -0.1); mask.rotation.set(0, -0.9, -0.25); head.add(mask);
  part(mask, box(0.26, 0.32, 0.05), toon(white), 0, 0, 0, { outline: OUTS });
  addEyes(head, { y: 0.0, z: 0.385 });
  part(head, box(0.09, 0.025, 0.02), toon(0xc44a5b), 0, -0.17, 0.384, { cast: false });
  for (const s of [-1, 1]) part(head, sphere(0.06, 8, 6), toon(0xff9a9a), s * 0.27, -0.1, 0.32, { scale: [1, 0.55, 0.2], cast: false });
  return { root, body, head, armL, armR, weapon, tails, floaters: [{ mesh: orb, phase: 0.3, base: orb.position.clone(), radius: 0.03 }], kind: 'fox', hover: false };
}

// ============ paper shikigami ============
function buildPaper(p, seed, opts: any = {}) {
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  body.position.y = 1.15;
  const glyph = opts.glyph || (opts.crane ? '鹤' : ['式', '灵', '符', '纸'][seed % 4]);
  const accent = opts.accent || '#b91d2c';
  const tex = paperTexture(glyph, accent);
  const paperMat = new THREE.MeshToonMaterial({ map: tex, color: 0xffffff, gradientMap: gradientMap(), side: THREE.DoubleSide });
  const sheet = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.92, 0.035), paperMat);
  sheet.castShadow = true; body.add(sheet);
  // second face on back too (box maps to all faces awkward but okay); add a plane on front/back
  const sheet2 = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.92), paperMat); sheet2.position.z = 0.024; body.add(sheet2);
  const sheet3 = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.92), paperMat); sheet3.position.z = -0.024; sheet3.rotation.y = Math.PI; body.add(sheet3);
  // paper arms
  const armL = new THREE.Group(); armL.position.set(-0.3, 0.12, 0); body.add(armL);
  const armR = new THREE.Group(); armR.position.set(0.3, 0.12, 0); body.add(armR);
  for (const [arm, s] of [[armL, -1], [armR, 1]]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.14), new THREE.MeshToonMaterial({ color: 0xfff5e2, gradientMap: gradientMap(), side: THREE.DoubleSide }));
    m.position.set(s * 0.17, 0, 0); m.rotation.set(0, 0, s * 0.3); m.castShadow = true; arm.add(m);
  }
  // little floating crown/seal
  part(body, sphere(0.09, 8, 6), toon(0xffd15c), 0, 0.54, 0, { outline: OUTS });
  const floaters = [];
  if (opts.crane) {
    for (const s of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 4), new THREE.MeshToonMaterial({ color: 0xfff5e2, gradientMap: gradientMap(), side: THREE.DoubleSide }));
      wing.position.set(s * 0.42, 0.1, -0.06); wing.rotation.set(0, 0, s * -1.05); wing.scale.z = 0.25; wing.castShadow = true; body.add(wing);
    }
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.36, 4), toon(0xfff5e2)); tail.position.set(0, -0.6, 0); tail.scale.z = 0.3; body.add(tail);
  }
  // orbiting motes
  for (let i = 0; i < 2; i++) {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), new THREE.MeshBasicMaterial({ color: opts.glow ?? 0x7ce8ff }));
    orb.position.set(0.45 * Math.cos(i * 2.1), 0.2 + i * 0.2, 0.3 * Math.sin(i * 2.1)); root.add(orb); floaters.push({ mesh: orb, phase: i * 2.5, base: new THREE.Vector3(0.4, 1.25 + i * 0.2, 0.2), radius: 0.2 });
  }
  return { root, body, head: body, armL, armR, weapon: null, floaters, kind: 'paper', hover: true };
}

// ============ guardian (komainu / sacred beast) ============
function buildGuardian(p, seed, opts: any = {}) {
  const stone = opts.stone ?? false;
  const base = stone ? 0xdcd6cc : 0xfff5e8, accent = stone ? 0xb4aca0 : (opts.accent ?? 0xffcf7a), red = stone ? 0xa63a4a : 0xc2374d;
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  // haunches
  part(body, sphere(0.38, 12, 10), toon(base), 0, 0.46, -0.15, { scale: [1, 0.95, 1.15], outline: OUT });
  part(body, sphere(0.28, 12, 10), toon(base), 0, 0.84, 0.12, { scale: [0.95, 1.15, 0.95], outline: OUT });
  // chest & front legs
  part(body, capsule(0.16, 0.4, 8), toon(base), -0.17, 0.34, 0.3, { rot: [0.06, 0, 0], outline: OUTS });
  part(body, capsule(0.16, 0.4, 8), toon(base), 0.17, 0.34, 0.3, { rot: [0.06, 0, 0], outline: OUTS });
  part(body, box(0.5, 0.16, 0.5), toon(stone ? 0x9f978d : 0x7a3a48), 0, 0.08, 0.05, { outline: OUTS });
  // collar
  part(body, torus(0.28, 0.055, 6, 14), toon(accent), 0, 0.98, 0.12, { rot: [1.15, 0, 0], outline: OUTS });
  part(body, sphere(0.08, 8, 6), toon(red), 0, 0.76, 0.34, { outline: OUTS });
  // head
  const head = new THREE.Group(); head.position.set(0, 1.2, 0.22); body.add(head);
  part(head, sphere(0.31, 14, 10), toon(base), 0, 0, 0, { outline: OUT });
  part(head, sphere(0.16, 10, 8), toon(base), 0, -0.08, 0.26, { scale: [1, 0.8, 1], outline: OUTS });
  part(head, sphere(0.055, 8, 6), toon(0x22141a), 0, -0.04, 0.42, { scale: [1.4, 0.8, 0.8], cast: false });
  for (const s of [-1, 1]) {
    part(head, cone(0.13, 0.4, 7), toon(base), s * 0.22, 0.3, 0, { rot: [0, 0, s * -0.25], outline: OUT });
    part(head, cone(0.075, 0.26, 6), toon(stone ? 0x8f8880 : 0xffb3c4), s * 0.22, 0.3, 0.05, { rot: [0, 0, s * -0.25], scale: [0.72, 0.8, 0.72], cast: false });
    part(head, sphere(0.055, 8, 6), toon(0x1f121a), s * 0.13, 0.05, 0.265, { scale: [1, 1.2, 0.5], cast: false });
    part(head, sphere(0.035, 6, 5), toon(0xffffff), s * 0.13 + 0.02, 0.08, 0.3, { scale: [0.7, 0.9, 0.4], cast: false });
    // red markings
    part(head, box(0.035, 0.16, 0.02), toon(red), s * 0.23, -0.12, 0.23, { rot: [0, 0, s * 0.2], cast: false });
  }
  // tails
  for (let i = 0; i < 3; i++) {
    const t = new THREE.Group(); t.position.set((i - 1) * 0.2, 0.55, -0.45); body.add(t);
    for (let j = 0; j < 2; j++) part(t, sphere(0.18 - j * 0.03, 10, 8), toon(base), (i - 1) * 0.06 * j, 0.16 + j * 0.25, -0.12 - j * 0.1, { scale: [1, 1.15, 1], outline: j === 0 ? OUTS : 0 });
    part(t, sphere(0.12, 8, 6), toon(stone ? 0x9c948a : 0xff9fb8), (i - 1) * 0.12, 0.72, -0.37, { cast: false });
  }
  return { root, body, head, armL: null, armR: null, weapon: null, floaters: [], kind: 'guardian', hover: false };
}

// ============ public builder ============
export function buildCharacter(kind, heroId, seed = 1, opts: any = {}) {
  const p = palFor(heroId || 'neutral');
  const pal = { ...p, ...(opts.palette || {}) };
  let built;
  switch (kind) {
    case 'samurai': built = buildSamurai(pal, seed, opts); break;
    case 'miko': built = buildMiko(pal, seed, opts); break;
    case 'oni': built = buildOni(pal, seed, opts); break;
    case 'onmyoji': built = buildOnmyoji(pal, seed, opts); break;
    case 'shinobi': built = buildShinobi(pal, seed, opts); break;
    case 'fox': built = buildFox(pal, seed, opts); break;
    case 'paper': built = buildPaper(pal, seed, opts); break;
    case 'guardian': built = buildGuardian(pal, seed, opts); break;
    default: built = buildSamurai(pal, seed, opts);
  }
  built.root.userData = { ...built.root.userData, built };
  // ground shadow blob
  return built.root;
}

// model kind resolver shared with Stage3D
export function resolveModelKind(card, unit) {
  const id = card.id;
  const tokenKinds = {
    tok_fox_spirit: ['fox', { small: true }], tok_fox_guardian: ['fox', {}], tok_paper_crane: ['paper', { crane: true }], tok_paper_doll: ['paper', {}],
    tok_shikigami: ['paper', { glyph: '式' }], tok_ogre_shikigami: ['oni', { small: true }], tok_star_spirit: ['paper', { glyph: '星', accent: '#7a3bd6', glow: 0x7ce8ff }],
    tok_thunder_spirit: ['paper', { glyph: '雷', accent: '#1d6fb8', glow: 0x7ce8ff }], tok_imp: ['oni', { small: true }], tok_sword_guard: ['samurai', {}],
    tok_ashigaru: ['samurai', {}], tok_shadow_clone: ['shinobi', {}], tok_komainu: ['guardian', { stone: true }], tok_bamboo: ['paper', { glyph: '竹', accent: '#2f7a53', glow: 0x9be6a8 }],
    tok_merchant_guard: ['samurai', {}], tok_sacred_beast: ['guardian', {}],
  };
  if (tokenKinds[id]) return tokenKinds[id];
  const tribe = card.tribe || '无';
  if (card.hero === 'blade') return ['samurai', { heavy: card.archetype === 'forge' }];
  if (card.hero === 'shrine') return card.archetype === 'fox' || tribe === '妖狐' ? ['fox', {}] : ['miko', {}];
  if (card.hero === 'oni') return ['oni', {}];
  if (card.hero === 'onmyo') {
    if (card.archetype === 'shikigami' || (tribe === '式神' && (card.seed % 3 === 0))) return ['paper', {}];
    return ['onmyoji', {}];
  }
  if (card.hero === 'shinobi') return ['shinobi', {}];
  // neutral / special
  if (tribe === '妖狐' || tribe === '神灵') return ['fox', {}];
  if (tribe === '式神') return ['onmyoji', {}];
  if (tribe === '鬼') return ['oni', {}];
  if (tribe === '妖怪' || tribe === '精怪') return ['paper', {}];
  if (tribe === '忍者') return ['shinobi', {}];
  if (tribe === '旅人' || tribe === '机关') return ['onmyoji', {}];
  return ['samurai', {}];
}
