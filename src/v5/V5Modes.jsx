// @ts-nocheck
// KAMIDAI v5.1 · 炉石式模式中心：休闲/排位对战、竞技场、酒馆乱斗、收藏开包、牌组构筑与 AI 分析
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CLASSES, KAMIDAI_CLASSES, HS_HERO_IDS, HEROES, V5_CARDS, V5_CARD_LIST, STARTER_DECKS, poolFor, validateDeck, deckRuleInfo, deckMaxCopies, DECK_BASE_SIZE, DECK_RULE_IDS, ZILLIAX_MODULES, STANDARD_SETS, CARD_RUNES, runeCostOf, deckRuneTotals, isStandardCard, resolveSpecialDeckCards } from './cards.js';
import { SET_NAMES } from './hs-card-index.js';
import { encodeDeckCode, decodeDeckCode } from './deck-code.js';
import { createBattle } from './engine.js';
import { buildAdaptiveDeck, deckStrengthOf, analyzeDeck, buildDeck, buildBestMetaDeck } from './ai.js';
import V5Battle from './V5Battle.tsx';
import { V5Card, V5CardBack, Crest, CardDetail, RuneRow } from './ui/V5Card.tsx';
import { CLS_META, RARITY_META, TYPE_NAME } from './ui/meta.js';
import { tip } from './ui/Tips.tsx';
import { saveProfile, openPack, buyPack, addDeck, removeDeck, rankOf, brawlOfWeek, startArena, arenaPick, collectiblePool } from './profile.js';
import { loadHsEnv, loadHsCatalog, loadHsStats, loadHsMastery, getHsEnv, registerHsEnv, refreshHsEnv } from './hs-registry.js';
import { HsTopBar, HsBottomNav } from './ui/HsChrome.tsx';

const TABS = [
  { id: 'battle', name: '对战模式', sub: '休闲 / 排位 / 挑战最强 AI', icon: '⚔' },
  { id: 'arena', name: '竞技场', sub: '选牌 8 轮 · 冲击 3 胜', icon: '🏟' },
  { id: 'brawl', name: '酒馆乱斗', sub: '每周轮换规则', icon: '🍺' },
  { id: 'collection', name: '收藏与开包', sub: '金币 · 卡包 · 奥术之尘', icon: '🃏' },
  { id: 'builder', name: '牌组构筑 · AI', sub: '卡组代码 · 特殊构筑 · AI 分析', icon: '🧠' },
  { id: 'hs', name: '炉石实时天梯', sub: '自动爬取周报 · 全卡图鉴 · 熟练度', icon: '🌍' },
];

function seedNow() { return (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0; }
function fmtTime(iso) { try { return new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }); } catch { return iso || '—'; } }


function HeroPicker({ value, onChange }) {
  return (
    <div className="v5-mode-heroes">
      {CLASSES.map((h) => {
        const m = CLS_META[h];
        const hero = HEROES[h];
        return (
          <button key={h} className={`v5-mode-hero ${value === h ? 'on' : ''}`} style={{ '--cls': m.color, '--deep': m.deep }}
            {...tip(<div className="v5-tiphero" style={{ '--cls': m.color }}><div className="v5-tiphero-head"><b>{hero.name}</b><span>{hero.title}</span></div><p className="v5-tiphero-story">{hero.story}</p><div className="v5-tiphero-power"><span className="v5-tiphero-cost">{hero.power.cost}</span><div><b>{hero.power.name}</b><p>{hero.power.text}</p></div></div></div>, { w: 300 })}
            onClick={() => onChange(h)}>
            <span className="v5-mode-hero-art"><img src={m.hero} alt="" draggable={false} /></span>
            <span className="v5-mode-hero-name">{m.name}</span>
            <span className="v5-mode-hero-arch">{m.archetype}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function V5Modes({ initialMode = 'battle', profile, setProfile, onExit, onExpedition, toast }) {
  const [tab, setTab] = useState(initialMode);
  const patch = (fn) => setProfile((prev) => { const p = typeof fn === 'function' ? fn(prev) : { ...prev, ...fn }; saveProfile(p); return p; });

  // ------------------------------------------------------------ 对战
  const [battleHero, setBattleHero] = useState('blade');
  const [battleDeckId, setBattleDeckId] = useState(null);
  const [battleKind, setBattleKind] = useState('casual');
  const [activeBattle, setActiveBattle] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  // v6.1：挑战最强 AI / AI 指定卡组或自组最强卡组
  const [challengeEnvDecks, setChallengeEnvDecks] = useState(getHsEnv()?.decks || null);
  const [challengeMastery, setChallengeMastery] = useState(null);
  const [challengeDeckMode, setChallengeDeckMode] = useState('best'); // best | pick
  const [challengeDeckId, setChallengeDeckId] = useState('');
  useEffect(() => {
    let alive = true;
    if (!challengeEnvDecks) loadHsEnv().then((e) => { if (alive) setChallengeEnvDecks(e.decks || []); }).catch(() => {});
    loadHsMastery().then((m) => { if (alive) setChallengeMastery(m); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const challengeBestDeck = useMemo(() => {
    if (!challengeEnvDecks || !challengeEnvDecks.length) return null;
    const mm = {}; for (const d of challengeMastery?.decks || []) mm[d.id] = d;
    return buildBestMetaDeck(challengeEnvDecks, null, { mastery: mm });
  }, [challengeEnvDecks, challengeMastery]);
  const challengePickedDeck = useMemo(() => {
    if (!challengeEnvDecks || !challengeEnvDecks.length) return null;
    return challengeEnvDecks.find((d) => d.id === challengeDeckId) || challengeEnvDecks.find((d) => (d.format || 'standard') === 'standard') || challengeEnvDecks[0];
  }, [challengeEnvDecks, challengeDeckId]);
  const decksOfHero = profile.decks.filter((d) => d.heroId === battleHero);
  const effectiveDeckId = battleDeckId && decksOfHero.some((d) => d.id === battleDeckId) ? battleDeckId : (decksOfHero[0]?.id || null);
  const chosenDeck = decksOfHero.find((d) => d.id === effectiveDeckId);

  const launchBattle = (cfg) => {
    const { cards, mode, opts = {}, factor = 0.9, label = '对战', enemyHero = null, enemyDeck: foeDeckFixed = null, enemyAI = null } = cfg;
    if (!cards || !cards.length) { toast && toast('牌组为空，请先选择或构筑牌组'); return; }
    const seed = seedNow();
    const deckNorm = resolveSpecialDeckCards(cards, { zilliax: cfg.zilliax, beatrixPick: cfg.beatrixPick }).map((c) => (typeof c === 'string' ? { cardId: c, upgraded: false } : { cardId: c.cardId, upgraded: !!c.upgraded }));
    const heroId = cfg.heroId;
    const foes = CLASSES.filter((x) => x !== heroId);
    const foeHero = enemyHero || foes[seed % foes.length];
    const myPower = deckStrengthOf(heroId, deckNorm);
    const foeDeck = foeDeckFixed && foeDeckFixed.length
      ? resolveSpecialDeckCards(foeDeckFixed, {}).map((c) => ({ cardId: c.cardId, upgraded: !!c.upgraded }))
      : buildAdaptiveDeck(foeHero, seed, Math.max(8, myPower * factor), 30);
    const state = createBattle({
      heroId, enemyHeroId: foeHero, seed, playerDeck: deckNorm, enemyDeck: foeDeck, boardTheme: seed, ...opts,
    });
    if (enemyAI) state.enemyAI = enemyAI;
    state.runRef = { heroId, enemyHeroId: foeHero, enemyName: HEROES[foeHero]?.short || '对手', nodeType: mode };
    setLastResult(null);
    setActiveBattle({ state, meta: { ...cfg, heroId, mode, seed, foeHero, label, cards: deckNorm } });
  };

  const finishModeBattle = (state) => {
    const ab = activeBattle; if (!ab) return;
    const won = state.winner === 'player';
    const mode = ab.meta.mode;
    let summary = { won, mode, lines: [] };
    patch((p) => {
      const next = { ...p, wins: p.wins + (won ? 1 : 0), losses: p.losses + (won ? 0 : 1) };
      next.owned = { ...p.owned };
      if (mode === 'ranked') {
        const delta = won ? 28 : -22;
        next.mmr = Math.max(800, p.mmr + delta); next.coins = p.coins + (won ? 20 : 8);
        summary.lines.push(`天梯积分 ${delta > 0 ? '+' : ''}${delta} → ${next.mmr}（${rankOf(next.mmr).name}）`);
        summary.lines.push(`金币 +${won ? 20 : 8}`);
      } else if (mode === 'challenge') {
        next.coins = p.coins + (won ? 25 : 10);
        summary.lines.push(`挑战最强 AI（${ab.meta.label}）：${won ? '击败了最强 AI！' : '惜败，调整牌组后再来'}`);
        summary.lines.push(`金币 +${won ? 25 : 10}`);
      } else if (mode === 'casual') {
        next.coins = p.coins + (won ? 12 : 6);
        summary.lines.push(`金币 +${won ? 12 : 6}`);
      } else if (mode === 'brawl') {
        next.coins = p.coins + (won ? 30 : 10);
        const wk = brawlOfWeek().id;
        const already = p.brawlDone && p.brawlWeek === wk;
        if (won && !already) { next.packs = p.packs + 1; summary.lines.push('酒馆乱斗首胜奖励：卡包 +1'); }
        next.brawlDone = true; next.brawlWeek = wk;
        summary.lines.push(`金币 +${won ? 30 : 10}`);
      } else if (mode === 'arena') {
        const ar = { ...p.arena };
        if (won) ar.wins += 1; else ar.losses += 1;
        if (ar.losses >= 3 || ar.wins >= 3) {
          const rewardCoins = 40 + ar.wins * 25;
          next.coins = p.coins + rewardCoins; next.packs = p.packs + (ar.wins >= 2 ? 1 : 0); next.arena = null;
          summary.lines.push(`竞技场结算：${ar.wins} 胜 ${ar.losses} 负 → 金币 +${rewardCoins}${ar.wins >= 2 ? '，卡包 +1' : ''}`);
        } else { next.arena = ar; summary.lines.push(`竞技场战绩：${ar.wins} 胜 ${ar.losses} 负`); }
      }
      return next;
    });
    setLastResult(summary);
    setActiveBattle(null);
  };

  if (activeBattle) {
    return <V5Battle run={{ heroId: activeBattle.meta.heroId, potions: [], act: 0, floor: 0, deck: activeBattle.meta.cards }} state={activeBattle.state} onFinish={finishModeBattle} onQuit={() => setActiveBattle(null)} />;
  }

  // ------------------------------------------------------------ 各模式面板
  let panel = null;

  if (tab === 'battle') {
    panel = (
      <>
        <div className="v5-modes-panel-head"><h3>对战模式</h3><p>选择主将、模式与你的自定义牌组。新增「挑战最强 AI」：可指定 AI 使用哪套环境卡组，或让 AI 按自己的理解组出当前版本最强卡组，并以专家 AI 驾驶应战。</p></div>
        <HeroPicker value={battleHero} onChange={(h) => { setBattleHero(h); setBattleDeckId(null); }} />
        <div className="v5-mode-row">
          <div className="v5-mode-col">
            <div className="v5-mode-label">对局模式</div>
            <div className="v5-seg">
              <button className={battleKind === 'casual' ? 'on' : ''} onClick={() => setBattleKind('casual')}>休闲对战</button>
              <button className={battleKind === 'ranked' ? 'on' : ''} onClick={() => setBattleKind('ranked')}>排位天梯 <small>{rankOf(profile.mmr).name} {profile.mmr}</small></button>
              <button className={battleKind === 'challenge' ? 'on' : ''} onClick={() => setBattleKind('challenge')}>挑战最强 AI</button>
            </div>
            <p className="v5-mode-desc">{battleKind === 'ranked' ? '积分 ±20 上下，对手会拿出接近你牌组强度的构筑。' : battleKind === 'challenge' ? '对手使用当前版本实时天梯环境牌表 + 专家 AI（束搜索/斩杀/蒙特卡洛推演），不按你的强度放水。' : '不计积分，对手牌组略弱，适合测试新构筑。'}</p>
          </div>
          <div className="v5-mode-col">
            <div className="v5-mode-label">出战牌组</div>
            <select className="v5-select" value={effectiveDeckId || ''} onChange={(e) => setBattleDeckId(e.target.value)}>
              {decksOfHero.map((d) => <option key={d.id} value={d.id}>{d.name}（{d.cards.length} 张）</option>)}
              {!decksOfHero.length && <option value="">尚无该职业牌组</option>}
            </select>
            <div className="v5-mode-preview">
              {chosenDeck ? chosenDeck.cards.slice(0, 8).map((id, i) => <V5Card key={i} card={V5_CARDS[id]} size="mini" />) : <span className="dim">去「牌组构筑」创建一套牌组</span>}
            </div>
          </div>
        </div>
        {battleKind === 'challenge' && (
          <div className="v5-challenge-box">
            <div className="v5-mode-col">
              <div className="v5-mode-label">AI 对手卡组</div>
              <div className="v5-seg sm">
                <button className={challengeDeckMode === 'best' ? 'on' : ''} onClick={() => setChallengeDeckMode('best')}>AI 自组当前最强卡组</button>
                <button className={challengeDeckMode === 'pick' ? 'on' : ''} onClick={() => setChallengeDeckMode('pick')}>指定 AI 卡组</button>
              </div>
              {challengeDeckMode === 'best' ? (
                challengeBestDeck ? (
                  <div className="v5-challenge-deck">
                    <b>{challengeBestDeck.name}</b><span>{CLS_META[challengeBestDeck.heroId]?.short || challengeBestDeck.heroId} · {challengeBestDeck.cards.length} 张 · 均费 {challengeBestDeck.avgCost}</span>
                    <p>{challengeBestDeck.reasoning}</p>
                    <div className="v5-mode-preview">{challengeBestDeck.cards.slice(0, 8).map((id, i) => <V5Card key={i} card={V5_CARDS[id]} size="mini" />)}</div>
                  </div>
                ) : <p className="dim">正在读取当前环境牌表…</p>
              ) : (
                <>
                  <select className="v5-select" value={challengePickedDeck?.id || ''} onChange={(e) => setChallengeDeckId(e.target.value)}>
                    {(challengeEnvDecks || []).map((d) => <option key={d.id} value={d.id}>{d.format === 'standard' ? '标准' : '狂野'} · {d.hsClassCn || CLS_META[d.heroId]?.short || d.heroId} · {d.name}</option>)}
                  </select>
                  {challengePickedDeck && (
                    <div className="v5-challenge-deck">
                      <b>{challengePickedDeck.name}</b><span>{CLS_META[challengePickedDeck.heroId]?.short || challengePickedDeck.heroId} · {challengePickedDeck.deck.length} 张 · 均费 {challengePickedDeck.avgCost}</span>
                      <div className="v5-mode-preview">{challengePickedDeck.deck.slice(0, 8).map((id, i) => <V5Card key={i} card={V5_CARDS[id]} size="mini" />)}</div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
        <div className="v5-mode-actions">
          <button className="v5-btn big" disabled={!chosenDeck || (battleKind === 'challenge' && !(challengeDeckMode === 'best' ? challengeBestDeck : challengePickedDeck))} onClick={() => {
            if (battleKind === 'challenge') {
              const ai = challengeDeckMode === 'best' ? challengeBestDeck : challengePickedDeck;
              if (!ai) { toast && toast('AI 卡组尚未就绪'); return; }
              launchBattle({
                heroId: battleHero, cards: chosenDeck.cards, mode: 'challenge', factor: 1, label: `挑战 · ${ai.name}`,
                enemyDeck: ai.cards || ai.deck, enemyHero: ai.heroId, enemyAI: 'expert',
                zilliax: chosenDeck.zilliax, beatrixPick: chosenDeck.beatrixPick,
              });
            } else {
              launchBattle({ heroId: battleHero, cards: chosenDeck.cards, mode: battleKind, factor: battleKind === 'ranked' ? 0.97 : 0.85, label: battleKind === 'ranked' ? '排位天梯' : '休闲对战', zilliax: chosenDeck.zilliax, beatrixPick: chosenDeck.beatrixPick });
            }
          }}>{battleKind === 'challenge' ? '挑战最强 AI' : '开始对战'}</button>
        </div>
        {lastResult && (
          <div className={`v5-mode-result ${lastResult.won ? 'win' : 'lose'}`}>
            <b>{lastResult.won ? '胜利！' : '败北'}</b>
            {lastResult.lines.map((l, i) => <span key={i}>{l}</span>)}
          </div>
        )}
      </>
    );
  } else if (tab === 'arena') {
    const ar = profile.arena;
    if (!ar) {
      panel = (
        <>
          <div className="v5-modes-panel-head"><h3>竞技场</h3><p>从随机出现的三张牌中选 8 轮（每选 1 张获得 2 张），组建临时牌组，与 AI 对战至 3 胜或 3 负。奖励金币与卡包。</p></div>
          <div className="v5-mode-label">选择主将进入竞技场（入场免费）</div>
          <div className="v5-arena-heroes">
            {CLASSES.map((h) => (
              <button key={h} className="v5-btn" style={{ '--cls': CLS_META[h].color }} onClick={() => patch((p) => ({ ...p, arena: startArena(h, seedNow()) }))}>
                <Crest cls={h} /> {CLS_META[h].name}
              </button>
            ))}
          </div>
        </>
      );
    } else if (ar.step < ar.choices.length) {
      panel = (
        <>
          <div className="v5-modes-panel-head"><h3>竞技场 · 选牌 {ar.step + 1}/8</h3><p>三选一：选中的牌会加入 2 张到你的竞技场牌组。</p></div>
          <div className="v5-arena-picks">
            {ar.choices[ar.step].map((id) => (
              <div key={id} className="v5-arena-pick" onClick={() => patch((p) => { const a = { ...p.arena, choices: p.arena.choices.map((c) => c.slice()), picks: p.arena.picks.slice(), deck: p.arena.deck.slice() }; arenaPick(a, id); return { ...p, arena: a }; })}>
                <V5Card card={V5_CARDS[id]} size="reward" />
              </div>
            ))}
          </div>
          <div className="v5-mode-actions"><button className="v5-btn ghost" onClick={() => patch((p) => ({ ...p, arena: null }))}>放弃本次竞技场</button></div>
        </>
      );
    } else {
      panel = (
        <>
          <div className="v5-modes-panel-head"><h3>竞技场 · 出战</h3><p>当前战绩 {ar.wins} 胜 {ar.losses} 负 · 3 负或 3 胜即结算。</p></div>
          <div className="v5-mode-preview">{ar.deck.slice(0, 12).map((id, i) => <V5Card key={i} card={V5_CARDS[id]} size="mini" />)}</div>
          <div className="v5-mode-actions">
            <button className="v5-btn big" onClick={() => launchBattle({ heroId: ar.heroId, cards: ar.deck, mode: 'arena', factor: 0.9, label: '竞技场', enemyHero: CLASSES[(ar.step + ar.wins + ar.losses + 2) % 5] })}>开始竞技场对局</button>
          </div>
        </>
      );
    }
  } else if (tab === 'brawl') {
    const rule = brawlOfWeek();
    panel = (
      <>
        <div className="v5-modes-panel-head"><h3>酒馆乱斗 · {rule.name}</h3><p>{rule.desc} 每周轮换；每周首胜可获得 1 个卡包。</p></div>
        <HeroPicker value={battleHero} onChange={(h) => { setBattleHero(h); setBattleDeckId(null); }} />
        <div className="v5-mode-row">
          <div className="v5-mode-col">
            <div className="v5-mode-label">出战牌组</div>
            <select className="v5-select" value={effectiveDeckId || ''} onChange={(e) => setBattleDeckId(e.target.value)}>
              {decksOfHero.map((d) => <option key={d.id} value={d.id}>{d.name}（{d.cards.length} 张）</option>)}
              {!decksOfHero.length && <option value="">使用系统预组（初始构筑）</option>}
            </select>
            <p className="v5-mode-desc">{(profile.brawlDone && profile.brawlWeek === rule.id) ? '本周乱斗奖励已领取，仍可继续娱乐。' : '本周首胜奖励：卡包 ×1。'}</p>
          </div>
        </div>
        <div className="v5-mode-actions">
          <button className="v5-btn big" onClick={() => launchBattle({ heroId: battleHero, cards: chosenDeck?.cards || STARTER_DECKS[battleHero], mode: 'brawl', factor: 0.88, label: '酒馆乱斗', opts: rule.opts })}>开始乱斗</button>
        </div>
      </>
    );
  } else if (tab === 'collection') {
    panel = <CollectionPanel profile={profile} patch={patch} />;
  } else if (tab === 'builder') {
    panel = <BuilderPanel profile={profile} patch={patch} toast={toast} />;
  } else if (tab === 'hs') {
    panel = <HsPanel />;
  }

  const curTab = TABS.find((t) => t.id === tab) || TABS[0];
  const navActive = tab === 'battle' || tab === 'arena' || tab === 'brawl' || tab === 'hs' ? 'battle' : tab === 'collection' || tab === 'builder' ? 'collection' : '';

  return (
    <div className="v5-screen v5-modes hs-modes" onClick={(e) => e.stopPropagation()}>
      <div className="hs-home-bg dim" aria-hidden><img src="./v5/board_1.jpg" alt="" draggable={false} /></div>
      <div className="hs-home-vignette" aria-hidden />
      <HsTopBar profile={profile} onBack={onExit} title={curTab.name} sub="模式中心" />
      <div className="hs-tab-ribbon" role="tablist" aria-label="模式分类">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`hs-ribbon-tab ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
            <i>{t.icon}</i><b>{t.name}</b>
          </button>
        ))}
      </div>
      <div className="v5-modes-body hs-modes-body">{panel}</div>
      <HsBottomNav
        active={navActive}
        onHome={onExit}
        onBattle={() => setTab('battle')}
        onExpedition={onExpedition || onExit}
        onCollection={() => setTab('collection')}
        onPacks={() => setTab('collection')}
      />
    </div>
  );
}

// ================================================================ 收藏 / 开包
function CollectionPanel({ profile, patch }) {
  const [filterCls, setFilterCls] = useState('all');
  const [filterRar, setFilterRar] = useState('all');
  const [reveal, setReveal] = useState(null);
  const [opening, setOpening] = useState(false);
  const timerRef = useRef(null);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const all = useMemo(() => V5_CARD_LIST.filter((c) => !c.hs && c.cls !== 'token' && !c.token && c.id !== 'coin' && c.rarity !== 'unused'), []);
  const list = all.filter((c) => (filterCls === 'all' || c.cls === filterCls) && (filterRar === 'all' || c.rarity === filterRar));
  const ownedKinds = all.filter((c) => (profile.owned[c.id] || 0) > 0).length;

  const doOpen = () => {
    if (profile.packs <= 0 || opening) return;
    setOpening(true);
    timerRef.current = setTimeout(() => {
      let cards = null;
      patch((p) => {
        if (p.packs <= 0) return p;
        const copy = { ...p, owned: { ...p.owned }, totalPacks: p.totalPacks || 0 };
        cards = openPack(copy, seedNow());
        copy.packs -= 1;
        return copy;
      });
      setReveal(cards); setOpening(false);
    }, 420);
  };

  return (
    <>
      <div className="v5-modes-panel-head"><h3>收藏与开包</h3><p>已收集 {ownedKinds}/{all.length} 种卡牌 · 累计开包 {profile.totalPacks || 0} 个</p></div>
      <div className="v5-collect-top">
        <button className="v5-btn" disabled={profile.coins < 100} onClick={() => patch((p) => { const c = { ...p }; if (buyPack(c)) return c; return p; })}>购买卡包（100 金币）</button>
        <button className="v5-btn big gold" disabled={profile.packs <= 0 || opening} onClick={doOpen}>打开卡包 {opening ? '…' : `（剩 ${profile.packs}）`}</button>
        <span className="dim">重复卡牌自动分解为奥术之尘（普通 5 / 稀有 20 / 史诗 100 / 传说 400）</span>
      </div>
      <div className="v5-collect-filters">
        <button className={filterCls === 'all' ? 'on' : ''} onClick={() => setFilterCls('all')}>全部职业</button>
        {KAMIDAI_CLASSES.map((h) => <button key={h} className={filterCls === h ? 'on' : ''} onClick={() => setFilterCls(h)}>{CLS_META[h].short}</button>)}
        <button className={filterCls === 'neutral' ? 'on' : ''} onClick={() => setFilterCls('neutral')}>中立</button>
        <span className="v5-filter-gap" />
        {['all', 'common', 'rare', 'epic', 'legendary'].map((r) => <button key={r} className={filterRar === r ? 'on' : ''} onClick={() => setFilterRar(r)}>{r === 'all' ? '全部稀有度' : RARITY_META[r].name}</button>)}
      </div>
      <div className="v5-collect-grid">
        {list.map((c) => {
          const n = profile.owned[c.id] || 0;
          return (
            <div key={c.id} className={`v5-collect-item ${n ? '' : 'not-owned'}`}>
              <V5Card card={c} size="pick" />
              <span className={`v5-collect-count ${n ? '' : 'zero'}`}>{n ? `×${n}` : '未拥有'}</span>
            </div>
          );
        })}
      </div>
      {(reveal || opening) && (
        <div className="v5-pack-mask" onClick={() => reveal && setReveal(null)}>
          <div className="v5-pack-reveal" onClick={(e) => e.stopPropagation()}>
            {opening && <div className="v5-pack-opening"><div className="v5-pack-box">神</div><p>卡包开启中…</p></div>}
            {reveal && (
              <>
                <h3>卡包开启！</h3>
                <div className="v5-pack-cards">
                  {reveal.map((r, i) => (
                    <div key={i} className={`v5-pack-card rz-${r.rarity}`} style={{ '--i': i }}>
                      <V5Card card={V5_CARDS[r.cardId]} size="reward" />
                      <span className="v5-pack-tag" style={{ color: RARITY_META[r.rarity].color }}>{RARITY_META[r.rarity].name}{r.new ? ' · 新卡' : ` · 分解 +${r.dust}`}</span>
                    </div>
                  ))}
                </div>
                <button className="v5-btn big" onClick={() => setReveal(null)}>收入收藏</button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

// ================================================================ 炉石数据图鉴 / 环境熟练度
function HsPanel() {
  const [sub, setSub] = useState('env');
  const [stats, setStats] = useState(null);
  const [env, setEnv] = useState(null);
  const [mastery, setMastery] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [err, setErr] = useState('');
  const [fmt, setFmt] = useState('all');
  const [era, setEra] = useState('all');
  const [q, setQ] = useState('');
  const [typeF, setTypeF] = useState('all');
  const [clsF, setClsF] = useState('all');
  const [scopeF, setScopeF] = useState('standard'); // v6.1：默认只显示当前标准环境可用卡牌
  const [setF, setSetF] = useState('all');
  const [limit, setLimit] = useState(48);
  const [expanded, setExpanded] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const loadAll = () => Promise.all([loadHsStats(), loadHsEnv(), loadHsMastery()])
    .then(([s, e, m]) => { setStats(s); setEnv(e); setMastery(m); })
    .catch((e) => setErr(String(e.message || e)));
  useEffect(() => {
    let alive = true;
    Promise.all([loadHsStats(), loadHsEnv(), loadHsMastery()])
      .then(([s, e, m]) => { if (!alive) return; setStats(s); setEnv(e); setMastery(m); })
      .catch((e) => { if (alive) setErr(String(e.message || e)); });
    return () => { alive = false; };
  }, []);
  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true); setErr('');
    try { await refreshHsEnv(); setCatalog(null); await loadAll(); } catch (e) { setErr(String(e.message || e)); }
    setRefreshing(false);
  };
  useEffect(() => {
    if (sub !== 'cards' || catalog) return;
    loadHsCatalog().then((c) => setCatalog(c)).catch((e) => setErr(String(e.message || e)));
  }, [sub, catalog]);
  if (err) return <div className="v5-modes-panel-head"><h3>炉石数据</h3><p>加载失败：{err}</p></div>;
  if (!stats || !env) return <div className="v5-modes-panel-head"><h3>炉石数据</h3><p>正在读取炉石全卡数据与环境卡组…</p></div>;
  const masteryMap = new Map((mastery?.decks || []).map((d) => [d.id, d]));
  const decks = env.decks.filter((d) => masteryMap.has(d.id) || true).filter((d) => (fmt === 'all' || d.format === fmt) && (era === 'all' || d.era === era));
  const standardCount = catalog ? catalog.filter((c) => STANDARD_SETS.includes(c.set)).length : 0;
  const filtered = catalog ? catalog.filter((c) => {
    if (scopeF === 'standard' && !STANDARD_SETS.includes(c.set)) return false;
    if (setF !== 'all' && c.set !== setF) return false;
    if (q && !(c.name.includes(q) || c.text.includes(q))) return false;
    if (typeF !== 'all' && c.type !== typeF) return false;
    if (clsF !== 'all' && c.cls !== clsF) return false;
    return true;
  }) : [];
  const setOptions = catalog ? [...new Set(catalog.map((c) => c.set))].sort((a, b) => {
    const ia = STANDARD_SETS.indexOf(a), ib = STANDARD_SETS.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return a.localeCompare(b);
  }) : [];
  const m = mastery?.summary;
  return (
    <>
      <div className="v5-modes-panel-head">
        <h3>炉石实时天梯 · 全卡数据 · 标准 / 狂野</h3>
        <p>全卡数据来自 HearthSim / HearthstoneJSON（{stats.rawCollectible} 张可收集卡，其中 {stats.playableCards} 张随从/法术/武器）；环境牌表由 <code>scripts/v5-hs-ladder.mjs</code> 自动爬取 <b>Vicious Syndicate Data Reaper</b> 最新标准/狂野周报，当前为标准 #{env.reports?.standard?.id || '?'} + 狂野 #{env.reports?.wild?.id || '?'} 共 {stats.envDeckCount} 套真实天梯卡组（{stats.envDecksByFormat.standard} 标准 + {stats.envDecksByFormat.wild} 狂野），译制 {stats.translationStats.total} 张进入对局引擎，用于自对抗训练、熟练度评估与任意自定义牌组的环境分析。</p>
      </div>
      <div className="v5-hs-live">
        <div className="v5-hs-live-main">
          <span className="v5-hs-live-dot" />
          <div>
            <b>实时天梯牌表 · 自动更新</b>
            <span>上次更新：{fmtTime(env.updatedAt)} · 每日自动重爬（Windows 计划任务 / GitHub Actions）</span>
          </div>
          {env.reports?.standard && <a className="v5-hs-report" href={env.reports.standard.url} target="_blank" rel="noreferrer">标准周报 #{env.reports.standard.id} · {env.reports.standard.deckCount} 套 ↗</a>}
          {env.reports?.wild && <a className="v5-hs-report" href={env.reports.wild.url} target="_blank" rel="noreferrer">狂野周报 #{env.reports.wild.id} · {env.reports.wild.deckCount} 套 ↗</a>}
        </div>
        <button className="v5-btn sm" disabled={refreshing} onClick={onRefresh}>{refreshing ? '正在检查…' : '↻ 检查最新牌表'}</button>
      </div>
      <div className="v5-hs-stats">
        <div><b>{stats.rawCollectible}</b><span>可收集卡牌</span></div>
        <div><b>{stats.typeCounts.MINION}</b><span>随从</span></div>
        <div><b>{stats.typeCounts.SPELL}</b><span>法术</span></div>
        <div><b>{stats.typeCounts.WEAPON}</b><span>武器</span></div>
        <div><b>{stats.envDeckCount}</b><span>真实天梯卡组</span></div>
        <div><b>{stats.translationStats.total}</b><span>引擎译制卡</span></div>
        <div><b>{m ? m.avgMastery : '—'}</b><span>AI 全卡组熟练度</span></div>
      </div>
      <div className="v5-seg v5-hs-sub">
        <button className={sub === 'env' ? 'on' : ''} onClick={() => setSub('env')}>天梯牌表与熟练度</button>
        <button className={sub === 'cards' ? 'on' : ''} onClick={() => setSub('cards')}>炉石全卡图鉴</button>
        <button className={sub === 'about' ? 'on' : ''} onClick={() => setSub('about')}>训练与数据说明</button>
      </div>
      {sub === 'env' && (
        <>
          {m && (
            <div className="v5-hs-summary">
              <b>全卡组熟练度 {m.avgMastery} / 100</b>
              <span>同格式对局胜率 {(m.avgWinrate * 100).toFixed(1)}% · 镜像胜旧版 AI {(m.avgMirrorOld * 100).toFixed(1)}% · 对随机 AI {(m.avgRandomWinrate * 100).toFixed(1)}% · 权重训练验证 {((m.weightsVsInitial || 0.5) * 100).toFixed(1)}%</span>
              <small>评级：≥85 顶级 · ≥70 精通 · ≥55 熟练；AI 驾驶员使用 2 层束搜索 + 斩杀搜索，对手为快速贪心 AI；每套牌 8 局采样。</small>
            </div>
          )}
          <div className="v5-collect-filters">
            {[['all', '全部环境'], ['standard', '标准'], ['wild', '狂野']].map(([k, l]) => <button key={k} className={fmt === k ? 'on' : ''} onClick={() => setFmt(k)}>{l}</button>)}
            <span className="v5-mode-label" style={{ marginLeft: 8 }}>期数</span>
            <select className="v5-select sm" value={era} onChange={(e) => setEra(e.target.value)}>
              <option value="all">全部期数</option>
              {env.eras.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>
          <div className="v5-hs-decks">
            {decks.sort((a, b) => ((masteryMap.get(b.id)?.mastery) || 0) - ((masteryMap.get(a.id)?.mastery) || 0)).map((d) => {
              const md = masteryMap.get(d.id); const open = expanded === d.id;
              return (
                <div key={d.id} className={`v5-hs-deck ${open ? 'open' : ''}`} onClick={() => setExpanded(open ? null : d.id)}>
                  <div className="v5-hs-deck-head">
                    <span className={`v5-hs-fmt ${d.format}`}>{d.format === 'standard' ? '标准' : '狂野'}</span>
                    <b>{d.name}</b>
                    <span className="v5-hs-en">{d.nameEn} · {d.hsClassCn} · #{d.rank}</span>
                    <span className="v5-hs-deck-meta">{d.deck.length} 张 · 均费 {d.avgCost} · {d.archetype === 'aggro' ? '快攻' : d.archetype === 'control' ? '控制' : '中速'}</span>
                    <em className={`v5-hs-mastery ${md ? (md.mastery >= 85 ? 'top' : md.mastery >= 70 ? 'good' : '') : ''}`}>{md ? md.mastery : '—'}</em>
                  </div>
                  {md && <div className="v5-hs-deck-stats">
                    <span>同格式胜率 {(md.winrate * 100).toFixed(0)}%</span><span>镜像 {(md.mirrorOld * 100).toFixed(0)}%</span><span>对随机 {(md.randomWinrate * 100).toFixed(0)}%</span><span>均 {md.avgTurns} 回合</span>
                    {d.sourceUrl && <a href={d.sourceUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>牌表来源 ↗</a>}
                    {d.reportUrl && <a href={d.reportUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>周报 #{d.reportId} ↗</a>}
                  </div>}
                  {open && <div className="v5-hs-deck-list">
                    {Object.entries(d.deck.reduce((acc, id) => { acc[id] = (acc[id] || 0) + 1; return acc; }, {})).sort((a, b) => (env.cards[a[0]]?.cost || 0) - (env.cards[b[0]]?.cost || 0)).map(([id, n]) => (
                      <span key={id} className="v5-hs-chip" title={env.cards[id]?.desc || ''}><i>{env.cards[id]?.cost ?? '?'}</i>{env.cards[id]?.name || id} ×{n}</span>
                    ))}
                  </div>}
                </div>
              );
            })}
          </div>
        </>
      )}
      {sub === 'cards' && (
        <>
          <div className="v5-hs-search">
            <input className="v5-input" placeholder="搜索卡牌（名称 / 效果文本）" value={q} onChange={(e) => { setQ(e.target.value); setLimit(48); }} />
            <select className="v5-select sm" value={scopeF} onChange={(e) => { setScopeF(e.target.value); setSetF('all'); setLimit(48); }}>
              <option value="standard">标准环境（仅当前可用）</option>
              <option value="wild">狂野（全部扩展包）</option>
            </select>
            <select className="v5-select sm" value={setF} onChange={(e) => { setSetF(e.target.value); setLimit(48); }}>
              <option value="all">全部版本</option>
              {setOptions.filter((s) => scopeF !== 'standard' || STANDARD_SETS.includes(s)).map((s) => <option key={s} value={s}>{SET_NAMES[s] || s}（{s}）{STANDARD_SETS.includes(s) ? ' · 标准' : ''}</option>)}
            </select>
            <select className="v5-select sm" value={typeF} onChange={(e) => { setTypeF(e.target.value); setLimit(48); }}>
              <option value="all">全部类型</option><option value="MINION">随从</option><option value="SPELL">法术</option><option value="WEAPON">武器</option>
            </select>
            <select className="v5-select sm" value={clsF} onChange={(e) => { setClsF(e.target.value); setLimit(48); }}>
              <option value="all">全部职业</option>
              {Object.entries(env.classesCn).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <span className="v5-hs-hit">命中 {filtered.length} 张 · {scopeF === 'standard' ? `标准可用 ${standardCount} 张` : `全部 ${stats.catalogCount} 张`}</span>
          </div>
          <div className="v5-set-quick">
            <button className={setF === 'all' ? 'on' : ''} onClick={() => setSetF('all')}>全部版本</button>
            {STANDARD_SETS.map((s) => <button key={s} className={setF === s ? 'on' : ''} onClick={() => { setScopeF('standard'); setSetF(s); setLimit(48); }}>{SET_NAMES[s] || s}</button>)}
          </div>
          {!catalog ? <p className="dim">正在载入 7400+ 张炉石卡牌图鉴…</p> : (
            <>
              <div className="v5-hs-cards">
                {filtered.slice(0, limit).map((c) => {
                  const v5id = 'hs_' + String(c.id).toLowerCase();
                  const runes = CARD_RUNES[v5id];
                  return (
                    <div key={c.id} className={`v5-hs-card t-${c.type.toLowerCase()}`}>
                      <div className="v5-hs-card-top"><i>{c.cost}</i><b>{c.name}</b><span>{c.type === 'MINION' ? `${c.atk}/${c.hp}` : c.type === 'WEAPON' ? `${c.atk}/${c.hp}` : ''}</span></div>
                      <div className="v5-hs-card-meta">{env.classesCn[c.cls] || c.cls} · {c.type === 'MINION' ? '随从' : c.type === 'WEAPON' ? '武器' : '法术'} · {SET_NAMES[c.set] || c.set} {runes ? <RuneRow runes={runes} compact /> : null}</div>
                      <p>{c.text || '（无效果文本）'}</p>
                    </div>
                  );
                })}
              </div>
              {!filtered.length && <p className="dim">该版本 / 筛选条件下没有卡牌。</p>}
              {limit < filtered.length && <button className="v5-btn" style={{ marginTop: 10 }} onClick={() => setLimit(limit + 72)}>加载更多（还有 {filtered.length - limit} 张）</button>}
            </>
          )}
        </>
      )}
      {sub === 'about' && (
        <div className="v5-hs-about">
          <h4>数据来源</h4>
          <p>炉石全卡数据来自 <b>HearthSim / HearthstoneJSON</b>（GitHub 仓库 <code>HearthSim/hs-data</code> 的社区维护构建），接口：<code>https://api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json</code>。原始可收集卡 {stats.rawCollectible} 张（随从 {stats.typeCounts.MINION} / 法术 {stats.typeCounts.SPELL} / 武器 {stats.typeCounts.WEAPON}），已全部收录进「炉石全卡图鉴」。</p>
          <h4>实时天梯牌表（自动更新）</h4>
          <p>环境牌表不再是自动凑卡：<code>scripts/v5-hs-ladder.mjs</code> 会自动发现并抓取 <b>Vicious Syndicate Data Reaper</b> 最新标准/狂野周报的每一套牌组页，解析真实卡表与炉石官方牌表代码（deckstring），再通过 <code>scripts/hs-translate.mjs</code> 译制进对局引擎。当前为标准 #{env.reports?.standard?.id || '?'}（{env.reports?.standard?.deckCount || 0} 套）与狂野 #{env.reports?.wild?.id || '?'}（{env.reports?.wild?.deckCount || 0} 套），更新于 {fmtTime(env.updatedAt)}。自动更新由 <code>scripts/v5-auto-update.ps1</code>（Windows 计划任务每日）与 <code>.github/workflows/hs-ladder-auto.yml</code>（GitHub Actions 每日）驱动：重爬牌表 → 重新译制 → 重训熟练度 → 重新构建，也可在页面上方点击「↻ 检查最新牌表」手动刷新。</p>
          <h4>环境卡组译制说明</h4>
          <p>全卡图鉴沿用炉石原数据（{stats.catalogCount} 张）；进入对局引擎的译制卡保留炉石原版中文效果文本，按本作「2×费用+1」白板基准对随从身材做平衡收敛，并尽可能解析为 KAMIDAI 关键词与近似效果（战吼/亡语/法术/连击/过载/冲锋/嘲讽/圣盾/吸血等）；英雄牌与地标近似为一次性法术；周报中个别无法解析的卡牌会跳过并在牌组数据里记录。分析对局不足 30 张的牌组会按原比例循环补足到 30 张，保证对手牌库大小公平。</p>
          <h4>自对抗训练</h4>
          <p><code>scripts/v5-hs-train.mjs</code> 以 {stats.envDeckCount} 套真实天梯牌表 + KAMIDAI 起始牌组为对局池，候选权重与当前权重在对称配对（交换牌组与先后手）下自对弈；验证集 52 局对比初始权重：{((m?.weightsVsInitial || 0.5) * 100).toFixed(1)}%。全卡组熟练度由 3 项组成：同格式环境对局（束搜索 AI 对快速 AI）、镜像对旧版 AI、对随机 AI 胜率。</p>
          <h4>11 位炉石英雄</h4>
          <p>炉石 11 职业（战士/圣骑士/牧师/死亡骑士/术士/恶魔猎手/法师/萨满/潜行者/猎人/德鲁伊）已作为可玩英雄加入游戏：各自拥有炉石原版英雄技能（如全副武装、援军、食尸鬼冲锋、变形、恶魔之爪）、杀戮尖塔式职业被动、角色故事、专属初始遗物，以及取自该职业实时天梯牌表的 18 张起始牌组；英雄肖像与各职业卡面底图均来自 HearthstoneJSON 原始美术。</p>
          <h4>任意自定义卡组分析</h4>
          <p>在「牌组构筑 · AI」中点击「开始 AI 分析」，除胜率/曲线/Combo 外，会自动与炉石标准与狂野环境卡组逐一对局，输出标准胜率、狂野胜率与逐套对局结果；支持 1–40 张任意数量、任意组合的自定义卡组。</p>
        </div>
      )}
    </>
  );
}

// ================================================================ 构筑 / AI 分析
function BuilderPanel({ profile, patch, toast }) {
  const [heroId, setHeroId] = useState('mage');
  const [cards, setCards] = useState([...STARTER_DECKS.mage]);
  const [name, setName] = useState('我的构筑');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(60);
  const [analysis, setAnalysis] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [sideboard, setSideboard] = useState([]); // v6.1：ETC 乐队 / 下水道之王 的 3 张备牌
  const [zilliax, setZilliax] = useState([]); // v6.1：奇利亚斯豪华版3000型 2 个模块
  const [pickSB, setPickSB] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [codeOut, setCodeOut] = useState('');
  const [codeReport, setCodeReport] = useState(null);
  const [fmtF, setFmtF] = useState('standard');
  const [beatrixPick, setBeatrixPick] = useState(null);
  const [loadedDeckId, setLoadedDeckId] = useState(profile.decks[0]?.id || null);
  const [games, setGames] = useState(12);
  const [hsEnv, setHsEnv] = useState(getHsEnv());
  useEffect(() => { let alive = true; if (!hsEnv) loadHsEnv().then((e) => { if (alive) setHsEnv(e); }).catch(() => {}); return () => { alive = false; }; }, [hsEnv]);

  const pool = useMemo(() => {
    const ids = [...poolFor(heroId)].filter((id) => V5_CARDS[id] && !V5_CARDS[id].token && V5_CARDS[id].rarity !== 'unused' && (fmtF === 'wild' || isStandardCard(V5_CARDS[id])));
    return ids.sort((a, b) => V5_CARDS[a].cost - V5_CARDS[b].cost || V5_CARDS[a].name.localeCompare(V5_CARDS[b].name, 'zh'));
  }, [heroId, fmtF]);
  const counts = useMemo(() => { const m = {}; for (const id of cards) { const base = id.replace(/\+$/, ''); m[base] = (m[base] || 0) + 1; } return m; }, [cards]);
  const q = search.trim().toLowerCase();
  const filteredPool = pool.filter((id) => {
    const c = V5_CARDS[id]; const f = filter;
    if (f !== 'all' && !((f === 'cheap' && c.cost <= 2) || (f === 'keyword' && ((c.kw || []).length || c.combo?.length || c.chooseOne?.length || c.quest || c.hero || c.location)) || c.rarity === f || c.type === f || (typeof c.cls === 'string' && c.cls === f))) return false;
    if (q && !((c.name || '').toLowerCase().includes(q) || (c.text || '').toLowerCase().includes(q))) return false;
    return true;
  });

  const ruleInfo = useMemo(() => deckRuleInfo(cards, { sideboard, zilliax }), [cards, sideboard, zilliax]);
  const validation = useMemo(() => validateDeck(heroId, cards, { sideboard, zilliax }), [heroId, cards, sideboard, zilliax]);
  const switchHero = (h) => { setHeroId(h); setCards([...STARTER_DECKS[h]]); setName('我的' + CLS_META[h].short); setAnalysis(null); setSideboard([]); setZilliax([]); setPickSB(false); setBeatrixPick(null); setCodeOut(''); setCodeReport(null); };
  const add = (id) => {
    const c = V5_CARDS[id]; if (!c) return;
    if (pickSB && (ruleInfo.etc || ruleInfo.beastKing)) {
      if (sideboard.length >= 3) { toast && toast('备牌最多 3 张，点击已选备牌可移除'); return; }
      if (ruleInfo.beastKing && c.race !== 'BEAST') { toast && toast('下水道之王只能私藏野兽牌'); return; }
      if (ruleInfo.etc && id === DECK_RULE_IDS.etc[0]) { toast && toast('不能把乐队经理本人放进乐队'); return; }
      setSideboard([...sideboard, id]); setAnalysis(null); return;
    }
    const max = deckMaxCopies(c);
    const total = cards.filter((x) => x.replace(/\+$/, '') === id).length;
    if (total >= max) { toast && toast(max === 1 ? '传说卡牌只能带 1 张' : '同一张卡最多带 2 张'); return; }
    if (cards.length >= ruleInfo.size) { toast && toast(`牌组最多 ${ruleInfo.size} 张（特殊牌规则）`); return; }
    const cost = Number(c.cost) || 0;
    if (ruleInfo.oddOnly && cost % 2 === 0) { toast && toast(`噬月者巴库：只能带奇数费用牌（这张是 ${cost} 费）`); return; }
    if (ruleInfo.evenOnly && cost % 2 === 1) { toast && toast(`吉恩·格雷迈恩：只能带偶数费用牌（这张是 ${cost} 费）`); return; }
    if (c.runes) {
      const cur = deckRuneTotals(cards);
      const merged = { blood: Math.max(cur.blood, c.runes.blood || 0), frost: Math.max(cur.frost, c.runes.frost || 0), unholy: Math.max(cur.unholy, c.runes.unholy || 0) };
      if (merged.blood + merged.frost + merged.unholy > 3) {
        toast && toast(`死亡骑士符文槽不足：加入后需要 红${merged.blood}/蓝${merged.frost}/绿${merged.unholy}，3 个符文槽内放不下`);
        return;
      }
    }
    setCards([...cards, id]); setAnalysis(null);
  };
  const addSideboard = (id) => {
    const c = V5_CARDS[id]; if (!c || sideboard.length >= 3) return;
    if (ruleInfo.beastKing && c.race !== 'BEAST') { toast && toast('下水道之王只能私藏野兽牌'); return; }
    if (ruleInfo.etc && id === DECK_RULE_IDS.etc[0]) { toast && toast('不能把乐队经理本人放进乐队'); return; }
    setSideboard([...sideboard, id]); setAnalysis(null);
  };
  const removeSideboard = (idx) => { const ns = sideboard.slice(); ns.splice(idx, 1); setSideboard(ns); setAnalysis(null); };
  const toggleZilliax = (mid) => {
    let nz;
    if (zilliax.includes(mid)) nz = zilliax.filter((x) => x !== mid);
    else if (zilliax.length >= 2) nz = [zilliax[1], mid];
    else nz = [...zilliax, mid];
    setZilliax(nz); setAnalysis(null);
  };
  const remove = (id) => {
    const idx = cards.lastIndexOf(id);
    const idxBase = cards.findIndex((x) => x.replace(/\+$/, '') === id);
    const i = idx >= 0 ? idx : idxBase;
    if (i < 0) return;
    const nc = [...cards]; nc.splice(i, 1); setCards(nc); setAnalysis(null);
  };
  const loadDeck = (id) => {
    const d = profile.decks.find((x) => x.id === id); if (!d) return;
    setLoadedDeckId(id); setHeroId(d.heroId); setCards([...d.cards]); setName(d.name);
    setSideboard(Array.isArray(d.sideboard) ? [...d.sideboard] : []);
    setZilliax(Array.isArray(d.zilliax) ? [...d.zilliax] : []);
    setBeatrixPick(d.beatrixPick || null);
    setAnalysis(null); setCodeOut(''); setPickSB(false); setCodeReport(null);
  };
  const save = () => {
    if (!cards.length) { toast && toast('至少需要 1 张牌'); return; }
    const v = validateDeck(heroId, cards, { sideboard, zilliax });
    if (!v.ok) { toast && toast(v.errors[0] || '牌组不符合规则'); return; }
    let saved = null;
    const extra = { sideboard, zilliax, beatrixPick };
    patch((p) => {
      const np = { ...p, decks: p.decks.slice() };
      const i = loadedDeckId ? np.decks.findIndex((d) => d.id === loadedDeckId) : -1;
      if (i >= 0) { np.decks[i] = { ...np.decks[i], heroId, cards: [...cards], name: name || np.decks[i].name, sideboard: [...sideboard], zilliax: [...zilliax], beatrixPick }; saved = np.decks[i]; }
      else saved = addDeck(np, heroId, cards, name || '自定义牌组', extra);
      return np;
    });
    setLoadedDeckId(saved?.id || loadedDeckId);
    toast && toast('牌组已保存');
  };
  const importCode = () => {
    try {
      const res = decodeDeckCode(codeInput);
      setHeroId(res.heroId); setCards(res.cardIds); setName('导入的牌组');
      setSideboard(Array.isArray(res.sideboard) ? res.sideboard.map((s) => s.cardId) : []);
      setZilliax([]); setBeatrixPick(null); setLoadedDeckId(null);
      setFmtF(res.format === 'wild' ? 'wild' : 'standard');
      setAnalysis(null); setCodeOut(''); setCodeReport(res);
      toast && toast(`已导入 ${CLS_META[res.heroId]?.short || res.heroId} 牌组：${res.totalCards} 张${res.legality.warnings.length ? '（' + res.legality.warnings.join('；') + '）' : ''}`);
    } catch (e) { toast && toast('导入失败：' + (e.message || e)); }
  };
  const exportCode = () => {
    try {
      const res = encodeDeckCode(heroId, cards, { sideboard, format: fmtF });
      setCodeOut(res.code); setCodeInput(res.code);
      setCodeReport((prev) => prev ? { ...prev, code: res.code } : null);
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(res.code).catch(() => {});
      toast && toast(`已生成炉石卡组代码（${res.exported} 张）${res.unknown.length ? '，' + res.unknown.length + ' 张无法编码' : ''}`);
    } catch (e) { toast && toast('导出失败：' + (e.message || e)); }
  };
  const del = () => {
    if (!loadedDeckId) return;
    patch((p) => { const np = { ...p, decks: p.decks.slice() }; removeDeck(np, loadedDeckId); return np; });
    setLoadedDeckId(null); toast && toast('牌组已删除');
  };
  const runAnalysis = async (deckCards = cards) => {
    if (!deckCards.length) { toast && toast('牌组为空，无法分析'); return; }
    setAnalyzing(true); setAnalysis(null);
    let envData = hsEnv;
    try { envData = await loadHsEnv(); } catch (e) { envData = hsEnv; }
    setTimeout(() => {
      try {
        const resolved = resolveSpecialDeckCards(deckCards, { zilliax, beatrixPick }).map((c) => c.cardId);
        const res = analyzeDeck(heroId, resolved, { games, envDecks: envData?.decks || undefined, envData, heroId, sideboard, zilliax });
        setAnalysis(res);
      } catch (e) { console.error(e); toast && toast('分析失败'); }
      setAnalyzing(false);
    }, 40);
  };

  const groups = useMemo(() => {
    const m = new Map();
    for (const id of cards) { const k = id.replace(/\+$/, ''); m.set(k, (m.get(k) || 0) + 1); }
    return [...m.entries()].sort((a, b) => V5_CARDS[b[0]].cost - V5_CARDS[a[0]].cost);
  }, [cards]);
  const maxCurve = analysis ? Math.max(1, ...analysis.curve) : 1;

  return (
    <>
      <div className="v5-modes-panel-head"><h3>牌组构筑 · AI 分析</h3><p>标准构筑规则：正好 <b>{DECK_BASE_SIZE}</b> 张，传说限 1 张、其余限 2 张；特殊牌会改写规则：雷纳索尔王子（40 张 / 40 血）、裂魂者阿扎莉娜（20 张 + 20 张敌方复制）、时空大盗拉法姆（40 张）、噬月者巴库（仅奇数牌）、吉恩·格雷迈恩（仅偶数牌）、奇利亚斯豪华版3000型（任选 2 个模块）、乐队经理精英牛头人酋长（牛里藏 3 张备牌）、下水道之王（私藏 3 张野兽）、指挥官碧阿崔克丝（2 费随从 + 10 张复制）；死亡骑士需满足红/蓝/绿符文各 ≤ 3。支持炉石官方卡组代码导入 / 导出。</p></div>
      <div className="v5-builder-top">
        <div className="v5-builder-decks">
          <span className="v5-mode-label">我的牌组</span>
          <select className="v5-select" value={loadedDeckId || ''} onChange={(e) => loadDeck(e.target.value)}>
            <option value="">— 新建牌组 —</option>
            {profile.decks.map((d) => <option key={d.id} value={d.id}>{d.name}（{CLS_META[d.heroId]?.short} · {d.cards.length} 张）</option>)}
          </select>
          {loadedDeckId && <button className="v5-btn ghost sm" onClick={del}>删除</button>}
        </div>
        <div className="v5-builder-name">
          <span className="v5-mode-label">牌组名</span>
          <input className="v5-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={18} />
          <button className="v5-btn sm" onClick={save}>保存牌组</button>
        </div>
        <div className="v5-builder-hero">
          {CLASSES.map((h) => <button key={h} className={`v5-pill ${heroId === h ? 'on' : ''}`} style={{ '--cls': CLS_META[h].color }} onClick={() => switchHero(h)}>{CLS_META[h].short}</button>)}
        </div>
      </div>
      <div className="v5-deckcode-row">
        <textarea className="v5-input v5-deckcode-input" rows={2} placeholder="粘贴炉石传说卡组代码（例如 AAE...），支持从游戏直接复制的一整段文本" value={codeInput} onChange={(e) => setCodeInput(e.target.value)} />
        <div className="v5-deckcode-btns">
          <button className="v5-btn sm gold" onClick={importCode}>{'⬇ 导入卡组代码'}</button>
          <button className="v5-btn sm" onClick={exportCode}>{'⬆ 导出卡组代码'}</button>
          {codeOut && <span className="v5-deckcode-out" title="点击复制" onClick={() => { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(codeOut); toast && toast('已复制卡组代码'); }}>{codeOut}</span>}
        </div>
      </div>
      {codeReport && (
        <div className="v5-special-panel v5-deckcode-report">
          <div className="v5-special-title">卡组代码解析 · {CLS_META[codeReport.heroId]?.name || codeReport.heroId} · {codeReport.totalCards} 张（{codeReport.uniqueCards} 种）· 平均费用 {codeReport.avgCost} · {codeReport.formatName}</div>
          <div className="v5-curve" style={{ margin: '6px 0' }}>
            {codeReport.curve.map((n, i) => n > 0 ? (
              <div key={i} className="v5-curve-col" {...tip(<div className="v5-tipsmall"><b>{i} 费 ×{n}</b></div>)}>
                <span>{n}</span><i style={{ height: `${Math.round((n / Math.max(1, ...codeReport.curve)) * 100)}%` }} /><em>{i}</em>
              </div>
            ) : null)}
          </div>
          <div className={`v5-deck-status ${codeReport.legality.ok ? 'ok' : 'bad'}`}>
            {codeReport.legality.ok
              ? <div className="v5-deck-ok">✓ 牌组构筑规则校验通过（{codeReport.legality.size} 张）</div>
              : codeReport.legality.errors.slice(0, 4).map((e, i) => <div key={'e' + i} className="v5-deck-err">· {e}</div>)}
            {codeReport.legality.warnings.map((w, i) => <div key={'w' + i} className="v5-deck-rule">⚠ {w}</div>)}
          </div>
          <div className="v5-analysis-verdict" style={{ marginTop: 6 }}>{codeReport.report.verdict}</div>
          {codeReport.report.suggestions.slice(0, 5).map((s, i) => <p key={'s' + i} className="v5-analysis-sug">· {s}</p>)}
        </div>
      )}

      <div className="v5-builder-layout">
        <div className="v5-builder-pool">
          <div className="v5-collect-filters" style={{ marginBottom: 6 }}>
            <button className={fmtF === 'standard' ? 'on' : ''} onClick={() => { setFmtF('standard'); setLimit(60); }}>标准环境</button>
            <button className={fmtF === 'wild' ? 'on' : ''} onClick={() => { setFmtF('wild'); setLimit(60); }}>狂野（全卡）</button>
            {(ruleInfo.etc || ruleInfo.beastKing) && (
              <button className={pickSB ? 'on v5-pick-sb-on' : 'v5-pick-sb'} onClick={() => setPickSB((x) => !x)}>
                {pickSB ? `● 正在选备牌（${sideboard.length}/3）· 点击取消` : `＋ 选择备牌（${sideboard.length}/3）`}
              </button>
            )}
            <span className="v5-mode-label" style={{ marginLeft: 6 }}>当前版本可选 {pool.length} 张 · {fmtF === 'standard' ? '仅当前标准可用卡' : '狂野全部扩展包'}</span>
          </div>
          <div className="v5-collect-filters">
            {[['all', '全部'], ['minion', '随从'], ['spell', '法术'], ['weapon', '武器'], ['hero', '英雄'], ['location', '地标'], ['cheap', '≤2 费'], ['keyword', '带关键词/效果'], ['common', '普通'], ['rare', '稀有'], ['epic', '史诗'], ['legendary', '传说']].map(([k, l]) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => { setFilter(k); setLimit(60); }}>{l}</button>
            ))}
            <input className="v5-input v5-builder-search" placeholder={`搜索卡牌名或效果（${pool.length} 张可构筑）`} value={search} onChange={(e) => { setSearch(e.target.value); setLimit(60); }} />
          </div>
          <div className="v5-builder-grid">
            {filteredPool.slice(0, limit).map((id) => {
              const n = counts[id] || 0;
              const card = V5_CARDS[id];
              const max = deckMaxCopies(card);
              const sbN = sideboard.filter((x) => x === id).length;
              return (
                <div key={id} className={`v5-builder-card ${n >= max ? 'is-max' : ''} ${sbN ? 'is-sb' : ''}`} onClick={() => add(id)}>
                  <V5Card card={card} size="pick" playable={n < max} />
                  {n > 0 && <span className="v5-builder-count">{n}/{max}</span>}
                  {sbN > 0 && <span className="v5-builder-sb-badge">备牌 ×{sbN}</span>}
                </div>
              );
            })}
          </div>
          {filteredPool.length > limit && (
            <div style={{ textAlign: 'center', padding: '10px 0 18px' }}>
              <button className="v5-btn sm" onClick={() => setLimit((x) => x + 80)}>显示更多（已显示 {limit} / {filteredPool.length}）</button>
            </div>
          )}
          {!filteredPool.length && <div className="dim" style={{ padding: 16 }}>没有符合条件的卡牌，换个搜索词或筛选试试。</div>}
        </div>
        <div className="v5-builder-side">
          <div className="v5-builder-deckhead">
            <b>{CLS_META[heroId]?.name} · {cards.length}/{ruleInfo.size} 张</b>
            <button className="v5-btn sm gold" disabled={!validation.ok} onClick={save}>保存</button>
          </div>
          <div className={`v5-deck-status ${validation.ok ? 'ok' : 'bad'}`}>
            {ruleInfo.labels.map((l, i) => <div key={i} className="v5-deck-rule">★ {l}</div>)}
            {(heroId === 'deathknight' || ruleInfo.runes.blood || ruleInfo.runes.frost || ruleInfo.runes.unholy) && (
              <div className={`v5-rune-sum ${ruleInfo.runes.blood > 3 || ruleInfo.runes.frost > 3 || ruleInfo.runes.unholy > 3 ? 'bad' : ''}`}>
                死亡骑士符文：<span className="rune-blood">鲜血 {ruleInfo.runes.blood}/3</span> · <span className="rune-frost">冰霜 {ruleInfo.runes.frost}/3</span> · <span className="rune-unholy">邪能 {ruleInfo.runes.unholy}/3</span>
              </div>
            )}
            {validation.ok ? <div className="v5-deck-ok">✓ 牌组合法（{ruleInfo.size} 张），可以保存并出战</div> : validation.errors.slice(0, 4).map((e, i) => <div key={'e' + i} className="v5-deck-err">· {e}</div>)}
          </div>
          {ruleInfo.zilliax && (
            <div className="v5-special-panel">
              <div className="v5-special-title">奇利亚斯豪华版3000型 · 选择 2 个模块（{zilliax.length}/2）</div>
              <div className="v5-zlx-grid">
                {ZILLIAX_MODULES.map((m) => (
                  <button key={m.id} className={`v5-zlx-mod ${zilliax.includes(m.id) ? 'on' : ''}`} onClick={() => toggleZilliax(m.id)} title={m.text}>
                    <b>{m.name}</b><span>{m.cost} 费 · {m.atk}/{m.hp}</span><small>{m.text}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
          {(ruleInfo.etc || ruleInfo.beastKing) && (
            <div className="v5-special-panel">
              <div className="v5-special-title">{ruleInfo.beastKing ? '下水道之王 · 私藏 3 张野兽牌' : '乐队经理精英牛头人酋长 · 乐队 3 张备牌'}（{sideboard.length}/3）</div>
              <div className="v5-sb-slots">
                {[0, 1, 2].map((i) => sideboard[i] ? (
                  <button key={i} className="v5-sb-slot filled" onClick={() => removeSideboard(i)} title="点击移除">
                    <b>{V5_CARDS[sideboard[i]]?.name || sideboard[i]}</b><span>{V5_CARDS[sideboard[i]]?.cost} 费 ×移除</span>
                  </button>
                ) : <span key={i} className="v5-sb-slot empty">空位 {i + 1}</span>)}
              </div>
              <button className={`v5-btn sm ${pickSB ? 'gold' : ''}`} onClick={() => setPickSB((x) => !x)}>{pickSB ? '完成备牌选择' : '从左侧卡池选择备牌'}</button>
            </div>
          )}
          {ruleInfo.beatrix && (() => {
            const picks = [...new Set(cards.filter((id) => id !== DECK_RULE_IDS.beatrix[0] && V5_CARDS[id] && V5_CARDS[id].cost === 2 && V5_CARDS[id].type === 'minion'))];
            const chosen = beatrixPick && picks.includes(beatrixPick) ? beatrixPick : picks[0];
            return (
              <div className="v5-special-panel">
                <div className="v5-special-title">指挥官碧阿崔克丝 · 选择复制对象（2 费随从，开局加入 10 张复制）</div>
                <div className="v5-sb-slots">
                  {picks.length ? picks.map((id) => (
                    <button key={id} className={`v5-sb-slot ${chosen === id ? 'filled' : ''}`} onClick={() => { setBeatrixPick(id); setAnalysis(null); }}>
                      <b>{V5_CARDS[id].name}</b><span>{chosen === id ? '✓ 已选' : '选择'}</span>
                    </button>
                  )) : <span className="dim">套牌中还没有 2 费随从，请先从左侧加入一张。</span>}
                </div>
              </div>
            );
          })()}
          <div className="v5-builder-decklist">
            {groups.map(([id, n]) => (
              <div key={id} className="v5-builder-row" {...tip(<CardDetail card={V5_CARDS[id]} />, { w: 300 })} onClick={() => remove(id)}>
                <span className="v5-builder-cost">{V5_CARDS[id].cost}</span>
                <span className="v5-builder-cname">{V5_CARDS[id].name}{V5_CARDS[id].runes ? <RuneRow runes={V5_CARDS[id].runes} compact /> : null}</span>
                <span className="v5-builder-ctype">{TYPE_NAME[V5_CARDS[id].type]}</span>
                <span className="v5-builder-qty">×{n}/{deckMaxCopies(V5_CARDS[id])}</span>
              </div>
            ))}
            {!groups.length && <div className="dim">从左侧点击卡牌加入牌组（基础 30 张：传说 1 张、其余 2 张；特殊牌会改变张数上限与构筑限制）。</div>}
          </div>
          <div className="v5-builder-analyze">
            <div className="v5-mode-label">AI 对局分析（模拟场次）</div>
            <div className="v5-seg sm">
              {[8, 12, 24].map((g) => <button key={g} className={games === g ? 'on' : ''} onClick={() => setGames(g)}>{g} 场</button>)}
            </div>
            <div className="v5-hs-ready">{hsEnv ? `✓ 已载入炉石环境 ${hsEnv.decks.length} 套（标准/狂野）` : '正在载入炉石标准/狂野环境…'}</div>
            <button className="v5-btn big gold" disabled={analyzing || !cards.length} onClick={() => runAnalysis()}>{analyzing ? 'AI 正在模拟对局…' : '开始 AI 分析'}</button>
          </div>
        </div>
      </div>

      {analysis && (
        <div className="v5-analysis">
          <div className="v5-analysis-head">
            <div>
              <b>胜率 {(analysis.winrate * 100).toFixed(0)}%</b>
              <small>{analysis.wins} 胜 / {analysis.games} 场 · 平均 {analysis.avgTurns} 回合 · 原型「{analysis.archetype}」</small>
            </div>
            <div className="v5-analysis-score">牌组评分 <b>{analysis.score}</b></div>
            <button className="v5-log-close" onClick={() => setAnalysis(null)}>×</button>
          </div>
          <div className="v5-analysis-grid">
            <div className="v5-analysis-box">
              <b>法力曲线</b>
              <div className="v5-curve">
                {analysis.curve.map((n, i) => n > 0 ? <div key={i} className="v5-curve-col" {...tip(<div className="v5-tipsmall"><b>{i} 费 ×{n}</b></div>)}><span>{n}</span><i style={{ height: `${Math.round((n / maxCurve) * 100)}%` }} /><em>{i}</em></div> : null)}
              </div>
              <p className="dim">平均费用 {analysis.avgCost} · 单牌均分 {analysis.avgRating} · 随从 {analysis.types.minion} / 法术 {analysis.types.spell} / 武器 {analysis.types.weapon}</p>
            </div>
            <div className="v5-analysis-box">
              <b>联动 Combo（{analysis.combos.length}）</b>
              {analysis.combos.length ? analysis.combos.map((c, i) => (
                <div key={i} className="v5-combo-line"><b>{c.a} + {c.b}</b><span>{c.why}</span><em>+{c.score}</em></div>
              )) : <p className="dim">这套牌缺少明显的关键词联动，建议参考右侧提示。</p>}
            </div>
            <div className="v5-analysis-box">
              <b>AI 结论</b>
              <p className="v5-analysis-verdict">{analysis.verdict}</p>
              {analysis.suggestions.map((s, i) => <p key={i} className="v5-analysis-sug">· {s}</p>)}
              <button className="v5-btn sm" onClick={() => { setAnalysis(null); runAnalysis(cards); }}>再测一次</button>
            </div>
            {analysis.deep && (
              <>
                <div className="v5-analysis-box v5-analysis-deep">
                  <b>制胜点（{analysis.deep.winConditions.length}）· 深度推断</b>
                  {analysis.deep.winConditions.map((w, i) => (
                    <div key={i} className="v5-deep-win">
                      <div className="v5-deep-title"><strong>{w.title}</strong><em>{'★'.repeat(Math.max(1, Math.min(5, w.strength || 1)))}</em></div>
                      <p>{w.description}</p>
                      {w.evidence?.length > 0 && <small>{w.evidence.join(' · ')}</small>}
                    </div>
                  ))}
                  {analysis.deep.gamePlan && <p className="v5-deep-plan">打法总纲：{analysis.deep.gamePlan}</p>}
                  {analysis.deep.adaptation && (
                    <p className="v5-deep-adapt">任意卡组快速自对弈适配：{analysis.deep.adaptation.games} 局 / {analysis.deep.adaptation.samples} 条样本 · 自对弈胜率 {Math.round((analysis.deep.adaptation.winrate || 0) * 100)}% · 适配后 logloss {analysis.deep.adaptation.adaptedLogloss}（基线 {analysis.deep.adaptation.baseLogloss}）</p>
                  )}
                </div>
                <div className="v5-analysis-box v5-analysis-deep">
                  <b>致命缺陷（{analysis.deep.fatalFlaws.length}）</b>
                  {analysis.deep.fatalFlaws.map((f, i) => (
                    <div key={i} className={`v5-deep-flaw sev-${f.severity === '致命' ? 'fatal' : f.severity === '严重' ? 'major' : 'minor'}`}>
                      <div className="v5-deep-title"><strong>[{f.severity}] {f.title}</strong></div>
                      <p>{f.description}</p>
                      {f.evidence?.length > 0 && <small>{f.evidence.join(' · ')}</small>}
                      <p className="v5-deep-advice">建议：{f.advice}</p>
                    </div>
                  ))}
                </div>
                <div className="v5-analysis-box v5-analysis-deep">
                  <b>发现 / 随机性评估（{analysis.deep.randomness.cards.length} 种 · 方差 {analysis.deep.randomness.variance} · 依赖度 {analysis.deep.randomness.score}/100）</b>
                  <p className="dim">{analysis.deep.randomness.assessment}</p>
                  {analysis.deep.randomness.cards.map((c, i) => (
                    <div key={i} className="v5-combo-line"><b>{c.name} ×{c.count}</b><span>{c.kind} · {c.note}</span></div>
                  ))}
                  {analysis.deep.randomness.gambleOuts?.length > 0 && <p className="v5-deep-plan">孤注一掷翻盘点：{analysis.deep.randomness.gambleOuts.join('；')}</p>}
                </div>
                <div className="v5-analysis-box v5-analysis-deep">
                  <b>留牌指南 &amp; 关键牌</b>
                  <p className="dim">{analysis.deep.mulligan.principle}</p>
                  <p>对快攻留：{(analysis.deep.mulligan.vsAggro?.keep || []).join('、') || '—'}</p>
                  <p>对控制留：{(analysis.deep.mulligan.vsControl?.keep || []).join('、') || '—'}</p>
                  {analysis.deep.keyCards?.length > 0 && <p>关键牌：{analysis.deep.keyCards.slice(0, 6).map((k) => `${k.name}（${k.role}）`).join('、')}</p>}
                  {analysis.deep.similarMetaDecks?.length > 0 && <p>相似环境牌组：{analysis.deep.similarMetaDecks.map((s) => `${s.name}（${Math.round((s.similarity || 0) * 100)}%）`).join('、')}</p>}
                </div>
              </>
            )}
            {analysis.recommendations && (
              <div className="v5-analysis-box v5-analysis-rec">
                <b>针对性调牌建议（对照当前环境 {analysis.recommendations.metaDecks} 套牌）</b>
                {analysis.recommendations.swaps?.length > 0 && (
                  <>
                    <div className="v5-mode-label">推荐替换（费用基本不变）</div>
                    {analysis.recommendations.swaps.map((s, i) => (
                      <div key={i} className="v5-rec-swap"><span className="out">− {s.outName}</span><span className="arr">→</span><span className="in">+ {s.inName}</span><small>{s.why}</small></div>
                    ))}
                  </>
                )}
                {analysis.recommendations.adds?.length > 0 && (
                  <>
                    <div className="v5-mode-label">环境热门 · 可考虑加入</div>
                    <div className="v5-rec-chips">
                      {analysis.recommendations.adds.map((a) => <span key={a.id} className="v5-rec-add" {...tip(<CardDetail card={V5_CARDS[a.id]} />, { w: 300 })}><i>{a.cost}</i>{a.name}<em>{Math.round(a.share * 100)}%</em></span>)}
                    </div>
                  </>
                )}
                {analysis.recommendations.cuts?.length > 0 && (
                  <>
                    <div className="v5-mode-label">评分偏低 · 可考虑替换</div>
                    <div className="v5-rec-chips">
                      {analysis.recommendations.cuts.map((c) => <span key={c.id} className="v5-rec-cut" {...tip(<CardDetail card={V5_CARDS[c.id]} />, { w: 300 })}><i>{c.cost}</i>{c.name}<em>{c.rating.toFixed(1)}</em></span>)}
                    </div>
                  </>
                )}
                {analysis.recommendations.lowCostDeck && (
                  <>
                    <div className="v5-mode-label">更低费用替代卡组推荐</div>
                    <div className="v5-rec-cheap">
                      <b>{analysis.recommendations.lowCostDeck.name}</b>
                      <span>{analysis.recommendations.lowCostDeck.heroName} · 均费 {analysis.recommendations.lowCostDeck.avgCost}（你的牌组 {analysis.recommendations.userAvgCost}）</span>
                      <div className="v5-rec-cheap-cards">{analysis.recommendations.lowCostDeck.deck.slice(0, 10).map((id, i) => <V5Card key={i} card={V5_CARDS[id]} size="mini" />)}</div>
                      {analysis.recommendations.lowCostDeck.deckstring && (
                        <button className="v5-btn sm" onClick={() => { setCodeInput(analysis.recommendations.lowCostDeck.deckstring); if (navigator.clipboard?.writeText) navigator.clipboard.writeText(analysis.recommendations.lowCostDeck.deckstring); toast && toast('已复制低费推荐卡组代码，可粘贴到上方导入'); }}>复制该卡组代码</button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
            {analysis.envRecord && (
              <div className="v5-analysis-box v5-analysis-env">
                <b>炉石环境对局（{analysis.envRecord.games} 场）</b>
                <div className="v5-env-rates">
                  <span>综合 <strong>{(analysis.envRecord.winrate * 100).toFixed(0)}%</strong></span>
                  <span>标准环境 <strong>{analysis.envRecord.standardWinrate == null ? '—' : (analysis.envRecord.standardWinrate * 100).toFixed(0) + '%'}</strong></span>
                  <span>狂野环境 <strong>{analysis.envRecord.wildWinrate == null ? '—' : (analysis.envRecord.wildWinrate * 100).toFixed(0) + '%'}</strong></span>
                </div>
                <div className="v5-env-results">
                  {analysis.envRecord.byDeck.map((x, i) => (
                    <span key={i} className={`v5-env-chip ${x.result === '胜' ? 'w' : x.result === '平' ? 'd' : 'l'}`} title={`${x.name} · ${x.turns} 回合`}>
                      <i>{x.result}</i>{x.name}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
