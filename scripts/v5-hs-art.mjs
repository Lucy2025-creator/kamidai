// KAMIDAI v5.3 · 下载 11 位炉石英雄肖像与各职业卡面底图（HearthstoneJSON 原始美术，自动缩图压缩）
// 输出：public/v5/hero_<cls>.jpg、public/v5/art_<cls>_{minion,spell,weapon}.jpg
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { HS_CLASSES } from './hs-translate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, '.tmp'); fs.mkdirSync(TMP, { recursive: true });
const PUB = path.join(ROOT, 'public/v5');
const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl';
const HERO_CARDS = {
  warrior: 'HERO_01', shaman: 'HERO_02', rogue: 'HERO_03', paladin: 'HERO_04', hunter: 'HERO_05', druid: 'HERO_06',
  warlock: 'HERO_07', mage: 'HERO_08', priest: 'HERO_09', demonhunter: 'HERO_10', deathknight: 'HERO_11',
};
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hearthstone/cards.collectible.zhCN.json'), 'utf8'));

function download(url, out) {
  try {
    execFileSync(CURL, ['-sS', '-L', '--fail', '--max-time', '40', '-o', out, url], { stdio: 'ignore' });
    return fs.existsSync(out) && fs.statSync(out).size > 4000;
  } catch { return false; }
}
function convert(src, dst, size, quality, fit = 'cover') {
  const code = `
from PIL import Image, ImageOps
im = Image.open(r"${src}").convert("RGB")
if "${fit}" == "cover":
    im = ImageOps.fit(im, (${size}, ${size}), method=Image.LANCZOS, centering=(0.5, 0.35))
else:
    im = ImageOps.fit(im, (${size}, ${size}), method=Image.LANCZOS)
im.save(r"${dst}", "JPEG", quality=${quality}, optimize=True, progressive=True)
print(im.size)
`;
  execFileSync('python', ['-c', code], { stdio: 'pipe' });
}

let ok = 0, fail = 0;
// 1) 英雄肖像
for (const [cls, hid] of Object.entries(HERO_CARDS)) {
  const src = path.join(TMP, `hs_src_${hid}.png`);
  const url = `https://art.hearthstonejson.com/v1/orig/${hid}.png`;
  const dst = path.join(PUB, `hero_${cls}.jpg`);
  if (!download(url, src)) { console.log('✗ hero', cls, hid); fail++; continue; }
  try { convert(src, dst, 640, 86, 'cover'); console.log('✓ hero', cls, hid, (fs.statSync(dst).size / 1024).toFixed(0) + 'KB'); ok++; }
  catch (e) { console.log('✗ convert', cls, String(e.message).slice(0, 100)); fail++; }
}
// 2) 职业卡面底图（每个职业 随从 / 法术 / 武器 各一张；无武器的职业复用随从图）
const RANK = { LEGENDARY: 4, EPIC: 3, RARE: 2, COMMON: 1, FREE: 0 };
for (const hc of HS_CLASSES) {
  const cls = hc.toLowerCase();
  for (const [kind, type] of [['minion', 'MINION'], ['spell', 'SPELL'], ['weapon', 'WEAPON']]) {
    const cands = raw.filter((c) => c.cardClass === hc && c.type === type && c.cost != null && c.id && c.id.length <= 20 && !c.id.startsWith('HERO_'))
      .sort((a, b) => (RANK[b.rarity] || 0) - (RANK[a.rarity] || 0) || (b.cost || 0) - (a.cost || 0))
      .slice(0, 12);
    const dst = path.join(PUB, `art_${cls}_${kind}.jpg`);
    let done = false;
    for (const c of cands) {
      const src = path.join(TMP, `hs_src_${c.id}.png`);
      if (!download(`https://art.hearthstonejson.com/v1/orig/${c.id}.png`, src)) continue;
      try { convert(src, dst, 512, 82, 'cover'); console.log('✓ art', cls, kind, c.name, (fs.statSync(dst).size / 1024).toFixed(0) + 'KB'); done = true; ok++; break; } catch { /* try next */ }
    }
    if (!done) {
      const fallback = path.join(PUB, `art_${cls}_${kind === 'weapon' ? 'minion' : kind === 'spell' ? 'minion' : 'minion'}.jpg`);
      if (fs.existsSync(fallback)) { fs.copyFileSync(fallback, dst); console.log('↺ art', cls, kind, '复用随从图'); ok++; }
      else { console.log('✗ art', cls, kind, '无可用图'); fail++; }
    }
  }
}
console.log(`完成：成功 ${ok}，失败 ${fail}`);