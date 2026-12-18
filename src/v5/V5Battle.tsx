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
import { CLS_META, KW_DESC, TYPE_NAME, clsOf, kwListOf, BOARDS, STATUS_META, faceUrlOf, faceUrlHdOf } from './ui/meta.js';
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

function ManaCrystals({ p, small = false }) {
  const cells = [];
  for (let i = 0; i < MAX_MANA; i++) {
    const isMax = i < p.maxMana;
    const isFull = i < p.mana;
    const locked = i >= p.maxMana - (p.locked || 0) && i < p.maxMana && !isFull;
    cells.push(<i key={i} className={`v5-crystal ${isFull ? 'full' : locked ? 'over' : isMax ? 'empty' : 'locked'}`} />);
  }
  return <div className={`v5-mana ${small ? 'sm' : ''}`} {...tip(<div className="v5-tipsmall"><b>法力水晶 {p.mana}/{p.maxMana}</b><p>每回合上限 +1（最多 10）。打牌与英雄技能消耗法力水晶，回合开始时回满。</p>{p.overload > 0 && <p>下回合过载：锁定 {p.overload} 个水晶。</p>}{p.locked > 0 && <p>本回合被过载锁定 {p.locked} 个水晶。</p>}</div>)}>{cells}<span className="v5-mana-num">{p.mana}/{p.maxMana}</span></div>;
}

/** 状态图标行（力量/敏捷/虚弱/易伤/脆弱/中毒/再生/荆棘/仪式/多层护甲） */
function StatusRow({ p, side }) {
  const entries = Object.entries(p.status || {}).filter(([, v]) => v > 0);
  if (!entries.length) return null;
  return (
    <div className={`v5-status-row ${side || ''}`}>
      {entries.map(([k, v]) => {
        const m = STATUS_META[k]; if (!m) return null;
        return (
          <span key={k} className={`v5-status st-${k}`} style={{ '--stc': m.color }}
            {...tip(<div className="v5-tipsmall"><b style={{ color: m.color }}>{m.icon} {m.name} ×{v}</b><p>{m.desc}</p></div>)}>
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

/** 高清卡面图片：优先 384px，失败回退 128px，再失败隐藏（绝不留白框） */
function FaceImg({ card, className = 'hsb-face', alt = '' }) {
  const [stage, setStage] = React.useState(0);
  const hd = faceUrlHdOf(card);
  const sd = faceUrlOf(card);
  const url = stage === 0 ? hd : sd;
  if (!card || !url) return null;
  return (
    <img
      className={className}
      src={url}
      alt={alt}
      draggable={false}
      decoding="async"
      onError={(e) => { if (stage === 0 && hd) { setStage(1); return; } e.currentTarget.style.opacity = '0'; }}
    />
  );
}

function cardArtVar(card) {
  const url = faceUrlOf(card) || faceUrlHdOf(card);
  return url ? `url(${url})` : 'none';
}

/** 卡牌视觉：有炉石真实卡面就显示卡面，本作原创卡回退到绘制卡面（按容器等比缩放，版面不塌） */
function CardVisual({ card }) {
  const ref = useRef(null);
  const [k, setK] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const w = el.clientWidth || 68;
      const h = el.clientHeight || 95;
      setK(Math.min(w / 112, h / 157));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!card) return null;
  if (faceUrlOf(card)) return <FaceImg card={card} />;
  return (
    <div className="hsb-scaled" ref={ref}>
      <div className="hsb-scaled-in" style={{ transform: `scale(${k.toFixed(3)})` }}>
        <V5Card card={card} size="hand" noTip />
      </div>
    </div>
  );
}

/** 英雄头像框（头像 + 生命宝石 + 护甲 + 状态 + 技能徽章） */
function HeroPortrait({ p, side, heroId, isTarget, isHit, canAtk, onClick, extra, dragging }) {
  const meta = CLS_META[heroId] || CLS_META.blade;
  const hero = HEROES[heroId];
  const power = p.heroPower;
  const usable = side === 'player' && !p.heroPowerUsed && p.mana >= power.cost;
  const powerTipProps = tip((
    <div className="v5-tipsmall">
      <b>英雄技能 · {power.name}（{power.cost} 费）</b>
      <p><RichText text={power.text} /></p>
      {hero?.passive && <p className="dim">职业被动「{hero.passive.label}」：<RichText text={hero.passive.text} /></p>}
      <p className="dim">{side === 'player' ? (p.heroPowerUsed ? '本回合已使用' : usable ? '点击使用（可拖拽到目标）' : '法力水晶不足') : '对手每回合可支付 2 费使用一次'}</p>
    </div>
  ), { w: 300 });
  return (
    <div className={`hsb-hero-side ${side}`}>
      <div className={`hsb-portrait ${canAtk ? 'can-atk' : ''} ${isTarget ? 'is-target' : ''} ${isHit ? 'is-hit' : ''} ${dragging ? 'is-dragging' : ''}`}
        data-ref={`hero:${side}`}
        onPointerDown={(e) => { if (e.target.closest('.hsb-power')) return; extra?.onPortraitDown?.(e, { type: 'hero', side }); }}
        onClick={(e) => { e.stopPropagation(); onClick && onClick({ type: 'hero', side }); }}>
        <img src={heroArt(heroId)} alt={p.heroName} draggable={false} />
        <div className="hsb-hp" {...tip(<div className="v5-tipsmall"><b>生命 {p.hp}/{p.maxHp} · 护甲 {p.armor}</b><p>生命降到 0 即告负；护甲会优先吸收伤害。{p.status?.vuln > 0 ? '当前【易伤】：受到的伤害 +50%。' : ''}</p></div>)}><b>{p.hp}</b></div>
        {p.armor > 0 && <div className="hsb-armor" title="护甲">{p.armor}</div>}
        {p.heroAtk > 0 && <div className="hsb-atkbadge" title="英雄攻击力">{p.heroAtk}</div>}
      </div>
      <button
        type="button"
        className={`hsb-power ${usable ? 'usable' : ''} ${side !== 'player' ? 'foe' : ''} ${extra?.powerDragging ? 'is-dragging' : ''}`}
        {...powerTipProps}
        onPointerDown={(e) => { powerTipProps.onPointerDown?.(e); if (side === 'player' && usable && power.target) { e.stopPropagation(); extra?.onPowerDown?.(e); } }}
        onClick={(e) => { e.stopPropagation(); side === 'player' && extra?.onPower && extra.onPower(); }}
      >
        <Crest cls={heroId} type="minion" />
        <span className="hsb-power-cost">{power.cost}</span>
        <span className="hsb-power-name">{power.name}</span>
      </button>
    </div>
  );
}

function cardOfUnit(u) {
  return {
    cardId: u.cardId, upgraded: u.upgraded, name: u.name, cost: u.cost || 0, type: 'minion', atk: u.atk, hp: u.hp,
    kw: kwListOf(u), text: u.text || '', cls: u.cls, rarity: u.rarity, token: u.token, spellPower: u.spellPower || 0,
  };
}

function MinionToken({ u, side, selected, targetable, canAtk, isHit, onClick, onPointerDown, dragover, statusHidden }) {
  const kws = kwListOf(u);
  const cls = clsOf({ cls: u.cls, token: u.token });
  const fullHp = u.maxHp ?? u.hp;
  const pseudo = { ...cardOfUnit(u), cost: u.cost, status: u.status };
  const tipProps = tip(<CardDetail card={pseudo} />, { w: 300 });
  return (
    <div
      className={[
        'hsb-minion', selected ? 'is-selected' : '', targetable ? 'is-target' : '', canAtk ? 'can-atk' : '', isHit ? 'is-hit' : '',
        dragover ? 'is-dragover' : '',
        u.justPlayed ? 'sleep' : '', u.frozen ? 'frozen' : '', kws.includes('stealth') ? 'stealthed' : '',
        kws.includes('divineShield') ? 'has-shield' : '', kws.includes('poisonous') ? 'has-poison' : '',
        kws.includes('taunt') ? 'has-taunt' : '', u._poisoned ? 'poisoned' : '', kws.includes('reborn') ? 'has-reborn' : '', kws.includes('lifesteal') ? 'has-lifesteal' : '',
      ].filter(Boolean).join(' ')}
      data-ref={`minion:${side}:${u.uid}`}
      style={{ '--art': cardArtVar(pseudo) }}
      {...tipProps}
      onPointerDown={(e) => { tipProps.onPointerDown?.(e); onPointerDown && onPointerDown(e, u); }}
      onClick={(e) => { e.stopPropagation(); onClick && onClick(u); }}
    >
      {kws.includes('taunt') && <div className="hsb-taunt" />}
      <div className="hsb-kws">
        {kws.filter((k) => k !== 'taunt').slice(0, 3).map((k) => (
          <i key={k} className={`hsb-kw k-${k}`} {...tip(<div className="v5-tipsmall"><b>{KW_DESC[k]?.split('：')[0]}</b><p>{KW_DESC[k]?.split('：').slice(1).join('：')}</p></div>)}>{KW_DESC[k]?.slice(0, 2) || k}</i>
        ))}
      </div>
      {!statusHidden && u.status && Object.keys(u.status).filter((k) => (u.status[k] || 0) > 0).length > 0 && (
        <div className="hsb-statuses">
          {Object.entries(u.status).filter(([, v]) => v > 0).slice(0, 3).map(([k, v]) => (
            <span key={k} className="hsb-st" style={{ '--stc': STATUS_META[k]?.color }} {...tip(<div className="v5-tipsmall"><b>{STATUS_META[k]?.name} ×{v}</b><p>{STATUS_META[k]?.desc}</p></div>)}>{STATUS_META[k]?.icon}{v}</span>
          ))}
        </div>
      )}
      <div className={`hsb-atk ${u.atk > (u._origin?.atk ?? u.atk) ? 'buffed' : ''}`} title="攻击力">{u.atk}</div>
      <div className={`hsb-hp ${u.hp < fullHp ? 'hurt' : ''}`} title="生命值">{u.hp}</div>
      <div className="hsb-name">{u.name}</div>
      {canAtk && <div className="hsb-ready-ring" aria-hidden="true" />}
    </div>
  );
}

export default function V5Battle({ run, state, onFinish, onQuit = null }) {
  const [rev, setRev] = useState(0);
  const bump = useCallback(() => setRev((x) => x + 1), []);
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
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r };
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
            try { a = expertChooseAction(state, 'enemy', { rollouts: 2, candidates: 6, budgetMs: 160, maxTurns: 24, maxSteps: 260 }); } catch (err) { a = null; }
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
      if (state.winner) { addTimer(() => { busyRef.current = false; finishIfOver(); }, 700); return; }
      addTimer(step, 640);
    };
    addTimer(step, 700);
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
    const laneEl = el?.closest?.('.hsb-board.player');
    const handEl = el?.closest?.('.hsb-handbar');
    if (info?.kind === 'card') {
      const c = p.hand[info.index];
      if (c?.type === 'minion') {
        const laneTop = ar.top + ar.height * 0.015;
        const laneBottom = ar.top + ar.height * 0.82;
        if (!handEl && inArena && y >= laneTop && y <= laneBottom) {
          const laneNode = laneEl || document.querySelector('.hsb-board.player');
          let pos = 0;
          if (laneNode) {
            const cards = [...laneNode.querySelectorAll('.hsb-minion')];
            pos = cards.length;
            for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (x < r.left + r.width / 2) { pos = i; break; } }
          }
          return { key: refKey && keys?.has(refKey) ? refKey : null, lane: true, hand: false, pos, cx: x, cy: y };
        }
        if (handEl || y > ar.top + ar.height * 0.86) return { ...empty, hand: true };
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
    const moveGhostDom = (x, y) => {
      const g = document.getElementById('v5-drag-ghost');
      if (g) g.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -112%) scale(${pointerType === 'touch' ? 0.84 : 0.96}) rotate(-2deg)`;
      const a = document.getElementById('v5-drag-arrow');
      if (a) a.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${pointerType === 'touch' ? 1.15 : 1})`;
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (dragRafRef.current) { cancelAnimationFrame(dragRafRef.current); dragRafRef.current = 0; }
      window.__v5DragCleanup = null; window.__v5Dragging = false;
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

  // AI 代打：每 380ms 自动执行一个专家动作，直到结束回合；对手回合结束后自动继续
  useEffect(() => {
    if (!autoPlay || !myTurn || state.winner) return;
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled || busyRef.current || state.winner || state.active !== 'player') return;
      let a;
      try { a = expertChooseAction(state, 'player', { rollouts: 2, candidates: 6, budgetMs: 200, maxTurns: 28, maxSteps: 320 }); } catch (e) { a = { type: 'end' }; }
      if (cancelled) return;
      if (!a || a.type === 'end') { endTurn(); return; }
      try { execActions('player', [a]); } catch (e) { setAutoPlay(false); setAiToast('AI 代打中断：' + (e?.message || e)); return; }
      if (state.winner) { finishIfOver(); return; }
      if (state.active === 'enemy') { busyRef.current = true; bump(); runEnemyTurn(); }
      else bump();
    }, 380);
    return () => { cancelled = true; clearTimeout(t); };
  }, [autoPlay, rev, myTurn, state.winner]);

  useEffect(() => { if (state.winner && autoPlay) setAutoPlay(false); }, [state.winner]);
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

  const parseDragAttackerKey = (attacker) => (attacker.type === 'hero' ? 'hero:player' : `minion:player:${attacker.uid}`);

return (
    <div className={`hsb ${opponentTurn ? 'is-opp-turn' : 'is-my-turn'}`} onClick={blankClick}>
      {/* 棋盘背景（纯 CSS 重绘：石纹 + 金环纹章 + 光尘） */}
      <div className="hsb-arena" aria-hidden="true" />
      <div className="hsb-glow" aria-hidden="true" />
      <div className="hsb-motes" aria-hidden="true">
        {motes.map((m, i) => <i key={i} style={{ left: `${m.left}%`, top: `${m.top}%`, width: m.size, height: m.size, animationDelay: `${m.delay}s`, animationDuration: `${m.dur}s`, '--dx': `${(i % 5 - 2) * 14}px` }} />)}
      </div>

      {/* ---------------------------------------------------------------- 顶栏 */}
      <header className="hsb-top">
        <span className="hsb-act">第 {(run?.act ?? 0) + 1} 幕</span>
        <div className="hsb-loc"><b>{['樱落城', '幽狐林', '天守阁'][run?.act ?? 0]}</b><i>第 {run?.floor ?? 0} 层 · {board.name}</i></div>
        <button className="hsb-topbtn" onClick={(e) => { e.stopPropagation(); setShuffleSeed((x) => x + 1); setShowDeck(true); }}>🂠 牌组 <i>{run?.deck?.length ?? p.deck.length}</i></button>
        <button className="hsb-topbtn" onClick={(e) => { e.stopPropagation(); setAiOpen(true); }}>AI <i>{aiWin ? Math.round(aiWin.winrate * 100) + '%' : '—'}</i></button>
        {onQuit && <button className="hsb-topbtn danger" onClick={(e) => { e.stopPropagation(); onQuit(); }}>退出</button>}
      </header>

      {/* ---------------------------------------------------------------- 对手英雄 */}
      <section className="hsb-hero enemy">
        <HeroPortrait p={e} side="enemy" heroId={e.heroId} isTarget={canTarget('hero:enemy') || dragTargetKeys.has('hero:enemy')} isHit={hits.includes('hero:enemy')} canAtk={false} onClick={clickHero} dragging={false} />
        <div className="hsb-hero-meta">
          <div className="hsb-hero-name" {...tip(heroTipNode(e.heroId, e, 'enemy'), { w: 300 })}>{e.heroName}<span>{e.deck.length} 张牌库</span></div>
          <div className="hsb-opprow">
            <span className="hsb-oppcards"><i /><i /><i />{e.hand.length}</span>
            <div className="hsb-crystals">{Array.from({ length: 10 }).map((_, i) => <i key={i} className={`hsb-crystal ${i < e.mana ? 'full' : i < e.maxMana ? '' : 'locked'}`} />)}<span className="hsb-crystal-num">{e.mana}/{e.maxMana}</span></div>
          </div>
          <StatusRow p={e} side="enemy" />
          {!!e.secrets?.length && <div className="hsb-secrets">{e.secrets.map((s, i) => <span key={i} className="hsb-secret" {...tip(<div className="v5-tipsmall"><b>奥秘</b><p>对手的奥秘，触发前不可见。</p></div>)}>?</span>)}</div>}
        </div>
        <div className="hsb-hero-right">
          {e.weapon ? (
            <div className="hsb-weapon" {...tip(<div className="v5-tipsmall"><b>{e.weapon.name} {e.weapon.atk}/{e.weapon.dur}</b><p>对手英雄每次攻击消耗 1 点耐久并造成等量伤害。</p></div>)}>
              <Crest cls={e.heroId} type="weapon" /><b>{e.weapon.atk}</b><i>{e.weapon.dur}</i>
            </div>
          ) : <div className="hsb-empty-slot">武器</div>}
        </div>
      </section>

      {/* ---------------------------------------------------------------- 对手战场 */}
      <section className="hsb-board enemy" data-lane="enemy">
        {e.board.map((u) => {
          const key = `minion:enemy:${u.uid}`;
          return (
            <MinionToken key={u.uid} u={u} side="enemy" targetable={canTarget(key) || dragTargetKeys.has(key)} dragover={drag?.overKey === key} isHit={hits.includes(key)}
              onClick={(m) => clickMinion(m, 'enemy')} />
          );
        })}
        {!e.board.length && <div className="hsb-board-empty">对手场上没有随从</div>}
      </section>

      {/* ---------------------------------------------------------------- 中线 */}
      <div className="hsb-mid">
        <span key={`${state.active}-${state.turn}-${state.winner || ''}`} className={`hsb-turn ${opponentTurn ? 'foe' : ''}`}>
          {state.winner ? '对决结束' : opponentTurn ? `${bossName} 的回合…` : '你的回合'}
        </span>
      </div>

      {/* ---------------------------------------------------------------- 己方战场 */}
      <section className="hsb-board player" data-lane="player">
        {p.board.map((u) => {
          const key = `minion:player:${u.uid}`;
          const canAtk = attackerKeys.has(key);
          const isSelAtk = sel?.kind === 'atk' && sel.attacker.type === 'minion' && sel.attacker.uid === u.uid;
          const isDragAtk = drag?.kind === 'atk' && drag.attacker.type === 'minion' && drag.attacker.uid === u.uid;
          return (
            <MinionToken key={u.uid} u={u} side="player" targetable={canTarget(key) || dragTargetKeys.has(key)} dragover={drag?.overKey === key} isHit={hits.includes(key)} canAtk={canAtk && !sel} selected={isSelAtk || isDragAtk}
              onClick={(m) => clickMinion(m, 'player')}
              onPointerDown={(ev, m) => { if (myTurn && !sel && attackerKeys.has(key)) beginDrag(ev, { kind: 'atk', attacker: { type: 'minion', uid: u.uid } }); }} />
          );
        })}
        {!p.board.length && <div className="hsb-board-empty">{drag?.kind === 'card' ? '松手召唤到这个位置' : '拖拽手牌到场上的任意位置召唤随从'}</div>}
      </section>

      {/* ---------------------------------------------------------------- 己方英雄 */}
      <section className="hsb-hero player">
        <HeroPortrait p={p} side="player" heroId={p.heroId} isTarget={false} isHit={hits.includes('hero:player')}
          canAtk={attackerKeys.has('hero:player') && !sel} onClick={clickHero}
          dragging={drag?.kind === 'atk' && drag.attacker?.type === 'hero'}
          extra={{
            onPower: clickPower,
            onPowerDown: (ev) => { if (myTurn && !sel) beginDrag(ev, { kind: 'power' }); },
            onPortraitDown: (ev) => { if (myTurn && !sel && attackerKeys.has('hero:player')) beginDrag(ev, { kind: 'atk', attacker: { type: 'hero', side: 'player' } }); },
            powerDragging: drag?.kind === 'power',
          }} />
        <div className="hsb-hero-meta">
          <div className="hsb-hero-name" {...tip(heroTipNode(p.heroId, p, 'player'), { w: 300 })}>{p.heroName}<span>{p.deck.length} 张牌库</span></div>
          <div className="hsb-crystals">{Array.from({ length: 10 }).map((_, i) => <i key={i} className={`hsb-crystal ${i < p.mana ? 'full' : i < p.maxMana ? '' : 'locked'} ${i >= p.maxMana - (p.locked || 0) && i < p.maxMana && i >= p.mana ? 'over' : ''}`} />)}<span className="hsb-crystal-num">{p.mana}/{p.maxMana}</span></div>
          <StatusRow p={p} side="player" />
          {!!p.secrets?.length && <div className="hsb-secrets">{p.secrets.map((s, i) => <span key={i} className="hsb-secret" {...tip(<div className="v5-tipsmall"><b>你的奥秘：{s.name || '奥秘'}</b><p>{s.text || '对手触发其条件时生效。'}</p></div>)}>✦</span>)}</div>}
        </div>
        <div className="hsb-hero-right">
          {p.weapon ? (
            <div className={`hsb-weapon ${attackerKeys.has('hero:player') && !sel ? 'can-atk' : ''}`}
              {...tip(<div className="v5-tipsmall"><b>{p.weapon.name} {p.weapon.atk}/{p.weapon.dur}</b><p>拖拽武器或英雄头像到目标即可用英雄攻击（每回合 1 次，消耗 1 点耐久）。</p></div>, { onPointerDown: (ev) => { if (myTurn && !sel && attackerKeys.has('hero:player')) beginDrag(ev, { kind: 'atk', attacker: { type: 'hero', side: 'player' } }); } })}
              onClick={(ev) => { ev.stopPropagation(); if (suppressClick.current) return; if (!sel && attackerKeys.has('hero:player')) pickAttacker({ type: 'hero', side: 'player' }); }}>
              <Crest cls={p.heroId} type="weapon" /><b>{p.weapon.atk}</b><i>{p.weapon.dur}</i>
            </div>
          ) : <div className="hsb-empty-slot">武器</div>}
        </div>
      </section>

      {/* ---------------------------------------------------------------- 手牌 + 法力 + 结束回合 */}
      <div className="hsb-hand">
        <div className="hsb-hand-left">
          <ManaCrystals p={p} />
          {p.overload > 0 && <span className="hsb-crystal-num" style={{ color: '#ffcf7a' }}>过载 {p.overload}</span>}
          <div className="hsb-deck" onClick={(e) => { e.stopPropagation(); setShuffleSeed((x) => x + 1); setShowDeck(true); }} {...tip(<div className="v5-tipsmall"><b>牌库剩余 {p.deck.length} 张</b><p>点击查看完整牌组（战斗中乱序）。</p></div>)}>
            <span className="hsb-deckstack"><i /><i /><i /></span><span>{p.deck.length}</span>
          </div>
          {p.location && p.location.dur > 0 && (
            <button type="button" className="hsb-topbtn" style={{ borderColor: 'rgba(160,220,255,.45)' }} title={p.location.text || ''}
              onClick={(ev) => {
                ev.stopPropagation();
                if (!myTurn) return;
                if (p.location.cost > p.mana) { shake('法力水晶不足'); return; }
                if (p.location.target) { const tg = targetsFor(state, 'player', p.location.target); if (!tg.length) { shake('地标没有合法目标'); return; } setSel({ kind: 'location' }); setHint('请选择地标的目标'); }
                else playerAct({ type: 'location' });
              }}>地标 {p.location.dur}</button>
          )}
        </div>

        <div className="hsb-handbar">
          <div className={`hsb-hand-inner ${myTurn ? 'is-turn' : ''}`} data-n={p.hand.length}>
            {p.hand.map((c, i) => {
              const hasTarget = !c.target || targetsFor(state, 'player', c.target).length > 0;
              const costNow = effCost(c);
              const playable = myTurn && costNow <= p.mana && !(c.type === 'minion' && p.board.length >= 7) && hasTarget;
              const shownCard = costNow !== c.cost ? { ...c, displayCost: costNow } : c;
              const selected = sel?.kind === 'hand' && sel.index === i;
              const isDragSrc = drag?.kind === 'card' && drag.index === i;
              const n = p.hand.length;
              const mid = (n - 1) / 2;
              const off = i - mid;
              const ov = n >= 10 ? -34 : n >= 8 ? -26 : n >= 7 ? -20 : n >= 6 ? -14 : n >= 5 ? -8 : -3;
              return (
                <div key={c.uid} className={`hsb-hcard ${selected ? 'sel' : ''} ${playable ? 'playable' : 'dim'} ${isDragSrc ? 'dragsrc' : ''}`}
                  style={{ '--i': off, '--ov': `${ov}px`, zIndex: selected ? 90 : isDragSrc ? 95 : 30 + i, '--rot': `${off * Math.min(1.7, 9 / Math.max(1, n))}deg`, '--ty': `${-Math.abs(off) * Math.min(3, 10 / Math.max(1, n))}px` }}
                  {...tip(<CardDetail card={shownCard} />, { w: 300 })}
                  onPointerDown={(e) => { if (!suppressClick.current) beginDrag(e, { kind: 'card', index: i }); }}
                  onPointerUp={() => { hideTip(); }}
                  onContextMenu={(ev) => { ev.preventDefault(); setSel(null); }}>
                  <CardVisual card={shownCard} />
                  {costNow !== c.cost && <span className="hsb-hcostmod">{costNow}</span>}
                </div>
              );
            })}
          </div>
        </div>

        <div className="hsb-hand-right">
          <button type="button" className={`hsb-endbtn ${myTurn ? 'ready' : ''} ${opponentTurn ? 'pass' : ''}`} disabled={!myTurn} onClick={(ev) => { ev.stopPropagation(); endTurn(); }}>
            {myTurn ? '结束回合' : opponentTurn ? '对手行动中' : '…'}
          </button>
        </div>
      </div>

      {/* 战报按钮 */}
      <button type="button" className={`hsb-logbtn ${logOpen ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setLogOpen((x) => !x); }}
        {...tip(<div className="v5-tipsmall"><b>战报</b><p>查看本局出牌、攻击、伤害与回合记录。</p></div>)}>
        <span style={{ fontSize: 13 }}>📜</span><span>战报</span>
      </button>

      {/* 毒/状态飘字、斩击 */}
      <div className="hsb-floats">
        {floats.map((f) => <div key={f.id} className={`hsb-float ${f.kind}`} style={{ left: f.x, top: f.y }}>{f.text}</div>)}
        {slash && <div className="v5-slash" style={{ left: slash.x, top: slash.y, width: slash.len, transform: `rotate(${slash.ang}deg)` }} />}
      </div>

      {/* 发现：三选一结果展示 */}
      {discover && (
        <div className={`hsb-discover ${discover.side === 'enemy' ? 'foe' : ''}`}>
          <div className="hsb-discover-title">发现</div>
          <div className="hsb-discover-row">
            {discover.options.map((id) => {
              const cd = V5_CARDS[id];
              return (
                <div key={id} className={`hsb-discover-card ${id === discover.picked ? 'picked' : ''}`}>
                  <b>{cd?.cost ?? ''}</b>
                  <span>{cd?.name || id}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 对手出牌大图展示 */}
      {reveal && (
        <div className={`hsb-reveal ${reveal.side}`} key={reveal.id}>
          <div className="hsb-reveal-card"><CardVisual card={reveal.card} /></div>
          <div className="hsb-reveal-name">{reveal.side === 'enemy' ? '对手打出' : '你打出'} · {reveal.card.name}</div>
        </div>
      )}
      {burst && <div className={`hsb-burst ${burst.side}`} key={burst.id}><span>{burst.text}</span></div>}

      {/* 提示条 */}
      {(hint || targetKindLabel) && <div className="hsb-hint">{hint || targetKindLabel}{targetKindLabel && !hint && <button onClick={() => setSel(null)}>取消</button>}</div>}

      {/* 交易按钮 */}
      {myTurn && sel?.kind === 'hand' && p.hand[sel.index]?.tradeable && p.mana >= 1 && (
        <button type="button" className="hsb-hint" style={{ bottom: 196, background: 'rgba(20,30,45,.95)', cursor: 'pointer' }}
          onClick={(ev) => { ev.stopPropagation(); const idx = sel.index; setSel(null); playerAct({ type: 'trade', handIndex: idx }); }}>
          交易「{p.hand[sel.index].name}」（1 费，换一张牌）
        </button>
      )}

      {/* 药水栏 */}
      {potions.length > 0 && (
        <div className="hsb-potions">
          {[0, 1, 2, 3].slice(0, Math.max(3, potions.length)).map((i) => {
            const id = potions[i];
            const pot = id ? POTIONS[id] : null;
            const pTip = pot
              ? <div className="v5-tipsmall"><b>药水 · {pot.name}</b><p>{pot.text}</p><p className="dim">{myTurn ? '点击或拖拽到目标使用（不消耗法力）' : ''}</p></div>
              : <div className="v5-tipsmall"><b>空药水栏</b><p>可在商店购买药水，或在战斗奖励中获得。</p></div>;
            return (
              <button key={i} type="button" className={`v5-potion ${pot ? 'has' : ''} ${sel?.kind === 'potion' && sel.index === i ? 'is-selected' : ''}`}
                {...tip(pTip, { onPointerDown: (ev) => { if (myTurn && pot && !sel && pot.target) beginDrag(ev, { kind: 'potion', index: i }); } })}
                onClick={(ev) => { ev.stopPropagation(); if (suppressClick.current) { suppressClick.current = false; return; } if (pot) clickPotion(i); }}>
                <span className="v5-potion-bottle">{pot ? '⚗' : ''}</span>
                {pot && <span className="v5-potion-name">{pot.name.slice(0, 2)}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* 拖拽幽灵 */}
      {drag && drag.kind === 'card' && p.hand[drag.index] && (
        <div className="hsb-ghost" id="v5-drag-ghost" style={{ transform: `translate3d(${dragPosRef.current.x}px, ${dragPosRef.current.y}px, 0) translate(-50%, -112%) scale(.9) rotate(-3deg)` }}>
          <CardVisual card={p.hand[drag.index]} />
          <span className="v5-drag-tip">{drag.lane ? '松手召唤' : drag.overKey ? '松手选中目标' : '拖到战场或目标上'}</span>
        </div>
      )}
      {drag && drag.kind === 'atk' && (
        <div className="hsb-arrow" id="v5-drag-arrow" style={{ transform: `translate3d(${dragPosRef.current.x}px, ${dragPosRef.current.y}px, 0)` }}><span>⚔</span></div>
      )}
      {drag && (drag.kind === 'power' || drag.kind === 'potion') && (
        <div className="hsb-arrow" id="v5-drag-arrow" style={{ transform: `translate3d(${dragPosRef.current.x}px, ${dragPosRef.current.y}px, 0)` }}><span>{drag.kind === 'power' ? '✦' : '⚗'}</span></div>
      )}

      {/* AI 面板 */}
      {aiOpen && (
        <div className="hsb-ai-modal" onClick={(ev) => { ev.stopPropagation(); setAiOpen(false); }}>
          <div className="hsb-ai-sheet" onClick={(ev) => ev.stopPropagation()}>
            <div className="hsb-ai-sheet-head">专家 AI · 实时分析 <button onClick={() => setAiOpen(false)}>×</button></div>
            <div className="hsb-ai-sheet-win">
              <span>当前胜率</span>
              <div className="hsb-ai-bar"><i style={{ width: `${Math.round((aiWin?.winrate ?? 0.5) * 100)}%` }} /></div>
              <b>{aiWin ? `${Math.round(aiWin.winrate * 100)}%` : '—'}</b>
            </div>
            <div className="hsb-ai-sheet-hint">{state.winner ? '对局结束' : opponentTurn ? '等待对手行动…' : autoPlay ? 'AI 正在代打…' : (aiHint || '正在分析最优打法…')}</div>
            <button type="button" className={`hsb-ai-auto ${autoPlay ? 'on' : ''}`} disabled={!!state.winner} onClick={toggleAuto}>{autoPlay ? '⏸ 停止代打' : '▶ 让 AI 代打'}</button>
            <p className="hsb-ai-sheet-note">模型：{EXPERT_META?.generations ?? '—'} 代隐藏信息自对弈 · {EXPERT_META?.samples ?? 0} 个局面样本 · 16 维公开信息评估 + 未知区域信念采样推演{EXPERT_META?.unknownOpponentEval ? ` · 未见牌组真实胜率 ${Math.round((EXPERT_META.unknownOpponentEval.trueSkillUnseenWinrate ?? 0) * 100)}%` : ''}。</p>
            {aiToast && <div className="hsb-ai-sheet-note">{aiToast}</div>}
          </div>
        </div>
      )}

      {/* 抉择弹窗 */}
      {choice && p.hand[choice.index] && (
        <div className="v5-modal-mask" onClick={(ev) => { ev.stopPropagation(); setChoice(null); }}>
          <div className="v5-modal v5-choice-modal" onClick={(ev) => ev.stopPropagation()}>
            <div className="v5-modal-head">
              <span>抉择 · {p.hand[choice.index].name}</span>
              <button className="v5-log-close" onClick={() => setChoice(null)}>×</button>
            </div>
            <div className="v5-choice-options">
              {p.hand[choice.index].chooseOne.map((opt, oi) => (
                <button key={oi} className="v5-choice-opt" onClick={() => {
                  const ch = choice; setChoice(null);
                  const cc = p.hand[ch.index]; if (!cc) return;
                  if (cc.target) { setSel({ kind: 'hand', index: ch.index, option: oi }); setHint('请选择「' + cc.name + '」的目标'); }
                  else { const a = { type: 'play', handIndex: ch.index, option: oi }; if (ch.pos != null) a.pos = ch.pos; playerAct(a); }
                }}>
                  <b>选项 {oi + 1}</b>
                  <span>{opt.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 战报 */}
      {logOpen && (
        <div className="hsb-logpanel" onClick={(ev) => ev.stopPropagation()}>
          <div className="hsb-logpanel-head">战报 <button onClick={() => setLogOpen(false)}>×</button></div>
          <div className="hsb-logpanel-body">
            {log.slice().reverse().map((l, i) => <div key={i} className="hsb-logline">{l}</div>)}
            {!log.length && <div className="hsb-logline dim">战斗刚刚开始。</div>}
          </div>
        </div>
      )}

      {/* 牌组一览（战斗中乱序） */}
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
              {!deckShuffled.length && <div className="hsb-logline dim">牌组为空。</div>}
            </div>
          </div>
        </div>
      )}

      {/* 胜负 */}
      {state.winner && (
        <div className={`hsb-result ${state.winner === 'player' ? 'win' : 'lose'}`}>
          <b>{state.winner === 'player' ? '胜 利' : state.winner === 'draw' ? '平 局' : '败 北'}</b>
        </div>
      )}
    </div>
  );
}




