// @ts-nocheck
// KAMIDAI v5.1 · 杀戮尖塔式路线地图（更多房间类型 / 重绘 SVG 图标 / 遗物独立美术）+ 顶部远征状态条 + 乱序/顺序牌组一览
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getMap, availableNodes, RELICS, POTIONS, ACT_NAMES, potionCap } from './run.js';
import { NODE_TYPES } from './map.js';
import { V5_CARDS, HEROES } from './cards.js';
import { V5Card, Crest } from './ui/V5Card.tsx';
import { RelicIcon } from './ui/V5Relic.tsx';
import { tip } from './ui/Tips.tsx';
import { CLS_META, STATUS_META } from './ui/meta.js';

const ACT_BLURB = [
  '樱落城 · 绯樱纷飞的城下町，妖物在月色中骚动。',
  '幽狐林 · 狐火明灭的深林，白狐的幻术笼罩四野。',
  '天守阁 · 魔气冲天的最终城阁，无明之影在此等候。',
];
const NODE_TIPS = {
  monster: '战斗：普通敌人会依据你的牌组强度动态调整牌组。胜利恢复部分生命，并获得灵玉与选牌奖励。',
  elite: '精英：更强的对手与更厚的牌组，但胜利后必掉遗物并有更高概率出现已升级卡牌。',
  event: '未知事件：踏入后触发一段随机事件，可能获得卡牌、遗物、状态或付出代价。',
  shop: '商店：用灵玉购买卡牌、遗物、药水，也可以付费删去一张牌。',
  rest: '营火：休息恢复 30% 最大生命，或锻造永久升级一张牌。',
  treasure: '宝箱：打开后获得灵玉与一件随机遗物。',
  shrine: '神龛：特殊的祝福事件——可随机获得 2 层力量/敏捷/再生，或恢复 8 点生命。',
  forge: '锻造坊：流浪铁匠的居所，可付费升级卡牌或购买遗物。',
  gamble: '赌坊：押 20 灵玉赌一把，有机会赢回 45 灵玉。',
  boss: '首领：每一幕的最终战。胜利后恢复生命、获得大量灵玉与稀有奖励，并进入下一幕。',
};
function seededShuffle(arr, seed) {
  const a = arr.slice(); let s = (seed >>> 0) || 1;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function V5RunBar({ run, onDeck, onAbandon, right = null }) {
  const meta = CLS_META[run.heroId] || CLS_META.blade;
  const hero = HEROES[run.heroId];
  const hpPct = Math.max(0, Math.min(100, (run.hp / run.maxHp) * 100));
  const cap = potionCap(run);
  const statuses = Object.entries(run.statuses || {}).filter(([, v]) => v > 0);
  return (
    <div className="v5-runbar">
      <div className="v5-runbar-left">
        <div className="v5-rb-hero" {...tip(<div className="v5-tiphero" style={{ '--cls': meta.color }}><div className="v5-tiphero-head"><b>{hero.name}</b><span>{hero.title}</span></div><p className="v5-tiphero-story">{hero.story}</p>{hero.passive && <div className="v5-tiphero-passive"><b>职业被动 · {hero.passive.label}</b><p>{hero.passive.text}</p></div>}<div className="v5-tiphero-power"><span className="v5-tiphero-cost">{hero.power.cost}</span><div><b>英雄技能 · {hero.power.name}</b><p>{hero.power.text}</p></div></div></div>, { w: 300 })}>
          <img src={meta.hero} alt="" draggable={false} />
          <span>{hero.name}</span>
        </div>
        <div className="v5-rb-hp" title={`生命 ${run.hp}/${run.maxHp}`}>
          <div className="v5-rb-hpbar"><i style={{ width: hpPct + '%' }} /></div>
          <b>{run.hp}/{run.maxHp}</b>
        </div>
        {statuses.length > 0 && (
          <div className="v5-rb-status">
            {statuses.map(([k, v]) => { const m = STATUS_META[k]; if (!m) return null; return <span key={k} className="v5-status" style={{ '--stc': m.color }} {...tip(<div className="v5-tipsmall"><b>{m.icon} {m.name} ×{v}</b><p>{m.desc}</p><p className="dim">事件 / 神龛获得，每场战斗开局自动附加。</p></div>)}><b>{m.icon}</b><i>{v}</i></span>; })}
          </div>
        )}
        <div className="v5-rb-gold" {...tip(<div className="v5-tipsmall"><b>灵玉 {run.gold}</b><p>远征内货币：商店消费、事件、赌坊、锻造坊通用。</p></div>)}>◈ {run.gold}</div>
        <div className="v5-rb-pot" title="药水栏">
          {Array.from({ length: cap }, (_, i) => {
            const id = run.potions[i];
            const pot = id ? POTIONS[id] : null;
            return <span key={i} className={`v5-rb-pot-slot ${id ? 'has' : ''}`} {...(pot ? tip(<div className="v5-tipsmall"><b>{pot.name}</b><p>{pot.text}</p></div>) : {})}>{pot ? pot.name[0] : ''}</span>;
          })}
        </div>
        <div className="v5-rb-relics">
          {run.relics.map((id) => {
            const r = RELICS[id]; if (!r) return null;
            return (
              <span key={id} className="v5-relic" {...tip(<div className="v5-relic-tip"><RelicIcon art={r.art} size={44} /><div><b>{r.name}</b><p>{r.desc}</p></div></div>, { w: 280 })}>
                <RelicIcon art={r.art} size={28} />
              </span>
            );
          })}
        </div>
      </div>
      <div className="v5-runbar-right">
        {right}
        <button className="v5-btn ghost sm" onClick={onDeck}>牌组 {run.deck.length}</button>
        {onAbandon && <button className="v5-btn ghost sm" onClick={onAbandon}>放弃</button>}
      </div>
    </div>
  );
}

/** 牌组一览弹窗（shuffled=true 时乱序，用于战斗中/浮层中随时查看） */
export function V5DeckModal({ run, onClose, mode = 'view', onPick = null, title = null, shuffled = false }) {
  const [shuffleTick, setShuffleTick] = useState(0);
  const list = useMemo(() => {
    const arr = run.deck.map((c) => ({ ...c, _card: c.upgraded ? V5_CARDS[c.cardId + '+'] : V5_CARDS[c.cardId] })).filter((c) => c._card);
    if (shuffled && mode !== 'pick') return seededShuffle(arr, (run.seed || 1) + shuffleTick * 7919 + (run.floor || 0) * 131);
    arr.sort((a, b) => (a._card.cost - b._card.cost) || a._card.name.localeCompare(b._card.name, 'zh'));
    return arr;
  }, [run.deck, run.deck.length, shuffled, shuffleTick, mode]);
  return (
    <div className="v5-modal-mask" onClick={onClose}>
      <div className="v5-modal big" onClick={(e) => e.stopPropagation()}>
        <div className="v5-modal-head">
          <span>{title || `牌组一览${shuffled ? '（乱序）' : ''} · ${run.deck.length} 张`}</span>
          {mode === 'pick' && <em className="v5-modal-sub">点击一张牌进行选择</em>}
          <span className="v5-deck-tools">
            {shuffled && mode !== 'pick' && <button className="v5-btn ghost sm" onClick={() => setShuffleTick((x) => x + 1)}>重新洗牌</button>}
            <button className="v5-log-close" onClick={onClose}>×</button>
          </span>
        </div>
        <div className="v5-deck-grid">
          {list.map((c) => (
            <div key={c.uid} className={`v5-deck-item ${mode === 'pick' ? 'pickable' : ''}`} onClick={() => { if (mode === 'pick' && onPick) onPick(c); }}>
              <V5Card card={c._card} size="pick" playable={mode !== 'pick' || !c.upgraded} dim={mode === 'pick' && c.upgraded} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 地图节点图标（全部重绘的 SVG，坐标以 0,0 为中心，半径约 30） */
function NodeIcon({ type }) {
  switch (type) {
    case 'monster': return (
      <g className="v5-map-ic">
        <path d="M-17 14 L13 -15 L18 -11 L-11 18 Z" fill="currentColor" />
        <path d="M-14 -12 L-3 -16 L2 -6 L-8 -3 Z" fill="currentColor" opacity=".8" />
        <path d="M-17 12 L-21 20 L-12 17 Z" fill="currentColor" />
        <path d="M14 -17 L20 -20 L18 -13 Z" fill="currentColor" opacity=".85" />
        <path d="M4 16 L16 8" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".65" />
      </g>);
    case 'elite': return (
      <g className="v5-map-ic">
        <path d="M-22 -6 C-24 -18 -17 -20 -12 -24 C-12 -14 -8 -12 0 -11 C8 -12 12 -14 12 -24 C17 -20 24 -18 22 -6 C25 -2 24 6 20 12 C16 20 -16 20 -20 12 C-24 6 -25 -2 -22 -6 Z" fill="currentColor" />
        <path d="M-12 0 L-2 5 L-12 9 Z M12 0 L2 5 L12 9 Z" fill="#2a1410" />
        <path d="M-6 13 H6 L3 19 H-3 Z" fill="#2a1410" />
        <path d="M-15 -3 L-7 0 M15 -3 L7 0" stroke="#2a1410" strokeWidth="2.6" strokeLinecap="round" />
      </g>);
    case 'event': return (
      <g className="v5-map-ic">
        <path d="M-10 -10 H10 V14 L5 11 L0 15 L-5 11 L-10 14 Z" fill="currentColor" opacity=".9" />
        <text x="0" y="8" textAnchor="middle" fontSize="22" fontFamily="Georgia, serif" fontWeight="900" fill="#2a1410">?</text>
        <path d="M-16 -16 L-10 -20 M16 -16 L10 -20" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      </g>);
    case 'shop': return (
      <g className="v5-map-ic">
        <path d="M-13 -3 H13 L10 15 C9 19 6 20 4 20 H-4 C-6 20 -9 19 -10 15 Z" fill="currentColor" opacity=".95" />
        <path d="M-7 -3 C-7 -13 7 -13 7 -3" fill="none" stroke="currentColor" strokeWidth="3.2" />
        <circle cx="0" cy="8" r="4.2" fill="#2a1410" />
        <path d="M-4 8 H4 M0 4 V12" stroke="currentColor" strokeWidth="1.6" />
      </g>);
    case 'rest': return (
      <g className="v5-map-ic">
        <path d="M0 -20 C5 -10 11 -7 11 2 A11 11 0 0 1 -11 2 C-11 -4 -8 -8 -5 -12 C-4 -8 -2 -6 0 -7 C-3 -12 -2 -16 0 -20 Z" fill="currentColor" />
        <path d="M0 -3 C3 1 5 3 5 7 A5 5 0 0 1 -5 7 C-5 3 -3 1 0 -3 Z" fill="#fff1c2" />
        <path d="M-16 16 L-10 10 L-4 16 L2 10 L8 16 L14 10 L18 15" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" opacity=".8" />
      </g>);
    case 'treasure': return (
      <g className="v5-map-ic">
        <rect x="-16" y="-4" width="32" height="19" rx="3" fill="currentColor" />
        <path d="M-16 -4 C-16 -16 16 -16 16 -4 Z" fill="currentColor" opacity=".82" />
        <rect x="-16" y="0" width="32" height="3" fill="#2a1410" opacity=".75" />
        <rect x="-5" y="-2" width="10" height="10" rx="2" fill="#2a1410" />
        <circle cx="0" cy="3" r="2" fill="currentColor" />
        <path d="M-19 -17 l3 5 M19 -17 l-3 5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      </g>);
    case 'shrine': return (
      <g className="v5-map-ic">
        <path d="M-20 -12 C-8 -17 8 -17 20 -12 L18 -7 C6 -10 -6 -10 -18 -7 Z" fill="currentColor" />
        <rect x="-14" y="-4" width="28" height="4.4" rx="1.2" fill="currentColor" />
        <rect x="-11" y="0" width="5" height="18" fill="currentColor" />
        <rect x="6" y="0" width="5" height="18" fill="currentColor" />
        <rect x="-2" y="0" width="4" height="9" fill="currentColor" opacity=".7" />
        <circle cx="0" cy="-17" r="3.4" fill="currentColor" opacity=".8" />
      </g>);
    case 'forge': return (
      <g className="v5-map-ic">
        <path d="M-20 8 H20 L14 16 H-14 Z" fill="currentColor" />
        <rect x="-7" y="16" width="14" height="5" rx="1.5" fill="currentColor" opacity=".8" />
        <path d="M-14 -4 L10 -15 L14 -8 L-10 4 Z" fill="currentColor" />
        <rect x="-12" y="-8" width="8" height="14" rx="2" fill="currentColor" transform="rotate(18 -8 -1)" />
        <path d="M10 -18 l5 -3 M14 -11 l5 -1" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      </g>);
    case 'gamble': return (
      <g className="v5-map-ic">
        <rect x="-15" y="-15" width="25" height="25" rx="5" fill="currentColor" transform="rotate(-8)" />
        <rect x="-5" y="-5" width="22" height="22" rx="5" fill="currentColor" opacity=".72" transform="rotate(12)" />
        <circle cx="-7" cy="-7" r="2.4" fill="#2a1410" /><circle cx="0" cy="0" r="2.4" fill="#2a1410" /><circle cx="7" cy="7" r="2.4" fill="#2a1410" />
        <circle cx="-7" cy="7" r="2.4" fill="#2a1410" /><circle cx="7" cy="-7" r="2.4" fill="#2a1410" />
      </g>);
    case 'boss': return (
      <g className="v5-map-ic">
        <path d="M-22 -14 L-13 -2 L-30 0 Z M22 -14 L13 -2 L30 0 Z" fill="currentColor" />
        <path d="M-15 -8 C-8 -16 8 -16 15 -8 L19 -2 L13 2 L18 18 L6 12 L0 22 L-6 12 L-18 18 L-13 2 L-19 -2 Z" fill="currentColor" />
        <path d="M-10 1 L-2 5 L-10 8 Z M10 1 L2 5 L10 8 Z" fill="#2a1410" />
        <path d="M-4 13 H4 L0 17 Z" fill="#2a1410" />
      </g>);
    default: return null;
  }
}

const NODE_R = 27;
const VIEW_W = 720;
const ROW_H = 112;
const PAD_TOP = 86;
const VIEW_H = PAD_TOP + 15 * ROW_H + 110;

export default function V5Map({ run, onPick, onDeck, onAbandon, onMenu }) {
  const map = getMap(run);
  const avail = availableNodes(run);
  const availSet = useMemo(() => new Set(avail), [avail.join(',')]);
  const pathSet = useMemo(() => new Set(run.path || []), [run.path?.length, run.act]);
  const scrollRef = useRef(null);

  const pos = useMemo(() => {
    const p = {};
    for (const n of map.nodes) {
      const jx = ((n.id * 37) % 21) - 10;
      const jy = ((n.id * 53) % 17) - 8;
      const x = 90 + n.col * 90 + (n.type === 'boss' ? 0 : jx);
      const y = PAD_TOP + (15 - n.row) * ROW_H + (n.type === 'boss' ? -8 : jy);
      p[n.id] = { x, y };
    }
    return p;
  }, [map]);

  const walkedEdges = useMemo(() => {
    const s = new Set();
    const path = run.path || [];
    for (let i = 0; i + 1 < path.length; i++) s.add(`${path[i]}>${path[i + 1]}`);
    return s;
  }, [run.path?.length, run.act]);

  useEffect(() => {
    const el = scrollRef.current; if (!el) return;
    const cur = run.current != null ? map.nodes[run.current] : null;
    const row = cur ? cur.row : 0;
    const y = PAD_TOP + (15 - row) * ROW_H;
    const scale = el.scrollWidth / VIEW_W;
    el.scrollTop = Math.max(0, y * scale - el.clientHeight * 0.62);
  }, [run.act]);

  const curNode = run.current != null ? map.nodes[run.current] : null;
  const nextNode = curNode && curNode.next?.length ? map.nodes[curNode.next[0]] : null;

  return (
    <div className="v5-screen v5-map-screen">
      <V5RunBar run={run} onDeck={onDeck} onAbandon={onAbandon} right={<button className="v5-btn ghost sm" onClick={onMenu}>主菜单</button>} />
      <div className="v5-map-wrap">
        <div className="v5-map-scroll" ref={scrollRef}>
          <div className="v5-map-canvas" style={{ aspectRatio: `${VIEW_W} / ${VIEW_H}` }}>
            <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="v5-map-svg" preserveAspectRatio="xMidYMid meet">
              <defs>
                <radialGradient id="v5nodeBg" cx="40%" cy="30%" r="80%">
                  <stop offset="0%" stopColor="#fff3d0" /><stop offset="55%" stopColor="#e2bf82" /><stop offset="100%" stopColor="#9a6c34" />
                </radialGradient>
                <radialGradient id="v5nodeBgAvail" cx="40%" cy="30%" r="80%">
                  <stop offset="0%" stopColor="#fffbe6" /><stop offset="45%" stopColor="#ffd873" /><stop offset="100%" stopColor="#c97a1e" />
                </radialGradient>
                <radialGradient id="v5nodeBgBoss" cx="40%" cy="30%" r="80%">
                  <stop offset="0%" stopColor="#ffd2c2" /><stop offset="45%" stopColor="#e0503f" /><stop offset="100%" stopColor="#5a0f16" />
                </radialGradient>
                <filter id="v5glow" x="-60%" y="-60%" width="220%" height="220%">
                  <feGaussianBlur stdDeviation="7" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
                </filter>
              </defs>

              {map.nodes.flatMap((n) => n.next.map((t) => {
                const a = pos[n.id], b = pos[t];
                const walked = walkedEdges.has(`${n.id}>${t}`);
                const fromCur = run.current === n.id;
                const isNext = fromCur && availSet.has(t);
                const mx = (a.x + b.x) / 2 + ((n.id * 13 + t * 7) % 15) - 7;
                const my = (a.y + b.y) / 2;
                const d = `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`;
                return <path key={`${n.id}>${t}`} d={d} fill="none" className={`v5-map-edge ${walked ? 'walked' : ''} ${isNext ? 'next' : ''} ${fromCur && !isNext ? 'faded' : ''}`} strokeLinecap="round" />;
              }))}

              {map.nodes.map((n) => {
                const { x, y } = pos[n.id];
                const isAvail = availSet.has(n.id);
                const isCur = run.current === n.id;
                const cls = n.type;
                const def = NODE_TYPES[cls] || { name: cls, color: '#c9b28a' };
                const tipNode = (
                  <div className="v5-tipsmall v5-maptip">
                    <b style={{ color: def.color }}>{def.name}{n.type === 'monster' || n.type === 'elite' || n.type === 'boss' ? ` · 第 ${n.row + 1} 层` : ''}</b>
                    <p>{NODE_TIPS[cls] || ''}</p>
                    {isAvail && <p className="dim">可前往：点击或轻触该节点</p>}
                  </div>
                );
                return (
                  <g key={n.id} transform={`translate(${x}, ${y})`}
                    className={`v5-map-node t-${cls} ${isAvail ? 'avail' : ''} ${isCur ? 'cur' : ''} ${pathSet.has(n.id) ? 'visited' : ''}`}
                    onClick={() => { if (isAvail) onPick(n.id); }}
                    {...tip(tipNode, { w: 250 })}>
                    {(isAvail || isCur) && <circle className="v5-map-halo" r={NODE_R + 13} fill={cls === 'boss' ? '#ff6a4a' : '#ffd873'} opacity=".55" filter="url(#v5glow)" />}
                    <circle r={NODE_R + (cls === 'boss' ? 9 : 0)} fill={cls === 'boss' ? 'url(#v5nodeBgBoss)' : isAvail ? 'url(#v5nodeBgAvail)' : 'url(#v5nodeBg)'}
                      stroke={isAvail ? '#fff3c4' : cls === 'boss' ? '#ffd27a' : '#4a2d12'} strokeWidth={isAvail ? 3.4 : 2.6} className="v5-map-disc" />
                    <circle r={(NODE_R + (cls === 'boss' ? 9 : 0)) - 5} fill="none" stroke="rgba(60,30,8,.42)" strokeWidth="1.3" strokeDasharray="3 3" />
                    <g transform={cls === 'boss' ? 'scale(1.12)' : 'scale(.92)'} className={`v5-map-icon-wrap t-${cls}`} style={{ color: cls === 'boss' ? '#fff1c2' : '#3a200c' }}>
                      <NodeIcon type={cls} />
                    </g>
                    {pathSet.has(n.id) && !isCur && (
                      <g transform="translate(19,-19)"><circle r="9" fill="#3f8f4a" stroke="#fff1c2" strokeWidth="2" /><path d="M-4 0 l3 3 l5 -6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" /></g>
                    )}
                    {isCur && <g transform="translate(0,-1)"><circle r={NODE_R + 14} fill="none" stroke="#fff1c2" strokeWidth="2.4" strokeDasharray="6 5" className="v5-map-curring" /></g>}
                  </g>
                );
              })}
            </svg>

            {curNode && (
              <div className="v5-map-hero-pin" style={{ left: `${(pos[curNode.id].x / VIEW_W) * 100}%`, top: `${(pos[curNode.id].y / VIEW_H) * 100}%` }}>
                <img src={(CLS_META[run.heroId] || CLS_META.blade).hero} alt="" draggable={false} />
              </div>
            )}
          </div>
        </div>

        <div className="v5-map-aside">
          <div className="v5-map-plaque">
            <h2>{ACT_NAMES[run.act]}</h2>
            <p>{ACT_BLURB[run.act]}</p>
            <div className="v5-map-legend">
              <span><i className="lg monster" />战斗</span>
              <span><i className="lg elite" />精英</span>
              <span><i className="lg event" />未知</span>
              <span><i className="lg shop" />商店</span>
              <span><i className="lg rest" />营火</span>
              <span><i className="lg treasure" />宝箱</span>
              <span><i className="lg shrine" />神龛</span>
              <span><i className="lg forge" />锻造坊</span>
              <span><i className="lg gamble" />赌坊</span>
              <span><i className="lg boss" />首领</span>
            </div>
            <p className="v5-map-tip">{run.current == null ? '选择最底层闪光的节点出发。' : '点击与当前位置相连、正在发光的下一个节点前进。'}</p>
            <div className="v5-map-progress">已踏足 {run.path.length} 个节点 · 第 {Math.max(1, Math.floor(run.floor))} / 16 层{nextNode ? '' : ''}</div>
          </div>
        </div>
      </div>
    </div>
  );
}