// @ts-nocheck
// KAMIDAI v5.1 · 杀戮尖塔式节点界面：战斗奖励 / 营火与锻造坊 / 商店 / 事件 / 宝箱 / 结算（遗物独立美术 + 全提示）
import React, { useMemo, useState } from 'react';
import {
  claimCardReward, completeNode, restHeal, restUpgrade, restForgeRelic, openTreasure, resolveEvent, EVENTS, RELICS, POTIONS, potionCap,
  shopBuyCard, shopBuyRelic, shopBuyPotion, shopRemoveCard, ACT_NAMES,
} from './run.js';
import { V5_CARDS, HEROES } from './cards.js';
import { V5Card, V5CardBack, Crest, CardDetail } from './ui/V5Card.tsx';
import { RelicIcon } from './ui/V5Relic.tsx';
import { CLS_META, STATUS_META } from './ui/meta.js';
import { tip } from './ui/Tips.tsx';
import { V5DeckModal } from './V5Map.tsx';

const cardOf = (x) => V5_CARDS[x.upgraded ? x.cardId + '+' : x.cardId] || V5_CARDS[x.cardId];
function GoldPill({ n }) { return <span className="v5-gold-pill" {...tip(<div className="v5-tipsmall"><b>灵玉 {n}</b><p>远征内货币。</p></div>)}>◈ {n}</span>; }
function RelicTip({ id }) {
  const r = RELICS[id]; if (!r) return null;
  return <div className="v5-relic-tip"><RelicIcon art={r.art} size={48} /><div><b>{r.name}</b><p>{r.desc}</p></div></div>;
}

/* ================================================================ 战斗奖励 */
export function V5Reward({ run, onDone }) {
  const pend = run.pending;
  const [picked, setPicked] = useState(null);
  if (!pend || pend.type !== 'reward') return null;
  const isBoss = pend.nodeType === 'boss', isElite = pend.nodeType === 'elite';
  const finish = () => {
    if (pend.picked) return;
    claimCardReward(run, picked === 'skip' ? null : picked);
    const res = completeNode(run);
    onDone(res);
  };
  return (
    <div className="v5-screen v5-overlay reward">
      <div className="v5-banner-title">
        <span className="v5-bt-orn">✦</span>
        <h2>{isBoss ? '首领已讨伐' : isElite ? '精英已击败' : '战斗胜利'}</h2>
        <span className="v5-bt-orn">✦</span>
      </div>
      <div className="v5-reward-loot">
        <div className="v5-loot-item gold"><span className="v5-loot-ic">◈</span><b>+{pend.gold}</b> 灵玉</div>
        {pend.potion && <div className="v5-loot-item potion" {...tip(<div className="v5-tipsmall"><b>{POTIONS[pend.potion]?.name}</b><p>{POTIONS[pend.potion]?.text}</p></div>)}><span className="v5-loot-ic">⚗</span>{POTIONS[pend.potion]?.name}<em>{POTIONS[pend.potion]?.text}</em></div>}
        {pend.relic && <div className="v5-loot-item relic" {...tip(<RelicTip id={pend.relic} />, { w: 280 })}><RelicIcon art={RELICS[pend.relic]?.art} size={34} />{RELICS[pend.relic]?.name}<em>{RELICS[pend.relic]?.desc}</em></div>}
      </div>
      <div className="v5-reward-title">选择一张卡牌加入牌组 <small>（悬停 / 长按查看完整效果与关键词说明）</small></div>
      <div className="v5-reward-cards">
        {pend.cards.map((c, i) => {
          const card = cardOf(c);
          return (
            <div key={c.cardId + i} className={`v5-reward-card ${picked === c.cardId ? 'picked' : ''} ${picked && picked !== c.cardId ? 'notpicked' : ''}`}
              onClick={() => setPicked(picked === c.cardId ? null : c.cardId)}>
              <V5Card card={card} size="reward" selected={picked === c.cardId} />
            </div>
          );
        })}
      </div>
      <div className="v5-reward-actions">
        <button className="v5-btn big" disabled={!picked || picked === 'skip'} onClick={finish}>{picked && picked !== 'skip' ? `将「${cardOf({ cardId: picked, upgraded: false })?.name}」加入牌组` : '先选择一张牌'}</button>
        <button className="v5-btn ghost" onClick={() => { setPicked('skip'); }} onDoubleClick={finish} title="跳过奖励">跳过（不要卡牌）</button>
        {picked === 'skip' && <button className="v5-btn" onClick={finish}>确认跳过</button>}
      </div>
    </div>
  );
}

/* ================================================================ 营火 / 锻造坊 */
export function V5Rest({ run, onDone }) {
  const pend = run.pending;
  const [mode, setMode] = useState('idle');
  const [msg, setMsg] = useState('');
  const [, setRev] = useState(0);
  if (!pend || pend.type !== 'rest') return null;
  const isForge = !!pend.forge;
  const healAmt = Math.ceil(run.maxHp * 0.3);
  const doHeal = () => {
    const before = run.hp;
    if (!restHeal(run)) return;
    setMsg(`你在火边沉沉睡去，恢复了 ${run.hp - before} 点生命。`);
    setMode('done');
  };
  const doUpgrade = (card) => {
    if (!restUpgrade(run, card.uid)) return;
    const nm = (V5_CARDS[card.cardId + '+'] || V5_CARDS[card.cardId])?.name || '';
    setMsg(isForge ? `铁匠的锤火淬炼了「${nm}」，卡牌永久升级！` : `炉火淬炼了「${nm}」，卡牌永久升级！`);
    setMode('done');
  };
  const doForgeRelic = () => {
    const before = [...run.relics];
    if (!restForgeRelic(run)) return;
    const got = run.relics.find((r) => !before.includes(r));
    setMsg(`你花 35 灵玉买下了遗物「${RELICS[got]?.name}」：${RELICS[got]?.desc}`);
    setRev((x) => x + 1);
  };
  const next = () => { const r = completeNode(run); onDone(r); };
  return (
    <div className={`v5-screen v5-overlay rest ${isForge ? 'forge' : ''}`}>
      <div className="v5-firelight" aria-hidden="true" />
      <div className="v5-banner-title"><span className="v5-bt-orn">✦</span><h2>{isForge ? '锻造坊' : '营火'}</h2><span className="v5-bt-orn">✦</span></div>
      <p className="v5-rest-desc">{isForge ? '流浪铁匠把炉火拨旺：“有灵玉，就有好活。”你可以免费淬炼一张牌，或花 35 灵玉买件趁手遗物。' : '跃动的火焰驱散了山林的寒气。你可以在火边歇息，或把一张牌投入火中淬炼。'}</p>
      {mode === 'idle' && !msg && (
        <div className="v5-rest-choices">
          <button className="v5-rest-choice" onClick={doHeal} {...tip(<div className="v5-tipsmall"><b>休息</b><p>恢复 30% 最大生命（向上取整），是长线运营的关键补给。</p></div>)}>
            <span className="v5-rc-ic">❤</span><b>休息</b><em>恢复 30% 最大生命（+{healAmt}）</em><small>当前 {run.hp}/{run.maxHp}</small>
          </button>
          <button className="v5-rest-choice" onClick={() => setMode('pick')} {...tip(<div className="v5-tipsmall"><b>{isForge ? '淬炼' : '锻造'}</b><p>永久升级一张牌：随从 +1/+1，法术与武器效果增强，费用或耐久也可能优化。</p></div>)}>
            <span className="v5-rc-ic">✦</span><b>{isForge ? '淬炼' : '锻造'}</b><em>永久升级牌组中的一张牌</em><small>升级：随从 +1/+1，法术/武器效果增强</small>
          </button>
          {isForge && (
            <button className="v5-rest-choice" disabled={pend.forgeBought || run.gold < 35} onClick={doForgeRelic} {...tip(<div className="v5-tipsmall"><b>购买遗物（35 灵玉）</b><p>向铁匠购买一件随机未拥有遗物；当前灵玉 {run.gold}。</p></div>)}>
              <span className="v5-rc-ic">◆</span><b>购买遗物</b><em>花 35 灵玉换一件随机遗物</em><small>{pend.forgeBought ? '已购买' : `当前灵玉 ${run.gold}`}</small>
            </button>
          )}
        </div>
      )}
      {mode === 'pick' && <V5DeckModal run={run} title="选择要升级的卡牌" mode="pick" onPick={doUpgrade} onClose={() => setMode('idle')} />}
      {msg && (
        <div className="v5-rest-done">
          <p className="v5-outcome">{msg}</p>
          {pend.done ? <button className="v5-btn big" onClick={next}>继续前进</button> : <button className="v5-btn" onClick={() => { setMsg(''); setMode('idle'); }}>继续看看</button>}
        </div>
      )}
    </div>
  );
}

/* ================================================================ 商店 */
export function V5Shop({ run, onDone }) {
  const pend = run.pending;
  const [, setRev] = useState(0);
  const [pickRemove, setPickRemove] = useState(false);
  const bump = () => setRev((x) => x + 1);
  if (!pend || pend.type !== 'shop') return null;
  const leave = () => { const r = completeNode(run); onDone(r); };
  const cap = potionCap(run);
  return (
    <div className="v5-screen v5-overlay shop">
      <div className="v5-shop-head">
        <div className="v5-shop-sign">杂货铺 <small>「旅人，看看货吧。」</small></div>
        <GoldPill n={run.gold} />
      </div>
      <div className="v5-shop-body">
        <section className="v5-shop-cards">
          {pend.cards.map((it, i) => {
            const card = cardOf(it);
            const afford = run.gold >= it.price;
            return (
              <div key={i} className={`v5-shop-item ${it.sold ? 'sold' : ''}`}>
                <V5Card card={card} size="shop" dim={it.sold || !afford} onClick={() => { if (shopBuyCard(run, i)) bump(); }} />
                <div className={`v5-price ${afford ? '' : 'no'}`}>{it.sold ? '已售出' : `◈ ${it.price}`}</div>
              </div>
            );
          })}
        </section>
        <section className="v5-shop-side">
          <div className="v5-shop-row">
            {pend.relics.map((it, i) => {
              const r = RELICS[it.id];
              return (
                <button key={i} className={`v5-shop-relic ${it.sold ? 'sold' : ''}`} disabled={it.sold || run.gold < it.price}
                  {...tip(<RelicTip id={it.id} />, { w: 280 })}
                  onClick={() => { if (shopBuyRelic(run, i)) bump(); }}>
                  <RelicIcon art={r?.art} size={40} />
                  <span className="v5-shop-relic-name">{r?.name}</span>
                  <em>{r?.desc}</em>
                  <b>{it.sold ? '已售出' : `◈ ${it.price}`}</b>
                </button>
              );
            })}
          </div>
          <div className="v5-shop-row">
            {pend.potions.map((it, i) => {
              const pt = POTIONS[it.id];
              return (
                <button key={i} className={`v5-shop-potion ${it.sold ? 'sold' : ''}`} disabled={it.sold || run.gold < it.price || run.potions.length >= cap}
                  {...tip(<div className="v5-tipsmall"><b>{pt?.name}</b><p>{pt?.text}</p><p className="dim">药水栏 {run.potions.length}/{cap}</p></div>)}
                  onClick={() => { if (shopBuyPotion(run, i)) bump(); }}>
                  <span className="v5-shop-potion-ic">⚗</span>
                  <span className="v5-shop-relic-name">{pt?.name}</span>
                  <em>{pt?.text}</em>
                  <b>{it.sold ? '已售出' : `◈ ${it.price}`}</b>
                </button>
              );
            })}
          </div>
          <div className="v5-shop-row">
            <button className="v5-shop-service" disabled={pend.removed || run.gold < pend.removePrice} onClick={() => setPickRemove(true)}>
              <span className="v5-shop-relic-ic">✂</span>
              <span className="v5-shop-relic-name">移除一张牌</span>
              <em>从牌组中永久删去一张牌</em>
              <b>{pend.removed ? '已使用' : `◈ ${pend.removePrice}`}</b>
            </button>
          </div>
        </section>
      </div>
      <div className="v5-shop-foot">
        <button className="v5-btn big" onClick={leave}>离开商店</button>
      </div>
      {pickRemove && (
        <V5DeckModal run={run} title="选择要移除的卡牌" mode="pick" onClose={() => setPickRemove(false)}
          onPick={(c) => { if (shopRemoveCard(run, c.uid)) { setPickRemove(false); bump(); } }} />
      )}
    </div>
  );
}

/* ================================================================ 事件 */
export function V5Event({ run, onDone }) {
  const pend = run.pending;
  const [pickedIdx, setPickedIdx] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const [pickCard, setPickCard] = useState(null);
  const [, setRev] = useState(0);
  const ev = pend && pend.type === 'event' ? EVENTS.find((x) => x.id === pend.eventId) : null;
  if (!pend || pend.type !== 'event' || !ev) return null;

  const snapState = () => ({ hp: run.hp, maxHp: run.maxHp, gold: run.gold, deck: run.deck.length, relics: [...run.relics], potions: [...run.potions], statuses: { ...(run.statuses || {}) } });
  const applyOption = (idx) => {
    const opt = ev.options[idx];
    const snap = snapState();
    setPickedIdx(idx);
    if (opt.kind === 'remove') {
      if (run.gold < (opt.cost || 0)) return;
      setPickCard(idx); return;
    }
    if (['relic', 'maxhp_cost', 'potion_cost', 'status_cost', 'upgrade_cost', 'gamble'].includes(opt.kind) && run.gold < (opt.cost || 0)) return;
    if (resolveEvent(run, idx, {})) showOutcome(snap);
    else setPickedIdx(null);
  };
  const showOutcome = (snap) => {
    const lines = [];
    if (run.hp !== snap.hp) lines.push(run.hp > snap.hp ? `生命 +${run.hp - snap.hp}` : `生命 ${run.hp - snap.hp}`);
    if (run.maxHp !== snap.maxHp) lines.push(`最大生命 +${run.maxHp - snap.maxHp}`);
    if (run.gold !== snap.gold) lines.push(run.gold > snap.gold ? `灵玉 +${run.gold - snap.gold}` : `灵玉 ${run.gold - snap.gold}`);
    if (run.deck.length !== snap.deck.length) lines.push(run.deck.length > snap.deck.length ? `牌组 +${run.deck.length - snap.deck.length} 张` : `牌组 ${run.deck.length - snap.deck.length} 张`);
    if (run.potions.length !== snap.potions.length) lines.push(`获得药水：${POTIONS[run.potions[run.potions.length - 1]]?.name || ''}`);
    for (const r of run.relics) if (!snap.relics.includes(r)) lines.push(`获得遗物：${RELICS[r]?.name}`);
    for (const [k, v] of Object.entries(run.statuses || {})) { const before = snap.statuses[k] || 0; if (v > before) lines.push(`获得状态：${STATUS_META[k]?.name || k} +${v - before}`); }
    if (run.deck.some((c) => c.upgraded) && snap.deck === run.deck.length) lines.push('一张牌被永久升级了');
    setOutcome(lines.length ? lines.join('　·　') : '似乎什么也没有发生……');
  };
  const cont = () => { const r = completeNode(run); onDone(r); };

  return (
    <div className={`v5-screen v5-overlay event ev-${ev.id}`}>
      <div className="v5-event-scroll">
        <div className="v5-event-seal">？</div>
        <h2 className="v5-event-name">{ev.name}</h2>
        <p className="v5-event-desc">{ev.desc}</p>
        {!pend.resolved && pickCard == null && !outcome && (
          <div className="v5-event-options">
            {ev.options.map((opt, i) => {
              const needGold = opt.cost || 0;
              const poor = needGold > 0 && run.gold < needGold;
              const noCard = opt.kind === 'remove' && run.deck.length <= 1;
              return (
                <button key={i} className={`v5-btn event-opt ${poor || noCard ? 'disabled' : ''}`} onClick={() => { if (!poor && !noCard) applyOption(i); }}>
                  {opt.label}{poor && <small>（灵玉不足）</small>}
                </button>
              );
            })}
          </div>
        )}
        {outcome && (
          <div className="v5-event-outcome">
            <p className="v5-outcome">{outcome}</p>
            <button className="v5-btn big" onClick={cont}>继续前进</button>
          </div>
        )}
      </div>
      {pickCard != null && (
        <V5DeckModal run={run} title="选择要删去的卡牌" mode="pick" onClose={() => { setPickCard(null); setPickedIdx(null); }}
          onPick={(c) => {
            const snap = snapState();
            if (resolveEvent(run, pickCard, { cardUid: c.uid })) { setPickCard(null); showOutcome(snap); }
          }} />
      )}
    </div>
  );
}

/* ================================================================ 宝箱 */
export function V5Treasure({ run, onDone }) {
  const pend = run.pending;
  const [opened, setOpened] = useState(false);
  if (!pend || pend.type !== 'treasure') return null;
  const open = () => { if (openTreasure(run)) setOpened(true); };
  const cont = () => { const r = completeNode(run); onDone(r); };
  const relicId = pend.relic;
  const relic = relicId ? RELICS[relicId] : null;
  return (
    <div className="v5-screen v5-overlay treasure">
      <div className="v5-banner-title"><span className="v5-bt-orn">✦</span><h2>宝箱</h2><span className="v5-bt-orn">✦</span></div>
      {!opened ? (
        <div className="v5-chest-wrap">
          <button className="v5-chest" onClick={open} title="打开宝箱">
            <div className="v5-chest-lid" />
            <div className="v5-chest-body"><span className="v5-chest-lock">◈</span></div>
            <div className="v5-chest-glow" />
          </button>
          <button className="v5-btn big" onClick={open}>打开宝箱</button>
        </div>
      ) : (
        <div className="v5-treasure-loot">
          <div className="v5-loot-item gold"><span className="v5-loot-ic">◈</span><b>+{pend.gold}</b> 灵玉</div>
          {relic ? (
            <div className="v5-relic-card" {...tip(<RelicTip id={relicId} />, { w: 280 })}>
              <div className="v5-relic-big"><RelicIcon art={relic.art} size={72} /></div>
              <div><b>{relic.name}</b><em>{relic.desc}</em></div>
            </div>
          ) : <div className="v5-outcome">（这件宝箱里没有遗物了）</div>}
          <button className="v5-btn big" onClick={cont}>收入囊中，继续前进</button>
        </div>
      )}
    </div>
  );
}

/* ================================================================ 结算 */
export function V5End({ run, onHome }) {
  const won = run.won;
  const meta = CLS_META[run.heroId] || CLS_META.blade;
  const hero = HEROES[run.heroId];
  return (
    <div className={`v5-screen v5-overlay end ${won ? 'win' : 'lose'}`}>
      <div className="v5-end-glow" aria-hidden="true" />
      <div className="v5-end-card">
        <img className="v5-end-hero" src={meta.hero} alt="" draggable={false} />
        <h1>{won ? '远征完成' : '远征失败'}</h1>
        <p className="v5-end-sub">{won ? `你击倒了天守阁的主人，为「${ACT_NAMES[2]}」带来了黎明。` : `倒在了第 ${run.act + 1} 幕 · ${ACT_NAMES[run.act]} · 第 ${run.floor} 层。`}</p>
        <div className="v5-end-stats">
          <div><b>{run.act + 1}</b><span>抵达幕数</span></div>
          <div><b>{run.battles}</b><span>战斗场次</span></div>
          <div><b>{run.elites}</b><span>击败精英</span></div>
          <div><b>{run.deck.length}</b><span>牌组张数</span></div>
          <div><b>{run.path?.length || 0}</b><span>踏足节点</span></div>
        </div>
        <div className="v5-end-relics">
          {run.relics.map((id) => { const r = RELICS[id]; if (!r) return null; return <span key={id} className="v5-relic" {...tip(<RelicTip id={id} />, { w: 280 })}><RelicIcon art={r.art} size={34} /></span>; })}
        </div>
        <button className="v5-btn big" onClick={onHome}>返回主菜单</button>
      </div>
    </div>
  );
}