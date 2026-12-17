// KAMIDAI v5 · 杀戮尖塔式分支路线地图（每幕 15 层 + Boss，7 列，6 条自下而上的分合路线）
// 规则对齐 StS：首层只出普通战斗；第 9 层固定宝箱；第 15 层固定营火；Boss 唯一；
// 前 5 层不出精英/营火/商店；同一条路线上精英/营火/商店不连续；路径不交叉。

export const MAP_ROWS = 16;          // 0..14 普通层，15 为 Boss 层
export const MAP_COLS = 7;
export const PATH_COUNT = 6;
export const FLOOR_COUNT = 15;

export const NODE_TYPES = {
  monster: { key: 'monster', name: '战斗', glyph: '⚔', color: '#c9b28a' },
  elite: { key: 'elite', name: '精英', glyph: '☠', color: '#e06c5a' },
  event: { key: 'event', name: '未知', glyph: '?', color: '#9fd0e8' },
  shop: { key: 'shop', name: '商店', glyph: '¥', color: '#e8c86a' },
  rest: { key: 'rest', name: '营火', glyph: '♨', color: '#f0a25a' },
  treasure: { key: 'treasure', name: '宝箱', glyph: '▣', color: '#e8c86a' },
  shrine: { key: 'shrine', name: '神龛', glyph: '⛩', color: '#f0a6d8' },
  forge: { key: 'forge', name: '锻造坊', glyph: '⚒', color: '#ffb06a' },
  gamble: { key: 'gamble', name: '赌坊', glyph: '🎲', color: '#b88cff' },
  boss: { key: 'boss', name: '首领', glyph: '✦', color: '#d85a7a' },
};
const SPECIAL_TYPES = new Set(['elite', 'rest', 'shop', 'shrine', 'forge', 'gamble']);

function rngFrom(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ri = (rng, n) => Math.floor(rng() * n);

// 生成 6 条不交叉路径
export function generatePaths(seed) {
  const rng = rngFrom(seed);
  const paths = [];
  for (let p = 0; p < PATH_COUNT; p++) {
    let placed = false;
    for (let attempt = 0; attempt < 60 && !placed; attempt++) {
      const path = [ri(rng, MAP_COLS)];
      let ok = true;
      for (let r = 1; r < FLOOR_COUNT; r++) {
        const cur = path[r - 1];
        const cand = [cur - 1, cur, cur + 1].filter((c) => c >= 0 && c < MAP_COLS);
        // 打乱候选
        for (let i = cand.length - 1; i > 0; i--) { const j = ri(rng, i + 1); [cand[i], cand[j]] = [cand[j], cand[i]]; }
        let chosen = -1;
        for (const c2 of cand) {
          let cross = false;
          for (const prev of paths) {
            const a = prev[r - 1], b = prev[r];
            if ((a < cur && b > c2) || (a > cur && b < c2)) { cross = true; break; }
          }
          if (!cross) { chosen = c2; break; }
        }
        if (chosen < 0) { ok = false; break; }
        path.push(chosen);
      }
      if (ok) { paths.push(path); placed = true; }
    }
    if (!placed) {
      // 兜底：贴着中间走（不与已有路径交叉的直线）
      const c = Math.min(MAP_COLS - 1, p);
      paths.push(Array.from({ length: FLOOR_COUNT }, () => c));
    }
  }
  return paths;
}

export function generateActMap(seed, act = 0) {
  const mixedSeed = (Math.imul((seed >>> 0) + 1, 2654435761) + Math.imul(act + 1, 40503)) >>> 0;
  const rng = rngFrom(mixedSeed ^ 0x9e3779b9);
  const paths = generatePaths(mixedSeed);
  // 收集节点
  const keyOf = (r, c) => `${r}:${c}`;
  const nodeMap = new Map();
  const nodes = [];
  function ensure(r, c) {
    const k = keyOf(r, c);
    if (!nodeMap.has(k)) {
      const n = { id: nodes.length, row: r, col: c, type: null, next: [], prev: [] };
      nodes.push(n); nodeMap.set(k, n);
    }
    return nodeMap.get(k);
  }
  for (const path of paths) for (let r = 0; r < FLOOR_COUNT; r++) ensure(r, path[r]);
  for (const path of paths) {
    for (let r = 1; r < FLOOR_COUNT; r++) {
      const a = ensure(r - 1, path[r - 1]), b = ensure(r, path[r]);
      if (!a.next.includes(b.id)) a.next.push(b.id);
      if (!b.prev.includes(a.id)) b.prev.push(a.id);
    }
  }
  // Boss 节点
  const boss = { id: nodes.length, row: MAP_ROWS - 1, col: 3, type: 'boss', next: [], prev: [] };
  nodes.push(boss);
  for (const n of nodes) {
    if (n.row === FLOOR_COUNT - 1) { n.next.push(boss.id); boss.prev.push(n.id); }
  }
  // 分配房间类型
  const assigned = new Map();
  for (const n of nodes) {
    if (n.row === 0) { n.type = 'monster'; assigned.set(n.id, 'monster'); }
    else if (n.row === 8) { n.type = 'treasure'; assigned.set(n.id, 'treasure'); }
    else if (n.row === FLOOR_COUNT - 1) { n.type = 'rest'; assigned.set(n.id, 'rest'); }
    else if (n.row === MAP_ROWS - 1) { n.type = 'boss'; assigned.set(n.id, 'boss'); }
  }
  function allowedTypes(row) {
    if (row < 5) return [['monster', 58], ['event', 42]]; // 前 5 层只有普通战斗与未知
    if (row === 13) return [['monster', 34], ['event', 18], ['shop', 13], ['rest', 10], ['shrine', 8], ['forge', 9], ['gamble', 8]]; // Boss 前一层不出精英
    if (row === 14) return [['rest', 100]];
    return [['monster', 32], ['event', 18], ['elite', 13], ['rest', 8], ['shop', 9], ['shrine', 6], ['forge', 7], ['gamble', 5]];
  }
  function conflicts(node, type) {
    if (!SPECIAL_TYPES.has(type)) return false;
    for (const pid of node.prev) { const p = nodes[pid]; if (p.type === type || (type === 'rest' && p.type === 'rest')) return true; }
    return false;
  }
  // 按行分配，让相邻已分配节点的约束生效
  for (let r = 1; r < MAP_ROWS; r++) {
    const rowNodes = nodes.filter((n) => n.row === r && !n.type);
    if (!rowNodes.length) continue;
    const table = allowedTypes(r);
    const total = table.reduce((s, [, w]) => s + w, 0);
    for (const n of rowNodes) {
      let type = 'monster';
      for (let tries = 0; tries < 24; tries++) {
        let roll = rng() * total;
        let pick = table[0][0];
        for (const [t, w] of table) { if (roll < w) { pick = t; break; } roll -= w; }
        if (!conflicts(n, pick)) {
          // 也避免与已分配的子节点冲突（同类型特殊节点不相邻）
          const childConflict = SPECIAL_TYPES.has(pick) && n.next.some((cid) => nodes[cid].type === pick);
          if (!childConflict) { type = pick; break; }
        }
      }
      n.type = type;
      assigned.set(n.id, type);
    }
  }
  // 整理输出
  for (const n of nodes) { n.next = [...new Set(n.next)].sort((a, b) => a - b); n.prev = [...new Set(n.prev)].sort((a, b) => a - b); }
  const byRow = Array.from({ length: MAP_ROWS }, () => []);
  for (const n of nodes) byRow[n.row].push(n.id);
  return { act, seed: mixedSeed, rows: MAP_ROWS, cols: MAP_COLS, nodes, byRow, boss: boss.id, start: byRow[0].slice() };
}

export function validateActMap(map) {
  const errs = [];
  const { nodes, byRow, boss } = map;
  if (!nodes || !byRow) return ['empty map'];
  if (byRow.length !== MAP_ROWS) errs.push('rows != ' + MAP_ROWS);
  for (let r = 0; r < MAP_ROWS; r++) if (!byRow[r] || !byRow[r].length) errs.push('empty row ' + r);
  if (byRow[MAP_ROWS - 1].length !== 1) errs.push('boss row must have 1 node');
  for (const n of nodes) {
    if (n.type === 'boss' && n.id !== boss) errs.push('unexpected boss');
    for (const t of n.next) {
      const c = nodes[t];
      if (!c) { errs.push('dangling edge ' + n.id + '->' + t); continue; }
      if (c.row !== n.row + 1) errs.push(`edge skips row ${n.id}(${n.row})->${t}(${c.row})`);
      // Boss 在正中，所有 Boss 入口都汇聚过去，不受「相邻列」限制
      if (c.type !== 'boss' && Math.abs(c.col - n.col) > 1) errs.push(`edge too wide ${n.id}->${t}`);
    }
    if (n.row < MAP_ROWS - 1 && !n.next.length) errs.push('dead end ' + n.id);
    if (n.row > 0 && !n.prev.length) errs.push('unreachable ' + n.id);
  }
  // 可达性
  const seen = new Set(byRow[0]);
  const stack = [...byRow[0]];
  while (stack.length) { const id = stack.pop(); for (const t of nodes[id].next) if (!seen.has(t)) { seen.add(t); stack.push(t); } }
  if (seen.size !== nodes.length) errs.push(`not all reachable: ${seen.size}/${nodes.length}`);
  for (const id of byRow[0]) if (nodes[id].type !== 'monster') errs.push('row0 must be monster');
  for (const id of byRow[8]) if (nodes[id].type !== 'treasure') errs.push('row8 must be treasure');
  for (const id of byRow[FLOOR_COUNT - 1]) if (nodes[id].type !== 'rest') errs.push('row14 must be rest');
  for (const n of nodes) {
    if (['elite', 'rest', 'shop', 'shrine', 'forge', 'gamble'].includes(n.type) && n.row < 5) errs.push(`special too early row ${n.row}: ${n.type}`);
    if (n.type === 'elite' && n.row === 13) errs.push('elite at row 13');
    if (['elite', 'rest', 'shop', 'shrine', 'forge', 'gamble'].includes(n.type)) {
      for (const pid of n.prev) if (nodes[pid].type === n.type) errs.push(`consecutive ${n.type} ${pid}->${n.id}`);
    }
  }
  // 不交叉：两条边 (a->b) 与 (c->d) 位于同一层且 (a-c)*(b-d) < 0
  for (let r = 0; r < MAP_ROWS - 2; r++) { // 最后一层到 Boss 的汇聚边不检查交叉
    const edges = [];
    for (const id of byRow[r]) for (const t of nodes[id].next) if (nodes[t].type !== 'boss') edges.push([nodes[id].col, nodes[t].col]);
    for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
      const [a, b] = edges[i], [c, d] = edges[j];
      if ((a - c) * (b - d) < 0) errs.push(`crossing edges at row ${r}: ${a}->${b} x ${c}->${d}`);
    }
  }
  return errs;
}