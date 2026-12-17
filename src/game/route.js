// Campaign route verification for the seeded branching map (v3).
// Before an act starts we simulate whole branches of the act's seeded map with a reference AI (KamiNet "神域" for the
// player) and the real combat engine. If no branch can be cleared, the act's trial difficulty is eased in steps
// (0..8) and re-simulated, so (almost) every generated act has at least one verified-clearing route.
// Rewards (new cards / relics) and events are deliberately ignored in the simulation: only rest healing is assumed.
// That makes the guarantee conservative — taking rewards can only make the real route easier.
//
// Rare exception (explicit product requirement): a deterministic "命定无解 / 命定歧路" flag, derived from a stable
// hash of (seed, actIdx), marks ~1 in 400 acts as intentionally having no guaranteed clearable route. Those acts skip
// auto-ease and simulation entirely and are reported as unsolvable/unverified, while still being playable.
import { createBattle, applyAction, runCombat } from './engine.js';
import { planAITurn } from './ai.js';
import { makeCampaignEnemy, relicMods, HEROES, mulberry, hashSeed } from './content.js';
import { generateActMap } from './mapgen.js';

const TYPE_ORDER = { rest: 0, shop: 1, event: 2, battle: 3, elite: 4, boss: 5 };
export const REST_HEAL_RATIO = 0.45;
const BATTLE_TYPES = new Set(['battle', 'elite', 'boss']);
export const MAX_EASE = 8;

// ---------------- deterministic rare "命定无解" flag ----------------
// P(doomed) = 1 / DOOMED_ODDS = 0.25% (1 in 400) per (seed key, actIdx).
// Exact formula: fnv1a32("kamidai-doomed:" + String(seedText ?? seed) + ":" + actIdx) % 400 === 0
// where fnv1a32 is the `hashSeed` helper in content.js. It is independent of maps, heroes, route simulation,
// validation budgets or any other random source — the same seed + act always gets the same verdict.
export const DOOMED_ODDS = 400;
export const DOOMED_FORMULA = 'hashSeed("kamidai-doomed:" + String(seedText ?? seed) + ":" + actIdx) % 400 === 0';
export const DOOMED_REASON = '命定歧路 · AI 未找到通关路线';

export function doomRoll(seed, actIdx = 0) {
  const key = `kamidai-doomed:${seed == null ? '' : String(seed)}:${actIdx | 0}`;
  return hashSeed(key) % DOOMED_ODDS;
}
export function isDoomedAct(seed, actIdx = 0) {
  return doomRoll(seed, actIdx) === 0;
}

export function simulateCampaignBattle({ heroId, deck, relics, hp, maxHp, actIdx, floorIdx, nodeType, seed, ease = 0, playerLevel = 5 }) {
  // `floorIdx` here is the map row of the node (0..14) or the boss row (15); enemy scaling and battle seed
  // stay byte-for-byte identical to the store's launch construction so a proof matches the real battle.
  const enemy = makeCampaignEnemy(actIdx, floorIdx, nodeType, seed, { ease });
  const battleSeed = seed + floorIdx * 131 + actIdx * 977;
  const state = createBattle({
    seed: battleSeed, kind: 'campaign',
    player: { heroId, leaderName: HEROES[heroId]?.name || '旅人', deck, hp, maxHp, mods: relicMods(relics || []), relics: relics || [] },
    enemy: {
      heroId: enemy.heroId, leaderName: enemy.profile.name, deck: enemy.deck, hp: enemy.hp, maxHp: enemy.hp,
      mods: enemy.mods, bot: { level: enemy.botLevel },
    },
  });
  const rng = mulberry(((battleSeed * 2654435761 + 0x9e3779b9) >>> 0) || 1);
  let guard = 0;
  while (!state.winner && guard++ < 80) {
    if (state.winner) break;
    let plan = [];
    try { plan = planAITurn(state, 'player', playerLevel, { rng }); } catch (e) { plan = []; }
    for (const a of plan) {
      if (state.winner) break;
      if (a.kind === 'end') break;
      const r = applyAction(state, 'player', a, null);
      if (!r.ok) break;
    }
    if (state.winner) break;
    let eplan = [];
    try { eplan = planAITurn(state, 'enemy', enemy.botLevel, { rng }); } catch (e) { eplan = []; }
    for (const a of eplan) {
      if (state.winner) break;
      if (a.kind === 'end') break;
      const r = applyAction(state, 'enemy', a, null);
      if (!r.ok) break;
    }
    if (state.winner) break;
    runCombat(state, null);
  }
  return { winner: state.winner, win: state.winner === 'player', hp: Math.max(0, state.sides.player.hp), enemyHp: Math.max(0, state.sides.enemy.hp), rounds: state.round };
}

function seedKeyFor(run) {
  return run && run.seedText != null && String(run.seedText).length ? String(run.seedText) : String(run?.seed ?? '');
}

/** Resolve the act map used for proofing: the run's stored map when present, otherwise regenerate deterministically. */
function loadActMap(run, actIdx) {
  const stored = run.actMaps && run.actMaps[actIdx];
  if (stored && Array.isArray(stored.nodes) && stored.nodes.length && stored.bossId) {
    const usable = stored.nodes.every((n) => n && Array.isArray(n.children) && Array.isArray(n.parents));
    if (usable) return stored;
  }
  const mapSeed = run.seedText != null && String(run.seedText).length ? run.seedText : run.seed;
  return generateActMap(mapSeed, actIdx);
}

// Static heuristic: the cheapest (fewest battles, most rests) remaining cost from a node to the boss. Used only to
// order children during DFS so the search tries low-battle / rest-heavy routes first.
function buildCostFn(byId) {
  const memo = new Map();
  const visiting = new Set();
  const cost = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const n = byId.get(id);
    if (!n) { visiting.delete(id); return 0; }
    let own = 0;
    if (n.type === 'battle' || n.type === 'boss') own = 1;
    else if (n.type === 'elite') own = 1.6;
    else if (n.type === 'rest') own = -0.8;
    let best = 0;
    const kids = (n.children || []).map((c) => byId.get(c)).filter(Boolean);
    if (kids.length) best = Math.min(...kids.map((k) => cost(k.id)));
    visiting.delete(id);
    const v = own + best;
    memo.set(id, v);
    return v;
  };
  return cost;
}

/**
 * Find a verified route for the current act.
 * `run` is the campaign run (needs heroId, deck, relics, hp, maxHp, actIdx, seed/seedText, actMaps, currentNodeId).
 * Returns a proof:
 *   { ease, path, nodeIds, nodes:[{id,row,col,type}], hpAfter, sims, verified, doomed, unsolvable, actIdx, seedText,
 *     fromNodeId, startNodeIds, reason?, formula?, lastTried? }
 * `path` / `nodeIds` list node ids from the next choice through the boss.
 */
export function ensureActRoute(run, { maxSimsPerEase = 26, maxSimsTotal = 260, playerLevel = 5, maxEase = MAX_EASE } = {}) {
  const actIdx = Math.max(0, Math.min(2, Number(run.actIdx) || 0));
  const seedKey = seedKeyFor(run);
  const map = loadActMap(run, actIdx);
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const base = {
    heroId: run.heroId, deck: (run.deck || []).map((d) => ({ ...d })), relics: (run.relics || []).slice(),
    hp: Math.max(1, Number(run.hp) || 1), maxHp: Math.max(1, Number(run.maxHp) || 1), actIdx, seed: run.seed,
  };
  const fromNode = run.currentNodeId && byId.has(run.currentNodeId) ? byId.get(run.currentNodeId) : null;
  const fromNodeId = fromNode && fromNode.type !== 'boss' ? fromNode.id : null;
  const startIds = fromNodeId ? (fromNode.children || []).slice() : map.startIds.slice();
  const proofBase = { actIdx, seedText: seedKey, fromNodeId, startNodeIds: startIds.slice(), mapRows: map.rows };

  // Rare deterministic "命定歧路": no auto-ease and no simulation by design.
  if (isDoomedAct(seedKey, actIdx)) {
    return {
      ...proofBase, ease: 0, path: [], nodeIds: [], nodes: [], hpAfter: base.hp, sims: 0,
      verified: false, unsolvable: true, doomed: true, reason: DOOMED_REASON, formula: DOOMED_FORMULA,
    };
  }

  const costFn = buildCostFn(byId);
  const sortNodes = (ids) => ids.map((id) => byId.get(id)).filter(Boolean)
    .sort((a, b) => costFn(a.id) - costFn(b.id) || (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || a.col - b.col);
  const roots = sortNodes(startIds);
  const childCache = new Map();
  const sortedKids = (node) => {
    if (!childCache.has(node.id)) childCache.set(node.id, sortNodes(node.children || []));
    return childCache.get(node.id);
  };

  const simCache = new Map();
  let totalSims = 0;
  let lastTried = null;
  let found = null;
  let foundEase = 0;

  for (let ease = 0; ease <= maxEase; ease++) {
    if (totalSims >= maxSimsTotal || !roots.length) break;
    // Low tiers get the normal exploratory budget; higher tiers (the hard guarantee) get a little more so a full
    // 15-row path can always be walked to the boss even if earlier branches are dead ends.
    const perEase = ease <= 3 ? maxSimsPerEase : Math.min(40, Math.max(28, maxSimsPerEase));
    let easeSims = 0;
    const failed = new Set();
    const chosen = [];
    let aborted = false;
    const simBattle = (node, hp) => {
      const key = `${ease}|${node.row}|${node.type}|${hp}`;
      if (simCache.has(key)) return simCache.get(key);
      if (totalSims >= maxSimsTotal || easeSims >= perEase) { aborted = true; return null; }
      totalSims += 1; easeSims += 1;
      lastTried = { ease, row: node.row, type: node.type, hp };
      const res = simulateCampaignBattle({ ...base, hp, floorIdx: node.row, nodeType: node.type, seed: base.seed, ease, playerLevel });
      const out = { win: !!res.win && res.hp > 0, hp: res.hp };
      simCache.set(key, out);
      return out;
    };
    const dfs = (node, hp) => {
      if (aborted) return false;
      const stateKey = node.id + '|' + hp;
      if (failed.has(stateKey)) return false;
      let nh = hp;
      if (BATTLE_TYPES.has(node.type)) {
        const r = simBattle(node, hp);
        if (r === null) { aborted = true; return false; }
        if (!r.win) { failed.add(stateKey); return false; }
        nh = r.hp;
        if (node.type === 'boss') {
          chosen.push(node.id);
          found = { path: chosen.slice(), hpAfter: nh };
          foundEase = ease;
          chosen.pop();
          return true;
        }
      } else if (node.type === 'rest') {
        nh = Math.min(base.maxHp, hp + Math.round(base.maxHp * REST_HEAL_RATIO));
      }
      const kids = sortedKids(node);
      if (!kids.length) { failed.add(stateKey); return false; }
      chosen.push(node.id);
      let complete = true;
      for (const k of kids) {
        if (dfs(k, nh)) return true;
        if (aborted) { complete = false; break; }
      }
      chosen.pop();
      if (complete) failed.add(stateKey);
      return false;
    };
    for (const root of roots) {
      if (dfs(root, base.hp)) break;
      if (aborted) break;
    }
    if (found) break;
    if (aborted && totalSims >= maxSimsTotal) break;
  }

  if (found) {
    const nodes = found.path.map((id) => {
      const n = byId.get(id);
      return { id, row: n.row, col: n.col, type: n.type };
    });
    return {
      ...proofBase, ease: foundEase, path: found.path.slice(), nodeIds: found.path.slice(), nodes,
      hpAfter: found.hpAfter, sims: totalSims, verified: true, unsolvable: false, doomed: false,
    };
  }
  // Normal-act safety net: never silently skip easing. If even max ease could not be proven within the fixed
  // budget, grant the maximum ease and mark the act unverified (not doomed - that flag is hash-only).
  return {
    ...proofBase, ease: maxEase, path: [], nodeIds: [], nodes: [], hpAfter: base.hp, sims: totalSims,
    verified: false, unsolvable: false, doomed: false,
    reason: '推演预算内未找到完整通关路线 · 已启用最高试炼援助', lastTried,
  };
}

/** Convenience for scripts/tests: plain object describing a canvas-free campaign run. */
export function routeProofLabel(proof) {
  if (!proof) return '';
  if (proof.doomed) return DOOMED_REASON;
  if (!proof.verified) return '试炼援助已启用';
  if (proof.ease > 0) return `已推演可通关路线（援助 ${proof.ease} 级）`;
  return '已推演可通关路线';
}
