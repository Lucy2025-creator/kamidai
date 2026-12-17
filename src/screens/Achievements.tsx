// @ts-nocheck
import React, { useMemo, useState } from 'react';
import { useGame, getMetrics } from '../state/store.tsx';
import { ACHIEVEMENTS } from '../game/content.js';
import { SectionHeader, GlyphMedallion, ProgressBar } from '../ui/Chrome.tsx';
import { sfx } from '../ui/audio.ts';

const CATS = ['全部', '战斗', '远征', '技巧', '收藏', '排位', '趣味'];

export default function AchievementsScreen() {
  const { profile } = useGame();
  const metrics = useMemo(() => getMetrics(profile), [profile]);
  const [cat, setCat] = useState('全部');
  const list = ACHIEVEMENTS.filter((a) => cat === '全部' || a.cat === cat);
  const unlocked = ACHIEVEMENTS.filter((a) => profile.achievements[a.id]);
  const unlockedJade = unlocked.reduce((s, a) => s + (a.reward?.jade || 0), 0);
  const unlockedTitles = unlocked.filter((a) => a.reward?.title).map((a) => a.reward.title);
  const shown = list.slice().sort((a, b) => (profile.achievements[b.id] ? 1 : 0) - (profile.achievements[a.id] ? 1 : 0) || a.goal - b.goal);
  const fmt = (n) => (typeof n === 'number' && n >= 1000 ? n.toLocaleString() : String(n));

  return (
    <div className="page-shell achievements-screen">
      <div className="page-bg achievements-bg"><div className="page-sun" /><div className="page-mountains" /></div>
      <div className="page-inner">
        <SectionHeader kanji="勋" title="成就殿堂" subtitle="挑战目标，解锁灵玉与专属称号" right={<div className="ach-head-progress"><span>已达成</span><b>{unlocked.length} <i>/ {ACHIEVEMENTS.length}</i></b><ProgressBar value={unlocked.length} max={ACHIEVEMENTS.length} color="#ffd27a" height={6} /></div>} />
        <div className="ach-summary">
          <div className="ach-summary-card lead">
            <GlyphMedallion glyph="勋" size={58} color="#ffd27a" />
            <div><div className="kicker">ACHIEVEMENT PROGRESS</div><h2>神代旅人的勋章墙</h2><p>成就达成后自动结算奖励：灵玉、星屑与专属称号会立即到账，无需手动领取。</p></div>
            <div className="ach-summary-nums"><div><span>已解锁成就</span><b>{unlocked.length}<i>/{ACHIEVEMENTS.length}</i></b></div><div><span>成就灵玉</span><b className="gold">+{unlockedJade}</b></div><div><span>解锁称号</span><b>{unlockedTitles.length}</b></div></div>
          </div>
          {unlockedTitles.length > 0 && <div className="ach-titles"><span>已解锁称号</span>{unlockedTitles.map((t) => <i key={t}>{t}</i>)}</div>}
        </div>
        <div className="ach-cats">
          {CATS.map((c) => {
            const total = c === '全部' ? ACHIEVEMENTS.length : ACHIEVEMENTS.filter((a) => a.cat === c).length;
            const done = c === '全部' ? unlocked.length : ACHIEVEMENTS.filter((a) => a.cat === c && profile.achievements[a.id]).length;
            return <button key={c} className={`ach-cat ${cat === c ? 'on' : ''}`} onClick={() => { setCat(c); sfx('click'); }}><b>{c}</b><span>{done}/{total}</span></button>;
          })}
        </div>
        <div className="ach-grid">
          {shown.map((a) => {
            const doneAt = profile.achievements[a.id];
            const cur = metrics[a.metric] || 0;
            const pct = Math.max(0, Math.min(100, (cur / a.goal) * 100));
            return (
              <div key={a.id} className={`ach-card ${doneAt ? 'done' : 'locked'}`}>
                <div className="ach-glyph-wrap"><GlyphMedallion glyph={a.glyph} size={60} color={doneAt ? '#ffd27a' : '#7d7188'} /><span className="ach-cat-tag">{a.cat}</span>{doneAt && <span className="ach-check">✓</span>}</div>
                <div className="ach-body">
                  <div className="ach-title-row"><h3>{a.name}</h3><span className="ach-reward">{a.reward?.jade ? <><span className="cur-ico jade tiny">玉</span>+{a.reward.jade}</> : ''}{a.reward?.shards ? <><span className="cur-ico shard tiny">屑</span>+{a.reward.shards}</> : ''}</span></div>
                  <p>{a.desc}</p>
                  <div className="ach-progress-row"><ProgressBar value={Math.min(cur, a.goal)} max={a.goal} color={doneAt ? '#ffd27a' : '#8f86a8'} height={7} /><span>{fmt(Math.min(cur, a.goal))} / {fmt(a.goal)}</span></div>
                  <div className="ach-foot">{doneAt ? <span className="ach-done-text">已达成 · {new Date(doneAt).toLocaleDateString('zh-CN')}</span> : <span>进行中 · 还差 {fmt(Math.max(0, a.goal - cur))}</span>}{a.reward?.title && <span className={`ach-title-reward ${unlockedTitles.includes(a.reward.title) ? 'got' : ''}`}>称号「{a.reward.title}」</span>}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
