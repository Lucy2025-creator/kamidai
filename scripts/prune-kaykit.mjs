// Strip unused animation clips / accessors / bufferViews from KayKit GLBs.
// Keeps only the clips KAMIDAI uses (idle, attacks, spellcast, reactions, death) to shrink initial load.
import fs from 'node:fs';
import path from 'node:path';

const dir = 'public/models/kaykit';
const backup = '.tmp/kaykit_original';
fs.mkdirSync(backup, { recursive: true });
const KEEP = new Set([
  'Idle', 'Unarmed_Idle', '2H_Idle',
  '1H_Melee_Attack_Chop', '1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice_Horizontal', '1H_Melee_Attack_Stab',
  '2H_Melee_Attack_Chop', '2H_Melee_Attack_Slice', '2H_Melee_Attack_Spin',
  'Spellcast_Raise', 'Spellcast_Shoot', 'Spellcast_Long', 'Spellcasting',
  'Hit_A', 'Hit_B', 'Death_A', 'Death_B', 'Dodge_Forward', 'Block', 'Cheer', 'T-Pose',
]);

function parseGLB(buf) {
  if (buf.toString('ascii', 0, 4) !== 'glTF') throw new Error('not glb');
  let off = 12; let json = null; let bin = Buffer.alloc(0);
  while (off < buf.length) {
    const len = buf.readUInt32LE(off); const type = buf.readUInt32LE(off + 4); const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4E4F534A) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004E4942) bin = data;
    off += 8 + len;
  }
  return { json, bin };
}
function buildGLB(json, bin) {
  let j = Buffer.from(JSON.stringify(json), 'utf8');
  while (j.length % 4) j = Buffer.concat([j, Buffer.from(' ')]);
  let b = bin; while (b.length % 4) b = Buffer.concat([b, Buffer.alloc(1)]);
  const header = Buffer.alloc(12); header.write('glTF', 0, 'ascii'); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4E4F534A, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(b.length, 0); bh.writeUInt32LE(0x004E4942, 4);
  return Buffer.concat([header, jh, j, bh, b]);
}
function prune(json, bin) {
  const keepAnims = (json.animations || []).filter((a) => KEEP.has(a.name));
  const usedAcc = new Set(); const usedBv = new Set();
  // accessors from meshes
  for (const mesh of json.meshes || []) for (const p of mesh.primitives || []) {
    for (const v of Object.values(p.attributes || {})) usedAcc.add(v);
    if (p.indices !== undefined) usedAcc.add(p.indices);
    for (const t of p.targets || []) for (const v of Object.values(t)) usedAcc.add(v);
  }
  for (const skin of json.skins || []) if (skin.inverseBindMatrices !== undefined) usedAcc.add(skin.inverseBindMatrices);
  for (const anim of keepAnims) for (const s of anim.samplers) { usedAcc.add(s.input); usedAcc.add(s.output); }
  for (const ai of usedAcc) if (json.accessors[ai]?.bufferView !== undefined) usedBv.add(json.accessors[ai].bufferView);
  for (const img of json.images || []) if (img.bufferView !== undefined) usedBv.add(img.bufferView);
  // remap bufferViews compactly
  const bvList = Array.from(usedBv).sort((a, b) => a - b); const bvMap = new Map(); let cursor = 0; const chunks = [];
  const newBvs = [];
  for (let i = 0; i < bvList.length; i++) {
    const old = json.bufferViews[bvList[i]]; const srcOff = old.byteOffset || 0; const len = old.byteLength;
    const pad = (4 - (cursor % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); cursor += pad; }
    chunks.push(bin.subarray(srcOff, srcOff + len)); cursor += len;
    const nb = { ...old, byteOffset: cursor - len, byteLength: len }; // after possible pad
    // fix offset: cursor - len is not valid if pad > 0; recompute cleanly
    nb.byteOffset = cursor - len;
    newBvs.push(nb); bvMap.set(bvList[i], i);
  }
  // Accessor remap
  const accList = Array.from(usedAcc).sort((a, b) => a - b); const accMap = new Map();
  const newAcc = accList.map((old, i) => { const a = { ...json.accessors[old] }; if (a.bufferView !== undefined) a.bufferView = bvMap.get(a.bufferView); accMap.set(old, i); return a; });
  // update refs
  const newJson = JSON.parse(JSON.stringify(json));
  newJson.accessors = newAcc; newJson.bufferViews = newBvs;
  for (const mesh of newJson.meshes || []) for (const p of mesh.primitives || []) {
    for (const k of Object.keys(p.attributes)) p.attributes[k] = accMap.get(p.attributes[k]);
    if (p.indices !== undefined) p.indices = accMap.get(p.indices);
    for (const t of p.targets || []) for (const k of Object.keys(t)) t[k] = accMap.get(t[k]);
  }
  for (const skin of newJson.skins || []) if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = accMap.get(skin.inverseBindMatrices);
  for (const anim of keepAnims) for (const s of anim.samplers) { s.input = accMap.get(s.input); s.output = accMap.get(s.output); }
  for (const img of newJson.images || []) if (img.bufferView !== undefined) img.bufferView = bvMap.get(img.bufferView);
  newJson.animations = keepAnims;
  newJson.buffers = [{ ...(newJson.buffers?.[0] || {}), byteLength: cursor }];
  return { json: newJson, bin: Buffer.concat(chunks) };
}
for (const key of ['Knight', 'Rogue', 'Rogue_Hooded', 'Mage', 'Barbarian']) {
  const file = path.join(dir, key + '.glb');
  const orig = fs.readFileSync(file);
  const bakFile = path.join(backup, key + '.glb');
  if (fs.existsSync(bakFile) && fs.statSync(bakFile).size > 100000) {
    // always prune from the pristine backup so the script is repeatable
  } else { fs.writeFileSync(bakFile, orig); }
  const src = fs.existsSync(bakFile) ? fs.readFileSync(bakFile) : orig;
  const { json, bin } = parseGLB(src);
  const before = { anims: json.animations?.length, acc: json.accessors?.length, bv: json.bufferViews?.length };
  const out = prune(json, bin);
  const glb = buildGLB(out.json, out.bin);
  fs.writeFileSync(file, glb);
  console.log(key, 'bytes', orig.length, '->', glb.length, 'anims', before.anims, '->', out.json.animations.length, 'accessors', before.acc, '->', out.json.accessors.length, 'bufferViews', before.bv, '->', out.json.bufferViews.length);
}
