// Seeded branching campaign model (v3): pure, Node-testable campaign state helpers shared by the store and screens.
// The campaign uses per-act seeded maps from mapgen.js. A run stores:
//   seedText      canonical seed string the player entered (or a random one) — shown in the UI
//   seed          numeric seed derived from seedText, used for enemy / battle RNG (stable across sessions)
//   actIdx        0..2 current chapter
//   actMaps       { [actIdx]: map } seeded branching maps generated with generateActMap(seedText, actIdx)
//   currentNodeId id of the last completed node in this act (null = at the start of the act)
//   currentNode   always present: the last completed node, or a virtual start node whose `children` are the
//                 available next node ids (so `run.currentNode.children` is always the next-choice list)
//   nodeHistory   [{ actIdx, nodeId, row, col, floorIdx(row), type, win, ... }]
//   floorIdx      legacy mirror of progress (next row index, 0-based) kept for older UI code
//   ease, routeProof  route verification result for the current act (see route.js)
// Old floor-pattern runs (save version <= 4) are reset by migrateCampaignProfile(); collection/currencies are kept.
import { HEROES, NODE_INFO, starterDeck, relicBonus, rollCardReward, randomRelic, mulberry, hashSeed } from './content.js';
import { generateActMap, validateMap } from './mapgen.js';
import { ensureActRoute } from './route.js';

export const CAMPAIGN_SAVE_VERSION = 5;
export const ACT_COUNT = 3;
export const ACT_START_NODE_ID = 'act-start';
export const MAX_SEED_LENGTH = 32;
const BATTLE_TYPES = new Set(['battle', 'elite', 'boss']);
const RUN_PHASES = new Set(['map', 'battle', 'reward', 'defeat', 'victory']);
const SEED_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Trim/canonicalize a player-entered seed. Empty means "random". */
export function canonicalSeed(input) {
  if (input == null) return '';
  return String(input).trim().replace(/\s+/g, ' ').slice(0, MAX_SEED_LENGTH);
}

/** Generate a friendly random seed (8 base32-ish chars, no ambiguous 0/O/1/I). */
export function randomSeedText() {
  let out = '';
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint32Array(8);
      crypto.getRandomValues(arr);
      for (let i = 0; i < 8; i++) out += SEED_ALPHABET[arr[i] % SEED_ALPHABET.length];
      return out;
    }
  } catch (e) { /* fall through to Math.random */ }
  for (let i = 0; i < 8; i++) out += SEED_ALPHABET[Math.floor(Math.random() * SEED_ALPHABET.length)];
  return out;
}

export function defaultCampaignState() {
  return { run: null, clears: 0, bestAct: 0, lastSummary: null };
}

/**
 * Validate/repair a stored act map (e.g. after JSON persistence, where byRow no longer shares node references).
 * Returns a normalized map (new wrapper, same node objects) or null when unusable.
 */
export function repairActMap(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes) || !raw.nodes.length || !raw.bossId) return null;
  const nodes = raw.nodes;
  const byId = new Map();
  for (const n of nodes) {
    if (!n || typeof n.id !== 'string' || byId.has(n.id)) return null;
    if (!Number.isFinite(Number(n.row)) || !Number.isFinite(Number(n.col))) return null;
    n.row = Number(n.row); n.col = Number(n.col);
    if (!Array.isArray(n.children)) n.children = [];
    if (!Array.isArray(n.parents)) n.parents = [];
    byId.set(n.id, n);
  }
  // Rebuild adjacency from `edges` if a persisted map lost its per-node child/parent arrays.
  if (Array.isArray(raw.edges) && raw.edges.length) {
    const missing = nodes.some((n) => !n.children.length && !n.parents.length) && raw.edges.length > 0;
    const edgeConsistent = raw.edges.every(([a, b]) => byId.has(a) && byId.has(b));
    if (missing && edgeConsistent) {
      for (const n of nodes) { n.children = []; n.parents = []; }
      for (const [a, b] of raw.edges) { byId.get(a).children.push(b); byId.get(b).parents.push(a); }
    }
  }
  const rows = Math.max(1, Number(raw.rows) || (Math.max(...nodes.map((n) => n.row)) + 1));
  const byRow = Array.from({ length: rows }, () => []);
  for (const n of nodes) if (n.row >= 0 && n.row < rows) byRow[n.row].push(n);
  for (const row of byRow) row.sort((a, b) => a.col - b.col);
  const width = Math.max(1, Number(raw.width) || 7);
  const map = {
    ...raw, seed: raw.seed, actIdx: raw.actIdx, rows, width, nodes, byRow,
    startIds: Array.isArray(raw.startIds) && raw.startIds.length ? raw.startIds.slice() : byRow[0].map((n) => n.id),
  };
  const v = validateMap(map);
  if (!v.ok) return null;
  return map;
}

function seedForMaps(run) {
  return canonicalSeed(run.seedText) || (run.seed != null ? String(run.seed) : '');
}

/** Read-only accessor for a run's current act map (repairs/regenerates without relying on stored references). */
export function getRunMap(run) {
  if (!run) return null;
  const actIdx = clamp(Math.floor(Number(run.actIdx) || 0), 0, ACT_COUNT - 1);
  const raw = run.actMaps && run.actMaps[actIdx];
  const repaired = raw ? repairActMap(raw) : null;
  if (repaired) return repaired;
  return generateActMap(seedForMaps(run), actIdx);
}

/** Start-of-act virtual node / last completed node; `children` are always the available next node ids. */
export function getCurrentNode(run, map = null) {
  if (!run) return null;
  const m = map || getRunMap(run);
  if (!m) return null;
  if (run.currentNodeId) {
    const n = m.nodes.find((x) => x.id === run.currentNodeId);
    if (n) return n;
  }
  return { id: ACT_START_NODE_ID, type: 'start', row: -1, col: -1, children: m.startIds.slice(), parents: [] };
}

/** Nodes the player can choose next (children of the current node). */
export function getCampaignChoices(run, map = null) {
  if (!run) return [];
  const m = map || getRunMap(run);
  const cur = getCurrentNode(run, m);
  if (!m || !cur) return [];
  return (cur.children || []).map((id) => m.nodes.find((n) => n.id === id)).filter(Boolean);
}

/**
 * Re-sync derived fields on a run in place (fast, no simulation): ensure the act map exists, currentNode is valid
 * and reflects the map, legacy floorIdx/path mirrors are current. Called after every profile mutation.
 */
export function syncCampaignRun(run) {
  if (!run || typeof run !== 'object') return null;
  run.seedText = canonicalSeed(run.seedText || (run.seed != null ? String(run.seed) : '')) || randomSeedText();
  if (run.seed == null || !Number.isFinite(Number(run.seed))) run.seed = hashSeed(run.seedText) >>> 0;
  else run.seed = Number(run.seed);
  run.actIdx = clamp(Math.floor(Number(run.actIdx) || 0), 0, ACT_COUNT - 1);
  if (!run.actMaps || typeof run.actMaps !== 'object' || Array.isArray(run.actMaps)) run.actMaps = {};
  let map = repairActMap(run.actMaps[run.actIdx]);
  if (!map) map = generateActMap(run.seedText, run.actIdx);
  run.actMaps[run.actIdx] = map;
  if (!Array.isArray(run.nodeHistory)) run.nodeHistory = [];
  if (!Array.isArray(run.path)) run.path = [];
  if (!Array.isArray(run.deck)) run.deck = starterDeck(run.heroId).map((d) => ({ ...d }));
  if (!Array.isArray(run.relics)) run.relics = [];
  const maxHp = Number(run.maxHp);
  if (!Number.isFinite(maxHp) || maxHp <= 0) run.maxHp = 80;
  run.hp = clamp(Number.isFinite(Number(run.hp)) ? Number(run.hp) : run.maxHp, 0, run.maxHp);

  const node = run.currentNodeId ? map.nodes.find((n) => n.id === run.currentNodeId) : null;
  run.currentNodeId = node ? node.id : null;
  run.currentNode = node
    ? { id: node.id, row: node.row, col: node.col, type: node.type, children: node.children.slice(), parents: node.parents.slice() }
    : { id: ACT_START_NODE_ID, type: 'start', row: -1, col: -1, children: map.startIds.slice(), parents: [] };
  const active = run.activeNodeId ? map.nodes.find((n) => n.id === run.activeNodeId) : null;
  if (active) {
    run.activeNode = { id: active.id, row: active.row, col: active.col, type: active.type, children: active.children.slice(), parents: active.parents.slice() };
  } else {
    run.activeNodeId = null; run.activeNode = null;
  }
  const ids = new Set(map.nodes.map((n) => n.id));
  run.path = run.nodeHistory.filter((h) => h && h.win && h.actIdx === run.actIdx && h.nodeId && ids.has(h.nodeId)).map((h) => h.nodeId);
  // Legacy mirror: index of the next row to decide on (0-based, like the old floorIdx).
  run.floorIdx = node ? Math.min(map.rows - 1, node.row + 1) : 0;
  return run;
}

/** Create a brand new campaign run with a seeded act-0 map and a verified (or doomed) route proof. */
export function newRun(heroId, seedText = null, opts = {}) {
  const hero = HEROES[heroId];
  if (!hero) return null;
  const canonical = canonicalSeed(seedText) || randomSeedText();
  const relics = [hero.starterRelic];
  const bonus = relicBonus(relics);
  const maxHp = 80 + bonus.maxHp;
  const startDeck = starterDeck(heroId).map((d) => ({ ...d }));
  const run = {
    id: opts.id != null ? opts.id : Date.now(), heroId,
    seedText: canonical, seed: hashSeed(canonical) >>> 0,
    actIdx: 0, actMaps: {}, currentNodeId: null, currentNode: null, activeNodeId: null, activeNode: null,
    floorIdx: 0, hp: maxHp, maxHp, deck: startDeck, relics, path: [], phase: 'map', pending: null,
    startedAt: opts.now != null ? opts.now : Date.now(), nodeHistory: [], ease: 0, routeProof: null,
  };
  syncCampaignRun(run);
  const proof = ensureActRoute(run, opts.routeOpts || {});
  run.ease = proof.ease || 0;
  run.routeProof = proof;
  return run;
}

/** Full normalization for a loaded/stored run (v5). Returns null when the run is unusable. */
export function normalizeCampaignRun(raw, { ensureProof = true } = {}) {
  if (!raw || typeof raw !== 'object' || !raw.heroId || !HEROES[raw.heroId]) return null;
  const run = raw;
  run.seedText = canonicalSeed(run.seedText || (run.seed != null ? String(run.seed) : '')) || randomSeedText();
  if (run.seed == null || !Number.isFinite(Number(run.seed))) run.seed = hashSeed(run.seedText) >>> 0;
  run.actIdx = clamp(Math.floor(Number(run.actIdx) || 0), 0, ACT_COUNT - 1);
  run.maxHp = Math.max(1, Number(run.maxHp) || 80);
  run.hp = clamp(Number.isFinite(Number(run.hp)) ? Number(run.hp) : run.maxHp, 0, run.maxHp);
  if (!Array.isArray(run.deck) || !run.deck.length) run.deck = starterDeck(run.heroId).map((d) => ({ ...d }));
  run.deck = run.deck.filter((d) => d && d.cardId);
  if (!Array.isArray(run.relics) || !run.relics.length) run.relics = [HEROES[run.heroId].starterRelic];
  run.relics = run.relics.filter(Boolean);
  if (!Array.isArray(run.nodeHistory)) run.nodeHistory = [];
  if (!run.pending || typeof run.pending !== 'object') run.pending = null;
  if (!RUN_PHASES.has(run.phase)) run.phase = 'map';
  if (run.phase === 'battle') { run.phase = 'map'; run.activeNodeId = null; run.activeNode = null; }
  if (!run.actMaps || typeof run.actMaps !== 'object' || Array.isArray(run.actMaps)) run.actMaps = {};
  syncCampaignRun(run);
  if (!run.routeProof && ensureProof && run.phase !== 'victory' && run.phase !== 'defeat') {
    try {
      const proof = ensureActRoute(run);
      run.ease = proof.ease || 0;
      run.routeProof = proof;
    } catch (e) {
      run.ease = 0;
      run.routeProof = { verified: false, unsolvable: false, doomed: false, ease: 0, path: [], nodeIds: [], nodes: [], actIdx: run.actIdx, seedText: run.seedText, sims: 0, reason: '路线推演失败' };
    }
  }
  run.ease = run.ease != null ? Number(run.ease) || 0 : (run.routeProof?.ease || 0);
  return run;
}

/**
 * Migrate save versions <= 4 (v2/v3/v4 floor-pattern campaign) to the seeded-map model: reset only the active
 * campaign run; collection, currencies, achievements, ranked and other profile fields stay intact.
 * For v5 saves, repair the stored run (phase 'battle' → back to map, map/current-node re-sync).
 */
export function migrateCampaignProfile(p) {
  if (!p || typeof p !== 'object') return p;
  const rawVersion = Number(p.version);
  const legacy = !Number.isFinite(rawVersion) || rawVersion <= 4;
  if (legacy) {
    p.version = 5;
    p.campaign = { ...defaultCampaignState(), ...(p.campaign && typeof p.campaign === 'object' ? p.campaign : {}), run: null };
    return p;
  }
  p.version = Math.max(5, rawVersion);
  p.campaign = { ...defaultCampaignState(), ...(p.campaign && typeof p.campaign === 'object' ? p.campaign : {}) };
  if (p.campaign.run) {
    let normalized = null;
    try { normalized = normalizeCampaignRun(p.campaign.run); } catch (e) { normalized = null; }
    p.campaign.run = normalized;
  }
  return p;
}

// ---------------- node transitions (pure; used by the store and tests) ----------------

/** Commit the choice of a battle/elite/boss node: enters phase 'battle', remembers the active node. */
export function startCampaignBattleNode(run, nodeId) {
  if (!run) return null;
  const map = getRunMap(run);
  const choices = getCampaignChoices(run, map);
  const node = choices.find((n) => n.id === nodeId);
  if (!node || !BATTLE_TYPES.has(node.type)) return null;
  run.phase = 'battle';
  run.activeNodeId = node.id;
  run.activeNode = { id: node.id, row: node.row, col: node.col, type: node.type, children: node.children.slice(), parents: node.parents.slice() };
  return { ...node, children: node.children.slice(), parents: node.parents.slice() };
}

/** Complete an event/shop/rest node: records history, moves the current position to it, back to 'map'. */
export function completeCampaignNode(run, nodeId, type, extra = null) {
  if (!run) return null;
  const map = getRunMap(run);
  const choices = getCampaignChoices(run, map);
  const node = choices.find((n) => n.id === nodeId);
  if (!node) return null;
  run.nodeHistory = Array.isArray(run.nodeHistory) ? run.nodeHistory : [];
  run.nodeHistory.push({
    ...(extra && typeof extra === 'object' ? extra : {}),
    actIdx: run.actIdx, nodeId: node.id, row: node.row, col: node.col, floorIdx: node.row,
    type: type || node.type, nodeType: node.type, win: true,
  });
  run.currentNodeId = node.id;
  run.activeNodeId = null; run.activeNode = null;
  run.phase = 'map'; run.pending = null;
  syncCampaignRun(run);
  return { ...node, children: node.children.slice(), parents: node.parents.slice() };
}

/**
 * Settle a campaign battle on a profile draft: hp, jade, stats, history, rewards / defeat summary.
 * `opts`: { meta, win, playerHp, now?, rng? }. `meta` is the battle launch meta ({ node:{id,row,col,type}, rewardJade,
 * bonusJade, label, ... }). Returns the outcome object consumed by the battle screen.
 */
export function applyCampaignBattleResult(draft, opts = {}) {
  if (!draft) return { error: '档案不存在' };
  if (!draft.campaign) draft.campaign = defaultCampaignState();
  const run = draft.campaign.run;
  if (!run) return { error: '没有进行中的远征' };
  if (!draft.stats) draft.stats = {};
  const stats = draft.stats;
  const meta = opts.meta || {};
  const now = opts.now != null ? opts.now : Date.now();
  const map = getRunMap(run);
  const metaNode = meta.node || {};
  const nodeId = metaNode.id || meta.nodeId || run.activeNodeId || null;
  const mapNode = nodeId ? map.nodes.find((n) => n.id === nodeId) : null;
  const nodeType = metaNode.type || meta.nodeType || mapNode?.type || run.activeNode?.type || 'battle';
  const row = mapNode ? mapNode.row : (Number.isFinite(Number(metaNode.row)) ? Number(metaNode.row) : (Number.isFinite(Number(meta.floorIdx)) ? Number(meta.floorIdx) : 0));
  const col = mapNode ? mapNode.col : (Number.isFinite(Number(metaNode.col)) ? Number(metaNode.col) : 0);
  const node = { id: mapNode ? mapNode.id : nodeId, row, col, type: nodeType };
  const label = meta.label || NODE_INFO[nodeType]?.name || nodeType;
  run.phase = 'map';
  run.activeNodeId = null; run.activeNode = null;

  if (opts.win) {
    const php = Number(opts.playerHp);
    run.hp = Math.max(1, Math.min(run.maxHp, Number.isFinite(php) ? php : (run.hp || 1)));
    const jadeGained = (Number(meta.rewardJade) || 45) + (Number(meta.bonusJade) || 0);
    draft.jade = (Number(draft.jade) || 0) + jadeGained;
    if (node.type === 'boss') {
      stats.actsCleared = Math.max(stats.actsCleared || 0, Math.min(3, run.actIdx + 1));
      draft.campaign.bestAct = Math.max(draft.campaign.bestAct || 0, run.actIdx + 1);
      stats.bossWins = (stats.bossWins || 0) + 1;
    }
    if (node.type === 'elite') stats.eliteWins = (stats.eliteWins || 0) + 1;
    run.nodeHistory = Array.isArray(run.nodeHistory) ? run.nodeHistory : [];
    run.nodeHistory.push({ actIdx: run.actIdx, nodeId: node.id, row: node.row, col: node.col, floorIdx: node.row, type: node.type, win: true });
    if (node.id) run.currentNodeId = node.id;
    const rng = typeof opts.rng === 'function'
      ? opts.rng
      : mulberry(((hashSeed(`${run.seedText || run.seed}:${run.actIdx}:${node.id || 'node'}:${now}`) + now) % 2147483647) >>> 0);
    const cardChoices = rollCardReward(run.heroId, rng, { count: 3, elite: node.type === 'elite', boss: node.type === 'boss', collection: draft.collection });
    let relicReward = null;
    if (node.type === 'elite' || node.type === 'boss') {
      const r = randomRelic(rng, (x) => x.rarity <= (node.type === 'boss' ? 3 : 2), run.relics);
      if (r) relicReward = r.id;
    }
    const packReward = node.type === 'boss' ? (1 + Math.floor(run.actIdx / 1)) : 0;
    run.pending = {
      nodeType: node.type, nodeId: node.id, nodeRow: node.row, nodeCol: node.col, label, cardChoices, relicReward,
      packReward, jadeGained, floorIdx: node.row, actIdx: run.actIdx,
    };
    run.phase = 'reward';
    syncCampaignRun(run);
    return { mode: 'campaign', win: true, jadeGained, relicReward, packReward, cardChoices, heroId: run.heroId };
  }

  run.hp = 0;
  run.phase = 'defeat';
  run.nodeHistory = Array.isArray(run.nodeHistory) ? run.nodeHistory : [];
  run.nodeHistory.push({ actIdx: run.actIdx, nodeId: node.id, row: node.row, col: node.col, floorIdx: node.row, type: node.type, win: false });
  draft.campaign.lastSummary = {
    actIdx: run.actIdx, nodeId: node.id, row: node.row, floorIdx: node.row, heroId: run.heroId,
    floorReached: node.row, actReached: run.actIdx, seedText: run.seedText, at: now,
  };
  syncCampaignRun(run);
  return { mode: 'campaign', win: false, jadeGained: 0 };
}

/**
 * Claim the pending reward on a profile draft (card optional → +15 jade), then advance:
 *  - non-boss: back to 'map' with the battle node as current position
 *  - boss of act 0/1: actIdx+1, fresh seeded map, chapter shelter (≥45% maxHp), new route proof
 *  - boss of act 2: phase 'victory' (store's finishCampaignRun clears the run afterwards)
 */
export function claimCampaignReward(draft, cardId) {
  if (!draft || !draft.campaign) return null;
  const run = draft.campaign.run;
  if (!run || !run.pending) return null;
  const pending = run.pending;
  if (cardId) {
    const choice = (pending.cardChoices || []).find((c) => c.cardId === cardId);
    if (choice) run.deck.push({ cardId: choice.cardId, upgraded: !!choice.upgraded });
  } else {
    draft.jade = (Number(draft.jade) || 0) + 15;
  }
  if (pending.relicReward) {
    const rid = pending.relicReward;
    if (!run.relics.includes(rid)) {
      run.relics.push(rid);
      const bonus = relicBonus([rid]);
      if (bonus.maxHp > 0) { run.maxHp += bonus.maxHp; run.hp = Math.min(run.maxHp, run.hp + bonus.maxHp); }
      if (bonus.bonusPacks > 0) draft.packTickets = (Number(draft.packTickets) || 0) + bonus.bonusPacks;
    }
  }
  if (pending.packReward > 0) draft.packTickets = (Number(draft.packTickets) || 0) + pending.packReward;
  run.pending = null;
  let summary = null;
  const wasBoss = pending.nodeType === 'boss';
  if (wasBoss) {
    if (!draft.stats) draft.stats = {};
    draft.stats.actsCleared = Math.max(draft.stats.actsCleared || 0, Math.min(3, run.actIdx + 1));
    draft.campaign.bestAct = Math.max(draft.campaign.bestAct || 0, run.actIdx + 1);
    if (run.actIdx >= ACT_COUNT - 1) {
      draft.stats.campaignClears = (draft.stats.campaignClears || 0) + 1;
      draft.campaign.clears = (draft.campaign.clears || 0) + 1;
      draft.campaign.lastSummary = { victory: true, heroId: run.heroId, actIdx: run.actIdx, seedText: run.seedText, at: Date.now() };
      run.phase = 'victory';
      summary = { victory: true, heroId: run.heroId };
    } else {
      run.actIdx += 1;
      run.currentNodeId = null;
      run.activeNodeId = null; run.activeNode = null;
      run.phase = 'map';
      run.hp = Math.min(run.maxHp, run.hp + Math.round(run.maxHp * 0.2));
      // Chapter blessing: every new act starts with at least 45% max HP, so the verified route
      // (which assumes conservative play and no reward pickups) is clearable in practice too.
      const blessHp = Math.ceil(run.maxHp * 0.45);
      if (run.hp < blessHp) run.hp = Math.min(run.maxHp, blessHp);
      run.ease = 0; run.routeProof = null;
      syncCampaignRun(run); // generates the new act's seeded map
      const proof = ensureActRoute(run);
      run.ease = proof.ease || 0;
      run.routeProof = proof;
      summary = { actAdvance: true, newAct: run.actIdx, routeProof: proof };
    }
  } else {
    run.phase = 'map';
    summary = { advanced: true };
  }
  syncCampaignRun(run);
  return summary;
}
