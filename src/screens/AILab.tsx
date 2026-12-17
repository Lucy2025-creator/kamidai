// @ts-nocheck
import React, { useMemo, useState } from 'react';
import { useGame } from '../state/store.tsx';
import { getNetInfo, AI_LEVEL_INFO } from '../game/ai.js';
import { AI_HISTORY, AI_EVAL } from '../game/ai_stats.js';
import { HEROES, HERO_LIST, ARCHETYPE_KEYS, BOTS } from '../game/content.js';
import { SectionHeader, GlyphMedallion, ProgressBar } from '../ui/Chrome.tsx';
import { sfx } from '../ui/audio.ts';
import { DeckBuilderModal } from '../ui/DeckModal.tsx';
import '../winrate.css';

// Defaults for the casual direct challenge: the hero the player used last (or blade), and their saved
// custom deck for that hero if any, otherwise the hero's first archetype preset.
function initialChallenge(profile) {
  const lastHero = profile?.campaign?.lastHero;
  const heroId = lastHero && HEROES[lastHero] ? lastHero : (HEROES.blade ? 'blade' : HERO_LIST[0].id);
  const custom = profile?.customDecks?.[heroId]?.cards;
  return { heroId, archKey: custom?.length ? '__custom' : ARCHETYPE_KEYS[heroId][0] };
}

function LineChart({ data, keys, colors, labels, yFormat = (v) => v, height = 190, yPad = 0.04 }) {
  const W = 560, H = height, padL = 44, padR = 14, padT = 14, padB = 26;
  const n = data.length;
  const all = data.flatMap((d) => keys.map((k) => d[k])).filter((v) => v != null);
  let min = Math.min(...all), max = Math.max(...all);
  const span = max - min || 1; min -= span * yPad; max += span * yPad;
  const xs = (i) => padL + (i / Math.max(1, n - 1)) * (W - padL - padR);
  const ys = (v) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  const ticks = 4;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="line-chart">
      {Array.from({ length: ticks + 1 }).map((_, i) => { const v = min + (max - min) * i / ticks; return <g key={i}><line x1={padL} x2={W - padR} y1={ys(v)} y2={ys(v)} stroke="rgba(255,255,255,0.08)" /><text x={padL - 8} y={ys(v) + 4} textAnchor="end" fontSize="10" fill="#9a8fa7">{typeof v === 'number' ? (Math.abs(v) < 1 ? v.toFixed(2) : v.toFixed(1)) : v}</text></g>; })}
      {Array.from({ length: Math.min(8, n) }).map((_, i) => { const idx = Math.round(i * (n - 1) / Math.max(1, Math.min(8, n) - 1)); return <text key={i} x={xs(idx)} y={H - 8} textAnchor="middle" fontSize="10" fill="#9a8fa7">{idx + 1}</text>; })}
      {keys.map((k, ki) => {
        const pts = data.map((d, i) => `${xs(i).toFixed(1)},${ys(d[k]).toFixed(1)}`).join(' ');
        return <g key={k}><polyline points={pts} fill="none" stroke={colors[ki]} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />{data.map((d, i) => <circle key={i} cx={xs(i)} cy={ys(d[k])} r="2.4" fill={colors[ki]} />)}</g>;
      })}
      <g transform={`translate(${padL + 6} ${padT + 4})`}>{keys.map((k, ki) => <g key={k} transform={`translate(${ki * 150} 0)`}><line x1="0" x2="18" y1="4" y2="4" stroke={colors[ki]} strokeWidth="3" /><text x="24" y="8" fontSize="11" fill="#e8dcc8">{labels[ki]}</text></g>)}</g>
    </svg>
  );
}

export default function AILabScreen() {
  const { nav, profile, startKamiChallenge } = useGame();
  const [chal, setChal] = useState(() => initialChallenge(profile));
  const [builderOpen, setBuilderOpen] = useState(false);
  const chHero = HEROES[chal.heroId] ? chal.heroId : HERO_LIST[0].id;
  const chHeroData = HEROES[chHero];
  const chSaved = profile.customDecks?.[chHero]?.cards || null;
  const chUseCustom = chal.archKey === '__custom' && !!chSaved?.length;
  const chArch = chUseCustom ? ARCHETYPE_KEYS[chHero][0] : (ARCHETYPE_KEYS[chHero]?.includes(chal.archKey) ? chal.archKey : ARCHETYPE_KEYS[chHero][0]);
  const chLv5 = useMemo(() => BOTS.filter((b) => b.level >= 5), []);
  const pickChHero = (heroId) => {
    const custom = profile.customDecks?.[heroId]?.cards;
    setChal({ heroId, archKey: custom?.length ? '__custom' : ARCHETYPE_KEYS[heroId][0] });
    sfx('select');
  };
  const startChallenge = () => {
    sfx('play');
    startKamiChallenge({ heroId: chHero, archKey: chArch, deckOverride: chUseCustom ? chSaved : null });
  };
  const info = getNetInfo();
  const history = AI_HISTORY || [];
  const ev = AI_EVAL;
  const configs = ev?.configs || {};
  const nameOf = (k) => configs[k]?.name || k;
  const isKami = (k) => k.startsWith('kami');
  const matchups = ev?.matchups || [];
  const ratings = ev?.ratings || {};
  const rankedRatings = Object.keys(ratings).sort((a, b) => ratings[b] - ratings[a]);
  const rankOf = (i) => { let r = 1; for (let j = 1; j <= i; j++) if (ratings[rankedRatings[j]] < ratings[rankedRatings[j - 1]]) r = j + 1; return r; };
  const arch = info?.arch || { input: 404, h1: 256, h2: 192, policy: 144 };
  const params = info?.params || 0;

  return (
    <div className="page-shell ailab-screen">
      <div className="page-bg ailab-bg"><div className="page-sun" /><div className="page-mountains" /><div className="ailab-grid-bg" /></div>
      <div className="page-inner">
        <SectionHeader kanji="智" title="KamiNet 实验室" subtitle="自对弈专用模型 · 架构、训练曲线与对战基准" right={<button className="btn primary" onClick={() => { sfx('click'); nav('ladder'); }}><span className="btn-kanji">战</span>去天梯挑战</button>} />

        <div className="ailab-challenge">
          <div className="aic-info">
            <div className="kicker">DIRECT CHALLENGE · CASUAL</div>
            <h2>直接挑战 KamiNet·神域<span className="aic-lv">Lv.5</span></h2>
            <p>跳过天梯匹配，立刻与神域段位同规格的 Lv.5 机器人交手：完整 KamiNet 估值 + 三步宽束搜索，双方 36 点生命、24 张牌。对手从神域棋手中随机抽取，你会用到下方选择的角色与牌组。</p>
            <div className="aic-tags">
              <span className="aic-tag gold">休闲挑战 · 不计段位分 / 不影响 MMR</span>
              <span className="aic-tag">不计天梯胜负</span>
              <span className="aic-tag">无灵玉奖励</span>
              <span className="aic-tag">计入总场次与胜场</span>
            </div>
          </div>
          <div className="aic-pick">
            <label className="aic-field">
              <span>出战角色（默认上次出战）</span>
              <select value={chHero} onChange={(e) => pickChHero(e.target.value)} aria-label="选择出战角色">
                {HERO_LIST.map((h) => <option key={h.id} value={h.id}>{h.name} · {h.epithet}</option>)}
              </select>
            </label>
            <label className="aic-field">
              <span>出战牌组（默认已保存的自定义牌组 / 流派预组）</span>
              <select value={chUseCustom ? '__custom' : chArch} onChange={(e) => { setChal((c) => ({ ...c, archKey: e.target.value })); sfx('select'); }} aria-label="选择出战牌组">
                {(ARCHETYPE_KEYS[chHero] || []).map((k) => <option key={k} value={k}>{chHeroData.archetypes[k]?.name || k} · 预组 24 张</option>)}
                {chSaved?.length ? <option value="__custom">自定义牌组 · {chSaved.length} 张</option> : null}
              </select>
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn small ghost" onClick={() => { sfx('click'); setBuilderOpen(true); }}>{chSaved?.length ? '编辑自定义牌组' : '新建自定义牌组'}</button>
              <span style={{ fontSize: 10.5, color: '#8f99aa' }}>{chSaved?.length ? `已保存自定义牌组 ${chSaved.length} 张，可在上方切换使用；也可选流派预组` : '该角色尚无已保存的自定义牌组，当前使用所选流派预组（24 张）'}</span>
            </div>
            <button className="btn primary big aic-btn" onClick={startChallenge}><span className="btn-kanji">战</span>直接挑战 KamiNet·神域</button>
            <span className="aic-sub">Lv.5 神域棋手：{chLv5.map((b) => b.name).join(' / ') || '神域·天元'} 随机一位 · 结算后可查看逐步复盘</span>
          </div>
        </div>

        <div className="ailab-hero">
          <div className="model-card">
            <div className="mc-glow" />
            <div className="mc-top"><div className="mc-badge">KAMI<span>NET</span></div><div className="mc-version"><b>{info?.label || 'KamiNet'}</b><span>version {info?.version || '—'} · {info?.trained_at || '—'}</span></div></div>
            <p className="mc-desc">KAMIDAI 的专用对弈模型。它不依赖任何外部大模型，完全由本地战斗引擎的自对弈数据训练：策略头学习搜索棋手的落子与战术指令（固守/强攻/集火/换位），价值头预测终局胜负；推理时与束搜索结合，作为远征首领与天梯机器人的“大脑”。</p>
            <div className="mc-grid">
              <div><span>网络结构</span><b>{arch.input} → {arch.h1} → {arch.h2} → 策略 {arch.policy} / 价值 1</b></div>
              <div><span>参数量</span><b>{params.toLocaleString()}</b></div>
              <div><span>训练样本</span><b>{info?.samples?.toLocaleString?.() || '—'} 个决策局面</b></div>
              <div><span>训练来源</span><b>{(info?.data_sources || []).join(' + ') || 'selfplay'} · 自对弈</b></div>
              <div><span>训练轮数</span><b>{info?.epochs || '—'} epochs · 最佳第 {info?.best_epoch ?? '—'} 轮</b></div>
              <div><span>优化方法</span><b>策略交叉熵 + 结果价值回归（BCE）</b></div>
            </div>
            <div className="mc-metrics">
              <div><span>价值预测准确率</span><b>{info?.val_value_acc != null ? (info.val_value_acc * 100).toFixed(1) + '%' : '—'}</b><ProgressBar value={info?.val_value_acc || 0} max={1} color="#7de0c5" height={6} /></div>
              <div><span>策略命中率</span><b>{info?.val_policy_acc != null ? (info.val_policy_acc * 100).toFixed(1) + '%' : '—'}</b><ProgressBar value={info?.val_policy_acc || 0} max={1} color="#8fd8ff" height={6} /></div>
              <div><span>Brier 分数</span><b>{info?.val_brier != null ? info.val_brier.toFixed(4) : '—'}</b><ProgressBar value={Math.max(0, 0.25 - (info?.val_brier || 0.25))} max={0.25} color="#ffd27a" height={6} /></div>
            </div>
            <div className="mc-foot">模型文件：<code>src/game/kaminet.js</code> · 结构：<code>MLP + ReLU</code> · 推理：本地 forward pass（约 0.1ms/局面）</div>
          </div>
          <div className="ailab-side">
            <div className="ai-side-card">
              <div className="kicker">HOW IT THINKS</div>
              <h3>从自对弈到天梯</h3>
              <ol className="ai-steps">
                <li><b>① 自对弈数据</b><span>战斗引擎以束搜索棋手互相对弈，记录每一步局面特征、落子与最终胜负。</span></li>
                <li><b>② 双头网络训练</b><span>策略头模仿棋手落子，价值头回归胜负；按对局分组切分验证集，避免数据泄漏。</span></li>
                <li><b>③ 神经网络 + 搜索</b><span>实战中模型为候选出牌排序并提供局面估值，束搜索进一步模拟至战斗结算。</span></li>
                <li><b>④ 天梯分级</b><span>段位越高，搜索越深、预组越强；神域段位使用完全体配置。</span></li>
              </ol>
            </div>
            <div className="ai-side-card ai-level-card">
              <div className="kicker">AI LEVELS</div>
              <h3>对手等级</h3>
              <div className="ai-levels">
                {AI_LEVEL_INFO.map((l) => (
                  <div key={l.level} className={`ai-level-row lv${l.level}`}><span className="alr-badge">{LEVEL_KANJI[l.level]}</span><div><b>{l.name}<em>Lv.{l.level}</em></b><p>{l.desc}</p></div></div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="ailab-lower">
          <div className="ailab-chart-card">
            <div className="alc-head"><div><div className="kicker">TRAINING CURVES</div><h3>训练曲线</h3></div><span>每个 epoch 在按对局切分的验证集上评估</span></div>
            {history.length > 0 ? (
              <div className="charts-grid">
                <div><h4>验证集准确率</h4><LineChart data={history} keys={['val_value_acc', 'val_policy_acc']} colors={['#7de0c5', '#8fd8ff']} labels={['价值准确率', '策略命中率']} /></div>
                <div><h4>验证集损失</h4><LineChart data={history} keys={['val_loss', 'train_loss']} colors={['#ffd27a', '#ff8f7a']} labels={['验证损失', '训练损失']} /></div>
              </div>
            ) : <div className="empty-state small"><GlyphMedallion glyph="训" size={50} color="#9a8fa7" /><b>训练曲线尚未生成</b></div>}
            <div className="alc-note">数据分布：随机角色、随机流派预组（24 张，含随机升级）与不同强度的搜索棋手自对弈。验证集按整局分组划分，因此验证指标反映对未见牌局的理解。</div>
          </div>
          <div className="ailab-eval-card">
            <div className="alc-head"><div><div className="kicker">HEAD-TO-HEAD BENCHMARK</div><h3>对战基准</h3></div><span>每场对局交换先后手与座位 · 固定种子</span></div>
            {matchups.length > 0 ? (
              <>
                <div className="eval-ratings">
                  {rankedRatings.map((k, i) => (
                    <div key={k} className={`eval-rating-row ${isKami(k) ? 'kami' : ''}`}>
                      <span className="err-rank">{rankOf(i)}</span>
                      <span className="err-name">{nameOf(k)}{isKami(k) && <i>KamiNet</i>}</span>
                      <div className="err-bar"><div style={{ width: `${Math.max(8, ((ratings[k] - 900) / 450) * 100)}%` }} /></div>
                      <b>{ratings[k]}</b>
                    </div>
                  ))}
                </div>
                <div className="eval-table">
                  <div className="et-head"><span>对局</span><span>战绩</span><span>胜率</span></div>
                  {matchups.map((m, i) => (
                    <div key={i} className={`et-row ${isKami(m.a) ? 'kami-a' : ''}`}>
                      <span className="et-match"><b>{nameOf(m.a)}</b><i>vs</i><em>{nameOf(m.b)}</em></span>
                      <span className="et-score">{m.aWins} - {m.bWins}{m.draws ? ` (${m.draws} 平)` : ''}</span>
                      <span className="et-rate"><div className="et-rate-bar"><i style={{ width: `${m.aWinRate * 100}%` }} /></div><b>{Math.round(m.aWinRate * 100)}%</b></span>
                    </div>
                  ))}
                </div>
                <div className="alc-note">等级分以「贪心浪人 = 1000」为锚点，由 Bradley–Terry 模型拟合两两胜率得到，仅用于横向比较；不是天梯段位分。基准对局：{ev.games_per_matchup} 场/组 · {ev.seconds}s · 生成于 {new Date(ev.generated_at).toLocaleString('zh-CN')}。</div>
              </>
            ) : <div className="empty-state small"><GlyphMedallion glyph="测" size={50} color="#9a8fa7" /><b>评估数据尚未生成</b></div>}
          </div>
        </div>

        <div className="ailab-footer-note">
          <GlyphMedallion glyph="注" size={32} color="#ffd27a" />
          <p>模型特征只读取自己的手牌与双方公开场面，不读取对手手牌身份或牌库顺序；搜索在对手不可见信息上保持公平。玩家侧数据（牌组、对局记录）不会上传到任何服务器。</p>
        </div>
      </div>
      <DeckBuilderModal open={builderOpen} onClose={() => setBuilderOpen(false)} heroId={chHero} onSaved={(deck) => { setChal((c) => ({ ...c, heroId: chHero, archKey: '__custom' })); sfx('select'); }} />
    </div>
  );
}
const LEVEL_KANJI = { 1: '浪', 2: '武', 3: '军', 4: '影', 5: '神' };
