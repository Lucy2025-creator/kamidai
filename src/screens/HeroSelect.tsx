// @ts-nocheck
import React, { useMemo, useState } from 'react';
import { useGame } from '../state/store.tsx';
import { HERO_LIST, HEROES, starterDeck, RELICS, ARCHETYPE_KEYS } from '../game/content.js';
import { CARD_MAP } from '../game/cards.js';
import { randomSeedText, canonicalSeed, getRunMap } from '../game/campaign.js';
import { SectionHeader, HeroPortrait, Modal } from '../ui/Chrome.tsx';
import CardArt from '../ui/CardArt.tsx';
import { DeckViewerModal, CardRow, deckStats } from '../ui/DeckModal.tsx';
import { sfx } from '../ui/audio.ts';
import '../campaign-map.css';

export function DeckTile({ cardId, upgraded = false, onClick = null, className = '', showCost = true }) {
  const card = CARD_MAP[cardId]; if (!card) return null;
  return (
    <button className={`deck-tile ${onClick ? 'clickable' : ''} ${className}`} onClick={onClick} title={card.name}>
      <span className="deck-tile-art"><CardArt card={card} /></span>
      {showCost && <span className="deck-tile-cost">{card.cost}</span>}
      <span className="deck-tile-name">{card.name}{upgraded ? '+' : ''}</span>
    </button>
  );
}

const HERO_STYLE = {
  blade: { tag: '爆发 · 刀装 · 连击', note: '先手斩杀与装备养成' },
  shrine: { tag: '护盾 · 狐灵 · 法术', note: '攻守均衡，越拖越强' },
  oni: { tag: '狂暴 · 铁壁 · 灼烧', note: '自伤成长，反伤压制' },
  onmyo: { tag: '法术 · 式神 · 控制', note: '法术连发，式神铺场' },
  shinobi: { tag: '剧毒 · 潜行 · 连掷', note: '低费节奏，精准刺杀' },
};

export default function HeroSelectScreen() {
  const g = useGame();
  const { profile, nav, beginCampaign, mutate } = g;
  const [heroId, setHeroId] = useState('blade');
  const [seedInput, setSeedInput] = useState(() => randomSeedText());
  const [viewDeckOpen, setViewDeckOpen] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const hero = HEROES[heroId];
  const run = profile.campaign.run;
  const baseDeck = useMemo(() => starterDeck(heroId), [heroId]);
  // Campaign is a roguelike: the starting deck is always the hero's default starter deck.
  // Custom decks are only available in Ladder, Arena and the AI Lab challenge.
  const deck = baseDeck;
  const deckStat = useMemo(() => deckStats(deck), [deck]);
  const relic = RELICS[hero.starterRelic];
  const st = HERO_STYLE[heroId] || HERO_STYLE.blade;
  const runMap = run ? getRunMap(run) : null;
  const runRows = runMap ? runMap.rows : 16;
  const runHistory = run ? (run.nodeHistory || []).filter((h) => h && h.actIdx === run.actIdx && h.win).length : 0;

  const start = () => {
    sfx('play');
    if (run) { nav('map'); return; }
    const seed = canonicalSeed(seedInput) || randomSeedText();
    setSeedInput(seed);
    mutate((d) => { d.campaign.lastHero = heroId; }, { silent: true });
    beginCampaign(heroId, null, seed);
  };
  const sortedDeck = deck.map((d) => ({ ...d })).sort((a, b) => (CARD_MAP[a.cardId]?.cost || 0) - (CARD_MAP[b.cardId]?.cost || 0));
  const preview = sortedDeck.slice(0, 5);

  return (
    <div className="page-shell hs-screen">
      <div className="page-inner">
        <SectionHeader title="选择角色 · 开始远征" subtitle="以角色的默认初始牌组开启肉鸽远征 · 自定义牌组请用于天梯 / 竞技场 / 神域挑战" right={<button className="btn ghost" onClick={() => nav('home')}>返回主页</button>} />
        {run && (
          <div className="notice-banner">
            <span>你有一场进行中的远征：<b>{HEROES[run.heroId].name}</b>，当前第 {run.actIdx + 1} 章 · 已行 {runHistory} / {runRows} 段 · 种子 <b>{run.seedText || run.seed}</b>。</span>
            <button className="btn small primary" onClick={() => nav('map')}>继续远征</button>
            <button className="btn small ghost" onClick={() => setConfirmAbandon(true)}>放弃并重开</button>
          </div>
        )}
        <div className="hs-hero-tabs">
          {HERO_LIST.map((h) => (
            <button key={h.id} className={`hs-hero-tab ${heroId === h.id ? 'on' : ''}`} style={{ ['--hc']: h.color }} onClick={() => { setHeroId(h.id); sfx('select'); }}>
              <HeroPortrait heroId={h.id} size={56} active={heroId === h.id} />
              <span><b>{h.name}</b><em>{h.epithet}</em></span>
            </button>
          ))}
        </div>
        <div className="hs-layout">
          <aside className="hs-hero-card" style={{ ['--hc']: hero.color, ['--hc2']: hero.color2, ['--hink']: hero.ink }}>
            <div className="hs-portrait-wrap"><HeroPortrait heroId={heroId} size={220} active /></div>
            <div className="hs-hero-name"><span>{hero.epithet}</span><h2>{hero.name}</h2><em>「{hero.title}」</em></div>
            <div className="hs-tags"><span>{st.tag}</span><span>难度 · {hero.difficulty}</span><span>主将生命 80</span></div>
            <p className="hs-desc">{hero.desc}</p>
            <div className="hs-archetypes">
              {ARCHETYPE_KEYS[heroId].map((k) => { const a = hero.archetypes[k]; return <div key={k} className="hs-arch"><b>{a.name}</b><span>{a.desc}</span></div>; })}
            </div>
            <div className="hs-relic"><span className="hs-relic-glyph">{relic.glyph}</span><div><b>初始遗物 · {relic.name}</b><p>{relic.desc}</p></div></div>
          </aside>
          <main className="hs-detail">
            <section className="hs-panel">
              <div className="hs-panel-head"><h3>初始牌组 · 默认</h3><span>{st.note}</span></div>
              <p className="hs-deck-note">肉鸽远征固定以{hero.name}的默认初始牌组出发（{baseDeck.length} 张，由低费牌构成，能量 1 起步也能顺畅开局）；途中通过战斗奖励、商店与奇遇逐步强化牌组。自定义牌组仅可用于天梯、竞技场与 AI 实验室的神域挑战。</p>
              <div className="hs-deck-summary">
                <div><span>张数</span><b>{deckStat.count}</b></div>
                <div><span>平均费用</span><b>{deckStat.avg.toFixed(1)}</b></div>
                <div><span>单位 / 法术 / 装备</span><b>{deckStat.units} / {deckStat.spells} / {deckStat.gears}</b></div>
                <button className="btn small ghost" onClick={() => { sfx('click'); setViewDeckOpen(true); }}>查看完整牌组与描述</button>
              </div>
              <div className="hs-deck-preview">
                {preview.map((d, i) => <CardRow key={i} card={CARD_MAP[d.cardId]} upgraded={d.upgraded} />)}
                {sortedDeck.length > preview.length && <div className="hs-more">还有 {sortedDeck.length - preview.length} 张牌，点击「查看完整牌组」阅读全部效果。</div>}
              </div>
            </section>
            <section className="hs-panel hs-rules-panel">
              <h3>出发前必读</h3>
              <ul>
                <li><b>能量：</b>第 1 回合 1 能量，之后每回合 +1，最高 10（遗物可提高上限）。</li>
                <li><b>站位：</b>前排 2 格先接战，中排 1 格次之，后排 2 格受保护；近战按 前排→中排→后排 逐排接战，远程优先后排。</li>
                <li><b>换牌：</b>每场战斗开局可换掉最多 4 张手牌；牌库里的「换牌」卡可以继续调整手牌。</li>
                <li><b>流派联动：</b>场上已有同角色同流派的友军时，再打出该流派单位会获得 +1/+1。</li>
                <li><b>战术指令：</b>点击己方单位可下令：集火 / 强攻 / 固守 / 换位，每单位每回合 1 次。</li>
                <li><b>路线保证：</b>每章地图生成后会由 AI 用真实战斗引擎推演，通常至少存在一条可通关路线；极少数「命定歧路」（约 0.25%，由种子 + 章节哈希决定）没有保底路线，会在地图上如实标注，但仍可挑战。</li>
              </ul>
            </section>
            <section className="hs-panel hs-seed-panel">
              <div className="hs-panel-head"><h3>地图种子</h3><span>同一种子 + 同一章 = 同一张路线图</span></div>
              <div className="hs-seed-row">
                <input
                  className="hs-seed-input"
                  value={seedInput}
                  onChange={(e) => setSeedInput(e.target.value)}
                  placeholder="输入种子，留空则随机"
                  maxLength={32}
                  disabled={!!run}
                  aria-label="地图种子"
                  spellCheck={false}
                  autoComplete="off"
                />
                <button className="btn small ghost" disabled={!!run} onClick={() => { setSeedInput(randomSeedText()); sfx('click'); }}>随机换一个</button>
              </div>
              <p className="hs-seed-note">种子只决定三章的分支地图与敌人；留空或点「随机换一个」即普通随机开局。把种子告诉朋友，对方输入同一种子就能复现同一张地图。极少数<strong>命定歧路</strong>（约 1/400）没有保底通关路线，地图上会如实标注。</p>
            </section>
            <div className="hs-start-bar">
              <div className="hs-start-hint"><b>{hero.name}</b> · {st.note} · 开启后可获得卡牌与遗物，逐步强化牌组</div>
              <button className="btn primary big" onClick={start} disabled={!!run}>{run ? '已有进行中的远征' : '开启远征'}</button>
            </div>
          </main>
        </div>
      </div>

      <DeckViewerModal open={viewDeckOpen} onClose={() => setViewDeckOpen(false)} deck={deck} title={`${hero.name} · 初始牌组`} subtitle="默认牌组 · 按费用排序" />
      <Modal open={confirmAbandon} onClose={() => setConfirmAbandon(false)} className="confirm-modal">
        <div className="ui-modal-head"><div><h2>放弃当前远征？</h2><p>当前远征进度会丢失，已入账的灵玉、卡包与图鉴收藏会保留。</p></div></div>
        <div className="ui-modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setConfirmAbandon(false)}>继续远征</button><button className="btn danger" onClick={() => { setConfirmAbandon(false); mutate((d) => { d.campaign.run = null; }, { silent: true }); }}>确认放弃</button></div>
      </Modal>
    </div>
  );
}
