// @ts-nocheck
import React, { useMemo } from 'react';
import CardArt from './CardArt.tsx';
import { getVariant, getCard, KEYWORDS } from '../game/engine.js';
import { RARITY_INFO } from '../game/content.js';

const TYPE_LABEL = { unit: '单位', spell: '法术', gear: '装备', curse: '诅咒' };

export function RichText({ text }) {
  if (!text) return null;
  const parts = String(text).split(/(【[^】]+】|\d+|登场：|亡语：|攻击：|回合结束：|无法打出)/g);
  return parts.map((p, i) => {
    if (!p) return null;
    if (/^【.*】$/.test(p)) return <span key={i} className="rt-kw">{p}</span>;
    if (/^\d+$/.test(p)) return <span key={i} className="rt-num">{p}</span>;
    if (p === '登场：' || p === '亡语：' || p === '攻击：' || p === '回合结束：') return <span key={i} className="rt-trig">{p}</span>;
    if (p === '无法打出') return <span key={i} className="rt-bad">{p}</span>;
    return <React.Fragment key={i}>{p}</React.Fragment>;
  });
}

export function descSizeFor(text, kwCount = 0) {
  const n = (text || '').replace(/\n/g, ' ').length + kwCount * 5;
  let s = 5.6;
  if (n > 130) s = 3.7;
  else if (n > 108) s = 4.0;
  else if (n > 88) s = 4.35;
  else if (n > 68) s = 4.7;
  else if (n > 48) s = 5.0;
  else if (n > 30) s = 5.35;
  if (kwCount >= 3) s -= 0.25;
  return s;
}

export default function Card({
  card, upgraded = false, costOverride = null, playable = true, selected = false, className = '', style = null,
  onClick = null, onPointerDown = null, onContextMenu = null, onDoubleClick = null, dim = false, count = null,
  showBase = false, dataAttrs = null, title = null,
}) {
  const v = useMemo(() => getVariant(card, upgraded), [card, upgraded]);
  const rar = RARITY_INFO[v.rarity || 0];
  const typeLabel = TYPE_LABEL[v.type] || '卡牌';
  const heroClass = v.hero || 'neutral';
  const desc = v.desc || '';
  const cost = costOverride != null ? costOverride : v.cost;
  const isUnit = v.type === 'unit';
  const kwChips = (v.keywords || []).filter((k) => k && (typeof k === 'string' || k.k));
  const kwList = kwChips.map((k) => (typeof k === 'string' ? { k, v: 1 } : k));
  const kwCount = kwList.length;
  const targetHint = v.target && v.target !== 'none'
    ? (v.target === 'enemyUnit' ? '需指定敌军' : v.target === 'allyUnit' ? '需指定友军' : '需指定单位')
    : '';
  const gemText = typeLabel;
  return (
    <div
      className={`card hero-${heroClass} r${v.rarity} tp-${v.type} ${upgraded ? 'is-up' : ''} ${selected ? 'is-selected' : ''} ${playable ? '' : 'is-unplayable'} ${dim ? 'is-dim' : ''} ${className}`}
      style={{ ...(style || {}), ['--desc-size']: descSizeFor(desc, kwCount) }}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
      title={title || undefined}
      {...(dataAttrs || {})}
    >
      <div className="card-frame">
        <div className="card-rim" />
        <div className="card-art">
          {showBase ? null : <CardArt card={v} />}
          <div className="card-art-shade" />
          <div className="card-art-top">
            <span className="card-type-pill">{typeLabel}</span>
            <span className="card-art-badges">
              {isUnit && <span className={`card-range-pill ${v.range === 'ranged' ? 'ranged' : 'melee'}`}>{v.range === 'ranged' ? '远程' : '近战'}</span>}
              <span className="card-rarity-dots" aria-label={rar.name}>
              {Array.from({ length: v.rarity + 1 }).map((_, i) => <i key={i} style={{ background: rar.color, boxShadow: `0 0 6px ${rar.color}` }} />)}
              </span>
            </span>
          </div>
          {v.tribe && v.tribe !== '法术' && v.tribe !== '装备' && v.tribe !== '诅咒' && (
            <span className="card-tribe">{v.tribe}</span>
          )}
        </div>
        <div className="card-title">
          <span className="card-title-text">{v.name}{upgraded ? <em className="up-plus">+</em> : null}</span>
        </div>
        <div className="card-cost" aria-label={`费用 ${cost}`}>
          <span className="cost-gem">{cost}</span>
        </div>
        <div className="card-textbox">
          {(kwCount > 0 || targetHint) && (
            <div className="card-tag-row">
              {kwList.map((k, i) => <span key={i} className="card-kw-chip">{KEYWORDS[k.k]?.name || k.k}{KEYWORDS[k.k]?.valued ? ` ${k.v}` : ''}</span>)}
              {targetHint && <span className="card-target-chip">{targetHint}</span>}
            </div>
          )}
          <div className={`card-text ${kwCount || targetHint ? 'with-tags' : ''}`}><div className="card-text-inner"><RichText text={desc || (isUnit && !kwCount ? '——' : '')} /></div></div>
          {v.flavor && isUnit && false ? <div className="card-flavor">{v.flavor}</div> : null}
        </div>
        {isUnit ? (
          <>
            <div className="stat-gem atk" title="攻击力"><span>{v.atk}</span></div>
            <div className="stat-gem hp" title="生命值"><span>{v.hp}</span></div>
          </>
        ) : (
          <div className="card-type-ribbon">{gemText}{v.type === 'curse' && v.unplayable ? ' · 无法打出' : ''}</div>
        )}
        {count != null && <div className="card-count">×{count}</div>}
        <div className="card-sheen" />
      </div>
    </div>
  );
}

export function CardBack({ className = '', glyph = '神', style = null }) {
  return (
    <div className={`card-back ${className}`} style={style || undefined}>
      <div className="card-back-frame">
        <div className="card-back-ring" />
        <span className="card-back-glyph">{glyph}</span>
        <div className="card-back-petals" />
      </div>
    </div>
  );
}

export function CardMini({ cardId, upgraded = false, onClick = null, owned = null, size = 'md' }) {
  const card = getCard(cardId);
  if (!card) return null;
  return (
    <div className={`card-mini size-${size} ${owned === false ? 'is-locked' : ''}`} onClick={onClick}>
      <div className="card-mini-art"><CardArt card={card} /></div>
      <div className="card-mini-name">{card.name}{upgraded ? '+' : ''}</div>
      {owned === false && <div className="card-mini-lock">未收录</div>}
    </div>
  );
}
