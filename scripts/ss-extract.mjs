// KAMIDAI · SoloStone 权威 oracle 卡牌效果规格抽取（第一阶段）
// 解析 third_party/SoloStone/engine/SabberStoneCore/src/CardSets 下递归所有 .cs 的
//   cards.Add("ID", new CardDef(...)) 块（括号深度匹配），抓取块前注释（[ID] Name / Text / PlayReq / GameTag），
// 结构化出 playReqs / entourage / keywords / triggers / tasks，关联 facts 元数据与本地 hs-full-data 条目。
// 输出：data/solostone-effects.json（机器可读，raw 仅存长度+哈希溯源，不入库原始 C#）
// 用法：node scripts/ss-extract.mjs
// 约束：只读 third_party 与 src/v5/hs-full-data.js；不改动 src/v5/*、不跑构建/重任务。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CARDSETS_DIR = path.join(ROOT, 'third_party', 'SoloStone', 'engine', 'SabberStoneCore', 'src', 'CardSets');
const FACTS_JSON = path.join(ROOT, 'third_party', 'SoloStone', 'facts', 'violet-hold-2026-09.json');
const OUT_JSON = path.join(ROOT, 'data', 'solostone-effects.json');

// ---------- 轻量工具 ----------
function walkCs(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkCs(p, out);
    else if (e.name.endsWith('.cs')) out.push(p);
  }
  return out;
}

// 从 cards.Add("ID", 起点做平衡括号，返回块原始文本
function extractBlock(text, addIndex) {
  const parenStart = text.indexOf('(', addIndex);
  if (parenStart < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = parenStart; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return text.slice(addIndex, i + 1); }
  }
  return null;
}

// 回溯连续注释行，解析标题 / Text / PlayReq / GameTag
function parseComments(text, blockStart) {
  const lines = text.slice(0, blockStart).split(/\r?\n/);
  const commentLines = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (t === '') continue; // 空行不阻断，但不收集
    if (t.startsWith('//')) commentLines.unshift(t);
    else break;
  }
  const res = { title: '', commentName: '', text: '', playReqLines: [], gameTagLines: [], section: '' };
  let section = '';
  for (const raw of commentLines) {
    const line = raw.replace(/^\/\/\s?/, '').trim();
    if (/^\[/.test(line) && /\]/.test(line)) {
      const m = line.match(/^\[([^\]]+)\]\s*(.*)$/);
      res.title = line;
      res.commentName = m ? m[2].replace(/\s*-\s*COST:.*$/, '').trim() : '';
      section = '';
      continue;
    }
    if (/^(Text|PlayReq|GameTag):/i.test(line)) {
      section = line.split(':')[0].toLowerCase();
      if (section === 'text') res.text += line.replace(/^Text:\s*/i, '');
      continue;
    }
    if (/^-{3,}/.test(line)) continue;
    if (section === 'text') res.text += ' ' + line;
    else if (section === 'playreq') res.playReqLines.push(line);
    else if (section === 'gametag') res.gameTagLines.push(line);
  }
  // GameTag 解析为 { TAG: value }
  const tags = {};
  for (const l of res.gameTagLines) {
    const m = l.match(/-\s*([A-Za-z0-9_]+)\s*=\s*(-?\d+)/);
    if (m) tags[m[1]] = m[2];
  }
  res.tags = tags;
  return res;
}

const ID_RE = /^[A-Z][A-Z0-9]*_[A-Z0-9]+[a-z]?$/;

// 从参数串里抽字符串 / 数字 / 枚举
function parseArgs(argStr) {
  const strings = [...argStr.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const nums = [...argStr.matchAll(/(?<![A-Za-z0-9_])(-?\d+(?:\.\d+)?)(?![A-Za-z0-9_])/g)].map((m) => m[1]);
  const enums = [...argStr.matchAll(/(EntityType|SummonSide|Race|TriggerSource|SelfCondition|Condition|GameTag|Zone)\.([A-Z_]+)/g)].map((m) => `${m[1]}.${m[2]}`);
  const entity = enums.find((e) => e.startsWith('EntityType.')) || null;
  return { strings, nums, enums, target: entity };
}

// 非任务构造器/包装器，不计入 tasks
const CTOR_DENY = new Set([
  'CardDef', 'Trigger', 'Aura', 'Enchant', 'OngoingEnchant', 'Effect',
  'SelfCondition', 'Condition', 'Power', 'TriggerBuilder', 'ComplexTask',
  'Secret', 'Create', 'True', 'False',
]);

// 扫描块内所有 new XxxTask(...) / ComplexTask.Xxx(...)
function extractTasks(raw) {
  const tasks = [];
  const re = /(?:new\s+|ComplexTask\.)([A-Z][A-Za-z0-9]*)\s*\(/g;
  let m;
  while ((m = re.exec(raw))) {
    const cls = m[1];
    if (CTOR_DENY.has(cls)) continue;
    const complex = raw[m.index] === 'C'; // ComplexTask.
    const parenStart = raw.indexOf('(', m.index + m[0].length - 1);
    if (parenStart < 0) continue;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = parenStart; i < raw.length; i++) {
      const c = raw[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) continue;
    const argStr = raw.slice(parenStart + 1, end);
    const { strings, nums, enums, target } = parseArgs(argStr);
    tasks.push({
      cls,
      complex,
      taskSuffix: cls.endsWith('Task'),
      args: [...strings, ...enums, ...nums].slice(0, 8),
      n: nums.length ? Number(nums[0]) : null,
      target,
    });
  }
  // SpecificTask.Xxx 委托方法引用（无参括号），内部逻辑不可见，原样登记为未知任务
  for (const m of raw.matchAll(/SpecificTask\.([A-Za-z0-9]+)/g)) {
    tasks.push({ cls: m[1], complex: false, delegate: 'SpecificTask', taskSuffix: false, args: [], n: null, target: null });
  }
  return tasks;
}

// 判定 SoloStone 是否真正实现：块内有可提取任务即视为已实现；否则按空壳/InfoCardId/空 Power 归类为 stub
function detectStub(raw, tasks) {
  const noComment = raw.replace(/\/\/[^\n]*/g, '');
  if (tasks.length > 0) return { ssImplemented: true, ssStub: false, ssStubReason: null };
  let reason;
  if (/new CardDef\(\s*\)/.test(noComment)) reason = 'empty CardDef()';
  else if (/InfoCardId\s*=/.test(noComment)) reason = 'InfoCardId-only (TODO/附魔壳)';
  else if (/new Power\s*\{\s*\}/.test(noComment)) reason = 'empty Power {}';
  else reason = 'no Power tasks';
  return { ssImplemented: false, ssStub: true, ssStubReason: reason };
}

function classify(rec, raw) {
  const tags = rec.commentTags;
  const code = raw.replace(/\/\/[^\n]*/g, ''); // 注释掉的 PowerTask/Trigger=null 不计
  const hasDeath = /DeathrattleTask\s*=/.test(code);
  const hasTrigger = /(Trigger\s*=|TriggerBuilder\.|new Trigger\()/.test(code);
  const hasAura = /Aura\s*=/.test(code);
  const hasSecret = /Secret\s*=/.test(code) || tags.SECRET === '1';
  const hasQuest = /Quest\s*=/.test(code) || tags.QUEST === '1' || tags.QUEST_PROGRESS_TOTAL != null;
  const hasWeapon = /WeaponTask\s*\(/.test(code);
  const hasHp = tags.HERO_POWER === '1' || /HERO_POWER/.test(rec.commentTitle || '');
  const hasEnchant = /AddEnchantmentTask/.test(code);
  if (hasDeath) return 'deathrattle';
  if (hasQuest) return 'quest';
  if (hasSecret) return 'secret';
  if (hasAura) return 'aura';
  if (hasTrigger) return 'trigger';
  if (hasWeapon) return 'weapon';
  if (hasHp) return 'hero-power';
  const hasTask = rec.tasks.length > 0;
  if (!hasTask) return Object.keys(tags).length ? 'keyword-only' : 'none';
  if (hasEnchant || /e$/.test(rec.ssId)) return 'enchantment';
  // 注释小节头（如 "MINION - NEUTRAL"）兜底判定 battlecry / spell-script
  const isMinion = /MINION/i.test(rec.commentTitle || '') || tags.CARDTYPE === '3';
  return isMinion ? 'battlecry' : 'spell-script';
}

// ---------- 主流程 ----------
async function main() {
  const files = walkCs(CARDSETS_DIR, []);
  const facts = JSON.parse(fs.readFileSync(FACTS_JSON, 'utf8'));
  const factsById = new Map(facts.cards.map((c) => [c.id, c]));

  // 本地数据映射
  const localMod = await import('../src/v5/hs-full-data.js');
  const local = localMod.default ?? localMod;
  const fullMap = new Map();
  const tokenMap = new Map();
  for (const [key, entry] of Object.entries(local.HS_FULL || {})) {
    if (entry.hsId) fullMap.set(entry.hsId.toUpperCase(), { key, entry, pool: 'full' });
  }
  for (const [key, entry] of Object.entries(local.HS_TOKENS || {})) {
    if (entry.hsId) tokenMap.set(entry.hsId.toUpperCase(), { key, entry, pool: 'tokens' });
  }

  const cards = [];
  const taskFreq = new Map();
  const unmatched = { enchant: [], token: [], other: [] };
  let hitFull = 0, hitTokens = 0, hitNone = 0;

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const re = /cards\.Add\("([^"]+)"/g;
    let m;
    while ((m = re.exec(text))) {
      const ssId = m[1];
      const raw = extractBlock(text, m.index);
      if (!raw) continue;
      const comments = parseComments(text, m.index);
      const factsCard = factsById.get(ssId);

      const tasks = extractTasks(raw);
      for (const t of tasks) taskFreq.set(t.cls, (taskFreq.get(t.cls) || 0) + 1);

      const playReqs = [...raw.matchAll(/PlayReq\.([A-Z_]+)\s*,\s*(-?\d+)/g)].map((x) => ({ req: x[1], value: Number(x[2]) }));
      const triggers = [...new Set([...raw.matchAll(/TriggerType\.([A-Z_]+)/g)].map((x) => x[1]))];
      const keywords = [...new Set([
        ...[...raw.matchAll(/GameTag\.([A-Z_]+)/g)].map((x) => x[1]),
        ...Object.keys(comments.tags),
      ])];
      const linkedIds = [...new Set([...raw.matchAll(/"([^"]+)"/g)].map((x) => x[1]).filter((s) => ID_RE.test(s) && s !== ssId))];

      const upper = ssId.toUpperCase();
      const localHit = fullMap.get(upper) || tokenMap.get(upper) || null;
      let hsKey = null, hsPool = null;
      if (localHit) {
        hsKey = localHit.key;
        hsPool = localHit.pool;
        if (hsPool === 'full') hitFull++; else hitTokens++;
      } else {
        hitNone++;
        if (/e$/.test(ssId)) unmatched.enchant.push(ssId);
        else if (/t$/.test(ssId)) unmatched.token.push(ssId);
        else unmatched.other.push(ssId);
      }

      const rec = {
        ssId,
        dbf: factsCard?.dbf ?? null,
        name: factsCard?.name || comments.commentName || null,
        text: factsCard?.text || comments.text || null,
        file: rel,
        hsKey,
        hsPool,
        kind: '',
        playReqs,
        entourage: linkedIds,
        keywords,
        triggers,
        tasks,
        rawLen: raw.length,
        rawHash: crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12),
      };
      const stub = detectStub(raw, tasks);
      rec.ssImplemented = stub.ssImplemented;
      rec.ssStub = stub.ssStub;
      rec.ssStubReason = stub.ssStubReason;
      rec.commentTags = comments.tags;
      rec.commentTitle = comments.title;
      rec.kind = classify(rec, raw);
      delete rec.commentTags;
      delete rec.commentTitle;
      cards.push(rec);
    }
  }

  const topTasks = [...taskFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60);
  const suffixDist = {};
  for (const c of cards) {
    const last = /[0-9]/.test(c.ssId.slice(-1)) ? 'digit' : c.ssId.slice(-1);
    suffixDist[last] = (suffixDist[last] || 0) + 1;
  }

  const out = {
    meta: {
      schema: 'kamidai-solostone-effects/v1',
      generatedAt: new Date().toISOString(),
      source: 'third_party/SoloStone/engine/SabberStoneCore/src/CardSets (AGPL, 不入库)',
      facts: 'third_party/SoloStone/facts/violet-hold-2026-09.json',
      totalCards: cards.length,
      sourceFiles: files.length,
      localMatchedFull: hitFull,
      localMatchedTokens: hitTokens,
      localUnmatched: hitNone,
      unmatchedBreakdown: {
        enchantmentEndingE: unmatched.enchant.length,
        tokenEndingT: unmatched.token.length,
        other: unmatched.other.length,
        otherSample: unmatched.other.slice(0, 30),
      },
      suffixDist,
      taskClassTop60: topTasks.map(([cls, count]) => ({ cls, count })),
      ssImplemented: cards.filter((c) => c.ssImplemented).length,
      ssStub: cards.filter((c) => c.ssStub).length,
      note: 'tasks 为块内全部任务构造（含嵌套条件/旗帜内任务）；n 取首个数字参数，target 取首个 EntityType 枚举；ssStub=SS 未实现（空 CardDef/空 Power/InfoCardId 壳/TODO）；语义映射在 ss-diff.mjs 中完成。',
    },
    cards,
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(out));

  // ---------- 控制台统计 ----------
  console.log(`[ss-extract] 源 .cs 文件: ${files.length}`);
  console.log(`[ss-extract] 卡定义总数: ${cards.length}`);
  console.log(`[ss-extract] 命中本地 HS_FULL: ${hitFull} | HS_TOKENS: ${hitTokens} | 未命中: ${hitNone}`);
  console.log(`[ss-extract] 未命中分类: 附魔(e) ${unmatched.enchant.length} / 衍生物(t) ${unmatched.token.length} / 其他 ${unmatched.other.length}`);
  console.log(`[ss-extract] 其他后缀样本: ${unmatched.other.slice(0, 15).join(', ')}`);
  console.log(`[ss-extract] Task 类频次 Top 20:`);
  for (const [cls, count] of topTasks.slice(0, 20)) console.log(`  ${count.toString().padStart(5)}  ${cls}`);
  const kindDist = {};
  for (const c of cards) kindDist[c.kind] = (kindDist[c.kind] || 0) + 1;
  console.log(`[ss-extract] SS 已实现: ${cards.filter((c) => c.ssImplemented).length} | SS 未实现(stub): ${cards.filter((c) => c.ssStub).length}`);
  console.log(`[ss-extract] kind 分布: ${JSON.stringify(kindDist)}`);
  console.log(`[ss-extract] 输出: ${path.relative(ROOT, OUT_JSON)} (${(fs.statSync(OUT_JSON).size / 1024).toFixed(1)} KB)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
