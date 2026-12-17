// KAMIDAI v3.5 curated card set ("减量重置" pool).
// 5 heroes × 3 archetypes × 14 cards (8 units / 4 spells / 2 gears = 210) + neutral 4 × 12 = 48.
// Design rules (see training/artifacts/card_pool_v35.md):
//   - every card ≤ 2 keywords (gears carry 0; gears grant keywords through their effects);
//   - costs 0–6 in the playable pool (a single 7-cost legendary may exist), smooth low-cost curve per archetype;
//   - one archetype-defining idea per card, at most 2 effect lines (legendaries may have 3);
//   - kept cards reuse their legacy IDs and names; slot numbers are stable and never renumbered.
import { E, U, S, G } from './card-dsl.mjs';

export const HERO_ARCHETYPES = {
  // =====================================================================
  // 绯月武士 blade — 居合 / 剑势 / 刀装
  // =====================================================================
  blade: {
    iai: {
      motif: 'blade',
      cards: {
        units: [
          U(3, '飞燕刀匠', 0, 1, 2, 1, { kw: ['first'] }),
          U(5, '日光剑舞者', 0, 2, 3, 2, { kw: ['first'] }),
          U(7, '风铃剑侍', 0, 2, 2, 2, { kw: ['first'], target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
          U(9, '月影居合者', 1, 3, 4, 2, { kw: ['first', 'pierce'] }),
          U(10, '夜叉剑士', 1, 3, 3, 3, { kw: ['first'], target: 'enemyUnit', play: [E.dmg(2, 'target')], attack: [E.buff(1, 0, 'self')] }),
          U(15, '寒月刀客', 1, 4, 4, 4, { kw: ['first'], target: 'enemyUnit', play: [E.dmg(3, 'target')] }),
          U(19, '寒月剑圣', 2, 5, 5, 4, { kw: ['first', 'pierce'], target: 'enemyUnit', play: [E.destroy('target', { cond: 'damaged' })] }),
          U(22, '无明·空之太刀', 3, 6, 6, 6, { kw: ['first', 'pierce'], target: 'enemyUnit', play: [E.dmg(5, 'target')], motif: 'moon', flavor: '一刀既出，无明亦明。' }),
        ],
        spells: [
          S(1, '恶即', 0, 0, { target: 'enemyUnit', effects: [E.dmg(1, 'target')] }),
          S(3, '天翔', 0, 1, { target: 'enemyUnit', effects: [E.dmg(3, 'target')] }),
          S(6, '石火', 1, 2, { target: 'allyUnit', upMode: 'scale', effects: [E.buff(2, 2, 'target'), E.gainKw('first', 1, 'target')] }),
          S(15, '无明一刀·空', 2, 4, { target: 'enemyUnit', kw: ['exile'], motif: 'moon', effects: [E.dmg(10, 'target'), E.apply('vuln', 2, 'target')] }),
        ],
        gears: [
          G(1, '妖刀·龙牙', 1, 2, { motif: 'blade', effects: [E.buff(2, 1, 'target'), E.gainKw('first', 1, 'target')] }),
          G(5, '业物·霜牙', 2, 4, { motif: 'moon', effects: [E.buff(2, 2, 'target'), E.gainKw('first', 1, 'target'), E.gainKw('deadly', 1, 'target')] }),
        ],
      },
    },
    bladeform: {
      motif: 'sakura',
      cards: {
        units: [
          U(1, '长月剑鬼', 0, 1, 2, 1, { kw: ['first'], motif: 'blade' }),
          U(2, '春宵武者', 0, 2, 2, 2, { motif: 'sakura', play: [E.summon('tok_ashigaru')] }),
          U(5, '岚山剑姬', 0, 2, 2, 2, { motif: 'blade', play: [E.buff(1, 0, 'allAlliedTribe:武士')] }),
          U(10, '岚山剑士', 1, 3, 3, 3, { kw: ['first'], play: [E.summon('tok_ashigaru')] }),
          U(12, '藤紫剑僧', 1, 3, 3, 4, { play: [E.buff(1, 1, 'allAlliedTribe:武士')] }),
          U(19, '夕凪旗本', 1, 5, 4, 5, { play: [E.summon('tok_ashigaru', 2)] }),
          U(21, '琥珀武者', 2, 4, 3, 4, { kw: ['double'], play: [E.summon('tok_ashigaru')] }),
          U(22, '花咲剑客', 2, 6, 5, 6, { kw: ['first', 'double'], play: [E.buff(2, 2, 'allAlliedTribe:武士')] }),
        ],
        spells: [
          S(1, '樱吹', 0, 1, { motif: 'sakura', effects: [E.buff(1, 0, 'allAlliedUnits')] }),
          S(7, '军配', 0, 1, { motif: 'sakura', up: { cost: 0 }, effects: [E.addHand('tok_sword_qi', 1)] }),
          S(8, '乱舞', 1, 3, { target: 'allyUnit', upMode: 'scale', motif: 'blade', effects: [E.buff(2, 2, 'target'), E.gainKw('double', 1, 'target')] }),
          S(15, '千本樱·剑舞', 3, 5, { kw: ['exile'], motif: 'sakura', flavor: '千本樱落，剑士如林。', effects: [E.summon('tok_sword_guard', 2), E.buff(2, 2, 'allAlliedUnits')] }),
        ],
        gears: [
          G(3, '黑鞘·阴流', 1, 2, { upMode: 'scale', motif: 'blade', effects: [E.buff(2, 1, 'target'), E.gainKw('double', 1, 'target')] }),
          G(5, '军配·火山', 2, 4, { motif: 'sakura', effects: [E.buff(2, 3, 'target'), E.gainKw('first', 1, 'target'), E.gainKw('double', 1, 'target')] }),
        ],
      },
    },
    forge: {
      motif: 'armor',
      cards: {
        units: [
          U(1, '不动足轻', 0, 1, 1, 2, { kw: ['guard'], motif: 'armor' }),
          U(4, '大铠剑士', 0, 2, 2, 3, { kw: ['guard'], motif: 'armor' }),
          U(12, '大铠旗本', 0, 3, 3, 4, {}),
          U(14, '银鳞铠匠', 1, 2, 2, 2, { target: 'allyUnit', play: [E.buff(0, 2, 'target'), E.gainKw('guard', 1, 'target')] }),
          U(20, '玉钢剑圣', 1, 3, 3, 3, { kw: ['ward'], play: [E.shield(2, 'self')], motif: 'blade' }),
          U(18, '黑铁守卫', 1, 4, 4, 5, { kw: ['guard'], death: [E.shield(2, 'allAlliedUnits')] }),
          U(19, '寒铁铠匠', 2, 5, 4, 5, { kw: ['guard', { k: 'thorns', v: 2 }], play: [E.shield(2, 'allAlliedUnits')] }),
          U(22, '相州守卫', 3, 6, 5, 6, { kw: ['guard', { k: 'thorns', v: 3 }], play: [E.shield(3, 'allAlliedUnits')], death: [E.summon('tok_sword_guard')] }),
        ],
        spells: [
          S(14, '收刀·换牌', 0, 1, { motif: 'blade', effects: [E.cycle(1, 2)] }),
          S(7, '赤备', 0, 1, { target: 'allyUnit', effects: [E.shield(4, 'target')] }),
          S(11, '古法·坚', 1, 2, { target: 'allyUnit', upMode: 'scale', effects: [E.buff(1, 2, 'target'), E.gainKw('ward', 1, 'target')] }),
          S(13, '山城', 2, 3, { effects: [E.shield(4, 'allAlliedUnits')] }),
        ],
        gears: [
          G(3, '面颊·铁壁', 1, 2, { effects: [E.buff(1, 3, 'target'), E.gainKw('guard', 1, 'target')] }),
          G(5, '胧月·八重', 2, 4, { motif: 'moon', effects: [E.buff(2, 4, 'target'), E.gainKw('thorns', 3, 'target'), E.gainKw('ward', 1, 'target')] }),
        ],
      },
    },
  },

  // =====================================================================
  // 白狐巫女 shrine — 祈愿 / 狐灵 / 神乐
  // =====================================================================
  shrine: {
    prayer: {
      motif: 'shrine',
      cards: {
        units: [
          U(1, '天照巫', 0, 1, 1, 2, { kw: [{ k: 'spellpower', v: 1 }] }),
          U(7, '雪柳铃使', 0, 2, 2, 2, { kw: [{ k: 'regen', v: 1 }], play: [E.heal(2, 'allyLeader')] }),
          U(14, '月读铃使', 1, 2, 2, 3, { play: [E.heal(4, 'allyLeader')] }),
          U(8, '出云神主', 0, 3, 3, 3, { kw: ['guard'] }),
          U(19, '镜花神主', 1, 4, 3, 5, { kw: ['ward', { k: 'spellpower', v: 1 }], play: [E.shield(1, 'allAlliedUnits')] }),
          U(20, '瑞云铃使', 1, 4, 4, 5, { kw: ['guard', { k: 'regen', v: 1 }] }),
          U(21, '伊势狐巫', 2, 5, 4, 6, { kw: [{ k: 'spellpower', v: 2 }], play: [E.heal(4, 'allyLeader')] }),
          U(22, '住吉神子', 3, 6, 5, 6, { kw: ['guard', 'ward'], play: [E.shield(2, 'allAlliedUnits')], end: [E.heal(2, 'allyLeader')] }),
        ],
        spells: [
          S(1, '丰饶', 0, 0, { effects: [E.heal(2, 'allyLeader')] }),
          S(2, '铃祓', 0, 1, { target: 'allyUnit', effects: [E.buff(0, 2, 'target'), E.gainKw('regen', 1, 'target')] }),
          S(13, '祝词之加护', 1, 2, { target: 'allyUnit', upMode: 'scale', motif: 'bell', effects: [E.buff(1, 3, 'target'), E.gainKw('ward', 1, 'target')] }),
          S(16, '天照·神乐千羽', 2, 5, { kw: ['exile'], motif: 'paper', flavor: '千羽纸鹤衔来天照之光。', effects: [E.heal(6, 'allyLeader'), E.shield(3, 'allAlliedUnits'), E.summon('tok_paper_crane', 2)] }),
        ],
        gears: [
          G(3, '铃铛·开运', 1, 2, { motif: 'bell', effects: [E.buff(0, 2, 'target'), E.gainKw('regen', 2, 'target')] }),
          G(5, '缘结·千年守', 2, 4, { upMode: 'scale', motif: 'bell', effects: [E.buff(1, 4, 'target'), E.gainKw('guard', 1, 'target'), E.gainKw('ward', 1, 'target')] }),
        ],
      },
    },
    fox: {
      motif: 'fox',
      cards: {
        units: [
          U(3, '葛叶狐妖', 0, 1, 1, 1, { play: [E.summon('tok_fox_spirit')] }),
          U(5, '赤狐神使', 0, 2, 2, 2, { play: [E.buff(1, 0, 'allAlliedTribe:妖狐')] }),
          U(6, '狐火狐神', 0, 2, 2, 2, { play: [E.addHand('tok_fox_fire', 1)] }),
          U(12, '狐次郎狐男', 1, 3, 2, 3, { play: [E.summon('tok_fox_spirit')], death: [E.summon('tok_fox_spirit')] }),
          U(16, '藻女灵', 1, 3, 2, 4, { kw: [{ k: 'spellpower', v: 1 }], death: [E.addHand('tok_fox_fire', 1)] }),
          U(18, '白狐狐女', 1, 4, 4, 4, { kw: ['stealth'], play: [E.buff(1, 1, 'allAlliedTribe:妖狐')] }),
          U(20, '藻女狐仙', 2, 5, 4, 5, { kw: ['lifesteal'], play: [E.summon('tok_fox_spirit', 2), E.buff(1, 1, 'allAlliedTribe:妖狐')] }),
          U(22, '白狐·稻荷明神', 3, 6, 5, 5, { kw: ['guard', 'ward'], motif: 'shrine', flavor: '白狐衔稻，五谷丰登，百邪不侵。', play: [E.buff(2, 2, 'allAlliedTribe:妖狐')], death: [E.summon('tok_fox_guardian')] }),
        ],
        spells: [
          S(1, '狐月', 0, 0, { motif: 'fox', up: { effects: [E.summon('tok_fox_spirit'), E.buff(1, 0, 'allAlliedTribe:妖狐')] }, effects: [E.summon('tok_fox_spirit')] }),
          S(2, '狐面', 0, 1, { target: 'allyUnit', motif: 'fox', effects: [E.buff(2, 1, 'target'), E.gainKw('stealth', 1, 'target')] }),
          S(12, '狐灵·宴', 1, 3, { upMode: 'scale', motif: 'fox', effects: [E.summon('tok_fox_spirit', 2), E.buff(1, 1, 'allAlliedTribe:妖狐')] }),
          S(16, '三尾·宴', 2, 4, { motif: 'fox', effects: [E.summon('tok_fox_guardian'), E.buff(1, 2, 'allAlliedTribe:妖狐')] }),
        ],
        gears: [
          G(3, '狐面·狐嫁', 1, 2, { motif: 'fox', effects: [E.buff(1, 2, 'target'), E.gainKw('lifesteal', 1, 'target')] }),
          G(5, '狐守·金狐', 2, 4, { motif: 'fox', effects: [E.buff(3, 3, 'target'), E.gainKw('stealth', 1, 'target'), E.gainKw('lifesteal', 1, 'target')] }),
        ],
      },
    },
    kagura: {
      motif: 'bell',
      cards: {
        units: [
          U(1, '铃音神官', 0, 1, 1, 2, { kw: [{ k: 'spellpower', v: 1 }], motif: 'bell' }),
          U(5, '铃音鼓手', 0, 2, 2, 2, { target: 'enemyUnit', play: [E.dmg(1, 'target')], motif: 'bell' }),
          U(9, '神乐巫祝', 0, 2, 1, 3, { kw: [{ k: 'spellpower', v: 1 }], play: [E.heal(2, 'allyLeader')] }),
          U(14, '月咏舞者', 1, 3, 2, 3, { play: [E.draw(1)], motif: 'moon' }),
          U(17, '夏咏歌者', 1, 4, 3, 4, { kw: [{ k: 'spellpower', v: 1 }], play: [E.dmg(1, 'allEnemyUnits')] }),
          U(19, '水咏琴师', 1, 4, 3, 5, { kw: [{ k: 'regen', v: 2 }], play: [E.heal(2, 'allyLeader')] }),
          U(21, '秋咏神主', 2, 5, 4, 5, { kw: [{ k: 'spellpower', v: 1 }, 'ward'], play: [E.dmg(2, 'allEnemyUnits')] }),
          U(22, '空咏巫女', 2, 6, 5, 6, { kw: [{ k: 'spellpower', v: 2 }, { k: 'regen', v: 2 }], play: [E.heal(4, 'allyLeader'), E.draw(2)], motif: 'moon' }),
        ],
        spells: [
          S(1, '幻咏', 0, 1, { target: 'enemyUnit', motif: 'bell', up: { effects: [E.apply('frost', 1, 'target'), E.dmg(1, 'target')] }, effects: [E.apply('frost', 1, 'target')] }),
          S(8, '夕咏', 0, 1, { target: 'enemyUnit', motif: 'bell', effects: [E.dmg(3, 'target')] }),
          S(10, '影咏之曲', 1, 2, { upMode: 'scale', motif: 'shadow', effects: [E.dmg(1, 'allEnemyUnits'), E.draw(1)] }),
          S(15, '神乐·月读命', 3, 5, { kw: ['exile'], motif: 'moon', flavor: '月读命闭目，天地只余铃声。', effects: [E.dmg(3, 'allEnemyUnits'), E.apply('frost', 1, 'allEnemyUnits')] }),
        ],
        gears: [
          G(4, '神乐铃·雷咏', 1, 2, { motif: 'bell', effects: [E.buff(1, 1, 'target'), E.gainKw('spellpower', 1, 'target')] }),
          G(6, '琵琶·雷咏', 2, 4, { motif: 'bell', effects: [E.buff(2, 3, 'target'), E.gainKw('spellpower', 2, 'target')] }),
        ],
      },
    },
  },

  // =====================================================================
  // 鬼王 oni — 狂暴 / 铁壁 / 鬼火
  // =====================================================================
  oni: {
    rage: {
      motif: 'oni',
      cards: {
        units: [
          U(1, '白鬼鬼姬', 0, 1, 2, 1, { kw: [{ k: 'frenzy', v: 1 }] }),
          U(2, '恶鬼鬼童', 0, 2, 2, 2, { kw: [{ k: 'frenzy', v: 1 }], target: 'enemyUnit', play: [E.dmg(2, 'target'), E.dmg(1, 'allyLeader')] }),
          U(13, '小鬼战鬼', 0, 2, 3, 3, { kw: ['lifesteal'] }),
          U(6, '酒吞童子', 1, 3, 3, 3, { kw: [{ k: 'frenzy', v: 2 }], play: [E.dmg(2, 'allyLeader'), E.buff(2, 0, 'self')], motif: 'flame' }),
          U(12, '鬼女武者', 1, 3, 3, 2, { kw: ['first', 'pierce'] }),
          U(18, '赤鬼鬼将', 1, 4, 3, 4, { kw: [{ k: 'frenzy', v: 1 }], target: 'enemyUnit', play: [E.dmg(3, 'target'), E.dmg(2, 'allyLeader')] }),
          U(20, '修罗妖鬼', 2, 5, 4, 5, { kw: [{ k: 'frenzy', v: 2 }, 'pierce'], play: [E.dmg(2, 'allEnemyUnits'), E.dmg(2, 'allyLeader')] }),
          U(22, '酒吞童子·鬼王', 3, 6, 6, 6, { kw: [{ k: 'frenzy', v: 2 }, 'lifesteal'], target: 'enemyUnit', play: [E.dmg(4, 'target'), E.buff(2, 0, 'self')], flavor: '酒未尽，鬼未眠。' }),
        ],
        spells: [
          S(1, '鬼门', 0, 0, { motif: 'oni', up: { effects: [E.dmg(1, 'allyLeader'), E.draw(2)] }, effects: [E.dmg(1, 'allyLeader'), E.draw(1)] }),
          S(14, '饮血·狂热', 0, 1, { motif: 'flame', up: { effects: [E.cycle(1, 3), E.dmg(1, 'allyLeader')] }, effects: [E.cycle(1, 2), E.dmg(1, 'allyLeader')] }),
          S(7, '般若·狂', 1, 2, { target: 'allyUnit', upMode: 'scale', motif: 'oni', effects: [E.buff(2, 1, 'target'), E.gainKw('frenzy', 2, 'target')] }),
          S(15, '鬼神·啸', 2, 4, { motif: 'oni', effects: [E.dmg(2, 'allEnemyUnits'), E.buff(2, 1, 'allAlliedUnits'), E.dmg(2, 'allyLeader')] }),
        ],
        gears: [
          G(2, '鬼心·狂血', 1, 2, { motif: 'flame', effects: [E.buff(2, 1, 'target'), E.gainKw('frenzy', 1, 'target')] }),
          G(5, '鬼王·酒吞之角', 2, 5, { motif: 'oni', flavor: '饮尽此酒，便可与鬼神角力。', effects: [E.buff(3, 2, 'target'), E.gainKw('frenzy', 2, 'target'), E.gainKw('double', 1, 'target')] }),
        ],
      },
    },
    iron: {
      motif: 'armor',
      cards: {
        units: [
          U(1, '钢鬼门神', 0, 1, 1, 2, { kw: ['guard'], motif: 'oni' }),
          U(2, '铁壁岩鬼', 0, 2, 2, 3, { kw: ['guard'], motif: 'oni' }),
          U(12, '铁门守卫', 0, 3, 2, 4, { kw: ['guard', { k: 'thorns', v: 1 }] }),
          U(14, '山鬼战鬼', 1, 3, 2, 4, { kw: [{ k: 'thorns', v: 2 }] }),
          U(18, '岩鬼鬼将', 1, 4, 3, 4, { kw: ['guard', 'ward'] }),
          U(19, '岩壁门神', 1, 4, 4, 5, { kw: ['guard', { k: 'thorns', v: 2 }], death: [E.shield(1, 'allAlliedUnits')] }),
          U(21, '铁门鬼神', 2, 5, 5, 5, { kw: ['guard', 'ward'] }),
          U(22, '鬼王·罗生门', 3, 6, 5, 8, { kw: ['guard', { k: 'thorns', v: 4 }], play: [E.shield(3, 'allAlliedUnits')], death: [E.summon('tok_komainu')], flavor: '罗生门开，百鬼莫入。' }),
        ],
        spells: [
          S(1, '岩户·城', 0, 0, { up: { effects: [E.shield(1, 'allAlliedUnits'), E.buff(0, 1, 'allAlliedUnits')] }, effects: [E.shield(1, 'allAlliedUnits')] }),
          S(4, '铁甲', 0, 1, { target: 'allyUnit', effects: [E.buff(0, 2, 'target'), E.gainKw('guard', 1, 'target')] }),
          S(8, '鬼甲', 1, 2, { upMode: 'scale', effects: [E.shield(2, 'allAlliedUnits')] }),
          S(13, '山甲·固', 2, 4, { target: 'allyUnit', effects: [E.buff(0, 4, 'target'), E.gainKw('ward', 1, 'target'), E.gainKw('thorns', 3, 'target')] }),
        ],
        gears: [
          G(3, '铁甲·岩壁', 1, 2, { effects: [E.buff(0, 3, 'target'), E.gainKw('thorns', 2, 'target')] }),
          G(5, '鬼护额·鬼门', 2, 4, { effects: [E.buff(1, 4, 'target'), E.gainKw('guard', 1, 'target'), E.gainKw('ward', 1, 'target')] }),
        ],
      },
    },
    hellfire: {
      motif: 'flame',
      cards: {
        units: [
          U(1, '业火夜叉', 0, 1, 2, 1, { kw: ['first'] }),
          U(2, '紫炎火童', 0, 2, 3, 2, { target: 'enemyUnit', play: [E.dmg(3, 'target'), E.apply('burn', 2, 'target')] }),
          U(7, '朱炎童子', 0, 2, 2, 1, { play: [E.summon('tok_imp')] }),
          U(12, '火車火鬼', 1, 3, 3, 3, { play: [E.dmg(1, 'allEnemyUnits'), E.apply('burn', 1, 'allEnemyUnits')] }),
          U(16, '灯笼鬼将', 1, 3, 3, 3, { target: 'enemyUnit', play: [E.dmg(3, 'target'), E.apply('burn', 2, 'target')], motif: 'lantern' }),
          U(17, '火鬼鬼武者', 1, 4, 4, 4, { kw: ['lifesteal'], target: 'enemyUnit', play: [E.dmg(3, 'target')] }),
          U(20, '碧炎鬼王', 2, 5, 5, 5, { play: [E.dmg(2, 'allEnemyUnits'), E.apply('burn', 2, 'allEnemyUnits')] }),
          U(22, '火王鬼女', 3, 6, 6, 6, { kw: [{ k: 'thunder', v: 3 }], play: [E.dmg(3, 'allEnemyUnits'), E.apply('burn', 4, 'allEnemyUnits')], death: [E.summon('tok_imp', 2)], flavor: '业火焚尽，唯余王座。' }),
        ],
        spells: [
          S(1, '苍炎', 0, 0, { target: 'enemyUnit', motif: 'flame', effects: [E.dmg(1, 'target'), E.apply('burn', 1, 'target')] }),
          S(9, '焰', 0, 1, { target: 'enemyUnit', motif: 'flame', effects: [E.dmg(3, 'target'), E.apply('burn', 2, 'target')] }),
          S(8, '火鼠', 1, 2, { upMode: 'scale', motif: 'flame', effects: [E.dmg(1, 'allEnemyUnits'), E.apply('burn', 2, 'allEnemyUnits')] }),
          S(16, '炼狱·红莲地狱', 2, 4, { kw: ['exile'], motif: 'flame', flavor: '红莲业火，焚尽八热八寒。', effects: [E.dmg(3, 'allEnemyUnits'), E.apply('burn', 4, 'allEnemyUnits'), E.summon('tok_imp', 1)] }),
        ],
        gears: [
          G(3, '火牙·紫炎', 1, 2, { motif: 'flame', effects: [E.buff(1, 2, 'target'), E.gainKw('thunder', 1, 'target')] }),
          G(5, '火心·黑炎', 2, 4, { motif: 'flame', effects: [E.buff(3, 3, 'target'), E.gainKw('thunder', 3, 'target')] }),
        ],
      },
    },
  },

  // =====================================================================
  // 阴阳师 onmyo — 雷法 / 式神 / 星咒
  // =====================================================================
  onmyo: {
    thunder: {
      motif: 'thunder',
      cards: {
        units: [
          U(2, '雷虫道童', 0, 1, 2, 1, { kw: [{ k: 'thunder', v: 1 }] }),
          U(1, '雷鸟咒术师', 0, 2, 2, 2, { kw: [{ k: 'thunder', v: 1 }], target: 'enemyUnit', play: [E.dmg(1, 'target')] }),
          U(3, '惊雷真人', 0, 2, 2, 2, { target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
          U(4, '闷雷神官', 1, 3, 2, 3, { kw: [{ k: 'spellpower', v: 1 }], play: [E.dmg(2, 'randomEnemyUnit')] }),
          U(19, '雷狐神灵', 1, 4, 3, 4, { kw: [{ k: 'spellpower', v: 1 }, { k: 'thunder', v: 1 }], target: 'enemyUnit', play: [E.dmg(2, 'target')], motif: 'fox' }),
          U(21, '奔雷法王', 1, 5, 4, 4, { kw: [{ k: 'thunder', v: 2 }, { k: 'spellpower', v: 1 }], play: [E.dmg(1, 'allEnemyUnits')] }),
          U(20, '黑电使者', 2, 5, 4, 5, { kw: [{ k: 'spellpower', v: 1 }, { k: 'thunder', v: 2 }], target: 'enemyUnit', play: [E.dmg(3, 'target')] }),
          U(22, '大天狗·羽团扇', 3, 6, 5, 6, { kw: [{ k: 'thunder', v: 3 }, { k: 'spellpower', v: 1 }], play: [E.dmg(3, 'allEnemyUnits'), E.apply('vuln', 1, 'allEnemyUnits')], flavor: '团扇一挥，天雷骤至。' }),
        ],
        spells: [
          S(1, '冬雷', 0, 0, { target: 'enemyUnit', motif: 'thunder', effects: [E.dmg(2, 'target')] }),
          S(5, '紫电·闪', 0, 1, { motif: 'thunder', effects: [E.dmg(2, 'randomEnemyUnit'), E.dmg(1, 'randomEnemyUnit')] }),
          S(10, '黑电', 1, 3, { target: 'enemyUnit', upMode: 'scale', motif: 'thunder', effects: [E.dmg(4, 'target'), E.apply('vuln', 2, 'target')] }),
          S(16, '五雷·天罚', 2, 5, { kw: ['exile'], motif: 'thunder', flavor: '五雷正法，代天行罚。', effects: [E.dmg(2, 'allEnemyUnits'), E.dmg(2, 'randomEnemyUnit'), E.dmg(2, 'randomEnemyUnit')] }),
        ],
        gears: [
          G(3, '雷魂·银电', 1, 2, { motif: 'thunder', effects: [E.buff(1, 2, 'target'), E.gainKw('spellpower', 1, 'target')] }),
          G(5, '雷心·银电', 2, 4, { motif: 'thunder', effects: [E.buff(2, 2, 'target'), E.gainKw('thunder', 2, 'target'), E.gainKw('spellpower', 1, 'target')] }),
        ],
      },
    },
    shikigami: {
      motif: 'talisman',
      cards: {
        units: [
          U(1, '纸人符使', 0, 1, 1, 1, { play: [E.summon('tok_paper_doll')] }),
          U(5, '纸人符将', 0, 2, 1, 2, { play: [E.summon('tok_shikigami')] }),
          U(7, '赤式式神', 0, 2, 2, 2, { kw: ['guard'], play: [E.summon('tok_paper_doll')] }),
          U(12, '素式式神', 1, 3, 2, 2, { play: [E.buff(1, 1, 'allAlliedTribe:式神')], death: [E.summon('tok_paper_doll')] }),
          U(16, '金式式神', 1, 3, 2, 3, { play: [E.addHand('tok_talisman', 1)] }),
          U(15, '前鬼符鬼', 1, 4, 3, 3, { kw: ['guard'], play: [E.summon('tok_ogre_shikigami')] }),
          U(20, '玄式神使', 2, 4, 3, 3, { play: [E.summon('tok_ogre_shikigami')] }),
          U(22, '纸人符鬼', 3, 6, 5, 6, { kw: ['guard', { k: 'spellpower', v: 1 }], motif: 'paper', flavor: '纸人成军，符鬼为将。', play: [E.summon('tok_shikigami', 2), E.buff(1, 1, 'allAlliedTribe:式神')], death: [E.summon('tok_ogre_shikigami')] }),
        ],
        spells: [
          S(1, '白纸', 0, 0, { motif: 'talisman', up: { effects: [E.summon('tok_paper_doll'), E.buff(1, 0, 'allAlliedTribe:式神')] }, effects: [E.summon('tok_paper_doll')] }),
          S(3, '役使', 0, 1, { motif: 'talisman', up: { cost: 0 }, effects: [E.summon('tok_shikigami')] }),
          S(9, '金式', 1, 3, { motif: 'talisman', effects: [E.buff(2, 1, 'allAlliedTribe:式神')] }),
          S(13, '白式之术', 2, 5, { motif: 'paper', effects: [E.summon('tok_shikigami', 2), E.summon('tok_ogre_shikigami', 1), E.buff(1, 1, 'allAlliedTribe:式神')] }),
        ],
        gears: [
          G(3, '阴阳玉·玄式', 1, 2, { motif: 'talisman', effects: [E.buff(2, 2, 'target')] }),
          G(5, '阴阳玉·式神万象', 2, 4, { motif: 'talisman', flavor: '阴阳二玉，演化万象式神。', effects: [E.buff(2, 3, 'target'), E.gainKw('double', 1, 'target'), E.summon('tok_shikigami', 1)] }),
        ],
      },
    },
    star: {
      motif: 'star',
      cards: {
        units: [
          U(4, '毕星童', 0, 1, 1, 2, { kw: ['ward'] }),
          U(1, '星星女', 0, 2, 1, 2, { target: 'enemyUnit', play: [E.apply('frost', 1, 'target')] }),
          U(2, '穹星官', 0, 2, 2, 2, { target: 'enemyUnit', play: [E.apply('weak', 2, 'target')] }),
          U(12, '岁星星读', 1, 3, 2, 3, { kw: [{ k: 'spellpower', v: 1 }] }),
          U(15, '天河星狐', 1, 3, 2, 3, { kw: ['stealth'], target: 'enemyUnit', play: [E.apply('frost', 1, 'target')], motif: 'fox' }),
          U(17, '井星狐', 1, 4, 3, 4, { kw: [{ k: 'spellpower', v: 1 }], play: [E.dmg(1, 'allEnemyUnits')], motif: 'fox' }),
          U(19, '北斗星鸟', 2, 5, 4, 5, { kw: [{ k: 'spellpower', v: 1 }, 'ward'], play: [E.dmg(1, 'allEnemyUnits')] }),
          U(22, '鬼宿星读', 3, 6, 5, 6, { kw: [{ k: 'spellpower', v: 1 }, 'ward'], play: [E.dmg(2, 'allEnemyUnits'), E.apply('vuln', 1, 'allEnemyUnits')], motif: 'moon' }),
        ],
        spells: [
          S(1, '星河', 0, 1, { target: 'enemyUnit', motif: 'star', up: { effects: [E.apply('frost', 1, 'target'), E.apply('weak', 1, 'target')] }, effects: [E.apply('frost', 1, 'target')] }),
          S(2, '星光', 0, 1, { target: 'enemyUnit', motif: 'star', effects: [E.dmg(2, 'target'), E.apply('weak', 2, 'target')] }),
          S(8, '星陨', 1, 4, { target: 'enemyUnit', upMode: 'scale', motif: 'star', effects: [E.dmg(7, 'target'), E.apply('vuln', 2, 'target')] }),
          S(10, '天河·极', 2, 5, { kw: ['exile'], motif: 'star', up: { cost: 5, effects: [E.apply('frost', 1, 'allEnemyUnits'), E.draw(1)] }, effects: [E.apply('frost', 1, 'allEnemyUnits')] }),
        ],
        gears: [
          G(3, '星爪·荧惑', 1, 2, { motif: 'star', effects: [E.buff(2, 1, 'target'), E.gainKw('spellpower', 1, 'target')] }),
          G(5, '星冠·辰星', 2, 4, { motif: 'star', effects: [E.buff(2, 3, 'target'), E.gainKw('spellpower', 2, 'target'), E.gainKw('ward', 1, 'target')] }),
        ],
      },
    },
  },

  // =====================================================================
  // 疾风忍者 shinobi — 毒刃 / 影袭 / 手里剑
  // =====================================================================
  shinobi: {
    poison: {
      motif: 'poison',
      cards: {
        units: [
          U(1, '蜂毒师', 0, 1, 2, 1, { kw: ['first'], play: [E.apply('poison', 2, 'randomEnemyUnit')] }),
          U(2, '毒刃行者', 0, 2, 2, 2, { kw: ['deadly'], motif: 'kunai' }),
          U(4, '毒草药师', 0, 2, 1, 3, { target: 'enemyUnit', play: [E.apply('poison', 3, 'target')] }),
          U(14, '蛇咒师', 1, 3, 2, 3, { target: 'enemyUnit', play: [E.dmg(2, 'target'), E.apply('poison', 3, 'target')] }),
          U(15, '毒牙游侠', 1, 3, 3, 3, { kw: ['deadly'], target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
          U(17, '毒根中忍', 1, 4, 4, 4, { kw: ['deadly'], target: 'enemyUnit', play: [E.dmg(3, 'target')] }),
          U(19, '蜈蚣女忍', 2, 5, 4, 4, { kw: ['deadly', 'first'], play: [E.apply('poison', 3, 'allEnemyUnits'), E.draw(1)] }),
          U(22, '毒游侠', 3, 6, 6, 6, { kw: ['deadly', 'first'], play: [E.dmg(2, 'allEnemyUnits'), E.apply('poison', 4, 'allEnemyUnits')], flavor: '毒入骨髓，无药可解。' }),
        ],
        spells: [
          S(1, '蜈蚣', 0, 0, { target: 'enemyUnit', motif: 'poison', effects: [E.dmg(1, 'target'), E.apply('poison', 1, 'target')] }),
          S(3, '毒针', 0, 1, { target: 'enemyUnit', motif: 'poison', effects: [E.dmg(2, 'target'), E.apply('poison', 3, 'target')] }),
          S(11, '蚀骨', 1, 3, { target: 'enemyUnit', upMode: 'scale', motif: 'poison', effects: [E.dmg(4, 'target'), E.apply('poison', 5, 'target')] }),
          S(16, '万毒·蛇沼', 2, 4, { kw: ['exile'], motif: 'poison', flavor: '蛇沼无路，寸草皆毒。', effects: [E.dmg(3, 'allEnemyUnits'), E.apply('poison', 5, 'allEnemyUnits'), E.draw(1)] }),
        ],
        gears: [
          G(3, '毒牙·毒', 1, 2, { motif: 'poison', effects: [E.buff(1, 0, 'target'), E.gainKw('deadly', 1, 'target')] }),
          G(5, '毒爪·蛛', 2, 4, { motif: 'poison', effects: [E.buff(2, 2, 'target'), E.gainKw('deadly', 1, 'target'), E.gainKw('first', 1, 'target')] }),
        ],
      },
    },
    shadow: {
      motif: 'shadow',
      cards: {
        units: [
          U(1, '影斥候', 0, 1, 2, 1, { kw: ['stealth'] }),
          U(2, '暗影女忍', 0, 2, 1, 2, { kw: ['stealth'], target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
          U(3, '猫刺客', 0, 2, 2, 2, { kw: ['first'] }),
          U(12, '鹿忍者', 1, 3, 3, 3, { kw: ['stealth'], target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
          U(18, '夜行影', 1, 3, 2, 3, { kw: ['first', 'pierce'] }),
          U(19, '月影游侠', 1, 4, 3, 3, { kw: ['stealth'], target: 'enemyUnit', play: [E.destroy('target', { cond: 'damaged' })] }),
          U(20, '狼斥候', 2, 5, 4, 4, { kw: ['stealth', 'first'], target: 'enemyUnit', play: [E.dmg(3, 'target')] }),
          U(22, '服部半藏·影丸', 3, 6, 5, 5, { kw: ['stealth', 'first'], target: 'enemyUnit', play: [E.dmg(4, 'target')], end: [E.gainKw('stealth', 1, 'self')], flavor: '半藏之后，再无完影。' }),
        ],
        spells: [
          S(1, '蝶', 0, 0, { target: 'enemyUnit', motif: 'shadow', effects: [E.dmg(1, 'target')] }),
          S(8, '无音', 0, 1, { target: 'allyUnit', motif: 'shadow', effects: [E.buff(2, 0, 'target'), E.gainKw('stealth', 1, 'target')] }),
          S(13, '月影·杀', 1, 4, { target: 'enemyUnit', motif: 'moon', up: { cost: 4, effects: [E.destroy('target'), E.draw(1)] }, effects: [E.destroy('target')] }),
          S(16, '无踪', 2, 4, { target: 'allyUnit', motif: 'shadow', effects: [E.buff(3, 3, 'target'), E.gainKw('stealth', 1, 'target'), E.gainKw('first', 1, 'target')] }),
        ],
        gears: [
          G(3, '黑装束·暗影', 1, 2, { motif: 'shadow', effects: [E.buff(1, 2, 'target'), E.gainKw('first', 1, 'target')] }),
          G(5, '黑装束·无踪', 2, 4, { motif: 'shadow', effects: [E.buff(3, 3, 'target'), E.gainKw('stealth', 1, 'target'), E.gainKw('double', 1, 'target')] }),
        ],
      },
    },
    shuriken: {
      motif: 'shuriken',
      cards: {
        units: [
          U(1, '飞针上忍', 0, 1, 2, 1, { play: [E.addHand('tok_shuriken', 1)] }),
          U(2, '钩绳机关师', 0, 2, 2, 2, { kw: [{ k: 'thunder', v: 1 }] }),
          U(5, '千本咒师', 0, 2, 1, 2, { target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
          U(14, '袖箭游侠', 1, 3, 3, 2, { kw: ['double'], play: [E.addHand('tok_shuriken', 1)] }),
          U(15, '忍刀影', 1, 3, 3, 3, { kw: ['first'], play: [E.addHand('tok_shuriken', 1)], motif: 'shinobi' }),
          U(12, '天女咒师', 1, 4, 3, 4, { kw: [{ k: 'thunder', v: 2 }], play: [E.addHand('tok_shuriken', 2)] }),
          U(20, '百中术士', 2, 5, 4, 4, { kw: [{ k: 'thunder', v: 2 }, 'double'], play: [E.addHand('tok_shuriken', 1)] }),
          U(22, '风魔小太郎·乱舞', 3, 6, 4, 5, { kw: ['double', { k: 'thunder', v: 2 }], play: [E.dmg(2, 'allEnemyUnits'), E.addHand('tok_shuriken', 2)], flavor: '风魔之里，最不缺的就是暗器。' }),
        ],
        spells: [
          S(1, '苦无', 0, 1, { motif: 'shuriken', up: { cost: 1, effects: [E.addHand('tok_shuriken', 1), E.dmg(1, 'randomEnemyUnit')] }, effects: [E.addHand('tok_shuriken', 1)] }),
          S(2, '连掷', 0, 2, { target: 'enemyUnit', motif: 'shuriken', effects: [E.dmg(3, 'target'), E.addHand('tok_shuriken', 1)] }),
          S(11, '流星·散射', 1, 3, { motif: 'shuriken', effects: [E.dmg(2, 'randomEnemyUnit'), E.dmg(2, 'randomEnemyUnit'), E.dmg(2, 'randomEnemyUnit')] }),
          S(16, '天女·万雷手里剑', 2, 5, { kw: ['exile'], motif: 'shuriken', flavor: '天女散花，落下的却全是雷。', effects: [E.dmg(2, 'allEnemyUnits'), E.addHand('tok_shuriken', 2)] }),
        ],
        gears: [
          G(3, '千本筒·逐月', 1, 2, { motif: 'shuriken', effects: [E.buff(2, 1, 'target'), E.gainKw('thunder', 1, 'target')] }),
          G(5, '手里剑匣·万中', 2, 4, { motif: 'shuriken', effects: [E.buff(2, 2, 'target'), E.gainKw('double', 1, 'target'), E.gainKw('thunder', 2, 'target')] }),
        ],
      },
    },
  },
};

// =====================================================================
// neutral — 妖怪 yokai / 浪人 ronin / 商队 caravan / 精怪 spirit
// =====================================================================
export const NEUTRAL_ARCHETYPES = {
  yokai: {
    motif: 'lantern',
    cards: {
      units: [
        U(1, '河童物', 0, 1, 2, 1, { tribe: '精怪', range: 'melee', play: [E.dmg(1, 'randomEnemyUnit')] }),
        U(2, '垢舐灵', 0, 2, 2, 2, { tribe: '妖怪', range: 'ranged', target: 'enemyUnit', play: [E.dmg(1, 'target'), E.apply('poison', 2, 'target')] }),
        U(5, '百鬼怪', 0, 3, 3, 3, { tribe: '妖怪', range: 'melee', target: 'enemyUnit', play: [E.apply('weak', 2, 'target')] }),
        U(9, '云外镜妖', 1, 4, 3, 5, { tribe: '妖怪', range: 'ranged', kw: ['ward'], target: 'enemyUnit', play: [E.dmg(4, 'target')], motif: 'ghost' }),
        U(12, '影女姬', 3, 6, 5, 6, { tribe: '妖怪', range: 'ranged', kw: ['guard', { k: 'regen', v: 1 }], play: [E.dmg(1, 'allEnemyUnits'), E.apply('weak', 1, 'allEnemyUnits')], death: [E.summon('tok_bamboo')], motif: 'ghost' }),
      ],
      spells: [
        S(1, '涂壁', 0, 0, { target: 'enemyUnit', motif: 'lantern', effects: [E.apply('weak', 1, 'target')] }),
        S(4, '夜宴', 0, 2, { motif: 'lantern', effects: [E.apply('poison', 2, 'allEnemyUnits')] }),
        S(8, '百物', 1, 4, { upMode: 'scale', motif: 'ghost', effects: [E.dmg(3, 'allEnemyUnits'), E.apply('poison', 3, 'allEnemyUnits')] }),
        S(9, '百鬼夜行·逢魔之时', 3, 6, { kw: ['exile'], motif: 'lantern', flavor: '逢魔之时，百鬼夜行。', effects: [E.summon('tok_komainu', 2), E.apply('weak', 2, 'allEnemyUnits'), E.apply('poison', 4, 'allEnemyUnits')] }),
      ],
      gears: [
        G(1, '行灯·夜话', 0, 2, { motif: 'lantern', effects: [E.buff(1, 1, 'target'), E.gainKw('regen', 1, 'target')] }),
        G(3, '妖怪提灯·夜行', 1, 2, { upMode: 'scale', motif: 'lantern', effects: [E.buff(1, 2, 'target'), E.gainKw('regen', 2, 'target')] }),
        G(5, '古井绳·怪谈', 2, 4, { motif: 'ghost', effects: [E.buff(2, 3, 'target'), E.gainKw('regen', 2, 'target'), E.gainKw('guard', 1, 'target')] }),
      ],
    },
  },
  ronin: {
    motif: 'blade',
    cards: {
      units: [
        U(1, '无名剑僧', 0, 1, 2, 1, { tribe: '浪人', range: 'melee', kw: ['first'] }),
        U(3, '世直行者', 0, 2, 1, 2, { tribe: '浪人', range: 'melee', play: [E.addHand('tok_sword_qi', 1)] }),
        U(7, '天涯剑士', 1, 3, 3, 3, { tribe: '武士', range: 'melee', kw: ['pierce'], play: [E.draw(1)] }),
        U(9, '八幡佣兵', 1, 4, 4, 4, { tribe: '浪人', range: 'melee', kw: [{ k: 'frenzy', v: 1 }], target: 'enemyUnit', play: [E.dmg(2, 'target')] }),
        U(12, '浪客·无名', 3, 6, 5, 5, { tribe: '浪人', range: 'melee', kw: ['first', 'pierce'], target: 'enemyUnit', play: [E.dmg(4, 'target')], attack: [E.buff(1, 0, 'self')], motif: 'bamboo', flavor: '无名，故无敌。' }),
      ],
      spells: [
        S(1, '独行', 0, 0, { target: 'enemyUnit', motif: 'bamboo', effects: [E.dmg(1, 'target')] }),
        S(4, '一匹', 0, 1, { target: 'allyUnit', motif: 'bamboo', effects: [E.buff(2, 1, 'target')] }),
        S(6, '落魄', 1, 2, { upMode: 'scale', motif: 'bamboo', effects: [E.buff(2, 1, 'allAlliedTribe:武士')] }),
        S(8, '行脚', 2, 4, { motif: 'travel', up: { effects: [E.draw(2), E.addHand('tok_sword_qi', 2), E.summon('tok_ashigaru')] }, effects: [E.draw(2), E.addHand('tok_sword_qi', 1), E.summon('tok_ashigaru')] }),
      ],
      gears: [
        G(1, '旅刀·海', 0, 2, { motif: 'blade', effects: [E.buff(1, 1, 'target'), E.gainKw('pierce', 1, 'target')] }),
        G(3, '旅装束·水', 1, 2, { motif: 'travel', effects: [E.buff(2, 2, 'target')] }),
        G(5, '旅装束·云', 3, 5, { motif: 'travel', effects: [E.buff(3, 3, 'target'), E.gainKw('first', 1, 'target'), E.gainKw('double', 1, 'target')] }),
      ],
    },
  },
  caravan: {
    motif: 'travel',
    cards: {
      units: [
        U(1, '驼队护卫', 0, 1, 1, 3, { tribe: '旅人', range: 'melee', kw: ['guard'] }),
        U(2, '铁商学徒', 0, 2, 2, 1, { tribe: '旅人', range: 'melee', play: [E.draw(1)] }),
        U(5, '机关鼠车夫', 0, 3, 3, 3, { tribe: '机关', range: 'melee', play: [E.summon('tok_merchant_guard')] }),
        U(10, '茶商护卫', 1, 4, 4, 4, { tribe: '旅人', range: 'melee', kw: ['guard'] }),
        U(12, '木偶机关兽', 3, 6, 5, 6, { tribe: '机关', range: 'melee', kw: ['guard', 'ward'], play: [E.summon('tok_merchant_guard'), E.draw(1), E.energy(1)], flavor: '机关一启，万商通途。' }),
      ],
      spells: [
        S(1, '机关兽', 0, 1, { motif: 'travel', up: { effects: [E.energy(1), E.draw(2)] }, effects: [E.energy(1), E.draw(1)] }),
        S(5, '机关鱼', 0, 2, { motif: 'travel', up: { cost: 1 }, effects: [E.summon('tok_merchant_guard')] }),
        S(7, '驼队', 1, 3, { upMode: 'scale', motif: 'travel', effects: [E.shield(2, 'allAlliedUnits'), E.draw(1)] }),
        S(9, '万商·招财猫', 3, 5, { kw: ['exile'], motif: 'travel', flavor: '举爪招财，万事如意。', up: { effects: [E.energy(1), E.draw(3), E.maxEnergy(1), E.shield(4, 'allyLeader')] }, effects: [E.energy(1), E.draw(2), E.maxEnergy(1), E.shield(4, 'allyLeader')] }),
      ],
      gears: [
        G(1, '机关匣·傀儡', 0, 2, { motif: 'travel', effects: [E.buff(1, 1, 'target'), E.gainKw('guard', 1, 'target')] }),
        G(3, '路标·驼队', 1, 2, { motif: 'travel', effects: [E.buff(1, 2, 'target'), E.gainKw('thunder', 1, 'target')] }),
        G(5, '货箱·通商', 2, 4, { motif: 'travel', effects: [E.buff(2, 3, 'target'), E.gainKw('guard', 1, 'target'), E.gainKw('ward', 1, 'target')] }),
      ],
    },
  },
  spirit: {
    motif: 'bamboo',
    cards: {
      units: [
        U(1, '春野小妖', 0, 1, 2, 2, { tribe: '精怪', range: 'ranged', kw: ['lifesteal'] }),
        U(2, '落叶鸟', 0, 2, 3, 2, { tribe: '精怪', range: 'ranged', kw: ['stealth'] }),
        U(5, '向日葵鹿', 0, 3, 3, 3, { tribe: '精怪', range: 'melee', kw: [{ k: 'regen', v: 1 }], play: [E.heal(3, 'allyLeader')] }),
        U(11, '青叶虫', 1, 4, 4, 4, { tribe: '精怪', range: 'ranged', kw: [{ k: 'regen', v: 2 }], play: [E.summon('tok_bamboo')], death: [E.summon('tok_bamboo')] }),
        U(12, '枫叶鹿', 3, 6, 5, 6, { tribe: '精怪', range: 'melee', kw: [{ k: 'spellpower', v: 1 }, 'lifesteal'], play: [E.summon('tok_bamboo', 2), E.buff(2, 2, 'allAlliedTribe:精怪')], flavor: '枫叶落处，百灵相随。' }),
      ],
      spells: [
        S(1, '三叶草', 0, 0, { motif: 'bamboo', effects: [E.heal(2, 'allyLeader')] }),
        S(4, '松果', 0, 1, { motif: 'bamboo', up: { cost: 0 }, effects: [E.summon('tok_bamboo'), E.heal(2, 'allyLeader')] }),
        S(8, '樱花', 1, 3, { upMode: 'scale', motif: 'sakura', effects: [E.buff(2, 2, 'allAlliedTribe:精怪'), E.buff(1, 1, 'allAlliedTribe:妖狐')] }),
        S(9, '神兽·四不相', 3, 5, { kw: ['exile'], motif: 'fox', flavor: '四不相现世，祥瑞自天降。', effects: [E.summon('tok_sacred_beast'), E.buff(2, 2, 'allAlliedUnits')] }),
      ],
      gears: [
        G(1, '花冠·霜叶', 0, 2, { motif: 'bamboo', effects: [E.buff(1, 1, 'target'), E.gainKw('lifesteal', 1, 'target')] }),
        G(3, '蝶翼·红叶', 1, 2, { upMode: 'scale', motif: 'sakura', effects: [E.buff(2, 2, 'target'), E.gainKw('stealth', 1, 'target')] }),
        G(5, '木灵·夏野', 2, 4, { motif: 'bamboo', effects: [E.buff(3, 3, 'target'), E.gainKw('lifesteal', 1, 'target'), E.gainKw('stealth', 1, 'target')] }),
      ],
    },
  },
};

// Starter decks (18 cards) — explicit, low-curve, no legendary, respect the 2-copy limit.
export const STARTER_DECKS = {
  blade: [
    ['blade_iai_s01', 2], ['blade_iai_u03', 2], ['blade_iai_s03', 2], ['blade_iai_u05', 2], ['blade_iai_u07', 2],
    ['blade_iai_s06', 1], ['blade_iai_g01', 2], ['blade_iai_u10', 2], ['blade_iai_u15', 1], ['neutral_ronin_s01', 1], ['neutral_ronin_u01', 1],
  ],
  shrine: [
    ['shrine_prayer_s01', 2], ['shrine_prayer_u01', 2], ['shrine_prayer_u07', 2], ['shrine_prayer_u14', 2], ['shrine_prayer_s02', 2],
    ['shrine_prayer_s13', 2], ['shrine_prayer_g03', 2], ['shrine_prayer_u08', 2], ['shrine_prayer_u19', 1], ['shrine_prayer_g05', 1],
  ],
  oni: [
    ['oni_rage_s01', 2], ['oni_rage_u01', 2], ['oni_rage_s14', 2], ['oni_rage_u02', 2], ['oni_rage_u13', 2],
    ['oni_rage_s07', 2], ['oni_rage_g02', 2], ['oni_rage_u06', 2], ['oni_rage_u18', 2],
  ],
  onmyo: [
    ['onmyo_thunder_s01', 2], ['onmyo_thunder_u02', 2], ['onmyo_thunder_s05', 2], ['onmyo_thunder_u01', 2], ['onmyo_thunder_u03', 2],
    ['onmyo_thunder_s10', 2], ['onmyo_thunder_g03', 2], ['onmyo_thunder_u04', 2], ['onmyo_thunder_u19', 2],
  ],
  shinobi: [
    ['shinobi_poison_s01', 2], ['shinobi_poison_u01', 2], ['shinobi_poison_s03', 2], ['shinobi_poison_u02', 2], ['shinobi_poison_u04', 2],
    ['shinobi_poison_g03', 2], ['shinobi_poison_u14', 2], ['shinobi_poison_u15', 2], ['shinobi_poison_s11', 1], ['shinobi_poison_u17', 1],
  ],
};

export const HERO_FLAVOR = {
  blade: ['刀是武士的魂，出鞘之前先问心。', '樱落之时，胜负已分。', '一击不中，便再无一击。', '名刀不求锋利，只求无悔。'],
  shrine: ['铃声所至，百邪退散。', '狐神含笑，祸福难辨。', '祈愿要诚，供品要足。', '纸鹤飞过鸟居，带走一缕执念。'],
  oni: ['鬼喝醉了，连山都要让路。', '疼痛，是鬼族最忠实的盟友。', '地狱业火，从不挑食。', '铁壁之前，万军皆是蝼蚁。'],
  onmyo: ['符纸写下名字，命运便有了形状。', '星象告诉我，你会输。', '式神无情，却比人更忠诚。', '雷声之前，先有咒语。'],
  shinobi: ['看不见的刀，才最致命。', '毒是穷人的大军。', '影子里，藏着第二个我。', '手里剑飞出，问题就解决了。'],
  neutral: ['旅途上，什么都能遇见。', '妖怪也讲规矩，只是规矩不同。', '商人不问来路，只问价钱。', '精怪守着山，也守着秘密。'],
};
