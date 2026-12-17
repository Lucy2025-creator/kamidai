// @ts-nocheck
import React, { useEffect, useMemo, useState } from 'react';
import { useGame } from '../state/store.tsx';
import { SectionHeader } from '../ui/Chrome.tsx';
import { CARD_MAP } from '../game/cards.js';
import { KEYWORDS, unitRoleInfo } from '../game/engine.js';
import { sfx } from '../ui/audio.ts';
import '../winrate.css';
import '../rows-roles.css';

const MODE_LABEL = { campaign: '远征', ranked: '天梯', challenge: '神域挑战', arena: '竞技场' };
const REPLAY_ROWS = [
  { cls: 'front', label: '前排', slots: [0, 1] },
  { cls: 'mid', label: '中排', slots: [2] },
  { cls: 'back', label: '后排', slots: [3, 4] },
];

function fmtTime(ts) {
  try {
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch (e) { return ''; }
}

const pctText = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(Math.max(0, Math.min(100, v))));
const wrTone = (v) => (v == null ? 'na' : v >= 60 ? 'good' : v <= 40 ? 'bad' : 'even');
const sideText = (side) => (side === 'player' ? '你' : '对手');

// Replay v2 win-rate fields (all from the human player's perspective, 0–100):
//   replay.winRateStart, turn.winRate, action.winRate, action.board
// Old v1 replays have none of these; missing values are skipped here so those replays still render
// (they simply show no chart / no win-rate values, and stepping only highlights the recorded action).
function buildWinRateSeries(replay) {
  const series = [];
  if (!replay) return series;
  const turns = replay.turns || [];
  if (replay.winRateStart != null && Number.isFinite(replay.winRateStart)) {
    series.push({ type: 'start', value: replay.winRateStart, turnIdx: -1, actionIdx: -1, key: 'start', label: '开局' });
  }
  turns.forEach((t, ti) => {
    (t.actions || []).forEach((a, ai) => {
      if (a && a.winRate != null && Number.isFinite(a.winRate)) {
        series.push({
          type: 'action', value: a.winRate, turnIdx: ti, actionIdx: ai, key: `a${ti}_${ai}`, side: a.side,
          label: `第 ${t.round} 回合 · ${sideText(a.side)}「${a.name}${a.upgraded ? '+' : ''}」`,
        });
      }
    });
    if (t.winRate != null && Number.isFinite(t.winRate)) {
      series.push({ type: 'turn', value: t.winRate, turnIdx: ti, actionIdx: -1, key: `t${ti}`, label: `第 ${t.round} 回合 · 回合结算` });
    }
  });
  return series;
}

function UnitSlot({ unit, side }) {
  if (!unit) return <div className={`replay-slot empty ${side}`} />;
  const card = CARD_MAP[unit.cardId];
  return (
    <div className={`replay-slot occupied ${side}`} title={card?.name || unit.name}>
      <div className="rs-name">{unit.name}{unit.upgraded ? '+' : ''}</div>
      <div className="rs-stats"><b>{unit.atk}</b><span>/</span><i>{unit.hp}</i>{unit.shield > 0 && <em>◈{unit.shield}</em>}</div>
      <div className="rs-tags">
        <span className={`rs-role role-${unitRoleInfo(unit).key}`}>{unitRoleInfo(unit).name}</span>
        {unit.range === 'ranged' && <span className="rs-range">远</span>}
        {Object.entries(unit.kw || {}).filter(([, v]) => v).slice(0, 3).map(([k, v]) => <span key={k}>{KEYWORDS[k]?.name || k}{KEYWORDS[k]?.valued ? v : ''}</span>)}
      </div>
    </div>
  );
}

function Board({ board, side, label }) {
  return (
    <div className={`replay-side ${side}`}>
      <div className={`replay-side-label ${side}`}>{label}</div>
      <div className={`replay-board ${side}`}>
        {REPLAY_ROWS.map((row) => (
          <div key={row.cls} className={`replay-row ${row.cls}`}>
            <span className="replay-row-label">{row.label}</span>
            {row.slots.map((slot) => <UnitSlot key={slot} unit={board?.[slot] || null} side={side} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

function WinRateTimeline({ series, turns, activeKey, activeTurn, onPick }) {
  const W = 900, H = 168, padL = 34, padR = 12, padT = 12, padB = 24;
  const n = series.length;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const xAt = (i) => padL + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const yAt = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * innerH;
  const pts = series.map((p, i) => ({ ...p, x: xAt(i), y: yAt(p.value) }));
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  let band = null;
  if (activeTurn >= 0) {
    const inTurn = pts.filter((p) => p.turnIdx === activeTurn && p.type !== 'start');
    if (inTurn.length) {
      const x = Math.max(padL - 2, Math.min(...inTurn.map((p) => p.x)) - 8);
      const x2 = Math.min(W - padR + 2, Math.max(...inTurn.map((p) => p.x)) + 8);
      band = { x, w: Math.max(16, x2 - x) };
    }
  }
  const turnEnds = pts.filter((p) => p.type === 'turn');
  const labelEvery = turns.length > 14 ? 2 : 1;
  // Decide which turn labels fit: walk backwards from the newest turn, keep a label only if it clears the next one.
  const axisLabels = [];
  for (let i = turnEnds.length - 1; i >= 0; i--) {
    const p = turnEnds[i];
    if (p.turnIdx % labelEvery !== 0) continue;
    if (axisLabels.length && axisLabels[axisLabels.length - 1].x - p.x < 78) continue;
    axisLabels.push({ p, x: p.x, text: `第${turns[p.turnIdx]?.round ?? p.turnIdx + 1}回合` });
  }
  axisLabels.reverse();
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="wr-tl-svg" role="img" aria-label="KamiNet 胜率走势图">
      {[0, 25, 50, 75, 100].map((v) => (
        <g key={v}>
          <line x1={padL} x2={W - padR} y1={yAt(v)} y2={yAt(v)} className={v === 50 ? 'wr-tl-mid' : 'wr-tl-grid'} />
          <text x={padL - 7} y={yAt(v) + 3.5} textAnchor="end" className="wr-tl-axis">{v}</text>
        </g>
      ))}
      {band && <rect x={band.x} y={padT - 3} width={band.w} height={innerH + 6} rx="6" className="wr-tl-band" />}
      <path d={line} className="wr-tl-line" />
      {axisLabels.map(({ p, x, text }) => {
        // Keep edge labels inside the plot: first label anchors to its start, last label anchors to its end.
        const edge = x > W - padR - 34 ? 'end' : x < padL + 34 ? 'start' : 'middle';
        return <text key={`axis-${p.key}`} x={x} y={H - 7} textAnchor={edge} className="wr-tl-axis">{text}</text>;
      })}
      {pts.map((p) => {
        const clickable = p.type !== 'start' && typeof onPick === 'function';
        return (
          <g key={p.key} className={`wr-tl-pt ${clickable ? 'clickable' : ''}`} onClick={clickable ? () => onPick(p) : undefined}>
            <title>{`${p.label} · KamiNet 胜率 ${Math.round(p.value)}%`}</title>
            <circle cx={p.x} cy={p.y} r={11} fill="transparent" />
            {p.key === activeKey && <circle cx={p.x} cy={p.y} r={8} className="wr-tl-ring" />}
            <circle cx={p.x} cy={p.y} r={p.type === 'turn' ? 4.4 : p.type === 'start' ? 3.6 : 3.1} className={`wr-tl-dot ${p.type} ${p.side || ''}`} />
          </g>
        );
      })}
    </svg>
  );
}

export default function ReplaysScreen() {
  const g = useGame();
  const { profile, nav, navParams, deleteReplay } = g;
  const replays = profile.replays || [];
  const [selectedId, setSelectedId] = useState(replays[0]?.id || null);
  const [turn, setTurn] = useState(0);
  // step = null → end-of-turn snapshot (after combat); otherwise the index of the action inside the turn.
  const [step, setStep] = useState(null);
  useEffect(() => {
    if (navParams?.replayId) setSelectedId(navParams.replayId);
  }, [navParams?.replayId]);
  const selected = useMemo(() => replays.find((r) => r.id === selectedId) || replays[0], [replays, selectedId]);
  useEffect(() => { setTurn(0); setStep(null); }, [selected?.id]);
  const turns = selected?.turns || [];
  const maxTurn = Math.max(0, turns.length - 1);
  const turnIdx = Math.max(0, Math.min(turn, maxTurn));
  const cur = turns[turnIdx];
  const actions = cur?.actions || [];
  const endStep = actions.length;
  const effStep = step == null ? endStep : Math.max(0, Math.min(step, endStep));
  const atAction = effStep < endStep;
  const act = atAction ? actions[effStep] : null;
  const series = useMemo(() => buildWinRateSeries(selected), [selected]);
  const curKey = atAction ? `a${turnIdx}_${effStep}` : `t${turnIdx}`;
  const curPointIdx = useMemo(() => series.findIndex((p) => p.key === curKey), [series, curKey]);
  const curPoint = curPointIdx >= 0 ? series[curPointIdx] : null;
  const prevPoint = curPointIdx > 0 ? series[curPointIdx - 1] : null;
  const hasWinRateData = series.length > 0;
  const stepWr = curPoint ? curPoint.value : null;
  const delta = curPoint && prevPoint ? curPoint.value - prevPoint.value : null;
  // Board / HP snapshot for the selected step: action.board when available, else the turn-end snapshot.
  const snap = atAction && act?.board ? act.board : cur;
  const snapshotMissing = atAction && cur && !act?.board;

  const changeTurn = (i) => { setTurn(i); setStep(null); };
  const goStep = (i) => { const v = Math.max(0, Math.min(endStep, i)); setStep(v >= endStep ? null : v); };
  const pickPoint = (p) => {
    if (!p || p.turnIdx < 0) return;
    setTurn(p.turnIdx);
    setStep(p.type === 'action' ? p.actionIdx : null);
    sfx('click');
  };
  const stepName = atAction
    ? `${sideText(act.side)} · 「${act.name}${act.upgraded ? '+' : ''}」${act.target ? ` → ${act.target}` : ''}`
    : '回合结束（含战斗结算）';
  const enemyMaxHp = selected?.enemyMaxHp || cur?.enemyMaxHp || 1;
  const playerMaxHp = selected?.playerMaxHp || cur?.playerMaxHp || 1;

  return (
    <div className="page-shell replays-screen">
      <div className="page-inner">
        <SectionHeader kanji="战" title="战报复盘" subtitle="逐回合、逐步回看双方出牌、场面与 KamiNet 胜率走势" right={<button className="btn ghost" onClick={() => nav('home')}>返回主页</button>} />
        {!replays.length ? (
          <div className="replay-empty">
            <h2>还没有可复盘的战斗</h2>
          <p>打完一场远征、天梯、竞技场或神域挑战后，这里会自动保存最近 10 场战斗的逐回合记录。</p>
            <button className="btn primary" onClick={() => nav('ladder')}>去天梯打一场</button>
          </div>
        ) : (
          <div className="replays-layout">
            <aside className="replay-list">
              <div className="replay-list-head"><h3>最近战斗</h3><span>{replays.length} / 10</span></div>
              {replays.map((r) => (
                <button key={r.id} className={`replay-item ${selected?.id === r.id ? 'on' : ''} ${r.result === 'win' ? 'win' : 'lose'}`}
                  onClick={() => { setSelectedId(r.id); setTurn(0); setStep(null); sfx('click'); }}>
                  <span className={`ri-result ${r.result === 'win' ? 'win' : 'lose'}`}>{r.result === 'win' ? '胜' : '负'}</span>
                  <span className="ri-main">
                    <b>{MODE_LABEL[r.mode] || '对战'} · {r.heroName || '旅人'} vs {r.enemyName || '对手'}</b>
                    <em>{fmtTime(r.at)} · {r.rounds || r.turns?.length || 0} 回合 · {r.turns?.length || 0} 段记录{r.schema ? '' : ' · 旧版'}</em>
                  </span>
                </button>
              ))}
            </aside>
            <main className="replay-detail">
              {selected && (
                <>
                  <div className="rd-head">
                    <div>
                      <div className="rd-title"><span className={`rd-result ${selected.result === 'win' ? 'win' : 'lose'}`}>{selected.result === 'win' ? '胜利' : '失败'}</span><b>{selected.heroName} vs {selected.enemyName}</b><span className="rd-mode">{MODE_LABEL[selected.mode] || ''}</span></div>
                      <p>{fmtTime(selected.at)} · 共 {turns.length} 个回合记录 · 点击回合 / 出牌 / 走势图逐步回看</p>
                    </div>
                    <div className="rd-actions">
                      <button className="btn ghost small" onClick={() => { if (confirm('删除这条复盘？')) deleteReplay(selected.id); }}>删除</button>
                    </div>
                  </div>
                  {cur ? (
                    <>
                      <div className="rd-turnbar">
                        <button className="btn ghost small" disabled={turnIdx <= 0} onClick={() => { changeTurn(turnIdx - 1); sfx('click'); }}>上一回合</button>
                        <div className="rd-turns">
                          {turns.map((t, i) => (
                            <button key={i} className={`rd-turn-btn ${i === turnIdx ? 'on' : ''}`} onClick={() => { changeTurn(i); sfx('click'); }}>
                              第 {t.round} 回合{t.winRate != null && <i className="rd-turn-wr">{pctText(t.winRate)}%</i>}
                            </button>
                          ))}
                        </div>
                        <button className="btn ghost small" disabled={turnIdx >= maxTurn} onClick={() => { changeTurn(turnIdx + 1); sfx('click'); }}>下一回合</button>
                      </div>

                      {hasWinRateData ? (
                        <section className="rd-wr-panel">
                          <div className="rd-wr-head">
                            <div className="rd-wr-title">
                              <span className="rd-wr-kami">KamiNet</span><b>胜率走势</b>
          <em>你的视角 · 双向价值头归一化（%，非搜索）</em>
                            </div>
                            <div className="rd-wr-now">
                              <span className="rd-wr-now-label">{atAction ? `第 ${effStep + 1} 步` : `第 ${cur.round} 回合结束`}</span>
                              <b className={`rd-wr-value ${wrTone(stepWr)}`}>{stepWr != null ? `${pctText(stepWr)}%` : '—'}</b>
                              {delta != null && Math.abs(delta) >= 0.05 && (
                                <i className={`rd-wr-delta ${delta > 0 ? 'up' : 'down'}`}>{delta > 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}</i>
                              )}
                            </div>
                          </div>
                          <WinRateTimeline series={series} turns={turns} activeKey={curKey} activeTurn={turnIdx} onPick={pickPoint} />
                          <div className="rd-wr-foot">
                            <span className="rd-wr-legend"><i className="dot start" />开局</span>
                            <span className="rd-wr-legend"><i className="dot player" />你的出牌</span>
                            <span className="rd-wr-legend"><i className="dot enemy" />对手出牌</span>
                            <span className="rd-wr-legend"><i className="dot turn" />回合结算</span>
                            <span className="rd-wr-hint">点击曲线上的点或下方出牌记录可跳转；回合结算值取自战斗结算并进入下一回合后的局面；价值头绝对值未经校准，建议关注相对变化</span>
                          </div>
                        </section>
                      ) : (
                        <div className="rd-wr-empty">本局未保存 KamiNet 胜率数据（旧版记录或估值不可用）；仍可切换回合，并在下方逐步浏览已记录的出牌。</div>
                      )}

                      <div className="rd-stepbar">
                        <button className="btn ghost small" disabled={effStep <= 0} onClick={() => { goStep(effStep - 1); sfx('click'); }} title="本回合内上一步">◀ 上一步</button>
                        <div className="rd-step-info">
                          <span>步骤 <b>{effStep + 1}</b> / {endStep + 1}</span>
                          <em className="rd-step-name">{stepName}</em>
                        </div>
                        <button className="btn ghost small" disabled={effStep >= endStep} onClick={() => { goStep(effStep + 1); sfx('click'); }} title="本回合内下一步">下一步 ▶</button>
                        <button className="btn ghost small" disabled={!atAction} onClick={() => { setStep(null); sfx('click'); }} title="回到回合结束（战斗结算后）的场面">跳至回合结束</button>
                      </div>

                      <div className="rd-hpbar">
                        <div><span>{selected.enemyName} 主将</span><div className="rd-hp enemy"><i style={{ width: `${Math.max(0, Math.min(100, ((snap?.enemyHp ?? cur.enemyHp) / Math.max(1, enemyMaxHp)) * 100))}%` }} /></div><b>{snap?.enemyHp ?? cur.enemyHp} / {selected.enemyMaxHp || cur.enemyMaxHp || '?'}</b></div>
                        <div className="rd-vs">{atAction ? `第 ${cur.round} 回合 · 第 ${effStep + 1} 步` : `第 ${cur.round} 回合结束`}</div>
                        <div><span>{selected.heroName} 主将</span><div className="rd-hp player"><i style={{ width: `${Math.max(0, Math.min(100, ((snap?.playerHp ?? cur.playerHp) / Math.max(1, playerMaxHp)) * 100))}%` }} /></div><b>{snap?.playerHp ?? cur.playerHp} / {selected.playerMaxHp || cur.playerMaxHp || '?'}</b></div>
                      </div>
                      <div className="rd-board-wrap">
                        <div className="rd-board-note">
                          {atAction
                            ? (act?.board ? `「${act.name}${act.upgraded ? '+' : ''}」打出后的场面（尚未结算战斗）${act.winRate != null ? ` · 胜率 ${pctText(act.winRate)}%` : ''}` : '该步未保存场面快照（旧版记录或记录时缺失），以下为回合结束时的场面。')
                            : '回合结束后的场面（含战斗结算）'}
                        </div>
                        <Board board={snap?.enemyBoard || cur.enemyBoard} side="enemy" label={`对手 · ${selected.enemyName}`} />
                        <Board board={snap?.playerBoard || cur.playerBoard} side="player" label={`你 · ${selected.heroName}`} />
                      </div>
                      <div className="rd-info-grid">
                        <section>
                          <h4>本回合出牌 <em className="rd-hint">点击任一步查看该步后的场面</em></h4>
                          <ul className="rd-actions-list">
                            {actions.length === 0 && <li className="muted">本回合没有出牌记录</li>}
                            {actions.map((a, i) => {
                              const on = atAction && i === effStep;
                              return (
                                <li key={i} className={`rd-act-item ${a.side} ${on ? 'on' : ''}`}>
                                  <button type="button" className="rd-act-btn" onClick={() => { setStep(i); sfx('click'); }} title="查看这一步之后的场面与胜率">
                                    <i className="rd-act-idx">{i + 1}</i>
                                    <span>{sideText(a.side)}</span>
                                    <b>{a.name}{a.upgraded ? '+' : ''}</b>
                                    {a.target ? <em>→ {a.target}</em> : null}
                                    {a.winRate != null && <i className="rd-act-wr">{pctText(a.winRate)}%</i>}
                                  </button>
                                </li>
                              );
                            })}
                            {actions.length > 0 && (
                              <li className={`rd-act-item rd-act-enditem ${!atAction ? 'on' : ''}`}>
                                <button type="button" className="rd-act-btn" onClick={() => { setStep(null); sfx('click'); }} title="查看战斗结算后的场面与胜率">
                                  <i className="rd-act-idx">终</i>
                                  <b>回合结束 · 战斗结算</b>
                                  {cur.winRate != null && <i className="rd-act-wr">{pctText(cur.winRate)}%</i>}
                                </button>
                              </li>
                            )}
                          </ul>
                        </section>
                        <section>
                          <h4>战斗记录</h4>
                          <ul className="rd-log-list">
                            {(cur.lines || []).length === 0 && <li className="muted">本回合没有战斗记录</li>}
                            {(cur.lines || []).map((l, i) => <li key={i}>{l}</li>)}
                          </ul>
                        </section>
                      </div>
                    </>
                  ) : <div className="db-empty">这条复盘没有回合记录。</div>}
                </>
              )}
            </main>
          </div>
        )}
      </div>
    </div>
  );
}
