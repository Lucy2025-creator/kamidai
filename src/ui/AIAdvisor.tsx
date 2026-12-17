// AI advisor strip for planning decisions: choice rate + AI value delta.
// Battle's live win-rate HUD (value head) is separate; this covers card rewards, discover, shop, draft and map choices.
import React from 'react';
import '../ai-advisor.css';

export default function AIAdvisor({ title = 'AI 实时参谋', note = '', options = [], compact = false, className = '' }) {
  if (!options || !options.length) return null;
  return (
    <section className={`ai-advisor ${compact ? 'compact' : ''} ${className}`.trim()} aria-label="AI 实时分析与选择率">
      <div className="ai-advisor-head">
        <span className="ai-advisor-kicker">AI ANALYSIS</span>
        <b>{title}</b>
        {note ? <em>{note}</em> : null}
      </div>
      <div className="ai-advisor-list">
        {options.map((o) => {
          const rate = o.choiceRate != null ? Math.max(0, Math.min(100, o.choiceRate)) : null;
          const wr = o.winRateDelta;
          return (
            <div key={o.key} className={`ai-advisor-row ${o.top ? 'top' : ''} ${o.disabled ? 'off' : ''}`}>
              <span className="ai-advisor-name">{o.label}{o.disabled ? '（不可用）' : ''}</span>
              {wr != null && Number.isFinite(Number(wr)) && (
                <span className={`ai-advisor-wr ${wr > 0.4 ? 'up' : wr < -0.4 ? 'down' : 'flat'}`}>{o.valueLabel || '胜率影响'} {wr > 0 ? '+' : ''}{Number(wr).toFixed(1)}%</span>
              )}
              {o.extra ? <span className="ai-advisor-extra">{o.extra}</span> : null}
              <span className="ai-advisor-rate" title="AI 选择率：对当前选项评分做 softmax 归一化">{o.top ? '推荐 · ' : ''}{rate != null ? Math.round(rate) + '%' : '—'}</span>
              <span className="ai-advisor-bar" aria-hidden="true"><i style={{ width: `${rate ?? 0}%` }} /></span>
            </div>
          );
        })}
      </div>
      <div className="ai-advisor-foot">选择率由 AI 对当前选项的评估 softmax 归一化；卡牌价值来自 KamiNet 价值头平衡报告（新 293 卡池），地图/事件为 AI 评分启发式估算；战斗内实时胜率由价值头单独计算。</div>
    </section>
  );
}
