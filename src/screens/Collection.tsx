// @ts-nocheck
import React, { useMemo, useState } from 'react';
import { useGame, ALL_CARDS, CARD_MAP, CARDS } from '../state/store.tsx';
import { HEROES, HERO_LIST, RARITY_INFO } from '../game/content.js';
import { KEYWORDS } from '../game/cards.js';
import { SectionHeader, GlyphMedallion, ProgressBar, Modal, HeroPortrait } from '../ui/Chrome.tsx';
import Card, { RichText } from '../ui/Card.tsx';
import { sfx } from '../ui/audio.ts';
import { cardAIValue } from '../game/advisor.js';
import '../card-ui.css';

const PAGE_SIZE = 24;
const TYPE_LABEL = { unit: '单位', spell: '法术', gear: '装备', curse: '诅咒' };
const RARITY_FILTERS = [{ v: 'all', n: '全部' }, { v: 0, n: '普通' }, { v: 1, n: '稀有' }, { v: 2, n: '史诗' }, { v: 3, n: '传说' }];
const TYPE_FILTERS = [{ v: 'all', n: '全部类型' }, { v: 'unit', n: '单位' }, { v: 'spell', n: '法术' }, { v: 'gear', n: '装备' }, { v: 'curse', n: '诅咒' }];
const COST_FILTERS = [{ v: 'all', n: '全部费用' }, { v: '0', n: '0 费' }, { v: '1', n: '1 费' }, { v: '2', n: '2 费' }, { v: '3', n: '3 费' }, { v: '4', n: '4 费' }, { v: '5', n: '5 费+' }];
const SORT_OPTIONS = [['owned', '排序：已拥有优先'], ['rarity', '排序：稀有度'], ['cost', '排序：费用'], ['name', '排序：名称']];
// Neutral / special archetypes have no display names in the content data; give them short local labels for filtering.
const NEUTRAL_ARCH_NAME = { yokai: '百鬼', ronin: '浪人', caravan: '行商', spirit: '精怪', curse: '诅咒' };
const HERO_TAB_META = [
  { id: 'all', name: '全部', glyph: '全', color: '#ecc688', color2: '#ffe6b8', hero: false },
  ...HERO_LIST.map((h) => ({ id: h.id, name: h.name, glyph: h.kanji, color: h.color, color2: h.color2, hero: true })),
  { id: 'neutral', name: '中立', glyph: '旅', color: '#9fb4cc', color2: '#dbe7f5', hero: false },
  { id: 'special', name: '特殊', glyph: '咒', color: '#c99bff', color2: '#ffe0f5', hero: false },
];

function cardMeta(card) {
  if (!card) return { heroName: '', archName: '', color: '#ecc688', color2: '#ffe6b8', glyph: '牌' };
  if (card.hero === 'neutral') return { heroName: '中立', archName: NEUTRAL_ARCH_NAME[card.archetype] || '', color: '#9fb4cc', color2: '#dbe7f5', glyph: '旅' };
  if (card.hero === 'special') return { heroName: '特殊', archName: NEUTRAL_ARCH_NAME[card.archetype] || '诅咒', color: '#c99bff', color2: '#ffe0f5', glyph: '咒' };
  const h = HEROES[card.hero];
  if (!h) return { heroName: '', archName: '', color: '#ecc688', color2: '#ffe6b8', glyph: '牌' };
  return { heroName: h.name, archName: h.archetypes?.[card.archetype]?.name || '', color: h.color, color2: h.color2, glyph: h.kanji };
}

function heroGroupName(id) {
  if (id === 'all') return '';
  if (id === 'neutral') return '中立';
  if (id === 'special') return '特殊';
  return HEROES[id]?.name || '';
}

function archOptionsFor(heroF) {
  if (!heroF || heroF === 'all') return [];
  if (heroF === 'neutral') return Object.entries(NEUTRAL_ARCH_NAME).filter(([k]) => k !== 'curse').map(([id, name]) => ({ id, name }));
  if (heroF === 'special') return [{ id: 'curse', name: '诅咒' }];
  const h = HEROES[heroF];
  if (!h) return [];
  return Object.entries(h.archetypes || {}).map(([id, a]) => ({ id, name: a.name }));
}

function heroTint(heroF) {
  const t = HERO_TAB_META.find((x) => x.id === heroF);
  return t || HERO_TAB_META[0];
}

function kwKey(k) { return typeof k === 'string' ? k : k && k.k; }

export default function CollectionScreen() {
  const { profile, mutate, craftCard, pushToast, nav } = useGame();
  const [heroF, setHeroF] = useState('all');
  const [archF, setArchF] = useState('all');
  const [rarityF, setRarityF] = useState('all');
  const [typeF, setTypeF] = useState('all');
  const [costF, setCostF] = useState('all');
  const [kwF, setKwF] = useState('all');
  const [search, setSearch] = useState('');
  const [ownedOnly, setOwnedOnly] = useState(false);
  const [sort, setSort] = useState('owned');
  const [page, setPage] = useState(0);
  const [detailId, setDetailId] = useState(null);
  const [tab, setTab] = useState('base');

  const ownedCount = (id) => profile.collection[id] || 0;
  const collected = useMemo(() => ALL_CARDS.filter((c) => ownedCount(c.id) > 0).length, [profile.collection]);
  const groupStats = useMemo(() => {
    const out = {};
    for (const t of HERO_TAB_META) {
      const list = t.id === 'all' ? ALL_CARDS : ALL_CARDS.filter((c) => c.hero === t.id);
      out[t.id] = { owned: list.filter((c) => (profile.collection[c.id] || 0) > 0).length, total: list.length };
    }
    return out;
  }, [profile.collection]);

  const archOptions = useMemo(() => archOptionsFor(heroF), [heroF]);
  const heroTintInfo = heroTint(heroF);
  const activeArch = archOptions.find((o) => o.id === archF) || null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = ALL_CARDS.filter((c) => {
      if (heroF !== 'all' && c.hero !== heroF) return false;
      if (archF !== 'all' && c.archetype !== archF) return false;
      if (rarityF !== 'all' && c.rarity !== rarityF) return false;
      if (typeF !== 'all' && c.type !== typeF) return false;
      if (costF !== 'all') {
        const cc = c.cost || 0;
        if (costF === '5' ? cc < 5 : cc !== Number(costF)) return false;
      }
      if (kwF !== 'all' && !(c.keywords || []).some((k) => kwKey(k) === kwF)) return false;
      if (ownedOnly && ownedCount(c.id) <= 0) return false;
      if (q) {
        const hay = `${c.name} ${c.desc || ''} ${c.tribe || ''} ${(c.keywords || []).map((k) => KEYWORDS[kwKey(k)]?.name || '').join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    list = list.slice().sort((a, b) => {
      if (sort === 'cost') return (a.cost || 0) - (b.cost || 0) || a.name.localeCompare(b.name, 'zh');
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh');
      if (sort === 'owned') return (ownedCount(b.id) > 0 ? 1 : 0) - (ownedCount(a.id) > 0 ? 1 : 0) || b.rarity - a.rarity;
      return b.rarity - a.rarity || (a.hero === 'neutral' ? 1 : 0) - (b.hero === 'neutral' ? 1 : 0) || (a.cost || 0) - (b.cost || 0) || a.name.localeCompare(b.name, 'zh');
    });
    return list;
  }, [heroF, archF, rarityF, typeF, costF, kwF, search, ownedOnly, sort, profile.collection]);

  const filteredOwned = useMemo(() => filtered.filter((c) => ownedCount(c.id) > 0).length, [filtered, profile.collection]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const pageItems = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const dirty = heroF !== 'all' || archF !== 'all' || rarityF !== 'all' || typeF !== 'all' || costF !== 'all' || kwF !== 'all' || search.trim() !== '' || ownedOnly || sort !== 'owned';

  const selectHero = (id) => { setHeroF(id); setArchF('all'); setPage(0); sfx('click'); };
  const setFilter = (fn) => { fn(); setPage(0); };
  const resetFilters = () => {
    setHeroF('all'); setArchF('all'); setRarityF('all'); setTypeF('all'); setCostF('all'); setKwF('all');
    setSearch(''); setOwnedOnly(false); setSort('owned'); setPage(0); sfx('click');
  };

  const detail = detailId ? CARD_MAP[detailId] : null;
  const detailMeta = detail ? cardMeta(detail) : null;
  const dOwned = detail ? ownedCount(detail.id) : 0;
  const dRar = detail ? RARITY_INFO[detail.rarity] : null;
  const dUp = detail?.up || null;
  const upActive = tab === 'up' && !!dUp;
  const craftCost = detail ? RARITY_INFO[detail.rarity].craft : 0;
  const dCost = detail ? (upActive ? (dUp.cost ?? detail.cost) : detail.cost) : 0;
  const dAtk = detail && upActive ? (dUp.atk ?? detail.atk) : detail?.atk;
  const dHp = detail && upActive ? (dUp.hp ?? detail.hp) : detail?.hp;
  const dRange = detail && upActive ? (dUp.range ?? detail.range) : detail?.range;
  const dKeywords = detail ? ((upActive && dUp.keywords ? dUp.keywords : detail.keywords) || []) : [];
  const dKwList = dKeywords.map((k) => (typeof k === 'string' ? { k, v: 1 } : k)).filter((k) => k && KEYWORDS[k.k]);
  const dDesc = detail ? ((upActive && dUp.desc ? dUp.desc : detail.desc) || '没有特殊效果。') : '';
  const dTribe = detail && detail.tribe && !['法术', '装备', '诅咒'].includes(detail.tribe) ? detail.tribe : '';
  const dTarget = detail && detail.target && detail.target !== 'none'
    ? (detail.target === 'enemyUnit' ? '需要指定敌军' : detail.target === 'allyUnit' ? '需要指定友军' : '需要指定单位') : '';

  const doCraft = () => {
    if (!detail) return;
    const res = craftCard(detail.id);
    if (res.ok) { setTab('base'); }
  };

  return (
    <div className="page-shell collection-screen kui-collection">
      <div className="page-bg collection-bg"><div className="page-sun" /><div className="page-mountains" /></div>
      <div className="page-inner">
        <SectionHeader kanji="鉴" title="万象图鉴" subtitle="查看全部卡牌效果，用星屑合成任意未收录卡牌" right={<div className="collection-head-right"><div className="col-progress"><span>可收集图鉴</span><b>{collected} <i>/ {ALL_CARDS.length}</i></b><ProgressBar value={collected} max={ALL_CARDS.length} color="#ffd27a" height={6} /></div><div className="shop-wallet"><span className="cur-ico shard">屑</span><b>{profile.shards}</b></div></div>} />

        <div className="collection-summary kui-col-summary">
          <div className="col-hero-tabs" role="tablist" aria-label="按英雄筛选图鉴">
            {HERO_TAB_META.map((t) => {
              const st = groupStats[t.id] || { owned: 0, total: 0 };
              const pct = st.total ? Math.round((st.owned / st.total) * 100) : 0;
              return (
                <button key={t.id} type="button" role="tab" aria-selected={heroF === t.id}
                  className={`col-hero-tab ${heroF === t.id ? 'active' : ''} ${t.id === 'all' ? 'tab-all' : ''}`}
                  style={{ ['--hc']: t.color, ['--hc2']: t.color2 }}
                  onClick={() => selectHero(t.id)} title={`${t.name} · 已收录 ${st.owned} / ${st.total}`}>
                  {t.hero
                    ? <span className="cht-portrait"><HeroPortrait heroId={t.id} size={34} active={heroF === t.id} /></span>
                    : <span className="cht-glyph">{t.glyph}</span>}
                  <span className="cht-main">
                    <b>{t.name}</b>
                    <i>已收录 <em>{st.owned}</em>/{st.total}</i>
                  </span>
                  <span className="cht-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>
                </button>
              );
            })}
          </div>
          <div className="kui-col-meta-row">
            <div className="cs-meta kui-col-meta"><GlyphMedallion glyph="典" size={28} color="#ffd27a" /><span>全卡池 <b>{CARDS.length}</b> 张（含衍生物与诅咒）· 可收集 <b>{ALL_CARDS.length}</b> 张 · 重复卡自动分解为星屑</span></div>
            <div className="kui-col-legend" aria-hidden="true">
              <span><i className="kui-legend-dot owned" />已收录：彩色卡面 + 稀有度/英雄辉光</span>
              <span><i className="kui-legend-dot locked" />未收录：灰阶卡面 + 锁标，可消耗星屑合成</span>
            </div>
          </div>
        </div>

        <div className="filter-bar kui-col-filters" style={{ ['--hc']: heroTintInfo.color }}>
          <div className="filter-row kui-filter-row">
            <div className="filter-group kui-arch-group" role="group" aria-label="流派筛选">
              {archOptions.length > 0 ? (
                <>
                  <span className="kui-filter-label">流派</span>
                  <button type="button" className={`kui-arch-chip ${archF === 'all' ? 'on' : ''}`} onClick={() => { setFilter(() => setArchF('all')); sfx('click'); }}>全部流派</button>
                  {archOptions.map((o) => (
                    <button key={o.id} type="button" className={`kui-arch-chip ${archF === o.id ? 'on' : ''}`} onClick={() => { setFilter(() => setArchF(o.id)); sfx('click'); }}>{o.name}</button>
                  ))}
                </>
              ) : (
                <span className="kui-arch-hint">选择上方英雄页签后，可按该英雄的流派进一步筛选。</span>
              )}
            </div>
            <div className="filter-group kui-rarity-group" role="group" aria-label="稀有度筛选">
              <span className="kui-filter-label">稀有度</span>
              {RARITY_FILTERS.map((f) => (
                <button key={f.v} type="button" className={`chip-filter kui-rarity-chip ${rarityF === f.v ? 'on' : ''}`}
                  style={f.v !== 'all' ? { ['--rc']: RARITY_INFO[f.v].color } : undefined}
                  onClick={() => { setFilter(() => setRarityF(f.v)); sfx('click'); }}>
                  {f.v !== 'all' && <i className="kui-chip-dot" style={{ background: RARITY_INFO[f.v].color }} />}{f.n}
                </button>
              ))}
            </div>
          </div>
          <div className="filter-row kui-filter-row">
            <div className="filter-group kui-type-group" role="group" aria-label="类型筛选">
              <span className="kui-filter-label">类型</span>
              {TYPE_FILTERS.map((f) => (
                <button key={f.v} type="button" className={`chip-filter ${typeF === f.v ? 'on' : ''}`} onClick={() => { setFilter(() => setTypeF(f.v)); sfx('click'); }}>{f.n}</button>
              ))}
            </div>
            <div className="filter-group kui-cost-group" role="group" aria-label="费用筛选">
              <span className="kui-filter-label">费用</span>
              {COST_FILTERS.map((f) => (
                <button key={f.v} type="button" className={`chip-filter kui-cost-chip ${costF === f.v ? 'on' : ''}`} onClick={() => { setFilter(() => setCostF(f.v)); sfx('click'); }}>{f.n}</button>
              ))}
            </div>
          </div>
          <div className="filter-row kui-filter-row kui-search-row">
            <label className="kui-kw-select-wrap"><span className="kui-filter-label">关键词</span>
              <select className="filter-select kui-kw-select" value={kwF} onChange={(e) => { setFilter(() => setKwF(e.target.value)); sfx('click'); }} aria-label="关键词筛选">
                <option value="all">全部关键词</option>
                {Object.entries(KEYWORDS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
              </select>
            </label>
            <div className="filter-search kui-search"><span>搜</span><input value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder="搜索卡名、描述、关键词…" aria-label="搜索卡牌" /></div>
            <label className="filter-check kui-check"><input type="checkbox" checked={ownedOnly} onChange={(e) => { setOwnedOnly(e.target.checked); setPage(0); }} />仅看已拥有</label>
            <select className="filter-select kui-sort-select" value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }} aria-label="排序方式">
              {SORT_OPTIONS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
            </select>
            <button type="button" className="kui-reset-btn" disabled={!dirty} onClick={resetFilters}>重置筛选</button>
          </div>
        </div>

        <div className="collection-result-line kui-result-line">
          <span>共 <b>{filtered.length}</b> 张卡牌 · 已收录 <b>{filteredOwned}</b> 张{heroGroupName(heroF) ? ` · ${heroGroupName(heroF)}` : ''}{activeArch ? ` · ${activeArch.name}` : ''}</span>
          <span>第 {safePage + 1} / {pages} 页</span>
        </div>

        {pageItems.length === 0 ? (
          <div className="empty-state"><GlyphMedallion glyph="空" size={70} color="#9a8fa7" /><b>没有找到符合条件的卡牌</b><span>试着调整筛选条件或清空搜索词。</span><button type="button" className="btn ghost small" onClick={resetFilters}>重置全部筛选</button></div>
        ) : (
          <div className="collection-grid kui-col-grid kui-card-grid">
            {pageItems.map((card) => {
              const cnt = ownedCount(card.id);
              const rar = RARITY_INFO[card.rarity];
              const meta = cardMeta(card);
              return (
                <article key={card.id} className={`col-card kui-col-card ${cnt > 0 ? 'owned' : 'unowned'}`}
                  style={{ ['--rc']: rar.color, ['--hc']: meta.color, ['--hc2']: meta.color2 }}>
                  <div className="kui-col-frame">
                    <Card card={card} dim={cnt <= 0} className="kui-col-cardface" onClick={() => { sfx('click'); setDetailId(card.id); setTab('base'); }}
                      title={`${card.name} · ${rar.name} · ${meta.heroName || '卡牌'}${cnt > 0 ? ` · 已收录 ×${cnt}` : ' · 未收录'}`} />
                    {cnt <= 0 && (
                      <div className="kui-col-lock" aria-hidden="true">
                        <span className="kui-col-lock-ico">锁</span>
                        <b>未收录</b>
                        <i>合成需要 {rar.craft} 星屑</i>
                      </div>
                    )}
                    {cnt > 0 && card.rarity === 3 && <span className="col-foil" />}
                  </div>
                  <div className="kui-col-foot">
                    <div className="kui-col-foot-row">
                      <span className="kui-rar-tag" style={{ color: rar.color, borderColor: `color-mix(in srgb, ${rar.color} 45%, transparent)` }}><i style={{ background: rar.color }} />{rar.name}</span>
                      {cnt > 0
                        ? <span className="kui-state-tag owned"><i />已收录 ×{cnt}</span>
                        : <span className="kui-state-tag locked"><i />未收录</span>}
                    </div>
                    <div className="kui-col-foot-row">
                      <span className="kui-hero-tag" title={`${meta.heroName}${meta.archName ? ` · ${meta.archName}` : ''}`}><i style={{ background: meta.color }} />{meta.heroName}{meta.archName ? ` · ${meta.archName}` : ''}</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {pages > 1 && (
          <div className="pager kui-pager">
            <button type="button" className="btn ghost small" disabled={safePage <= 0} onClick={() => setPage(safePage - 1)}>‹ 上一页</button>
            <div className="pager-nums">
              {Array.from({ length: pages }).map((_, i) => {
                if (pages > 9 && Math.abs(i - safePage) > 2 && i !== 0 && i !== pages - 1) return null;
                return <button type="button" key={i} className={`pager-num ${i === safePage ? 'on' : ''}`} onClick={() => setPage(i)}>{i + 1}</button>;
              })}
            </div>
            <button type="button" className="btn ghost small" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)}>下一页 ›</button>
          </div>
        )}
      </div>

      {detail && (
        <Modal open onClose={() => setDetailId(null)} wide className="card-detail-modal kui-card-detail">
          <div className="cdm-layout kui-cdm" style={{ ['--rc']: dRar.color, ['--hc']: detailMeta.color, ['--hc2']: detailMeta.color2 }}>
            <div className="cdm-left kui-cdm-left">
              <div className="kui-cdm-herohead">
                <span className="kui-cdm-heroglyph">{detailMeta.glyph}</span>
                <span className="kui-cdm-herotext"><b>{detailMeta.heroName || '卡牌'}</b><i>{detailMeta.archName || TYPE_LABEL[detail.type] || '卡牌'}</i></span>
              </div>
              <div className={`cdm-card-stage kui-cdm-stage r${detail.rarity}`} style={{ ['--rc']: dRar.color }}>
                <div className="cdm-glow" />
                <Card card={detail} upgraded={upActive} className="cdm-card" />
              </div>
              {dUp && (
                <div className="cdm-tabs kui-cdm-tabs">
                  <button type="button" className={tab === 'base' ? 'on' : ''} onClick={() => { setTab('base'); sfx('click'); }}>基础形态</button>
                  <button type="button" className={tab === 'up' ? 'on' : ''} onClick={() => { setTab('up'); sfx('click'); }}>升级形态 +</button>
                </div>
              )}
              <div className={`kui-cdm-ownbox ${dOwned > 0 ? 'owned' : 'locked'}`}>
                <span className="kui-cdm-ownico">{dOwned > 0 ? '有' : '锁'}</span>
                <span className="kui-cdm-owntext">
                  <b>{dOwned > 0 ? `已收录 · 拥有 ${dOwned} 张` : '尚未收录'}</b>
                  <i>{dOwned > 0 ? `图鉴编号 ${detail.id}${dOwned > 1 ? ` · 重复 ${dOwned - 1} 张` : ''}` : `合成需要 ${craftCost} 星屑 · 当前持有 ${profile.shards}`}</i>
                </span>
              </div>
            </div>
            <div className="cdm-right kui-cdm-right">
              <div className="cdm-kicker kui-cdm-kicker">
                <span className="kui-cdm-chip rar" style={{ color: dRar.color, borderColor: `color-mix(in srgb, ${dRar.color} 50%, transparent)` }}><i style={{ background: dRar.color }} />{dRar.name}</span>
                <span className="kui-cdm-chip type">{TYPE_LABEL[detail.type] || '卡牌'}{dTribe ? ` · ${dTribe}` : ''}</span>
                {detail.unplayable && <span className="kui-cdm-chip bad">无法打出</span>}
                {dTarget && <span className="kui-cdm-chip target">{dTarget}</span>}
                <span className="kui-cdm-no">NO. {detail.id}</span>
              </div>
              <h2 className="cdm-name kui-cdm-name">{detail.name}{upActive ? ' +' : ''}</h2>
              <div className="kui-cdm-facts">
                <div><span>费用</span><b className="cost">{dCost}</b></div>
                {detail.type === 'unit' && <div><span>攻击</span><b className="atk">{dAtk}</b></div>}
                {detail.type === 'unit' && <div><span>生命</span><b className="hp">{dHp}</b></div>}
                <div><span>稀有度</span><b style={{ color: dRar.color }}>{dRar.name}</b></div>
                <div><span>英雄</span><b style={{ color: detailMeta.color }}>{detailMeta.heroName || '—'}</b></div>
                <div><span>流派</span><b>{detailMeta.archName || '通用'}</b></div>
                <div><span>类型</span><b>{TYPE_LABEL[detail.type] || '卡牌'}{dTribe ? ` · ${dTribe}` : ''}</b></div>
                {detail.type === 'unit' && <div><span>射程</span><b>{dRange === 'ranged' ? '远程' : '近战'}</b></div>}
              </div>
              <div className="kui-ai-rating">
                {(() => {
                  const ai = cardAIValue(detail.id, upActive);
                  return (
                    <>
                      <div className="kui-ai-rating-head"><b>AI 平衡评估</b><span className={ai.winRateDelta > 1 ? 'up' : ai.winRateDelta < -1 ? 'down' : 'flat'}>{ai.winRateDelta > 0 ? '+' : ''}{ai.winRateDelta.toFixed(1)}%</span></div>
                      <div className="kui-ai-rating-note">来自 KamiNet 价值头在 293 卡池上的 8 种子平衡报告：出牌净胜率影响；powerScore {ai.powerScore > 0 ? '+' : ''}{ai.powerScore.toFixed(2)}。</div>
                    </>
                  );
                })()}
              </div>
              <div className="cdm-text kui-cdm-text"><RichText text={dDesc} /></div>
              {dUp && (
                <div className="cdm-up-note kui-cdm-upnote">
                  <b>升级变化：</b>
                  {typeof dUp.cost === 'number' && dUp.cost < detail.cost ? `费用 ${detail.cost} → ${dUp.cost}；` : ''}
                  {dUp.atk != null || dUp.hp != null ? `攻击 ${detail.atk} → ${dUp.atk ?? detail.atk}；生命 ${detail.hp} → ${dUp.hp ?? detail.hp}；` : ''}
                  {dUp.desc && dUp.desc !== detail.desc ? '效果文字发生变化；' : ''}效果数值增强。
                </div>
              )}
              {detail.flavor && <div className="cdm-flavor kui-cdm-flavor">「{detail.flavor}」</div>}
              <div className="kui-cdm-section-title">关键词</div>
              <div className="cdm-keywords kui-cdm-kws">
                {dKwList.map((k, i) => {
                  const info = KEYWORDS[k.k]; if (!info) return null;
                  return <div key={`${k.k}-${i}`} className="cdm-kw kui-cdm-kw"><b>{info.name}{info.valued ? ' ' + k.v : ''}</b><span>{info.desc}</span></div>;
                })}
                {dKwList.length === 0 && <span className="cdm-nokw kui-cdm-nokw">这张牌没有关键词。</span>}
              </div>
              <div className="cdm-owned-line kui-cdm-ownedline">
                {dOwned > 0 ? <><span className="owned-dot" />已拥有 <b>{dOwned}</b> 张{dOwned > 1 ? `（重复 ${dOwned - 1} 张）` : ''}</> : <>尚未收录 · 合成需要 <b>{craftCost}</b> 星屑（当前持有 {profile.shards}）</>}
              </div>
              <div className="cdm-actions kui-cdm-actions">
                {dOwned > 0 ? (
                  <>
                    <button type="button" className="btn primary" disabled>已收录</button>
                    <button type="button" className="btn ghost" onClick={() => { setDetailId(null); nav('packs'); }}>去开卡包</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn primary" disabled={profile.shards < craftCost} onClick={doCraft}><span className="cur-ico shard">屑</span>合成 · {craftCost} 星屑</button>
                    <button type="button" className="btn ghost" disabled={profile.shards >= craftCost} onClick={() => { setDetailId(null); nav('packs'); }}>星屑不足，去开包</button>
                  </>
                )}
                <button type="button" className="btn ghost" onClick={() => setDetailId(null)}>关闭</button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
