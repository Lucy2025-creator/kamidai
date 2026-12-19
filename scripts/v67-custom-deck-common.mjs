// v6.7 自定义卡组测试/基准共享工具：确定性随机数 + 随机自定义卡组生成
import { V5_CARDS, V5_CARD_LIST, poolFor } from '../src/v5/cards.js';

/** 确定性 PRNG（mulberry32），同一种子复现同一批卡组。 */
export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 中立非衍生物卡池。 */
export function neutralPool() {
  return V5_CARD_LIST
    .filter((c) => c && !c.token && c.cls === 'neutral')
    .map((c) => c.id);
}

/**
 * 生成一套随机自定义卡组。
 * @param {Function} rng 确定性随机函数
 * @param {string} heroId 职业 id
 * @param {object} opts { size, mode: 'mixed'|'neutral', allowIllegal: 允许超编/同名传说 }
 */
export function randomDeck(rng, heroId, opts = {}) {
  const size = Math.max(1, opts.size || 30);
  const mode = opts.mode || 'mixed';
  const classPool = poolFor(heroId);
  const neutral = neutralPool();
  const deck = [];
  let guard = 0;
  while (deck.length < size && guard < size * 50) {
    guard += 1;
    let id;
    if (mode === 'neutral') {
      id = neutral[Math.floor(rng() * neutral.length)];
    } else {
      id = rng() < 0.6 && classPool.length
        ? classPool[Math.floor(rng() * classPool.length)]
        : neutral[Math.floor(rng() * neutral.length)];
    }
    if (!id) continue;
    const copies = deck.filter((x) => x === id).length;
    const c = V5_CARDS[id];
    if (!opts.allowIllegal && c && ((c.rarity === 'legendary' && copies >= 1) || copies >= 2)) continue;
    deck.push(id);
  }
  return deck;
}

/** 构造一套含重复传说的边界卡组（同名传说 ×3 + 填充）。 */
export function duplicateLegendaryDeck(rng, heroId) {
  const pool = poolFor(heroId).map((id) => V5_CARDS[id]).filter(Boolean);
  const legendaries = pool.filter((c) => c.rarity === 'legendary' && !c.token);
  const pick = (legendaries.length ? legendaries : pool[0]);
  const deck = [pick.id, pick.id, pick.id];
  const fillers = randomDeck(rng, heroId, { size: 27, allowIllegal: false });
  return deck.concat(fillers).slice(0, 30);
}
