// @ts-nocheck
import React, { useMemo, useState } from 'react';
import { useGame } from '../state/store.tsx';
import { BOTS, TIERS, tierFor, HERO_LIST, HEROES, ARCHETYPE_KEYS, rankedPresetDeck, LEVEL_NAMES } from '../game/content.js';
import { CARD_MAP } from '../game/cards.js';
import { SectionHeader, GlyphMedallion, TierBadge, ProgressBar, Modal, HeroPortrait } from '../ui/Chrome.tsx';
import { sfx } from '../ui/audio.ts';
import { DeckViewerModal, DeckBuilderModal, CardRow, DeckSummary, deckStats } from '../ui/DeckModal.tsx';

export default function LadderScreen() {
  const { profile, nav, startRankedBattle, findRankedOpponent, updateSettings } = useGame();
  const rk = profile.ranked;
  const [setupOpen, setSetupOpen] = useState(false);
  const [selectedHero, setSelectedHero] = useState('blade');
  const [selectedArch, setSelectedArch] = useState(ARCHETYPE_KEYS.blade[0]);
  const [deckMode, setDeckMode] = useState('preset');
  const [viewDeckOpen, setViewDeckOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const tier = tierFor(rk.mmr);
  const nextTier = TIERS[tier.idx + 1] || null;
  const prevMin = tier.min;
  const nextMin = nextTier ? nextTier.min : tier.min + 300;
  const progress = Math.max(0, Math.min(1, (rk.mmr - prevMin) / Math.max(1, nextMin - prevMin)));

  const board = useMemo(() => {
    const rows = BOTS.map((b) => ({
      id: b.id, name: b.name, title: b.title, glyph: b.glyph, color: b.color, hero: b.hero, mmr: rk.bots[b.id] ?? b.mmr,
      level: b.level, isPlayer: false,
    }));
    rows.push({ id: '__player', name: profile.name, title: profile.title, glyph: '旅', color: tier.color, hero: profile.campaign.lastHero || 'shrine', mmr: rk.mmr, level: 0, isPlayer: true });
    rows.sort((a, b) => b.mmr - a.mmr || (a.isPlayer ? -1 : 1));
    return rows.map((r, i) => ({ ...r, rank: i + 1 }));
  }, [rk.bots, rk.mmr, profile.name, profile.title, tier.color, profile.campaign.lastHero]);
  const myRow = board.find((r) => r.isPlayer);
  const preset = useMemo(() => rankedPresetDeck(selectedHero, selectedArch), [selectedHero, selectedArch]);
  const saved = profile.customDecks?.[selectedHero]?.cards || null;
  const useCustom = deckMode === 'custom' && !!saved?.length;
  const currentDeck = useCustom ? saved : preset;
  const currentStats = useMemo(() => deckStats(currentDeck), [currentDeck]);
  const sortedCurrent = useMemo(() => currentDeck.slice().sort((a, b) => (CARD_MAP[a.cardId]?.cost || 0) - (CARD_MAP[b.cardId]?.cost || 0)), [currentDeck]);
  const hero = HEROES[selectedHero];
  const opponent = useMemo(() => findRankedOpponent(rk, selectedHero), [rk, selectedHero, setupOpen]);
  const opponentMmr = rk.bots[opponent.id] ?? opponent.mmr;

  const openSetup = () => {
    sfx('click');
    const last = profile.campaign.lastHero;
    if (last && HEROES[last]) { setSelectedHero(last); setSelectedArch(ARCHETYPE_KEYS[last][0]); }
    const lh = last && HEROES[last] ? last : selectedHero;
    setDeckMode(profile.customDecks?.[lh]?.cards?.length ? 'custom' : 'preset');
    setSetupOpen(true);
  };
  const pickHero = (hid) => {
    setSelectedHero(hid); setSelectedArch(ARCHETYPE_KEYS[hid][0]); sfx('select');
    setDeckMode(profile.customDecks?.[hid]?.cards?.length ? 'custom' : 'preset');
  };
  const start = () => {
    sfx('play'); setSetupOpen(false);
    startRankedBattle(selectedHero, selectedArch, useCustom ? saved : null);
  };

  return (
    <div className="page-shell ladder-screen">
      <div className="page-bg ladder-bg"><div className="page-sun" /><div className="page-mountains" /><div className="ladder-snow" /></div>
      <div className="page-inner">
        <SectionHeader kanji="梯" title="天梯对决" subtitle="Elo 段位 · 20 位 KamiNet 棋手 · 支持自定义牌组" right={<div className="ladder-head-right"><span className="season-pill">赛季 1 · 神代开幕</span><button className="btn ghost" onClick={() => nav('ailab')}>关于对手 AI</button></div>} />

        <div className="ladder-layout">
          <div className="ladder-left">
            <div className="rank-hero-card" style={{ ['--tc']: tier.color }}>
              <div className="rhc-rank-bg" />
              <div className="rank-kicker">CURRENT RANK · 当前段位</div>
              <div className="rank-badge-row">
                <TierBadge tier={tier} size={118} />
                <div className="rank-main">
                  <div className="rank-tier-name" style={{ color: tier.color }}>{tier.name}</div>
                  <div className="rank-mmr"><b>{rk.mmr}</b><span>段位分</span></div>
                  <div className="rank-record"><span>胜 <b>{rk.wins}</b></span><span>负 <b>{rk.losses}</b></span><span>连胜 <b className={rk.streak >= 3 ? 'gold' : ''}>{rk.streak}</b></span></div>
                </div>
              </div>
              <div className="rank-progress">
                <div className="rp-label"><span>{tier.name}</span><span>{nextTier ? `${nextTier.name} · ${nextTier.min}` : '神域之巅'}</span></div>
                <ProgressBar value={rk.mmr} max={nextMin} color={tier.color} height={10} />
                <div className="rp-note">{nextTier ? `距离${nextTier.name}还差 ${Math.max(0, nextTier.min - rk.mmr)} 分` : '你已站在神域之巅，继续获胜可巩固排名。'}</div>
              </div>
              <div className="rank-stats-row">
                <div><span>天梯对局</span><b>{rk.games}</b></div>
                <div><span>最高连胜</span><b>{rk.bestStreak}</b></div>
                <div><span>世界排名</span><b>#{myRow?.rank || '-'}</b></div>
              </div>
              <button className="btn primary big full" onClick={openSetup}><span className="btn-kanji">战</span>开始天梯对决</button>
              <p className="rank-note">每场 1 局定胜负 · 胜 +85 灵玉 / 负 +20 · Elo K=38</p>
            </div>

            <div className="tier-road">
              <div className="tier-road-head"><h3>段位之路</h3><span>达到大师与神域可解锁专属称号</span></div>
              <div className="tier-road-list">
                {TIERS.map((t) => {
                  const reached = rk.mmr >= t.min; const isCur = t.idx === tier.idx;
                  return (
                    <div key={t.idx} className={`tier-step ${reached ? 'reached' : ''} ${isCur ? 'current' : ''}`} style={{ ['--tc']: t.color }}>
                      <TierBadge tier={t} size={36} />
                      <div><b>{t.name}</b><span>{t.min}+</span></div>
                      {isCur && <i>当前</i>}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="ladder-tip">
              <GlyphMedallion glyph="棋" size={38} color="#8fd8ff" />
              <div><b>对手不是木桩</b><p>天梯机器人由规则 AI + 自对弈训练的 <b>KamiNet</b> 神经网络驱动。段位越高，对手使用的搜索越深、预组越强；神域段位的棋手会读到你的每一次贪心。</p></div>
            </div>
          </div>

          <div className="ladder-right">
            <div className="ladder-board-panel">
              <div className="lb-head"><div><div className="kicker">LEADERBOARD</div><h2>天梯排行榜</h2></div><span className="lb-count">共 {board.length} 位棋手</span></div>
              <div className="lb-columns"><span>排名</span><span>棋手</span><span>段位</span><span>AI</span><span>段位分</span></div>
              <div className="lb-rows">
                {board.map((r) => {
                  const rt = tierFor(r.mmr);
                  return (
                    <div key={r.id} className={`lb-row ${r.isPlayer ? 'me' : ''}`}>
                      <span className={`lb-rank ${r.rank <= 3 ? 'top' : ''}`}>{r.rank}</span>
                      <span className="lb-player"><i className="lb-glyph" style={{ background: `linear-gradient(150deg, ${r.color}cc, #14101c)`, borderColor: r.color }}>{r.glyph}</i><span><b>{r.name}</b><em>{r.title}</em></span></span>
                      <span className="lb-tier" style={{ color: rt.color }}>{rt.name}</span>
                      <span className="lb-ai">{r.isPlayer ? '—' : LEVEL_NAMES[(r.level || 1) - 1]}</span>
                      <span className="lb-mmr">{r.mmr}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      <Modal open={setupOpen} onClose={() => setSetupOpen(false)} wide className="ladder-setup-modal">
        <div className="modal-heading"><GlyphMedallion glyph="战" size={48} color="#8fd8ff" /><div><div className="kicker">RANKED MATCH</div><h2>天梯出战准备</h2></div><div className="setup-opponent"><span className="so-kicker">预计对手</span><b>{opponent.name}</b><i>{opponent.title} · AI {LEVEL_NAMES[opponent.level - 1]} · {opponentMmr} 分</i></div></div>
        <div className="setup-grid">
          <div className="setup-section">
            <h3>选择角色</h3>
            <div className="setup-heroes">
              {HERO_LIST.map((h) => (
                <button key={h.id} className={`setup-hero ${selectedHero === h.id ? 'on' : ''}`} style={{ ['--hc']: h.color, ['--hc2']: h.color2 }} onClick={() => pickHero(h.id)}>
                  <HeroPortrait heroId={h.id} size={62} active={selectedHero === h.id} /><div><b>{h.name}</b><span>{h.epithet}</span></div>
                </button>
              ))}
            </div>
          </div>
          <div className="setup-section">
            <h3>{hero.name} · 选择出战牌组 <em>{useCustom ? '自定义' : '流派预组'} · {currentStats.count} 张</em></h3>
            <div className="setup-archs">
              {ARCHETYPE_KEYS[selectedHero].map((k) => {
                const a = hero.archetypes[k];
                return <button key={k} className={`setup-arch ${!useCustom && selectedArch === k ? 'on' : ''}`} style={{ ['--hc']: hero.color }} onClick={() => { setSelectedArch(k); setDeckMode('preset'); sfx('select'); }}><b>{a.name}</b><span>{a.desc}</span></button>;
              })}
              <button className={`setup-arch custom ${useCustom ? 'on' : ''}`} style={{ ['--hc']: '#ffd27a' }} onClick={() => { if (saved?.length) { setDeckMode('custom'); sfx('select'); } else { setBuilderOpen(true); } }}>
                <b>自定义牌组</b><span>{saved?.length ? `已保存 ${saved.length} 张 · 点击使用` : '点击编辑 · 20–30 张'}</span>
              </button>
            </div>
            <div className="setup-deck-actions">
              <button className="btn small ghost" onClick={() => { sfx('click'); setBuilderOpen(true); }}>{saved?.length ? '编辑自定义牌组' : '新建自定义牌组'}</button>
              <button className="btn small ghost" onClick={() => { sfx('click'); setViewDeckOpen(true); }}>查看完整牌组（含描述）</button>
            </div>
            <div className="setup-deck-summary"><DeckSummary deck={currentDeck} compact /></div>
            <div className="setup-deck-preview db-scroll">
              {sortedCurrent.slice(0, 6).map((d, i) => <CardRow key={i} card={CARD_MAP[d.cardId]} upgraded={d.upgraded} />)}
              {sortedCurrent.length > 6 && <div className="hs-more">还有 {sortedCurrent.length - 6} 张牌，点击「查看完整牌组」阅读全部效果。</div>}
            </div>
            <p className="setup-note">天梯牌组使用完整卡池（含未收藏卡）保证公平。自定义牌组可用本角色与中立全部卡牌，20–30 张、同名最多 2 张；天梯进度与收藏不受影响。</p>
          </div>
        </div>
        <div className="modal-actions">
          <span className="hint-text">双方主将 36 点生命 · 先手玩家 · AI 先手规划后由你行动（AI 出牌在结束回合后结算）</span>
          <div style={{ flex: 1 }} />
          <button className="btn ghost" onClick={() => setSetupOpen(false)}>取消</button>
          <button className="btn primary big" onClick={start}><span className="btn-kanji">战</span>寻找对手</button>
        </div>
      </Modal>
      <DeckViewerModal open={viewDeckOpen} onClose={() => setViewDeckOpen(false)} deck={currentDeck} title={`${hero.name} · 出战牌组`} subtitle={useCustom ? '自定义牌组 · 按费用排序' : '流派预组 · 按费用排序'} />
      <DeckBuilderModal open={builderOpen} onClose={() => setBuilderOpen(false)} heroId={selectedHero} onSaved={() => { setDeckMode('custom'); }} />
    </div>
  );
}
