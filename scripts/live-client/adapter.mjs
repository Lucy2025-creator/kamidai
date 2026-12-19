// adapter.mjs — L5 决策层 Node 适配器（非侵入：只读取状态 JSON，调用本地专家 AI）
//
// 用法：
//   node adapter.mjs <state.json> [--explain]
//
// 输入：state_model.to_engine_state() 产出的视觉状态 JSON（只含视觉可得字段）。
// 处理：先 createBattle 取得带全部内部默认值（stats / fatigue / heroPower / 计数位等）
//       的引擎骨架，再把视觉字段叠加上去；手牌 / 场面单位经 makeCardInstance 归一化，
//       保证枚举动作与模拟推演不缺字段。
// 输出：动作 JSON（stdout），动作类型口径见设计文档 2.7：
//   play / trade / forge / heroPower / location / attack / end
//
// 说明：本适配器不修改 src/ 下任何现有文件；仅以 import 方式复用专家策略。

import { readFileSync } from 'node:fs';
import { createBattle, makeCardInstance } from '../../src/v5/engine.js';
import { expertChooseAction } from '../../src/v5/expert.js';

const file = process.argv[2];
if (!file) {
  console.error('usage: node adapter.mjs <state.json> [--explain]');
  process.exit(2);
}

const vs = JSON.parse(readFileSync(file, 'utf8'));
const side = vs.active || 'player';

// 引擎骨架：提供 stats、fatigue、heroPower、各类计数位等视觉不可见的默认结构
const state = createBattle({
  heroId: vs.players?.player?.heroId || 'blade',
  enemyHeroId: vs.players?.enemy?.heroId || 'shrine',
  playerDeck: [],
  enemyDeck: [],
});

function hydrateUnit(s, m) {
  const inst = makeCardInstance(s, m.cardId, false);
  const kw = {};
  for (const k of m.kw || inst.kw || []) kw[k] = true;
  const atk = m.atk ?? inst.atk ?? 0;
  const hp = Math.max(1, m.hp ?? inst.hp ?? 1);
  return {
    uid: m.uid || s.uid++, cardId: inst.cardId, upgraded: inst.upgraded, name: inst.name,
    cost: inst.cost, cls: inst.cls, rarity: inst.rarity,
    atk, hp, maxHp: hp, baseAtk: atk, baseHp: hp, buffAtk: 0, buffHp: 0, auraAtk: 0, auraHp: 0, auraKw: {},
    kw, _baseKw: { ...kw }, effects: inst.effects || [], text: inst.text, spellPower: inst.spellPower || 0,
    race: inst.race || null, justPlayed: false, attacksThisTurn: 0, frozen: false, token: !!inst.token,
    _poisoned: false,
    _origin: { atk, hp, kw: { ...kw }, effects: inst.effects || [], text: inst.text, cardId: inst.cardId },
  };
}

function hydratePlayer(sideName, json) {
  if (!json) return;
  const p = state.players[sideName];
  p.hp = json.hp ?? p.hp;
  p.maxHp = json.hp ?? p.maxHp;
  p.armor = json.armor ?? 0;
  p.mana = json.mana ?? 0;
  p.maxMana = json.maxMana ?? 0;
  p.heroId = json.heroId || p.heroId;
  p.hand = (json.hand || []).map((c) => makeCardInstance(state, c.cardId, !!c.upgraded));
  p.board = (json.board || []).map((m) => hydrateUnit(state, m));
  p.deck = json.deck || [];
  p.weapon = json.weapon ?? null;
  p.secrets = json.secrets || [];
  p.quest = json.quest ?? null;
  p.location = json.location ?? null;
  p.heroPowerUsed = !!json.heroPowerUsed;
  p.attacksThisTurn = json.attacksThisTurn ?? 0;
}

hydratePlayer('player', vs.players?.player);
hydratePlayer('enemy', vs.players?.enemy);
state.active = side;
state.winner = null;
state.turn = vs.turn ?? 0;

const explain = process.argv.includes('--explain');
const action = expertChooseAction(
  state,
  side,
  explain ? { explain: true, budgetMs: 500 } : { budgetMs: 500 },
);

process.stdout.write(JSON.stringify(action));
