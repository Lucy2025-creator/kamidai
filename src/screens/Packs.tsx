// @ts-nocheck
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useGame, ALL_CARDS } from '../state/store.tsx';
import { PACK_COST, PACK_TEN_COST, RARITY_INFO } from '../game/content.js';
import { CARD_MAP } from '../game/cards.js';
import { SectionHeader, GlyphMedallion, ProgressBar, Modal } from '../ui/Chrome.tsx';
import Card from '../ui/Card.tsx';
import CardArt from '../ui/CardArt.tsx';
import { sfx } from '../ui/audio.ts';

function todayStr() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

export default function PacksScreen() {
  const g = useGame();
  const { profile, nav, openOnePack, pushToast, removeToast } = g;
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const timersRef = useRef([]);
  const freeAvailable = profile.daily.lastFreePack !== todayStr();
  const pity = profile.pity;

  useEffect(() => () => { timersRef.current.forEach((t) => clearTimeout(t)); }, []);

  useEffect(() => {
    if (!results) return;
    timersRef.current.forEach((t) => clearTimeout(t)); timersRef.current = [];
    sfx('pack');
    const flat = results.packs.flat();
    if (results.count === 1) {
      flat.forEach((r, i) => {
        const card = CARD_MAP[r.cardId]; 
        const t = setTimeout(() => { sfx('reveal', card.rarity); }, 380 + i * 260);
        timersRef.current.push(t);
      });
    } else {
      sfx('reveal', 2);
      const t = setTimeout(() => sfx('reveal', flat.some((r) => CARD_MAP[r.cardId]?.rarity === 3) ? 3 : 2), 400);
      timersRef.current.push(t);
    }
  }, [results]);

  const doOpen = (payment, count = 1) => {
    if (busy) return;
    sfx('click'); setBusy(true);
    const res = openOnePack({ payment, count });
    setBusy(false);
    if (res?.error) { pushToast(res.error, 'warn'); return; }
    if (res) setResults(res);
  };

  const close = () => { setResults(null); sfx('click'); };

  const totalNew = results ? results.packs.flat().filter((r) => r.isNew).length : 0;
  const totalShards = results ? results.packs.flat().reduce((a, r) => a + (r.shards || 0), 0) : 0;
  const totalLegend = results ? results.packs.flat().filter((r) => CARD_MAP[r.cardId]?.rarity === 3).length : 0;

  return (
    <div className="page-shell packs-screen">
      <div className="page-bg packs-bg"><div className="page-sun" /><div className="page-mountains" /><div className="packs-petals" /></div>
      <div className="page-inner">
        <SectionHeader kanji="祈" title="卡包祈愿" subtitle="低肝度收藏 · 5 包必史诗 · 20 包必传说" right={<button className="btn ghost" onClick={() => nav('collection')}>前往图鉴合成</button>} />
        <div className="packs-layout">
          <div className="packs-hero">
            <div className="pack-stage">
              <div className="pack-glow" />
              <div className="pack-figure">
                <div className="pack-top"><span className="pack-brand">神代牌战</span><span className="pack-set">樱华 · 第一弹</span></div>
                <div className="pack-seal">神</div>
                <div className="pack-art"><span>樱</span><i>KAMIDAI</i></div>
                <div className="pack-bottom"><span>5 张卡牌 · 必含稀有以上</span></div>
                <div className="pack-foil" />
              </div>
              <div className="pack-shadow" />
            </div>
            <div className="pack-quote">「每一包，都是一次与神代的缘结。」</div>
            <div className="pack-wallet">
              <div className="wallet-item"><span className="cur-ico ticket">券</span><b>{profile.packTickets}</b><em>卡包券</em></div>
              <div className="wallet-item"><span className="cur-ico jade">玉</span><b>{profile.jade}</b><em>灵玉</em></div>
              <div className="wallet-item"><span className="cur-ico shard">屑</span><b>{profile.shards}</b><em>星屑</em></div>
            </div>
          </div>

          <div className="packs-panel">
            <div className="packs-actions">
              <button className={`pack-btn free ${!freeAvailable ? 'used' : ''}`} disabled={!freeAvailable || busy} onClick={() => doOpen('free', 1)}>
                <span className="pb-glyph">缘</span><span className="pb-text"><b>每日免费祈愿</b><small>{freeAvailable ? '今日可免费领取 1 包 · 次日刷新' : '今日已领取 · 明日再来'}</small></span>
              </button>
              <button className="pack-btn ticket" disabled={profile.packTickets <= 0 || busy} onClick={() => doOpen('ticket', 1)}>
                <span className="pb-glyph">券</span><span className="pb-text"><b>使用卡包券开启</b><small>剩余 {profile.packTickets} 张 · 首领与成就赠送</small></span>
              </button>
              <button className="pack-btn jade" disabled={profile.jade < PACK_COST || busy} onClick={() => doOpen('jade', 1)}>
                <span className="pb-glyph">玉</span><span className="pb-text"><b>祈愿 1 包</b><small>消耗 {PACK_COST} 灵玉 · 必出稀有以上</small></span>
              </button>
              <button className="pack-btn ten" disabled={profile.jade < PACK_TEN_COST || busy} onClick={() => doOpen('jade', 10)}>
                <span className="pb-glyph">十</span><span className="pb-text"><b>十连祈愿</b><small>消耗 {PACK_TEN_COST} 灵玉（省 120）· 10 包 50 张</small></span>
              </button>
            </div>

            <div className="pity-panel">
              <div className="pity-head"><h3>保底进度</h3><span>永不重置 · 低肝度保底</span></div>
              <div className="pity-row">
                <div className="pity-label"><b style={{ color: RARITY_INFO[2].color }}>史诗保底</b><span>再开 {Math.max(0, 5 - pity.epic)} 包内必出史诗</span></div>
                <ProgressBar value={Math.min(5, pity.epic)} max={5} color={RARITY_INFO[2].color} />
              </div>
              <div className="pity-row">
                <div className="pity-label"><b style={{ color: RARITY_INFO[3].color }}>传说保底</b><span>再开 {Math.max(0, 20 - pity.legendary)} 包内必出传说</span></div>
                <ProgressBar value={Math.min(20, pity.legendary)} max={20} color={RARITY_INFO[3].color} />
              </div>
              <div className="pity-stats"><span>累计已开 <b>{pity.totalOpened}</b> 包</span><span>可收集卡牌 <b>{ALL_CARDS.length}</b> 张</span><span>已收录 <b>{Object.keys(profile.collection).length}</b> 张</span></div>
            </div>

            <div className="odds-panel">
              <div className="pity-head"><h3>出现概率</h3><span>单包 5 张 · 第 5 张必为稀有以上</span></div>
              <div className="odds-grid">
                {RARITY_INFO.map((r) => (
                  <div key={r.idx} className="odds-item" style={{ ['--rc']: r.color }}>
                    <div className="odds-bar"><i style={{ width: `${Math.max(4, r.packOdds * 100)}%`, background: r.color }} /></div>
                    <div className="odds-text"><b style={{ color: r.color }}>{r.name}</b><span>{(r.packOdds * 100).toFixed(1)}%</span></div>
                    <small>{r.idx === 0 ? '重复 +8 星屑' : r.idx === 1 ? '重复 +20 星屑' : r.idx === 2 ? '重复 +60 星屑' : '重复 +250 星屑'}</small>
                  </div>
                ))}
              </div>
            </div>

            <div className="packs-notes">
              <div><span className="pn-glyph">低</span><p><b>低肝度</b>：每日免费 1 包，每场战斗约 55–150 灵玉，十连仅 1080。无需爆肝也能收集全图鉴。</p></div>
              <div><span className="pn-glyph">合</span><p><b>星屑合成</b>：重复卡牌自动分解为星屑；图鉴中可消耗星屑合成任意未拥有的卡牌，告别“永远抽不到”。</p></div>
              <div><span className="pn-glyph">用</span><p><b>收藏有用</b>：远征奖励中，已拥有的卡牌更容易以升级形态出现；天梯可使用完整卡池的 15 套流派预组。</p></div>
            </div>
          </div>
        </div>
      </div>

      {results && (
        <div className="pack-open-overlay">
          <div className="po-burst" />
          <div className="po-inner">
            <div className="po-head">
              <div className="kicker">PACK OPENING</div>
              <h2>{results.count > 1 ? `十连祈愿 · ${results.count} 包` : '祈愿结果'}</h2>
              <div className="po-summary"><span>新卡 <b>{totalNew}</b></span>{totalShards > 0 && <span>星屑 <b>+{totalShards}</b></span>}{totalLegend > 0 && <span className="gold">传说 <b>×{totalLegend}</b></span>}</div>
            </div>
            {results.count === 1 ? (
              <div className="po-cards single">
                {results.packs[0].map((r, i) => {
                  const card = CARD_MAP[r.cardId]; if (!card) return null;
                  const rar = RARITY_INFO[card.rarity];
                  return (
                    <div key={i} className={`po-card-wrap rarity-${card.rarity} ${r.isNew ? 'is-new' : ''}`} style={{ animationDelay: `${0.22 + i * 0.22}s`, ['--rc']: rar.color }}>
                      <div className="po-card-glow" />
                      <Card card={card} className="po-card" />
                      <div className="po-card-meta">
                        {r.isNew ? <span className="po-new">NEW · 新收录</span> : <span className="po-shard">重复 · 星屑 +{r.shards}</span>}
                        <span className="po-rar" style={{ color: rar.color }}>{rar.name}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="po-cards ten">
                {results.packs.flat().map((r, i) => {
                  const card = CARD_MAP[r.cardId]; if (!card) return null;
                  const rar = RARITY_INFO[card.rarity];
                  return (
                    <div key={i} className={`po-mini rarity-${card.rarity} ${r.isNew ? 'is-new' : ''}`} style={{ ['--rc']: rar.color, animationDelay: `${i * 0.012}s` }}>
                      <div className="po-mini-art"><CardArt card={card} />{card.rarity >= 2 && <span className="po-mini-spark" />}</div>
                      <div className="po-mini-name">{card.name}</div>
                      <div className="po-mini-tags"><span style={{ color: rar.color }}>{rar.name}</span>{r.isNew ? <i className="new">NEW</i> : <i>+{r.shards}屑</i>}</div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="po-actions">
              {results.payment !== 'free' && (
                results.payment === 'ticket' ? (
                  <button className="btn primary" disabled={profile.packTickets <= 0} onClick={() => doOpen('ticket', 1)}>再用一张券 · 开启下一包</button>
                ) : results.count === 1 ? (
                  <button className="btn primary" disabled={profile.jade < PACK_COST} onClick={() => doOpen('jade', 1)}>再开一包 · {PACK_COST} 灵玉</button>
                ) : (
                  <button className="btn primary" disabled={profile.jade < PACK_TEN_COST} onClick={() => doOpen('jade', 10)}>再来十连 · {PACK_TEN_COST} 灵玉</button>
                )
              )}
              {results.payment === 'free' && profile.jade >= PACK_COST && (
                <button className="btn ghost" onClick={() => doOpen('jade', 1)}>再开一包 · {PACK_COST} 灵玉</button>
              )}
              <button className="btn ghost" onClick={close}>收下卡牌</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
