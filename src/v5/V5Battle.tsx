// @ts-nocheck
// KAMIDAI v5.1 · 炉石式对局界面：拖拽出牌/攻击 · 全局悬浮与长按提示 · 乱序牌组 · 多棋盘视差动效（纯 DOM/CSS/SVG）
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyAction, attackersFor, attackTargets, targetsFor, MAX_MANA, cardCost } from './engine.js';
import { chooseAction } from './ai.js';
import { estimateWinrate, recommendMove, expertChooseAction } from './expert.js';
import { EXPERT_META } from './expert-weights.js';
import { HEROES, V5_CARDS } from './cards.js';
import { POTIONS, usePotion } from './run.js';
import { V5Card, V5CardBack, Crest, CardDetail, RichText } from './ui/V5Card.tsx';
import { CLS_META, KW_DESC, TYPE_NAME, clsOf, kwListOf, BOARDS, STATUS_META, faceUrlOf, faceUrlHdOf, artOf } from './ui/meta.js';
import { tip, hideTip } from './ui/Tips.tsx';

const refKeyOf = (r) => (!r ? '' : r.type === 'hero' ? `hero:${r.side}` : `minion:${r.side}:${r.uid}`);
const parseRef = (key) => {
  if (!key) return null;
  const a = key.split(':');
  if (a[0] === 'hero') return { type: 'hero', side: a[1] };
  if (a[0] === 'minion') return { type: 'minion', side: a[1], uid: Number(a[2]) };
  return null;
};
const heroArt = (heroId) => `./v5/hero_${heroId || 'blade'}.jpg`;
const hashOf = (s) => { let h = 2166136261; s = String(s || 'x'); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
function seededShuffle(arr, seed) {
  const a = arr.slice(); let s = (seed >>> 0) || 1;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/* ================================================================ v6.4 对战区组件（炉石式） */

/** 对局偏好（出牌速度）：localStorage 持久化 */
export function loadBattlePrefs() {
  try {
    const o = JSON.parse(localStorage.getItem('kamidai_v64_prefs') || '{}');
    const f = Number(o.foeSpeed); const a = Number(o.autoSpeed);
    return { foeSpeed: f > 0 ? f : 1, autoSpeed: a > 0 ? a : 1 };
  } catch (e) { return { foeSpeed: 1, autoSpeed: 1 }; }
}
function saveBattlePrefs(pf) { try { localStorage.setItem('kamidai_v64_prefs', JSON.stringify(pf)); } catch (e) { /* ignore */ } }

/** 视口 → 设计画布（宽屏 1280×800 / 竖屏 430×900）+ 等比缩放系数 */
function calcViewport() {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const tall = vw < 760 || vw / Math.max(1, vh) < 0.82;
  const dw = tall ? 430 : 1280;
  const dh = tall ? 900 : 800;
  const k = Math.min(vw / dw, vh / dh);
  return { vw, vh, tall, dw, dh, k };
}

const SPEED_OPTS = [[0.5, '0.5×'], [1, '1×'], [2, '2×'], [3, '3×'], [6, '极速']];

/** 手牌/展示用真实卡面：HD(512) → SD(128) → 失败回退 CSS 卡 */
function FaceImg({ card, className = 'hb-face', onFail }) {
  const [stage, setStage] = useState(0);
  const hd = faceUrlHdOf(card);
  const sd = faceUrlOf(card);
  if (!card) return null;
  const url = stage === 0 ? (hd || sd) : sd;
  if (!url) { onFail && onFail(); return null; }
  return (
    <img
      className={className}
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onError={() => {
        if (stage === 0 && sd && sd !== url) { setStage(1); return; }
        if (onFail) onFail(); else if (typeof document !== 'undefined') { /* 隐藏破图 */ }
      }}
    />
  );
}

/** 卡牌视觉：有炉石真实卡面就显示卡面（高清优先），本作原创卡回退到绘制卡面（等比缩放） */
function CardVisual({ card }) {
  const ref = useRef(null);
  const [k, setK] = useState(1);
  const [fail, setFail] = useState(false);
  const hasFace = !!(card && faceUrlOf(card));
  useEffect(() => {
    if (!hasFace || fail) return;
    const el = ref.current; if (!el) return;
    const fit = () => { const w = el.clientWidth || 68; const h = el.clientHeight || 95; setK(Math.min(w / 112, h / 157)); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasFace, fail]);
  if (!card) return null;
  if (hasFace && !fail) return <FaceImg card={card} onFail={() => setFail(true)} />;
  return (
    <div className="hb-scaled" ref={ref}>
      <div className="hb-scaled-in" style={{ transform: `scale(${k.toFixed(3)})` }}>
        <V5Card card={card} size="hand" noTip />
      </div>
    </div>
  );
}

/** 随从 / 武器槽位用的立绘裁切图：HD → SD → 本作职业立绘 */
function UnitArt({ hd, sd, fallback }) {
  const [stage, setStage] = useState(0);
  const url = stage === 0 ? (hd || sd) : (stage === 1 && sd && sd !== hd ? sd : null);
  if (!url || stage >= 2) return <img className="fallback-img" src={fallback} alt="" draggable={false} />;
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onError={() => setStage((s) => (s === 0 && sd && sd !== (hd || sd) ? 1 : 2))}
    />
  );
}

/** 状态图标行（力量/敏捷/虚弱/易伤/脆弱/中毒/再生/荆棘/仪式/多层护甲） */
function StatusRow({ p, side }) {
  const entries = Object.entries(p.status || {}).filter(([, v]) => v > 0);
  if (!entries.length) return null;
  return (
    <div className={`hb-hstatus ${side || ''}`}>
      {entries.map(([k, v]) => {
        const m = STATUS_META[k]; if (!m) return null;
        return (
          <span key={k} className={`hb-hst st-${k}`} style={{ '--stc': m.color }}
            {...tip(<div className="v5-tipsmall"><b style={{ color: m.color }}>{m.icon} {m.name} ×{v}</b><p>{m.desc}</p></div>, { w: 240 })}>
            <b>{m.icon}</b><i>{v}</i>
          </span>
        );
      })}
    </div>
  );
}

/** 英雄技能 / 被动 提示节点 */
function heroTipNode(heroId, p, side) {
  const hero = HEROES[heroId];
  const meta = CLS_META[heroId] || CLS_META.blade;
  if (!hero) return null;
  const pw = p.heroPower || hero.power;
  return (
    <div className="v5-tiphero" style={{ '--cls': meta.color }}>
      <div className="v5-tiphero-head"><b>{hero.name}</b><span>{hero.title || meta.archetype}</span></div>
      {hero.story && <p className="v5-tiphero-story">{hero.story}</p>}
      <div className="v5-tiphero-power">
        <span className="v5-tiphero-cost">{pw.cost}</span>
        <div><b>英雄技能 · {pw.name}</b><p><RichText text={pw.text} /></p></div>
      </div>
      {hero.passive && (
        <div className="v5-tiphero-passive">
          <b>职业被动 · {hero.passive.label}</b>
          <p><RichText text={hero.passive.text} /></p>
        </div>
      )}
      <div className="v5-tiphero-stats">
        <span>生命 <b>{p.hp}/{p.maxHp}</b></span><span>护甲 <b>{p.armor}</b></span><span>手牌 <b>{p.hand.length}</b></span><span>牌库 <b>{p.deck.length}</b></span>
      </div>
    </div>
  );
}

/** 英雄头像框（头像 + 生命宝石 + 护甲 + 英雄攻击力） */
function HeroPortrait({ p, side, heroId, isTarget, isHit, canAtk, onClick, onPointerDown, dragging }) {
  const tipProps = tip(heroTipNode(heroId, p, side), { w: 300 });
  return (
    <div
      className={`hb-hero ${side === 'enemy' ? 'foe' : 'me'} ${canAtk ? 'can-atk' : ''} ${isTarget ? 'is-target' : ''} ${isHit ? 'is-hit' : ''} ${dragging ? 'is-dragging' : ''}`}
      data-ref={`hero:${side}`}
      {...tipProps}
      onPointerDown={(e) => { tipProps.onPointerDown?.(e); onPointerDown && onPointerDown(e); }}
      onClick={(e) => { e.stopPropagation(); onClick && onClick({ type: 'hero', side }); }}
    >
      <div className="hb-hero-frame"><img src={heroArt(heroId)} alt={p.heroName} draggable={false} /></div>
      <div className="hb-hero-hp"><b>{p.hp}</b></div>
      {p.armor > 0 && <div className="hb-hero-armor">{p.armor}</div>}
      {p.heroAtk > 0 && <div className="hb-hero-atkbadge">{p.heroAtk}</div>}
    </div>
  );
}

/** 英雄技能圆钮 */
function HeroPowerBtn({ p, side, heroId, isTarget, usable, dragging, onClick, onPointerDown }) {
  const power = p.heroPower;
  const hero = HEROES[heroId];
  const tipProps = tip((
    <div className="v5-tipsmall">
      <b>英雄技能 · {power.name}（{power.cost} 费）</b>
      <p><RichText text={power.text} /></p>
      {hero?.passive && <p className="dim">职业被动「{hero.passive.label}」：<RichText text={hero.passive.text} /></p>}
      <p className="dim">{side === 'player' ? (p.heroPowerUsed ? '本回合已使用' : usable ? '点击使用（可拖拽到目标）' : '法力水晶不足') : '对手每回合可支付费用使用一次'}</p>
    </div>
  ), { w: 300 });
  return (
    <button
      type="button"
      className={`hb-power ${side === 'enemy' ? 'foe' : 'me'} ${usable ? 'usable' : ''} ${isTarget ? 'is-target' : ''} ${dragging ? 'is-dragging' : ''}`}
      data-ref={`power:${side}`}
      {...tipProps}
      onPointerDown={(e) => { tipProps.onPointerDown?.(e); onPointerDown && onPointerDown(e); }}
      onClick={(e) => { e.stopPropagation(); onClick && onClick(); }}
    >
      <span className="hb-power-ring" aria-hidden="true" />
      <Crest cls={heroId} type="minion" />
      <span className="hb-power-cost">{power.cost}</span>
    </button>
  );
}

function cardOfUnit(u) {
  return {
    cardId: u.cardId, upgraded: u.upgraded, name: u.name, cost: u.cost || 0, type: 'minion', atk: u.atk, hp: u.hp,
    kw: kwListOf(u), text: u.text || '', cls: u.cls, rarity: u.rarity, token: u.token, spellPower: u.spellPower || 0,
  };
}

/** 战场随从（炉石椭圆框：卡面立绘裁切 + 攻/血宝石 + 关键词/状态徽章） */
function MinionUnit({ u, side, selected, targetable, canAtk, isHit, onClick, onPointerDown, dragover }) {
  const kws = kwListOf(u);
  const cls = clsOf({ cls: u.cls, token: u.token });
  const fullHp = u.maxHp ?? u.hp;
  const hd = faceUrlHdOf(u);
  const sd = faceUrlOf(u);
  const pseudo = { ...cardOfUnit(u), status: u.status };
  const tipProps = tip(<CardDetail card={pseudo} />, { w: 320 });
  const statusEntries = !u.status ? [] : Object.entries(u.status).filter(([, v]) => v > 0).slice(0, 3);
  return (
    <div
      className={[
        'hb-unit', selected ? 'is-selected' : '', targetable ? 'is-target' : '', canAtk ? 'can-atk' : '', isHit ? 'is-hit' : '',
        dragover ? 'is-dragover' : '',
        u.justPlayed ? 'sleep' : '', u.frozen ? 'frozen' : '', kws.includes('stealth') ? 'stealthed' : '',
        kws.includes('divineShield') ? 'has-shield' : '', kws.includes('poisonous') ? 'has-poison' : '',
        kws.includes('taunt') ? 'has-taunt' : '', kws.includes('lifesteal') ? 'has-lifesteal' : '', kws.includes('reborn') ? 'has-reborn' : '',
      ].filter(Boolean).join(' ')}
      data-ref={`minion:${side}:${u.uid}`}
      {...tipProps}
      onPointerDown={(e) => { tipProps.onPointerDown?.(e); onPointerDown && onPointerDown(e, u); }}
      onClick={(e) => { e.stopPropagation(); onClick && onClick(u); }}
    >
      <div className="hb-unit-frame">
        <div className="hb-unit-art">
          <UnitArt hd={hd} sd={sd} fallback={artOf(cls, 'minion')} />
        </div>
        <div className="hb-unit-veil" />
        <div className="hb-unit-ice" />
        <div className="hb-unit-veil-stealth" />
      </div>
      <div className="hb-unit-halo" />
      <svg className="hb-unit-taunt-svg" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 1.4 L21 4.8 V11.8 C21 17 17 20.7 12 22.6 C7 20.7 3 17 3 11.8 V4.8 Z" fill="currentColor" stroke="#2c2418" strokeWidth="1.6" />
        <path d="M12 5.5 V19 M7.5 10.5 H16.5" stroke="#6a5c42" strokeWidth="1.7" opacity=".65" />
      </svg>
      <div className="hb-unit-kws">
        {kws.filter((k) => k !== 'taunt').slice(0, 3).map((k) => (
          <i key={k} className={`hb-unit-kw k-${k}`} {...tip(<div className="v5-tipsmall"><b>{KW_DESC[k]?.split('：')[0]}</b><p>{KW_DESC[k]?.split('：').slice(1).join('：')}</p></div>, { w: 230 })}>{KW_DESC[k]?.slice(0, 2) || k}</i>
        ))}
      </div>
      {statusEntries.length > 0 && (
        <div className="hb-unit-status">
          {statusEntries.map(([k, v]) => (
            <span key={k} className="hb-unit-st" style={{ '--stc': STATUS_META[k]?.color }} {...tip(<div className="v5-tipsmall"><b>{STATUS_META[k]?.name} ×{v}</b><p>{STATUS_META[k]?.desc}</p></div>, { w: 230 })}>{STATUS_META[k]?.icon}{v}</span>
          ))}
        </div>
      )}
      <b className={`hb-unit-atk ${u.atk > (u._origin?.atk ?? u.atk) ? 'buffed' : ''}`}>{u.atk}</b>
      <b className={`hb-unit-hp ${u.hp < fullHp ? 'hurt' : ''}`}>{u.hp}</b>
    </div>
  );
}

/** 武器 / 地标槽（有真实卡面显示卡面，否则显示职业纹章） */
function SlotCard({ kind, item, extraClass = '', attrs = {}, k = 1 }) {
  const it = item || null;
  const cls = (it && (it.cls || it.heroId)) || 'neutral';
  const isLoc = kind === 'location';
  const hd = it && it.cardId ? faceUrlHdOf(it) : null;
  const sd = it && it.cardId ? faceUrlOf(it) : null;
  const atk = it ? it.atk : null; const dur = it ? (it.dur ?? it.location?.dur ?? it.hp) : null;
  return (
    <div className={`hb-slot ${extraClass} ${it ? 'has' : 'empty'}`} style={{ '--k': k }} {...attrs}>
      {it && (hd || sd) ? <UnitArt hd={hd} sd={sd} fallback={artOf(cls, isLoc ? 'spell' : 'weapon')} /> : null}
      {it && !(hd || sd) ? <Crest cls={cls} type={isLoc ? 'spell' : 'weapon'} /> : null}
      {!it ? <Crest cls="neutral" type={isLoc ? 'spell' : 'weapon'} /> : null}
      {it && <span className="hb-slot-veil" />}
      {it && <span className="hb-slot-tag">{it.name}</span>}
      {it && !isLoc && atk != null && <span className="hb-slot-atk">{atk}</span>}
      {it && dur != null && <span className="hb-slot-dur">{isLoc ? `耐久 ${dur}` : dur}</span>}
    </div>
  );
}

export default function V5Battle({ run, state, onFinish, onQuit = null }) {
  const [rev, setRev] = useState(0);
  const bump = useCallback(() => setRev((x) => x + 1), []);
  // —— v6.4 设计画布缩放（宽屏 1280×800 / 竖屏 430×900 等比适配任意视口）+ 出牌速度偏好 ——
  const [vp, setVp] = useState(calcViewport);
  const vpRef = useRef(vp); vpRef.current = vp;
  useEffect(() => {
    const onR = () => setVp(calcViewport());
    window.addEventListener('resize', onR);
    window.addEventListener('orientationchange', onR);
    const vv = window.visualViewport;
    if (vv) vv.addEventListener('resize', onR);
    return () => { window.removeEventListener('resize', onR); window.removeEventListener('orientationchange', onR); if (vv) vv.removeEventListener('resize', onR); };
  }, []);
  const [prefs, setPrefs] = useState(loadBattlePrefs);
  const prefsRef = useRef(prefs); prefsRef.current = prefs;
  const [gearOpen, setGearOpen] = useState(false);
  const setPref = (k, v) => setPrefs((cur) => { const nx = { ...cur, [k]: v }; saveBattlePrefs(nx); return nx; });
  const dragOriginRef = useRef(null);
  // —— v6 专家 AI：实时胜率 / 推荐打法 / AI 代打 ——
  const [aiWin, setAiWin] = useState(null);        // {winrate, samples}
  const [aiHint, setAiHint] = useState('');         // 推荐动作中文描述
  const [autoPlay, setAutoPlay] = useState(false);
  const [aiToast, setAiToast] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [reveal, setReveal] = useState(null);      // 出牌展示 {card, side, id}
  const [discover, setDiscover] = useState(null);  // 发现结果展示 {options, picked, side, id}
  const [burst, setBurst] = useState(null);        // 法术爆发 {text, side, id}
  const [sel, setSel] = useState(null);
  const [log, setLog] = useState([]);
  const [logOpen, setLogOpen] = useState(false);
  const [floats, setFloats] = useState([]);
  const [hits, setHits] = useState([]);
  const [slash, setSlash] = useState(null);
  const [showDeck, setShowDeck] = useState(false);
  const [shuffleSeed, setShuffleSeed] = useState(1);
  const [hint, setHint] = useState('');
  const [drag, setDrag] = useState(null);
  const [choice, setChoice] = useState(null); // 抉择/泰坦选项弹窗 { index, target?, pos? }
  const dragRef = useRef(null);
  const suppressClick = useRef(false);
  const arenaRef = useRef(null);
  const busyRef = useRef(false);
  const timersRef = useRef([]);
  const finishedRef = useRef(false);
  const floatId = useRef(1);

  const p = state.players.player, e = state.players.enemy;
  const myTurn = state.active === 'player' && !state.winner && !busyRef.current;
  const bossName = state.runRef?.enemyName || e.heroName;
  const board = BOARDS[Math.abs((state.boardTheme ?? 0)) % BOARDS.length];
  const potions = run?.potions || [];
  const boardUrl = board.img ? new URL(board.img.replace('./', './'), document.baseURI).href : '';

  const pushLog = useCallback((lines) => {
    if (!lines || !lines.length) return;
    setLog((prev) => [...prev.slice(-80), ...lines]);
  }, []);

  const addTimer = (fn, ms) => { const t = setTimeout(fn, ms); timersRef.current.push(t); return t; };
  useEffect(() => () => { timersRef.current.forEach(clearTimeout); window.__v5DragCleanup?.(); }, []);
  useEffect(() => {
    const onKey = (ev) => { if (ev.key === 'Escape') { setSel(null); cancelDrag(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const centerOf = (ref) => {
    const el = document.querySelector(`[data-ref="${ref}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const ar = arenaRef.current?.getBoundingClientRect?.();
    const kk = vpRef.current?.k || 1;
    if (!ar) return { x: r.left + r.width / 2, y: r.top + r.height / 2, r };
    // 画布坐标（飘字/斩击层位于缩放画布内）
    return { x: (r.left + r.width / 2 - ar.left) / kk, y: (r.top + r.height / 2 - ar.top) / kk, r };
  };

  /** 处理引擎事件 → 飘字 / 受击 / 斩线 / 战报 */
  const processEvents = useCallback((evs, actorSide) => {
    const lines = [];
    const newFloats = [];
    const hitKeys = new Set();
    let pendingReveal = null, pendingBurst = null, pendingDiscover = null;
    const actorName = (side) => (side === 'player' ? '你' : bossName);
    for (const ev of evs) {
      switch (ev.type) {
        case 'turn': lines.push(`—— 第 ${Math.ceil(ev.turn / 2)} 回合 · ${ev.side === 'player' ? '你的回合' : '对手回合'} ——`); break;
        case 'draw': if (ev.side === 'player') lines.push(`你抽到了「${ev.name}」`); else lines.push(`${bossName} 抽了一张牌`); break;
        case 'burn': lines.push(`${actorName(ev.side)} 手牌已满，「${ev.name}」被爆掉了！`); break;
        case 'fatigue': {
          const key = `hero:${ev.side}`; const c = centerOf(key);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 30, text: `疲劳 -${ev.amount}`, kind: 'dmg' });
          hitKeys.add(key);
          lines.push(`${actorName(ev.side)} 牌库已空，受到 ${ev.amount} 点疲劳伤害`);
          break;
        }
        case 'play': {
          lines.push(`${actorName(ev.side)} 打出「${ev.name || ''}」${ev.combo ? '（连击！）' : ''}`);
          const pc = V5_CARDS[ev.cardId];
          if (ev.side === 'enemy' && pc) pendingReveal = { card: { ...pc, upgraded: !!ev.upgraded }, side: 'enemy', kind: pc.type === 'spell' ? 'spell' : 'card', name: ev.name || pc.name };
          if (pc?.type === 'spell') pendingBurst = { text: ev.name || pc.name, side: ev.side };
          break;
        }
        case 'combo': lines.push(`✦ ${actorName(ev.side)} 触发连击「${ev.name}」`); break;
        case 'heroPower': lines.push(`${actorName(ev.side)} 使用英雄技能「${ev.name}」`); break;
        case 'attack': {
          lines.push(`${actorName(ev.side)} 发起攻击`);
          const a = centerOf(refKeyOf(ev.attacker)), b = centerOf(refKeyOf(ev.target));
          if (a && b) {
            const dx = b.x - a.x, dy = b.y - a.y; const len = Math.hypot(dx, dy), ang = Math.atan2(dy, dx) * 180 / Math.PI;
            setSlash({ id: floatId.current++, x: a.x, y: a.y, len, ang });
            addTimer(() => setSlash(null), 420);
          }
          break;
        }
        case 'damage': {
          const key = refKeyOf(ev.target); const c = centerOf(key);
          hitKeys.add(key);
          if (c) {
            if (ev.absorbed > 0) newFloats.push({ id: floatId.current++, x: c.x - 22, y: c.y - 40, text: `格挡 ${ev.absorbed}`, kind: 'armor' });
            if (ev.amount > 0) newFloats.push({ id: floatId.current++, x: c.x + 10, y: c.y - 22, text: `-${ev.amount}`, kind: 'dmg' });
          }
          break;
        }
        case 'heal': {
          const key = refKeyOf(ev.target); const c = centerOf(key);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 26, text: `+${ev.amount}`, kind: 'heal' });
          break;
        }
        case 'armor': {
          const key = refKeyOf(ev.target || { type: 'hero', side: ev.side || 'player' }); const c = centerOf(key);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 30, text: `+${ev.amount ?? ev.v ?? ''} 护甲`, kind: 'armor' });
          lines.push(`${actorName(ev.side || 'player')} 获得护甲`);
          break;
        }
        case 'shield': {
          const key = refKeyOf(ev.target); const c = centerOf(key);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 34, text: '圣盾', kind: 'shield' });
          break;
        }
        case 'buff': {
          const key = refKeyOf(ev.target); const c = centerOf(key);
          const txt = `${ev.atk ? (ev.atk > 0 ? '+' : '') + ev.atk : ''}${ev.hp ? (ev.hp > 0 ? '+' : '') + ev.hp : ''}`;
          if (c && txt) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 24, text: txt, kind: 'buff' });
          break;
        }
        case 'summon': {
          lines.push(`${actorName(ev.side)} 召唤了「${ev.name}」`);
          const c = centerOf(`minion:${ev.side}:${ev.uid}`);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 12, text: '', kind: 'summon' });
          break;
        }
        case 'death': {
          lines.push(`「${ev.name}」阵亡`);
          const c = ev.uid != null ? centerOf(`minion:${ev.side}:${ev.uid}`) : null;
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y, text: '', kind: 'death' });
          break;
        }
        case 'reborn': {
          const c = centerOf(`minion:${ev.side}:${ev.uid}`);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 30, text: '复生！', kind: 'shield' });
          lines.push(`「${ev.name}」触发复生，以 1 点生命重返战场`);
          break;
        }
        case 'freeze': { const c = centerOf(refKeyOf(ev.target)); if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 24, text: '冻结', kind: 'sheet' }); lines.push('一个随从被冻结'); break; }
        case 'destroy': { const c = centerOf(refKeyOf(ev.target)); if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 24, text: '消灭！', kind: 'dmg' }); lines.push('一个随从被消灭'); break; }
        case 'equip': lines.push(`${actorName(ev.side)} 装备了「${ev.name || '武器'}」`); break;
        case 'buffWeapon': lines.push(`${actorName(ev.side)} 的武器获得强化`); break;
        case 'weaponBreak': lines.push(`${actorName(ev.side)} 的武器破碎了`); break;
        case 'status': {
          const ref = ev.target || { type: 'hero', side: ev.side || 'player' };
          const c = centerOf(refKeyOf(ref)); const sm = STATUS_META[ev.status];
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 44, text: `+${ev.amount} ${sm?.name || ev.status}`, kind: 'status' });
          lines.push(`${actorName(ref.side || ev.side)} 获得 ${ev.amount} 层【${sm?.name || ev.status}】`);
          break;
        }
        case 'poison': {
          const c = centerOf(`hero:${ev.side}`);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 34, text: `中毒 -${ev.amount}`, kind: 'dmg' });
          hitKeys.add(`hero:${ev.side}`);
          lines.push(`${actorName(ev.side)} 毒发，受到 ${ev.amount} 点伤害`);
          break;
        }
        case 'overload': lines.push(`${actorName(ev.side)} 因过载锁住 ${ev.amount} 个法力水晶`); break;
        case 'lifesteal': break;
        case 'keyword': case 'addKw': break;
        case 'win': lines.push(ev.winner === 'player' ? '★ 你赢了！' : ev.winner === 'draw' ? '平局' : '你败北了……'); break;
        case 'quest': case 'questProgress': lines.push(`任务进度更新${ev.name ? '：' + ev.name : ''}${ev.progress != null ? `（${ev.progress}${ev.need != null ? '/' + ev.need : ''}）` : ''}`); break;
        case 'questDone': lines.push(`★ 完成任务「${ev.name || ''}」`); break;
        case 'secret': {
          lines.push(`奥秘被触发${ev.name ? '：' + ev.name : ''}`);
          const c = centerOf(`hero:${ev.side}`);
          if (c) newFloats.push({ id: floatId.current++, x: c.x, y: c.y - 26, text: '奥秘触发', kind: 'secret' });
          break;
        }
        case 'secretRevealed': lines.push('一个奥秘被揭示'); break;
        case 'discover': {
          if (ev.name) lines.push(`${actorName(ev.side)} 发现并选择了「${ev.name}」`);
          if (ev.options?.length) pendingDiscover = { side: ev.side, options: ev.options.slice(0, 3), picked: ev.cardId };
          break;
        }
        case 'transform': lines.push('一个随从变形了'); break;
        case 'bounce': lines.push('一张随从牌被移回手牌'); break;
        case 'takeControl': lines.push('控制权发生了转移！'); break;
        case 'silence': lines.push('一个随从被沉默'); break;
        case 'shuffle': lines.push('一张牌被洗入牌库'); break;
        case 'discard': lines.push(`${actorName(ev.side)} 弃掉了一张牌`); break;
        case 'mill': lines.push('牌库顶的牌被移除了'); break;
        case 'trade': lines.push(`${actorName(ev.side)} 交易了「${ev.name || '一张牌'}」`); break;
        case 'location': lines.push(`${actorName(ev.side)} 打出了地标「${ev.name || ''}」`); break;
        case 'locationUse': lines.push(`${actorName(ev.side)} 启动了地标「${ev.name || ''}」`); break;
        case 'locationBreak': lines.push('地标被摧毁'); break;
        case 'castSpell': lines.push(`${actorName(ev.side)} 施放了${ev.name ? '「' + ev.name + '」' : '一个法术'}`); if (ev.name) pendingBurst = { text: ev.name, side: ev.side }; break;
        case 'countered': lines.push('一个效果被反制！'); break;
        case 'heroCard': case 'heroPowerChanged': lines.push(`${actorName(ev.side)} 的英雄发生了变身`); break;
        default: break;
      }
    }
    if (lines.length) pushLog(lines);
    if (newFloats.length) {
      setFloats((prev) => [...prev, ...newFloats]);
      const ids = new Set(newFloats.map((f) => f.id));
      addTimer(() => setFloats((prev) => prev.filter((f) => !ids.has(f.id))), 1250);
    }
    if (hitKeys.size) {
      const arr = Array.from(hitKeys);
      setHits((prev) => [...prev, ...arr]);
      addTimer(() => setHits((prev) => prev.filter((k) => !arr.includes(k))), 380);
    }
    if (pendingReveal) {
      const r = { ...pendingReveal, id: floatId.current++ };
      setReveal(r);
      addTimer(() => setReveal((cur) => (cur && cur.id === r.id ? null : cur)), 1250);
    }
    if (pendingBurst) {
      const b = { ...pendingBurst, id: floatId.current++ };
      setBurst(b);
      addTimer(() => setBurst((cur) => (cur && cur.id === b.id ? null : cur)), 800);
    }
    if (pendingDiscover) {
      const d = { ...pendingDiscover, id: floatId.current++ };
      setDiscover(d);
      addTimer(() => setDiscover((cur) => (cur && cur.id === d.id ? null : cur)), 1500);
    }
  }, [state, bossName, pushLog]);

  const finishIfOver = useCallback(() => {
    if (!state.winner || finishedRef.current) return;
    finishedRef.current = true;
    addTimer(() => onFinish(state), 1500);
  }, [state, onFinish]);

  const execActions = useCallback((side, actionList) => {
    if (state.winner) return;
    const collected = [];
    for (const one of actionList) {
      if (state.winner) break;
      const ev = [];
      try { applyAction(state, side, one, ev); } catch (err) { console.warn('KAMIDAI action failed', one, err); }
      collected.push(...ev);
    }
    try { processEvents(collected, side); } catch (err) { console.warn('KAMIDAI event render failed', err); }
    bump();
    if (state.winner) finishIfOver();
  }, [state, processEvents, bump, finishIfOver]);

  const playerAct = useCallback((action) => {
    if (!myTurn) return;
    setSel(null);
    setHint('');
    execActions('player', Array.isArray(action) ? action : [action]);
    if (!state.winner && state.active === 'enemy') {
      busyRef.current = true;
      bump();
      runEnemyTurn();
    }
  }, [myTurn, execActions, state]);

  // 对手回合：单步驱动，任何异常都不会卡死（保证一定会走到结束回合）
  const runEnemyTurn = useCallback(() => {
    let queue = [];
    let guard = 0;
    const sp = Math.max(0.25, Number(prefsRef.current.foeSpeed) || 1);
    const thinkMs = sp >= 4 ? 70 : sp >= 2 ? 120 : 160;
    const endOfTurn = () => { busyRef.current = false; bump(); };
    const step = () => {
      if (state.winner) { busyRef.current = false; finishIfOver(); return; }
      if (state.active !== 'enemy') { endOfTurn(); return; }
      if (++guard > 90) { // 保险丝：绝不会无限循环
        try { execActions('enemy', [{ type: 'end' }]); } catch (err) { console.warn(err); }
        endOfTurn(); return;
      }
      try {
        if (!queue.length) {
          let a = null;
          if ((state as any).enemyAI === 'expert') {
            try { a = expertChooseAction(state, 'enemy', { rollouts: 2, candidates: 6, budgetMs: thinkMs, maxTurns: 24, maxSteps: 260 }); } catch (err) { a = null; }
          }
          if (!a) a = chooseAction(state, 'enemy', { level: 'normal', budget: 40, depth: 2, beam: 5, sequence: true });
          if (!a) a = { type: 'end' };
          queue = a.type === 'seq' ? a.actions.slice() : [a];
          if (!queue.length) queue = [{ type: 'end' }];
        }
        const one = queue.shift() || { type: 'end' };
        execActions('enemy', [one]);
      } catch (err) {
        console.warn('KAMIDAI enemy turn error', err);
      }
      if (state.winner) { addTimer(() => { busyRef.current = false; finishIfOver(); }, Math.round(700 / sp)); return; }
      addTimer(step, Math.round(640 / sp));
    };
    addTimer(step, Math.round(700 / sp));
  }, [state, execActions, finishIfOver, bump]);

  // ---------------------------------------------------------------- 合法目标 / 可攻击者
  const attackers = myTurn ? attackersFor(state, 'player') : [];
  const attackerKeys = new Set(attackers.map((r) => (r.type === 'hero' ? 'hero:player' : `minion:player:${r.uid}`)));

  let targetKeys = null, targetKindLabel = '';
  if (myTurn && sel) {
    targetKeys = new Set();
    if (sel.kind === 'hand') {
      const c = p.hand[sel.index];
      if (c && c.target) { for (const t of targetsFor(state, 'player', c.target)) targetKeys.add(refKeyOf(t)); targetKindLabel = '选择「' + c.name + '」的目标'; }
    } else if (sel.kind === 'power') {
      const hpw = p.heroPower;
      if (hpw.target) { for (const t of targetsFor(state, 'player', hpw.target)) targetKeys.add(refKeyOf(t)); targetKindLabel = '选择英雄技能的目标'; }
    } else if (sel.kind === 'potion') {
      const potId = potions[sel.index]; const pot = POTIONS[potId];
      if (pot?.target) { for (const t of targetsFor(state, 'player', pot.target)) targetKeys.add(refKeyOf(t)); targetKindLabel = '选择「' + pot.name + '」的目标'; }
    } else if (sel.kind === 'atk') {
      for (const t of attackTargets(state, 'player', sel.attacker)) targetKeys.add(refKeyOf(t));
      targetKindLabel = '选择攻击目标';
    } else if (sel.kind === 'location') {
      if (p.location?.target) { for (const t of targetsFor(state, 'player', p.location.target)) targetKeys.add(refKeyOf(t)); targetKindLabel = '选择地标的目标'; }
    }
  }
  const canTarget = (key) => !!targetKeys && targetKeys.has(key);

  // ---------------------------------------------------------------- 拖拽（出牌 / 英雄技能 / 药水 / 攻击）
  const dragTargetKeys = useMemo(() => {
    if (!drag) return new Set();
    const set = new Set();
    if (drag.kind === 'atk' || drag.kind === 'power' || drag.kind === 'potion') {
      const tg = drag.kind === 'atk' ? attackTargets(state, 'player', drag.attacker) : drag.kind === 'power' ? targetsFor(state, 'player', p.heroPower.target) : targetsFor(state, 'player', POTIONS[potions[drag.index]]?.target);
      for (const t of tg) set.add(refKeyOf(t));
    } else if (drag.kind === 'card') {
      const c = p.hand[drag.index];
      if (c?.target) for (const t of targetsFor(state, 'player', c.target)) set.add(refKeyOf(t));
    }
    return set;
  }, [drag, state, p.hand, potions]);
  const dragKeysRef = useRef(new Set());
  dragKeysRef.current = dragTargetKeys;
  const dragRafRef = useRef(0);
  const dragPosRef = useRef({ x: 0, y: 0 });

  // 统一落点判定：支持触屏手指遮挡时的“吸附到最近合法目标”，并给随从出牌提供宽松的己方战场判定
  const findDrop = (x, y, info, keys) => {
    const arena = arenaRef.current;
    const empty = { key: null, lane: false, hand: false, pos: null, cx: x, cy: y };
    if (!arena) return empty;
    const ar = arena.getBoundingClientRect();
    const inArena = x >= ar.left && x <= ar.right && y >= ar.top && y <= ar.bottom;
    const el = document.elementFromPoint(x, y);
    const refKey = el?.closest?.('[data-ref]')?.getAttribute('data-ref') || null;
    const laneEl = el?.closest?.('.hb-lane.me');
    const handEl = el?.closest?.('.hb-hand');
    if (info?.kind === 'card') {
      const c = p.hand[info.index];
      if (c?.type === 'minion') {
        const laneNode = laneEl || document.querySelector('.hb .hb-lane.me');
        const lr = laneNode ? laneNode.getBoundingClientRect() : null;
        const touchPad = info.pointerType === 'touch' ? 1 : 0.8;
        const kPad = touchPad * Math.max(0.5, vpRef.current.k);
        const top = (lr ? lr.top : ar.top + ar.height * 0.38) - 28 * kPad;
        const bottom = (lr ? lr.bottom : ar.top + ar.height * 0.73) + 40 * kPad;
        if (!handEl && inArena && lr && y >= top && y <= bottom && x >= lr.left - 30 * kPad && x <= lr.right + 30 * kPad) {
          const cards = [...laneNode.querySelectorAll('.hb-unit')];
          let pos = cards.length;
          for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (x < r.left + r.width / 2) { pos = i; break; } }
          return { key: refKey && keys?.has(refKey) ? refKey : null, lane: true, hand: false, pos, cx: x, cy: y };
        }
        if (handEl) return { ...empty, hand: true };
      }
    }
    if (refKey && keys?.has(refKey)) {
      const node = el.closest('[data-ref]'); const r = node.getBoundingClientRect();
      return { key: refKey, lane: !!laneEl, hand: false, pos: null, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    }
    // 吸附：触屏半径更大，拖到目标附近即可命中
    if (keys && keys.size) {
      let best = null; const snapR = info?.pointerType === 'touch' ? 88 : 36;
      for (const k of keys) {
        const node = document.querySelector(`[data-ref="${k}"]`); if (!node) continue;
        const r = node.getBoundingClientRect();
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const d = Math.hypot(dx, dy);
        if (d <= snapR && (!best || d < best.d)) best = { key: k, d, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }
      if (best) return { key: best.key, lane: false, hand: false, pos: null, cx: best.cx, cy: best.cy };
    }
    return { ...empty, lane: !!laneEl, hand: !!handEl };
  };

  const cancelDrag = () => {
    window.__v5DragCleanup?.();
    dragRef.current = null;
    setDrag(null);
  };

  const beginDrag = (e, info) => {
    if (e.isPrimary === false) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType !== 'touch') return;
    if (!myTurn || sel || dragRef.current) return;
    const start = { x: e.clientX, y: e.clientY };
    const pointerId = e.pointerId;
    const pointerType = e.pointerType || 'mouse';
    const targetEl = e.currentTarget;
    let started = false;
    let lastSig = '__init__';
    // 拖拽起点 = 源元素的屏幕中心（供弧形指示线使用）
    try {
      const r0 = targetEl?.getBoundingClientRect?.();
      dragOriginRef.current = r0 && r0.width ? { x: r0.left + r0.width / 2, y: r0.top + r0.height / 2 } : { x: start.x, y: start.y };
      if (info.kind !== 'card' && r0 && r0.width) dragOriginRef.current = { x: start.x, y: start.y };
    } catch { dragOriginRef.current = { x: start.x, y: start.y }; }
    const isTouch = pointerType === 'touch';
    const ghostTransform = (x, y) => {
      const sc = (isTouch ? 0.74 : 0.92) * (vpRef.current.tall ? 0.86 : 1);
      return `translate3d(${x + (isTouch ? 0 : 12)}px, ${y - (isTouch ? 52 : 40)}px, 0) translate(-50%, -50%) rotate(-2deg) scale(${sc.toFixed(3)})`;
    };
    const moveGhostDom = (x, y) => {
      const cur = dragRef.current;
      const kind = cur?.kind || info.kind;
      const g = document.getElementById('v5-drag-ghost');
      if (g) g.style.transform = kind === 'card' ? ghostTransform(x, y) : `translate3d(${x}px, ${y}px, 0)`;
      const svg = document.getElementById('hb-drag-svg');
      const path = document.getElementById('hb-drag-path');
      const outline = document.getElementById('hb-drag-path-outline');
      const head = document.getElementById('hb-drag-head');
      const o = dragOriginRef.current;
      if (!svg || !path || !o) return;
      const vw = window.innerWidth, vh = window.innerHeight;
      svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
      let ex = x, ey = y;
      const snap = cur && cur.overKey && cur.cx != null && cur.cy != null;
      if (snap) { ex = cur.cx; ey = cur.cy; }
      const sx = o.x, sy = o.y;
      const dx = ex - sx, dy = ey - sy;
      const dist = Math.hypot(dx, dy);
      if (dist < 18) {
        path.setAttribute('d', ''); if (outline) outline.setAttribute('d', '');
        if (head) head.setAttribute('transform', 'translate(-200 -200)');
        return;
      }
      const bowAmt = Math.min(58, dist * 0.26) * (kind === 'atk' ? 1 : 0.62) * (dx >= 0 ? 1 : -1);
      const nx = -dy / dist, ny = dx / dist;
      const cx = (sx + ex) / 2 + nx * bowAmt, cy = (sy + ey) / 2 + ny * bowAmt;
      const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      path.setAttribute('d', d); if (outline) outline.setAttribute('d', d);
      if (head) {
        let tx = ex - cx, ty = ey - cy; if (Math.hypot(tx, ty) < 1) { tx = dx; ty = dy; }
        const ang = Math.atan2(ty, tx) * 180 / Math.PI;
        const hs = (isTouch ? 1.02 : 0.94) * (vpRef.current.tall ? 0.86 : 1);
        head.setAttribute('transform', `translate(${ex.toFixed(1)} ${ey.toFixed(1)}) rotate(${ang.toFixed(1)}) scale(${hs.toFixed(3)})`);
      }
      svg.setAttribute('data-kind', kind);
      svg.setAttribute('class', `hb-drag-svg k-${kind}${snap || cur?.lane ? ' ok' : ''}`);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (dragRafRef.current) { cancelAnimationFrame(dragRafRef.current); dragRafRef.current = 0; }
      window.__v5DragCleanup = null; window.__v5Dragging = false; window.__v5GhostUpdate = null;
      try { if (targetEl?.releasePointerCapture && pointerId != null) targetEl.releasePointerCapture(pointerId); } catch {}
      dragRef.current = null; setDrag(null);
    };
    const onMove = (ev2) => {
      if (pointerId != null && ev2.pointerId !== undefined && ev2.pointerId !== pointerId) return;
      const dist = Math.hypot(ev2.clientX - start.x, ev2.clientY - start.y);
      if (!started) {
        if (dist <= (pointerType === 'touch' ? 7 : 8)) return;
        started = true; hideTip(); window.__v5Dragging = true;
        const info2 = { ...info, pointerType };
        const drop0 = findDrop(ev2.clientX, ev2.clientY, info2, dragKeysRef.current);
        dragPosRef.current = { x: ev2.clientX, y: ev2.clientY };
        dragRef.current = { ...info, x: ev2.clientX, y: ev2.clientY, overKey: drop0.key, lane: drop0.lane, pos: drop0.pos, cx: drop0.cx, cy: drop0.cy, hand: drop0.hand };
        lastSig = `${drop0.key}|${drop0.lane}|${drop0.pos}`;
        setDrag(dragRef.current);
        window.__v5GhostUpdate = moveGhostDom;
        return;
      }
      try { ev2.preventDefault(); } catch {}
      dragPosRef.current = { x: ev2.clientX, y: ev2.clientY };
      if (!dragRafRef.current) dragRafRef.current = requestAnimationFrame(() => {
        dragRafRef.current = 0; moveGhostDom(dragPosRef.current.x, dragPosRef.current.y);
      });
      const drop = findDrop(ev2.clientX, ev2.clientY, { ...info, pointerType }, dragKeysRef.current);
      const sig = `${drop.key}|${drop.lane}|${drop.pos}`;
      if (sig !== lastSig) {
        lastSig = sig;
        const nd = { ...dragRef.current, overKey: drop.key, lane: drop.lane, pos: drop.pos, cx: drop.cx, cy: drop.cy, hand: drop.hand };
        dragRef.current = nd; setDrag(nd);
      }
    };
    const onUp = (ev2) => {
      if (pointerId != null && ev2.pointerId !== undefined && ev2.pointerId !== pointerId) return;
      const x = ev2.clientX ?? dragPosRef.current.x, y = ev2.clientY ?? dragPosRef.current.y;
      cleanup();
      if (!started) return;
      suppressClick.current = true;
      addTimer(() => { suppressClick.current = false; }, pointerType === 'touch' ? 420 : 80);
      const drop = findDrop(x, y, { ...info, pointerType }, dragKeysRef.current);
      if (drop.hand && !drop.lane && !drop.key) return; // 拖回手牌 = 取消
      handleDrop(info, drop, dragKeysRef.current);
    };
    const onCancel = (ev2) => {
      if (pointerId != null && ev2.pointerId !== undefined && ev2.pointerId !== pointerId) return;
      cleanup();
    };
    try { if (pointerId != null && targetEl?.setPointerCapture) targetEl.setPointerCapture(pointerId); } catch {}
    window.__v5DragCleanup = cleanup;
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const resolveTargetAction = (ref) => {
    if (!sel) return null;
    if (sel.kind === 'hand') {
      const c = p.hand[sel.index]; if (!c) return null;
      if (c.target && canTarget(refKeyOf(ref))) return { type: 'play', handIndex: sel.index, target: ref, ...(sel.option != null ? { option: sel.option } : {}) };
      return null;
    }
    if (sel.kind === 'location') {
      if (p.location?.target && canTarget(refKeyOf(ref))) return { type: 'location', target: ref };
      return null;
    }
    if (sel.kind === 'power') {
      if (p.heroPower.target && canTarget(refKeyOf(ref))) return { type: 'heroPower', target: ref };
      if (!p.heroPower.target) return { type: 'heroPower' };
      return null;
    }
    if (sel.kind === 'potion') {
      const potId = potions[sel.index]; const pot = POTIONS[potId]; if (!pot) return null;
      if (pot.target && canTarget(refKeyOf(ref))) return { potion: sel.index, target: ref };
      if (!pot.target) return { potion: sel.index };
      return null;
    }
    if (sel.kind === 'atk') {
      if (canTarget(refKeyOf(ref))) return { type: 'attack', attacker: sel.attacker, target: ref };
      return null;
    }
    return null;
  };

  const needsChoice = (c) => !!(c && c.chooseOne && c.chooseOne.length > 1);
  const effCost = (c) => { try { return cardCost(state, 'player', c); } catch { return c.cost || 0; } };
  const handleDrop = (info, drop, keys) => {
    if (!drop) return;
    if (!drop.key && drop.hand) return; // 拖回手牌 = 取消
    const targetRef = parseRef(drop.key);
    let legal = !!(targetRef && keys && keys.has(drop.key));
    if (!legal && drop.key) {
      // 兜底：用落下瞬间的状态重新计算一次合法目标
      if (info.kind === 'atk') legal = attackTargets(state, 'player', info.attacker).some((t) => refKeyOf(t) === drop.key);
      else if (info.kind === 'power' && p.heroPower.target) legal = targetsFor(state, 'player', p.heroPower.target).some((t) => refKeyOf(t) === drop.key);
      else if (info.kind === 'potion') { const pt = POTIONS[potions[info.index]]?.target; if (pt) legal = targetsFor(state, 'player', pt).some((t) => refKeyOf(t) === drop.key); }
      else if (info.kind === 'card') { const cc = p.hand[info.index]; if (cc?.target) legal = targetsFor(state, 'player', cc.target).some((t) => refKeyOf(t) === drop.key); }
    }
    if (info.kind === 'card' && !legal) {
      // 若拖拽的是指向性卡牌且落在非目标区，走下方 fallback 提示分支；非指向牌忽略 legal
    }
    if (info.kind === 'card') {
      const c = p.hand[info.index]; if (!c) return;
      if (effCost(c) > p.mana) { shake('法力水晶不足'); return; }
      if (c.type === 'minion' && p.board.length >= 7) { shake('战场已满（最多 7 个随从）'); return; }
      const pos = c.type === 'minion' && drop.lane ? drop.pos : undefined;
      if (c.target) {
        if (!targetsFor(state, 'player', c.target).length) { shake('没有合法目标'); return; }
        if (legal) { if (needsChoice(c)) { setChoice({ index: info.index, target: targetRef, pos }); return; } playerAct({ type: 'play', handIndex: info.index, target: targetRef, pos }); return; }
        if (c.type === 'minion' && drop.lane) { setSel({ kind: 'hand', index: info.index }); setHint('请选择一个目标'); return; }
        if (c.type === 'spell' && !drop.lane && !drop.key) return;
        setSel({ kind: 'hand', index: info.index }); setHint('请把牌拖到合法目标上');
        return;
      }
      if (needsChoice(c)) { setChoice({ index: info.index, target: null, pos }); return; }
      const action = { type: 'play', handIndex: info.index };
      if (pos != null) action.pos = pos;
      playerAct(action);
      return;
    }
    if (info.kind === 'power') {
      const hpw = p.heroPower;
      if (!hpw.target) { playerAct({ type: 'heroPower' }); return; }
      if (legal) { playerAct({ type: 'heroPower', target: targetRef }); return; }
      setSel({ kind: 'power' }); setHint('请选择英雄技能的目标');
      return;
    }
    if (info.kind === 'potion') {
      const pot = POTIONS[potions[info.index]]; if (!pot) return;
      if (!pot.target) { playerActOrPotion({ potion: info.index }); return; }
      if (legal) { playerActOrPotion({ potion: info.index, target: targetRef }); return; }
      setSel({ kind: 'potion', index: info.index }); setHint('请选择药水的目标');
      return;
    }
    if (info.kind === 'atk') {
      if (legal && targetRef) { playerAct({ type: 'attack', attacker: info.attacker, target: targetRef }); return; }
      // 没拖到目标：退化为点选攻击者
      const tg = attackTargets(state, 'player', info.attacker);
      if (tg.length) { setSel({ kind: 'atk', attacker: info.attacker }); setHint('拖到或点击攻击目标'); }
      return;
    }
  };

  const shake = (msg) => { setHint(msg); addTimer(() => setHint(''), 1700); };

  const clickHand = (i) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (!myTurn) return;
    const c = p.hand[i]; if (!c) return;
    if (sel?.kind === 'hand' && sel.index === i) { setSel(null); return; }
    if (effCost(c) > p.mana) { shake('法力水晶不足'); return; }
    if (c.type === 'minion' && p.board.length >= 7) { shake('战场已满（最多 7 个随从）'); return; }
    if (c.target) {
      const tg = targetsFor(state, 'player', c.target);
      if (!tg.length) { shake('没有合法目标'); return; }
      setSel({ kind: 'hand', index: i });
      return;
    }
    if (needsChoice(c)) { setChoice({ index: i, target: null, pos: null }); return; }
    playerAct({ type: 'play', handIndex: i });
  };

  const playerActOrPotion = (action) => {
    if (action && action.potion != null) {
      const ev = [];
      state.events = ev;
      const ok = usePotion(run, state, action.potion, action.target || null);
      state.events = null;
      if (!ok) { shake('无法使用该药水'); return; }
      processEvents(ev, 'player');
      setSel(null); bump();
      return;
    }
    playerAct(action);
  };

  const pickAttacker = (attacker) => {
    const tg = attackTargets(state, 'player', attacker);
    if (!tg.length) { shake('没有可攻击的目标'); return; }
    setSel({ kind: 'atk', attacker });
  };

  const clickHero = (ref) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (!myTurn) return;
    if (sel) { const act = resolveTargetAction(ref); if (act) playerActOrPotion(act); return; }
    if (ref.side === 'player' && attackerKeys.has('hero:player')) pickAttacker({ type: 'hero', side: 'player' });
  };

  const clickMinion = (u, side) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (!myTurn) return;
    const ref = { type: 'minion', side, uid: u.uid };
    if (sel) { const act = resolveTargetAction(ref); if (act) playerActOrPotion(act); return; }
    if (side === 'player' && attackerKeys.has(refKeyOf(ref))) pickAttacker({ type: 'minion', uid: u.uid });
  };

  const clickPower = () => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (!myTurn) return;
    if (p.heroPowerUsed) { shake('本回合已使用过英雄技能'); return; }
    if (p.mana < p.heroPower.cost) { shake('法力水晶不足'); return; }
    if (sel?.kind === 'power') { setSel(null); return; }
    if (p.heroPower.target) {
      const tg = targetsFor(state, 'player', p.heroPower.target);
      if (!tg.length) { shake('没有合法目标'); return; }
      setSel({ kind: 'power' }); return;
    }
    playerAct({ type: 'heroPower' });
  };

  const clickPotion = (idx) => {
    if (!myTurn) return;
    const id = potions[idx]; const pot = POTIONS[id]; if (!pot) return;
    if (sel?.kind === 'potion' && sel.index === idx) { setSel(null); return; }
    if (pot.target) {
      const tg = targetsFor(state, 'player', pot.target);
      if (!tg.length) { shake('没有合法目标'); return; }
      setSel({ kind: 'potion', index: idx }); return;
    }
    playerActOrPotion({ potion: idx });
  };

  const endTurn = () => {
    if (!myTurn) return;
    setSel(null); setHint('');
    execActions('player', [{ type: 'end' }]);
    if (!state.winner) { busyRef.current = true; bump(); runEnemyTurn(); }
  };

  const blankClick = () => { if (sel) setSel(null); };

  // ---------------------------------------------------------------- v6 专家 AI：实时胜率 / 推荐 / 代打
  // 实时胜率：每次状态变化（rev）后按时间预算做轻量推演
  useEffect(() => {
    if (state.winner) { setAiWin({ winrate: state.winner === 'player' ? 1 : state.winner === 'draw' ? 0.5 : 0, samples: 0 }); return; }
    let cancelled = false;
    const t = setTimeout(() => {
      try {
        const r = estimateWinrate(state, 'player', { budgetMs: 90, samples: 6, maxTurns: 28, maxSteps: 320, salt: state.turn + rev });
        if (!cancelled && Number.isFinite(r.winrate)) setAiWin(r);
      } catch (e) { /* 推演失败不影响对局 */ }
    }, 60);
    return () => { cancelled = true; clearTimeout(t); };
  }, [rev, state.winner, state.turn]);

  // 推荐打法：玩家回合静默计算最优动作
  useEffect(() => {
    if (!myTurn || state.winner || autoPlay || drag) { if (state.winner || autoPlay) setAiHint(''); return; }
    let cancelled = false;
    const t = setTimeout(() => {
      if (busyRef.current || state.winner || state.active !== 'player') return;
      try {
        const r = recommendMove(state, 'player', { rollouts: 2, candidates: 6, budgetMs: 150, maxTurns: 28, maxSteps: 320 });
        if (!cancelled) setAiHint((r.text || '').replace(/^我方/, ''));
      } catch (e) { /* ignore */ }
    }, 150);
    return () => { cancelled = true; clearTimeout(t); };
  }, [rev, myTurn, state.winner, autoPlay, !!sel]);

  // AI 代打：按「自己 AI 代打速度」设定的节奏自动执行专家动作，直到回合结束；对手回合结束后自动继续
  useEffect(() => {
    if (!autoPlay || !myTurn || state.winner) return;
    let cancelled = false;
    const asp = Math.max(0.25, Number(prefsRef.current.autoSpeed) || 1);
    const delay = Math.round(380 / asp);
    const think = asp >= 4 ? 100 : asp >= 2 ? 150 : 200;
    const t = setTimeout(() => {
      if (cancelled || busyRef.current || state.winner || state.active !== 'player') return;
      let a;
      try { a = expertChooseAction(state, 'player', { rollouts: 2, candidates: 6, budgetMs: think, maxTurns: 28, maxSteps: 320 }); } catch (e) { a = { type: 'end' }; }
      if (cancelled) return;
      if (!a || a.type === 'end') { endTurn(); return; }
      try { execActions('player', [a]); } catch (e) { setAutoPlay(false); setAiToast('AI 代打中断：' + (e?.message || e)); return; }
      if (state.winner) { finishIfOver(); return; }
      if (state.active === 'enemy') { busyRef.current = true; bump(); runEnemyTurn(); }
      else bump();
    }, delay);
    return () => { cancelled = true; clearTimeout(t); };
  }, [autoPlay, rev, myTurn, state.winner, prefs.autoSpeed]);

  useEffect(() => { if (state.winner && autoPlay) setAutoPlay(false); }, [state.winner]);
  // 拖拽状态更新（起点/吸附变化）后立即重绘指示线
  useEffect(() => { if (drag) window.__v5GhostUpdate?.(dragPosRef.current.x, dragPosRef.current.y); }, [drag]);
  useEffect(() => { if (!aiToast) return; const t = setTimeout(() => setAiToast(''), 2400); return () => clearTimeout(t); }, [aiToast]);

  const toggleAuto = (ev) => {
    ev?.stopPropagation?.();
    setSel(null); cancelDrag();
    setAutoPlay((x) => {
      const nx = !x;
      if (nx && state.active !== 'player') { /* 等对手回合结束自动开始 */ }
      return nx;
    });
  };

  const parallaxRaf = useRef(0);
  const parallaxPtr = useRef({ x: 0, y: 0 });
  const onArenaMove = (ev) => {
    if (dragRef.current || ev.pointerType === 'touch') return;
    parallaxPtr.current = { x: ev.clientX, y: ev.clientY };
    if (parallaxRaf.current) return;
    parallaxRaf.current = requestAnimationFrame(() => {
      parallaxRaf.current = 0;
      const el = arenaRef.current; if (!el) return;
      const r = el.getBoundingClientRect();
      const { x, y } = parallaxPtr.current;
      el.style.setProperty('--px', (((x - r.left) / Math.max(1, r.width) - 0.5) * 2).toFixed(3));
      el.style.setProperty('--py', (((y - r.top) / Math.max(1, r.height) - 0.5) * 2).toFixed(3));
    });
  };
  const onArenaLen = () => {
    if (parallaxRaf.current) { cancelAnimationFrame(parallaxRaf.current); parallaxRaf.current = 0; }
    const el = arenaRef.current; if (el) { el.style.setProperty('--px', '0'); el.style.setProperty('--py', '0'); }
  };

  const selCard = sel?.kind === 'hand' ? p.hand[sel.index] : null;
  const opponentTurn = state.active === 'enemy' && !state.winner;

  // 牌组一览：战斗中为乱序（每次打开 / 洗牌重新打乱）
  const deckShuffled = useMemo(() => {
    const src = (run?.deck && run.deck.length ? run.deck : [...p.deck, ...p.hand]).map((c) => {
      const id = c.cardId; const up = c.upgraded;
      const card = up ? (V5_CARDS[id + '+'] || V5_CARDS[id]) : V5_CARDS[id];
      return card ? { ...card } : null;
    }).filter(Boolean);
    return seededShuffle(src, state.turn * 131 + shuffleSeed * 977 + (state.seed || 1));
  }, [showDeck, shuffleSeed, state.turn, state.seed, p.deck.length, p.hand.length, run?.deck?.length]);
  const groupedDeck = useMemo(() => {
    const m = new Map();
    for (const c of deckShuffled) { const k = (c.cardId || c.name) + (c.upgraded ? '+' : ''); m.set(k, (m.get(k) || 0) + 1); }
    return Array.from(m.entries());
  }, [deckShuffled]);
  const [deckGrouped, setDeckGrouped] = useState(false);

  const motes = useMemo(() => Array.from({ length: 16 }, (_, i) => {
    const s = hashOf(`${state.seed || 1}:${i}:${board.id}`);
    return { left: s % 100, top: (s >> 5) % 100, delay: ((s >> 9) % 60) / 10, dur: 6 + ((s >> 13) % 70) / 10, size: 4 + ((s >> 17) % 7) };
  }), [state.seed, board.id]);

  // 战场随从排列尺寸（随数量自适应，永不溢出画面）
  const laneVars = (n) => {
    if (vp.tall) {
      const base = n >= 6 ? 62 : 74;
      const h = Math.round(base * 88 / 74);
      const avail = 418;
      const mg = n > 1 ? Math.min(8, (avail - base * n) / (n - 1)) : 0;
      return { '--uw': base + 'px', '--uh': h + 'px', '--k': (base / 74).toFixed(3), '--mg': mg.toFixed(1) + 'px' };
    }
    const base = n >= 7 ? 94 : n >= 6 ? 98 : 104;
    const h = Math.round(base * 124 / 104);
    const avail = 940;
    const mg = n > 1 ? Math.min(10, (avail - base * n) / (n - 1)) : 0;
    return { '--uw': base + 'px', '--uh': h + 'px', '--k': (base / 104).toFixed(3), '--mg': mg.toFixed(1) + 'px' };
  };

  const parseDragAttackerKey = (attacker) => (attacker.type === 'hero' ? 'hero:player' : `minion:player:${attacker.uid}`);

return (
    <div
      className={`hb ${opponentTurn ? 'is-opp-turn' : 'is-my-turn'} ${state.winner ? 'is-over' : ''}`}
      data-vp={vp.tall ? 'tall' : 'wide'}
      style={{ '--acc': board.accent || '#d9a441' }}
      onClick={blankClick}
    >
      <div className="hb-fit" style={{ width: Math.round(vp.dw * vp.k), height: Math.round(vp.dh * vp.k) }}>
        <div
          className="hb-canvas"
          ref={arenaRef}
          style={{ width: vp.dw, height: vp.dh, transform: `scale(${vp.k})` }}
          onPointerMove={onArenaMove}
          onPointerLeave={onArenaLen}
        >
          {/* ======================================================= 棋盘桌面（随机主题 + 视差） */}
          <div className="hb-table" aria-hidden="true">
            <div className="hb-table-fallback" />
            {board.img && <div className="hb-table-bg" style={{ backgroundImage: `url("${boardUrl}")` }} />}
            <div className="hb-table-veil" />
            <div className="hb-table-glow" />
            <div className="hb-motes">
              {motes.map((m, i) => (
                <i key={i} style={{ left: `${m.left}%`, top: `${m.top}%`, width: m.size, height: m.size, '--delay': `${m.delay}s`, '--dur': `${m.dur}s`, '--dx': `${(i % 5 - 2) * 16}px`, '--dy': `${-34 - (i % 3) * 14}px` }} />
              ))}
            </div>
            <div className="hb-corner tl"><Crest cls={p.heroId} type="spell" /></div>
            <div className="hb-corner tr"><Crest cls={e.heroId} type="spell" /></div>
            <div className="hb-corner bl"><Crest cls={p.heroId} type="spell" /></div>
            <div className="hb-corner br"><Crest cls={e.heroId} type="spell" /></div>
            <div className="hb-frame" />
          </div>

          {/* ======================================================= 顶栏 */}
          <header className="hb-top">
            <span className="hb-act">第 {(run?.act ?? 0) + 1} 幕</span>
            <div className="hb-loc"><b>{['樱落城', '幽狐林', '天守阁'][run?.act ?? 0]}</b><i>第 {run?.floor ?? 0} 层 · {board.name}</i></div>
            <button type="button" className="hb-tbtn" onClick={(e) => { e.stopPropagation(); setShuffleSeed((x) => x + 1); setShowDeck(true); }}>🂠 牌组 <i>{run?.deck?.length ?? p.deck.length}</i></button>
            <button type="button" className={`hb-tbtn ${logOpen ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setLogOpen((x) => !x); }}>📜 战报</button>
            <button type="button" className="hb-tbtn" onClick={(e) => { e.stopPropagation(); setAiOpen(true); }}>🤖 AI <i>{aiWin ? Math.round(aiWin.winrate * 100) + '%' : '—'}</i></button>
            <button type="button" className={`hb-tbtn ${gearOpen ? 'on' : ''}`} {...tip(<div className="v5-tipsmall"><b>对局设置</b><p>调节对手 AI 出牌速度与自己 AI 代打速度。</p></div>, { w: 220 })} onClick={(e) => { e.stopPropagation(); setGearOpen(true); }}>⚙</button>
            {onQuit && <button type="button" className="hb-tbtn danger" onClick={(e) => { e.stopPropagation(); onQuit(); }}>退出</button>}
          </header>

          {/* ======================================================= 对手手牌背面（扇形） */}
          <div className="hb-handback" aria-hidden="true">
            {Array.from({ length: Math.min(10, e.hand.length) }).map((_, i, arr) => {
              const n = arr.length; const off = i - (n - 1) / 2;
              return <div key={i} className="hb-cback" style={{ transform: `rotate(${(off * Math.min(4.2, 20 / Math.max(1, n))).toFixed(2)}deg) translateY(${(off * off * 0.7).toFixed(1)}px)`, zIndex: i }} />;
            })}
          </div>

          {/* ======================================================= 对手英雄区 */}
          <HeroPortrait
            p={e} side="enemy" heroId={e.heroId}
            isTarget={canTarget('hero:enemy') || dragTargetKeys.has('hero:enemy')} isHit={hits.includes('hero:enemy')} canAtk={false}
            onClick={clickHero} dragging={false}
          />
          <HeroPowerBtn
            p={e} side="enemy" heroId={e.heroId} usable={false}
            isTarget={false} dragging={false}
            onClick={() => clickHero({ type: 'hero', side: 'enemy' })}
          />
          <SlotCard
            kind="weapon" item={e.weapon} extraClass="hb-weap foe" k={vp.tall ? 0.64 : 0.9}
            attrs={e.weapon ? tip(<div className="v5-tipsmall"><b>{e.weapon.name} {e.weapon.atk}/{e.weapon.dur}</b><p>对手英雄每次攻击消耗 1 点耐久并造成等量伤害。</p></div>, { w: 240 }) : {}}
          />
          <div className="hb-mana foe" aria-hidden="true">
            {Array.from({ length: 10 }).map((_, i) => <i key={i} className={`hb-crystal ${i < e.mana ? 'full' : i < e.maxMana ? '' : 'locked'}`} />)}
            <span className="hb-mana-num">{e.mana}/{e.maxMana}</span>
          </div>
          <div className="hb-deck foe" {...tip(<div className="v5-tipsmall"><b>对手牌库</b><p>剩余 {e.deck.length} 张。牌库抽空后每次抽牌会受到递增的疲劳伤害。</p></div>, { w: 220 })}>
            <span className="hb-deck-stack" /><span className="hb-deck-n">{e.deck.length}</span>
          </div>
          <div className="hb-hinfo foe">
            <div className="hb-hname story" {...tip(heroTipNode(e.heroId, e, 'enemy'), { w: 300 })}>{e.heroName}</div>
            <StatusRow p={e} side="enemy" />
            {!!e.secrets?.length && (
              <div className="hb-hstatus">
                {e.secrets.map((s, i) => (
                  <span key={i} className="hb-hst" style={{ '--stc': '#c9a8ff' }} {...tip(<div className="v5-tipsmall"><b>奥秘</b><p>对手的奥秘，触发前不可见。</p></div>, { w: 200 })}><b>?</b><i>{i + 1}</i></span>
                ))}
              </div>
            )}
          </div>

          {/* ======================================================= 对手战场 */}
          <section className={`hb-lane foe ${drag?.kind === 'card' && p.hand[drag.index]?.type === 'minion' ? 'drop-hot' : ''}`} data-lane="enemy" style={laneVars(e.board.length)}>
            {e.board.map((u) => {
              const key = `minion:enemy:${u.uid}`;
              return (
                <MinionUnit
                  key={u.uid} u={u} side="enemy"
                  targetable={canTarget(key) || dragTargetKeys.has(key)} dragover={drag?.overKey === key} isHit={hits.includes(key)}
                  onClick={(m) => clickMinion(m, 'enemy')}
                />
              );
            })}
          </section>

          {/* ======================================================= 中线 + 回合横幅 */}
          <div className="hb-mid">
            <span key={`${state.active}-${state.turn}-${state.winner || ''}`} className={`hb-turn ${opponentTurn ? 'foe' : ''}`}>
              {state.winner ? '对决结束' : opponentTurn ? `${bossName} 的回合…` : '你的回合'}
            </span>
          </div>

          {/* ======================================================= 历史栏（宽屏） */}
          {!vp.tall && (
            <div className="hb-hist">
              {log.slice(-4).reverse().map((l, i) => (
                <button key={i} type="button" className="hb-hist-chip" onClick={(e) => { e.stopPropagation(); setLogOpen((x) => !x); }}
                  {...tip(<div className="v5-tipsmall"><p>{l}</p><p className="dim">点击打开完整战报</p></div>, { w: 260 })}>
                  {l.includes('攻击') ? '⚔' : l.includes('打出') ? '🂠' : l.includes('技能') ? '✦' : l.includes('回合') ? '⏳' : (l.includes('阵亡') || l.includes('消灭')) ? '💀' : '·'}
                </button>
              ))}
              {log.length > 4 && <div className="hb-hist-more" onClick={(e) => { e.stopPropagation(); setLogOpen((x) => !x); }}>⋯ {log.length}</div>}
            </div>
          )}

          {/* ======================================================= 己方战场 */}
          <section className={`hb-lane me ${drag?.kind === 'card' && p.hand[drag.index]?.type === 'minion' ? 'drop-hot' : ''}`} data-lane="player" style={laneVars(p.board.length)}>
            {p.board.map((u) => {
              const key = `minion:player:${u.uid}`;
              const canAtk = attackerKeys.has(key) && !sel;
              const isSelAtk = sel?.kind === 'atk' && sel.attacker.type === 'minion' && sel.attacker.uid === u.uid;
              const isDragAtk = drag?.kind === 'atk' && drag.attacker.type === 'minion' && drag.attacker.uid === u.uid;
              return (
                <MinionUnit
                  key={u.uid} u={u} side="player"
                  selected={isSelAtk || isDragAtk} targetable={canTarget(key) || dragTargetKeys.has(key)} dragover={drag?.overKey === key} isHit={hits.includes(key)} canAtk={canAtk}
                  onClick={(m) => clickMinion(m, 'player')}
                  onPointerDown={(ev, m) => { if (myTurn && !sel && attackerKeys.has(key)) beginDrag(ev, { kind: 'atk', attacker: { type: 'minion', uid: u.uid } }); }}
                />
              );
            })}
          </section>

          {/* ======================================================= 己方英雄区 */}
          <HeroPortrait
            p={p} side="player" heroId={p.heroId}
            isTarget={false} isHit={hits.includes('hero:player')}
            canAtk={attackerKeys.has('hero:player') && !sel}
            onClick={clickHero}
            dragging={drag?.kind === 'atk' && drag.attacker?.type === 'hero'}
            onPointerDown={(ev) => { if (myTurn && !sel && attackerKeys.has('hero:player')) beginDrag(ev, { kind: 'atk', attacker: { type: 'hero', side: 'player' } }); }}
          />
          <HeroPowerBtn
            p={p} side="player" heroId={p.heroId}
            usable={myTurn && !p.heroPowerUsed && p.mana >= p.heroPower.cost}
            isTarget={targetKeys?.has('power:player') || false}
            dragging={drag?.kind === 'power'}
            onClick={clickPower}
            onPointerDown={(ev) => { if (myTurn && !sel) beginDrag(ev, { kind: 'power' }); }}
          />
          <SlotCard
            kind="weapon" item={p.weapon} k={vp.tall ? 0.68 : 0.95}
            extraClass={`hb-weap me ${attackerKeys.has('hero:player') && !sel ? 'can-atk' : ''}`}
            attrs={{
              ...tip(<div className="v5-tipsmall"><b>{p.weapon ? `${p.weapon.name} ${p.weapon.atk}/${p.weapon.dur}` : '武器槽'}</b><p>{p.weapon ? '拖拽武器或英雄头像到目标即可用英雄攻击（每回合 1 次，消耗 1 点耐久）。' : '装备武器后会出现在这里。'}</p></div>, { w: 260, onPointerDown: (ev) => { if (myTurn && !sel && p.weapon && attackerKeys.has('hero:player')) beginDrag(ev, { kind: 'atk', attacker: { type: 'hero', side: 'player' } }); } }),
              onClick: (ev) => { ev.stopPropagation(); if (suppressClick.current) { suppressClick.current = false; return; } if (myTurn && !sel && p.weapon && attackerKeys.has('hero:player')) pickAttacker({ type: 'hero', side: 'player' }); },
            }}
          />
          <SlotCard
            kind="location" item={p.location && p.location.dur > 0 ? p.location : null} k={vp.tall ? 0.68 : 0.95}
            extraClass={`hb-location-slot ${myTurn && p.location && p.location.dur > 0 && p.location.cost <= p.mana ? 'can-atk' : ''}`}
            attrs={{
              ...tip(<div className="v5-tipsmall"><b>{p.location && p.location.dur > 0 ? `${p.location.name || '地标'}（${p.location.cost} 费 · 耐久 ${p.location.dur}）` : '地标槽'}</b><p>{p.location && p.location.dur > 0 ? (p.location.text || '点击启动地标。') : '打出地标牌后会出现在这里，每回合可启动一次，消耗 1 点耐久。'}</p></div>, { w: 260 }),
              onClick: (ev) => {
                ev.stopPropagation();
                if (suppressClick.current) { suppressClick.current = false; return; }
                if (!myTurn) return;
                const loc = p.location; if (!loc || !(loc.dur > 0)) return;
                if (loc.cost > p.mana) { shake('法力水晶不足'); return; }
                if (loc.target) {
                  const tg = targetsFor(state, 'player', loc.target);
                  if (!tg.length) { shake('地标没有合法目标'); return; }
                  setSel({ kind: 'location' }); setHint('请选择地标的目标');
                } else playerAct({ type: 'location' });
              },
            }}
          />
          <div className="hb-hinfo me">
            <div className="hb-hname story" {...tip(heroTipNode(p.heroId, p, 'player'), { w: 300 })}>{p.heroName}</div>
            <StatusRow p={p} side="player" />
            {!!p.secrets?.length && (
              <div className="hb-hstatus">
                {p.secrets.map((s, i) => (
                  <span key={i} className="hb-hst" style={{ '--stc': '#c9a8ff' }} {...tip(<div className="v5-tipsmall"><b>你的奥秘：{s.name || '奥秘'}</b><p>{s.text || '对手触发其条件时生效。'}</p></div>, { w: 230 })}><b>✦</b></span>
                ))}
              </div>
            )}
          </div>

          {/* ======================================================= 己方牌库 / 法力 / 药水 */}
          <div className="hb-deck me" onClick={(e) => { e.stopPropagation(); setShuffleSeed((x) => x + 1); setShowDeck(true); }}
            {...tip(<div className="v5-tipsmall"><b>你的牌库 · 剩余 {p.deck.length} 张</b><p>点击查看完整牌组（战斗中乱序显示）。</p></div>, { w: 230 })}>
            <span className="hb-deck-stack" /><span className="hb-deck-n">{p.deck.length}</span>
          </div>
          <div className="hb-mana me" onClick={(ev) => ev.stopPropagation()}>
            {Array.from({ length: 10 }).map((_, i) => {
              const cls = i < p.mana ? 'full' : (p.locked && i >= p.maxMana - p.locked && i < p.maxMana) ? 'over' : i < p.maxMana ? '' : 'locked';
              return <i key={i} className={`hb-crystal ${cls}`} />;
            })}
            <span className={`hb-mana-num ${p.mana === 0 ? 'low' : ''}`}>{p.mana}/{p.maxMana}</span>
            {p.overload > 0 && <span className="hb-mana-num" style={{ color: '#ffcf7a', fontSize: vp.tall ? 11 : 13 }}>过载 {p.overload}</span>}
          </div>
          {potions.length > 0 && (
            <div className="hb-potions" onClick={(ev) => ev.stopPropagation()}>
              {[0, 1, 2, 3].slice(0, Math.max(3, potions.length)).map((i) => {
                const id = potions[i];
                const pot = id ? POTIONS[id] : null;
                const pTip = pot
                  ? <div className="v5-tipsmall"><b>药水 · {pot.name}</b><p>{pot.text}</p><p className="dim">{myTurn ? '点击或拖拽到目标使用（不消耗法力）' : ''}</p></div>
                  : <div className="v5-tipsmall"><b>空药水栏</b><p>可在商店购买药水，或在战斗奖励中获得。</p></div>;
                return (
                  <button key={i} type="button" className={`hb-potion ${pot ? 'has' : ''} ${sel?.kind === 'potion' && sel.index === i ? 'is-selected' : ''}`}
                    {...tip(pTip, { w: 230, onPointerDown: (ev) => { if (myTurn && pot && !sel) beginDrag(ev, { kind: 'potion', index: i }); } })}
                    onClick={(ev) => { ev.stopPropagation(); if (suppressClick.current) { suppressClick.current = false; return; } if (pot) clickPotion(i); }}>
                    <span className="hb-potion-bottle">{pot ? '⚗' : ''}</span>
                    {pot && <span className="hb-potion-name">{pot.name.slice(0, 3)}</span>}
                  </button>
                );
              })}
            </div>
          )}

          {/* ======================================================= 结束回合按钮 */}
          <button type="button" className={`hb-endbtn ${myTurn ? 'ready' : ''} ${opponentTurn ? 'pass' : ''}`} disabled={!myTurn}
            onClick={(ev) => { ev.stopPropagation(); endTurn(); }}>
            {myTurn ? '结束回合' : opponentTurn ? (<><i>◌</i>对手行动中</>) : '…'}
          </button>

          {/* ======================================================= 手牌 */}
          <div className="hb-hand" onClick={(ev) => ev.stopPropagation()}>
            <div className={`hb-hand-inner ${myTurn ? 'is-turn' : ''}`} data-n={p.hand.length}>
              {(() => {
                const n = p.hand.length;
                const cw = vp.tall ? 104 : 112;
                const ch = vp.tall ? 158 : 170;
                const avail = vp.tall ? 386 : 700;
                const gapMax = cw * 0.74;
                const gap = n <= 1 ? 0 : Math.max(Math.min(gapMax, (avail - cw) / (n - 1)), 22);
                const rotK = Math.min(2.2, 9 / Math.max(1, n));
                const tyK = Math.min(1.2, 5 / Math.max(1, n));
                const mid = (n - 1) / 2;
                return p.hand.map((c, i) => {
                  const hasTarget = !c.target || targetsFor(state, 'player', c.target).length > 0;
                  const costNow = effCost(c);
                  const playable = myTurn && costNow <= p.mana && !(c.type === 'minion' && p.board.length >= 7) && hasTarget;
                  const shownCard = costNow !== c.cost ? { ...c, displayCost: costNow } : c;
                  const selected = sel?.kind === 'hand' && sel.index === i;
                  const isDragSrc = drag?.kind === 'card' && drag.index === i;
                  const off = i - mid;
                  const tp = tip(<CardDetail card={shownCard} />, { w: 300 });
                  return (
                    <div
                      key={c.uid}
                      className={`hb-hcard ${selected ? 'sel' : ''} ${playable ? 'playable' : 'dim'} ${isDragSrc ? 'dragsrc' : ''} ${sel && sel.kind !== 'hand' && targetKeys?.size ? 'is-target-card' : ''}`}
                      style={{ '--cw': `${cw}px`, '--ch': `${ch}px`, '--mg': `${(gap - cw).toFixed(1)}px`, '--rot': `${(off * rotK).toFixed(2)}deg`, '--ty': `${(-Math.pow(Math.abs(off), 1.5) * tyK).toFixed(1)}px`, zIndex: selected ? 96 : isDragSrc ? 95 : 30 + i }}
                      {...tp}
                      onPointerDown={(e) => { tp.onPointerDown?.(e); if (!suppressClick.current) beginDrag(e, { kind: 'card', index: i }); }}
                      onPointerUp={(e) => { tp.onPointerUp?.(e); hideTip(); }}
                      onContextMenu={(ev) => { ev.preventDefault(); setSel(null); }}
                    >
                      <CardVisual card={shownCard} />
                      {costNow !== c.cost && <span className="hb-hcostmod">{costNow}</span>}
                    </div>
                  );
                });
              })()}
            </div>
          </div>

          {/* ======================================================= 演出层：飘字 / 斩击 */}
          <div className="hb-floats">
            {floats.map((f) => <div key={f.id} className={`hb-float ${f.kind}`} style={{ left: f.x, top: f.y }}>{f.text}</div>)}
            {slash && <div className="hb-slash" style={{ left: slash.x, top: slash.y, width: slash.len, transform: `rotate(${slash.ang}deg)` }} />}
          </div>

          {/* 对手/自己出牌大图展示 */}
          {reveal && (
            <div className={`hb-reveal ${reveal.side}`} key={reveal.id}>
              <div className="hb-reveal-card"><CardVisual card={reveal.card} /></div>
              <div className="hb-reveal-name">{reveal.side === 'enemy' ? '对手打出' : '你打出'} · {reveal.card.name}</div>
            </div>
          )}
          {/* 发现：三选一结果展示（真实卡面） */}
          {discover && (
            <div className={`hb-discover ${discover.side === 'enemy' ? 'foe' : ''}`} key={discover.id}>
              <div className="hb-discover-title">{discover.side === 'enemy' ? '对手发现' : '发现'}</div>
              <div className="hb-discover-row">
                {discover.options.map((id) => {
                  const cd = V5_CARDS[id];
                  return (
                    <div key={id} className={`hb-discover-card ${id === discover.picked ? 'picked' : ''}`}>
                      {cd ? <CardVisual card={cd} /> : null}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {burst && <div className={`hb-burst ${burst.side}`} key={burst.id}><span>{burst.text}</span></div>}

          {/* 提示条 / 交易按钮 */}
          {(hint || targetKindLabel) && (
            <div className="hb-hint">
              {hint || targetKindLabel}
              {targetKindLabel && <button type="button" onClick={(ev) => { ev.stopPropagation(); setSel(null); setHint(''); }}>取消</button>}
            </div>
          )}
          {myTurn && sel?.kind === 'hand' && p.hand[sel.index]?.tradeable && p.mana >= 1 && (
            <button type="button" className="hb-locbtn" style={{ left: '50%', top: vp.tall ? 708 : 700, transform: 'translateX(-50%)', borderColor: '#d6a85e', background: 'linear-gradient(180deg,#4c3115,#26160a)', color: '#ffe2ac' }}
              onClick={(ev) => { ev.stopPropagation(); const idx = sel.index; setSel(null); playerAct({ type: 'trade', handIndex: idx }); }}>
              交易「{p.hand[sel.index].name}」（1 费，换一张牌）
            </button>
          )}

          {/* ======================================================= 战报面板 */}
          {logOpen && (
            <div className="hb-logpanel" onClick={(ev) => ev.stopPropagation()}>
              <div className="hb-logpanel-head">战报 <button type="button" onClick={() => setLogOpen(false)}>×</button></div>
              <div className="hb-logpanel-body">
                {log.slice().reverse().map((l, i) => <div key={i} className="hb-logline">{l}</div>)}
                {!log.length && <div className="hb-logline dim">战斗刚刚开始。</div>}
              </div>
            </div>
          )}

          {/* ======================================================= AI 面板 */}
          {aiOpen && (
            <div className="hb-modal" onClick={(ev) => { ev.stopPropagation(); setAiOpen(false); }}>
              <div className="hb-sheet" onClick={(ev) => ev.stopPropagation()}>
                <div className="hb-sheet-head">专家 AI · 实时分析 <button type="button" onClick={() => setAiOpen(false)}>×</button></div>
                <div className="hb-ai-win">
                  <span>当前胜率</span>
                  <div className="hb-ai-bar"><i style={{ width: `${Math.round((aiWin?.winrate ?? 0.5) * 100)}%` }} /></div>
                  <b>{aiWin ? `${Math.round(aiWin.winrate * 100)}%` : '—'}</b>
                </div>
                <div className="hb-ai-hint">{state.winner ? '对局结束' : opponentTurn ? '等待对手行动…' : autoPlay ? 'AI 正在代打…' : (aiHint || '正在分析最优打法…')}</div>
                <button type="button" className={`hb-ai-auto ${autoPlay ? 'on' : ''}`} disabled={!!state.winner} onClick={toggleAuto}>{autoPlay ? '⏸ 停止代打' : '▶ 让 AI 代打'}</button>
                <div className="hb-row">
                  <div className="hb-row-l"><b>代打速度</b><small>AI 每一步的出牌节奏</small></div>
                  <div className="hb-seg">{SPEED_OPTS.map(([v, label]) => <button type="button" key={v} className={prefs.autoSpeed === v ? 'on' : ''} onClick={() => setPref('autoSpeed', v)}>{label}</button>)}</div>
                </div>
                <p className="hb-note">模型：{EXPERT_META?.generations ?? '—'} 代隐藏信息自对弈 · {EXPERT_META?.samples ?? 0} 个局面样本 · 16 维公开信息评估 + 未知区域信念采样推演{EXPERT_META?.unknownOpponentEval ? ` · 未见牌组真实胜率 ${Math.round((EXPERT_META.unknownOpponentEval.trueSkillUnseenWinrate ?? 0) * 100)}%` : ''}。</p>
                {aiToast && <p className="hb-note">{aiToast}</p>}
              </div>
            </div>
          )}

          {/* ======================================================= 对局设置（速度） */}
          {gearOpen && (
            <div className="hb-modal" onClick={(ev) => { ev.stopPropagation(); setGearOpen(false); }}>
              <div className="hb-sheet" onClick={(ev) => ev.stopPropagation()}>
                <div className="hb-sheet-head">对局设置 <button type="button" onClick={() => setGearOpen(false)}>×</button></div>
                <div className="hb-row">
                  <div className="hb-row-l"><b>对手 AI 出牌速度</b><small>对手思考与每步出牌之间的停顿</small></div>
                  <div className="hb-seg">{SPEED_OPTS.map(([v, label]) => <button type="button" key={v} className={prefs.foeSpeed === v ? 'on' : ''} onClick={() => setPref('foeSpeed', v)}>{label}</button>)}</div>
                </div>
                <div className="hb-row">
                  <div className="hb-row-l"><b>自己 AI 代打速度</b><small>「让 AI 代打」时每一步的间隔</small></div>
                  <div className="hb-seg">{SPEED_OPTS.map(([v, label]) => <button type="button" key={v} className={prefs.autoSpeed === v ? 'on' : ''} onClick={() => setPref('autoSpeed', v)}>{label}</button>)}</div>
                </div>
                <p className="hb-note">当前：对手 {prefs.foeSpeed}× · 代打 {prefs.autoSpeed}×（0.5× 最慢，极速最快）。设置即时生效并保存在本机。</p>
              </div>
            </div>
          )}

          {/* ======================================================= 抉择弹窗（带卡面） */}
          {choice && p.hand[choice.index] && (
            <div className="v5-modal-mask" onClick={(ev) => { ev.stopPropagation(); setChoice(null); }}>
              <div className="v5-modal v5-choice-modal" onClick={(ev) => ev.stopPropagation()}>
                <div className="v5-modal-head">
                  <span>抉择 · {p.hand[choice.index].name}</span>
                  <button className="v5-log-close" onClick={() => setChoice(null)}>×</button>
                </div>
                <div className="hb-choice-row">
                  {p.hand[choice.index].chooseOne.map((opt, oi) => {
                    const oc = V5_CARDS[opt.cardId] || opt;
                    return (
                      <button key={oi} type="button" className="hb-choice-opt" onClick={(ev) => {
                        ev.stopPropagation();
                        const ch = choice; setChoice(null);
                        const cc = p.hand[ch.index]; if (!cc) return;
                        if (cc.target) { setSel({ kind: 'hand', index: ch.index, option: oi }); setHint('请选择「' + cc.name + '」的目标'); }
                        else { const a = { type: 'play', handIndex: ch.index, option: oi }; if (ch.pos != null) a.pos = ch.pos; playerAct(a); }
                      }}>
                        <CardVisual card={{ ...oc, name: opt.name || oc.name }} />
                        <figcaption>{opt.name || oc.name}{opt.text ? <small>{String(opt.text).replace(/<[^>]+>/g, '')}</small> : null}</figcaption>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* ======================================================= 牌组一览（战斗中乱序） */}
          {showDeck && (
            <div className="v5-modal-mask" onClick={(ev) => { ev.stopPropagation(); setShowDeck(false); }}>
              <div className="v5-modal" onClick={(ev) => ev.stopPropagation()}>
                <div className="v5-modal-head">
                  <span>牌组一览（乱序） · {deckShuffled.length} 张 · 牌库 {p.deck.length}</span>
                  <span className="v5-deck-tools">
                    <button className="v5-btn ghost sm" onClick={() => setDeckGrouped((x) => !x)}>{deckGrouped ? '按单张' : '合并同名'}</button>
                    <button className="v5-btn ghost sm" onClick={() => setShuffleSeed((x) => x + 1)}>重新洗牌</button>
                    <button className="v5-log-close" onClick={() => setShowDeck(false)}>×</button>
                  </span>
                </div>
                <div className="v5-deck-grid">
                  {!deckGrouped && deckShuffled.map((card, i) => (
                    <div key={i} className="v5-deck-item"><V5Card card={card} size="pick" /></div>
                  ))}
                  {deckGrouped && groupedDeck.map(([key, n]) => {
                    const card = deckShuffled.find((c) => (c.cardId || c.name) + (c.upgraded ? '+' : '') === key);
                    if (!card) return null;
                    return <div key={key} className="v5-deck-item"><V5Card card={card} size="pick" /><span className="v5-deck-mult">×{n}</span></div>;
                  })}
                  {!deckShuffled.length && <div className="hb-logline dim">牌组为空。</div>}
                </div>
              </div>
            </div>
          )}

          {/* 胜负 */}
          {state.winner && (
            <div className={`hb-result ${state.winner === 'player' ? 'win' : 'lose'}`}>
              <b>{state.winner === 'player' ? '胜 利' : state.winner === 'draw' ? '平 局' : '败 北'}</b>
            </div>
          )}
        </div>
      </div>

      {/* ======================================================= 拖拽层（视口坐标，不随画布缩放） */}
      {drag && (
        <div className="hb-drag-layer">
          <svg className="hb-drag-svg" id="hb-drag-svg" width="100%" height="100%" aria-hidden="true">
            <defs>
              <linearGradient id="hbArrowGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#fff2c4" />
                <stop offset="55%" stopColor="#ffc94a" />
                <stop offset="100%" stopColor="#ff8a2a" />
              </linearGradient>
            </defs>
            <path id="hb-drag-path-outline" className="hb-drag-path-outline" d="" />
            <path id="hb-drag-path" className="hb-drag-path" d="" />
            <polygon id="hb-drag-head" className="hb-drag-head" points="0,-16 34,0 0,16 -8,0" transform="translate(-200 -200)" />
          </svg>
          {drag.kind === 'card' && p.hand[drag.index] && (
            <div className="hb-ghost" id="v5-drag-ghost" style={{ transform: `translate3d(${dragPosRef.current.x}px, ${dragPosRef.current.y - 40}px, 0) translate(-50%, -50%) rotate(-2deg) scale(${(0.92 * (vp.tall ? 0.86 : 1)).toFixed(3)})` }}>
              <CardVisual card={p.hand[drag.index]} />
              <span className={`hb-ghost-tip ${drag.lane || drag.overKey ? 'ok' : ''}`}>{drag.lane ? '松手召唤' : drag.overKey ? '松手选中目标' : '拖到战场或目标上'}</span>
            </div>
          )}
          {drag.kind !== 'card' && (
            <div className="hb-drag-src" id="v5-drag-ghost" style={{ transform: `translate3d(${dragPosRef.current.x}px, ${dragPosRef.current.y}px, 0)` }}>
              {drag.kind === 'atk' ? '⚔' : drag.kind === 'power' ? '✦' : '⚗'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
