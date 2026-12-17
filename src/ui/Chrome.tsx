// @ts-nocheck
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useGame } from '../state/store.tsx';
import { HERO_LIST, HEROES, tierFor, TIERS, ACHIEVEMENTS } from '../game/content.js';
import { sfx, setVolumes, startMusic, stopMusic, unlockAudio } from './audio.ts';

export function GlyphMedallion({ glyph, color = '#ffd27a', size = 48, className = '', style = null, dim = false }) {
  return (
    <span className={`glyph-medallion ${className}`} style={{ width: size, height: size, fontSize: size * 0.5, color, borderColor: color, boxShadow: `0 0 ${size * 0.35}px ${color}55, inset 0 0 ${size * 0.25}px #00000088`, ...(style || {}) }} data-dim={dim || undefined}>
      <span className="gm-inner">{glyph}</span>
    </span>
  );
}

export function TierBadge({ mmr, tier = null, size = 56, className = '' }) {
  const t = tier || tierFor(mmr ?? 0);
  return (
    <span className={`tier-badge ${className}`} style={{ width: size, height: size, color: t.color, borderColor: t.color, boxShadow: `0 0 ${size * 0.3}px ${t.color}66, inset 0 0 ${size * 0.22}px #000000aa`, fontSize: size * 0.44 }} title={`${t.name}段位`}>
      <i className="tier-ring" /><span>{t.glyph}</span>
    </span>
  );
}

export function ProgressBar({ value, max = 100, color = '#ffd27a', className = '', showLabel = false, label = null, height = 8 }) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return (
    <div className={`progress-wrap ${className}`}>
      <div className="progress-bar" style={{ height }}>
        <div className="progress-fill" style={{ width: pct + '%', background: `linear-gradient(90deg, ${color}88, ${color})`, boxShadow: `0 0 10px ${color}88` }} />
      </div>
      {(showLabel || label) && <span className="progress-label">{label || `${Math.min(value, max)} / ${max}`}</span>}
    </div>
  );
}

export function Modal({ open, onClose = null, children, className = '', wide = false }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape' && onClose) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className={`modal-backdrop ${className}`} onMouseDown={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}>
      <div className={`modal-panel ${wide ? 'wide' : ''}`}>
        {onClose && <button className="modal-close" onClick={onClose} aria-label="关闭">×</button>}
        {children}
      </div>
    </div>,
    document.body
  );
}

export function SectionHeader({ kanji, title, subtitle = '', right = null, className = '' }) {
  return (
    <div className={`section-header clean ${className}`}>
      <div className="section-header-left">
        <span className="section-accent" />
        <div>
          <h1 className="section-title">{title}</h1>
          {subtitle && <p className="section-sub">{subtitle}</p>}
        </div>
      </div>
      {right && <div className="section-header-right">{right}</div>}
    </div>
  );
}

const NAV_LINKS = [
  { id: 'home', label: '主页', glyph: '殿' },
  { id: 'campaign', label: '远征', glyph: '征' },
  { id: 'ladder', label: '天梯', glyph: '梯' },
  { id: 'arena', label: '竞技场', glyph: '场' },
  { id: 'packs', label: '卡包', glyph: '祈' },
  { id: 'collection', label: '图鉴', glyph: '鉴' },
  { id: 'achievements', label: '成就', glyph: '勋' },
  { id: 'ailab', label: 'AI 实验室', glyph: '智' },
  { id: 'replays', label: '复盘', glyph: '战' },
];

export function TopNav() {
  const g = useGame();
  const { profile, nav, screen } = g;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const run = profile.campaign.run;
  const activeGroup = screen === 'map' ? 'campaign' : screen === 'select' && g.navParams?.mode === 'campaign' ? 'campaign' : screen;
  const go = (id) => {
    unlockAudio(); sfx('click');
    if (id === 'home') nav('home');
    else if (id === 'campaign') { if (run) nav('map'); else nav('select', { mode: 'campaign' }); }
    else if (id === 'ladder') nav('ladder');
    else if (id === 'arena') nav('arena');
    else if (id === 'packs') nav('packs');
    else if (id === 'collection') nav('collection');
    else if (id === 'achievements') nav('achievements');
    else if (id === 'ailab') nav('ailab');
    else if (id === 'replays') nav('replays');
  };
  const tier = tierFor(profile.ranked.mmr);
  return (
    <header className="topnav">
      <div className="topnav-inner">
        <button className="brand" onClick={() => go('home')} aria-label="返回主页">
          <span className="brand-seal">神</span>
          <span className="brand-text"><b>神代牌战</b></span>
        </button>
        <nav className="nav-links">
          {NAV_LINKS.map((l) => (
            <button key={l.id} className={`nav-link ${activeGroup === l.id ? 'active' : ''}`} onClick={() => go(l.id)}>
              <span>{l.label}</span>
            </button>
          ))}
        </nav>
        <div className="topnav-right">
          <div className="currency-pill" title="灵玉：用于开启卡包与商店"><span className="cur-ico jade">玉</span><b>{profile.jade}</b></div>
          <div className="currency-pill shards" title="星屑：分解重复卡牌获得，可用于合成指定卡牌"><span className="cur-ico shard">屑</span><b>{profile.shards}</b></div>
          <div className="currency-pill tickets" title="卡包券：可直接开启卡包"><span className="cur-ico ticket">券</span><b>{profile.packTickets}</b></div>
          <button className="profile-chip" onClick={() => nav('ladder')} title="查看天梯档案">
            <TierBadge mmr={profile.ranked.mmr} size={34} />
            <span className="profile-chip-text"><b>{profile.title}</b><i>{tier.name} · {profile.ranked.mmr}</i></span>
          </button>
          <button className="icon-btn" onClick={() => { sfx('click'); setSettingsOpen(true); }} title="设置">⚙</button>
        </div>
      </div>
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </header>
  );
}

export function SettingsModal({ open, onClose }) {
  const g = useGame();
  const { profile, updateSettings, resetProfile, soundOn } = g;
  const [confirmReset, setConfirmReset] = useState(false);
  const s = profile.settings;
  useEffect(() => { setVolumes(s.music, s.sfx); }, [s.music, s.sfx]);
  const set = (patch) => {
    updateSettings(patch); setVolumes(patch.music ?? s.music, patch.sfx ?? s.sfx);
    if ((patch.music ?? s.music) <= 0 || soundOn === false) stopMusic(); else startMusic();
  };
  return (
    <Modal open={open} onClose={onClose} className="settings-modal">
      <div className="modal-heading"><GlyphMedallion glyph="设" size={44} /><div><div className="kicker">SETTINGS</div><h2>设置</h2></div></div>
      <div className="settings-grid">
        <label className="setting-row"><span>音乐音量</span><input type="range" min="0" max="1" step="0.05" value={s.music} onChange={(e) => set({ music: parseFloat(e.target.value) })} /><b>{Math.round(s.music * 100)}%</b></label>
        <label className="setting-row"><span>音效音量</span><input type="range" min="0" max="1" step="0.05" value={s.sfx} onChange={(e) => set({ sfx: parseFloat(e.target.value) })} /><b>{Math.round(s.sfx * 100)}%</b></label>
        <div className="setting-row"><span>画质</span><div className="seg-control">{[['low', '流畅'], ['medium', '均衡'], ['high', '极致']].map(([v, l]) => <button key={v} className={s.quality === v ? 'on' : ''} onClick={() => set({ quality: v })}>{l}</button>)}</div></div>
        <div className="setting-row"><span>战斗速度</span><div className="seg-control">{[1, 1.5, 2, 3].map((v) => <button key={v} className={s.speed === v ? 'on' : ''} onClick={() => set({ speed: v })}>{v}×</button>)}</div></div>
        <div className="setting-row"><span>提示与教学</span><div className="seg-control"><button className={s.showHints ? 'on' : ''} onClick={() => set({ showHints: true })}>开启</button><button className={!s.showHints ? 'on' : ''} onClick={() => set({ showHints: false })}>关闭</button></div></div>
      </div>
      <div className="settings-note">所有进度保存在本地浏览器（localStorage）。战斗引擎、卡牌数据与 KamiNet 模型均完全离线运行。<br />3D 角色素材：KayKit Adventurers（CC0 1.0，Kay Lousberg），已做配色、日式配件、卡通描边与动画裁剪改造。</div>
      <div className="modal-actions">
        <span className="hint-text">新旅人？可在家园点击「玩法指南」查看规则。</span>
        <div style={{ flex: 1 }} />
        {confirmReset ? (
          <><button className="btn danger small" onClick={() => { resetProfile(); setConfirmReset(false); onClose(); }}>确认清空存档</button><button className="btn ghost small" onClick={() => setConfirmReset(false)}>取消</button></>
        ) : (
          <button className="btn ghost small" onClick={() => setConfirmReset(true)}>重置存档</button>
        )}
        <button className="btn primary small" onClick={onClose}>完成</button>
      </div>
    </Modal>
  );
}

export function Toasts() {
  const { toasts } = useGame();
  if (!toasts.length) return null;
  return createPortal(
    <div className="toast-stack">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.kind === 'ach' ? (
            <>
              <GlyphMedallion glyph={t.glyph || '勋'} size={42} color="#ffd27a" />
              <div className="toast-body"><b>{t.message}</b><span>{t.sub}{t.reward ? ` · ${t.reward}` : ''}</span></div>
            </>
          ) : (
            <div className="toast-body"><b>{t.message}</b>{t.sub && <span>{t.sub}</span>}</div>
          )}
        </div>
      ))}
    </div>,
    document.body
  );
}

export function HeroPortrait({ heroId, size = 180, active = false, onClick = null, className = '' }) {
  const [failed, setFailed] = useState(false);
  const h = HEROES[heroId]; if (!h) return null;
  const grad = `radial-gradient(circle at 35% 25%, ${h.color2}66, transparent 55%), linear-gradient(160deg, ${h.color} 0%, ${h.ink} 78%)`;
  return (
    <div className={`hero-portrait anime ${active ? 'active' : ''} ${onClick ? 'clickable' : ''} ${className}`} style={{ width: size, height: size, ['--hc']: h.color, ['--hc2']: h.color2 }} onClick={onClick || undefined} role={onClick ? 'button' : undefined} title={h.name}>
      <span className="hp-bg" style={{ background: grad }} />
      {failed ? (
        <>
          <span className="hp-rings"><i /><i /><i /></span>
          <span className="hp-glyph" style={{ fontSize: size * 0.46 }}>{h.kanji}</span>
        </>
      ) : (
        <img className="hp-art" src={`/art/hero_${heroId}.jpg`} alt={h.name} loading="lazy" draggable={false} onError={() => setFailed(true)} />
      )}
      <span className="hp-name">{h.name}</span>
    </div>
  );
}

export function useAudioBoot() {
  const g = useGame();
  useEffect(() => {
    setVolumes(g.profile.settings.music, g.profile.settings.sfx);
    const kick = () => { unlockAudio(); startMusic(); };
    window.addEventListener('pointerdown', kick, { once: true });
    window.addEventListener('keydown', kick, { once: true });
    return () => { window.removeEventListener('pointerdown', kick); window.removeEventListener('keydown', kick); };
  }, []);
  useEffect(() => { setVolumes(g.profile.settings.music, g.profile.settings.sfx); }, [g.profile.settings.music, g.profile.settings.sfx]);
}
