// KAMIDAI v7.4 · 辅助面板前端（零依赖，只读本地接口）
const $ = (id) => document.getElementById(id);

let currentState = null;
let currentAdvice = null;
let weights = { current: null, registry: [] };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`${res.status} ${t}`);
  }
  return res.json();
}

function fmt(n, d = 2) {
  if (n === null || n === undefined) return '–';
  return Number(n).toFixed(d);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderState(state, rec) {
  if (!state) return;
  currentState = state;
  const opp = state.opponent || {};
  $('oppHero').textContent = opp.heroClass || '未知';
  $('oppHp').textContent = fmt(opp.hp, 0);
  $('oppArmor').textContent = fmt(opp.armor, 0);
  $('oppMana').textContent = fmt(opp.mana, 0);
  $('oppHand').textContent = fmt(opp.handCount, 0);
  $('oppDeck').textContent = fmt(opp.deckCount, 0);
  $('oppSecrets').textContent = (opp.secrets || []).filter(Boolean).length || 0;
  $('history').textContent = state.meta?.fieldsParsed?.history ? '有记录' : '无';
  $('discovery').textContent = state.meta?.fieldsParsed?.discovery ? '是' : '否';

  const board = (opp.board || []).filter(Boolean);
  $('oppBoard').innerHTML = board.length
    ? board.map((u, i) => `<div class="minion">
        <div class="m-atk">${fmt(u.atk, 0)}</div>
        <div class="m-body">${esc(u.name || '随从 #' + (i + 1))}<div class="kw">${(u.keywords || []).map(esc).join(' · ')}</div></div>
        <div class="m-hp">${fmt(u.hp, 0)}</div>
      </div>`).join('')
    : '<div class="empty">场面空</div>';

  if (rec) {
    $('recConfidence').textContent = rec.confidence || '–';
    $('recFallback').textContent = rec.fallback ? '是（低置信）' : '否';
    $('recManual').textContent = rec.manualCorrection ? '是' : '否';
    $('recImage').textContent = rec.imagePath || '内置样例';
    $('warnings').innerHTML = (rec.warnings || []).length
      ? `<ul>${rec.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '<span class="ok">无警告</span>';
  }
}

function renderAdvice(a) {
  if (!a) return;
  currentAdvice = a;
  const wr = a.winRate || {};
  const self = wr.self ?? 0.5, opp = wr.opponent ?? 0.5;
  $('winSelf').style.width = `${Math.round(self * 100)}%`;
  $('winOpp').style.width = `${Math.round(opp * 100)}%`;
  $('ciSelf').textContent = `95% CI [${(wr.ci95?.self || []).map((x) => fmt(x, 3)).join(', ')}]`;
  $('ciOpp').textContent = `95% CI [${(wr.ci95?.opponent || []).map((x) => fmt(x, 3)).join(', ')}]`;

  const m = a.metrics || {};
  const ll = m.lethalLine || {}, nt = m.opponentNextThreat || {}, tp = m.tempo || {}, ft = m.fatigue || {};
  $('metrics').innerHTML = `
    <div class="metric"><span class="k">斩杀线</span><span class="v">场面 ${fmt(ll.boardAttack, 1)} + 手牌 ${fmt(ll.handFaceDamage, 1)} = <b>${fmt(ll.total, 1)}</b></span></div>
    <div class="metric"><span class="k">下回合威胁</span><span class="v">场面攻 ${fmt(nt.boardAttack, 1)} · 法力 ${fmt(nt.nextMana, 0)} · 手牌 ${fmt(nt.handCount, 0)} · 牌库 ${fmt(nt.deckCount, 0)}</span></div>
    <div class="metric"><span class="k">节奏</span><span class="v">场面差 ${fmt(tp.boardDiff, 0)} · 手牌差 ${fmt(tp.handDiff, 0)} · 法力 ${fmt(tp.mana, 0)}</span></div>
    <div class="metric"><span class="k">疲劳</span><span class="v">我方 ${fmt(ft.self, 0)} / 对手 ${fmt(ft.opponent, 0)}</span></div>`;

  const acts = a.actions?.scored || [];
  $('actsTable').querySelector('tbody').innerHTML = acts.length
    ? acts.map((r, i) => `<tr>
        <td>${i + 1}</td><td>${esc(r.action?.type || '–')}</td>
        <td>${esc(r.action?.sourceName || r.action?.sourceId || '–')}</td>
        <td>${esc(r.action?.targetName || r.action?.targetId || '–')}</td>
        <td><b>${fmt(r.score, 3)}</b></td><td>${esc(r.reason || '–')}</td>
        <td>${esc(a.actions?.searchDepth ?? '–')}</td><td>${fmt(a.actions?.latencyMs, 1)}</td>
      </tr>`).join('')
    : '<tr><td colspan="8" class="empty">当前无可用候选动作（缺数据时为 null）</td></tr>';

  const cands = a.actionCandidates || [];
  $('candTable').querySelector('tbody').innerHTML = cands.length
    ? cands.map((c, i) => `<tr>
        <td>${i + 1}</td><td>${esc(c.taskType || c.type || '–')}</td>
        <td>${esc(c.label || c.sourceName || c.sourceId || '–')}</td>
        <td><b>${c.score == null ? '–' : fmt(c.score, 3)}</b></td>
        <td>${c.winrate == null ? '–' : fmt(c.winrate, 3)}</td>
        <td>${fmt(c.depth, 0)}</td><td>${fmt(c.latencyMs, 1)}</td>
        <td>${c.legal ? '是' : '否'}</td><td>${esc(c.reason || '–')}</td>
      </tr>`).join('')
    : '<tr><td colspan="9" class="empty">统一动作空间未提供候选（回退本面板推导）</td></tr>';

  $('unsupported').innerHTML = (a.unsupported || []).map((u) =>
    `<div class="unsup"><span class="tag">${esc(u.type)}</span> ${esc(u.note)}</div>`).join('');

  const b = a.belief || {};
  $('entropy').textContent = fmt(b.entropy, 3);
  $('beliefConf').textContent = b.deckPosteriorTopK?.length ? '已匹配' : '低';
  $('deckSlots').textContent = fmt(b.fullDeckPrediction?.cards?.length || 0, 0);

  $('posterior').innerHTML = (b.deckPosteriorTopK || []).length
    ? b.deckPosteriorTopK.map((d) => `<li>
        <div class="p-name">${esc(d.name || d.deckId || '未知卡组')} <span class="tag">${esc(d.archetype || '')}</span></div>
        <div class="p-prob">后验 ${fmt(d.probability, 4)} · 已观察 ${(d.matched || []).length} 张</div>
      </li>`).join('')
    : '<li class="empty">后验为空（职业/观测不足）</li>';

  const dist = b.handDeckDistribution || [];
  $('handDeckDist').innerHTML = dist.length
    ? `<table class="disttbl"><thead><tr><th>卡牌</th><th>手牌概率</th><th>牌库概率</th><th>期望数量</th><th>剩余</th></tr></thead><tbody>` +
      dist.map((r) => `<tr><td>${esc(r.name || r.cardId || '–')}</td><td>${fmt(r.handProb, 4)}</td><td>${fmt(r.deckProb, 4)}</td><td>${fmt(r.expectedCount, 2)}</td><td>${fmt(r.copiesLeft, 0)}</td></tr>`).join('') + '</tbody></table>'
    : '<div class="empty">无分布数据</div>';

  const cards = b.fullDeckPrediction?.cards || [];
  $('fullDeck').innerHTML = cards.length
    ? cards.map((c) => `<div class="dcard" title="${esc(c.status || '')}">
        <span class="cost">${fmt(c.cost, 0)}</span><span class="dn">${esc(c.name || c.cardId || '–')}</span><span class="cop">×${fmt(c.copies, 1)}</span>
      </div>`).join('')
    : '<div class="empty">无预测卡组</div>';

  const w = a.weights || {};
  $('weightInfo').innerHTML = `
    <div class="w-row"><b>当前权重：${esc(w.id || '–')}</b> — ${esc(w.label || '')}</div>
    <div class="w-row">来源：${esc(w.sourceFile || '–')} · 版本 ${esc(w.meta?.version || '–')} · 标签 ${esc(w.meta?.tag || '–')}</div>
    <div class="w-row">训练：${fmt(w.meta?.trainedGames, 0)} 局 / ${fmt(w.meta?.samples, 0)} 样本 · 特征维 ${fmt(w.meta?.featureDim, 0)} · ${esc(w.meta?.trainedAt || '—')}</div>
    <div class="w-row note">${esc(w.meta?.note || '')}</div>`;
}

async function refreshWeights() {
  weights = await api('/api/weights');
  const sel = $('weightSelect');
  sel.innerHTML = weights.registry.map((w) =>
    `<option value="${esc(w.id)}" ${w.id === weights.current ? 'selected' : ''}>${esc(w.label)}</option>`).join('');
}

async function loadDemo() {
  const d = await api('/api/demo');
  renderState(d.state, d.recognition);
  renderAdvice(d.advice);
}

async function recognizeSample(name) {
  const r = await api('/api/recognize', { method: 'POST', body: JSON.stringify({ sample: name }) });
  renderState(r.state, r.recognition);
  const a = await api('/api/advice', { method: 'POST', body: JSON.stringify({ state: r.state }) });
  renderAdvice(a);
}

$('btnTrade').onclick = () => recognizeSample('board-trade.png');
$('btnAggro').onclick = () => recognizeSample('board-aggro.png');
$('btnAdvice').onclick = async () => {
  if (!currentState) return loadDemo();
  const a = await api('/api/advice', { method: 'POST', body: JSON.stringify({ state: currentState }) });
  renderAdvice(a);
};
$('weightSelect').onchange = async (e) => {
  await api('/api/weights/select', { method: 'POST', body: JSON.stringify({ id: e.target.value }) });
  if (currentState) {
    const a = await api('/api/advice', { method: 'POST', body: JSON.stringify({ state: currentState }) });
    renderAdvice(a);
  }
};
$('fileInput').onchange = async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const b64 = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(file);
  });
  const r = await api('/api/recognize', { method: 'POST', body: JSON.stringify({ imageBase64: b64 }) });
  renderState(r.state, r.recognition);
  const a = await api('/api/advice', { method: 'POST', body: JSON.stringify({ state: r.state }) });
  renderAdvice(a);
};
$('btnApplyCorrect').onclick = async () => {
  let corrections;
  try { corrections = JSON.parse($('correctionJson').value || '{}'); }
  catch (e) { alert('修正 JSON 解析失败: ' + e.message); return; }
  const r = await api('/api/correct', { method: 'POST', body: JSON.stringify({ corrections }) });
  renderState(r.state, { manualCorrection: true, imagePath: currentState?.meta?.source });
  const a = await api('/api/advice', { method: 'POST', body: JSON.stringify({ state: r.state }) });
  renderAdvice(a);
};
$('btnLoadState').onclick = () => {
  $('correctionJson').value = JSON.stringify(currentState || {}, null, 2);
};

refreshWeights().then(loadDemo).catch((e) => {
  $('warnings').innerHTML = `<div class="warn">启动失败: ${esc(e.message)}</div>`;
});
