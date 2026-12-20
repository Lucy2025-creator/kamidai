// KAMIDAI v7.3 · 精选对局池（showcase pool）
//
// 职责：
//   · 容量上限 SHOWCASE_MAX=1000 的实时滚动精选池；入池按精选分数淘汰最低分旧局；
//   · 每局完整回放落盘到 <root>/replays/<id>.jsonl，索引落盘 <root>/index.json；
//   · 服务启动时从磁盘恢复索引（上限 1000）；
//   · 所有事件入库前再过一遍 sanitizeEvent（隐藏信息掩码），对手手牌/牌库/奥秘 cardId 不允许落盘。
//
// 本模块不直接监听端口；由 monitor-server.mjs 初始化并挂路由，也可被旁路 worker 直接调用写盘。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sanitizeEvent } from './monitor-common.mjs';

export const SHOWCASE_MAX = 1000;

// 精选标签权重（透明、可审计）
export const TAG_WEIGHTS = {
  'close-win': 0.8,      // 险胜（终局血量差 ≤ 5）
  comeback: 1.2,         // 翻盘（我方曾 ≤10 血最终获胜）
  'long-game': 0.5,      // 长局（回合 ≥ 18）
  'high-confidence': 0.4,// 后验置信 ≥ 85% 触发
  'high-entropy': 0.3,   // 卡组分歧高（熵 ≥ 2.0 bits）
  lethal: 0.9,           // 斩杀线 / 场面斩杀
  'secret-game': 0.2,    // 奥秘博弈
  otk: 1.0,              // 一回合斩杀（OTK 启发式）
};

// 注意：enemyDeck 只存牌组名（公开标签），对手真实 30 张牌表属于隐藏信息，不得进入 meta/events。
const FORBIDDEN_META_KEYS = ['truth', 'opponentTruth', 'hidden', 'enemyHand', 'enemySecrets', 'enemyDeckList', 'enemyDeckCards'];

function safeId(id) { return String(id || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80); }

class ShowcasePool {
  constructor(rootDir) {
    this.root = rootDir;
    this.replayDir = path.join(rootDir, 'replays');
    this.indexFile = path.join(rootDir, 'index.json');
    /** @type {Map<string, object>} */
    this.items = new Map();
    /** @type {string[]} 按分数降序（同分新局在前） */
    this.order = [];
    this.listeners = [];
    fs.mkdirSync(this.replayDir, { recursive: true });
  }

  // ---------- 持久化 ----------
  loadFromDisk() {
    this.items.clear();
    this.order = [];
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')); } catch { raw = null; }
    const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    for (const meta of arr) {
      if (!meta || !meta.id) continue;
      const id = safeId(meta.id);
      const replayFile = path.join(this.replayDir, `${id}.jsonl`);
      if (!fs.existsSync(replayFile)) continue; // 索引指向的回放已被清理，跳过
      this.items.set(id, { ...meta, id });
    }
    this.rebuildOrder();
    // 容量兜底：磁盘索引超过上限时按分数淘汰
    while (this.items.size > SHOWCASE_MAX) this.evictLowest();
  }

  rebuildOrder() {
    this.order = [...this.items.keys()].sort((a, b) => {
      const ma = this.items.get(a), mb = this.items.get(b);
      const d = (mb.score || 0) - (ma.score || 0);
      if (d !== 0) return d;
      return String(mb.ts || '').localeCompare(String(ma.ts || ''));
    });
  }

  persistIndex() {
    const arr = this.order.map((id) => this.items.get(id));
    fs.writeFileSync(this.indexFile, JSON.stringify(arr, null, 2), 'utf8');
  }

  // ---------- 评分 ----------
  scoreMeta(meta) {
    if (typeof meta.score === 'number' && Number.isFinite(meta.score)) return meta.score;
    let score = 1.0;
    for (const tag of meta.tags || []) score += TAG_WEIGHTS[tag] || 0;
    // 新鲜度加权：最近 24h 内的局 +0.2，7 天内 +0.1（防止老局长期霸榜）
    const ageMs = Date.now() - new Date(meta.ts || Date.now()).getTime();
    if (ageMs < 24 * 3600 * 1000) score += 0.2;
    else if (ageMs < 7 * 24 * 3600 * 1000) score += 0.1;
    return Number(score.toFixed(4));
  }

  // ---------- 入池 ----------
  evictLowest() {
    const id = this.order[this.order.length - 1];
    if (!id) return null;
    this.items.delete(id);
    this.order.pop();
    const file = path.join(this.replayDir, `${id}.jsonl`);
    try { if (fs.existsSync(file)) fs.rmSync(file); } catch { /* 占用中忽略 */ }
    return id;
  }

  /**
   * 入池一局。
   * @param {object} meta 对局元信息（hero/heroClass/deck/opponentType/winner/turns/steps/tags/...）
   * @param {object[]} events 完整回放事件序列（会被掩码清洗）
   * @returns {{id:string, added:boolean, evicted:string|null, size:number}}
   */
  addGame(meta, events = []) {
    const id = safeId(meta.id || crypto.randomUUID());
    const cleanMeta = {};
    for (const [k, v] of Object.entries(meta || {})) {
      if (FORBIDDEN_META_KEYS.includes(k)) continue;
      cleanMeta[k] = v;
    }
    cleanMeta.id = id;
    cleanMeta.ts = cleanMeta.ts || new Date().toISOString();
    cleanMeta.tags = Array.isArray(cleanMeta.tags) ? [...new Set(cleanMeta.tags)] : [];
    cleanMeta.score = this.scoreMeta(cleanMeta);

    // 事件清洗：隐藏字段整段剔除；对手侧掩码由 sanitizeEvent 完成
    const cleanEvents = (Array.isArray(events) ? events : []).map((ev) => sanitizeEvent(ev, { godView: false }));

    // 淘汰规则：未满直接入；已满且新局分数 > 最低分则淘汰最低分旧局；否则拒绝。
    let evicted = null;
    if (this.items.size >= SHOWCASE_MAX) {
      const lowest = this.items.get(this.order[this.order.length - 1]);
      if (cleanMeta.score <= (lowest?.score ?? -Infinity)) {
        return { id, added: false, evicted: null, size: this.items.size };
      }
      evicted = this.evictLowest();
    }
    this.items.set(id, cleanMeta);
    this.rebuildOrder();

    // 回放落盘（jsonl，一行一事件）
    const file = path.join(this.replayDir, `${id}.jsonl`);
    fs.writeFileSync(file, cleanEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    this.persistIndex();

    for (const cb of this.listeners) { try { cb(cleanMeta, 'add'); } catch { /* ignore */ } }
    return { id, added: true, evicted, size: this.items.size };
  }

  onChange(cb) { this.listeners.push(cb); }

  // ---------- 查询 ----------
  /**
   * 列表（筛选 + 排序 + 分页）。
   * @param {object} f {hero,class,opponent,result,tag,sort,page,pageSize}
   */
  list(f = {}) {
    let arr = [...this.items.values()];
    const like = (a, b) => String(a || '').toLowerCase().includes(String(b || '').toLowerCase());

    if (f.hero) arr = arr.filter((m) => like(m.playerHero, f.hero) || like(m.enemyHero, f.hero));
    if (f.class) arr = arr.filter((m) => like(m.playerClass, f.class) || like(m.enemyClass, f.class));
    if (f.opponent) arr = arr.filter((m) => like(m.opponentType, f.opponent));
    if (f.result) arr = arr.filter((m) => m.winner === f.result);
    if (f.tag) arr = arr.filter((m) => (m.tags || []).includes(f.tag));

    const sort = f.sort || 'score';
    arr.sort((a, b) => {
      if (sort === 'newest') return String(b.ts || '').localeCompare(String(a.ts || ''));
      if (sort === 'turns') return (b.turns || 0) - (a.turns || 0);
      return (b.score || 0) - (a.score || 0) || String(b.ts || '').localeCompare(String(a.ts || ''));
    });

    const total = arr.length;
    const page = Math.max(1, Number(f.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(f.pageSize) || 20));
    const start = (page - 1) * pageSize;
    const items = arr.slice(start, start + pageSize).map((m) => ({ ...m }));
    return { total, page, pageSize, items };
  }

  /** 读取完整回放；不存在返回 null。 */
  read(id) {
    const sid = safeId(id);
    const meta = this.items.get(sid);
    if (!meta) return null;
    const file = path.join(this.replayDir, `${sid}.jsonl`);
    if (!fs.existsSync(file)) return null;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
    return { meta: { ...meta }, events: lines };
  }

  stats() { return { size: this.items.size, max: SHOWCASE_MAX }; }
}

// 工厂：按 data-dir 初始化并恢复磁盘索引
export function createShowcasePool(dataDir) {
  const pool = new ShowcasePool(path.join(dataDir, 'showcase'));
  pool.loadFromDisk();
  return pool;
}
