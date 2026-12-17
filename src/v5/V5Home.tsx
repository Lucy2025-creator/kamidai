// @ts-nocheck
// KAMIDAI v5.4 · 炉石移动端风格主界面（主页 = 大厅 + 对战 / 远征 双主入口）与主将选择
import React, { useRef, useState, useEffect } from 'react';
import { CLASSES, KAMIDAI_CLASSES, HS_HERO_IDS, HEROES, STARTER_DECKS, V5_CARDS } from './cards.js';
import { RELICS, STARTER_RELIC } from './run.js';
import { V5Card, Crest, RichText } from './ui/V5Card.tsx';
import { RelicIcon } from './ui/V5Relic.tsx';
import { CLS_META, STATUS_META } from './ui/meta.js';
import { tip } from './ui/Tips.tsx';
import { HsTopBar, HsBottomNav } from './ui/HsChrome.tsx';
import { checkForUpdate, startUpdateDownload, formatSize, hasNativeUpdater, APP_VERSION } from './update.js';

export const SELECT_BLURB = {
  blade: '以刀立名的赤月剑士。叠甲、装备武器，以风怒与冲锋正面破阵。',
  shrine: '侍奉稻荷的白狐巫女。圣盾与亡语随从成群，狐火符咒边铺场边回复。',
  oni: '鬼之国的末代鬼王。以自伤换取过载与力量，用命搏出压倒性的场面。',
  onmyo: '观星司命的阴阳师。法术伤害、冻结与连击层层叠加，慢热但后期无解。',
  shinobi: '夜行于城下的疾风忍者。连击、潜行、剧毒，出手即定生死。',
  warrior: '部落的战士酋长。叠甲、挥砍武器、带冲锋随从正面碾碎对手。',
  paladin: '白银之手的圣骑士。圣盾随从与治疗援军，越打越厚实。',
  priest: '暴风城的年轻牧师。治疗与圣盾护航，把对局拖进自己的节奏。',
  deathknight: '冰封王座的巫妖王。亡灵冲锋与食尸鬼，寒冰亡者无穷无尽。',
  warlock: '暗影议会的术士。以生命换牌，带着恶魔滚雪球。',
  demonhunter: '背叛者伊利丹。利爪与恶魔冲锋，以最快的速度终结战斗。',
  mage: '肯瑞托的法师。法术直伤与冻结控场，火球术就是答案。',
  shaman: '部落的萨满祭司。图腾铺场与过载爆发，元素回应他的召唤。',
  rogue: '无冕的潜行者。连击、淬毒匕首与潜行随从，刀刀见血。',
  hunter: '部落的猎人。野兽与稳固射击，把对手的血线压到最后一点。',
  druid: '塞纳里奥的德鲁伊。跳费成长与自然之力，越早进入高费越强。',
};

const HOME_MODES = [
  { id: 'battle', icon: '🏆', name: '标准 / 狂野', sub: '排位 · 休闲 · 8 套预组', hot: true },
  { id: 'arena', icon: '⚔️', name: '竞技场', sub: '轮抽 12 胜 · 150 金币' },
  { id: 'brawl', icon: '🎪', name: '酒馆乱斗', sub: '每周轮换规则' },
  { id: 'collection', icon: '📖', name: '收藏与开包', sub: '235 张本作卡牌' },
  { id: 'builder', icon: '🧠', name: '牌组构筑', sub: 'AI 环境胜率分析' },
  { id: 'hs', icon: '🌍', name: '实时天梯', sub: '42 套真实牌表' },
];

/* ============================================================
   主页（炉石移动端大厅）：顶栏（徽章/资源）+ 主视觉 + 对战 / 远征 + 更多模式 + 底部导航
   ============================================================ */
export function V5Title({ onNew, onContinue, saved, onMode, profile }) {
  const rootRef = useRef(null);
  const onMove = (e) => {
    const el = rootRef.current; if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--px', (((e.clientX - r.left) / r.width - 0.5) * 2).toFixed(3));
    el.style.setProperty('--py', (((e.clientY - r.top) / r.height - 0.5) * 2).toFixed(3));
  };
  const featId = saved?.heroId && HEROES[saved.heroId] ? saved.heroId : 'blade';
  const featMeta = CLS_META[featId] || CLS_META.blade;
  const featHero = HEROES[featId] || HEROES.blade;
  const expLabel = saved ? `第 ${saved.act || 1} 幕 · 第 ${saved.floor || 1} 层` : '三幕 · 15 层';
  const navExp = () => { if (saved) onContinue(); else onNew(); };

  /* ---- GitHub Release 自动更新检查 ---- */
  const [upd, setUpd] = useState({ state: 'idle', info: null });
  const checkSeq = useRef(0);
  const runCheck = async (manual) => {
    const seq = ++checkSeq.current;
    if (manual) setUpd((u) => ({ ...u, state: 'checking' }));
    try {
      const info = await checkForUpdate();
      if (seq !== checkSeq.current) return;
      if (info.available) setUpd({ state: 'update', info });
      else setUpd({ state: manual ? 'latest' : 'idle', info });
    } catch (e) {
      if (seq !== checkSeq.current) return;
      setUpd({ state: manual ? 'error' : 'idle', info: null });
    }
  };
  useEffect(() => {
    const t = setTimeout(() => { runCheck(false); }, 900);
    return () => clearTimeout(t);
  }, []);
  const onUpdateClick = () => {
    const info = upd.info; if (!info) return;
    const mode = startUpdateDownload(info);
    setUpd((u) => ({ ...u, state: mode === 'native' ? 'downloading' : mode === 'web' ? 'opened' : 'update' }));
  };
  const updInfo = upd.info;

  return (
    <div className="v5-screen hs-screen hs-home" ref={rootRef} onPointerMove={onMove} style={{ '--cls': featMeta.color, '--glow': featMeta.glow }}>
      <div className="hs-home-bg" aria-hidden><img src="./v5/board_0.jpg" alt="" draggable={false} /></div>
      <div className="hs-home-vignette" aria-hidden />

      <HsTopBar profile={profile} />

      <main className="hs-home-body">
        <div className="hs-home-logo">
          <span className="hs-logo-seal">神</span>
          <div>
            <h1>神代牌战</h1>
            <span className="hs-logo-sub">KAMIDAI · 炉石传说式卡牌对局 × 远征</span>
          </div>
        </div>

        <section className="hs-home-stage">
          <div className="hs-stage-hero" style={{ '--cls': featMeta.color }}>
            <div className="hs-stage-portrait">
              <img src={featMeta.hero} alt={featHero.name} draggable={false} />
              <div className="hs-stage-shade" />
              <div className="hs-stage-plate">
                <b>{featHero.name}</b>
                <i>{saved ? `远征进行中 · ${expLabel} · 生命 ${saved.hp ?? '—'}/${saved.maxHp ?? '—'}` : `${featHero.title} · ${featMeta.archetype}`}</i>
              </div>
            </div>
          </div>

          <div className="hs-stage-actions">
            <button className="hs-bigbtn gold" onClick={() => onMode('battle')}>
              <span className="hs-bigbtn-ic">⚔</span>
              <span className="hs-bigbtn-txt"><b>对战模式</b><i>标准 · 狂野 · 排位 / 休闲</i></span>
            </button>
            <button className="hs-bigbtn expedition" onClick={onNew}>
              <span className="hs-bigbtn-ic">🧭</span>
              <span className="hs-bigbtn-txt"><b>{saved ? '新的远征' : '远征'}</b><i>肉鸽爬塔 · 三幕 · 事件 / 商店 / 营火</i></span>
            </button>
            {saved && (
              <button className="hs-bigbtn continue" onClick={onContinue}>
                <span className="hs-bigbtn-ic">▶</span>
                <span className="hs-bigbtn-txt"><b>继续远征</b><i>{featHero.name} · {expLabel} · 生命 {saved.hp ?? '—'}/{saved.maxHp ?? '—'}</i></span>
              </button>
            )}
          </div>
        </section>

        <section className="hs-modes-shelf">
          <div className="hs-shelf-head"><span>更多模式</span><i>所有模式共用收藏 / 金币 / 卡包</i></div>
          <div className="hs-mode-scroll">
            {HOME_MODES.map((m) => (
              <button key={m.id} className={`hs-mode-plaque ${m.hot ? 'hot' : ''}`} onClick={() => onMode(m.id)}>
                <span className="hs-mp-ic">{m.icon}</span>
                <b>{m.name}</b>
                <small>{m.sub}</small>
              </button>
            ))}
          </div>
        </section>

        <div className="hs-home-foot">
          <span>v{APP_VERSION} · 炉石移动端 UI</span><span>·</span><span>16 位主将</span><span>·</span><span>GitHub 自动发布</span><span>·</span>
          <button type="button" className={`hs-update-check ${upd.state === 'latest' ? 'ok' : upd.state === 'error' ? 'err' : ''}`} onClick={() => runCheck(true)} disabled={upd.state === 'checking'}>
            {upd.state === 'checking' ? '检查更新中…' : upd.state === 'latest' ? `已是最新 v${APP_VERSION}` : upd.state === 'error' ? '检查更新失败 · 点击重试' : '↻ 检查更新'}
          </button>
        </div>
      </main>

      {(upd.state === 'update' || upd.state === 'downloading' || upd.state === 'opened') && updInfo && (
        <div className={`hs-update-pill ${upd.state !== 'update' ? 'ok' : ''}`} role="status">
          {upd.state === 'update' ? (
            <>
              <button type="button" className="hs-update-main" onClick={onUpdateClick}>
                <span className="hs-update-ic">⤓</span>
                <span className="hs-update-txt">
                  <b>发现新版本 {updInfo.tag}</b>
                  <i>{hasNativeUpdater() && updInfo.apkUrl ? `APK ${formatSize(updInfo.apkSize) || '安装包'} · 点击下载并安装` : '点击前往 Release 页面下载'}</i>
                </span>
              </button>
              <button type="button" className="hs-update-x" onClick={() => setUpd({ state: 'dismissed', info: updInfo })} aria-label="关闭更新提示">×</button>
            </>
          ) : (
            <div className="hs-update-done">
              <b>{upd.state === 'downloading' ? `正在下载 ${updInfo.tag}…` : `已打开 ${updInfo.tag} 的 Release 页面`}</b>
              <i>{upd.state === 'downloading' ? '下载完成后会自动拉起系统安装器' : '在页面中下载最新 APK 或网页版压缩包'}</i>
            </div>
          )}
        </div>
      )}

      <HsBottomNav
        active="home"
        onHome={() => {}}
        onBattle={() => onMode('battle')}
        onExpedition={navExp}
        onCollection={() => onMode('collection')}
        onPacks={() => onMode('collection')}
        expBadge={saved ? '续' : null}
      />
    </div>
  );
}

/* ============================================================
   主将选择（远征）：炉石式英雄轮盘 + 大立绘 + 故事 / 被动 / 技能 / 遗物 / 起始牌组
   ============================================================ */
export function V5Select({ onStart, onBack, profile }) {
  const [sel, setSel] = useState('blade');
  const listRef = useRef(null);
  const artRef = useRef(null);
  const h = HEROES[sel];
  const meta = CLS_META[sel];
  const blurb = SELECT_BLURB[sel];
  const relic = RELICS[STARTER_RELIC[sel]];
  const groups = [
    { label: '原创主将', ids: KAMIDAI_CLASSES },
    { label: '炉石英雄', ids: HS_HERO_IDS },
  ];
  const flat = [...KAMIDAI_CLASSES, ...HS_HERO_IDS];
  const idx = flat.indexOf(sel);

  const scrollToHero = (id) => {
    setSel(id);
    requestAnimationFrame(() => {
      const el = listRef.current?.querySelector(`[data-hero="${id}"]`);
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    });
  };
  const step = (d) => scrollToHero(flat[(idx + d + flat.length) % flat.length]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'Escape') onBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [idx]);

  const onArtMove = (e) => {
    const el = artRef.current; if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--px', (((e.clientX - r.left) / r.width - 0.5) * 2).toFixed(3));
    el.style.setProperty('--py', (((e.clientY - r.top) / r.height - 0.5) * 2).toFixed(3));
  };

  return (
    <div className="v5-screen hs-screen hs-select" style={{ '--cls': meta.color, '--deep': meta.deep, '--mid': meta.mid, '--glow': meta.glow }}>
      <div className="hs-home-bg dim" aria-hidden><img src="./v5/board_3.jpg" alt="" draggable={false} /></div>
      <div className="hs-home-vignette" aria-hidden />

      <HsTopBar profile={profile} onBack={onBack} title="选择主将" sub="远征 · 三幕 15 层" />

      <div className="hs-select-body">
        {/* 英雄轮盘 */}
        <div className="hs-hero-roulette">
          <button className="hs-arrow left" onClick={() => step(-1)} aria-label="上一位主将">‹</button>
          <div className="hs-hero-scroll" ref={listRef}>
            {groups.map((g, gi) => (
              <React.Fragment key={g.label}>
                <div className="hs-hero-sep"><span>{g.label}</span></div>
                {g.ids.map((id) => {
                  const m = CLS_META[id];
                  const hh = HEROES[id];
                  return (
                    <button key={id} data-hero={id} className={`hs-hero-chip ${sel === id ? 'on' : ''}`} style={{ '--cls': m.color }}
                      {...tip(<div className="v5-tipsmall"><b>{hh.name}</b><p>{hh.title}</p><p className="dim">{m.archetype} · 难度 {m.rating}</p></div>)}
                      onClick={() => setSel(id)}>
                      <span className="hs-hero-chip-ring">
                        <img src={m.hero} alt="" draggable={false} />
                        <Crest cls={id} />
                      </span>
                      <b>{m.short}</b>
                    </button>
                  );
                })}
              </React.Fragment>
            ))}
          </div>
          <button className="hs-arrow right" onClick={() => step(1)} aria-label="下一位主将">›</button>
        </div>

        <div className="hs-select-main">
          {/* 大立绘 + 故事 */}
          <section className="hs-select-art" ref={artRef} onPointerMove={onArtMove}>
            <img src={meta.hero} alt={meta.name} draggable={false} />
            <div className="hs-art-frame" aria-hidden />
            <div className="hs-art-shade" />
            <div className="hs-select-name">
              <span className="hs-sn-crest"><Crest cls={sel} /></span>
              <div><b>{h.name}</b><i>{h.title} · {meta.archetype}</i></div>
            </div>
            <div className="hs-select-story">
              <div className="v5-select-story-label">角色故事</div>
              <p>{h.story}</p>
            </div>
          </section>

          {/* 信息区 */}
          <section className="hs-select-info">
            <div className="hs-plaque hs-select-blurb">
              <h3>{meta.name}<small>{meta.archetype} · 难度 {meta.rating}</small></h3>
              <p>{blurb}</p>
              <div className="hs-passive">
                <span className="hs-tag">职业被动</span>
                <b>{h.passive.label}</b>
                <p><RichText text={h.passive.text} /></p>
                <div className="hs-chips">
                  {Object.entries(h.passive.status || {}).map(([k, v]) => (
                    <i key={k} style={{ '--stc': STATUS_META[k]?.color }} {...tip(<div className="v5-tipsmall"><b>{STATUS_META[k]?.name} ×{v}</b><p>{STATUS_META[k]?.desc}</p></div>)}>{STATUS_META[k]?.icon} {STATUS_META[k]?.name} {v}</i>
                  ))}
                </div>
              </div>
            </div>

            <div className="hs-select-duo">
              <div className="hs-mini-card power" {...tip(<div className="v5-tipsmall"><b>英雄技能 · {h.power.name}（{h.power.cost} 费）</b><p>{h.power.text}</p><p className="dim">每回合可使用一次，对局中显示在英雄头像右侧。</p></div>, { w: 280 })}>
                <div className="v5-power big"><Crest cls={sel} type="minion" /><span className="v5-power-cost">{h.power.cost}</span></div>
                <div className="hs-mini-txt"><span>英雄技能</span><b>{h.power.name}</b><em><RichText text={h.power.text} /></em></div>
              </div>
              <div className="hs-mini-card relic" {...tip(<div className="v5-tipsmall"><b>起始遗物 · {relic.name}</b><p>{relic.desc}</p></div>, { w: 260 })}>
                <span className="hs-relic-badge"><RelicIcon art={relic.art} size={30} /></span>
                <div className="hs-mini-txt"><span>起始遗物</span><b>{relic.name}</b><em>{relic.desc}</em></div>
              </div>
            </div>

            <div className="hs-deck-panel">
              <div className="hs-deck-head">
                <b>起始固定牌组</b>
                <span>{STARTER_DECKS[sel].length} 张 · {HS_HERO_IDS.includes(sel) ? '取自该职业实时天梯牌表' : 'AI 爬塔模拟校准'}</span>
              </div>
              <div className="hs-deck-scroll">
                {[...new Set(STARTER_DECKS[sel])].map((cid) => <V5Card key={cid} card={V5_CARDS[cid]} size="pick" />)}
              </div>
            </div>
          </section>
        </div>
      </div>

      <footer className="hs-select-foot">
        <button className="hs-back-text" onClick={onBack}>‹ 返回大厅</button>
        <button className="hs-btn-gold big" onClick={() => onStart(sel)}><span>以「{h.name}」启程</span><i>远征 · 第 1 幕</i></button>
        <span className="hs-step-hint">{idx + 1} / {flat.length}</span>
      </footer>
    </div>
  );
}