// @ts-nocheck
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useGame } from '../state/store.tsx';
import {
  HEROES, HERO_LIST, RELICS, ACTS, NODE_INFO, EVENTS, ELITE_POOL, BOSSES, randomRelic, rollCardReward, relicBonus, mulberry, RARITY_INFO,
  rollDiscoverCandidates, applyDiscoverChoice, grantDiscoverFallback, resolveEventOption, eventOptionStatus,
} from '../game/content.js';
import { POTIONS, POTION_LIST, POTION_CAPACITY, POTION_RARITIES } from '../game/potions.js';
import { getRunMap, getCurrentNode, getCampaignChoices, completeCampaignNode, ACT_START_NODE_ID } from '../game/campaign.js';
import { CARDS, CARD_MAP } from '../game/cards.js';
import { Modal, GlyphMedallion, ProgressBar, SectionHeader, TierBadge, HeroPortrait } from '../ui/Chrome.tsx';
import Card, { CardMini, CardBack } from '../ui/Card.tsx';
import { sfx } from '../ui/audio.ts';
import { DeckViewerModal, CardRow } from '../ui/DeckModal.tsx';
import { REST_HEAL_RATIO } from '../game/route.js';
import HeroSelectScreen from './HeroSelect.tsx';
import '../event-games.css';
import '../campaign-map.css';

// Branching map geometry (px): 16 rows (15 challenge rows + boss row) plus a virtual start row below row 0.
const GRAPH_ROW_STEP = 66;
const GRAPH_PAD_TOP = 34;
const GRAPH_PAD_BOTTOM = 26;
const NODE_SHORT_LABEL = { battle: '战斗', elite: '精英', event: '奇遇', shop: '商店', rest: '休憩', boss: '首领' };
const SHOP_POOL = CARDS.filter((c) => c.collectible && !c.token && !c.unplayable && ['unit', 'spell', 'gear'].includes(c.type));
const CURSE_IDS = CARDS.filter((c) => c.type === 'curse').map((c) => c.id);

function addRelicToRun(d, rid) {
  const run = d.campaign.run; if (!run || !rid || run.relics.includes(rid)) return null;
  run.relics.push(rid);
  const b = relicBonus([rid]);
  if (b.maxHp) { run.maxHp += b.maxHp; run.hp = Math.min(run.maxHp, run.hp + b.maxHp); }
  if (b.bonusPacks) d.packTickets += b.bonusPacks;
  return RELICS[rid];
}
function upgradeRandomCards(run, n) {
  const idxs = run.deck.map((c, i) => ({ c, i })).filter(({ c }) => CARD_MAP[c.cardId]?.up && !c.upgraded).map(({ i }) => i);
  for (let i = idxs.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idxs[i], idxs[j]] = [idxs[j], idxs[i]]; }
  const picked = idxs.slice(0, n); for (const i of picked) run.deck[i].upgraded = true; return picked.length;
}
function addRandomCard(d, filter, upgraded = true) {
  const run = d.campaign.run; if (!run) return null;
  const cands = SHOP_POOL.filter((c) => (c.hero === run.heroId || c.hero === 'neutral') && (!filter || filter(c)));
  if (!cands.length) return null;
  const c = cands[Math.floor(Math.random() * cands.length)];
  run.deck.push({ cardId: c.id, upgraded: upgraded && !!c.up });
  return c;
}

function nodeInfoFor(node, run) {
  const info = NODE_INFO[node.type];
  if (node.type === 'boss') return { ...info, name: `首领 · ${ACTS[run.actIdx].boss.name}`, desc: `${ACTS[run.actIdx].boss.title}镇守本章终点，击败后前往下一章。` };
  if (node.type === 'elite') return { ...info, name: '精英强敌', desc: '强大的对手，额外掉落一件遗物。' };
  return info;
}

export default function CampaignMapScreen() {
  const g = useGame();
  const { profile, nav, mutate, startCampaignBattle, claimCampaignReward, finishCampaignRun, abandonRun, pushToast, selectTitle, updateSettings } = g;
  const run = profile.campaign.run;
  const [overlay, setOverlay] = useState(null); // {type:'event'|'shop'|'rest', ...}
  const [showDeck, setShowDeck] = useState(false);
  const [showBag, setShowBag] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [rewardPick, setRewardPick] = useState(null);
  const [rewardClaiming, setRewardClaiming] = useState(false);
  const graphScrollRef = useRef(null);

  useEffect(() => {
    if (!run) { nav('select', { mode: 'campaign' }); return; }
    if (run.phase === 'defeat') {
      mutate((d) => { if (d.campaign.run && d.campaign.run.phase === 'defeat') d.campaign.run = null; }, { silent: true });
      nav('select', { mode: 'campaign' });
      return;
    }
    if (run.phase === 'battle') {
      // Stale mid-battle state (e.g. page reload while a battle was running): back to the map with the same choices.
      mutate((d) => { if (d.campaign.run && d.campaign.run.phase === 'battle') { d.campaign.run.phase = 'map'; d.campaign.run.activeNodeId = null; d.campaign.run.activeNode = null; } }, { silent: true });
    }
  }, [run?.phase, run?.id]);

  useEffect(() => { if (run && run.phase !== 'reward') setRewardPick(null); }, [run?.phase, run?.currentNodeId, run?.actIdx]);

  const map = run ? getRunMap(run) : null;
  const nodeById = useMemo(() => new Map((map?.nodes || []).map((n) => [n.id, n])), [map]);
  const currentNode = run && map ? getCurrentNode(run, map) : null;
  const currentNodeId = run?.currentNodeId || null;
  const currentRow = currentNode ? currentNode.row : -1;
  const actRows = map ? map.rows : 16;
  const graphHeight = GRAPH_PAD_TOP + actRows * GRAPH_ROW_STEP + GRAPH_PAD_BOTTOM;
  const choices = run && map ? getCampaignChoices(run, map) : [];
  const availableIds = useMemo(() => new Set(choices.map((n) => n.id)), [run?.currentNodeId, run?.actIdx, run?.id]);
  const history = useMemo(() => (run ? (run.nodeHistory || []).filter((h) => h && h.actIdx === run.actIdx && h.win && h.nodeId && nodeById.has(h.nodeId)) : []), [run?.nodeHistory, run?.actIdx, nodeById]);
  const visitedIds = useMemo(() => new Set(history.map((h) => h.nodeId)), [history]);
  const walkedEdges = useMemo(() => {
    const set = new Set();
    let prev = ACT_START_NODE_ID;
    for (const h of history) { set.add(`${prev}>${h.nodeId}`); prev = h.nodeId; }
    return set;
  }, [history]);

  const colX = (col) => ((col + 0.5) / Math.max(1, map?.width || 7)) * 100;
  const rowY = (row) => (row < 0 ? GRAPH_PAD_TOP + actRows * GRAPH_ROW_STEP : GRAPH_PAD_TOP + (actRows - 1 - row) * GRAPH_ROW_STEP);
  const rowYPct = (row) => (rowY(row) / graphHeight) * 100;

  // Auto-scroll the map so the current position + available choices stay in view (start → bottom of the graph).
  useEffect(() => {
    if (!run || !map) return;
    const el = graphScrollRef.current; if (!el) return;
    const focusRow = currentRow < 0 ? 0 : currentRow;
    const y = GRAPH_PAD_TOP + (actRows - 1 - focusRow) * GRAPH_ROW_STEP;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const target = Math.max(0, Math.min(maxTop, y - el.clientHeight * 0.58));
    el.scrollTop = target;
  }, [run?.id, run?.actIdx, run?.currentNodeId, run?.phase, actRows]);

  if (!run) return <div className="page-shell"><div className="page-bg" /><div className="page-inner"><p style={{ padding: 80 }}>正在返回角色选择…</p></div></div>;
  const hero = HEROES[run.heroId];
  const act = ACTS[run.actIdx];
  const boss = act.boss;
  const potionBag = Array.isArray(run.potions) ? run.potions.filter((id) => POTIONS[id]) : [];
  const proof = run.routeProof;
  const doomed = !!proof?.doomed;
  const verified = !!proof?.verified;
  const routeTone = doomed ? 'doom' : verified ? (proof.ease > 0 ? 'ok eased' : 'ok') : 'aid';
  const routeTitle = doomed ? '命定歧路' : verified ? '路线已校验' : '试炼援助';
  const routeDetail = doomed
    ? 'AI 未找到通关路线 · 无保底（仍可尝试）'
    : verified
      ? (proof.ease > 0 ? `存在通关路线 · 援助 ${proof.ease} 级` : '存在一条已验证的通关路线')
      : '本层已降低难度';
  const seedText = run.seedText || String(run.seed);

  const copySeed = () => {
    const text = String(seedText);
    const done = () => pushToast(`种子已复制 · ${text}`, 'good', { glyph: '种' });
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => pushToast(`种子：${text}`, 'info'));
        return;
      }
    } catch (e) { /* fall through */ }
    pushToast(`种子：${text}`, 'info');
  };

  // Edge geometry (percentages of the graph box) computed from the same layout as the node buttons.
  const edgePaths = [];
  if (map) {
    const posOf = (id) => {
      if (id === ACT_START_NODE_ID) return { x: 50, y: rowYPct(-1) };
      const n = nodeById.get(id);
      return n ? { x: colX(n.col), y: rowYPct(n.row) } : null;
    };
    const sourceId = currentNodeId || ACT_START_NODE_ID;
    const addEdge = (a, b) => {
      const pa = posOf(a); const pb = posOf(b);
      if (!pa || !pb) return;
      const key = `${a}>${b}`;
      const cls = walkedEdges.has(key) ? 'walked' : (a === sourceId && availableIds.has(b) ? 'open' : 'future');
      const mid = (pa.y + pb.y) / 2;
      edgePaths.push({ key, cls, d: `M ${pa.x} ${pa.y} C ${pa.x} ${mid}, ${pb.x} ${mid}, ${pb.x} ${pb.y}` });
    };
    for (const [a, b] of map.edges || []) addEdge(a, b);
    for (const id of map.startIds || []) addEdge(ACT_START_NODE_ID, id);
  }

  const nodeState = (node) => {
    if (currentNodeId === node.id) return 'current';
    if (availableIds.has(node.id)) return 'available';
    if (visitedIds.has(node.id)) return 'visited';
    return 'future';
  };
  const glyphFor = (node) => (node.type === 'boss' ? boss.glyph : NODE_INFO[node.type]?.glyph || '?');

  const finishNode = (nodeId, type, extra) => {
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      completeCampaignNode(r, nodeId, type, extra || null);
      if (extra?.jade) d.jade += extra.jade;
    });
  };

  const chooseNode = (node) => {
    if (run.phase !== 'map' || !node) return;
    const full = nodeById.get(node.id) || node;
    if (!availableIds.has(full.id)) return;
    const info = nodeInfoFor(full, run);
    if (full.type === 'battle' || full.type === 'elite' || full.type === 'boss') {
      sfx('play');
      startCampaignBattle({ id: full.id, row: full.row, col: full.col, type: full.type, label: info.name });
    } else if (full.type === 'event') {
      sfx('select');
      let ev = EVENTS[Math.floor(Math.random() * EVENTS.length)];
      // Optional manual verification hook: append ?event=<eventId> (e.g. ?event=fate_wheel) to force one event.
      try {
        const forcedId = new URLSearchParams(window.location.search).get('event');
        const forced = forcedId ? EVENTS.find((e) => e.id === forcedId) : null;
        if (forced) ev = forced;
      } catch (e) { /* ignore */ }
      setOverlay({ type: 'event', event: ev, node: full });
    } else if (full.type === 'shop') {
      sfx('select');
      setOverlay({ type: 'shop', ...makeShop(run, full), node: full });
    } else if (full.type === 'rest') {
      sfx('select');
      setOverlay({ type: 'rest', node: full });
    }
  };

  const claimReward = (cardId) => {
    if (rewardClaiming) return;
    setRewardClaiming(true);
    const summary = claimCampaignReward(cardId);
    setRewardClaiming(false);
    if (cardId) sfx('coin'); else sfx('click');
    if (summary?.victory) { pushToast('天守阁已被踏破！', 'good'); }
    else if (summary?.actAdvance) {
      const na = ACTS[summary.newAct];
      if (summary.routeProof?.doomed) pushToast(`进入${na.subtitle}「${na.name}」 · 命定歧路：AI 未找到通关路线`, 'warn');
      else if (summary.routeProof?.verified) pushToast(`进入${na.subtitle}「${na.name}」 · 路线已校验${summary.routeProof.ease ? `（援助 ${summary.routeProof.ease} 级）` : ''}`, 'good');
      else pushToast(`进入${na.subtitle}「${na.name}」 · 已启用试炼援助`, 'warn');
    }
  };

  return (
    <div className="page-shell map-screen" style={{ ['--act-a']: act.palette[0], ['--act-b']: act.palette[1], ['--act-c']: act.palette[2], ['--act-d']: act.palette[3] }}>
      <div className="page-bg map-bg"><div className="page-sun" /><div className="map-clouds" /><div className="page-mountains" /><div className="map-pagoda" /></div>
      <div className="page-inner map-layout">
        <aside className="run-sidebar">
          <div className="run-hero-card" style={{ ['--hc']: hero.color, ['--hc2']: hero.color2 }}>
            <div className="rhc-bg" />
            <HeroPortrait heroId={run.heroId} size={104} active />
            <div className="rhc-name"><b>{hero.name}</b><span>{hero.epithet} · 「{hero.title}」</span></div>
            <div className="rhc-hp">
              <div className="rhc-hp-label"><span>主将生命</span><b>{run.hp} / {run.maxHp}</b></div>
              <ProgressBar value={run.hp} max={run.maxHp} color={run.hp / run.maxHp < 0.35 ? '#ff6a5e' : '#7de0c5'} height={10} />
            </div>
          </div>
          <div className="side-panel bag-side">
            <div className="side-panel-head"><span>遗物</span><em>{run.relics.length} 件</em></div>
            <div className="relic-row">
              {run.relics.map((rid) => { const r = RELICS[rid]; if (!r) return null; return <span key={rid} className={`relic-badge r${r.rarity}`} title={`${r.name}：${r.desc}`}><i>{r.glyph}</i></span>; })}
              {!run.relics.length && <span className="side-relice-desc">尚未获得遗物。</span>}
            </div>
            <div className="side-panel-head potion-head"><span>药品</span><em>{potionBag.length} / {POTION_CAPACITY}</em></div>
            <div className="potion-row">
              {potionBag.map((pid, i) => {
                const p = POTIONS[pid]; if (!p) return null;
                return <span key={`${pid}-${i}`} className={`potion-badge r${p.rarity}`} title={`${p.name}：${p.desc}`} style={{ ['--pc']: p.color }}><i>{p.glyph}</i></span>;
              })}
              {!potionBag.length && <span className="potion-row-empty">尚无药品 · 可在奇遇中获得</span>}
            </div>
            <button className="btn ghost small full bag-open-btn" onClick={() => { sfx('click'); setShowBag(true); }}>背包 · 查看遗物与药品</button>
          </div>
          <div className="side-panel deck-side">
            <div className="side-panel-head"><span>牌组</span><em>{run.deck.length} 张</em></div>
            <div className="deck-color-bar"><i style={{ width: `${Math.round(run.deck.filter((d) => CARD_MAP[d.cardId]?.type === 'spell').length / run.deck.length * 100)}%` }} className="dc-spell" /><i className="dc-unit" /><i className="dc-gear" /></div>
            <button className="btn ghost small full" onClick={() => { sfx('click'); setShowDeck(true); }}>查看牌组</button>
            <button className="btn ghost small full" onClick={() => { sfx('click'); setConfirmAbandon(true); }}>放弃远征</button>
          </div>
          <div className="run-progress-note"><GlyphMedallion glyph={act.kanji} size={32} color={act.palette[0]} /><span>第 {run.actIdx + 1} 章 · {currentNodeId ? `第 ${currentRow + 1} / ${actRows} 段` : `起点 · 共 ${actRows} 段`}</span></div>
          {proof && (
            <div className={`route-proof ${routeTone}`}>
              <b>{routeTitle}</b>
              <span>{routeDetail}</span>
            </div>
          )}
        </aside>

        <main className="map-main">
          <SectionHeader kanji={act.kanji} title={act.name} subtitle={`${act.subtitle} · 远征路线`} right={<div className="map-currency"><span className="cur-ico jade">玉</span><b>{profile.jade}</b></div>} />
          <p className="act-desc">{act.desc}</p>
          <div className="map-status-row">
            <span className="map-status-chip act-chip"><em>章节</em><b>第 {run.actIdx + 1} 章 · {act.name}</b></span>
            <span className="map-status-chip seed-chip"><em>种子</em><b>{seedText}</b><button type="button" onClick={copySeed}>复制</button></span>
            <span className="map-status-chip bag-chip"><em>药品</em><b>{potionBag.length} / {POTION_CAPACITY}</b><button type="button" onClick={() => { sfx('click'); setShowBag(true); }}>背包</button></span>
            <span className={`map-status-chip route-chip ${routeTone}`}><em>{routeTitle}</em><b>{verified ? (proof.ease > 0 ? `援助 ${proof.ease} 级` : '无需援助') : (doomed ? '无保底' : '最高援助')}</b></span>
            <span className="map-status-chip pos-chip"><em>当前位置</em><b>{currentNodeId ? `第 ${currentRow + 1} 段` : '起点'}</b></span>
            <span className="map-status-chip boss-chip" style={{ ['--nc']: boss.color }}><i>{boss.glyph}</i><b>{boss.name}</b></span>
          </div>
          {doomed && (
            <div className="map-doom-banner" role="status">
              <b>命定歧路 · AI 未找到通关路线</b>
              <span>本章由命数注定：约 0.25% 的地图没有保底通关路线，不会启用试炼援助，但仍可自由挑战。{(proof?.sims === 0) ? '（本图未进行路线推演）' : ''}</span>
            </div>
          )}
          <div className="map-board-wrap map-graph-wrap">
            <div className="map-graph-scroll map-board-scroll" ref={graphScrollRef}>
              <div className="map-graph" style={{ height: `${graphHeight}px` }}>
                <svg className="map-graph-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  {edgePaths.map((e) => <path key={e.key} d={e.d} className={`mge ${e.cls}`} vectorEffect="non-scaling-stroke" />)}
                </svg>
                {map.nodes.map((node) => {
                  const info = nodeInfoFor(node, run);
                  const state = nodeState(node);
                  const short = NODE_SHORT_LABEL[node.type] || info.name;
                  const glyph = glyphFor(node);
                  const stateText = { current: '当前位置', visited: '已通过', available: '可前往', future: '未抵达' }[state];
                  const tip = `${info.name} · 第 ${node.row + 1} 段 · ${stateText}：${info.desc}`;
                  const style = { left: `${colX(node.col)}%`, top: `${rowYPct(node.row)}%`, ['--nc']: info.color };
                  if (state === 'available') {
                    return (
                      <button type="button" key={node.id} className={`map-gnode state-available node-${node.type}`} style={style} onClick={() => chooseNode(node)} title={tip} aria-label={`${info.name}：${info.desc}`} data-node-id={node.id}>
                        <span className="mgn-orb"><span className="mgn-pulse" /><span className="mgn-glyph">{glyph}</span></span>
                        <span className="mgn-label">{short}</span>
                      </button>
                    );
                  }
                  return (
                    <div key={node.id} className={`map-gnode state-${state} node-${node.type}`} style={style} title={tip} data-node-id={node.id}>
                      <span className="mgn-orb">
                        <span className="mgn-glyph">{glyph}</span>
                        {state === 'current' && <span className="mgn-here">今</span>}
                        {state === 'visited' && <span className="mgn-check">✓</span>}
                      </span>
                      <span className="mgn-label">{short}{state === 'current' ? ' · 当前' : ''}</span>
                    </div>
                  );
                })}
                <div className={`map-start-node ${currentNodeId ? 'visited' : 'current'}`} style={{ left: '50%', top: `${rowYPct(-1)}%` }} title="本章起点：从下方任意一条路线开始">
                  <span className="msn-orb">{currentNodeId ? '✓' : '始'}</span>
                  <span className="msn-label">{currentNodeId ? '起点' : '起点 · 当前'}</span>
                </div>
              </div>
            </div>
            <div className="map-graph-legend">
              <span><i className="lg-dot current" />当前位置</span>
              <span><i className="lg-dot available" />可前往</span>
              <span><i className="lg-dot visited" />已通过</span>
              <span><i className="lg-dot future" />未抵达</span>
              <span className="lg-hint">上下滚动查看 {actRows} 段路线 · 首领位于最上方</span>
            </div>
          </div>

          <div className="map-choices-panel">
            <div className="mcp-head"><span className="mcp-kicker">当前抉择 · 第 {run.actIdx + 1} 章</span><h3>{currentNodeId ? (currentRow >= actRows - 2 ? '首领近在眼前 · 选择前进的方向' : `已通过第 ${currentRow + 1} 段 · 选择前进的方向`) : '起点 · 选择前进的方向'}</h3></div>
            <div className="mcp-options">
              {choices.map((node) => {
                const info = nodeInfoFor(node, run);
                return (
                  <button key={node.id} className={`choice-card node-${node.type}`} style={{ ['--nc']: info.color }} onClick={() => chooseNode(node)} disabled={run.phase !== 'map'} title={`${info.name}：${info.desc}`}>
                    <span className="cc-glyph">{node.type === 'boss' ? boss.glyph : info.glyph}</span>
                    <span className="cc-text"><b>{info.name}</b><small>{info.desc}</small></span>
                    <span className="cc-arrow">›</span>
                  </button>
                );
              })}
              {!choices.length && <div className="mcp-empty">前方暂无可用路线。</div>}
            </div>
          </div>
        </main>

        <aside className="map-right">
          <div className="boss-preview" style={{ ['--bc']: boss.color }}>
            <div className="bp-kicker">ACT {run.actIdx + 1} BOSS</div>
            <div className="bp-portrait" style={{ ['--bc']: boss.color }}><span>{boss.glyph}</span><i /></div>
            <b className="bp-name">{boss.name}</b>
            <span className="bp-title">{boss.title}</span>
            <p>击败本章首领即可前往下一章。首领战开始时，敌方主将拥有额外护盾。</p>
            <div className="bp-tags"><span>3 件遗物机会</span><span>首领掉落卡包券</span></div>
          </div>
          <div className="map-tip-card">
            <h4><span>旅</span>行路提示</h4>
            <ul>
              <li>战斗与精英胜利后回复生命不会自动回满，休憩与遗物是你的续航来源。</li>
              <li>精英与首领额外掉落遗物；三选一卡牌可跳过换取 15 灵玉。</li>
              <li>每章地图由种子决定（15 段抉择 + 1 段首领，七列六股路线分合），同一种子 + 同一章必得同一张图。</li>
              <li>每章路线都由 AI 用真实战斗引擎推演：通常至少存在一条可通关的路线，必要时自动启用试炼援助（降低敌方生命/牌组/等级）。极少数「命定歧路」（约 0.25%，由种子哈希决定）没有保底路线，地图会如实标注，但不阻止挑战。</li>
              <li>章节庇护：每次进入新章节，若生命低于 45%，会回复至 45%；休憩回复 45%。</li>
              <li>生命归零远征即告失败，但天梯与卡包收藏不受影响。</li>
            </ul>
          </div>
        </aside>
      </div>

      {/* Deck modal */}
      <DeckViewerModal open={showDeck} onClose={() => setShowDeck(false)} deck={run.deck}
        title={`远征牌组 · ${run.deck.length} 张`} subtitle={`${hero.name} · 诅咒牌会留在牌组中占据手牌，可在休憩或商店移除`} />
      <BagModal open={showBag} run={run} onClose={() => setShowBag(false)} />
      <Modal open={confirmAbandon} onClose={() => setConfirmAbandon(false)} className="confirm-modal">
        <div className="modal-heading"><GlyphMedallion glyph="舍" size={44} color="#ff8f7a" /><div><div className="kicker">ABANDON RUN</div><h2>确定放弃本次远征？</h2></div></div>
        <p className="confirm-text">当前远征进度与本次获得的强化将丢失，但已入账的灵玉、卡包与图鉴收藏会保留。</p>
        <div className="modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setConfirmAbandon(false)}>继续远征</button><button className="btn danger" onClick={() => { setConfirmAbandon(false); abandonRun(); }}>确认放弃</button></div>
      </Modal>

      {/* Reward overlay (after battle victory) */}
      {run.phase === 'reward' && run.pending && (
        <RewardOverlay pending={run.pending} run={run} act={act} picked={rewardPick} onPick={setRewardPick} onClaim={claimReward} claiming={rewardClaiming} />
      )}

      {/* Victory overlay */}
      {run.phase === 'victory' && (
        <Modal open onClose={null} className="victory-modal">
          <div className="victory-inner">
            <div className="victory-sun" />
            <div className="victory-kanji">天</div>
            <div className="kicker">KAMIDAI · CAMPAIGN COMPLETE</div>
            <h2>天守阁 · 踏破</h2>
            <p className="victory-sub">云海之上的最后天守已为你敞开。三章远征，至此功成。</p>
            <div className="victory-stats">
              <div><span>使用角色</span><b>{hero.name}</b></div>
              <div><span>牌组张数</span><b>{run.deck.length}</b></div>
              <div><span>遗物</span><b>{run.relics.length}</b></div>
              <div><span>主将生命</span><b>{run.hp} / {run.maxHp}</b></div>
            </div>
            <p className="victory-note">战利品已收入囊中。新获得的称号可在主页更换。</p>
            <button className="btn primary big" onClick={() => { sfx('victory'); finishCampaignRun(); }}>完成远征 · 返回主页</button>
          </div>
        </Modal>
      )}

      {/* Event overlay */}
      {overlay?.type === 'event' && <EventOverlayImpl event={overlay.event} nodeId={overlay.node?.id} onClose={() => setOverlay(null)} run={run} />}
      {/* Shop overlay */}
      {overlay?.type === 'shop' && <ShopOverlay offer={overlay} run={run} profile={profile} mutate={mutate} pushToast={pushToast} onLeave={() => { const o = overlay; setOverlay(null); finishNode(o.node?.id, 'shop'); }} />}
      {/* Rest overlay */}
      {overlay?.type === 'rest' && <RestOverlay run={run} mutate={mutate} pushToast={pushToast} nodeId={overlay.node?.id} onDone={() => setOverlay(null)} />}
    </div>
  );
}

// ================= reward overlay =================
function RewardOverlay({ pending, run, act, picked, onPick, onClaim, claiming }) {
  const choices = pending.cardChoices || [];
  const relic = pending.relicReward ? RELICS[pending.relicReward] : null;
  return (
    <Modal open onClose={null} wide className="reward-modal">
      <div className="reward-head">
        <div className="reward-rays" />
        <GlyphMedallion glyph="胜" size={64} color="#ffd27a" />
        <div><div className="kicker">BATTLE REWARD · {pending.label}</div><h2>选择你的战利品</h2><p>三选一加入牌组，其余奖励自动收入囊中。</p></div>
        <div className="reward-jade"><span>灵玉</span><b>+{pending.jadeGained}</b></div>
      </div>
      <div className="reward-extra-row">
        {relic && <div className="reward-extra"><GlyphMedallion glyph={relic.glyph} size={38} color="#ffd27a" /><span><b>遗物 · {relic.name}</b><i>{relic.desc}</i></span></div>}
        {pending.packReward > 0 && <div className="reward-extra"><GlyphMedallion glyph="券" size={38} color="#ff9fbd" /><span><b>卡包券 ×{pending.packReward}</b><i>首领奖励，可在祈愿界面开启</i></span></div>}
        {!relic && pending.packReward <= 0 && <div className="reward-extra dim">普通战斗奖励：灵玉与卡牌三选一</div>}
      </div>
      <div className="reward-cards kui-reward-cards">
        {choices.map((ch, i) => {
          const card = CARD_MAP[ch.cardId]; if (!card) return null;
          const isPicked = picked === ch.cardId;
          const rar = RARITY_INFO[card.rarity];
          return (
            <button type="button" key={i} className={`reward-card-wrap kui-reward-card-wrap ${isPicked ? 'picked' : ''}`} style={{ ['--rc']: rar.color }} onClick={() => { sfx('select'); onPick(ch.cardId); }} aria-pressed={isPicked}>
              <Card card={card} upgraded={ch.upgraded} className="reward-card" />
              <span className="kui-reward-meta">
                <span className="kui-reward-rarity reward-rarity" style={{ color: rar.color, borderColor: rar.color }}>{rar.name}</span>
                {ch.upgraded && <span className="kui-reward-up reward-up-badge">已升级</span>}
              </span>
              <span className="reward-pick-label kui-reward-pick">{isPicked ? '已选择' : '点击选择'}</span>
            </button>
          );
        })}
      </div>
      <div className="modal-actions reward-actions">
        <span className="hint-text">{picked ? `将「${CARD_MAP[picked]?.name}」加入牌组` : '选择一张卡牌，或跳过换取灵玉'}</span>
        <div style={{ flex: 1 }} />
        <button className="btn ghost" disabled={claiming} onClick={() => { onPick(null); onClaim(null); }}>跳过卡牌 · +15 灵玉</button>
        <button className="btn primary big" disabled={!picked || claiming} onClick={() => onClaim(picked)}><span className="btn-kanji">收</span>确认选择</button>
      </div>
    </Modal>
  );
}

function makeShop(run, node = null) {
  const row = node && Number.isFinite(Number(node.row)) ? Number(node.row) : (run.floorIdx || 0);
  const rng = mulberry(((run.seed * 13 + row * 7919 + run.actIdx * 31 + Date.now()) % 2147483647) >>> 0);
  const pool = SHOP_POOL.filter((c) => c.hero === run.heroId || c.hero === 'neutral');
  const pickWeighted = () => {
    let r = rng(); let rarity = r < 0.45 ? 0 : r < 0.78 ? 1 : r < 0.94 ? 2 : 3;
    const cands = pool.filter((c) => c.rarity === rarity); const c = cands[Math.floor(rng() * cands.length)] || pool[Math.floor(rng() * pool.length)];
    return c;
  };
  const cards = [];
  for (let i = 0; i < 3; i++) { const c = pickWeighted(); cards.push({ cardId: c.id, upgraded: rng() < 0.35 && !!c.up, price: Math.round([45, 80, 150, 280][c.rarity] * (rng() < 0.35 ? 1.4 : 1)) }); }
  const rel = randomRelic(rng, (x) => x.rarity <= 2 && !run.relics.includes(x.id)) || randomRelic(rng, (x) => !run.relics.includes(x.id));
  return { cards, relic: rel ? { id: rel.id, price: Math.round([70, 110, 170, 260][rel.rarity]) } : null, removePrice: 70 };
}

// We'll define the actual overlay components via a second pass in this file (overriding the placeholder EventOverlay above is not possible),
// so the campaign screen uses the components below in its JSX.
// ---- self-contained overlays ----
function finishEventNode(r, nodeId) {
  if (!r) return;
  // Moves the current position to the event node (no-op if this event node was already resolved).
  completeCampaignNode(r, nodeId, 'event');
}

function EventOverlayImpl({ event, nodeId, onClose, onDone, run }) {
  if (!event) return null;
  if (event.kind === 'wheel') return <WheelEventOverlay event={event} nodeId={nodeId} onClose={onClose} run={run} />;
  if (event.kind === 'guess') return <GuessEventOverlay event={event} nodeId={nodeId} onClose={onClose} run={run} />;
  if (event.kind === 'omikuji') return <OmikujiEventOverlay event={event} nodeId={nodeId} onClose={onClose} run={run} />;
  if (event.kind === 'discover') return <DiscoverEventOverlay event={event} nodeId={nodeId} onClose={onClose} run={run} />;
  return <ChoiceEventOverlay event={event} nodeId={nodeId} onClose={onClose} run={run} />;
}

function EventHead({ event, tag, extraTags = [], tagPrefix = '小游戏 · ' }) {
  return (
    <>
      <div className="event-head eg-head" style={{ ['--ec']: event.color }}>
        <div className="event-glyph-bg">{event.glyph}</div>
        <div>
          <div className="kicker">ENCOUNTER · 奇遇</div>
          <h2>{event.title}</h2>
          <div className="eg-badges">
            {tag && <span className="eg-badge">{tagPrefix}{tag}</span>}
            {extraTags.filter(Boolean).map((t, i) => <span key={i} className="eg-badge soft">{t}</span>)}
          </div>
        </div>
      </div>
      <p className="event-text">{event.text}</p>
    </>
  );
}

function ChoiceEventOverlay({ event, nodeId, onClose, run }) {
  const { profile, mutate, pushToast } = useGame();
  const [busy, setBusy] = useState(false);
  const modern = event.resolver === 'v2';
  const liveRun = profile.campaign.run || run;
  const bagCount = Array.isArray(liveRun.potions) ? liveRun.potions.filter((id) => POTIONS[id]).length : 0;
  const choose = (opt, optIdx) => {
    if (busy) return;
    if (modern) {
      // v3.6 events: game/content.js validates and resolves the whole option (costs, guards, effects).
      const st = eventOptionStatus(profile, event.id, optIdx);
      if (!st.ok) { sfx('error'); pushToast(st.error || '无法选择', 'warn'); return; }
      setBusy(true); sfx('select');
      let res = { ok: false, error: '奇遇结算失败' };
      mutate((d) => {
        const out = resolveEventOption(d, event.id, optIdx);
        if (!out.ok) { res = out; return; }
        res = out;
        const r = d.campaign.run; if (r) finishEventNode(r, nodeId);
      });
      if (!res.ok) { setBusy(false); sfx('error'); pushToast(res.error || '无法选择', 'warn'); return; }
      sfx('coin'); pushToast(`奇遇 · ${res.message}`, 'good');
      onClose();
      return;
    }
    if (opt.cost && profile.jade < opt.cost) { sfx('error'); pushToast('灵玉不足', 'warn'); return; }
    setBusy(true); sfx('select');
    let msg = opt.resultText || '';
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      if (opt.cost) d.jade -= opt.cost;
      switch (opt.effect) {
        case 'fox_pray': {
          if (r.hp < r.maxHp) { const heal = Math.min(12, r.maxHp - r.hp); r.hp += heal; msg = `生命恢复 ${heal} 点`; } else { d.jade += 40; msg = '生命已满，狐神赐予 40 灵玉'; }
          const n = upgradeRandomCards(r, 1); if (n) msg += `，升级了 ${n} 张牌`; break;
        }
        case 'fox_take': { const rel = randomRelic(Math.random, (x) => x.rarity <= 2 && !r.relics.includes(x.id)); if (rel) { const b = relicBonus([rel.id]); r.relics.push(rel.id); if (b.maxHp) { r.maxHp += b.maxHp; r.hp += b.maxHp; } if (b.bonusPacks) d.packTickets += b.bonusPacks; msg = `获得遗物「${rel.name}」`; } const cid = CURSE_IDS[Math.floor(Math.random() * CURSE_IDS.length)]; r.deck.push({ cardId: cid, upgraded: false }); msg += `，获得诅咒「${CARD_MAP[cid]?.name}」`; break; }
        case 'merchant_cards': { const c = addRandomCard(d, (x) => (x.type === 'spell' || x.type === 'unit') && x.rarity >= 1 && x.rarity <= 2, true); msg = c ? `获得强化卡牌「${c.name}」` : '商人没有合适的货'; break; }
        case 'merchant_relic': { const rel = randomRelic(Math.random, (x) => !r.relics.includes(x.id)); if (rel) { const b = relicBonus([rel.id]); r.relics.push(rel.id); if (b.maxHp) { r.maxHp += b.maxHp; r.hp += b.maxHp; } if (b.bonusPacks) d.packTickets += b.bonusPacks; msg = `获得遗物「${rel.name}」`; } else msg = '你已拥有全部遗物'; break; }
        case 'merchant_leave': d.jade += 15; msg = '获得 15 灵玉'; break;
        case 'blade_take': { const c = addRandomCard(d, (x) => x.rarity === 3 && x.hero !== 'neutral', true) || addRandomCard(d, (x) => x.rarity === 3, true); const curse = CARDS.find((x) => x.type === 'curse' && x.name === '诅咒之刃'); if (curse) r.deck.push({ cardId: curse.id, upgraded: false }); msg = c ? `获得传说卡牌「${c.name}」，诅咒之刃加入牌组` : '妖刀低鸣，诅咒之刃加入牌组'; break; }
        case 'blade_seal': r.maxHp += 8; r.hp = Math.min(r.maxHp, r.hp + 8); d.jade += 30; msg = '最大生命 +8，恢复 8 点生命，获得 30 灵玉'; break;
        case 'spring_heal': { const actual = Math.min(Math.ceil(r.maxHp * 0.4), r.maxHp - r.hp); r.hp += actual; msg = `恢复 ${actual} 点生命`; break; }
        case 'spring_drink': { const actual = Math.min(Math.ceil(r.maxHp * 0.2), r.maxHp - r.hp); r.hp += actual; d.jade += 50; r.maxHp = Math.max(20, r.maxHp - 3); r.hp = Math.min(r.hp, r.maxHp); msg = `恢复 ${actual} 点生命，获得 50 灵玉，最大生命 -3`; break; }
        case 'fox_help': d.jade += 40; d.shards += 40; d.stats.shardsEarned += 40; msg = '获得 40 灵玉与 40 星屑'; break;
        case 'fox_gift': r.deck.push({ cardId: 'tok_fox_fire', upgraded: false }, { cardId: 'tok_fox_fire', upgraded: false }); msg = '获得 2 张「狐火」加入牌组'; break;
        case 'dojo_train': { const n = upgradeRandomCards(r, 2); if (n) msg = `升级了 ${n} 张随机卡牌`; else { d.jade += 40; msg = '没有可升级的牌，改获 40 灵玉'; } break; }
        case 'dojo_gear': { d.jade += 35; const c = addRandomCard(d, (x) => x.type === 'gear', true); msg = `获得 35 灵玉${c ? `与强化装备「${c.name}」` : ''}`; break; }
        default: break;
      }
      finishEventNode(r, nodeId);
    });
    sfx('coin'); pushToast(`奇遇 · ${msg}`, 'good');
    onClose();
  };
  return (
    <Modal open onClose={null} className="event-modal">
      <div className="event-head" style={{ ['--ec']: event.color }}>
        <div className="event-glyph-bg">{event.glyph}</div>
        <div><div className="kicker">ENCOUNTER · 奇遇</div><h2>{event.title}</h2></div>
      </div>
      <p className="event-text">{event.text}</p>
      <div className="event-options">
        {event.options.map((opt, i) => {
          const status = modern ? eventOptionStatus(profile, event.id, i) : { ok: !(opt.cost && profile.jade < opt.cost), error: '灵玉不足' };
          return (
            <button key={i} className={`event-option ${opt.cost ? 'paid' : ''} ${!status.ok ? 'is-locked' : ''}`} disabled={busy || !status.ok} onClick={() => choose(opt, i)} title={!status.ok ? status.error : undefined}>
              <span className="eo-num">{['壹', '贰', '叁', '肆'][i] || String(i + 1)}</span>
              <span className="eo-text"><b>{opt.label}</b><small>{opt.hint}{modern && !status.ok && status.error ? `（${status.error}）` : ''}</small></span>
              {opt.cost ? <span className="eo-cost">{opt.cost} 灵玉</span> : opt.hpCost ? <span className="eo-cost hp">{opt.hpCost} 生命</span> : <span className="eo-arrow">›</span>}
            </button>
          );
        })}
      </div>
      <div className="event-foot">当前灵玉 {profile.jade} · 当前生命 {liveRun?.hp}/{liveRun?.maxHp} · 药品 {bagCount}/{POTION_CAPACITY}</div>
    </Modal>
  );
}

// ================= 「发现」: 3 candidates, pick 1, reroll (one free + optional paid) =================
const DISCOVER_TYPE_META = {
  card: { label: '卡牌', emptyTitle: '已无可加入牌组的卡牌', emptyText: '角色与中立牌池里的卡牌都已达到持有上限（普通 2 张 / 传说 1 张）。' },
  relic: { label: '遗物', emptyTitle: '遗物已集齐', emptyText: '所有可发现的遗物都已在你手中，没有可选的遗物了。' },
  potion: { label: '药品', emptyTitle: '药品背包已满', emptyText: `背包容量为 ${POTION_CAPACITY}，请先在地图行囊中使用或丢弃一瓶药品。` },
};

function discoverCandidateTitle(cand) {
  if (!cand) return '';
  if (cand.kind === 'card') return CARD_MAP[cand.cardId]?.name || '卡牌';
  if (cand.kind === 'relic') return RELICS[cand.relicId]?.name || '遗物';
  if (cand.kind === 'potion') return POTIONS[cand.potionId]?.name || '药品';
  return '未知';
}

function DiscoverEventOverlay({ event, nodeId, onClose, run }) {
  const { profile, mutate, pushToast } = useGame();
  const cfg = event.discover || {};
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const type = cfg.type || 'card';
  const typeMeta = DISCOVER_TYPE_META[type] || DISCOVER_TYPE_META.card;
  const paidJade = Math.max(0, Number(cfg.paidRerollJade) || 0);
  const fallbackJade = Math.max(0, Number(cfg.fallbackJade) || 0);
  const [offer, setOffer] = useState(() => rollDiscoverCandidates(run, Math.random, cfg));
  const [pickedKey, setPickedKey] = useState(null);
  const [freeLeft, setFreeLeft] = useState(() => Math.max(0, Number(cfg.rerolls != null ? cfg.rerolls : 1) || 0));
  const [paidLeft, setPaidLeft] = useState(() => Math.max(0, Number(cfg.paidRerolls) || 0));
  const [rerolled, setRerolled] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const busyRef = useRef(false);
  const liveRun = profile.campaign.run || run;
  const bagCount = Array.isArray(liveRun?.potions) ? liveRun.potions.filter((id) => POTIONS[id]).length : 0;
  const selected = offer.find((c) => c.key === pickedKey) || null;
  const count = Math.max(1, Math.min(5, Math.floor(Number(cfg.count) || 3)));

  const regenerate = (excludeKeys) => {
    const next = rollDiscoverCandidates(profile.campaign.run || run, Math.random, cfgRef.current, { exclude: excludeKeys });
    setOffer(next);
    setPickedKey(null);
    setRerolled((n) => n + 1);
    return next;
  };

  const doFreeReroll = () => {
    if (busyRef.current || result || freeLeft <= 0 || !offer.length) return;
    sfx('draw');
    setFreeLeft((n) => Math.max(0, n - 1));
    regenerate(offer.map((c) => c.key));
  };

  const doPaidReroll = () => {
    if (busyRef.current || result || paidLeft <= 0 || paidJade <= 0 || !offer.length) return;
    if ((profile.jade || 0) < paidJade) { sfx('error'); pushToast('灵玉不足，无法再掷', 'warn'); return; }
    let paid = false;
    mutate((d) => { if (d.jade >= paidJade) { d.jade -= paidJade; paid = true; } }, { silent: true });
    if (!paid) { sfx('error'); pushToast('灵玉不足，无法再掷', 'warn'); return; }
    sfx('draw');
    setPaidLeft((n) => Math.max(0, n - 1));
    regenerate(offer.map((c) => c.key));
  };

  const leave = (withFallback) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    let msg = '';
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      if (withFallback) { const res = grantDiscoverFallback(d, cfgRef.current); msg = res.message; }
      finishEventNode(r, nodeId);
    });
    sfx(withFallback ? 'coin' : 'click');
    if (withFallback && msg) pushToast(`奇遇 · ${msg}`, 'good');
    onClose();
  };

  const confirmPick = () => {
    if (busyRef.current || result || !selected) return;
    busyRef.current = true; setBusy(true);
    let res = { ok: false, error: '发现失败' };
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      res = applyDiscoverChoice(d, selected);
      if (res.ok) finishEventNode(r, nodeId);
    });
    if (!res.ok) {
      busyRef.current = false; setBusy(false);
      sfx('error'); pushToast(res.error || '无法获得该物品', 'warn');
      regenerate(offer.map((c) => c.key)); // legality changed — refresh the offer
      return;
    }
    setResult({ message: res.message });
    sfx('upgrade'); pushToast(`发现 · ${res.message}`, 'good');
  };

  const closeResult = () => { sfx('click'); onClose(); };
  const empty = !result && offer.length === 0;
  const tags = [
    `发现 · ${typeMeta.label}`,
    `${count} 选 1`,
    `背包 ${bagCount}/${POTION_CAPACITY}`,
    `灵玉 ${profile.jade}`,
  ];
  if (!result && !empty) {
    tags.push(`免费重掷 ${freeLeft} 次`);
    if (paidJade > 0 && paidLeft > 0) tags.push(`${paidJade} 灵玉再掷 ${paidLeft} 次`);
    if (rerolled > 0) tags.push(`已重掷 ${rerolled} 次`);
  }

  return (
    <Modal open onClose={result ? closeResult : null} wide className="event-modal event-game-modal discover-modal">
      <EventHead event={event} tag="发现" tagPrefix="" extraTags={tags} />
      {result ? (
        <div className="discover-result" role="status">
          <span className="discover-result-glyph">得</span>
          <div><b>发现完成</b><p>{result.message}</p></div>
        </div>
      ) : empty ? (
        <div className="discover-empty" role="status">
          <span className="discover-empty-glyph">空</span>
          <div>
            <b>{typeMeta.emptyTitle}</b>
            <p>{typeMeta.emptyText}{fallbackJade > 0 ? ` 此处会以 ${fallbackJade} 灵玉作为补偿。` : ''}</p>
          </div>
        </div>
      ) : (
        <>
          <div className="discover-status">
            <span className="discover-status-chip">发现 · {typeMeta.label} <b>{offer.length}</b> 选 1</span>
            <span className={`discover-status-chip ${freeLeft > 0 ? 'highlight' : ''}`}>免费重掷 <b>{freeLeft}</b> 次</span>
            {paidJade > 0 && <span className={`discover-status-chip ${paidLeft > 0 ? 'highlight' : ''}`}>再掷 <b>{paidLeft}</b> 次 · {paidJade} 灵玉</span>}
            <span className="discover-status-chip soft">已重掷 {rerolled} 次</span>
            <span className="discover-status-chip soft">灵玉 {profile.jade} · 背包 {bagCount}/{POTION_CAPACITY}</span>
          </div>
          <div className={`discover-grid type-${type}`}>
            {offer.map((cand) => {
              const isPicked = pickedKey === cand.key;
              if (cand.kind === 'card') {
                const card = CARD_MAP[cand.cardId]; if (!card) return null;
                const rar = RARITY_INFO[card.rarity];
                const have = (liveRun?.deck || []).filter((d) => d.cardId === card.id).length;
                const limit = card.rarity === 3 ? 1 : 2;
                return (
                  <button type="button" key={cand.key} className={`discover-option card-option ${isPicked ? 'picked' : ''}`} style={{ ['--rc']: rar.color }} onClick={() => { sfx('select'); setPickedKey(cand.key); }} aria-pressed={isPicked}>
                    <span className="discover-card-wrap"><Card card={card} upgraded={cand.upgraded} /></span>
                    <span className="discover-opt-meta">
                      <span className="discover-rarity" style={{ color: rar.color, borderColor: rar.color }}>{rar.name}{cand.upgraded ? ' · 已升级' : ''}</span>
                      <span className="discover-legal">牌组已有 {have} / {limit}</span>
                    </span>
                    <span className="discover-pick-tag">{isPicked ? '已选中' : '点击选择'}</span>
                  </button>
                );
              }
              if (cand.kind === 'relic') {
                const relic = RELICS[cand.relicId]; if (!relic) return null;
                const rar = RARITY_INFO[relic.rarity] || RARITY_INFO[0];
                return (
                  <button type="button" key={cand.key} className={`discover-option tile-option ${isPicked ? 'picked' : ''}`} style={{ ['--rc']: rar.color }} onClick={() => { sfx('select'); setPickedKey(cand.key); }} aria-pressed={isPicked}>
                    <span className="discover-tile-glyph">{relic.glyph}</span>
                    <span className="discover-tile-name">{relic.name}</span>
                    <span className="discover-rarity" style={{ color: rar.color, borderColor: rar.color }}>{rar.name} · 遗物</span>
                    <span className="discover-tile-desc">{relic.desc}</span>
                    <span className="discover-legal">尚未拥有 · 本局持续生效</span>
                    <span className="discover-pick-tag">{isPicked ? '已选中' : '点击选择'}</span>
                  </button>
                );
              }
              if (cand.kind === 'potion') {
                const potion = POTIONS[cand.potionId]; if (!potion) return null;
                const rar = POTION_RARITIES[potion.rarity] || POTION_RARITIES[0];
                const owned = (liveRun?.potions || []).filter((id) => id === potion.id).length;
                return (
                  <button type="button" key={cand.key} className={`discover-option tile-option ${isPicked ? 'picked' : ''}`} style={{ ['--rc']: rar.color }} onClick={() => { sfx('select'); setPickedKey(cand.key); }} aria-pressed={isPicked}>
                    <span className="discover-tile-glyph potion" style={{ ['--pc']: potion.color, color: potion.color, borderColor: potion.color }}>{potion.glyph}</span>
                    <span className="discover-tile-name">{potion.name}</span>
                    <span className="discover-rarity" style={{ color: rar.color, borderColor: rar.color }}>{rar.name} · 药品</span>
                    <span className="discover-tile-desc">{potion.desc}</span>
                    <span className="discover-legal">已有 {owned} 瓶 · 背包 {bagCount}/{POTION_CAPACITY}</span>
                    <span className="discover-pick-tag">{isPicked ? '已选中' : '点击选择'}</span>
                  </button>
                );
              }
              return null;
            })}
          </div>
        </>
      )}
      <div className="modal-actions eg-actions discover-actions">
        {result ? (
          <>
            <span className="hint-text">战利品已收入行囊，本层奇遇已完成。</span>
            <div style={{ flex: 1 }} />
            <button className="btn primary" onClick={closeResult}>收下 · 继续前行</button>
          </>
        ) : empty ? (
          <>
            <span className="hint-text">此处的馈赠已尽，收下补偿后本层奇遇结束。</span>
            <div style={{ flex: 1 }} />
            {fallbackJade > 0 && <button className="btn primary" disabled={busy} onClick={() => leave(true)}>收下 {fallbackJade} 灵玉 · 继续前行</button>}
            <button className="btn ghost" disabled={busy} onClick={() => leave(false)}>空手离开</button>
          </>
        ) : (
          <>
            <span className="hint-text">从 {offer.length} 个候选中选择 1 项；重掷会替换全部候选。离开不会获得奖励，本层奇遇结束。</span>
            <div style={{ flex: 1 }} />
            <button className="btn ghost" disabled={busy} onClick={() => leave(false)}>放弃发现 · 离开</button>
            <button className="btn ghost" disabled={busy || freeLeft <= 0} onClick={doFreeReroll}>{freeLeft > 0 ? `重掷全部候选 · 剩 ${freeLeft} 次` : '重掷全部候选 · 已用完'}</button>
            {paidJade > 0 && (
              <button className="btn ghost" disabled={busy || paidLeft <= 0 || profile.jade < paidJade} onClick={doPaidReroll}>{paidLeft > 0 ? `再掷一次 · ${paidJade} 灵玉（剩 ${paidLeft} 次）` : '再掷一次 · 已用完'}</button>
            )}
            <button className="btn primary big" disabled={busy || !selected} onClick={confirmPick}><span className="btn-kanji">取</span>{selected ? `确认 · 获得「${discoverCandidateTitle(selected)}」` : '请选择 1 项'}</button>
          </>
        )}
      </div>
    </Modal>
  );
}

// ================= event mini-games =================
const WHEEL_SPIN_MS = 4200;

function applyWheelSector(d, r, key) {
  switch (key) {
    case 'jade': d.jade += 70; return { msg: '金运临门，获得 70 灵玉' };
    case 'upgrade': {
      const n = upgradeRandomCards(r, 2);
      if (n) return { msg: `匠心眷顾，升级了 ${n} 张卡牌` };
      d.jade += 40; return { msg: '匠心眷顾，但已无可升级的卡牌，改获 40 灵玉' };
    }
    case 'card': {
      const c = addRandomCard(d, (x) => x.rarity >= 1 && x.rarity <= 2, true) || addRandomCard(d, null, true);
      return c ? { msg: `天授神卡「${c.name}」${c.up ? '（已升级）' : ''}加入牌组` } : { msg: '轮盘光芒一闪，什么也没有留下' };
    }
    case 'heal': {
      const before = r.hp; r.maxHp += 4; r.hp = Math.min(r.maxHp, r.hp + 14);
      return { msg: `狐火温养，最大生命 +4，恢复 ${r.hp - before} 点生命` };
    }
    case 'loseHp': {
      const loss = Math.min(8, Math.max(0, r.hp - 1)); r.hp -= loss;
      return { msg: loss ? `蚀骨之痛，失去 ${loss} 点生命` : '生命已如风中残烛，轮盘未再夺走分毫' };
    }
    case 'curse': {
      const cid = CURSE_IDS[Math.floor(Math.random() * CURSE_IDS.length)];
      if (!cid) return { msg: '厄运在轮盘上空盘旋，却未能落下' };
      r.deck.push({ cardId: cid, upgraded: false });
      return { msg: `厄运缠身，牌组加入诅咒「${CARD_MAP[cid]?.name}」` };
    }
    case 'purge': {
      const curseIdxs = r.deck.map((c, i) => ({ c, i })).filter(({ c }) => CARD_MAP[c.cardId]?.type === 'curse').map(({ i }) => i);
      if (curseIdxs.length) {
        for (let k = curseIdxs.length - 1; k >= 0; k--) r.deck.splice(curseIdxs[k], 1);
        return { msg: `涤秽净心，移除了 ${curseIdxs.length} 张诅咒牌` };
      }
      const cands = r.deck.map((c, i) => ({ c, i })).filter(({ c }) => {
        const card = CARD_MAP[c.cardId];
        return card && card.type !== 'curse' && card.rarity === 0 && !c.upgraded;
      });
      if (cands.length && r.deck.length > 6) {
        const pick = cands[Math.floor(Math.random() * cands.length)];
        r.deck.splice(pick.i, 1);
        return { msg: `涤秽净心，移除了「${CARD_MAP[pick.c.cardId]?.name}」` };
      }
      d.jade += 30; return { msg: '牌组澄澈无垢，轮盘回赠 30 灵玉' };
    }
    case 'loseJade': {
      const loss = Math.min(50, Math.max(0, d.jade)); d.jade -= loss;
      return { msg: loss ? `破财消灾，失去 ${loss} 灵玉` : '囊中羞涩，轮盘也榨不出油水' };
    }
    default: return { msg: '轮盘微微一动，什么也没有发生' };
  }
}

function WheelEventOverlay({ event, nodeId, onClose, run }) {
  const { profile, mutate, pushToast } = useGame();
  const wheel = event.wheel || {};
  const sectors = wheel.sectors || [];
  const N = Math.max(1, sectors.length);
  const seg = 360 / N;
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [spinCount, setSpinCount] = useState(0);
  const [result, setResult] = useState(null); // { idx, msg, spinNo }
  const spinCountRef = useRef(0);
  const busyRef = useRef(false);
  const timerRef = useRef(null);
  const pendingRef = useRef(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const costs = spinCount === 0 ? (wheel.costs || []) : (wheel.secondCosts || []);
  const exhausted = spinCount >= 2;
  const affordable = (p) => (p.pay === 'jade' ? profile.jade >= p.amount : run.hp > p.amount);
  const anyAffordable = costs.some(affordable);
  const activeSector = result ? sectors[result.idx] : null;

  const doSpin = (payDef) => {
    if (busyRef.current || exhausted) return;
    if (!affordable(payDef)) { sfx('error'); pushToast(payDef.pay === 'jade' ? '灵玉不足' : '生命不足，无法献祭', 'warn'); return; }
    const idx = Math.floor(Math.random() * N);
    const cur = ((rotation % 360) + 360) % 360;
    const want = (360 - (idx * seg + seg / 2)) % 360;
    const delta = (want - cur + 360) % 360;
    const nextRotation = rotation + delta + 360 * (5 + spinCount);
    busyRef.current = true;
    pendingRef.current = { idx, payDef };
    setSpinning(true);
    setResult(null);
    setRotation(nextRotation);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const info = pendingRef.current;
      if (!info) { busyRef.current = false; setSpinning(false); return; }
      pendingRef.current = null;
      const sector = sectors[info.idx] || sectors[0];
      const isFirst = spinCountRef.current === 0;
      let ok = false; let msg = '';
      mutate((d) => {
        const r = d.campaign.run; if (!r) return;
        if (info.payDef.pay === 'jade') {
          if (d.jade < info.payDef.amount) { msg = '灵玉不足'; return; }
          d.jade -= info.payDef.amount;
        } else {
          if (r.hp <= info.payDef.amount) { msg = '生命不足'; return; }
          r.hp -= info.payDef.amount;
        }
        msg = applyWheelSector(d, r, sector.key).msg;
        if (isFirst) finishEventNode(r, nodeId);
        ok = true;
      });
      busyRef.current = false;
      setSpinning(false);
      if (!ok) { sfx('error'); pushToast(msg || '轮盘未能转动', 'warn'); return; }
      spinCountRef.current += 1;
      setSpinCount(spinCountRef.current);
      setResult({ idx: info.idx, msg, spinNo: spinCountRef.current });
      sfx(sector.tone === 'bad' ? 'error' : 'coin');
      pushToast(`命运轮盘 · ${msg}`, sector.tone === 'bad' ? 'warn' : 'good');
    }, WHEEL_SPIN_MS);
  };

  const leave = () => {
    if (busyRef.current) return;
    if (spinCountRef.current === 0) {
      mutate((d) => { const r = d.campaign.run; if (r) finishEventNode(r, nodeId); });
      sfx('click');
    } else sfx('click');
    onClose();
  };

  const hubGlyph = spinning ? '转' : (activeSector ? activeSector.glyph : '命');
  return (
    <Modal open onClose={null} wide className="event-modal event-game-modal wheel-modal">
      <EventHead event={event} tag="轮盘" extraTags={['最多转动 2 次', `当前灵玉 ${profile.jade}`, `生命 ${run.hp}/${run.maxHp}`]} />
      <div className="eg-wheel-layout">
        <div className="fw-stage">
          <div className="fw-aura" />
          <div className="fw-pointer" />
          <div className="fw-wheel-wrap">
            <div className="fw-wheel" style={{ transform: `rotate(${rotation}deg)`, transition: spinning ? `transform ${WHEEL_SPIN_MS}ms cubic-bezier(.12,.62,.12,1)` : 'none' }}>
              <div className="fw-face" style={{ background: `conic-gradient(from 0deg, ${sectors.map((s, i) => `${s.color} ${i * seg}deg ${(i + 1) * seg}deg`).join(', ')})` }} />
              <div className="fw-shade" />
              {sectors.map((s, i) => (
                <div key={s.key} className="fw-label" style={{ transform: `rotate(${i * seg + seg / 2}deg)` }}>
                  <span className="fw-label-inner"><i>{s.glyph}</i><b>{s.label}</b></span>
                </div>
              ))}
            </div>
            <div className={`fw-hub ${spinning ? 'spinning' : ''}`}><span>{hubGlyph}</span></div>
          </div>
        </div>
        <div className="fw-side">
          <div className="fw-panel">
            <div className="fw-panel-head"><b>轮盘八格</b><span>每一格机会均等 · 1/{N}</span></div>
            <div className="fw-sector-grid">
              {sectors.map((s) => (
                <div key={s.key} className={`fw-sector tone-${s.tone || 'good'} ${activeSector?.key === s.key ? 'hit' : ''}`}>
                  <span className="fw-dot" style={{ background: s.color }}>{s.glyph}</span>
                  <div><b>{s.label}</b><small>{s.desc}</small></div>
                </div>
              ))}
            </div>
          </div>
          <div className="fw-panel spin-panel">
            <div className="fw-panel-head">
              <b>转动轮盘</b>
              <span>{exhausted ? '已转动 2 次' : (spinCount === 0 ? '第 1 转 · 选择祭品' : '第 2 转 · 可再搏一次')}</span>
            </div>
            {result && activeSector ? (
              <div className={`fw-result tone-${activeSector.tone || 'good'}`}>
                <span className="fw-result-glyph" style={{ borderColor: activeSector.color, color: '#fff3dc' }}>{activeSector.glyph}</span>
                <div><b>第 {result.spinNo} 转 · {activeSector.label}</b><p>{result.msg}</p></div>
              </div>
            ) : (
              <div className="fw-result placeholder">
                <span className="fw-result-glyph">{spinning ? '…' : '?'}</span>
                <div>
                  <b>{spinning ? '轮盘正在旋转……' : '轮盘静候来客'}</b>
                  <p>{spinCount === 0 ? '先献上祭品再转动。首转之后本层奇遇即告完成，但还有一次再转的机会。' : '你可以收下命数转身离开，也可以再献祭品转第二次。'}</p>
                </div>
              </div>
            )}
            {!exhausted && (
              <div className="fw-pay-row">
                {costs.map((p, i) => {
                  const can = affordable(p);
                  return (
                    <button key={i} className={`btn fw-pay-btn ${p.pay === 'hp' ? 'danger' : 'primary'}`} disabled={spinning || !can} onClick={() => doSpin(p)}>
                      <b>{spinning ? '转动中…' : p.label}</b>
                      <small>{p.pay === 'jade' ? `当前灵玉 ${profile.jade}` : `当前生命 ${run.hp}/${run.maxHp}`}</small>
                    </button>
                  );
                })}
              </div>
            )}
            {exhausted && <p className="fw-note">轮盘已归于沉寂。收下命数，继续前行吧。</p>}
            {!exhausted && !spinning && !anyAffordable && <p className="fw-note warn">灵玉与生命都不足以献祭，只能带着现状离开。</p>}
          </div>
        </div>
      </div>
      <div className="modal-actions eg-actions">
        <span className="hint-text">{spinCount === 0 ? '尚未转动轮盘。转身离开不会获得或失去任何东西，本层奇遇结束。' : '本层奇遇已完成，可继续前行。'}</span>
        <div style={{ flex: 1 }} />
        <button className={`btn ${spinCount === 0 ? 'ghost' : 'primary'}`} disabled={spinning} onClick={leave}>{spinCount === 0 ? '不转了 · 转身离开' : '收下命数 · 继续前行'}</button>
      </div>
    </Modal>
  );
}

function makeGuessSetup(deck) {
  const cardsInDeck = deck || [];
  const idxs = cardsInDeck.map((_, i) => i);
  for (let i = idxs.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idxs[i], idxs[j]] = [idxs[j], idxs[i]]; }
  const seen = new Set(); const chosen = [];
  for (const i of idxs) {
    if (chosen.length >= 3) break;
    const cid = cardsInDeck[i].cardId;
    if (!seen.has(cid)) { seen.add(cid); chosen.push(i); }
  }
  for (const i of idxs) { if (chosen.length >= 3) break; if (!chosen.includes(i)) chosen.push(i); }
  const cards = chosen.map((deckIdx, k) => ({
    key: `cg-${deckIdx}-${k}-${cardsInDeck[deckIdx].cardId}`,
    deckIdx, cardId: cardsInDeck[deckIdx].cardId, upgraded: !!cardsInDeck[deckIdx].upgraded,
  }));
  const targetKey = cards.length ? cards[Math.floor(Math.random() * cards.length)].key : null;
  return { cards, targetKey };
}

function GuessEventOverlay({ event, nodeId, onClose, run }) {
  const { mutate, pushToast } = useGame();
  const cfg = event.guess || {};
  const successJade = cfg.successJade ?? 45;
  const failJade = cfg.failJade ?? 25;
  const failHp = cfg.failHp ?? 6;
  const memorizeMs = cfg.memorizeMs ?? 3800;
  const shuffleSwaps = Math.max(1, cfg.shuffleSwaps ?? 3);
  const [setup] = useState(() => makeGuessSetup(run.deck));
  const [slots, setSlots] = useState(() => setup.cards);
  const [phase, setPhase] = useState('memorize'); // memorize | shuffle | pick | done
  const [pickedKey, setPickedKey] = useState(null);
  const [result, setResult] = useState(null); // { correct, msg }
  const phaseRef = useRef('memorize');
  const busyRef = useRef(false);
  const timersRef = useRef([]);
  const targetKey = setup.targetKey;
  const targetSlot = slots.findIndex((c) => c.key === targetKey);
  const targetCard = slots[targetSlot] || setup.cards[0] || null;
  const targetDef = targetCard ? CARD_MAP[targetCard.cardId] : null;
  const targetUpgradable = !!(targetDef?.up && !targetCard?.upgraded);
  const n = slots.length;
  const faceDown = phase === 'shuffle' || phase === 'pick';

  const clearTimers = () => { timersRef.current.forEach((t) => clearTimeout(t)); timersRef.current = []; };
  const schedule = (fn, ms) => { const t = setTimeout(fn, ms); timersRef.current.push(t); };
  const setPhaseSafe = (p) => { phaseRef.current = p; setPhase(p); };

  function beginShuffle() {
    if (phaseRef.current !== 'memorize') return;
    clearTimers();
    setPhaseSafe('shuffle');
    sfx('draw');
    let delay = 760;
    for (let k = 0; k < shuffleSwaps; k++) {
      schedule(() => {
        setSlots((prev) => {
          if (prev.length < 2) return prev;
          const a = Math.floor(Math.random() * prev.length);
          let b = Math.floor(Math.random() * (prev.length - 1));
          if (b >= a) b += 1;
          const next = prev.slice();
          [next[a], next[b]] = [next[b], next[a]];
          return next;
        });
        sfx('step');
      }, delay);
      delay += 520;
    }
    schedule(() => setPhaseSafe('pick'), delay + 180);
  }

  useEffect(() => {
    if (!setup.cards.length) return undefined;
    const t = setTimeout(() => beginShuffle(), memorizeMs);
    timersRef.current.push(t);
    return () => { timersRef.current.forEach((x) => clearTimeout(x)); timersRef.current = []; };
  }, []);

  const pickCard = (slotIdx) => {
    if (phaseRef.current !== 'pick' || busyRef.current) return;
    const picked = slots[slotIdx];
    if (!picked || !targetCard) return;
    busyRef.current = true;
    const correct = picked.key === targetKey;
    const def = CARD_MAP[targetCard.cardId];
    let msg = '';
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      if (correct) {
        const byIdx = r.deck[targetCard.deckIdx];
        const entry = (byIdx && byIdx.cardId === targetCard.cardId) ? byIdx : r.deck.find((c) => c.cardId === targetCard.cardId);
        if (entry && def?.up && !entry.upgraded) {
          entry.upgraded = true;
          msg = `猜中了！「${def.name}」永久升级`;
        } else {
          d.jade += successJade;
          msg = `猜中了！「${def?.name || '神秘卡牌'}」已无法再升级，改为获得 ${successJade} 灵玉`;
        }
      } else if (d.jade >= failJade) {
        d.jade -= failJade;
        msg = `猜错了，小狐收走 ${failJade} 灵玉`;
      } else {
        const loss = Math.min(failHp, Math.max(0, r.hp - 1));
        r.hp -= loss;
        msg = loss ? `猜错了，失去 ${loss} 点生命` : '猜错了，但小狐见你身无长物，放你一马';
      }
      finishEventNode(r, nodeId);
    });
    setPhaseSafe('done');
    setPickedKey(picked.key);
    setResult({ correct, msg });
    sfx(correct ? 'upgrade' : 'error');
    pushToast(`三牌寻忆 · ${msg}`, correct ? 'good' : 'warn');
  };

  const skipGuess = () => {
    if (busyRef.current) return;
    busyRef.current = true;
    if (phaseRef.current !== 'done') mutate((d) => { const r = d.campaign.run; if (r) finishEventNode(r, nodeId); });
    sfx('click');
    onClose();
  };

  const stepX = n <= 2 ? 206 : 204;
  return (
    <Modal open onClose={null} wide className="event-modal event-game-modal guess-modal">
      <EventHead event={event} tag="记忆" extraTags={[
        phase === 'memorize' ? '记住目标牌' : phase === 'shuffle' ? '洗牌中…' : phase === 'pick' ? '选出目标牌' : '结算',
      ]} />
      <div className="cg-target-bar">
        <span className="cg-target-label">寻找</span>
        {targetDef ? (
          <span className="cg-target-card" style={{ ['--rc']: RARITY_INFO[targetDef.rarity].color }}>
            <i>{targetDef.cost}</i>
            <b>{targetDef.name}{targetCard.upgraded ? ' +' : ''}</b>
            <em>{RARITY_INFO[targetDef.rarity].name}</em>
          </span>
        ) : <span>神秘卡牌</span>}
        <span className={`cg-target-reward ${targetUpgradable ? 'up' : 'jade'}`}>
          {targetUpgradable ? '猜中：此牌永久升级' : `猜中：改为 +${successJade} 灵玉`}
        </span>
        {phase === 'memorize' && (
          <div className="cg-timer"><i style={{ animationDuration: `${memorizeMs}ms` }} /></div>
        )}
      </div>
      <div className="cg-stage">
        {slots.map((c, slot) => {
          const def = CARD_MAP[c.cardId];
          if (!def) return null;
          const offset = (slot - (n - 1) / 2) * stepX;
          const isPicked = pickedKey === c.key;
          const isTarget = c.key === targetKey;
          const upgradedNow = c.upgraded || (phase === 'done' && isTarget && !!result?.correct && targetUpgradable);
          return (
            <div
              key={c.key}
              className={`cg-slot ${phase === 'pick' ? 'pickable' : ''} ${phase === 'done' ? 'done' : ''} ${phase === 'done' && isPicked ? (result?.correct ? 'is-right' : 'is-wrong') : ''} ${phase === 'done' && isTarget && !isPicked ? 'is-target' : ''}`}
              style={{ ['--dx']: offset, ['--rc']: RARITY_INFO[def.rarity].color }}
              onClick={phase === 'pick' ? () => pickCard(slot) : undefined}
            >
              <div className={`cg-flip ${faceDown ? 'down' : ''}`}>
                <div className="cg-face cg-front"><Card card={def} upgraded={!!upgradedNow} /></div>
                <div className="cg-face cg-back"><CardBack glyph="狐" /></div>
              </div>
              {phase === 'pick' && <span className="cg-pick-tag">点选这张</span>}
              {phase === 'memorize' && isTarget && <span className="cg-verdict memo">记住我</span>}
              {phase === 'done' && isPicked && <span className={`cg-verdict ${result?.correct ? 'ok' : 'no'}`}>{result?.correct ? '✓ 猜中' : '✕ 猜错'}</span>}
              {phase === 'done' && isTarget && !isPicked && <span className="cg-verdict target">目标在此</span>}
            </div>
          );
        })}
      </div>
      <div className="cg-rules">
        <span><b>玩法</b>三张牌中只有一张目标牌。记住后白狐会洗牌，再凭记忆点选一张。</span>
        <span className="cg-rule-ok">猜中：目标牌永久升级{targetUpgradable ? '' : `（当前牌已升级，改为 +${successJade} 灵玉）`}</span>
        <span className="cg-rule-bad">猜错：失去 {failJade} 灵玉；灵玉不足则失去 {failHp} 点生命（至少保留 1 点）</span>
      </div>
      {result && (
        <div className={`cg-result ${result.correct ? 'ok' : 'no'}`}>
          <span>{result.correct ? '中' : '失'}</span>
          <div><b>{result.correct ? '记忆无误' : '记忆错位'}</b><p>{result.msg}</p></div>
        </div>
      )}
      <div className="modal-actions eg-actions">
        <span className="hint-text">
          {phase === 'memorize' && '记住三张牌与目标牌，倒计时结束后自动洗牌。'}
          {phase === 'shuffle' && '白狐正在洗牌，看仔细了……'}
          {phase === 'pick' && `点击一张牌，找出「${targetDef?.name || '目标牌'}」。`}
          {phase === 'done' && '本层奇遇已完成，收下结果继续前行。'}
        </span>
        <div style={{ flex: 1 }} />
        {phase === 'memorize' && <button className="btn primary" onClick={beginShuffle}>我记住了 · 开始洗牌</button>}
        {phase !== 'done' && <button className="btn ghost" onClick={skipGuess}>{phase === 'pick' ? '放弃猜牌 · 离开' : '不猜了 · 离开'}</button>}
        {phase === 'done' && <button className="btn primary" onClick={() => { sfx('click'); onClose(); }}>收下结果 · 继续前行</button>}
      </div>
    </Modal>
  );
}

function applyOmikujiFortune(d, r, key) {
  switch (key) {
    case 'daikichi': {
      const c = addRandomCard(d, (x) => x.rarity === 3 && x.hero !== 'neutral', true) || addRandomCard(d, (x) => x.rarity === 3, true);
      r.maxHp += 4; const before = r.hp; r.hp = Math.min(r.maxHp, r.hp + 4);
      if (!c) { d.jade += 120; return `获得 120 灵玉，最大生命 +4，恢复 ${r.hp - before} 点生命`; }
      return `获得传说卡牌「${c.name}」（已升级），最大生命 +4，恢复 ${r.hp - before} 点生命`;
    }
    case 'chukichi': {
      const n = upgradeRandomCards(r, 2); d.jade += 40;
      return n ? `升级了 ${n} 张卡牌，获得 40 灵玉` : '已无可升级的卡牌，获得 40 灵玉';
    }
    case 'shokichi': {
      const c = addRandomCard(d, (x) => x.rarity >= 1 && x.rarity <= 2, true) || addRandomCard(d, null, true);
      if (c) return `获得「${c.name}」（已升级）`;
      d.jade += 30; return '签文微光一闪，获得 30 灵玉';
    }
    case 'kichi': d.jade += 60; return '获得 60 灵玉';
    case 'kyo': {
      if (d.jade >= 35) { d.jade -= 35; return '失去 35 灵玉'; }
      const loss = Math.min(5, Math.max(0, r.hp - 1)); r.hp -= loss;
      return loss ? `灵玉不足，失去 ${loss} 点生命` : '灵玉不足，但签文见你已无长物，未再索取';
    }
    case 'daikyo': {
      const cid = CURSE_IDS[Math.floor(Math.random() * CURSE_IDS.length)];
      if (cid) r.deck.push({ cardId: cid, upgraded: false });
      const loss = Math.min(15, Math.max(0, d.jade)); d.jade -= loss;
      return `${cid ? `牌组加入诅咒「${CARD_MAP[cid]?.name}」，` : ''}失去 ${loss} 灵玉`;
    }
    default: return '';
  }
}

function OmikujiEventOverlay({ event, nodeId, onClose, run }) {
  const { profile, mutate, pushToast } = useGame();
  const cfg = event.omikuji || {};
  const fortunes = cfg.fortunes || [];
  const offeringCfg = cfg.offering || { cost: 30, label: '供奉 30 灵玉 · 诚心求签', desc: '' };
  const redrawCfg = cfg.redraw || { jade: 40, hp: 8 };
  const [phase, setPhase] = useState('idle'); // idle | drawn
  const [offered, setOffered] = useState(false);
  const [fortuneKey, setFortuneKey] = useState(null);
  const [redrawUsed, setRedrawUsed] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [appliedMsg, setAppliedMsg] = useState(null);
  const phaseRef = useRef('idle');
  const busyRef = useRef(false);
  const timerRef = useRef(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const fortune = fortunes.find((f) => f.key === fortuneKey) || null;
  const accepted = appliedMsg !== null;
  const setPhaseSafe = (p) => { phaseRef.current = p; setPhase(p); };

  const rollFortune = (isOffered) => {
    const weights = fortunes.map((f) => {
      if (!isOffered) return f.weight;
      if (f.key === 'daikyo') return 0;
      if (f.key === 'kyo') return Math.ceil(f.weight / 2);
      if (f.key === 'daikichi') return f.weight + 14;
      return f.weight;
    });
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) return fortunes[0];
    let roll = Math.random() * total;
    for (let i = 0; i < fortunes.length; i++) {
      if (weights[i] <= 0) continue;
      roll -= weights[i];
      if (roll <= 0) return fortunes[i];
    }
    return fortunes[fortunes.length - 1];
  };

  const draw = (withOffering) => {
    if (busyRef.current || phaseRef.current !== 'idle' || !fortunes.length) return;
    if (withOffering) {
      if (profile.jade < offeringCfg.cost) { sfx('error'); pushToast('灵玉不足，无法供奉', 'warn'); return; }
      let paid = false;
      mutate((d) => { if (d.jade < offeringCfg.cost) return; d.jade -= offeringCfg.cost; paid = true; });
      if (!paid) { sfx('error'); pushToast('灵玉不足，无法供奉', 'warn'); return; }
    }
    busyRef.current = true;
    setOffered(!!withOffering);
    setDrawing(true);
    sfx('draw');
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const f = rollFortune(!!withOffering);
      setFortuneKey(f.key);
      setPhaseSafe('drawn');
      setDrawing(false);
      busyRef.current = false;
      sfx(f.tone === 'bad' ? 'error' : 'select');
    }, 900);
  };

  const redraw = (pay) => {
    if (busyRef.current || phaseRef.current !== 'drawn' || redrawUsed) return;
    let paid = false;
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      if (pay === 'jade') { if (d.jade < redrawCfg.jade) return; d.jade -= redrawCfg.jade; }
      else { if (r.hp <= redrawCfg.hp) return; r.hp -= redrawCfg.hp; }
      paid = true;
    });
    if (!paid) { sfx('error'); pushToast(pay === 'jade' ? '灵玉不足，无法改运' : '生命不足，无法献祭', 'warn'); return; }
    busyRef.current = true;
    setRedrawUsed(true);
    setDrawing(true);
    sfx('draw');
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const f = rollFortune(offered);
      setFortuneKey(f.key);
      setDrawing(false);
      busyRef.current = false;
      sfx(f.tone === 'bad' ? 'error' : 'select');
      pushToast(`解签改运 · ${f.rank}`, f.tone === 'bad' ? 'warn' : 'good');
    }, 800);
  };

  const accept = () => {
    if (busyRef.current || accepted || phaseRef.current !== 'drawn' || !fortune) return;
    busyRef.current = true;
    let msg = '';
    mutate((d) => {
      const r = d.campaign.run; if (!r) return;
      msg = applyOmikujiFortune(d, r, fortune.key);
      finishEventNode(r, nodeId);
    });
    setAppliedMsg(msg || '签文已生效');
    sfx(fortune.tone === 'bad' ? 'error' : 'upgrade');
    pushToast(`神签 · ${fortune.rank}${msg ? ` · ${msg}` : ''}`, fortune.tone === 'bad' ? 'warn' : 'good');
  };

  const skip = () => {
    if (busyRef.current) return;
    mutate((d) => { const r = d.campaign.run; if (r) finishEventNode(r, nodeId); });
    sfx('click');
    onClose();
  };

  return (
    <Modal open onClose={null} wide className="event-modal event-game-modal omikuji-modal">
      <EventHead event={event} tag="神签" extraTags={[
        `当前灵玉 ${profile.jade}`, `生命 ${run.hp}/${run.maxHp}`,
        phase === 'idle' ? '求签' : (accepted ? '已生效' : (redrawUsed ? '已改运' : '可改运一次')),
      ]} />
      <div className="om-stage">
        <div className={`om-box ${drawing ? 'shaking' : ''} ${phase === 'drawn' ? 'spent' : ''}`}>
          <div className="om-box-lid" />
          <div className="om-box-glyphs"><span>御</span><span>神</span><b>籤</b></div>
          <div className="om-box-slot" />
        </div>
        <div className="om-slip-area">
          {fortune && phase === 'drawn' && !drawing ? (
            <div key={`${fortune.key}-${offered ? 1 : 0}-${redrawUsed ? 1 : 0}`} className={`om-slip tone-${fortune.tone}`} style={{ ['--oc']: fortune.color }}>
              <div className="om-slip-head"><span>神代神社 · 御神签</span><em>{redrawUsed ? '改运后' : (offered ? '供奉求签' : '诚心求签')}</em></div>
              <div className="om-slip-rank"><span>{fortune.glyph}</span><b>{fortune.rank}</b></div>
              <p className="om-slip-desc">{fortune.desc}</p>
              <div className="om-slip-foot">{accepted ? '签文已生效。' : (fortune.tone === 'good' ? '吉兆已现，领受神恩。' : '厄运当前，可解签改运。')}</div>
            </div>
          ) : (
            <div className="om-slip placeholder">
              <div className="om-placeholder-glyph">{drawing ? '…' : '签'}</div>
              <p>{drawing ? '签筒轻响，命运正在落笔……' : '摇一摇签筒，求一支属于你的签。'}</p>
              <small>{offered ? '已供奉 · 本次签运已提升' : '免费求签，也可先供奉提升签运'}</small>
            </div>
          )}
        </div>
      </div>
      {phase === 'idle' ? (
        <>
          <div className="om-pick">
            <button className="om-choice" disabled={drawing} onClick={() => draw(false)}>
              <span className="om-choice-glyph">签</span>
              <span><b>诚心求签 · 免费</b><small>直接摇签，听凭天命（当前签运：普通）</small></span>
            </button>
            <button className="om-choice offered" disabled={drawing || profile.jade < offeringCfg.cost} onClick={() => draw(true)}>
              <span className="om-choice-glyph">供</span>
              <span><b>{offeringCfg.label}</b><small>{offeringCfg.desc}{profile.jade < offeringCfg.cost ? '（灵玉不足）' : ''}</small></span>
            </button>
          </div>
          <div className="modal-actions eg-actions">
            <span className="hint-text">签运好坏都会真实影响牌组、灵玉或生命。离开则无事发生，本层奇遇结束。</span>
            <div style={{ flex: 1 }} />
            <button className="btn ghost" disabled={drawing} onClick={skip}>不惊扰神明 · 离开</button>
          </div>
        </>
      ) : (
        <>
          {accepted && fortune ? (
            <div className={`om-outcome tone-${fortune.tone}`} style={{ ['--oc']: fortune.color }}>
              <span className="om-outcome-tag">签文生效</span>
              <b>{fortune.rank}</b>
              <p>{appliedMsg}</p>
            </div>
          ) : fortune && !drawing ? (
            <div className={`om-outcome tone-${fortune.tone}`} style={{ ['--oc']: fortune.color }}>
              <span className="om-outcome-tag">签文结果</span>
              <b>{fortune.rank}</b>
              <p>{fortune.desc}</p>
            </div>
          ) : (
            <div className="om-outcome placeholder"><span className="om-outcome-tag">解签改运</span><p>旧签已焚，新签正在落笔……</p></div>
          )}
          <div className="modal-actions eg-actions">
            <span className="hint-text">
              {accepted ? '本层奇遇已完成，收下签文继续前行。'
                : redrawUsed ? '改运已用，天命已定。领受签文后本层奇遇结束。'
                  : `不满意可解签改运一次：${redrawCfg.jade} 灵玉或 ${redrawCfg.hp} 点生命（生命至少保留 1 点）。领受签文后本层奇遇结束。`}
            </span>
            <div style={{ flex: 1 }} />
            {!accepted && !redrawUsed && (
              <>
                <button className="btn ghost" disabled={drawing || profile.jade < redrawCfg.jade} onClick={() => redraw('jade')}>解签改运 · {redrawCfg.jade} 灵玉</button>
                <button className="btn ghost om-hp-btn" disabled={drawing || run.hp <= redrawCfg.hp} onClick={() => redraw('hp')}>以 {redrawCfg.hp} 生命改运</button>
              </>
            )}
            {accepted ? (
              <button className="btn primary" onClick={() => { sfx('click'); onClose(); }}>收下签文 · 继续前行</button>
            ) : (
              <button className="btn primary" disabled={drawing} onClick={accept}>领受签文</button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

// ================= 背包：遗物全览 + 药品使用/丢弃 =================
function BagModal({ open, run, onClose }) {
  const { useCampaignPotion, discardCampaignPotion, pushToast } = useGame();
  const [confirmDiscard, setConfirmDiscard] = useState(null);
  if (!open || !run) return null;
  const potionBag = Array.isArray(run.potions) ? run.potions.filter((id) => POTIONS[id]) : [];
  const counts = {};
  for (const id of potionBag) counts[id] = (counts[id] || 0) + 1;
  const ownedPotions = POTION_LIST.filter((p) => counts[p.id]);
  const relicEntries = run.relics.map((rid, i) => ({ relic: RELICS[rid], meta: run.relicMeta?.[rid], fallbackOrder: i + 1 }))
    .filter((x) => x.relic)
    .sort((a, b) => (a.meta?.order ?? a.fallbackOrder) - (b.meta?.order ?? b.fallbackOrder));
  const doUse = (potionId) => {
    const res = useCampaignPotion(potionId);
    if (res.ok) { sfx('heal'); pushToast(`使用${POTIONS[potionId]?.name || '药品'} · ${res.message}`, 'good'); }
    else { sfx('error'); pushToast(res.error || '无法使用该药品', 'warn'); }
  };
  const doDiscard = (potionId) => {
    const res = discardCampaignPotion(potionId);
    setConfirmDiscard(null);
    if (res.ok) { sfx('click'); pushToast(`丢弃了${POTIONS[potionId]?.name || '药品'}`, 'info'); }
    else { sfx('error'); pushToast(res.error || '无法丢弃', 'warn'); }
  };
  return (
    <Modal open onClose={onClose} wide className="bag-modal">
      <div className="bag-head">
        <GlyphMedallion glyph="囊" size={46} color="#ffd27a" />
        <div className="bag-head-text">
          <div className="kicker">INVENTORY · 行囊</div>
          <h2>遗物与药品</h2>
          <p>{run.relics.length} 件遗物 · 药品 {potionBag.length} / {POTION_CAPACITY} · 遗物效果在本局持续生效</p>
        </div>
      </div>
      <div className="bag-grid">
        <section className="bag-section">
          <div className="bag-sec-head"><b>遗物</b><span>{relicEntries.length} 件 · 按获得顺序</span></div>
          <div className="bag-list">
            {relicEntries.map(({ relic, meta, fallbackOrder }, idx) => {
              const rar = RARITY_INFO[relic.rarity] || RARITY_INFO[0];
              const order = meta?.order ?? fallbackOrder;
              const actText = meta?.act ? `第 ${meta.act} 章获得` : '较早获得';
              return (
                <div key={relic.id} className="bag-item relic-item" style={{ ['--rc']: rar.color }}>
                  <span className="bag-glyph" style={{ color: rar.color, borderColor: rar.color }}>{relic.glyph}</span>
                  <div className="bag-item-text">
                    <b>{relic.name}<em className="bag-rarity" style={{ color: rar.color }}>{rar.name}</em><span className="bag-order">第 {order} 件 · {actText}</span></b>
                    <p>{relic.desc}</p>
                  </div>
                </div>
              );
            })}
            {!relicEntries.length && <div className="bag-empty">尚未获得遗物。</div>}
          </div>
        </section>
        <section className="bag-section">
          <div className="bag-sec-head"><b>药品</b><span>{potionBag.length} / {POTION_CAPACITY} · 战斗中使用</span></div>
          <div className="bag-list">
            {ownedPotions.map((p) => {
              const rar = POTION_RARITIES[p.rarity] || POTION_RARITIES[0];
              const canUseNow = !!p.outOfBattle && run.hp < run.maxHp && run.phase === 'map';
              return (
                <div key={p.id} className="bag-item potion-item" style={{ ['--rc']: rar.color, ['--pc']: p.color }}>
                  <span className="bag-glyph potion" style={{ color: p.color, borderColor: p.color }}>{p.glyph}</span>
                  <div className="bag-item-text">
                    <b>{p.name}<em className="bag-rarity" style={{ color: rar.color }}>{rar.name}</em><span className="bag-order">×{counts[p.id]}</span></b>
                    <p>{p.battleDesc || p.desc}</p>
                    <small className="bag-use-note">{p.outOfBattle ? (canUseNow ? '可在地图上直接使用恢复生命，也可在战斗中使用' : (run.hp >= run.maxHp ? '战斗中可用 · 主将生命已满，地图上暂不可用' : '战斗中可用')) : '仅战斗中可用 · 使用后消耗 1 瓶'}</small>
                  </div>
                  <div className="bag-item-actions">
                    {p.outOfBattle && (
                      <button className="btn small primary" disabled={!canUseNow} onClick={() => doUse(p.id)}>使用</button>
                    )}
                    {confirmDiscard === p.id ? (
                      <span className="bag-confirm">
                        <button className="btn small danger" onClick={() => doDiscard(p.id)}>确认丢弃</button>
                        <button className="btn small ghost" onClick={() => setConfirmDiscard(null)}>取消</button>
                      </span>
                    ) : (
                      <button className="btn small ghost" onClick={() => { sfx('click'); setConfirmDiscard(p.id); }}>丢弃</button>
                    )}
                  </div>
                </div>
              );
            })}
            {!ownedPotions.length && <div className="bag-empty">行囊里还没有药品。可在「云游药师」「百草丹房」等奇遇中获得。</div>}
          </div>
          <p className="bag-tip">战斗中点击药品即可使用（治疗 / 护盾 / 能量 / 抽牌 / 强化 / 净化），使用后自动从行囊扣除；地图上仅治疗药可直接使用。最多携带 {POTION_CAPACITY} 瓶。</p>
        </section>
      </div>
      <div className="modal-actions bag-actions">
        <span className="hint-text">行囊随远征自动保存：{run.relics.length} 件遗物 · {potionBag.length} 瓶药品。</span>
        <div style={{ flex: 1 }} />
        <button className="btn primary" onClick={() => { sfx('click'); onClose(); }}>收好行囊</button>
      </div>
    </Modal>
  );
}

function ShopOverlay({ offer, run, profile, mutate, pushToast, onLeave }) {
  const [boughtCards, setBoughtCards] = useState({});
  const [boughtRelic, setBoughtRelic] = useState(false);
  const [removeMode, setRemoveMode] = useState(false);
  const [removed, setRemoved] = useState(false);
  const buyCard = (ch, i) => {
    if (boughtCards[i]) return;
    if (profile.jade < ch.price) { sfx('error'); pushToast('灵玉不足', 'warn'); return; }
    mutate((d) => { if (d.jade < ch.price) return; d.jade -= ch.price; d.campaign.run.deck.push({ cardId: ch.cardId, upgraded: ch.upgraded }); });
    setBoughtCards((b) => ({ ...b, [i]: true })); sfx('coin'); pushToast(`购买了「${CARD_MAP[ch.cardId]?.name}」`, 'good');
  };
  const buyRelic = () => {
    if (boughtRelic || !offer.relic) return;
    if (profile.jade < offer.relic.price) { sfx('error'); pushToast('灵玉不足', 'warn'); return; }
    mutate((d) => { if (d.jade < offer.relic.price) return; d.jade -= offer.relic.price; addRelicToRun(d, offer.relic.id); });
    setBoughtRelic(true); sfx('coin'); pushToast(`购买了遗物「${RELICS[offer.relic.id]?.name}」`, 'good');
  };
  const removeCard = (idx) => {
    if (removed) return;
    if (profile.jade < offer.removePrice) { sfx('error'); pushToast('灵玉不足', 'warn'); return; }
    const removedCard = CARD_MAP[run.deck[idx]?.cardId];
    mutate((d) => { if (d.jade < offer.removePrice) return; const r = d.campaign.run; if (r.deck.length <= 5) return; d.jade -= offer.removePrice; r.deck.splice(idx, 1); });
    setRemoved(true); setRemoveMode(false); sfx('upgrade'); pushToast(`移除了「${removedCard?.name}」`, 'good');
  };
  const rel = offer.relic ? RELICS[offer.relic.id] : null;
  return (
    <Modal open onClose={removeMode ? () => setRemoveMode(false) : null} wide className="shop-modal">
      <div className="shop-head">
        <div><div className="kicker">NIGHT MARKET · 夜行商队</div><h2>夜行商店</h2><p>「灵玉花出去，才叫灵玉。」</p></div>
        <div className="shop-wallet"><span className="cur-ico jade">玉</span><b>{profile.jade}</b></div>
      </div>
      {!removeMode ? (
        <>
          <div className="shop-cards">
            {offer.cards.map((ch, i) => {
              const card = CARD_MAP[ch.cardId]; if (!card) return null;
              const sold = boughtCards[i];
              return (
                <div key={i} className={`shop-card-item ${sold ? 'sold' : ''}`}>
                  <Card card={card} upgraded={ch.upgraded} />
                  <button className="btn small primary buy-btn" disabled={sold || profile.jade < ch.price} onClick={() => buyCard(ch, i)}>
                    {sold ? '已售出' : <><span className="cur-ico jade tiny">玉</span>{ch.price}</>}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="shop-bottom">
            <div className="shop-relic-card">
              {rel ? (
                <>
                  <GlyphMedallion glyph={rel.glyph} size={52} color="#ffd27a" />
                  <div className="src-text"><b>{rel.name} <em>{RARITY_INFO[rel.rarity].name}</em></b><p>{rel.desc}</p></div>
                  <button className="btn small primary" disabled={boughtRelic || profile.jade < offer.relic.price} onClick={buyRelic}>{boughtRelic ? '已售出' : `购买 · ${offer.relic.price} 玉`}</button>
                </>
              ) : <span className="dim">今日遗物已售罄</span>}
            </div>
            <div className="shop-service">
              <div className="ss-text"><b>牌组精简</b><p>从牌组中移除 1 张牌，价格 {offer.removePrice} 灵玉。</p></div>
              <button className="btn small ghost" disabled={removed || profile.jade < offer.removePrice} onClick={() => setRemoveMode(true)}>{removed ? '已使用' : '移除一张牌'}</button>
            </div>
          </div>
          <div className="modal-actions">
            <span className="hint-text">离开商店后不会再次返回，本层结束。</span>
            <div style={{ flex: 1 }} />
            <button className="btn primary" onClick={() => { sfx('click'); onLeave(); }}>离开商店</button>
          </div>
        </>
      ) : (
        <>
          <div className="shop-remove-head"><b>选择要移除的卡牌</b><span>牌组剩余 {run.deck.length} 张 · 移除费用 {offer.removePrice} 灵玉</span></div>
          <div className="db-scroll shop-pick-list">
            {run.deck.map((d, idx) => ({ ...d, _idx: idx })).sort((a, b) => (CARD_MAP[a.cardId]?.cost || 0) - (CARD_MAP[b.cardId]?.cost || 0)).map((d, i) => (
              <CardRow key={i} card={CARD_MAP[d.cardId]} upgraded={d.upgraded} right={<button className="btn small ghost crow-remove" onClick={() => removeCard(d._idx)}>移除</button>} />
            ))}
          </div>
          <div className="modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setRemoveMode(false)}>返回商店</button></div>
        </>
      )}
    </Modal>
  );
}

function RestOverlay({ run, nodeId, mutate, pushToast, onDone }) {
  const [mode, setMode] = useState('main');
  const finishRest = (type) => {
    mutate((d) => { const r = d.campaign.run; if (!r) return; completeCampaignNode(r, nodeId, 'rest'); });
    onDone(type);
  };
  const doHeal = () => {
    let healed = 0;
    mutate((d) => { const r = d.campaign.run; if (!r) return; healed = Math.min(Math.ceil(r.maxHp * REST_HEAL_RATIO), r.maxHp - r.hp); r.hp += healed; });
    sfx('heal'); pushToast(`休憩 · 恢复 ${healed} 点生命`, 'good');
    finishRest('rest');
  };
  const doUpgrade = (idx) => {
    mutate((d) => { const r = d.campaign.run; if (!r) return; r.deck[idx].upgraded = true; });
    sfx('upgrade'); pushToast('修行 · 卡牌已升级', 'good');
    finishRest('rest');
  };
  const doRemove = (idx) => {
    if (run.deck.length <= 6) { sfx('error'); pushToast('牌组太薄了，不能再移除', 'warn'); return; }
    mutate((d) => { const r = d.campaign.run; if (!r) return; r.deck.splice(idx, 1); });
    sfx('upgrade'); pushToast('磨砺 · 卡牌已移除', 'good');
    finishRest('rest');
  };
  const upgradable = useMemo(() => run.deck.map((c, i) => ({ ...c, i })).filter((c) => CARD_MAP[c.cardId]?.up && !c.upgraded), [run.deck]);
  return (
    <Modal open onClose={mode === 'main' ? null : () => setMode('main')} wide className="rest-modal">
      {mode === 'main' && (
        <>
          <div className="rest-head"><div className="kicker">REST · 休憩</div><h2>山间茶屋</h2><p>炉火正旺，茶香袅袅。短暂休整之后，前路仍在脚下。</p></div>
          <div className="rest-options">
            <button className="rest-option" onClick={doHeal}><span className="ro-glyph" style={{ background: 'linear-gradient(160deg,#7de0c5,#1c6d6a)' }}>憩</span><div><b>休憩</b><p>恢复最大生命的 45%（约 {Math.ceil(run.maxHp * REST_HEAL_RATIO)} 点），立即生效。</p></div><span className="cc-arrow">›</span></button>
            <button className="rest-option" disabled={!upgradable.length} onClick={() => setMode('upgrade')}><span className="ro-glyph" style={{ background: 'linear-gradient(160deg,#ffd27a,#a9622c)' }}>修</span><div><b>修行</b><p>选择一张牌永久升级（费用-1 或效果增强）。可升级：{upgradable.length} 张。</p></div><span className="cc-arrow">›</span></button>
            <button className="rest-option" onClick={() => setMode('remove')}><span className="ro-glyph" style={{ background: 'linear-gradient(160deg,#b59bff,#443a9b)' }}>砺</span><div><b>磨砺</b><p>从牌组中移除 1 张牌，让关键牌更容易抽到。</p></div><span className="cc-arrow">›</span></button>
          </div>
        </>
      )}
      {mode === 'upgrade' && (
        <>
          <div className="shop-remove-head"><b>选择要升级的卡牌</b><span>升级效果永久生效</span></div>
          <div className="db-scroll shop-pick-list">
            {upgradable.map((c) => <CardRow key={c.i} card={CARD_MAP[c.cardId]} upgraded={c.upgraded} right={<button className="btn small primary crow-add" onClick={() => doUpgrade(c.i)}>升级</button>} />)}
          </div>
          <div className="modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setMode('main')}>返回</button></div>
        </>
      )}
      {mode === 'remove' && (
        <>
          <div className="shop-remove-head"><b>选择要移除的卡牌</b><span>当前牌组 {run.deck.length} 张</span></div>
          <div className="db-scroll shop-pick-list">
            {run.deck.map((d, i) => <CardRow key={i} card={CARD_MAP[d.cardId]} upgraded={d.upgraded} right={<button className="btn small ghost crow-remove" onClick={() => doRemove(i)}>移除</button>} />)}
          </div>
          <div className="modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setMode('main')}>返回</button></div>
        </>
      )}
    </Modal>
  );
}
