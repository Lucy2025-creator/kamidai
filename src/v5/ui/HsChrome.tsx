// KAMIDAI v5.4 · 炉石移动端风格通用外壳：顶部状态栏 / 资源栏 / 底部导航
import React from 'react';
import { rankOf } from '../profile.js';
import { HEROES, KAMIDAI_CLASSES, HS_HERO_IDS } from '../cards.js';

export function CoinIcon({ size = 16 }) {
  return (
    <svg className="hs-ic coin" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="10" fill="#f7c948" stroke="#8a5610" strokeWidth="2" />
      <circle cx="12" cy="12" r="6.6" fill="none" stroke="#fff0b0" strokeWidth="1.4" opacity=".75" />
      <path d="M12 7.4l1.4 2.9 3.2.4-2.3 2.2.6 3.2-2.9-1.6-2.9 1.6.6-3.2-2.3-2.2 3.2-.4z" fill="#8a5610" />
    </svg>
  );
}
export function DustIcon({ size = 16 }) {
  return (
    <svg className="hs-ic dust" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path d="M12 2l7 7-7 13L5 9z" fill="#b98cff" stroke="#4a2a86" strokeWidth="2" strokeLinejoin="round" />
      <path d="M12 4.6L6.8 9.6h10.4z" fill="#e6d4ff" opacity=".8" />
    </svg>
  );
}
export function PackIcon({ size = 16 }) {
  return (
    <svg className="hs-ic pack" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <rect x="5" y="3.5" width="14" height="17" rx="2.5" fill="#7b2a2a" stroke="#f0c36a" strokeWidth="2" />
      <path d="M5.5 8.5h13M5.5 15.5h13" stroke="#f0c36a" strokeWidth="1.4" opacity=".8" />
      <circle cx="12" cy="12" r="2.6" fill="#f7c948" stroke="#6d3d0c" strokeWidth="1.2" />
    </svg>
  );
}
export function MedalIcon({ tier, size = 24 }) {
  return (
    <svg className="hs-ic medal" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path d="M7 2l3 6H6L3.5 2zM17 2l-3 6h4l2.5-6z" fill="#c23a3a" stroke="#5a1414" strokeWidth="1.2" />
      <path d="M12 6.5l7.5 5.2-2.9 8.8H7.4L4.5 11.7z" fill={tier?.color || '#b58a5a'} stroke="#2a1808" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M12 9.2l1.2 2.5 2.7.4-2 1.9.5 2.7-2.4-1.3-2.4 1.3.5-2.7-2-1.9 2.7-.4z" fill="#fff4cf" opacity=".9" />
    </svg>
  );
}

/** 炉石风顶部栏：左侧玩家等级徽章 / 返回按钮，中间标题牌匾，右侧金币-奥术之尘-卡包 */
export function HsTopBar({ profile, title, sub, onBack, right, showWallet = true }) {
  const rank = rankOf(profile?.mmr || 1200);
  const rankFinal = (profile?.mmr || 0) >= 1900;
  return (
    <header className={`hs-topbar ${title ? 'with-title' : ''}`}>
      <div className="hs-topbar-left">
        {onBack && <button className="hs-back" onClick={onBack} aria-label="返回">‹</button>}
        {profile && (
          <div className="hs-player" title={`天梯积分 ${profile.mmr || 1200} · 战绩 ${profile.wins || 0} 胜 ${profile.losses || 0} 负`}>
            <span className="hs-player-medal" style={{ '--tier': rank.color }}><MedalIcon tier={rank} size={26} /></span>
            <span className="hs-player-txt">
              <b>{rank.name}{rankFinal ? ' · ' + (profile.mmr || 1200) : ' ' + Math.max(0, (profile.mmr || 1200) - RANK_FLOOR(rank))}</b>
              <i>旅人 · {profile.wins || 0} 胜</i>
            </span>
          </div>
        )}
        {title && <div className="hs-topbar-title"><b>{title}</b>{sub && <i>{sub}</i>}</div>}
      </div>
      <div className="hs-topbar-right">
        {right}
        {showWallet && profile && (
          <div className="hs-wallet" aria-label="资源">
            <span className="hs-res coin" title={`金币 ${profile.coins || 0}（开包 / 竞技场 / 商店）`}><CoinIcon size={16} /><b>{profile.coins || 0}</b></span>
            <span className="hs-res dust" title={`奥术之尘 ${profile.dust || 0}`}><DustIcon size={15} /><b>{profile.dust || 0}</b></span>
            <span className="hs-res pack" title={`未开启卡包 ${profile.packs || 0}`}><PackIcon size={15} /><b>{profile.packs || 0}</b></span>
          </div>
        )}
      </div>
    </header>
  );
}
function RANK_FLOOR(rank) {
  const floors = { 青铜: 0, 白银: 1100, 黄金: 1300, 白金: 1500, 钻石: 1700, 传说: 1900 };
  return floors[rank?.name] || 0;
}

const NAV = [
  { id: 'home', label: '主页', d: 'M4 11.5L12 4l8 7.5V20a1 1 0 0 1-1 1h-4.5v-5.5h-5V21H5a1 1 0 0 1-1-1z' },
  { id: 'battle', label: '对战', d: 'M5 4l7 7-2 2-7-7V4h2zM19 4l-7 7 2 2 7-7V4h-2zM4.5 17.5l6-6M19.5 17.5l-6-6M5 20l3-1-2-2zM19 20l-3-1 2-2z' },
  { id: 'expedition', label: '远征', d: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm3.8 6.2l-2.3 5.3-5.3 2.3 2.3-5.3z' },
  { id: 'collection', label: '收藏', d: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zm3 3v10h9V7zM11 9h5v1.6h-5zm0 3h5v1.6h-5z' },
  { id: 'packs', label: '开包', d: 'M6 3h12l1 18H5zM9 8h6v2H9zm0 4h6v2H9zm0 4h4v2H9z' },
];

/** 炉石移动端底部导航：主页 / 对战 / 远征 / 收藏 / 开包 */
export function HsBottomNav({ active, onHome, onBattle, onExpedition, onCollection, onPacks, expBadge }) {
  const handlers = { home: onHome, battle: onBattle, expedition: onExpedition, collection: onCollection, packs: onPacks };
  return (
    <nav className="hs-bottomnav" aria-label="主导航">
      {NAV.map((n) => (
        <button key={n.id} className={`hs-nav-item ${active === n.id ? 'on' : ''}`} onClick={handlers[n.id]} aria-current={active === n.id ? 'page' : undefined}>
          <span className="hs-nav-ic">
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden><path d={n.d} fill="currentColor" fillRule="evenodd" /></svg>
            {n.id === 'expedition' && expBadge && <i className="hs-nav-badge">{expBadge}</i>}
          </span>
          <b>{n.label}</b>
        </button>
      ))}
    </nav>
  );
}

/** 首页主视觉：从 16 位主将中取当前特色英雄（用于主界面大立绘） */
export function featuredHeroIds() { return [...KAMIDAI_CLASSES, ...HS_HERO_IDS]; }
export function heroOf(id) { return HEROES[id]; }