// KAMIDAI v5.3 · 实时天梯牌表自动爬取
// 数据源：
//   - Vicious Syndicate Data Reaper 最新标准 / 狂野周报（自动发现最新一期）与卡组页
//   - HearthSim / HearthstoneJSON 全卡数据 https://api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json
// 输出：
//   src/v5/hs-ladder-data.js       打包进游戏：译制卡牌 + 11 位炉石英雄的 18 张起始牌组 + 元数据
//   public/v5/hs/env.json          浏览器端环境对局/分析（真实天梯牌表）
//   public/v5/hs/catalog.json      炉石全卡图鉴
//   public/v5/hs/stats.json        数据集统计
//   public/v5/hs/ladder.json       天梯元数据 + 牌表目录
//   data/hearthstone/hs-env.json   本地备份
// 运行：node scripts/v5-hs-ladder.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  HS_CLASSES, HS_CLASS_CN, HS_CLASS_TO_HERO, HS_CLASS_NAME_EN, GAME_TYPES, cleanText, translateCard,
} from './hs-translate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW_PATH = path.join(ROOT, 'data/hearthstone/cards.collectible.zhCN.json');
const ENV_PATH = path.join(ROOT, 'public/v5/hs/env.json');
const DATA_JS_PATH = path.join(ROOT, 'src/v5/hs-ladder-data.js');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl';
const HS_JSON_URL = 'https://api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json';
const VS_HOME = 'https://www.vicioussyndicate.com';
const STD_TAG = `${VS_HOME}/tag/data-reaper-report/`;
const WILD_INDEX = `${VS_HOME}/wild-drr/`;
const FALLBACK_STD = 364;
const FALLBACK_WILD = 34;

const log = (...a) => console.log('[ladder]', ...a);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function fetchText(url, { retries = 3, maxBuffer = 40 * 1024 * 1024, timeout = 45 } = {}) {
  let lastErr = '';
  for (let i = 0; i < retries; i++) {
    try {
      return execFileSync(CURL, ['-sS', '-L', '--compressed', '--fail-with-body', '--max-time', String(timeout), '-A', UA,
        '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', '-H', 'Accept-Language: en-US,en;q=0.9', url],
      { encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { lastErr = String(e.message || e).slice(0, 160); if (i < retries - 1) sleep(1500 * (i + 1)); }
  }
  throw new Error(`fetch failed: ${url} :: ${lastErr}`);
}
const decodeEntities = (s) => (s || '')
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#039;/g, "'")
  .replace(/\s+/g, ' ').trim();
const stripTags = (s) => decodeEntities((s || '').replace(/<[^>]+>/g, ' '));

// ---------------------------------------------------------------- 1. 刷新炉石卡牌数据库
function refreshCardDb() {
  let raw;
  try {
    const txt = fetchText(HS_JSON_URL, { timeout: 60, maxBuffer: 80 * 1024 * 1024 });
    raw = JSON.parse(txt);
    if (!Array.isArray(raw) || raw.length < 5000) throw new Error('unexpected card payload');
    const prevSize = fs.existsSync(RAW_PATH) ? fs.statSync(RAW_PATH).size : 0;
    fs.mkdirSync(path.dirname(RAW_PATH), { recursive: true });
    fs.writeFileSync(RAW_PATH, JSON.stringify(raw));
    log(`炉石卡牌数据库已刷新：${raw.length} 张（${(fs.statSync(RAW_PATH).size / 1024 / 1024).toFixed(2)} MB，原 ${(prevSize / 1024 / 1024).toFixed(2)} MB）`);
    return raw;
  } catch (e) {
    log('卡牌数据库在线刷新失败，使用本地缓存：', String(e.message).slice(0, 120));
    raw = JSON.parse(fs.readFileSync(RAW_PATH, 'utf8'));
    log(`本地卡牌数据库：${raw.length} 张`);
    return raw;
  }
}

// ---------------------------------------------------------------- 2. 发现最新 Data Reaper 周报
function discoverLatest() {
  const existing = fs.existsSync(ENV_PATH) ? (() => { try { return JSON.parse(fs.readFileSync(ENV_PATH, 'utf8')); } catch { return null; } })() : null;
  const prevStd = existing?.reports?.standard?.id;
  const prevWild = existing?.reports?.wild?.id;
  let stdId = prevStd || FALLBACK_STD;
  let wildId = prevWild || FALLBACK_WILD;
  try {
    const html = fetchText(STD_TAG);
    const ids = [...html.matchAll(/vs-data-reaper-report-(\d+)/g)].map((m) => +m[1]).filter((n) => n > 0);
    if (ids.length) stdId = Math.max(...ids);
  } catch (e) { log('标准周报索引获取失败，沿用 #' + stdId); }
  try {
    const html = fetchText(WILD_INDEX);
    const ids = [...html.matchAll(/wild-vs-data-reaper-report-(\d+)/g)].map((m) => +m[1]).filter((n) => n > 0);
    if (ids.length) wildId = Math.max(...ids);
  } catch (e) { log('狂野周报索引获取失败，沿用 #' + wildId); }
  return { stdId, wildId };
}

// ---------------------------------------------------------------- 3. 牌组名翻译
const NAME_EXACT = new Map(Object.entries({
  'Ramp C’Thun Druid': '跳费克苏恩德鲁伊', "Ramp C'Thun Druid": '跳费克苏恩德鲁伊',
  'Beast Chef Druid': '野兽大厨德鲁伊',
  'C’Thun Herald Zee Shaman': '克苏恩使者萨满', "C'Thun Herald Zee Shaman": '克苏恩使者萨满',
  'Curator Herald Zee Shaman': '馆长使者萨满', 'Hex Mug Shaman': '妖术酒杯萨满', 'Scholar Herald Shaman': '学者使者萨满',
  'Yogg Ayaya Rogue': '尤格潜行者', 'Yogg Hybrid Warrior': '尤格混合战士', 'Yogg Control Warrior': '尤格控制战士', 'Fire Pirate Warrior': '火焰海盗战士',
  'Irida C’Thun Demon Hunter': '伊莉达克苏恩恶魔猎手', "Irida C'Thun Demon Hunter": '伊莉达克苏恩恶魔猎手',
  'Immolation Raza Demon Hunter': '献祭拉兹恶魔猎手', 'Ritual Zoo Warlock': '仪式动物园术士', 'Yogg Rafaam Warlock': '尤格拉法姆术士',
  'Kalec Burn Mage': '卡雷火冲法师', 'Fraudless Quest Priest': '任务牧师', 'Medivh Thief Priest': '麦迪文窃贼牧师',
  'G’huun Blood Death Knight': '戈霍恩鲜血死亡骑士', "G'huun Blood Death Knight": '戈霍恩鲜血死亡骑士',
  'Amitut Holy Paladin': '阿米图特神圣圣骑士', 'EoT Aura Pure Paladin': '光环纯净圣骑士', 'N’Zoth Mech Hunter': '恩佐斯机械猎人', "N'Zoth Mech Hunter": '恩佐斯机械猎人',
  'Shudderwock Shaman': '沙德沃克萨满', 'Even Shaman': '偶数萨满', 'Reno Priest': '雷诺牧师', 'Big Priest': '大哥牧师', 'Shadow Priest': '暗影牧师',
  'Quest Druid': '任务德鲁伊', 'Tony Druid': '托尼德鲁伊', 'Quest Mage': '任务法师', 'Secret Mage': '奥秘法师', 'Mech Mage': '机械法师',
  'Pirate Rogue': '海盗潜行者', 'Kingsbane Rogue': '弑君潜行者', 'Quest Demon Hunter': '任务恶魔猎手', 'Mech Paladin': '机械圣骑士',
  'Dude Paladin': '报告兵圣骑士', 'Small-Beast Hunter': '小野兽猎人', 'Quest Warlock': '任务术士', 'Even Reno Warlock': '偶数雷诺术士',
  'Even Warlock': '偶数术士', 'Unholy-Even Death Knight': '偶数邪恶死亡骑士', 'Cute Menagerie Warrior': '可爱混合战士',
}));
const WORD_CN = [
  ['demon hunter', '恶魔猎手'], ['death knight', '死亡骑士'], ['small-beast', '小野兽'], ['unholy', '邪恶'], ['menagerie', '混合'], ['shudderwock', '沙德沃克'],
  ['kingsbane', '弑君'], ['c’thun', '克苏恩'], ["c'thun", '克苏恩'], ['n’zoth', '恩佐斯'], ["n'zoth", '恩佐斯'], ['g’huun', '戈霍恩'], ["g'huun", '戈霍恩'],
  ['curator', '馆长'], ['scholar', '学者'], ['herald', '使者'], ['shaman', '萨满'], ['druid', '德鲁伊'], ['rogue', '潜行者'], ['warrior', '战士'],
  ['warlock', '术士'], ['priest', '牧师'], ['paladin', '圣骑士'], ['hunter', '猎人'], ['mage', '法师'], ['pirate', '海盗'], ['secret', '奥秘'],
  ['quest', '任务'], ['reno', '雷诺'], ['even', '偶数'], ['control', '控制'], ['hybrid', '混合'], ['beast', '野兽'], ['chef', '大厨'], ['fire', '火焰'],
  ['zoo', '动物园'], ['burn', '火冲'], ['big', '大哥'], ['shadow', '暗影'], ['mech', '机械'], ['dude', '报告兵'], ['aura', '光环'], ['pure', '纯净'],
  ['holy', '神圣'], ['thief', '窃贼'], ['blood', '鲜血'], ['ramp', '跳费'], ['cute', '可爱'], ['hex', '妖术'], ['mug', '酒杯'], ['yogg', '尤格'], ['ritual', '仪式'], ['tony', '托尼'],
];
function translateDeckName(en) {
  const norm = en.replace(/’/g, "'").trim();
  if (NAME_EXACT.has(en)) return NAME_EXACT.get(en);
  if (NAME_EXACT.has(norm)) return NAME_EXACT.get(norm);
  // 通用词级翻译（未来新卡组名）：保留未识别词，直译可识别职业/流派词
  let s = ' ' + en.toLowerCase().replace(/’/g, "'") + ' ';
  for (const [w, c] of WORD_CN) s = s.split(w).join('§' + c + '§');
  s = s.replace(/([a-z][a-z'\-]*)/g, (m) => (/[a-z]/.test(m) && m.length > 1 ? m[0].toUpperCase() + m.slice(1) : m));
  s = s.replace(/§/g, '').replace(/\s+/g, ' ').trim();
  return s || en;
}
function detectArchetype(nameEn, avgCost) {
  const n = nameEn.toLowerCase();
  if (/zoo|pirate|burn|aggro|face|dude|small-beast|fire|secret|immolation|even shaman|mech/.test(n)) return avgCost <= 3.6 ? 'aggro' : 'midrange';
  if (/control|reno|big|quest|blood|ramp|shudder|kalec|tony|yogg|curator|holy|pure|hand/.test(n)) return 'control';
  if (avgCost <= 2.8) return 'aggro';
  if (avgCost >= 4.4) return 'control';
  return 'midrange';
}

// ---------------------------------------------------------------- 4. 周报 → 牌组页解析
function extractDeckLinks(reportHtml) {
  const out = []; const seen = new Set();
  for (const m of reportHtml.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    let url = m[1].trim();
    if (!/vicioussyndicate\.com\/decks\//.test(url)) continue;
    if (url.startsWith('//')) url = 'https:' + url;
    if (url.startsWith('/')) url = VS_HOME + url;
    url = url.split('#')[0];
    if (seen.has(url)) continue;
    const name = stripTags(m[2]) || url.split('/decks/')[1].replace(/\/$/, '');
    seen.add(url); out.push({ url, name });
  }
  return out;
}
function parseDeckPage(html, cardByDbf) {
  const titleM = html.match(/<h1[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const title = titleM ? stripTags(titleM[1]).replace(/\s*[-–|]\s*Vicious Syndicate.*$/i, '').trim() : '';
  const info = (label) => {
    const m = html.match(new RegExp(label + ':[\\s\\S]{0,160}?<span[^>]*class="[^"]*info[^"]*"[^>]*>([\\s\\S]*?)<\\/span>', 'i'));
    return m ? stripTags(m[1]) : '';
  };
  const className = info('CLASS');
  const formatRaw = info('Format') || info('FORMAT');
  const era = info('Era') || info('ERA');
  const publishedAt = info('PUBLISHED') || info('Published');
  const deckstringM = html.match(/class="deck-input"[^>]*value="([^"]+)"/) || html.match(/value="((?:AAEC|AAEBA|AAEB)[^"]+)"/);
  const deckstring = deckstringM ? deckstringM[1].trim() : '';
  // 只解析 #list1（单卡视图）里的卡牌，避免 #card-roles 重复计数
  const i1 = html.indexOf('id="list1"');
  let items = [];
  if (i1 >= 0) {
    const i2 = html.indexOf('</ul>', i1);
    const seg = html.slice(i1, i2 > 0 ? i2 : i1 + 40000);
    for (const m of seg.matchAll(/<li\s+data-id="(\d+)"[^>]*?data-name="([^"]*)"[\s\S]*?<\/li>/g)) {
      const dbfId = +m[1];
      const cntM = m[0].match(/class="dec-click">\s*(\d+)/);
      const count = Math.max(1, Math.min(2, cntM ? +cntM[1] : 1));
      items.push({ dbfId, count, nameEn: decodeEntities(m[2]) });
    }
  }
  return { title, className, formatRaw, era, publishedAt, deckstring, items };
}

function crawlReport(reportId, format) {
  const url = format === 'wild' ? `${VS_HOME}/wild-vs-data-reaper-report-${reportId}/` : `${VS_HOME}/vs-data-reaper-report-${reportId}/`;
  let html = '';
  try { html = fetchText(url); } catch (e) { log(`周报 #${reportId} 获取失败：${String(e.message).slice(0, 100)}`); return null; }
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const title = h1 ? stripTags(h1[1]) : `${format === 'wild' ? 'Wild' : 'Standard'} Data Reaper Report #${reportId}`;
  const links = extractDeckLinks(html);
  return { id: reportId, format, url, title, links };
}

// ---------------------------------------------------------------- 主流程
log('开始抓取实时天梯牌表（Vicious Syndicate Data Reaper）…');
const raw = refreshCardDb();
const cardByDbf = new Map(raw.filter((c) => c.dbfId != null).map((c) => [c.dbfId, c]));
const gameCards = raw.filter((c) => GAME_TYPES.has(c.type) && c.id && c.name && c.cost != null);
// 牌表可包含的牌种：随从/法术/武器 + 英雄牌(HERO, 有费用) + 地标(LOCATION, 有费用)；译制时把后两者近似为法术
const isDeckCard = (c) => !!c && !!c.id && c.cost != null && (GAME_TYPES.has(c.type) || c.type === 'HERO' || c.type === 'LOCATION');

const { stdId, wildId } = discoverLatest();
log(`最新周报：标准 #${stdId} · 狂野 #${wildId}`);

const reports = {};
const deckEntries = [];
const neededHs = new Map();

function crawlFormat(format, reportId) {
  let rep = crawlReport(reportId, format);
  if (!rep || rep.links.length < 3) {
    log(`${format} #${reportId} 未解析到足够卡组（${rep ? rep.links.length : 0}），尝试上一期 #${reportId - 1}`);
    rep = crawlReport(reportId - 1, format) || rep;
  }
  if (!rep) return [];
  log(`${format === 'wild' ? '狂野' : '标准'}周报 #${rep.id}《${rep.title}》：发现 ${rep.links.length} 套牌组，逐页抓取…`);
  const deckIds = [];
  for (const l of rep.links) {
    let page; try { page = fetchText(l.url); } catch (e) { log('  牌组页失败：', l.url, String(e.message).slice(0, 80)); continue; }
    const parsed = parseDeckPage(page, cardByDbf);
    const slug = l.url.split('/decks/')[1].replace(/\/+$/, '').replace(/[^a-z0-9-]/gi, '') || ('deck-' + deckIds.length);
    const nameEn = (parsed.title || l.name || slug).replace(/’/g, "'");
    const hsClass = Object.keys(HS_CLASS_CN).find((k) => HS_CLASS_NAME_EN[k]?.toLowerCase() === (parsed.className || '').toLowerCase());
    if (!hsClass || hsClass === 'NEUTRAL') { log('  跳过未知职业：', parsed.className, '|', nameEn); continue; }
    const fmt = /wild/i.test(parsed.formatRaw) ? 'wild' : format;
    const deck = []; const hsDeckNames = []; const skipped = new Set(); let costSum = 0;
    for (const it of parsed.items) {
      const c = cardByDbf.get(it.dbfId);
      if (!isDeckCard(c)) { skipped.add(it.nameEn); continue; }
      const id = 'hs_' + c.id.toLowerCase();
      for (let k = 0; k < it.count; k++) { deck.push(id); hsDeckNames.push(c.name || it.nameEn); costSum += (c.cost || 0); }
      if (!neededHs.has(c.id)) neededHs.set(c.id, c);
    }
    if (deck.length < 12) { log('  跳过低置信牌组：', nameEn, deck.length); continue; }
    const avgCost = +(costSum / deck.length).toFixed(2);
    const arch = detectArchetype(nameEn, avgCost);
    const deckId = `ladder_${fmt}_${slug}`;
    const cnName = translateDeckName(nameEn);
    const d = {
      id: deckId, name: cnName, nameEn, format: fmt, era: fmt, eraName: fmt === 'wild' ? '狂野天梯' : '标准天梯',
      hsClass, hsClassCn: HS_CLASS_CN[hsClass], heroId: HS_CLASS_TO_HERO[hsClass], archetype: arch,
      deck, hsDeckNames, avgCost, cardCount: deck.length, uniqueCards: new Set(deck).size,
      deckstring: parsed.deckstring || '', sourceUrl: l.url, source: 'vicioussyndicate',
      reportId: rep.id, reportTitle: rep.title, reportUrl: rep.url, publishedAt: parsed.publishedAt || '',
      skipped: skipped.size ? [...skipped] : undefined,
    };
    deckEntries.push(d); deckIds.push(deckId);
    log(`  ✓ [${fmt}] ${cnName}（${nameEn}）· ${HS_CLASS_CN[hsClass]} · ${arch} · ${deck.length} 张 · 均费 ${avgCost}${skipped.size ? ' · 跳过 ' + [...skipped].join('/') : ''}`);
  }
  reports[format] = { id: rep.id, url: rep.url, title: rep.title, deckCount: deckIds.length, deckIds };
  return deckIds;
}

crawlFormat('standard', stdId);
crawlFormat('wild', wildId);
log(`共抓取有效天梯牌组 ${deckEntries.length} 套（标准 ${reports.standard?.deckCount || 0} / 狂野 ${reports.wild?.deckCount || 0}），涉及炉石卡牌 ${neededHs.size} 张`);

if (deckEntries.length < 6) {
  console.error('[ladder] 抓取结果过少，保留现有数据不覆盖。请检查网络或稍后重试。');
  process.exit(1);
}

// 职业覆盖检查：若某职业缺失（周报未收录），用已有天梯牌表补足提示
const covered = new Set(deckEntries.map((d) => d.hsClass));
const missing = HS_CLASSES.filter((c) => !covered.has(c));
if (missing.length) log('警告：本期周报未收录以下职业：', missing.map((c) => HS_CLASS_CN[c]).join('、'));

// ---------------------------------------------------------------- 译制卡牌
const translated = {};
const translationStats = { total: 0, parsedEffects: 0, keywordCards: 0, unparsedStub: 0 };
for (const [hsId, c] of neededHs) {
  if (!isDeckCard(c)) continue;
  const t = translateCard(c);
  translated[t.id] = t; translationStats.total += 1;
  if (t.effects.length || t.combo.length) translationStats.parsedEffects += 1;
  if (t.kw.length) translationStats.keywordCards += 1;
  if (!t.effects.length && !t.combo.length && !t.kw.length && c.type !== 'MINION') translationStats.unparsedStub += 1;
}

// 修正个别卡组里被跳过的非游戏类型卡牌后，对每套牌只保留已译制的牌
for (const d of deckEntries) {
  const fixed = d.deck.filter((id) => translated[id]);
  if (fixed.length !== d.deck.length) { d.deck = fixed; d.cardCount = fixed.length; d.uniqueCards = new Set(fixed).size; if (d.cardCount < 12) log('清理后过短的牌组：', d.name); }
}
// 若清理后有过短牌组则剔除
const finalDecks = deckEntries.filter((d) => d.cardCount >= 12);
// 排序：标准在前、狂野在后；同格式按周报原始顺序（≈强度顺序）
finalDecks.forEach((d, i) => { d.rank = i + 1; });
const byFormat = finalDecks.reduce((m, d) => { m[d.format] = (m[d.format] || 0) + 1; return m; }, {});
const byClass = finalDecks.reduce((m, d) => { m[d.hsClassCn] = (m[d.hsClassCn] || 0) + 1; return m; }, {});

// ---------------------------------------------------------------- 11 位炉石英雄起始牌组（18 张：取该职业最便宜的一套真实天梯牌表前 18 张）
const HS_STARTERS = {};
for (const hc of HS_CLASSES) {
  const hero = HS_CLASS_TO_HERO[hc];
  const decks = finalDecks.filter((d) => d.hsClass === hc).sort((a, b) => a.avgCost - b.avgCost || a.cardCount - b.cardCount);
  let picks = [];
  if (decks.length) {
    const seen = new Map();
    for (const id of decks[0].deck) { const n = seen.get(id) || 0; if (n < 2) { seen.set(id, n + 1); picks.push(id); } }
    picks = picks.slice(0, 18);
  }
  if (picks.length < 18) {
    // 补足：用该职业译制卡（按费用升序）填充
    const pool = Object.values(translated).filter((c) => c.cls === hero && !c.token).sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id));
    const seen = new Map(picks.map((id) => [id, picks.filter((x) => x === id).length]));
    let gi = 0;
    while (picks.length < 18 && pool.length) {
      const c = pool[gi % pool.length]; gi++;
      const n = seen.get(c.id) || 0; if (n >= 2) { if (gi > pool.length * 4) break; continue; }
      seen.set(c.id, n + 1); picks.push(c.id);
    }
  }
  HS_STARTERS[hero] = picks.slice(0, 18);
}

// ---------------------------------------------------------------- 全卡图鉴 / 统计 / 输出
const catalog = gameCards.map((c) => ({
  id: c.id, name: c.name, cost: c.cost ?? 0, type: c.type, cls: c.cardClass || 'NEUTRAL', set: c.set,
  rarity: c.rarity || 'FREE', atk: c.attack ?? null, hp: c.type === 'WEAPON' ? (c.durability ?? null) : (c.health ?? null),
  text: cleanText(c.text || '').slice(0, 180),
  kw: (c.mechanics || []).filter((m) => ['TAUNT', 'CHARGE', 'RUSH', 'WINDFURY', 'DIVINE_SHIELD', 'LIFESTEAL', 'POISONOUS', 'STEALTH', 'REBORN', 'SPELLPOWER', 'BATTLECRY', 'DEATHRATTLES', 'DEATHRATTLE', 'COMBO', 'OVERLOAD', 'FREEZE', 'DISCOVER', 'TITAN', 'COLOSSAL', 'QUEST', 'SECRET'].includes(m)),
}));
const setCounts = {}; for (const c of gameCards) setCounts[c.set] = (setCounts[c.set] || 0) + 1;
const classCounts = {}; for (const c of gameCards) classCounts[c.cardClass || 'NEUTRAL'] = (classCounts[c.cardClass || 'NEUTRAL'] || 0) + 1;
const typeCounts = {}; for (const c of gameCards) typeCounts[c.type] = (typeCounts[c.type] || 0) + 1;

const now = new Date();
const updatedAt = now.toISOString();
const autoUpdate = {
  enabled: true, schedule: 'Windows 计划任务 + GitHub Actions 每日自动运行',
  script: 'scripts/v5-hs-ladder.mjs', wrapper: 'scripts/v5-auto-update.ps1',
  sources: ['https://www.vicioussyndicate.com/', 'https://api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json'],
};
const stats = {
  source: 'Vicious Syndicate Data Reaper 实时天梯周报（自动爬取）+ HearthSim / HearthstoneJSON 全卡数据',
  github: 'https://github.com/HearthSim/hs-data',
  importedAt: updatedAt,
  rawCollectible: raw.length, playableCards: gameCards.length, catalogCount: catalog.length,
  typeCounts, classCounts, setCounts,
  envDeckCount: finalDecks.length, eraCount: 2, envDecksByFormat: byFormat, decksByClass: byClass,
  translationStats,
  ladder: {
    source: 'Vicious Syndicate Data Reaper', updatedAt,
    reports: { standard: reports.standard, wild: reports.wild },
    deckCount: finalDecks.length, byFormat, byClass, autoUpdate,
  },
};
const env = {
  source: stats.source, importedAt: updatedAt, updatedAt, autoUpdate,
  eras: [{ id: 'standard', name: '标准天梯', format: 'standard' }, { id: 'wild', name: '狂野天梯', format: 'wild' }],
  reports: { standard: reports.standard, wild: reports.wild },
  heroesMap: HS_CLASS_TO_HERO, classesCn: HS_CLASS_CN,
  decks: finalDecks, cards: translated, stats,
};
const meta = {
  updatedAt, source: env.source, autoUpdate,
  reports: { standard: reports.standard, wild: reports.wild },
  deckCount: finalDecks.length, byFormat, byClass,
};
const ladderLite = {
  ...meta,
  decks: finalDecks.map((d) => ({
    id: d.id, rank: d.rank, name: d.name, nameEn: d.nameEn, format: d.format, hsClass: d.hsClass, hsClassCn: d.hsClassCn, heroId: d.heroId,
    archetype: d.archetype, avgCost: d.avgCost, cardCount: d.cardCount, uniqueCards: d.uniqueCards,
    reportId: d.reportId, reportTitle: d.reportTitle, reportUrl: d.reportUrl, publishedAt: d.publishedAt, sourceUrl: d.sourceUrl, deckstring: d.deckstring,
    cards: d.deck.reduce((m, id) => { m[id] = (m[id] || 0) + 1; return m; }, {}),
  })),
};
const dataJs = `// AUTO-GENERATED by scripts/v5-hs-ladder.mjs · ${updatedAt}\n// 实时天梯牌表译制卡牌 + 11 位炉石英雄起始牌组（请勿手改，运行 node scripts/v5-hs-ladder.mjs 重新生成）\nexport const HS_LADDER_META = ${JSON.stringify(meta)};\nexport const HS_CARDS = ${JSON.stringify(translated)};\nexport const HS_STARTERS = ${JSON.stringify(HS_STARTERS)};\nexport default { HS_LADDER_META, HS_CARDS, HS_STARTERS };\n`;

fs.mkdirSync(path.join(ROOT, 'public/v5/hs'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'data/hearthstone'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data/hearthstone/hs-env.json'), JSON.stringify(env));
fs.writeFileSync(ENV_PATH, JSON.stringify(env));
fs.writeFileSync(path.join(ROOT, 'public/v5/hs/catalog.json'), JSON.stringify(catalog));
fs.writeFileSync(path.join(ROOT, 'public/v5/hs/stats.json'), JSON.stringify(stats, null, 2));
fs.writeFileSync(path.join(ROOT, 'public/v5/hs/ladder.json'), JSON.stringify(ladderLite));
fs.writeFileSync(DATA_JS_PATH, dataJs);
fs.writeFileSync(path.join(ROOT, 'data/hearthstone/ladder-raw.json'), JSON.stringify({ updatedAt, reports: { standard: reports.standard, wild: reports.wild }, decks: finalDecks }, null, 1));

log('抓取完成并已写入：');
log(`  env.json ${(fs.statSync(ENV_PATH).size / 1024).toFixed(0)} KB · catalog.json ${(fs.statSync(path.join(ROOT, 'public/v5/hs/catalog.json')).size / 1024).toFixed(0)} KB · hs-ladder-data.js ${(fs.statSync(DATA_JS_PATH).size / 1024).toFixed(0)} KB`);
log(`  译制卡牌 ${translationStats.total} 张（带效果 ${translationStats.parsedEffects}，带关键词 ${translationStats.keywordCards}）`);
log(`  牌组：${finalDecks.length} 套（标准 ${byFormat.standard || 0} / 狂野 ${byFormat.wild || 0}）· 职业分布：${Object.entries(byClass).map(([k, v]) => `${k}${v}`).join(' ')}`);
log('  11 位炉石英雄起始牌组：' + HS_CLASSES.map((c) => `${HS_CLASS_CN[c]}${HS_STARTERS[HS_CLASS_TO_HERO[c]].length}`).join(' '));