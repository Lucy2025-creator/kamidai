// @ts-nocheck
// Unified deck viewer & deck builder — card-first: decks and card pools are shown as real Card faces in responsive grids.
import React, { useEffect, useMemo, useState } from 'react';
import { useGame, ALL_CARDS } from '../state/store.tsx';
import { CARD_MAP } from '../game/cards.js';
import { getVariant, KEYWORDS } from '../game/engine.js';
import { HEROES, ARCHETYPE_KEYS, RARITY_INFO, autoDeck } from '../game/content.js';
import { Modal } from './Chrome.tsx';
import Card, { RichText } from './Card.tsx';
import { sfx } from './audio.ts';
import '../card-ui.css';

const TYPE_LABEL = { unit: '单位', spell: '法术', gear: '装备', curse: '诅咒' };
const TARGET_TEXT = { enemyUnit: '指定敌军', allyUnit: '指定友军', anyUnit: '指定单位' };
const COST_FILTERS = [['all', '全部费用'], ['01', '0–1 费'], ['2', '2 费'], ['3', '3 费'], ['4', '4 费'], ['5', '5 费+']];

export function deckStats(deck) {
  let costSum = 0, units = 0, spells = 0, gears = 0;
  const curve = [0, 0, 0, 0, 0, 0, 0, 0];
  const kws = {};
  for (const d of deck || []) {
    const card = CARD_MAP[typeof d === 'string' ? d : d.cardId]; if (!card) continue;
    const v = getVariant(card, typeof d === 'object' && d.upgraded);
    costSum += v.cost || 0;
    if (v.type === 'unit') units += 1; else if (v.type === 'spell') spells += 1; else if (v.type === 'gear') gears += 1;
    curve[Math.min(7, v.cost || 0)] += 1;
    for (const k of v.keywords || []) { const kk = typeof k === 'string' ? k : k.k; kws[kk] = (kws[kk] || 0) + 1; }
  }
  const count = (deck || []).length;
  return { count, avg: count ? costSum / count : 0, units, spells, gears, curve, kws };
}

export function CardRow({ card, upgraded = false, right = null, onClick = null, className = '', highlight = false }) {
  if (!card) return null;
  const v = getVariant(card, upgraded);
  const rar = RARITY_INFO[v.rarity || 0];
  const kws = (v.keywords || []).map((k) => (typeof k === 'string' ? { k, v: 1 } : k));
  const target = v.target && v.target !== 'none' ? TARGET_TEXT[v.target] || '指定目标' : '';
  const archName = card.hero && card.hero !== 'neutral' && card.hero !== 'special' ? HEROES[card.hero]?.archetypes?.[card.archetype]?.name : '';
  return (
    <div className={`crow r${v.rarity || 0} ${onClick ? 'clickable' : ''} ${className} ${highlight ? 'hl' : ''}`}
      style={{ ['--rc']: rar.color }} onClick={onClick || undefined}>
      <div className="crow-cost">{v.cost}</div>
      <div className="crow-main">
        <div className="crow-head">
          <b className="crow-name">{v.name}{upgraded ? <em>+</em> : null}</b>
          <span className="crow-type">{TYPE_LABEL[v.type] || ''}{v.type === 'unit' ? ` · ${v.range === 'ranged' ? '远程' : '近战'}` : ''}</span>
          {archName && <span className="crow-arch">{archName}</span>}
          {rar && <span className={`crow-rarity rr${v.rarity || 0}`}>{rar.name}</span>}
          {v.type === 'unit' && <span className="crow-stats">攻 {v.atk} / 血 {v.hp}</span>}
          {target && <span className="crow-need">{target}</span>}
          {kws.map((k, i) => <span key={i} className="crow-kw">{KEYWORDS[k.k]?.name || k.k}{KEYWORDS[k.k]?.valued ? ' ' + k.v : ''}</span>)}
          <span className="crow-spacer" />
          {right}
        </div>
        {v.desc ? <div className="crow-desc"><RichText text={v.desc} /></div> : <div className="crow-desc crow-empty">没有特殊效果</div>}
      </div>
    </div>
  );
}

/** Responsive grid of full Card faces. Sizing is controlled with --kg-min / --kg-max / --kg-gap CSS vars. */
export function CardGrid({ children, className = '', style = null }) {
  return <div className={`kui-card-grid ${className}`} style={style || undefined}>{children}</div>;
}

/** One sized grid cell containing a real Card face plus an optional action row. */
export function CardTile({ card, upgraded = false, className = '', onClick = null, action = null, inDeck = false, title = null }) {
  if (!card) return null;
  const clickable = !!onClick;
  return (
    <div className={`kui-tile ${inDeck ? 'in-deck' : ''} ${clickable ? 'kui-tile-clickable' : ''} ${className}`}>
      <div className="kui-tile-card">
        <Card card={card} upgraded={upgraded} onClick={onClick || undefined} title={title || undefined} />
      </div>
      {action && <div className="kui-tile-actions">{action}</div>}
    </div>
  );
}

function CurveBars({ curve, count }) {
  const max = Math.max(1, ...curve);
  return (
    <div className="curve-bars">
      {curve.map((v, i) => (
        <div key={i} className="curve-col" title={`${i} 费：${v} 张`}>
          <div className="curve-bar-wrap"><i style={{ height: `${Math.max(4, (v / max) * 100)}%` }} /></div>
          <span>{i}</span>
        </div>
      ))}
    </div>
  );
}

function DeckSummary({ deck, compact = false }) {
  const st = deckStats(deck);
  const kwTop = Object.entries(st.kws).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return (
    <div className={`deck-summary ${compact ? 'compact' : ''}`}>
      <div className="ds-numbers">
        <div><span>张数</span><b>{st.count}</b></div>
        <div><span>平均费用</span><b>{st.avg.toFixed(1)}</b></div>
        <div><span>单位 / 法术 / 装备</span><b>{st.units} / {st.spells} / {st.gears}</b></div>
      </div>
      <div className="ds-curve">
        <CurveBars curve={st.curve} count={st.count} />
        <div className="ds-kws">
          {kwTop.length ? kwTop.map(([k, n]) => <span key={k} className="ds-kw">{KEYWORDS[k]?.name || k} ×{n}</span>) : <span className="ds-kw muted">无关键词</span>}
        </div>
      </div>
    </div>
  );
}

// Turn any deck entry (id string, {cardId, upgraded}, ...) into a normalized, cost-sorted list.
export function normalizeDeck(deck) {
  const list = [];
  for (const d of deck || []) {
    const entry = typeof d === 'string' ? { cardId: d, upgraded: false } : d;
    if (!entry) continue;
    const card = CARD_MAP[entry.cardId];
    if (!card) continue;
    list.push({ cardId: entry.cardId, upgraded: !!entry.upgraded, _cost: getVariant(card, entry.upgraded).cost ?? card.cost ?? 0, _name: card.name || '' });
  }
  return list.sort((a, b) => a._cost - b._cost || a._name.localeCompare(b._name, 'zh') || (a.upgraded ? 1 : 0) - (b.upgraded ? 1 : 0));
}

export function DeckViewerModal({ open, onClose, deck, title = '牌组', subtitle = '' }) {
  if (!open) return null;
  const sorted = normalizeDeck(deck);
  return (
    <Modal open={open} onClose={onClose} wide className="deck-viewer-modal kui-deck-viewer-modal">
      <div className="kui-deck-viewer">
        <div className="ui-modal-head kui-deck-head">
          <div><h2>{title}</h2><p>{subtitle || '按费用排序 · 以完整卡面展示，每一张牌的效果都能直接读到'}</p></div>
          <span className="ui-modal-count">共 {sorted.length} 张</span>
        </div>
        <DeckSummary deck={sorted} />
        <div className="kui-deck-scroll" tabIndex={-1}>
          {sorted.length === 0 ? <div className="db-empty">牌组里还没有卡牌。</div> : (
            <CardGrid className="kui-deck-grid">
              {sorted.map((d, i) => {
                const card = CARD_MAP[d.cardId];
                return <CardTile key={`${d.cardId}-${i}`} card={card} upgraded={d.upgraded}
                  title={`${card.name}${d.upgraded ? '+' : ''} · ${d._cost} 费`} />;
              })}
            </CardGrid>
          )}
        </div>
        <div className="ui-modal-actions kui-deck-actions">
          <span className="hint-text">按费用从低到高排列，同名卡按原样逐张展示；卡面上的费用、攻血、关键词与效果文字均为完整信息。</span>
          <div style={{ flex: 1 }} />
          <button className="btn primary" onClick={onClose}>关闭</button>
        </div>
      </div>
    </Modal>
  );
}

export function DeckBuilderModal({ open, onClose, heroId, onSaved = null }) {
  const g = useGame();
  const { profile, saveCustomDeck, pushToast } = g;
  const hero = HEROES[heroId] || HEROES.blade;
  const archetypes = ARCHETYPE_KEYS[heroId] || [];
  const [deck, setDeck] = useState([]);
  const [arch, setArch] = useState('all');
  const [type, setType] = useState('all');
  const [cost, setCost] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const saved = profile.customDecks?.[heroId]?.cards;
    if (saved?.length) setDeck(saved.map((d) => ({ ...d })));
    else setDeck(autoDeck(heroId, archetypes[0], 24, 7, 0.4, 0).map((d) => ({ cardId: d.cardId, upgraded: false })));
    setArch('all'); setType('all'); setCost('all'); setSearch(''); setPage(0); setError('');
  }, [open, heroId]);

  const pool = useMemo(() => {
    return ALL_CARDS.filter((c) => (c.hero === heroId || c.hero === 'neutral') && ['unit', 'spell', 'gear'].includes(c.type) && !c.unplayable)
      .sort((a, b) => (a.cost || 0) - (b.cost || 0) || (a.type || '').localeCompare(b.type || '') || a.name.localeCompare(b.name, 'zh'));
  }, [heroId]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pool.filter((c) => {
      if (type !== 'all' && c.type !== type) return false;
      if (cost !== 'all') {
        const cc = c.cost || 0;
        if (cost === '01' ? cc > 1 : cost === '5' ? cc < 5 : cc !== parseInt(cost, 10)) return false;
      }
      if (arch !== 'all') {
        if (arch === 'neutral' ? c.hero !== 'neutral' : c.archetype !== arch) return false;
      }
      if (q && !(c.name.toLowerCase().includes(q) || (c.desc || '').toLowerCase().includes(q) || (c.tribe || '').includes(q))) return false;
      return true;
    });
  }, [pool, arch, type, cost, search]);
  const PAGE = 10;
  const maxPage = Math.max(0, Math.ceil(filtered.length / PAGE) - 1);
  const curPage = Math.min(page, maxPage);
  const pageCards = filtered.slice(curPage * PAGE, curPage * PAGE + PAGE);
  useEffect(() => { if (page > maxPage) setPage(maxPage); }, [maxPage, page]);

  const counts = useMemo(() => { const m = {}; for (const d of deck) m[d.cardId] = (m[d.cardId] || 0) + 1; return m; }, [deck]);
  const add = (card) => {
    if (deck.length >= 30) { setError('牌组最多 30 张'); return; }
    if ((counts[card.id] || 0) >= 2) { setError(`「${card.name}」最多带 2 张`); return; }
    setError('');
    setDeck((d) => [...d, { cardId: card.id, upgraded: false }]);
    sfx('click');
  };
  const removeIdx = (idx) => { setError(''); setDeck((d) => d.filter((_, i) => i !== idx)); sfx('click'); };
  const autoFill = () => {
    setError('');
    setDeck(autoDeck(heroId, archetypes[0], 24, 7, 0.4, 0).map((d) => ({ cardId: d.cardId, upgraded: false })));
    sfx('select');
  };
  const save = () => {
    if (deck.length < 20) { setError('至少需要 20 张牌'); return; }
    if (deck.length > 30) { setError('最多 30 张牌'); return; }
    const res = saveCustomDeck(heroId, deck);
    if (!res.ok) { setError(res.error || '保存失败'); return; }
    setError('');
    onSaved?.(deck);
    onClose?.();
  };
  const sortedDeck = useMemo(() => deck.map((d, i) => ({ ...d, _i: i })).sort((a, b) => {
    const ca = CARD_MAP[a.cardId], cb = CARD_MAP[b.cardId];
    const va = ca ? getVariant(ca, a.upgraded).cost ?? ca.cost ?? 0 : 0;
    const vb = cb ? getVariant(cb, b.upgraded).cost ?? cb.cost ?? 0 : 0;
    return va - vb || a._i - b._i;
  }), [deck]);
  const st = deckStats(deck);

  return (
    <Modal open={open} onClose={onClose} wide className="deck-builder-modal kui-deck-builder">
      <div className="ui-modal-head kui-deck-head">
        <div><h2>{hero.name} · 自定义牌组</h2><p>只能用{hero.name}与中立牌 · 20–30 张 · 同名最多 2 张 · {archetypes.length} 个流派可搭配</p></div>
        <div className="db-head-count"><b className={deck.length >= 20 && deck.length <= 30 ? 'ok' : 'warn'}>{deck.length}</b><span>/ 30 张</span></div>
      </div>
      <div className="db-summary-row kui-db-summary"><DeckSummary deck={deck} compact /></div>
      <div className="db-body kui-db-body">
        <section className="db-panel db-deck kui-db-panel">
          <div className="db-panel-head">
            <h3>当前牌组</h3>
            <span>{st.units} 单位 · {st.spells} 法术 · {st.gears} 装备 · 平均 {st.avg.toFixed(1)} 费</span>
          </div>
          <div className="kui-db-tip">共 {deck.length} 张，按费用排序 · 点击卡面下方「移除」取下一张</div>
          <div className="kui-db-scroll">
            {sortedDeck.length === 0 ? <div className="db-empty">从右侧卡池点击卡面或「加入牌组」来构筑牌组。</div> : (
              <CardGrid className="kui-db-grid">
                {sortedDeck.map((d) => {
                  const card = CARD_MAP[d.cardId];
                  return (
                    <CardTile key={d._i} card={card} upgraded={d.upgraded}
                      action={<button type="button" className="kui-tile-action danger" onClick={() => removeIdx(d._i)} title={`从牌组移除 ${card?.name || ''}`}>移除</button>} />
                  );
                })}
              </CardGrid>
            )}
          </div>
        </section>
        <section className="db-panel db-pool kui-db-panel">
          <div className="db-panel-head"><h3>卡池</h3><span>本流派与中立 · 已筛选 {filtered.length} 张</span></div>
          <div className="db-filters kui-db-filters">
            <div className="db-filter-row">
              <button type="button" className={`dbf ${arch === 'all' ? 'on' : ''}`} onClick={() => { setArch('all'); setPage(0); }}>全部流派</button>
              {archetypes.map((k) => <button type="button" key={k} className={`dbf ${arch === k ? 'on' : ''}`} onClick={() => { setArch(k); setPage(0); }}>{hero.archetypes[k].name}</button>)}
              <button type="button" className={`dbf ${arch === 'neutral' ? 'on' : ''}`} onClick={() => { setArch('neutral'); setPage(0); }}>中立</button>
            </div>
            <div className="db-filter-row">
              <div className="db-seg">{[['all', '全部'], ['unit', '单位'], ['spell', '法术'], ['gear', '装备']].map(([v, l]) => <button type="button" key={v} className={type === v ? 'on' : ''} onClick={() => { setType(v); setPage(0); }}>{l}</button>)}</div>
              <select className="db-select" value={cost} onChange={(e) => { setCost(e.target.value); setPage(0); }}>{COST_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              <input className="db-search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder="搜索牌名、描述、种族…" />
            </div>
          </div>
          <div className="kui-db-tip">点击卡面或「加入牌组」加入 · 同名最多 2 张 · 每页 {PAGE} 张</div>
          <div className="kui-db-scroll">
            {pageCards.length === 0 ? <div className="db-empty">没有符合条件的卡牌。</div> : (
              <CardGrid className="kui-db-grid">
                {pageCards.map((c) => {
                  const have = counts[c.id] || 0;
                  const tooMany = have >= 2;
                  const deckFull = deck.length >= 30;
                  const full = tooMany || deckFull;
                  const label = tooMany ? `已满 2 张${have > 2 ? `（当前 ${have}）` : ''}` : deckFull ? '牌组已满' : have > 0 ? `加入 · 已带 ${have}/2` : '加入牌组';
                  return (
                    <CardTile key={c.id} card={c} inDeck={have > 0}
                      onClick={full ? null : () => add(c)}
                      title={full ? undefined : `点击加入牌组 · ${c.name}`}
                      action={
                        <button type="button" className={`kui-tile-action ${full ? '' : 'primary'}`} disabled={full}
                          onClick={() => { if (!full) add(c); }}>{label}</button>
                      } />
                  );
                })}
              </CardGrid>
            )}
          </div>
          <div className="db-pager">
            <button type="button" className="btn small ghost" disabled={curPage <= 0} onClick={() => setPage(curPage - 1)}>上一页</button>
            <span>第 {curPage + 1} / {maxPage + 1} 页</span>
            <button type="button" className="btn small ghost" disabled={curPage >= maxPage} onClick={() => setPage(curPage + 1)}>下一页</button>
          </div>
        </section>
      </div>
      {error && <div className="db-error kui-db-error">{error}</div>}
      <div className="ui-modal-actions kui-deck-actions">
        <span className="hint-text">小提示：点「自动补齐」会用推荐流派快速生成一套 24 张牌组，再按自己的想法删改；保存前需要 20–30 张。</span>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn ghost" onClick={autoFill}>自动补齐</button>
        <button type="button" className="btn ghost" onClick={() => { setDeck([]); setError(''); }}>清空</button>
        <button type="button" className="btn ghost" onClick={onClose}>取消</button>
        <button type="button" className="btn primary big" disabled={deck.length < 20 || deck.length > 30} onClick={save}>保存牌组</button>
      </div>
    </Modal>
  );
}

export { DeckSummary };
