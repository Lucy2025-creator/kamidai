// @ts-nocheck
// Rigged CC0 character models (KayKit Adventurer Pack) adapted to KAMIDAI's cel-shaded Japanese world.
// Source: https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0 (CC0 1.0, Kay Lousberg).
// We remap their palettes (scripts/make-kaykit-palettes.py), hide western props, add Japanese accessories,
// convert materials to toon shading and drive the 76 built-in skeleton animations through AnimationMixer.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';
import { gradientMap, paperTexture, toon, outlineMat, HERO_TOKENS } from './characters';

const BASE = import.meta.env.BASE_URL || '/';
const KIND_TO_MODEL = { samurai: 'Knight', miko: 'Rogue', oni: 'Barbarian', onmyoji: 'Mage', shinobi: 'Rogue_Hooded' };
const MODEL_KEYS = ['Knight', 'Rogue', 'Rogue_Hooded', 'Mage', 'Barbarian'];
const HIDE_BASE = {
  Knight: ['1H_Sword_Offhand', 'Badge_Shield', 'Rectangle_Shield', 'Round_Shield', 'Spike_Shield'],
  Rogue: ['Knife_Offhand', '1H_Crossbow', '2H_Crossbow', 'Knife', 'Throwable', 'Rogue_Cape'],
  Rogue_Hooded: ['Knife_Offhand', '1H_Crossbow', '2H_Crossbow', 'Throwable', 'Rogue_Cape'],
  Mage: ['Mage_Hat', 'Spellbook', 'Spellbook_open', '1H_Wand'],
  Barbarian: ['Barbarian_Hat', '1H_Axe_Offhand', 'Barbarian_Round_Shield', '1H_Axe', 'Mug'],
};
const assets = new Map();
let preloadPromise = null;

export function kayKitAvailable() { return assets.size > 0; }

export function preloadKayKitModels() {
  if (preloadPromise) return preloadPromise;
  preloadPromise = (async () => {
    const loader = new GLTFLoader();
    const texLoader = new THREE.TextureLoader();
    await Promise.all(MODEL_KEYS.map(async (key) => {
      try {
        const [gltf, texA, texB] = await Promise.all([
          loader.loadAsync(`${BASE}models/kaykit/${key}.glb`),
          texLoader.loadAsync(`${BASE}models/kaykit/palette/${key}_a.png`),
          texLoader.loadAsync(`${BASE}models/kaykit/palette/${key}_b.png`),
        ]);
        for (const t of [texA, texB]) {
          t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
          t.anisotropy = 4; t.needsUpdate = true;
        }
        const clips = new Map(); for (const a of gltf.animations) clips.set(a.name, a);
        assets.set(key, { scene: gltf.scene, clips, textures: { a: texA, b: texB } });
      } catch (err) {
        console.warn('[kaykit] failed to load', key, err?.message || err);
      }
    }));
    return assets.size;
  })();
  return preloadPromise;
}

const matCache = new Map();
const gmap = gradientMap();
const skinnedOutlineMat = new THREE.MeshBasicMaterial({ color: 0x140c1e, side: THREE.BackSide });
skinnedOutlineMat.onBeforeCompile = (shader) => {
  shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed += objectNormal * 0.02;');
};
function figureMaterial(key, variant) {
  const id = key + '|' + variant;
  if (matCache.has(id)) return matCache.get(id);
  const asset = assets.get(key);
  const mat = new THREE.MeshToonMaterial({ map: asset.textures[variant] || asset.textures.a, gradientMap: gmap, color: 0xffffff });
  matCache.set(id, mat);
  return mat;
}

// ---------- accessory helpers ----------
function acc(geo, color, outline = 0.055) {
  const g = new THREE.Group();
  const m = new THREE.Mesh(geo, toon(color)); m.castShadow = true; g.add(m);
  if (outline) { const o = new THREE.Mesh(geo, outlineMat()); o.scale.setScalar(1 + outline); o.castShadow = false; g.add(o); }
  return g;
}
function attachBone(rig, root, boneName, holder, pos, scale = 1, euler = null) {
  const bone = rig.getObjectByName(boneName); if (!bone) return false;
  holder.position.set(pos[0], pos[1], pos[2]);
  if (euler) holder.rotation.set(euler[0], euler[1], euler[2]);
  holder.scale.setScalar(scale);
  root.add(holder); root.updateMatrixWorld(true);
  bone.attach(holder);
  return true;
}
function boneWorld(rig, boneName) {
  const b = rig.getObjectByName(boneName); const v = new THREE.Vector3();
  if (!b) return v; rig.updateMatrixWorld(true); b.getWorldPosition(v); return v;
}
function addMikoAccessories(rig, root, seed, opts) {
  if (opts.isToken) return;
  const head = boneWorld(rig, 'head');
  // white fox ears
  const ears = new THREE.Group();
  for (const sx of [-1, 1]) {
    const ear = new THREE.Group();
    const outer = acc(new THREE.ConeGeometry(0.155, 0.42, 4), 0xfff4ec, 0.06); outer.position.set(sx * 0.21, 0.21, 0); outer.rotation.z = -sx * 0.24; ear.add(outer);
    const inner = acc(new THREE.ConeGeometry(0.085, 0.28, 4), 0xff9db8, 0); inner.position.set(sx * 0.215, 0.21, 0.055); inner.rotation.z = -sx * 0.24; ear.add(inner);
    ears.add(ear);
  }
  attachBone(rig, root, 'head', ears, [head.x, head.y + 0.68, head.z + 0.01], 1.05);
  // three fox tails fanning from the hips
  const hip = boneWorld(rig, 'hips');
  const tails = new THREE.Group();
  const dirs = [-1, 0, 1];
  dirs.forEach((a, i) => {
    const t = new THREE.Group();
    const len = i === 1 ? 0.86 : 0.82;
    const outer = acc(new THREE.ConeGeometry(0.18, len, 8), 0xfff4ec, 0.055); outer.position.y = len / 2; t.add(outer);
    const tip = acc(new THREE.ConeGeometry(0.095, 0.32, 8), 0xff9db8, 0); tip.position.y = len - 0.01; t.add(tip);
    if (i === 1) t.rotation.set(-0.95, 0, 0);
    else t.rotation.set(-0.3, 0, a * 1.42);
    t.position.set(a * 0.14, 0, i === 1 ? -0.02 : 0);
    tails.add(t);
  });
  attachBone(rig, root, 'hips', tails, [hip.x, hip.y + 0.56, hip.z - 0.16], 1.15);
  // little red ribbon knot on the chest
  const chest = boneWorld(rig, 'chest');
  const bow = new THREE.Group();
  const knot = acc(new THREE.BoxGeometry(0.12, 0.12, 0.05), 0xc82b45, 0.05); bow.add(knot);
  for (const sx of [-1, 1]) { const wing = acc(new THREE.ConeGeometry(0.075, 0.2, 4), 0xe34d66, 0.05); wing.position.set(sx * 0.15, 0.0, 0); wing.rotation.z = sx * Math.PI / 2; bow.add(wing); }
  attachBone(rig, root, 'chest', bow, [chest.x, chest.y + 0.17, chest.z + 0.30], 1);
}
function addOniAccessories(rig, root, seed, opts) {
  if (opts.isToken) return;
  const head = boneWorld(rig, 'head');
  // curved ivory horns
  const horns = new THREE.Group();
  for (const sx of [-1, 1]) {
    const h = new THREE.Group();
    const main = acc(new THREE.ConeGeometry(0.12, 0.54, 6), 0xf1ddbb, 0.06); main.position.y = 0.27; h.add(main);
    const tip = acc(new THREE.ConeGeometry(0.058, 0.22, 6), 0x9e1b2b, 0); tip.position.set(0, 0.51, 0); h.add(tip);
    h.position.set(sx * 0.25, 0, 0); h.rotation.z = -sx * 0.36; h.rotation.x = -0.15;
    horns.add(h);
  }
  attachBone(rig, root, 'head', horns, [head.x, head.y + 0.7, head.z + 0.03], 1);
  // wild white mane behind the head
  const mane = new THREE.Group();
  const tufts = [[0, 0.16, -0.04, 0.2, 0.5, 0], [-0.2, 0.1, -0.02, 0.16, 0.42, 0.45], [0.2, 0.1, -0.02, 0.16, 0.42, -0.45], [0, 0.02, -0.2, 0.18, 0.56, 0.0], [-0.1, -0.06, -0.16, 0.14, 0.4, 0.3], [0.1, -0.06, -0.16, 0.14, 0.4, -0.3]];
  for (const [x, y, z, r, h, rz] of tufts) { const t = acc(new THREE.ConeGeometry(r, h, 5), 0xf4f1ec, 0.055); t.position.set(x, y, z); t.rotation.z = rz; t.rotation.x = -0.45; mane.add(t); }
  attachBone(rig, root, 'head', mane, [head.x, head.y + 0.58, head.z - 0.06], 1);
}
function addSamuraiAccessories(rig, root, seed, opts) {
  if (opts.isToken) return;
  const head = boneWorld(rig, 'head');
  // golden crescent crest on the helmet
  const crest = new THREE.Group();
  const arc = acc(new THREE.TorusGeometry(0.23, 0.035, 6, 22, Math.PI * 1.18), 0xffd071, 0.06);
  arc.rotation.z = Math.PI * 0.91; crest.add(arc);
  const jewel = acc(new THREE.OctahedronGeometry(0.075, 0), 0xc9283c, 0.07); jewel.position.y = -0.05; crest.add(jewel);
  attachBone(rig, root, 'head', crest, [head.x, head.y + 0.86, head.z + 0.74], 1.15);
}
function addOnmyojiAccessories(rig, root, seed, opts) {
  if (opts.isToken) return;
  const head = boneWorld(rig, 'head');
  // tall black eboshi cap with gold band
  const cap = new THREE.Group();
  const body = acc(new THREE.CylinderGeometry(0.14, 0.21, 0.46, 10), 0x151120, 0.055); body.position.y = 0.21; body.rotation.x = -0.16; cap.add(body);
  const top = acc(new THREE.SphereGeometry(0.145, 10, 8), 0x151120, 0.05); top.position.set(0, 0.43, -0.075); cap.add(top);
  const band = acc(new THREE.TorusGeometry(0.205, 0.026, 6, 20), 0xe6be62, 0.04); band.rotation.x = Math.PI / 2; band.position.y = 0.035; cap.add(band);
  const pin = acc(new THREE.OctahedronGeometry(0.06, 0), 0x7ce8ff, 0.05); pin.position.set(0.17, 0.12, 0.14); cap.add(pin);
  attachBone(rig, root, 'head', cap, [head.x, head.y + 0.60, head.z - 0.02], 1);
  // orbiting paper talismans (updated by Stage3D's existing floater loop)
  const floaters = [];
  const glyphs = ['符', '雷', '星'];
  for (let i = 0; i < 3; i++) {
    const mat = new THREE.MeshBasicMaterial({ map: paperTexture(glyphs[i], i === 1 ? '#7a3bd6' : '#1d6fb8'), side: THREE.DoubleSide, transparent: true });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.32), mat);
    const base = new THREE.Vector3(i === 0 ? -0.66 : i === 1 ? 0.7 : 0.45, 1.25 + (i % 2) * 0.34, 0.18 + i * 0.06);
    m.position.copy(base); root.add(m);
    floaters.push({ mesh: m, base, phase: i * 2.1 + (seed % 10) * 0.3, radius: 0.055 });
  }
  root.userData._floaters = floaters;
}
function addShinobiAccessories(rig, root, seed, opts) {
  if (opts.isToken) return;
  const head = boneWorld(rig, 'head');
  const band = new THREE.Group();
  const strip = acc(new THREE.BoxGeometry(0.64, 0.105, 0.07), 0xb01e36, 0.05); band.add(strip);
  for (const sx of [-1, 1]) { const tail = acc(new THREE.BoxGeometry(0.32, 0.105, 0.06), 0xb01e36, 0.05); tail.position.set(sx * 0.33, 0.0, -0.14); tail.rotation.y = sx * 0.62; band.add(tail); }
  const plate = acc(new THREE.BoxGeometry(0.2, 0.125, 0.04), 0xdac9a2, 0.05); plate.position.set(0, 0, 0.05); band.add(plate);
  const mark = acc(new THREE.BoxGeometry(0.09, 0.035, 0.05), 0x2b2230, 0); mark.position.set(0, 0, 0.055); band.add(mark);
  attachBone(rig, root, 'head', band, [head.x, head.y + 0.52, head.z + 0.45], 1);
}

// ---------- role gear (KAMIDAI unit roles: guard / archer / assassin / caster) ----------
// These are additive procedurally-built accessories layered on top of the existing KayKit rigs and
// kind accessories. They never touch skinned meshes or animation clips.
const ROLE_GEAR_COLORS = { guard: 0xffd071, swordsman: 0xffb27a, assassin: 0xc9a6ff, archer: 0x8fe6c8, caster: 0x7ce8ff };

function attachAt(rig, root, boneName, holder, offset = [0, 0, 0], euler = null, scale = 1) {
  if (!rig.getObjectByName(boneName)) return false;
  const b = boneWorld(rig, boneName);
  return attachBone(rig, root, boneName, holder, [b.x + offset[0], b.y + offset[1], b.z + offset[2]], scale, euler);
}

function addGuardGear(rig, root) {
  // Tower shield strapped to the left hand: gold rim, dark face, bright boss.
  const shield = new THREE.Group();
  const rim = acc(new THREE.CylinderGeometry(0.42, 0.42, 0.07, 20), ROLE_GEAR_COLORS.guard, 0.05); rim.rotation.x = Math.PI / 2; shield.add(rim);
  const face = acc(new THREE.CylinderGeometry(0.31, 0.31, 0.09, 20), 0x22314f, 0.045); face.rotation.x = Math.PI / 2; face.position.z = 0.01; shield.add(face);
  const boss = acc(new THREE.OctahedronGeometry(0.1, 0), 0xfff0c2, 0.06); boss.position.z = 0.09; shield.add(boss);
  attachAt(rig, root, 'handslot.l', shield, [0, 0.08, 0.2], [0.12, -0.28, 0], 1.12);
  // shoulder plates
  for (const [bone, sx] of [['upperarm.l', -1], ['upperarm.r', 1]]) {
    const holder = new THREE.Group();
    const pad = acc(new THREE.SphereGeometry(0.19, 10, 8), 0x8a6a3a, 0.05); pad.scale.set(1.15, 0.7, 1.1); holder.add(pad);
    attachAt(rig, root, bone, holder, [0, 0.06, 0], [0, 0, sx * -0.25], 1);
  }
}

function addArcherGear(rig, root) {
  // Longbow + quiver of arrows.
  const bow = new THREE.Group();
  const arc = acc(new THREE.TorusGeometry(0.42, 0.032, 5, 22, Math.PI * 1.12), 0xffdcae, 0.05);
  arc.rotation.z = Math.PI * 0.56; bow.add(arc);
  const string = acc(new THREE.BoxGeometry(0.014, 0.84, 0.014), 0xf2e6d0, 0); bow.add(string);
  attachAt(rig, root, 'handslot.l', bow, [0, 0.12, 0.12], [0.1, 0.25, 0.15], 1.05);
  const quiver = new THREE.Group();
  const tube = acc(new THREE.CylinderGeometry(0.1, 0.085, 0.5, 9), 0x6b4226, 0.05); tube.position.y = 0.05; quiver.add(tube);
  for (let i = 0; i < 3; i++) {
    const arrow = acc(new THREE.ConeGeometry(0.032, 0.2, 4), 0xe8e2d0, 0.05); arrow.position.set((i - 1) * 0.055, 0.36, (i % 2) * 0.03); quiver.add(arrow);
  }
  attachAt(rig, root, 'hips', quiver, [0.24, 0.56, -0.26], [0.18, 0, -0.42], 0.95);
  // role-coloured feather on the head
  const featherHolder = new THREE.Group();
  const feather = acc(new THREE.ConeGeometry(0.045, 0.42, 5), ROLE_GEAR_COLORS.archer, 0.06);
  feather.position.set(0.16, 0.3, -0.12); feather.rotation.z = -0.55; feather.rotation.x = -0.35; featherHolder.add(feather);
  attachAt(rig, root, 'head', featherHolder, [0, 0.56, 0], null, 1);
}

function addAssassinGear(rig, root) {
  // Twin glowing daggers in both hands.
  for (const [bone, sx] of [['handslot.l', -1], ['handslot.r', 1]]) {
    const dagger = new THREE.Group();
    const blade = acc(new THREE.ConeGeometry(0.05, 0.54, 4), 0xd8e8ff, 0.06); blade.position.y = 0.2; dagger.add(blade);
    const hilt = acc(new THREE.BoxGeometry(0.12, 0.07, 0.07), 0x2b2230, 0.05); hilt.position.y = -0.07; dagger.add(hilt);
    attachAt(rig, root, bone, dagger, [0, -0.02, 0.14], [0.5, 0, sx * -0.28], 1);
  }
  // Purple scarf tails streaming behind the chest.
  const scarf = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const tail = acc(new THREE.BoxGeometry(0.13, 0.56, 0.045), 0x7a4bd0, 0.05);
    tail.position.set(i ? 0.1 : -0.1, -0.2, -0.04 - i * 0.06);
    tail.rotation.x = 0.42 + i * 0.14; tail.rotation.z = i ? 0.22 : -0.22;
    scarf.add(tail);
  }
  attachAt(rig, root, 'chest', scarf, [0, 0.22, -0.28], null, 1);
}

function addCasterGear(rig, root, seed) {
  // Hovering crystal orb + halo ring + orbiting talismans (same floater system as the onmyoji).
  const halo = new THREE.Group();
  const ring = acc(new THREE.TorusGeometry(0.3, 0.022, 5, 24), ROLE_GEAR_COLORS.caster, 0.04); ring.rotation.x = Math.PI / 2; halo.add(ring);
  attachAt(rig, root, 'head', halo, [0, 0.95, 0], null, 1);
  const orb = new THREE.Group();
  const core = acc(new THREE.OctahedronGeometry(0.15, 0), ROLE_GEAR_COLORS.caster, 0.08); orb.add(core);
  const orbit = acc(new THREE.TorusGeometry(0.22, 0.02, 5, 18), 0xffe08a, 0.04); orbit.rotation.x = Math.PI / 2; orb.add(orbit);
  attachAt(rig, root, 'handslot.r', orb, [0.12, 0.36, 0.08], [0, 0, 0.2], 1);
  const floaters = root.userData._floaters || [];
  for (let i = 0; i < 2; i++) {
    const mat = new THREE.MeshBasicMaterial({ map: paperTexture(i === 0 ? '符' : '星', i === 0 ? '#1d6fb8' : '#7a3bd6'), side: THREE.DoubleSide, transparent: true });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.28), mat);
    const base = new THREE.Vector3(i === 0 ? -0.6 : 0.62, 1.45 + i * 0.24, 0.16);
    m.position.copy(base); root.add(m);
    floaters.push({ mesh: m, base, phase: i * 2.3 + (seed % 10) * 0.2, radius: 0.05 });
  }
  root.userData._floaters = floaters;
}

function addRoleAccessories(rig, root, role, seed, opts) {
  if (opts.isToken) return;
  try {
    if (role === 'guard') addGuardGear(rig, root);
    else if (role === 'archer') addArcherGear(rig, root);
    else if (role === 'assassin') addAssassinGear(rig, root);
    else if (role === 'caster') addCasterGear(rig, root, seed);
  } catch (e) { console.warn('[kaykit] role gear failed', role, e?.message || e); }
}

/**
 * Build a rigged KayKit figure for one of our model kinds.
 * Returns null when the kind has no rigged model (fox / paper / guardian / small imp) or assets failed to load.
 */
export function createKayKitFigure(kind, heroId, seed = 1, opts = {}) {
  const key = KIND_TO_MODEL[kind];
  if (!key) return null;
  if (kind === 'oni' && (opts.small || opts.tiny)) return null;
  if (kind === 'shrine' && opts.small) return null;
  const asset = assets.get(key); if (!asset) return null;
  const variant = opts.variant || (seed % 7 === 0 ? 'b' : 'a');
  const root = new THREE.Group();
  const rig = skeletonClone(asset.scene);
  rig.scale.setScalar(1);
  const hide = new Set(HIDE_BASE[key]);
  if (key === 'Knight') { if (opts.heavy) hide.add('1H_Sword'); else hide.add('2H_Sword'); }
  const allMeshes = [];
  rig.traverse((o) => {
    if (o.isMesh) {
      o.frustumCulled = false; o.castShadow = true;
      o.material = figureMaterial(key, variant);
      if (hide.has(o.name)) o.visible = false;
      allMeshes.push(o);
    } else if (hide.has(o.name)) o.visible = false;
  });
  // toon ink outline for skinned body parts (inverted hull extruded along normals in bind space)
  for (const o of allMeshes) {
    if (!o.isSkinnedMesh || o.visible === false) continue;
    try {
      const ink = new THREE.SkinnedMesh(o.geometry, skinnedOutlineMat);
      ink.bind(o.skeleton, o.bindMatrix); ink.bindMode = o.bindMode;
      ink.frustumCulled = false; ink.castShadow = false; ink.receiveShadow = false;
      o.add(ink);
    } catch (e) {}
  }
  root.add(rig);
  const mixer = new THREE.AnimationMixer(rig);
  const clips = asset.clips;
  const pickClip = (...names) => { for (const n of names) if (clips.has(n)) return clips.get(n); return clips.values().next().value; };
  const idleClip = pickClip('Idle', 'Unarmed_Idle');
  const idleAction = mixer.clipAction(idleClip); idleAction.play();
  const built = {
    gltf: true, modelKey: key, kind, rig, mixer, clips, idleAction, currentAction: null,
    armR: null, armL: null, body: null, head: null, hover: false, floaters: [], tails: [],
    castOnly: kind === 'miko' || kind === 'onmyoji',
    avatarKind: kind,
  };
  built.playIdle = (fade = 0.18) => {
    if (built.currentAction) { try { built.currentAction.fadeOut(fade); } catch (e) {} built.currentAction = null; }
    try { idleAction.reset().fadeIn(fade).play(); } catch (e) { try { idleAction.play(); } catch (e2) {} }
  };
  built.playAction = (name, dur = 0.7) => {
    const clip = clips.get(name) || pickClip('Idle');
    if (!clip) return 0;
    const action = mixer.clipAction(clip);
    action.reset(); action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true;
    action.timeScale = dur > 0 && clip.duration > 0.01 ? Math.max(0.5, clip.duration / dur) : 1;
    if (built.currentAction && built.currentAction !== action) { try { built.currentAction.fadeOut(0.08); } catch (e) {} }
    try { idleAction.fadeOut(0.08); } catch (e) {}
    action.fadeIn(0.06); action.play(); built.currentAction = action;
    return Math.min(dur, clip.duration);
  };
  // choose attack / cast clip by kind
  if (kind === 'samurai') built.attackClip = opts.heavy ? '2H_Melee_Attack_Slice' : '1H_Melee_Attack_Slice_Diagonal';
  else if (kind === 'oni') built.attackClip = '2H_Melee_Attack_Chop';
  else if (kind === 'shinobi') built.attackClip = '1H_Melee_Attack_Stab';
  else if (kind === 'onmyoji') built.attackClip = 'Spellcast_Raise';
  else if (kind === 'miko') built.attackClip = 'Spellcast_Shoot';
  else built.attackClip = '1H_Melee_Attack_Chop';
  // make sure the idle pose is applied before computing bone attachment points
  try { mixer.update(0.001); rig.updateMatrixWorld(true); } catch (e) {}
  // Japanese accessories
  try {
    if (kind === 'miko') addMikoAccessories(rig, root, seed, opts);
    else if (kind === 'oni') addOniAccessories(rig, root, seed, opts);
    else if (kind === 'samurai') addSamuraiAccessories(rig, root, seed, opts);
    else if (kind === 'onmyoji') addOnmyojiAccessories(rig, root, seed, opts);
    else if (kind === 'shinobi') addShinobiAccessories(rig, root, seed, opts);
    if (opts.role) addRoleAccessories(rig, root, opts.role, seed, opts);
    if (root.userData._floaters) built.floaters = root.userData._floaters;
  } catch (e) { console.warn('[kaykit] accessories failed', kind, e?.message || e); }
  root.userData.built = built;
  return root;
}

export function kayKitDebugInfo() {
  return { models: Array.from(assets.keys()), clips: Array.from(assets.values()).map((a) => a.clips.size) };
}
