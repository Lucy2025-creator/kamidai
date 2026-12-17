// v3 seeded branching map generator (Slay-the-Spire flavoured).
// Pure, deterministic and engine-agnostic: the same (seed, actIdx) always yields the same map.
// Layout: 15 challenge rows + 1 boss row, 7 columns, 6 route strands that merge/split.
// Output nodes use the existing node type ids: battle / elite / event / shop / rest / boss.
// NOTE: integration with the campaign store/map screen is done separately; this module only builds the map.

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

export const MAP_WIDTH = 7;
export const MAP_ROWS = 15; // rows 0..14 are playable; row 15 is the boss
export const MAP_STRANDS = 6;

/**
 * Generate one act map.
 * @param {number|string} seed run seed (or any string)
 * @param {number} actIdx 0..2 (flavour only; affects prefix of the seed)
 * @param {{rows?:number, strands?:number, width?:number}} opts
 * @returns {{seed:number, actIdx:number, rows:number, width:number, nodes:Array, byRow:Array<Array>, startIds:string[], bossId:string, edges:Array<[string,string]>, typeCounts:object}}
 */
export function generateActMap(seed, actIdx = 0, opts = {}) {
  const rows = opts.rows || MAP_ROWS;
  const strands = opts.strands || MAP_STRANDS;
  const width = opts.width || MAP_WIDTH;
  const numericSeed = typeof seed === 'number' ? seed : hashStr(String(seed));
  const rng = mulberry32((numericSeed ^ Math.imul(actIdx + 1, 0x9e3779b1)) >>> 0);
  const nodes = new Map();
  const byRow = Array.from({ length: rows + 1 }, () => []);
  const edges = [];
  const edgeSet = new Set();
  const ensureNode = (row, col) => {
    const id = `r${row}c${col}`;
    if (!nodes.has(id)) {
      const n = { id, row, col, type: 'battle', children: [], parents: [] };
      nodes.set(id, n); byRow[row].push(n);
    }
    return nodes.get(id);
  };
  const addEdge = (a, b) => {
    const k = a.id + '>' + b.id;
    if (edgeSet.has(k)) return;
    edgeSet.add(k); edges.push([a.id, b.id]);
    a.children.push(b.id); b.parents.push(a.id);
  };

  // 6 strands start near the middle and random-walk left/right, merging naturally.
  let cols = [];
  for (let i = 0; i < strands; i++) cols.push(Math.floor(rng() * width));
  // Make sure there are at least 3 starting nodes.
  for (let attempt = 0; attempt < 20 && new Set(cols).size < Math.min(3, width); attempt++) cols[Math.floor(rng() * strands)] = Math.floor(rng() * width);
  let prevNodes = cols.map((c) => ensureNode(0, c));
  for (let r = 1; r < rows; r++) {
    const nextCols = cols.map((c) => {
      const step = rng();
      let nc = c + (step < 0.38 ? -1 : step > 0.62 ? 1 : 0);
      if (nc < 0) nc = 0; if (nc > width - 1) nc = width - 1;
      return nc;
    });
    // keep some branching: occasionally nudge a duplicate strand to a neighbour column
    if (new Set(nextCols).size < 2) nextCols[0] = Math.min(width - 1, nextCols[0] + 1);
    cols = nextCols;
    const nextNodes = cols.map((c) => ensureNode(r, c));
    for (let i = 0; i < strands; i++) addEdge(prevNodes[i], nextNodes[i]);
    prevNodes = nextNodes;
  }
  const boss = ensureNode(rows, Math.floor(width / 2));
  boss.type = 'boss';
  for (const n of byRow[rows - 1]) addEdge(n, boss);

  // Assign node types. The last row before the boss is mostly rest; early rows are mostly battles.
  const counts = { battle: 0, elite: 0, event: 0, shop: 0, rest: 0, boss: 1 };
  for (const n of byRow[0]) { n.type = 'battle'; counts.battle += 1; }
  for (const n of byRow[rows - 1]) { n.type = 'rest'; counts.rest += 1; }
  for (let r = 1; r < rows - 1; r++) {
    for (const n of byRow[r]) {
      const canElite = r >= 5; const canRest = r >= 4; const canShop = r >= 2;
      const weights = [
        ['battle', 0.46],
        ['event', r >= 3 ? 0.22 : 0.3],
        ['elite', canElite ? 0.14 : 0],
        ['rest', canRest ? 0.1 : 0],
        ['shop', canShop ? 0.06 : 0],
      ];
      // avoid adjacent same special types (rest/shop) on an edge
      const neighbours = [...n.parents, ...n.children].map((id) => nodes.get(id)).filter(Boolean);
      let roll = rng() * weights.reduce((a, b) => a + b[1], 0);
      let picked = 'battle';
      for (const [t, w] of weights) { roll -= w; if (roll <= 0) { picked = t; break; } }
      if ((picked === 'rest' || picked === 'shop') && neighbours.some((o) => o.type === picked)) picked = rng() < 0.5 ? 'battle' : 'event';
      // no back-to-back rest/shop on the same row
      if ((picked === 'rest' || picked === 'shop') && byRow[r].some((o) => o.type === picked)) picked = 'battle';
      n.type = picked; counts[picked] += 1;
    }
  }
  // Guarantee at least a couple of elites / events / shops so a map never feels degenerate.
  const findCandidates = (rowFrom, rowTo, wanted, fallback) => {
    const cs = [];
    for (let r = rowFrom; r <= rowTo; r++) for (const n of byRow[r]) if (n.type === fallback) cs.push(n);
    return cs;
  };
  const upgrade = (type, min, from, to) => {
    if (counts[type] >= min) return;
    const cands = findCandidates(from, to, type, 'battle');
    for (const n of cands) {
      if (counts[type] >= min) break;
      n.type = type; counts.battle -= 1; counts[type] += 1;
    }
  };
  upgrade('elite', 2, 5, rows - 3);
  upgrade('event', 4, 1, rows - 2);
  upgrade('shop', 2, 2, rows - 2);
  upgrade('rest', 3, 4, rows - 3);

  for (const row of byRow) row.sort((a, b) => a.col - b.col);
  const flat = [...nodes.values()];
  const typeCounts = { ...counts };
  return {
    seed: numericSeed, actIdx, rows: rows + 1, width, nodes: flat, byRow,
    startIds: byRow[0].map((n) => n.id), bossId: boss.id, edges, typeCounts,
  };
}

/** Convenience for the campaign screen: outgoing choices of a node. */
export function mapChoices(map, nodeId) {
  const n = map?.nodes?.find((x) => x.id === nodeId);
  if (!n) return [];
  return n.children.map((id) => map.nodes.find((x) => x.id === id)).filter(Boolean);
}

/** Structural validity check (used by tests and route tooling). */
export function validateMap(map) {
  const errors = [];
  if (!map || !Array.isArray(map.nodes) || !map.nodes.length) return { ok: false, errors: ['empty map'] };
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  for (const n of map.nodes) {
    for (const c of n.children) if (!byId.has(c)) errors.push(`${n.id} has missing child ${c}`);
    for (const p of n.parents) if (!byId.has(p)) errors.push(`${n.id} has missing parent ${p}`);
    if (n.row > 0 && !n.parents.length) errors.push(`${n.id} unreachable (no parents)`);
    if (n.row < map.rows - 1 && !n.children.length) errors.push(`${n.id} dead end`);
  }
  const boss = byId.get(map.bossId);
  if (!boss || boss.type !== 'boss') errors.push('missing boss');
  // every node must be able to reach the boss / be reachable from a start
  const reach = new Set(map.startIds);
  const q = [...map.startIds];
  while (q.length) { const id = q.pop(); const n = byId.get(id); if (!n) continue; for (const c of n.children) if (!reach.has(c)) { reach.add(c); q.push(c); } }
  if (reach.size !== map.nodes.length) errors.push(`only ${reach.size}/${map.nodes.length} nodes reachable from starts`);
  return { ok: errors.length === 0, errors };
}
