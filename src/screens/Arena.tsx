// @ts-nocheck
import React, { useEffect, useMemo, useState } from 'react';
import { useGame } from '../state/store.tsx';
import {
  HEROES, HERO_LIST, ARCHETYPE_KEYS, rankedPresetDeck, BOTS, LEVEL_NAMES,
  ARENA_ENTRY_FEE, ARENA_MAX_WINS, ARENA_MAX_LOSSES, ARENA_DRAFT_SIZE,
  ARENA_WIN_REWARDS, arenaDraftChoices, arenaBotLevel,
} from '../game/content.js';
import { CARD_MAP } from '../game/cards.js';
import { SectionHeader, HeroPortrait, Modal } from '../ui/Chrome.tsx';
import { CardRow, DeckViewerModal, DeckBuilderModal, DeckSummary, deckStats } from '../ui/DeckModal.tsx';
import Card from '../ui/Card.tsx';
import AIAdvisor from '../ui/AIAdvisor.tsx';
import { analyzeCardChoices } from '../game/advisor.js';
import { sfx } from '../ui/audio.ts';
import '../arena.css';

const RARITY_NAME = ['普通', '稀有', '史诗', '传说'];
const REASON_TEXT = {
  wins: { title: '十二胜达成！', sub: '登顶竞技场，奖励已入账。' },
  losses: { title: '三败出局', sub: '本次竞技场征程结束，奖励已入账。' },
  retire: { title: '主动退役', sub: '已按当前胜场结算奖励。' },
};

export default function ArenaScreen() {
  const g = useGame();
  const { profile, beginArenaDraft, arenaDraftPick, beginArenaCustom, startArenaBattle, retireArena, clearArenaResult } = g;
  const arena = profile.arena || {};
  const active = !!arena.active;
  const inDraft = active && arena.phase === 'draft';
  const inRun = active && arena.phase === 'ready';
  const lr = !active ? (arena.lastResult || null) : null;
  const lrInfo = lr ? (REASON_TEXT[lr.reason] || REASON_TEXT.retire) : null;
  const lrRewards = lr?.rewards || { jade: 0, packs: 0, cards: [] };
  const lrHero = lr ? HEROES[lr.heroId] : null;

  const [heroId, setHeroId] = useState(() => {
    const a = profile.arena?.heroId;
    if (a && HEROES[a]) return a;
    const last = profile.campaign?.lastHero;
    return last && HEROES[last] ? last : HERO_LIST[0].id;
  });
  const [customChoice, setCustomChoice] = useState('auto');
  const [viewDeckOpen, setViewDeckOpen] = useState(false);
  const [viewRunDeckOpen, setViewRunDeckOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [confirmRetire, setConfirmRetire] = useState(false);

  // When a run is active (e.g. after a page reload mid-draft), keep the lobby hero in sync.
  useEffect(() => {
    if (active && arena.heroId && HEROES[arena.heroId] && arena.heroId !== heroId) setHeroId(arena.heroId);
  }, [active, arena.heroId]);

  const hero = HEROES[heroId] || HERO_LIST[0];
  const archetypes = ARCHETYPE_KEYS[heroId] || [];
  const saved = profile.customDecks?.[heroId]?.cards || null;
  const effectiveChoice = customChoice === 'auto' ? (saved?.length ? '__saved' : (archetypes[0] || 'preset')) : customChoice;
  const useSaved = effectiveChoice === '__saved' && !!saved?.length;
  const presetKey = archetypes.includes(effectiveChoice) ? effectiveChoice : archetypes[0];
  const customDeck = useMemo(() => (useSaved ? saved : rankedPresetDeck(heroId, presetKey)), [useSaved, saved, heroId, presetKey]);
  const customSource = useSaved ? 'custom' : 'preset';
  const customStats = useMemo(() => deckStats(customDeck), [customDeck]);

  const draftChoices = useMemo(
    () => (inDraft ? arenaDraftChoices(arena.heroId, arena.seed, arena.pickIndex, arena.deck) : []),
    [inDraft, arena.heroId, arena.seed, arena.pickIndex, arena.deck]
  );
  const draftAdvice = useMemo(() => analyzeCardChoices(draftChoices, { temperature: 3.2 }), [draftChoices]);
  const draftDeck = inDraft ? (arena.deck || []) : [];
  const runDeck = inRun ? (arena.deck || []) : [];
  const sortedRunDeck = useMemo(
    () => runDeck.map((d, i) => ({ ...d, _i: i })).sort((a, b) => (CARD_MAP[a.cardId]?.cost || 0) - (CARD_MAP[b.cardId]?.cost || 0) || a._i - b._i),
    [arena.deck, inRun]
  );
  const nextLevel = arenaBotLevel(arena.wins || 0);
  const nextBots = useMemo(() => BOTS.filter((b) => b.level === nextLevel), [nextLevel]);
  const canPay = profile.jade >= ARENA_ENTRY_FEE && !active;
  const curRunReward = ARENA_WIN_REWARDS[Math.max(0, Math.min(ARENA_WIN_REWARDS.length - 1, arena.wins || 0))];

  const pickHero = (hid) => { setHeroId(hid); setCustomChoice('auto'); sfx('select'); };
  const startDraft = () => {
    if (!canPay) return;
    sfx('play');
    beginArenaDraft(heroId);
  };
  const startCustom = () => {
    if (!canPay) return;
    sfx('play');
    beginArenaCustom({ heroId, deckOverride: customDeck, deckSource: customSource, archKey: presetKey });
  };
  const pickCard = (cardId) => {
    const res = arenaDraftPick(cardId);
    if (res?.ok) sfx(res.phase === 'ready' ? 'victory' : 'select');
  };
  const playMatch = () => {
    if (!inRun) return;
    sfx('play');
    startArenaBattle();
  };
  const doRetire = () => {
    setConfirmRetire(false);
    const res = retireArena();
    if (res) sfx('click');
  };

  return (
    <div className="page-shell arena-screen">
      <div className="page-inner">
        {inDraft && (
          <>
            <SectionHeader
              title="竞技场 · 牌组征召"
              subtitle={`${HEROES[arena.heroId]?.name || '旅人'} · 每次从三张牌中选择一张 · 已征召 ${draftDeck.length} / ${ARENA_DRAFT_SIZE} 张`}
              right={<button className="btn ghost" onClick={() => setConfirmRetire(true)}>放弃征召</button>}
            />
            <div className="arena-draft-layout">
              <section className="arena-draft-main">
                <div className="arena-draft-head">
                  <div>
                    <div className="arena-kicker">DRAFT · 第 {Math.min(ARENA_DRAFT_SIZE, draftDeck.length + 1)} 选</div>
                    <h2>三选一，构筑你的竞技场牌组</h2>
                    <p>只能选择{hero.name}与中立牌；同名最多 2 张，传说牌最多 1 张。牌组共 {ARENA_DRAFT_SIZE} 张。</p>
                  </div>
                  <div className="arena-draft-count"><b>{draftDeck.length}</b><span>/ {ARENA_DRAFT_SIZE} 张</span></div>
                </div>
                <div className="arena-progress"><i style={{ width: `${Math.min(100, (draftDeck.length / ARENA_DRAFT_SIZE) * 100)}%` }} /></div>
                <AIAdvisor compact title="AI 征召参谋" options={draftAdvice} note="胜率影响来自新 293 卡池的 KamiNet 平衡报告；选择率按当前三张候选归一化" />
                <div className="arena-offers">
                  {draftChoices.map((cardId) => {
                    const card = CARD_MAP[cardId];
                    if (!card) return null;
                    return (
                      <div key={cardId} className="arena-offer">
                        <button className="arena-offer-card" onClick={() => pickCard(cardId)} aria-label={`征召 ${card.name}`}>
                          <Card card={card} />
                        </button>
                        <button className="btn primary arena-offer-btn" onClick={() => pickCard(cardId)}>征召「{card.name}」</button>
                      </div>
                    );
                  })}
                </div>
                <p className="arena-draft-tip">右侧的牌组曲线会随征召实时更新。尽量保证 1–4 费曲线平滑，再补充高质量高费牌。</p>
              </section>
              <aside className="arena-draft-side">
                <div className="arena-panel">
                  <div className="arena-panel-head"><h3>当前牌组</h3><span>已征召 {draftDeck.length} / {ARENA_DRAFT_SIZE}</span></div>
                  <DeckSummary deck={draftDeck} />
                  <div className="arena-picked-list db-scroll">
                    {draftDeck.length === 0 && <div className="db-empty">还没有征召任何卡牌，从左侧三张牌中选一张开始吧。</div>}
                    {[...draftDeck].reverse().map((d, i) => <CardRow key={draftDeck.length - i} card={CARD_MAP[d.cardId]} upgraded={!!d.upgraded} />)}
                  </div>
                </div>
              </aside>
            </div>
          </>
        )}

        {inRun && (
          <>
            <SectionHeader
              title="竞技场"
              subtitle={`${HEROES[arena.heroId]?.name || '旅人'} · ${arena.entryMode === 'draft' ? '征召牌组' : '自选牌组'} · 12 胜封顶 / 3 败出局`}
              right={<div className="arena-jade-pill"><i className="cur-ico jade tiny">玉</i><span>灵玉</span><b>{profile.jade}</b></div>}
            />
            <div className="arena-run-layout">
              <section className="arena-run-card" style={{ ['--hc']: HEROES[arena.heroId]?.color || '#ecc688', ['--hc2']: HEROES[arena.heroId]?.color2 || '#ffe6b8' }}>
                <div className="arena-run-hero">
                  <HeroPortrait heroId={arena.heroId} size={92} active />
                  <div>
                    <div className="arena-kicker">ARENA RUN · 竞技场征程</div>
                    <h2>{HEROES[arena.heroId]?.name}</h2>
                    <span>{arena.entryMode === 'draft' ? `征召牌组 · ${arena.deck.length} 张` : `自选牌组 · ${arena.deckSource === 'preset' ? '流派预组' : '自定义牌组'} · ${arena.deck.length} 张`}</span>
                  </div>
                </div>
                <div className="arena-record">
                  <div className="arena-record-side wins"><span>胜场</span><b>{arena.wins}</b><em>/ {ARENA_MAX_WINS}</em></div>
                  <div className="arena-record-sep">·</div>
                  <div className="arena-record-side losses"><span>败场</span><b>{arena.losses}</b><em>/ {ARENA_MAX_LOSSES}</em></div>
                </div>
                <div className="arena-pips wins" aria-label={`胜场 ${arena.wins} / ${ARENA_MAX_WINS}`}>{Array.from({ length: ARENA_MAX_WINS }).map((_, i) => <i key={i} className={i < arena.wins ? 'on' : ''} />)}</div>
                <div className="arena-pips losses" aria-label={`败场 ${arena.losses} / ${ARENA_MAX_LOSSES}`}>{Array.from({ length: ARENA_MAX_LOSSES }).map((_, i) => <i key={i} className={i < arena.losses ? 'on' : ''} />)}</div>
                <div className="arena-run-note">
                  <span className={arena.losses >= ARENA_MAX_LOSSES - 1 ? 'danger' : ''}>{arena.losses >= ARENA_MAX_LOSSES - 1 ? '再负 1 场即出局' : `再胜 ${Math.max(0, ARENA_MAX_WINS - (arena.wins || 0))} 场达成 12 胜`}</span>
                  <span>当前胜场奖励：<b>{curRunReward.jade > 0 ? `灵玉 ${curRunReward.jade} · ` : ''}卡包券 ${curRunReward.packs}{curRunReward.cardMins.length ? ` · 卡牌 ${curRunReward.cardMins.length} 张` : ''}</b></span>
                </div>
                <button className="btn primary big full arena-fight-btn" onClick={playMatch}>开始第 {(arena.wins || 0) + (arena.losses || 0) + 1} 场对战</button>
                <div className="arena-run-actions">
                  <button className="btn ghost small" onClick={() => { sfx('click'); setViewRunDeckOpen(true); }}>查看完整牌组</button>
                  <button className="btn ghost small arena-danger-text" onClick={() => setConfirmRetire(true)}>退役并结算</button>
                </div>
                <div className="arena-next-opp">
                  <span>下一位对手</span>
                  <b>Lv.{nextLevel} · {LEVEL_NAMES[nextLevel - 1] || '武士'} 棋手（{nextBots.map((b) => b.name).join(' / ') || '神域·天元'} 中随机）</b>
                  <em>对手强度随胜场提升；双方主将 36 点生命。竞技场不计 MMR、段位分与天梯战绩。</em>
                </div>
              </section>
              <section className="arena-panel arena-run-deck">
                <div className="arena-panel-head"><h3>出战牌组</h3><span>{arena.deck.length} 张 · 按费用排序</span></div>
                <DeckSummary deck={arena.deck} />
                <div className="arena-deck-list db-scroll">
                  {sortedRunDeck.map((d) => <CardRow key={d._i} card={CARD_MAP[d.cardId]} upgraded={!!d.upgraded} />)}
                </div>
                <div className="arena-reward-mini">
                  <div className="arena-panel-head"><h3>胜场奖励</h3><span>出局 / 12 胜 / 退役时一次性结算</span></div>
                  <div className="arena-reward-track">
                    {ARENA_WIN_REWARDS.map((row, w) => (
                      <div key={w} className={`arena-reward-step ${w === arena.wins ? 'cur' : ''} ${w < arena.wins ? 'done' : ''}`}>
                        <b>{w} 胜</b><span>{row.packs} 包{row.jade ? ` · ${row.jade} 玉` : ''}{row.cardMins.length ? ` · ${row.cardMins.length} 卡` : ''}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            </div>
          </>
        )}

        {!active && (
          <>
            <SectionHeader
              title="竞技场"
              subtitle={`入场费 ${ARENA_ENTRY_FEE} 灵玉 · 12 胜封顶 / 3 败出局 · 征召牌组或自选牌组`}
              right={<div className="arena-head-right">
                <div className="arena-jade-pill"><i className="cur-ico jade tiny">玉</i><span>灵玉</span><b>{profile.jade}</b></div>
                <div className="arena-head-stat"><span>最佳</span><b>{arena.bestWins || 0} 胜</b></div>
                <div className="arena-head-stat"><span>已参赛</span><b>{arena.runsPlayed || 0} 次</b></div>
              </div>}
            />

            {lr && (
              <section className={`arena-result-card ${lr.reason === 'wins' ? 'perfect' : lr.wins >= 6 ? 'good' : ''}`}>
                <div className="arena-result-main">
                  <div className="arena-kicker">ARENA RESULT · 竞技场结算</div>
                  <h2>{lrInfo.title}</h2>
                  <p>{lrHero?.name || '旅人'} · {lr.entryMode === 'draft' ? '征召牌组' : '自选牌组'} · <b>{lr.wins} 胜 {lr.losses} 负</b> · {lrInfo.sub}</p>
                  <div className="arena-result-rewards">
                    {lrRewards.jade > 0 && <span className="arena-reward-chip"><i className="cur-ico jade tiny">玉</i>灵玉 +{lrRewards.jade}</span>}
                    {lrRewards.packs > 0 && <span className="arena-reward-chip"><i className="cur-ico ticket tiny">券</i>卡包券 ×{lrRewards.packs}</span>}
                    {(lrRewards.cards || []).map((c, i) => {
                      const card = CARD_MAP[c.cardId];
                      if (!card) return null;
                      return <span key={i} className={`arena-reward-chip arcard r${card.rarity}`} title={`${RARITY_NAME[card.rarity] || '卡牌'} · ${card.name}`}>{card.name}{c.isNew ? ' · 新卡' : ` · +${c.shards} 星屑`}</span>;
                    })}
                    {!lrRewards.jade && !lrRewards.packs && !(lrRewards.cards || []).length && <span className="arena-reward-chip muted">本次没有奖励</span>}
                  </div>
                </div>
                <button className="btn ghost" onClick={() => { sfx('click'); clearArenaResult(); }}>收下奖励</button>
              </section>
            )}

            <div className="arena-hero-strip">
              {HERO_LIST.map((h) => (
                <button key={h.id} className={`arena-hero-tab ${heroId === h.id ? 'on' : ''}`} style={{ ['--hc']: h.color, ['--hc2']: h.color2 }} onClick={() => pickHero(h.id)}>
                  <HeroPortrait heroId={h.id} size={50} active={heroId === h.id} />
                  <span><b>{h.name}</b><em>{h.epithet}</em></span>
                </button>
              ))}
            </div>

            <div className="arena-entry-grid">
              <section className="arena-mode-card draft" style={{ ['--hc']: hero.color, ['--hc2']: hero.color2 }}>
                <div className="arena-card-top">
                  <span className="arena-mode-glyph">征</span>
                  <div><div className="arena-kicker">DRAFT · 征召模式</div><h2>三选一 · 临场构筑</h2></div>
                </div>
                <p className="arena-mode-desc">以 <b>{hero.name}</b> 的身份，从{hero.name}与中立牌池中反复三选一，现场征召 <b>{ARENA_DRAFT_SIZE} 张</b>牌组成竞技场牌组。同名最多 2 张，传说牌最多 1 张；费用曲线会实时提示。</p>
                <ul className="arena-mode-list">
                  <li>共 {ARENA_DRAFT_SIZE} 次选择，每次 3 张候选牌</li>
                  <li>无需已收藏卡牌，{hero.name} + 中立全卡池可选</li>
                  <li>完成征召后即可开始对战，牌组固定在本次征程中</li>
                </ul>
                <div className="arena-fee-row">
                  <span>入场费</span><b><i className="cur-ico jade tiny">玉</i>{ARENA_ENTRY_FEE}</b>
                  <em>{profile.jade >= ARENA_ENTRY_FEE ? '开启征召时一次性扣除' : `灵玉不足（当前 ${profile.jade}）`}</em>
                </div>
                <button className="btn primary big full" disabled={!canPay} onClick={startDraft}>支付 {ARENA_ENTRY_FEE} 灵玉 · 开始征召</button>
                {!canPay && <p className="arena-warn">灵玉不足：入场费需要 {ARENA_ENTRY_FEE}，当前 {profile.jade}。可在卡包 / 远征 / 天梯中获取灵玉。</p>}
              </section>

              <section className="arena-mode-card custom" style={{ ['--hc']: hero.color, ['--hc2']: hero.color2 }}>
                <div className="arena-card-top">
                  <span className="arena-mode-glyph">选</span>
                  <div><div className="arena-kicker">CUSTOM · 自选牌组</div><h2>带上你的得意牌组</h2></div>
                </div>
                <p className="arena-mode-desc">选择一套已保存的<b>自定义牌组</b>或流派<b>预组（24 张）</b>出征。可在下方编辑器中新建 / 修改自定义牌组，保存后竞技场、天梯与 AI 实验室均可使用。</p>
                <div className="arena-deck-options">
                  {saved?.length ? (
                    <button className={`arena-deck-opt ${useSaved ? 'on' : ''}`} onClick={() => { setCustomChoice('__saved'); sfx('select'); }}>
                      <b>自定义牌组</b><span>已保存 · {saved.length} 张</span>
                    </button>
                  ) : null}
                  {archetypes.map((k) => (
                    <button key={k} className={`arena-deck-opt ${!useSaved && presetKey === k ? 'on' : ''}`} onClick={() => { setCustomChoice(k); sfx('select'); }}>
                      <b>{hero.archetypes[k]?.name || k}</b><span>流派预组 · 24 张</span>
                    </button>
                  ))}
                </div>
                <div className="arena-custom-deck">
                  <div className="arena-custom-deck-head">
                    <span><b>{customSource === 'custom' ? '自定义牌组' : '流派预组'}</b> · {customStats.count} 张 · 平均 {customStats.avg.toFixed(1)} 费</span>
                    <div>
                      <button className="btn small ghost" onClick={() => { sfx('click'); setBuilderOpen(true); }}>{saved?.length ? '编辑自定义牌组' : '新建自定义牌组'}</button>
                      <button className="btn small ghost" onClick={() => { sfx('click'); setViewDeckOpen(true); }}>查看牌组</button>
                    </div>
                  </div>
                  <DeckSummary deck={customDeck} compact />
                </div>
                <div className="arena-fee-row">
                  <span>入场费</span><b><i className="cur-ico jade tiny">玉</i>{ARENA_ENTRY_FEE}</b>
                  <em>{profile.jade >= ARENA_ENTRY_FEE ? '开启征程时一次性扣除' : `灵玉不足（当前 ${profile.jade}）`}</em>
                </div>
                <button className="btn primary big full" disabled={!canPay} onClick={startCustom}>支付 {ARENA_ENTRY_FEE} 灵玉 · 自选牌组出战</button>
              </section>
            </div>

            <div className="arena-info-grid">
              <section className="arena-panel">
                <div className="arena-panel-head"><h3>竞技场规则</h3><span>3 败出局 / 12 胜封顶</span></div>
                <ul className="arena-rules-list">
                  <li><b>入场费：</b>每次开启征程支付 {ARENA_ENTRY_FEE} 灵玉，仅在开启时扣除一次；征召或自选牌组二选一。</li>
                  <li><b>战绩：</b>每场对战双方主将 36 点生命。累计 <b>3 败</b>或 <b>12 胜</b>时征程结束；也可随时主动退役，按当前胜场结算。</li>
                  <li><b>对手：</b>从 Lv.2 起随胜场提升至 Lv.5（3 胜 / 6 胜 / 9 胜升档），牌组质量随之增强。</li>
                  <li><b>结算：</b>奖励按最终胜场一次性发放灵玉、卡包券与卡牌（直接进入收藏，重复卡分解为星屑）。</li>
                  <li><b>无天梯影响：</b>竞技场不计 MMR、天梯胜负、连胜与段位；对局计入总场次与角色胜场。</li>
                </ul>
              </section>
              <section className="arena-panel">
                <div className="arena-panel-head"><h3>胜场奖励表</h3><span>0 – {ARENA_MAX_WINS} 胜</span></div>
                <div className="arena-reward-table">
                  {[ARENA_WIN_REWARDS.slice(0, 7), ARENA_WIN_REWARDS.slice(7)].map((col, ci) => (
                    <div key={ci} className="arena-reward-col">
                      <div className="arena-reward-row head"><span>胜场</span><span>灵玉</span><span>卡包券</span><span>卡牌</span></div>
                      {col.map((row, i) => {
                        const w = ci * 7 + i;
                        return (
                          <div key={w} className={`arena-reward-row ${w === 0 || w === 3 || w === 6 || w === 9 || w === 12 ? 'major' : ''}`}>
                            <span>{w} 胜</span>
                            <span>{row.jade || '—'}</span>
                            <span>×{row.packs}</span>
                            <span>{row.cardMins.length ? row.cardMins.map((m) => `${RARITY_NAME[m]}+`).join(' / ') : '—'}</span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </>
        )}
      </div>

      <DeckViewerModal open={viewDeckOpen} onClose={() => setViewDeckOpen(false)} deck={customDeck} title={`${hero.name} · 竞技场出战牌组`} subtitle={customSource === 'custom' ? '自定义牌组 · 按费用排序' : '流派预组 · 按费用排序'} />
      <DeckViewerModal open={viewRunDeckOpen} onClose={() => setViewRunDeckOpen(false)} deck={runDeck} title={`${HEROES[arena.heroId]?.name || '旅人'} · 竞技场牌组`} subtitle={`${arena.entryMode === 'draft' ? '征召牌组' : '自选牌组'} · 按费用排序`} />
      <DeckBuilderModal open={builderOpen} onClose={() => setBuilderOpen(false)} heroId={heroId} onSaved={() => { setCustomChoice('__saved'); sfx('select'); }} />
      <Modal open={confirmRetire} onClose={() => setConfirmRetire(false)} className="confirm-modal">
        <div className="ui-modal-head"><div><h2>{inDraft ? '放弃本次征召？' : '确认退役并结算？'}</h2><p>{inDraft ? '仍在征召中的牌组尚未完成，放弃将按 0 胜结算本次竞技场征程（入场费不退还），并获得 0 胜档位奖励。' : `当前战绩 ${arena.wins} 胜 ${arena.losses} 负。退役将立即结束本次竞技场征程，并按当前胜场发放奖励。`}</p></div></div>
        <div className="ui-modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setConfirmRetire(false)}>{inDraft ? '继续征召' : '继续挑战'}</button><button className="btn danger" onClick={doRetire}>{inDraft ? '确认放弃并结算' : '确认退役并结算'}</button></div>
      </Modal>
    </div>
  );
}
