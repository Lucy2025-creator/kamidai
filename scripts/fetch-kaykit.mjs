// Fetch CC0 KayKit Adventurers characters from the official KayKit GitHub archive.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const base = 'https://raw.githubusercontent.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0/main/';
const out = path.join(root, 'public', 'models', 'kaykit');
fs.mkdirSync(out, { recursive: true });
const files = {
  'Barbarian.glb': 'addons/kaykit_character_pack_adventures/Characters/gltf/Barbarian.glb',
  'Knight.glb': 'addons/kaykit_character_pack_adventures/Characters/gltf/Knight.glb',
  'Mage.glb': 'addons/kaykit_character_pack_adventures/Characters/gltf/Mage.glb',
  'Rogue.glb': 'addons/kaykit_character_pack_adventures/Characters/gltf/Rogue.glb',
  'Rogue_Hooded.glb': 'addons/kaykit_character_pack_adventures/Characters/gltf/Rogue_Hooded.glb',
};
async function get(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url, { headers: { 'User-Agent': 'kamidai-asset-fetch' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); }
    catch (e) { last = e; await new Promise((res) => setTimeout(res, 800)); }
  }
  throw last;
}
for (const [name, rel] of Object.entries(files)) {
  const url = base + rel;
  const dest = path.join(out, name);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 100000) { console.log('exists', name, fs.statSync(dest).size); continue; }
  let buf;
  try { buf = await get(url); } catch (e) { console.log('FAIL', name, e.message); continue; }
  fs.writeFileSync(dest, buf);
  console.log('saved', name, buf.length);
}
for (const [name, rel] of [['LICENSE.txt', 'LICENSE.txt'], ['README.md', 'README.md']]) {
  try { const buf = await get(base + rel); fs.writeFileSync(path.join(out, name), buf); } catch (e) { console.log('skip', name, e.message); }
}
// Parse GLB JSON chunk to report animation names, node counts, textures.
if (process.argv.includes('--inspect')) for (const name of Object.keys(files)) {
  const buf = fs.readFileSync(path.join(out, name));
  const magic = buf.toString('ascii', 0, 4), version = buf.readUInt32LE(4), len = buf.readUInt32LE(8);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  console.log(name, 'glb', magic, version, len, 'nodes', json.nodes?.length, 'meshes', json.meshes?.length, 'animations', (json.animations || []).map((a) => a.name).join(', '));
  console.log('  scenes', json.scenes?.map((s) => s.name), 'materials', json.materials?.map((m) => m.name).join(', '), 'images', json.images?.length);
}
