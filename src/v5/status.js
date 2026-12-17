// KAMIDAI v5 · 杀戮尖塔式状态效果（英雄 / 随从通用）
// 每个状态都有层数；回合开始时结算中毒/再生/仪式/多层护甲，回合结束时衰减虚弱/易伤/脆弱。
export const STATUS_META = {
  str: { name: '力量', icon: '⚔', color: '#ff8a4c', desc: '每次攻击额外造成等量伤害（攻击伤害 +层数）。' },
  dex: { name: '敏捷', icon: '🛡', color: '#6fd0ff', desc: '每次获得护甲时额外获得等量护甲。' },
  weak: { name: '虚弱', icon: '💧', color: '#9fb7c9', desc: '造成的攻击伤害降低 25%。回合结束时层数 -1。' },
  vuln: { name: '易伤', icon: '💥', color: '#ff6b6b', desc: '受到的伤害提高 50%。回合结束时层数 -1。' },
  frail: { name: '脆弱', icon: '🍂', color: '#c6a26e', desc: '获得护甲时减少 25%（至少 1）。回合结束时层数 -1。' },
  poison: { name: '中毒', icon: '☠', color: '#8ee05a', desc: '回合开始时受到等量伤害（无视护甲），然后层数 -1。' },
  regen: { name: '再生', icon: '✚', color: '#7de08a', desc: '回合开始时恢复等量生命，然后层数 -1。' },
  thorns: { name: '荆棘', icon: '🌵', color: '#d4a24c', desc: '被随从或武器攻击时，对攻击者造成等量伤害。' },
  ritual: { name: '仪式', icon: '🕯', color: '#c894ff', desc: '每个回合开始时获得等量力量。' },
  plating: { name: '多层护甲', icon: '🧱', color: '#8fc2e8', desc: '回合结束时获得等量护甲，然后层数 -1。' },
};
export const STATUS_KEYS = Object.keys(STATUS_META);

export function statusOf(unitOrPlayer) {
  if (!unitOrPlayer) return {};
  if (!unitOrPlayer.status) unitOrPlayer.status = {};
  return unitOrPlayer.status;
}