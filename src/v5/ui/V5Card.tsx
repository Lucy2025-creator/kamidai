// @ts-nocheck
// KAMIDAI v5.1 · 炉石式卡牌组件（立绘视差 / 富文本关键词 / 重新设计的费用与攻血显示；纯 CSS+SVG）
import React, { useRef } from 'react';
import { CLS_META, clsOf, kwListOf, RARITY_META, TYPE_NAME, artOf, artPos, richTextOf, KW_DESC, STATUS_META, faceUrlOf, faceUrlHdOf } from './meta.js';
import { SET_NAMES } from '../hs-card-index.js';
import { tip } from './Tips.tsx';

function hashOf(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0); }

/** 职业纹章（64x64 线稿），通过 currentColor 上色 */
export function Crest({ cls = 'neutral', type = 'minion' }) {
  const e = CLS_META[cls]?.emblem || 'cloud';
  if (type === 'weapon') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <path d="M50 6 L58 14 L28 44 L22 46 L24 40 Z" fill="currentColor" opacity=".92" />
        <path d="M20 36 l8 8 l-4 4 l-8 -8 z" fill="currentColor" opacity=".75" />
        <path d="M12 52 l8 -8 l4 4 l-8 8 z" fill="currentColor" opacity=".8" />
        <path d="M6 56 l6 -4 l2 2 l-4 6 z" fill="currentColor" />
      </svg>
    );
  }
  if (type === 'spell') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <circle cx="32" cy="32" r="26" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" opacity=".8" />
        <circle cx="32" cy="32" r="19" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".55" />
        {Array.from({ length: 8 }).map((_, i) => { const a = (i * Math.PI) / 4; return <circle key={i} cx={32 + Math.cos(a) * 26} cy={32 + Math.sin(a) * 26} r="2.2" fill="currentColor" />; })}
        {e === 'torii' && <path d="M18 24 h28 v4 h-28 z M22 28 h4 v18 h-4 z M38 28 h4 v18 h-4 z M16 22 h32 v3 h-32 z" fill="currentColor" />}
        {e === 'katana' && <path d="M44 18 L50 10 L54 14 L46 24 L24 46 L18 40 Z M16 44 l6 6 l-6 2 z" fill="currentColor" />}
        {e === 'oni' && <path d="M32 16 c10 0 16 8 16 18 c0 10 -8 16 -16 16 c-8 0 -16 -6 -16 -16 c0 -10 6 -18 16 -18 z M22 30 l8 3 l-8 3 z M42 30 l-8 3 l8 3 z M28 44 h8 l-4 4 z" fill="currentColor" fillRule="evenodd" />}
        {e === 'star' && <path d="M32 12 L37 27 L52 27 L40 36 L45 51 L32 42 L19 51 L24 36 L12 27 L27 27 Z" fill="currentColor" />}
        {e === 'shuriken' && <path d="M32 8 L37 27 L56 32 L37 37 L32 56 L27 37 L8 32 L27 27 Z" fill="currentColor" />}
        {e === 'cloud' && <path d="M18 38 c-6 0 -8 -8 -2 -11 c0 -8 12 -10 15 -4 c6 -6 18 -2 16 8 c6 1 6 9 0 9 h-29 z" fill="currentColor" />}
      </svg>
    );
  }
  if (e === 'katana') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <path d="M12 52 L48 14 L54 10 L50 16 L14 54 Z" fill="currentColor" opacity=".95" />
        <path d="M50 8 L58 12 L56 18 L48 14 Z" fill="currentColor" />
        <path d="M16 52 l6 6 l-4 4 l-6 -6 z" fill="currentColor" opacity=".8" />
      </svg>
    );
  }
  if (e === 'torii') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <path d="M8 16 c16 -5 32 -5 48 0 l-2 5 c-15 -4 -29 -4 -44 0 z" fill="currentColor" />
        <rect x="14" y="24" width="36" height="5" rx="1" fill="currentColor" />
        <rect x="18" y="29" width="6" height="26" rx="1" fill="currentColor" />
        <rect x="40" y="29" width="6" height="26" rx="1" fill="currentColor" />
        <rect x="30" y="29" width="4" height="14" fill="currentColor" opacity=".7" />
      </svg>
    );
  }
  if (e === 'oni') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <path d="M14 22 c-2 -10 2 -14 6 -16 c-1 6 3 10 8 12 z M50 22 c2 -10 -2 -14 -6 -16 c1 6 -3 10 -8 12 z" fill="currentColor" />
        <path d="M32 16 c11 0 18 9 18 20 c0 11 -9 18 -18 18 c-9 0 -18 -7 -18 -18 c0 -11 7 -20 18 -20 z M21 31 l10 4 l-10 4 z M43 31 l-10 4 l10 4 z M27 46 h10 l-5 5 z" fill="currentColor" fillRule="evenodd" />
      </svg>
    );
  }
  if (e === 'star') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <circle cx="32" cy="32" r="27" fill="none" stroke="currentColor" strokeWidth="2.2" opacity=".85" />
        <path d="M32 10 L38 26 L55 26 L41 36 L46 52 L32 42 L18 52 L23 36 L9 26 L26 26 Z" fill="currentColor" />
        <circle cx="32" cy="32" r="4.5" fill="#1a1640" opacity=".7" />
      </svg>
    );
  }
  if (e === 'shuriken') {
    return (
      <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
        <path d="M32 6 L38 26 L58 32 L38 38 L32 58 L26 38 L6 32 L26 26 Z" fill="currentColor" />
        <circle cx="32" cy="32" r="6" fill="none" stroke="currentColor" strokeWidth="2.4" opacity=".65" />
      </svg>
    );
  }
  // ---- 炉石 11 职业纹章
  if (e === 'sword') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M50 8 L56 14 L28 44 L20 48 L22 40 Z" fill="currentColor" /><path d="M14 42 l8 8 M10 50 l6 -2 l4 4 l-2 6 z" stroke="currentColor" strokeWidth="4" strokeLinecap="round" fill="none" /></svg>);
  if (e === 'shield') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M32 6 L54 14 V32 C54 46 44 54 32 58 C20 54 10 46 10 32 V14 Z" fill="currentColor" /><path d="M32 16 V48 M20 28 H44" stroke="#1c1408" strokeWidth="4" strokeLinecap="round" opacity=".75" /></svg>);
  if (e === 'light') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><circle cx="32" cy="32" r="11" fill="currentColor" />{Array.from({ length: 8 }).map((_, i) => { const a = (i * Math.PI) / 4; return <path key={i} d={`M${32 + Math.cos(a) * 17} ${32 + Math.sin(a) * 17} L${32 + Math.cos(a) * 27} ${32 + Math.sin(a) * 27}`} stroke="currentColor" strokeWidth="4" strokeLinecap="round" />; })}</svg>);
  if (e === 'skull') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M32 8 C18 8 12 19 12 30 C12 38 17 43 22 46 V54 H42 V46 C47 43 52 38 52 30 C52 19 46 8 32 8 Z" fill="currentColor" /><circle cx="24" cy="31" r="5" fill="#0a1f2a" /><circle cx="40" cy="31" r="5" fill="#0a1f2a" /><path d="M32 36 l-4 8 h8 z" fill="#0a1f2a" /><path d="M26 54 v-6 M32 54 v-6 M38 54 v-6" stroke="currentColor" strokeWidth="3" /></svg>);
  if (e === 'eye') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M6 32 C16 16 48 16 58 32 C48 48 16 48 6 32 Z" fill="currentColor" /><circle cx="32" cy="32" r="10" fill="#1e0f2a" /><path d="M32 22 C35 28 35 36 32 42 C29 36 29 28 32 22 Z" fill="currentColor" /><path d="M12 12 l6 12 M52 12 l-6 12" stroke="currentColor" strokeWidth="4" strokeLinecap="round" /></svg>);
  if (e === 'claw') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M10 14 C24 24 34 40 38 58 C30 44 20 30 8 22 Z M26 8 C38 22 46 40 48 58 C42 42 34 26 22 14 Z M44 10 C52 24 56 40 56 56 C54 42 48 26 40 16 Z" fill="currentColor" /></svg>);
  if (e === 'frost') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">{Array.from({ length: 3 }).map((_, i) => { const a = (i * Math.PI) / 3; const x1 = 32 - Math.cos(a) * 24, y1 = 32 - Math.sin(a) * 24, x2 = 32 + Math.cos(a) * 24, y2 = 32 + Math.sin(a) * 24; return <g key={i}><path d={`M${x1} ${y1} L${x2} ${y2}`} stroke="currentColor" strokeWidth="4" strokeLinecap="round" /><path d={`M${x2} ${y2} l-8 -5 M${x2} ${y2} l-8 5 M${x1} ${y1} l8 -5 M${x1} ${y1} l8 5`} stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></g>; })}</svg>);
  if (e === 'totem') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><rect x="18" y="10" width="28" height="44" rx="6" fill="currentColor" /><path d="M14 24 H8 M50 24 H56 M14 40 H8 M50 40 H56" stroke="currentColor" strokeWidth="5" strokeLinecap="round" /><circle cx="26" cy="24" r="4" fill="#0c1a33" /><circle cx="38" cy="24" r="4" fill="#0c1a33" /><path d="M25 38 H39 M25 44 H39" stroke="#0c1a33" strokeWidth="3" strokeLinecap="round" /></svg>);
  if (e === 'dagger') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M32 4 L40 20 L36 22 L36 40 L28 40 L28 22 L24 20 Z" fill="currentColor" /><rect x="18" y="40" width="28" height="5" rx="2" fill="currentColor" /><rect x="28" y="45" width="8" height="15" rx="3" fill="currentColor" opacity=".85" /></svg>);
  if (e === 'bow') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M22 6 C50 16 50 48 22 58" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" /><path d="M22 6 L22 58" stroke="currentColor" strokeWidth="2.4" /><path d="M10 32 H56 M50 26 L58 32 L50 38" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>);
  if (e === 'leaf') return (<svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true"><path d="M10 54 C10 26 28 10 56 8 C54 36 38 54 10 54 Z" fill="currentColor" /><path d="M10 54 C24 42 38 28 52 12" stroke="#2e1a08" strokeWidth="3" strokeLinecap="round" fill="none" /></svg>);
  return (
    <svg viewBox="0 0 64 64" className="v5-crest" aria-hidden="true">
      <path d="M16 40 c-7 0 -9 -9 -3 -13 c0 -9 13 -11 17 -4 c7 -6 20 -1 18 9 c7 1 7 9 1 9 h-33 z" fill="currentColor" />
      <path d="M24 44 h20 v3 h-20 z M28 49 h12 v3 h-12 z" fill="currentColor" opacity=".7" />
    </svg>
  );
}

/** 真实卡面（本地打包）：优先高清 384px，失败回退 128px，最终回退到文字+通用立绘 */
export function CardFace({ src, hdSrc, onState }) {
  const [stage, setStage] = React.useState(0);
  const url = stage === 0 && hdSrc ? hdSrc : src;
  if (!url) return null;
  return (
    <img
      className="v5card-face"
      src={url}
      alt=""
      loading="eager"
      decoding="async"
      draggable={false}
      onLoad={(e) => { const host = e.currentTarget.closest('.v5card'); if (host) host.classList.add('has-face'); onState && onState(true); }}
      onError={(e) => {
        if (stage === 0 && hdSrc) { setStage(1); return; }
        e.currentTarget.style.display = 'none'; onState && onState(false);
      }}
    />
  );
}

/** 关键词 / 状态高亮富文本 */
export function RichText({ text, small = false }) {
  const parts = richTextOf(text);
  return parts.map((p, i) => p.k ? <b key={i} className={`v5-rich-kw ${small ? 'sm' : ''}`} data-kw={p.k}>{p.k}</b> : <span key={i}>{p.t}</span>);
}

/** 符文显示（死亡骑士：鲜血 / 冰霜 / 邪能） */
export function RuneRow({ runes, compact = false }) {
  if (!runes) return null;
  const items = [['blood', '鲜血', '🩸'], ['frost', '冰霜', '❄'], ['unholy', '邪能', '☠']].filter(([k]) => runes[k] > 0);
  if (!items.length) return null;
  return <span className={`v5-runes ${compact ? 'sm' : ''}`}>{items.map(([k, label, icon]) => <i key={k} className={`rune-${k}`} title={`${label}符文 ×${runes[k]}`}>{icon}{runes[k] > 1 ? runes[k] : ''}</i>)}</span>;
}

/** 卡牌详情提示（全局悬浮 / 长按使用）：完整卡牌（真实卡面或完整回退卡面）+ 文字与关键词说明 */
export function CardDetail({ card }) {
  if (!card) return null;
  const cls = clsOf(card);
  const meta = CLS_META[cls] || CLS_META.neutral;
  const rar = RARITY_META[card.rarity || 'common'] || RARITY_META.common;
  const kws = [...new Set([...kwListOf(card), ...(card.spellPower ? ['spellDamage'] : []), ...(card.combo?.length ? ['combo'] : []), ...(card.overload ? ['overload'] : []), ...(card.magnetic ? ['magnetic'] : []), ...(card.tradeable ? ['tradeable'] : []), ...(card.hero?.power ? ['heroPower'] : [])])];
  const extraKw = kws.map((k) => KW_DESC[k] || (k === 'heroPower' && card.hero?.power ? `英雄技能「${card.hero.power.name}」（${card.hero.power.cost}费）：${card.hero.power.text || ''}` : '')).filter(Boolean);
  if (card.hero?.power) extraKw.unshift(`变身：获得${card.armor ?? 5}点护甲，英雄技能变为「${card.hero.power.name}」（${card.hero.power.cost}费）：${card.hero.power.text || ''}`);
  if (card.quest) extraKw.unshift(`任务：${card.quest.text || card.text}${card.quest.reward?.length ? '（完成后获得奖励）' : ''}`);
  if (card.chooseOne?.length) extraKw.unshift('抉择：从以下选项中选择其一——' + card.chooseOne.map((o, i) => `${i + 1}. ${o.name}`).join('；'));
  if (card.location) extraKw.unshift(`地标：可点击使用${card.location.dur || card.dur || 2}次，每次使用后失去1点耐久。`);
  const statusKws = [];
  const re = /【([^】]+)】/g; let m; const s = card.text || '';
  while ((m = re.exec(s))) { if (STATUS_META[m[1]] && !statusKws.includes(m[1])) statusKws.push(m[1]); }
  return (
    <div className="v5-tipcard" style={{ '--cls': meta.color, '--rar': rar.color }}>
      <div className="v5-tipcard-head">
        <b>{card.name}</b>
        <span className="v5-tipcard-meta">{TYPE_NAME[card.type] || '卡牌'} · {rar.name}{card.set ? ` · ${(SET_NAMES || {})[card.set] || card.set}` : ''}{card.token ? ' · 衍生' : ''}{card.upgraded ? ' · 已升级' : ''}</span>
      </div>
      <div className="v5-tipcard-full" aria-hidden="true"><V5Card card={card} size="reward" noTip /></div>
      <div className="v5-tipcard-body">
        <div className="v5-tipcard-info">
          <div className="v5-tipcard-text"><RichText text={card.text || '（没有特殊效果）'} /></div>
          {card.runes && <div className="v5-tipcard-stats"><span>符文 <RuneRow runes={card.runes} /></span><span>上限：红/蓝/绿各 3 个</span></div>}
          {card.type !== 'spell' && (
            <div className="v5-tipcard-stats">
              <span>费用 <b>{card.cost}</b></span>
              {(card.type === 'minion' || card.type === 'weapon') && <span>攻击 <b>{card.atk}</b></span>}
              {(card.type === 'minion' || card.type === 'weapon' || card.type === 'location') && <span>{card.type === 'minion' ? '生命' : '耐久'} <b>{card.type === 'minion' ? card.hp : (card.dur ?? card.location?.dur ?? card.hp)}</b></span>}
              {card.type === 'hero' && <span>护甲 <b>{card.armor ?? 5}</b></span>}
            </div>
          )}
        </div>
      </div>
      {(extraKw.length > 0 || statusKws.length > 0) && (
        <div className="v5-tipcard-kws">
          {extraKw.map((d, i) => <p key={i}>{d}</p>)}
          {statusKws.map((k) => <p key={k}><b>{STATUS_META[k].name}：</b>{STATUS_META[k].desc}</p>)}
        </div>
      )}
    </div>
  );
}

/**
 * 卡牌视图
 * @param card 手牌/牌库/奖励卡对象
 * @param size hand / reward / shop / pick / mini / modal
 */
export function V5Card({ card, size = 'hand', onClick, onContextMenu, playable = true, selected = false, dim = false, targetable = false, className = '', title = '', noTip = false, dragging = false }) {
  const ref = useRef(null);
  if (!card) return null;
  const cls = clsOf(card);
  const meta = CLS_META[cls] || CLS_META.neutral;
  const type = card.type || 'minion';
  const rar = RARITY_META[card.rarity || 'common'] || RARITY_META.common;
  const kws = kwListOf(card);
  const seed = hashOf((card.cardId || 'x') + (card.upgraded ? '+' : ''));
  const hue = (seed % 5) * 14 - 28;
  const isTaunt = kws.includes('taunt');
  const top = card.atk;
  const isMinion = type === 'minion';
  const isWeapon = type === 'weapon';
  const isLocation = type === 'location';
  const isHero = type === 'hero';
  const bottom = isWeapon || isLocation ? (card.dur ?? card.location?.dur ?? 1) : card.hp;
  const tipProps = noTip ? {} : tip(<CardDetail card={card} />, { w: 300 });
  const onMove = (e) => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
    const my = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
    el.style.setProperty('--mx', mx.toFixed(3));
    el.style.setProperty('--my', my.toFixed(3));
    tipProps.onMouseMove?.(e);
  };
  const onLeave = (e) => { const el = ref.current; if (el) { el.style.setProperty('--mx', '0'); el.style.setProperty('--my', '0'); } tipProps.onMouseLeave?.(e); };
  return (
    <div
      ref={ref}
      className={[
        'v5card', `sz-${size}`, `cls-${cls}`, `type-${type}`, `rz-${card.rarity || 'common'}`,
        card.upgraded ? 'is-up' : '', selected ? 'is-selected' : '', dim ? 'is-dim' : '',
        playable ? '' : 'is-unplayable', targetable ? 'is-targetable' : '',
        isTaunt ? 'has-taunt' : '', card.token ? 'is-token' : '', card.overload ? 'has-overload' : '', card.combo?.length ? 'has-combo' : '', dragging ? 'is-dragging' : '', className,
      ].filter(Boolean).join(' ')}
      style={{ '--cls': meta.color, '--deep': meta.deep, '--mid': meta.mid, '--glow': meta.glow, '--rar': rar.color, '--hue': `${hue}deg` }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      {...Object.fromEntries(Object.entries(tipProps).filter(([k]) => !['onMouseMove', 'onMouseLeave'].includes(k)))}
      title={title || undefined}
    >
      <div className="v5card-inner">
        <CardFace src={faceUrlOf(card)} hdSrc={faceUrlHdOf(card)} />
        <div className="v5card-art">
          <img className="v5card-art-img" src={artOf(cls, type)} alt="" loading="lazy" decoding="async" draggable={false} style={{ objectPosition: artPos(seed), '--flip': (seed >> 7) % 2 ? -1 : 1, '--zbase': 1.06 + ((seed >> 5) % 3) * 0.08 }} />
          <Crest cls={cls} type={type === 'spell' ? 'spell' : 'minion'} />
          <div className="v5card-art-shade" />
          <div className="v5card-art-shine" />
        </div>
        {isTaunt && <div className="v5card-taunt" aria-hidden="true" />}
        {card.upgraded && <div className="v5card-upglow" aria-hidden="true">✦</div>}
        <div className="v5card-name">{card.name}</div>
        <div className="v5card-ribbon" aria-hidden="true" />
        <div className="v5card-type">{TYPE_NAME[type] || '卡牌'}{card.token ? ' · 衍生' : ''}{card.runes ? ' · ' : ''}{card.runes ? <RuneRow runes={card.runes} compact /> : null}</div>
        <div className="v5card-text"><span><RichText text={card.text || ''} /></span></div>
        <div className="v5card-gem v5card-cost" title="法力消耗"><b>{card.displayCost ?? card.cost}</b><i>费</i></div>
        {(isMinion || isWeapon) && <div className="v5card-gem v5card-atk" title="攻击力"><b>{top}</b></div>}
        {isMinion && <div className="v5card-gem v5card-hp" title="生命值"><b>{bottom}</b></div>}
        {(isWeapon || isLocation) && <div className={`v5card-gem v5card-hp is-dur`} title={isWeapon ? '耐久度' : '地标耐久'}><b>{bottom}</b></div>}
        {isHero && <div className="v5card-gem v5card-hp" title="护甲"><b>{card.armor ?? 5}</b></div>}
        {card.overload ? <div className="v5card-overload" title="过载">过载 {card.overload}</div> : null}
        <div className="v5card-rarity" title={rar.name}><i /></div>
        {onClick && <div className="v5card-hit" />}
      </div>
    </div>
  );
}

/** 手牌背面（对手手牌 / 牌库） */
export function V5CardBack({ size = 'mini', count = 0, className = '' }) {
  return <div className={`v5cardback sz-${size} ${className}`}><div className="v5cardback-pattern">神</div>{count > 0 && <span className="v5cardback-count">{count}</span>}</div>;
}

export default V5Card;
