// @ts-nocheck
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useGame, getMetrics } from '../state/store.tsx';
import {
  getCard, getVariant, getPlayCost, canPlay, legalTargets, playCard, runCombat, applyAction, KEYWORDS, STATUS_INFO, createBattle,
  placementSlots, autoPlaceSlot, mulligan, setUnitOrder, moveUnit, slotLabel, slotRow, ROW_LABEL, unitRoleInfo,
} from '../game/engine.js';
import { planAITurn, AI_LEVEL_INFO } from '../game/ai.js';
import { explainPolicyAction, formatPolicyPercent } from '../game/policy.js';
import { estimateWinRate } from '../game/analysis.js';
import { HEROES, RELICS, TIERS, NODE_INFO, LEVEL_NAMES, RARITY_INFO, ACTS } from '../game/content.js';
import { CARD_MAP } from '../game/cards.js';
import { BattleScene } from '../ui/Scene3D.tsx';
import Card, { CardBack, RichText } from '../ui/Card.tsx';
import { GlyphMedallion, Modal, TierBadge, ProgressBar, HeroPortrait } from '../ui/Chrome.tsx';
import { sfx } from '../ui/audio.ts';
import { DeckViewerModal } from '../ui/DeckModal.tsx';
import { heroArtUrl } from '../ui/artAssets.ts';
import '../winrate.css';
import '../ai-highlight.css';
import '../battle-ux.css';
import '../rows-roles.css';

const KW_GLYPH = { guard: '守', first: '先', double: '连', pierce: '贯', deadly: '毒', lifesteal: '吸', ward: '屈', stealth: '隐', thorns: '反', thunder: '雷', spellpower: '法', regen: '再', frenzy: '狂', echo: '响', exile: '放' };
const STATUS_GLYPH = { frost: '冻', burn: '燃', poison: '毒', vuln: '伤', weak: '弱' };
const STATUS_CLASS = { frost: 'st-frost', burn: 'st-burn', poison: 'st-poison', vuln: 'st-vuln', weak: 'st-weak' };
const MOTIF_SFX = { flame: 'fire', oni: 'fire', thunder: 'thunder', star: 'shield', talisman: 'shield', moon: 'draw', fox: 'shield', poison: 'poison', kunai: 'slash', shuriken: 'slash', blade: 'slash', shadow: 'slash', shinobi: 'slash', curse: 'poison' };
// AI 代打 step highlight: top alternatives listed in the label, and how long the overlay stays readable.
const AI_HIGHLIGHT_ALT_COUNT = 4;
const AI_HIGHLIGHT_MIN_MS = 900;
const AI_HIGHLIGHT_MAX_MS = 1200;
const AI_HIGHLIGHT_BASE_MS = 1080;

function heroOfSide(launch, side) {
  if (side === 'player') return HEROES[launch.heroId] || HEROES.blade;
  const e = launch.enemy; const h = HEROES[e.heroId] || HEROES.blade;
  return { ...h, name: e.leaderName, title: e.title || h.epithet, kanji: e.glyph || h.kanji, color: e.color || h.color, color2: h.color2 };
}

function replayBoard(state, side) {
  const b = state?.sides?.[side]?.board || [];
  return b.map((u) => (u ? {
    uid: u.uid, cardId: u.cardId, name: u.name, atk: u.atk, hp: u.hp, maxHp: u.maxHp, shield: u.shield || 0,
    kw: { ...(u.kw || {}) }, upgraded: !!u.upgraded, range: u.range || 'melee', token: !!u.token,
  } : null));
}
// Board/HP snapshot used by replay v2: turn-end snapshots and the "after this action" snapshots.
function replaySnapshot(state) {
  if (!state?.sides?.player || !state?.sides?.enemy) return null;
  return {
    playerHp: Math.max(0, state.sides.player.hp), enemyHp: Math.max(0, state.sides.enemy.hp),
    playerBoard: replayBoard(state, 'player'), enemyBoard: replayBoard(state, 'enemy'),
  };
}
function targetTextForState(state, target) {
  if (!target) return '';
  if (target.leader) return target.side === 'enemy' ? '敌方主将' : '己方主将';
  const u = state?.sides?.[target.side]?.board?.[target.slot];
  return `${target.side === 'enemy' ? '敌军' : '友军'}「${u?.name || '单位'}」`;
}

function UnitToken({ unit, side, slot, pos, targetable, targeting, onTarget, onClick = null, onHover, onLeave, selectedUid, order = null, aiRole = null, onPointerDown = null, batchSelected = false, dragging = false, batchMode = false, flash = false }) {
  if (!pos) return null;
  const card = CARD_MAP[unit.cardId];
  const role = unitRoleInfo(unit);
  const hpPct = Math.max(0, Math.min(100, (unit.hp / Math.max(1, unit.maxHp)) * 100));
  const kws = Object.entries(unit.kw || {}).filter(([, v]) => v);
  const stats = Object.entries(unit.status || {}).filter(([, v]) => v > 0);
  const isTarget = targetable;
  const cls = `unit-token ${side} role-${role.key} ${isTarget ? 'targetable' : ''} ${targeting && !isTarget ? 'not-targetable' : ''} ${batchSelected ? 'batch-selected' : ''} ${dragging ? 'unit-dragging' : ''} ${batchMode ? 'batch-mode' : ''} ${flash ? 'unit-flash' : ''}`;
  const orderLabel = order?.kind === 'focus' ? '集火' : order?.kind === 'hold' ? '固守' : order?.kind === 'charge' ? '强攻' : null;
  return (
    <div className={cls} style={{ left: `${pos.x}%`, top: `${pos.y}%` }} data-drop="unit" data-unit={`${side}:${slot}`} data-side={side} data-slot={slot}
      onClick={(e) => { e.stopPropagation(); (onClick || onTarget)(side, slot); }}
      onPointerDown={(e) => { if (onPointerDown) onPointerDown(e, side, slot); }}
      onPointerEnter={(e) => { e.stopPropagation(); onHover(unit, card, side, slot); }}
      onPointerLeave={(e) => { e.stopPropagation(); onLeave(unit); }}>
      <div className="ut-top">
        <div className="ut-name">{unit.name}{unit.upgraded ? '+' : ''}{unit.token ? <i>衍</i> : null}</div>
        <div className="ut-hpbar"><div className="ut-hpfill" style={{ width: hpPct + '%' }} /><span>{unit.hp}<i>/{unit.maxHp}</i></span></div>
        {unit.shield > 0 && <div className="ut-shield">◈ {unit.shield}</div>}
      </div>
      <div className="ut-chips">
        <span className={`ut-role role-${role.key}`} title={`${role.name}：${role.desc}`}>{role.glyph}·{role.name}</span>
        {unit.range === 'ranged' && <span className="ut-kw ut-range" title="远程：逐排射击 后排→中排→前排；放在后排可躲开近战">远</span>}
        {kws.map(([k, v]) => <span key={k} className={`ut-kw kw-${k}`} title={`${KEYWORDS[k]?.name || k}${KEYWORDS[k]?.valued ? ' ' + v : ''}`}>{KW_GLYPH[k] || '?'}{KEYWORDS[k]?.valued ? v : ''}</span>)}
        {stats.map(([k, v]) => <span key={k} className={`ut-st ${STATUS_CLASS[k]}`} title={`${STATUS_INFO[k] || k} ${v}`}>{STATUS_GLYPH[k]}{v}</span>)}
      </div>
      {orderLabel && <div className={`ut-order order-${order?.kind}`}>{orderLabel}</div>}
      {batchSelected && <div className="ut-batch-mark">✓</div>}
      <div className="ut-stats"><span className="ut-atk" title="攻击力">{unit.atk}</span><span className="ut-hp" title="生命值">{unit.hp}</span></div>
      {isTarget && <div className="ut-target-ring" />}
      {aiRole && <div className={`aihl-ring aihl-ring-${aiRole}`} />}
      {unit.upgraded && <div className="ut-up">+</div>}
    </div>
  );
}

export default function BattleScreen() {
  const g = useGame();
  const { battle: launch, profile, applyBattleResult, leaveBattle, updateSettings, nav, pushToast, recordReplay } = g;
  const liveRef = useRef(null);
  const [view, setView] = useState(null);
  const [phase, setPhase] = useState('player');
  const phaseRef = useRef('player');
  const busyRef = useRef(false);
  const [selectedUid, setSelectedUid] = useState(null);
  const selectedRef = useRef(null);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [targeting, setTargeting] = useState(false);
  const [slots, setSlots] = useState(null);
  const slotsRef = useRef(null);
  const stageRef = useRef(null);
  const mountedRef = useRef(true);
  const timersRef = useRef(new Set());
  const [banner, setBanner] = useState(null);
  const bannerTimer = useRef(null);
  const [hintMsg, setHintMsg] = useState(null);
  const hintTimer = useRef(null);
  const [logs, setLogs] = useState([]);
  const logId = useRef(0);
  const [floats, setFloats] = useState([]);
  const floatId = useRef(0);
  const [enemyReveal, setEnemyReveal] = useState(null);
  const revealTimer = useRef(null);
  const [hoverInfo, setHoverInfo] = useState(null);
  const [dragGhost, setDragGhost] = useState(null);
  const dragRef = useRef(null);
  const [speed, setSpeed] = useState(profile.settings.speed || 1);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const statsRef = useRef({ cardsPlayed: 0, spellsPlayed: 0, gearsPlayed: 0, cursesPlayed: 0, unitsSummoned: 0, damageDealt: 0, healingDone: 0, maxHit: 0 });
  const finishedRef = useRef(false);
  const [outcome, setOutcome] = useState(null);
  const [showDeck, setShowDeck] = useState(false);
  const [confirmSurrender, setConfirmSurrender] = useState(false);
  const [mulliganOpen, setMulliganOpen] = useState(true);
  const [mulliganSel, setMulliganSel] = useState([]);
  const mulliganRef = useRef(true); mulliganRef.current = mulliganOpen;
  const [placeSlot, setPlaceSlot] = useState(null);
  const [tactics, setTactics] = useState(null);
  // Drag-to-reposition friendly pieces + batch tactical orders (tap/click or Shift-free multi-select).
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState([]);
  const [batchFocus, setBatchFocus] = useState(false);
  const [unitDrag, setUnitDrag] = useState(null);
  const unitDragRef = useRef(null);
  const unitDragSuppressRef = useRef(false);
  const unitActionsRef = useRef({});
  const [castFx, setCastFx] = useState(null);
  const castFxSeq = useRef(0);
  const [unitFlash, setUnitFlash] = useState([]);
  const unitFlashSeq = useRef(0);
  const [cutin, setCutin] = useState(false);
  const placeSlotRef = useRef(null);
  placeSlotRef.current = placeSlot;
  const [aiAssist, setAiAssist] = useState(false);
  const aiAssistRef = useRef(false);
  aiAssistRef.current = aiAssist;
  const assistRunningRef = useRef(false);
  // AI 代打 step highlight (yellow frame + KamiNet policy probabilities). Shown right before each
  // chosen action is applied and cleared when the step resolves, AI assist stops, or on unmount.
  const [aiHighlight, setAiHighlight] = useState(null);
  const aiHighlightTimerRef = useRef(null);
  const aiHighlightResolveRef = useRef(null);
  // Real-time KamiNet win-rate estimate for the human player (0–100, value head only, no search).
  const [winRate, setWinRate] = useState(null);
  const [showWinRate, setShowWinRate] = useState(() => profile.settings?.winrateHud !== false);
  const replayRef = useRef(null);
  const replayIdRef = useRef(null);
  const replaySavedRef = useRef(false);
  const [replayId, setReplayId] = useState(null);
  const actionsRef = useRef({});

  const sideHero = useMemo(() => launch ? heroOfSide(launch, 'player') : null, [launch]);
  const enemyHero = useMemo(() => launch ? heroOfSide(launch, 'enemy') : null, [launch]);

  const wait = useCallback((ms) => new Promise((resolve) => {
    const id = setTimeout(() => { timersRef.current.delete(id); resolve(); }, Math.max(8, ms / (speedRef.current || 1)));
    timersRef.current.add(id);
  }), []);
  const later = useCallback((fn, ms) => {
    const id = setTimeout(() => { timersRef.current.delete(id); if (mountedRef.current) fn(); }, Math.max(8, ms / (speedRef.current || 1)));
    timersRef.current.add(id);
    return id;
  }, []);

  // ---------- AI 代打: step highlight with KamiNet policy probabilities ----------
  const clearAiHighlight = useCallback(() => {
    if (aiHighlightTimerRef.current) { clearTimeout(aiHighlightTimerRef.current); aiHighlightTimerRef.current = null; }
    const resolve = aiHighlightResolveRef.current;
    aiHighlightResolveRef.current = null;
    setAiHighlight(null);
    if (resolve) resolve();
  }, []);

  // Resolves after `dwellMs` (real time, not speed-scaled) or early when clearAiHighlight() is called
  // (AI assist toggled off / battle ended / unmount).
  const showAiHighlight = useCallback((highlight, dwellMs) => new Promise((resolve) => {
    if (!mountedRef.current) { resolve(); return; }
    if (aiHighlightTimerRef.current) { clearTimeout(aiHighlightTimerRef.current); aiHighlightTimerRef.current = null; }
    const prev = aiHighlightResolveRef.current;
    aiHighlightResolveRef.current = null;
    if (prev) prev();
    setAiHighlight(highlight);
    aiHighlightResolveRef.current = resolve;
    aiHighlightTimerRef.current = setTimeout(() => {
      aiHighlightTimerRef.current = null;
      aiHighlightResolveRef.current = null;
      if (mountedRef.current) setAiHighlight(null);
      resolve();
    }, Math.max(0, dwellMs));
  }), []);

  // 900–1200 ms: always readable at 1× (1080 ms) and never dips below 900 ms at 3× speed.
  const aiHighlightDwellMs = useCallback(() => {
    const sp = Math.max(1, speedRef.current || 1);
    return Math.max(AI_HIGHLIGHT_MIN_MS, Math.min(AI_HIGHLIGHT_MAX_MS, Math.round(AI_HIGHLIGHT_BASE_MS / Math.sqrt(sp))));
  }, []);

  // Build the overlay model for one AI decision: which DOM nodes to frame (source hand card / end-turn
  // button + target unit or leader), the label text, and where the label should sit. Measurement is
  // done right before the step is applied while the DOM matches the live state. Missing elements are
  // tolerated: the label then falls back to top-centre and no frame is drawn for that element.
  const buildAiHighlight = useCallback((state, side, action) => {
    const explain = explainPolicyAction(state, side, action, { topK: AI_HIGHLIGHT_ALT_COUNT });
    const chosen = explain.chosen || {};
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const rectOf = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return null;
      const r = el.getBoundingClientRect();
      if (!Number.isFinite(r.left) || !Number.isFinite(r.top) || !Number.isFinite(r.width) || !Number.isFinite(r.height)) return null;
      if (r.width <= 0 || r.height <= 0) return null;
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const handRoot = document.querySelector('.hand-area');
    const handCards = handRoot ? Array.from(handRoot.querySelectorAll('.hand-card')) : [];
    // --- source: hand card being played, or the end-turn button ---
    let source = null;
    let sourceRect = null;
    if (!action || action.kind === 'end') {
      source = { kind: 'endTurn', side };
      sourceRect = rectOf(document.querySelector('.end-turn-btn'));
    } else if (action.kind === 'play') {
      const inst = state?.sides?.[side]?.hand?.[action.handIndex];
      source = { kind: 'hand', side, uid: inst?.uid || null, index: Number.isInteger(action.handIndex) ? action.handIndex : null };
      let el = source.uid ? handCards.find((c) => c.getAttribute('data-hand-uid') === source.uid) : null;
      if (!el && source.index != null) el = handCards.find((c) => c.getAttribute('data-hand-index') === String(source.index)) || handCards[source.index] || null;
      if (el) {
        // Keep the React-side frame in sync with the node that was actually measured.
        const domUid = el.getAttribute('data-hand-uid');
        const domIndex = el.getAttribute('data-hand-index');
        if (domUid) source.uid = domUid;
        if (domIndex != null && Number.isFinite(Number(domIndex))) source.index = Number(domIndex);
        sourceRect = rectOf(el);
      }
    } else if (action.kind === 'order' || action.kind === 'move') {
      // Tactical command: the source is the ordered unit on the board (ring drawn around its token).
      const slot = action.kind === 'order' ? action.slot : action.fromSlot;
      source = { kind: 'unit', side, slot };
      const el = document.querySelector(`.unit-token[data-unit="${side}:${slot}"]`);
      if (el) {
        const r = el.getBoundingClientRect();
        if (Number.isFinite(r.left) && Number.isFinite(r.top)) {
          sourceRect = { left: r.left - 74, top: r.top - 88, right: r.left + 74, bottom: r.top + 88, width: 148, height: 176 };
        }
      }
    } else {
      source = { kind: 'other', side };
    }
    // --- target: unit token (ring) or leader panel ---
    let target = null;
    let targetRect = null;
    const targetRef = action?.target
      || (action?.kind === 'order' && action.order?.kind === 'focus' ? action.order.target : null)
      || (action?.kind === 'move' ? { side, slot: action.toSlot } : null);
    if (targetRef) {
      const tSide = targetRef.side === 'enemy' ? 'enemy' : 'player';
      if (targetRef.leader) {
        target = { side: tSide, slot: null, leader: true };
        targetRect = rectOf(document.querySelector(`.leader-panel.${tSide}`));
      } else {
        target = { side: tSide, slot: targetRef.slot, leader: false };
        const el = document.querySelector(`.unit-token[data-unit="${tSide}:${targetRef.slot}"]`);
        if (el) {
          const r = el.getBoundingClientRect();
          if (Number.isFinite(r.left) && Number.isFinite(r.top)) {
            // .unit-token is a 0×0 anchor at the unit's centre; .aihl-ring spans 148×176 around it.
            targetRect = { left: r.left - 74, top: r.top - 88, right: r.left + 74, bottom: r.top + 88, width: 148, height: 176 };
          }
        }
      }
    }
    // --- label position: above the source (or target), else top-centre ---
    const anchor = sourceRect || targetRect;
    let label = { mode: 'top', x: Math.round(vw / 2), y: 0 };
    if (anchor && anchor.top >= 150) {
      const half = Math.min(320, Math.max(120, vw / 2 - 12));
      const cx = anchor.left + anchor.width / 2;
      label = { mode: 'above', x: Math.round(Math.max(half, Math.min(vw - half, cx))), y: Math.round(anchor.top - 14) };
    }
    return {
      source,
      target,
      label,
      mainText: chosen.main || '执行操作',
      targetText: chosen.targetText || '',
      placementText: chosen.placementText || '',
      pct: chosen.prob != null ? formatPolicyPercent(chosen.prob) : '—',
      alts: explain.alternatives.map((c) => ({ text: c.short, pct: formatPolicyPercent(c.prob) })),
      moreAlts: Math.max(0, explain.alternativeCount - explain.alternatives.length),
      note: explain.note || null,
    };
  }, []);

  // Clear the highlight whenever AI assist is switched off, the battle ends, a modal takes over, or
  // the screen unmounts.
  useEffect(() => {
    if (!aiAssist) clearAiHighlight();
  }, [aiAssist, clearAiHighlight]);
  useEffect(() => {
    if (phase === 'ended' || outcome || mulliganOpen) clearAiHighlight();
  }, [phase, outcome, mulliganOpen, clearAiHighlight]);
  useEffect(() => () => {
    if (aiHighlightTimerRef.current) { clearTimeout(aiHighlightTimerRef.current); aiHighlightTimerRef.current = null; }
    const resolve = aiHighlightResolveRef.current;
    aiHighlightResolveRef.current = null;
    if (resolve) resolve();
  }, []);

  const showBanner = useCallback((text, sub = '', kind = 'player', ms = 0) => {
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    setBanner({ text, sub, kind });
    if (ms > 0) bannerTimer.current = setTimeout(() => { if (mountedRef.current) setBanner(null); }, ms);
  }, []);
  const showHint = useCallback((text) => {
    if (hintTimer.current) clearTimeout(hintTimer.current);
    setHintMsg(text);
    hintTimer.current = setTimeout(() => { if (mountedRef.current) setHintMsg(null); }, 1700);
  }, []);
  const pushLog = useCallback((text, kind = 'info') => {
    if (!text) return;
    const id = ++logId.current;
    setLogs((prev) => [...prev.slice(-25), { id, text, kind }]);
    const rep = replayRef.current;
    if (rep && rep.lines) { rep.lines.push(text); if (rep.lines.length > 240) rep.lines.shift(); }
  }, []);

  // Refresh the HUD win-rate from the live battle state (called after combat / new turn / battle end).
  const refreshWinRate = useCallback(() => {
    const live = liveRef.current;
    if (!live) return null;
    const wr = estimateWinRate(live, 'player');
    setWinRate(wr);
    return wr;
  }, []);

  // Replay schema v2 (additive; old replays without these fields still render in Replays.tsx):
  //   replay.winRateStart?: number|null   player-perspective win % right before the first recorded action
  //   turn.winRate?: number|null          player-perspective win % at turn commit (after combat, next round dealt)
  //   action.winRate?: number|null        player-perspective win % right after that action resolved
  //   action.board?: { playerHp, enemyHp, playerBoard, enemyBoard }   board snapshot after that action
  // All win rates are 0–100 from the human player's perspective (estimateWinRate(state, 'player')).
  const recordReplayAction = useCallback((side, info) => {
    const rep = replayRef.current; if (!rep) return;
    const live = liveRef.current;
    const wr = live ? estimateWinRate(live, 'player') : null;
    if (live) setWinRate(wr);
    rep.actions.push({
      side, ...info, atRound: live?.round || 0, winRate: wr,
      ...(live ? { board: replaySnapshot(live) } : {}),
    });
  }, []);

  // Replay/log descriptor for a planned AI action (card play, tactical order or move).
  const actionReplayInfo = useCallback((before, side, action) => {
    if (!action || action.kind === 'end') return null;
    if (action.kind === 'order') {
      const unit = before.sides[side].board[action.slot];
      const order = action.order || {};
      const label = order.kind === 'hold' ? '固守' : order.kind === 'charge' ? '强攻' : '集火';
      const tgt = order.kind === 'focus' ? targetTextForState(before, order.target) : '';
      return { name: `指令·${label}`, upgraded: false, cardId: null, target: `${unit?.name || '单位'}${tgt ? ' → ' + tgt : ''}` };
    }
    if (action.kind === 'move') {
      const from = before.sides[side].board[action.fromSlot];
      const to = before.sides[side].board[action.toSlot];
      return { name: '指令·换位', upgraded: false, cardId: null, target: `${from?.name || '单位'} → ${slotLabel(action.toSlot)}${to ? `（与「${to.name}」交换）` : ''}` };
    }
    const inst = action.handIndex != null ? before.sides[side].hand[action.handIndex] : null;
    const card = inst ? CARD_MAP[inst.cardId] : null;
    if (!card) return null;
    const placeText = action.slot != null ? `（${slotLabel(action.slot)}）` : '';
    return { name: card.name, upgraded: !!inst.upgraded, cardId: card.id, target: targetTextForState(before, action.target) + placeText };
  }, []);

  const commitReplayTurn = useCallback((stateLike, roundNo, winRateOverride) => {
    const rep = replayRef.current; if (!rep || !stateLike) return;
    const live = liveRef.current;
    // The displayed board comes from stateLike, but the live state is what the player actually faces
    // at commit (after combat the engine has already advanced to the next round), so prefer it for win rate.
    const wr = winRateOverride !== undefined ? winRateOverride : estimateWinRate(live || stateLike, 'player');
    rep.turns.push({
      round: roundNo, playerHp: Math.max(0, stateLike.sides.player.hp), enemyHp: Math.max(0, stateLike.sides.enemy.hp),
      playerMaxHp: rep.playerMaxHp, enemyMaxHp: rep.enemyMaxHp,
      playerBoard: replayBoard(stateLike, 'player'), enemyBoard: replayBoard(stateLike, 'enemy'),
      actions: rep.actions.splice(0), lines: rep.lines.splice(0), winRate: wr,
    });
    rep.rounds = Math.max(rep.rounds || 0, roundNo || 0);
  }, []);

  const finishReplay = useCallback((winner) => {
    const rep = replayRef.current; if (!rep || replaySavedRef.current) return;
    const live = liveRef.current;
    // Surrender (or any ending without a terminal live state) records the actual result as the final win %.
    const forced = live && !live.winner ? (winner === 'player' ? 100 : winner === 'enemy' ? 0 : 50) : undefined;
    if (live && (rep.actions.length || rep.lines.length || !rep.turns.length)) {
      commitReplayTurn(live, live.round || 0, forced);
    } else if (live && forced != null) {
      // Surrendered between turns: append a final step so the win-rate line ends on the real result.
      rep.turns.push({
        round: live.round || 1, playerHp: Math.max(0, live.sides.player.hp), enemyHp: Math.max(0, live.sides.enemy.hp),
        playerMaxHp: rep.playerMaxHp, enemyMaxHp: rep.enemyMaxHp,
        playerBoard: replayBoard(live, 'player'), enemyBoard: replayBoard(live, 'enemy'),
        actions: [], lines: ['认输 · 战斗结束'], winRate: forced, final: true,
      });
      rep.rounds = Math.max(rep.rounds || 0, live.round || 0);
    }
    rep.result = winner === 'player' ? 'win' : 'lose';
    rep.rounds = Math.max(rep.rounds || 0, live?.round || 0, ...rep.turns.map((t) => t.round || 0));
    replaySavedRef.current = true;
    const payload = { ...rep };
    delete payload._saved;
    recordReplay(payload);
  }, [commitReplayTurn, recordReplay]);

  // ---------- setup battle ----------
  useEffect(() => {
    mountedRef.current = true;
    if (!launch) { nav('home'); return; }
    replaySavedRef.current = false;
    assistRunningRef.current = false;
    setMulliganOpen(true); setMulliganSel([]); setPlaceSlot(null); setTactics(null); setCutin(false);
    setAiAssist(false); aiAssistRef.current = false;
    const st = makeBattle(launch);
    liveRef.current = st;
    const snap = structuredClone(st);
    setView(snap);
    setPhase('player'); phaseRef.current = 'player';
    const hp = heroOfSide(launch, 'player'), eh = heroOfSide(launch, 'enemy');
    const rid = `rp${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
    replayIdRef.current = rid; setReplayId(rid);
    const startWinRate = estimateWinRate(st, 'player');
    setWinRate(startWinRate);
    replayRef.current = {
      schema: 2, id: rid, mode: launch.mode, at: Date.now(), rounds: 0, result: null, label: launch.meta?.label || '',
      heroId: launch.heroId, heroName: hp.name, heroGlyph: hp.kanji, enemyName: launch.enemy.leaderName, enemyGlyph: eh.kanji, enemyHeroId: launch.enemy.heroId,
      playerMaxHp: launch.player.maxHp, enemyMaxHp: launch.enemy.maxHp, winRateStart: startWinRate, turns: [], actions: [], lines: [],
    };
    const initialLogs = [
      { id: 1, text: `第 1 回合 · 遭遇「${launch.enemy.leaderName}」`, kind: 'info' },
    ];
    setLogs(initialLogs);
    replayRef.current.lines.push(initialLogs[0].text);
    showBanner('第 1 回合', '开局换牌 · 选择不想保留的手牌', 'player', 1400);
    if (stageRef.current) {
      stageRef.current.syncUnits(st, { silent: true });
    }
    return () => {
      mountedRef.current = false;
      for (const id of timersRef.current) clearTimeout(id);
      timersRef.current.clear();
      if (bannerTimer.current) clearTimeout(bannerTimer.current);
      if (hintTimer.current) clearTimeout(hintTimer.current);
      if (revealTimer.current) clearTimeout(revealTimer.current);
    };
  }, []);

  const handleSlots = useCallback((s) => {
    slotsRef.current = s;
    setSlots(s);
  }, []);
  const handleStage = useCallback((stage) => {
    stageRef.current = stage;
    if (stage && liveRef.current) {
      stage.syncUnits(liveRef.current, { silent: true });
    }
  }, []);

  // ---------- helpers: anchors, floats, logs ----------
  const anchorForTarget = useCallback((t) => {
    const stage = stageRef.current;
    if (t?.leader) return stage?.leaderAnchorPct?.(t.side) || { x: 50, y: t.side === 'enemy' ? 26 : 74 };
    const p = stage?.unitAnchorPct?.(t);
    if (p) return p;
    return slotsRef.current?.[t?.side]?.[t?.slot] || { x: 50, y: 50 };
  }, []);
  const spawnFloat = useCallback((pct, text, kind = 'dmg') => {
    if (!pct || !text) return;
    const id = ++floatId.current;
    const x = pct.x + (Math.random() - 0.5) * 3.2;
    const y = pct.y + (Math.random() - 0.5) * 2.6;
    setFloats((prev) => [...prev.slice(-18), { id, x, y, text, kind }]);
    later(() => { if (mountedRef.current) setFloats((prev) => prev.filter((f) => f.id !== id)); }, 1050);
  }, [later]);

  const sideName = useCallback((s) => (s === 'player' ? '你' : launch?.enemy?.leaderName || '对手'), [launch]);
  const describeEvent = useCallback((ev) => {
    switch (ev.type) {
      case 'play': return `${ev.side === 'player' ? '你' : '对手'}打出「${ev.name}」`;
      case 'summon': if (ev.reason === 'token' || ev.reason === 'revive' || ev.reason === 'deathrattle') return `${sideName(ev.side)}召唤了「${ev.unit.name}」`; return null;
      case 'damage': {
        const toWhom = ev.target.leader ? (ev.target.side === 'player' ? '你的主将' : '敌方主将') : (ev.side === 'player' ? '对手的单位' : '你的单位');
        if (ev.target.leader) {
          if (ev.reason === 'fatigue') return `牌库耗尽，${sideName(ev.target.side)}受到 ${ev.amt} 点疲劳伤害`;
          if (ev.reason === 'burn' || ev.reason === 'poison') return `${toWhom}受到 ${ev.amt} 点${ev.reason === 'burn' ? '灼烧' : '中毒'}伤害`;
          return `${toWhom}受到 ${ev.amt} 点伤害`;
        }
        if (ev.reason === 'attack' || ev.reason === 'retaliation' || ev.reason === 'thorns' || ev.reason === 'pierce') return null;
        if (ev.reason === 'burn' || ev.reason === 'poison') return `${toWhom}受到 ${ev.amt} 点${ev.reason === 'burn' ? '灼烧' : '中毒'}伤害`;
        return `${toWhom}受到 ${ev.amt} 点伤害`;
      }
case 'death': return `「${ev.name}」倒下了`;
case 'synergy': return `流派联动：「${ev.name}」获得 +1/+1`;
case 'hold': return `${sideName(ev.side)}的「${ev.name}」固守不出击`;
case 'command': return ev.kind === 'focus' ? `${sideName(ev.side)}下令：${ev.name} 集火「${ev.target?.name || '目标'}」` : ev.kind === 'hold' ? `${sideName(ev.side)}下令：${ev.name} 固守` : `${sideName(ev.side)}下令：${ev.name} 强攻`;
case 'move': return `${sideName(ev.side)}将「${ev.name}」${ev.swapped ? `与「${ev.otherName}」换位到${ev.toLabel || ROW_LABEL[ev.toRow] || '新位置'}` : `换到${ev.toLabel || ROW_LABEL[ev.toRow] || '新位置'}`}`;
      case 'heal': if (ev.target.leader) return `${ev.target.side === 'player' ? '你的' : '敌方'}主将恢复 ${ev.amt} 点生命`; return null;
      case 'roundStart': return null;
      case 'fatigue': return null;
      case 'destroyed': return null;
      case 'ward': return '不屈触发，抵挡了致命伤害';
      case 'gameOver': return null;
      default: return null;
    }
  }, [sideName]);

  const sfxForEvent = useCallback((ev, combat = false) => {
    if (!ev) return;
    switch (ev.type) {
      case 'play': sfx('play'); break;
      case 'summon': if (ev.side === 'player' || ev.side === 'enemy') sfx('summon'); break;
      case 'damage':
        if (ev.reason === 'attack' || ev.reason === 'retaliation') { if (ev.target.leader) sfx(ev.amt >= 6 ? 'heavy' : 'hit'); else if (ev.amt >= 6) sfx('heavy'); else if (!combat) sfx('hit'); }
        else if (ev.reason === 'thunder') sfx('thunder');
        else if (ev.reason === 'burn' || ev.reason === 'thorns') sfx('fire');
        else if (ev.reason === 'poison') sfx('poison');
        else if (ev.reason === 'fatigue') sfx('hit');
        else sfx(ev.amt >= 6 ? 'heavy' : 'hit');
        break;
      case 'heal': sfx('heal'); break;
      case 'shield': sfx('shield'); break;
      case 'death': sfx('death'); break;
      case 'draw': if (ev.side === 'player') sfx('draw'); break;
      case 'status': if (ev.status === 'frost') sfx('ice'); else if (ev.status === 'burn') sfx('fire'); else if (ev.status === 'poison') sfx('poison'); break;
      case 'energy': if (ev.side === 'player') sfx('coin'); break;
      case 'addHand': if (ev.side === 'player') sfx('draw'); break;
      case 'discard': sfx('error'); break;
      default: break;
    }
  }, []);

  const accumulateEvent = useCallback((ev) => {
    const S = statsRef.current;
    if (ev.type === 'play' && ev.side === 'player') {
      S.cardsPlayed += 1;
      if (ev.cardType === 'spell') S.spellsPlayed += 1;
      else if (ev.cardType === 'gear') S.gearsPlayed += 1;
      else if (ev.cardType === 'curse') S.cursesPlayed += 1;
    }
    if (ev.type === 'summon' && ev.side === 'player' && (ev.reason === 'play' || ev.reason === 'token' || ev.reason === 'revive' || ev.reason === 'deathrattle')) S.unitsSummoned += 1;
    if (ev.type === 'damage' && ev.target?.side === 'enemy') { S.damageDealt += ev.amt || 0; S.maxHit = Math.max(S.maxHit, ev.amt || 0); }
    if (ev.type === 'heal' && ev.target?.side === 'player') S.healingDone += ev.amt || 0;
  }, []);

  const showEnemyReveal = useCallback((ev) => {
    if (revealTimer.current) clearTimeout(revealTimer.current);
    setEnemyReveal({ cardId: ev.cardId, upgraded: ev.upgraded, name: ev.name });
    revealTimer.current = setTimeout(() => { if (mountedRef.current) setEnemyReveal(null); }, 1200);
  }, []);

  // process events produced by card plays (player or AI) — stage FX, sounds, floats, logs, stats
  const processEvents = useCallback((events, opts = {}) => {
    if (!events || !events.length) return;
    const stage = stageRef.current;
    for (const ev of events) {
      accumulateEvent(ev);
      if (stage && ev.type !== 'attack') stage.playEventFx(ev);
      sfxForEvent(ev, false);
      if (ev.type === 'damage' && ev.amt > 0) {
        const anc = anchorForTarget(ev.target);
        spawnFloat(anc, `${ev.amt}`, ev.blocked > 0 ? 'dmg-block' : 'dmg');
        if (ev.blocked > 0) spawnFloat({ x: anc.x + 3, y: anc.y - 4 }, `格挡 ${ev.blocked}`, 'block');
      } else if (ev.type === 'heal' && ev.amt > 0) {
        spawnFloat(anchorForTarget(ev.target), `+${ev.amt}`, 'heal');
      } else if (ev.type === 'shield' && ev.amt > 0) {
        spawnFloat(anchorForTarget(ev.target), `护盾 +${ev.amt}`, 'shield');
      } else if (ev.type === 'fatigue') {
        spawnFloat(anchorForTarget({ side: ev.side, leader: true }), `疲劳 ${ev.amt}`, 'dmg');
      }
      const line = describeEvent(ev); if (line) pushLog(line, ev.side === 'enemy' ? 'enemy' : ev.side === 'player' ? 'player' : 'info');
      if (ev.type === 'play' && ev.side === 'enemy') showEnemyReveal(ev);
    }
  }, [accumulateEvent, anchorForTarget, describeEvent, pushLog, sfxForEvent, showEnemyReveal, spawnFloat]);

  const syncFromLive = useCallback((opts = {}) => {
    const live = liveRef.current; if (!live) return;
    setView(structuredClone(live));
    if (stageRef.current) stageRef.current.syncUnits(live, opts);
  }, []);

  // selection sync
  useEffect(() => {
    if (!view) return;
    const hand = view.sides.player.hand;
    let idx = selectedUid ? hand.findIndex((c) => c.uid === selectedUid) : -1;
    if (idx < 0) {
      if (selectedUid) { selectedRef.current = null; setSelectedUid(null); }
      setSelectedIdx(-1); setTargeting(false); setPlaceSlot(null);
      stageRef.current?.setHighlights(null, 'none');
      return;
    }
    setSelectedIdx(idx);
    const live = liveRef.current;
    if (!live) return;
    const inst = hand[idx];
    const card = getCard(inst.cardId);
    const v = getVariant(card, inst.upgraded);
    const needsTarget = !!v.target && v.target !== 'none';
    if (v.type === 'unit' && placeSlot == null) {
      setTargeting(false);
      const ps = placementSlots(live, 'player');
      stageRef.current?.setHighlights(ps.length ? ps : null, 'targeting');
      return;
    }
    if (needsTarget) {
      const targets = legalTargets(live, 'player', idx);
      setTargeting(true);
      stageRef.current?.setHighlights(targets, 'targeting');
    } else {
      setTargeting(false);
      stageRef.current?.setHighlights(null, 'none');
    }
  }, [selectedUid, placeSlot, view]);

  const selectCard = useCallback((uid) => { if (selectedRef.current !== uid) setPlaceSlot(null); setTactics(null); selectedRef.current = uid; setSelectedUid(uid); }, []);

  const isCardPlayable = useCallback((st, idx) => {
    const inst = st.sides.player.hand[idx]; if (!inst) return false;
    const card = getCard(inst.cardId); const v = getVariant(card, inst.upgraded);
    if (v.unplayable) return false;
    const info = getPlayCost(st, 'player', idx);
    if (info.cost > st.sides.player.energy) return false;
    if (v.type === 'unit' && st.sides.player.board.every((u) => u !== null)) return false;
    if (v.target && v.target !== 'none' && legalTargets(st, 'player', idx).length === 0) return false;
    return true;
  }, []);

  const syncSpeed = (v) => { setSpeed(v); updateSettings({ speed: v }); };

  // ---------- ending ----------
  const finishBattle = useCallback(async () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    phaseRef.current = 'ended'; setPhase('ended'); busyRef.current = true;
    const live = liveRef.current; const winner = live?.winner || 'enemy';
    selectCard(null); stageRef.current?.setHighlights(null, 'none');
    sfx(winner === 'player' ? 'victory' : 'defeat');
    refreshWinRate();
    try { finishReplay(winner); } catch (e) { console.warn('replay save failed', e); }
    await wait(550);
    if (!mountedRef.current) return;
    const out = applyBattleResult({ mode: launch.mode, winner, playerHp: live.sides.player.hp, stats: { ...statsRef.current } });
    setOutcome(out || { mode: launch.mode, win: winner === 'player', jadeGained: 0 });
    setHoverInfo(null);
  }, [applyBattleResult, finishReplay, launch, refreshWinRate, selectCard, wait]);

  // ---------- player actions ----------
  const doPlay = useCallback((idx, target, slot = null) => {
    if (!liveRef.current || busyRef.current || phaseRef.current !== 'player' || finishedRef.current || mulliganOpen || aiAssistRef.current) return;
    if (idx < 0) return;
    const live = liveRef.current;
    const handInst = live.sides.player.hand[idx];
    const preCard = handInst ? CARD_MAP[handInst.cardId] : null;
    const targetText = targetTextForState(live, target);
    const placeText = slot != null ? `（${slotLabel(slot)}）` : '';
    const events = [];
    const res = playCard(liveRef.current, 'player', idx, target || null, events, slot);
    if (!res.ok) {
      sfx('error'); showHint(res.error || '无法打出'); processEvents(events, {}); syncFromLive({ silent: true });
      return;
    }
    if (preCard) recordReplayAction('player', { name: preCard.name, upgraded: !!handInst.upgraded, cardId: preCard.id, target: targetText + placeText });
    if (preCard) {
      const seq = ++castFxSeq.current;
      setCastFx({ key: seq, cardId: preCard.id, upgraded: !!handInst.upgraded, name: preCard.name });
      later(() => { if (castFxSeq.current === seq) setCastFx(null); }, 820);
    }
    selectCard(null); setHoverInfo(null);
    processEvents(events, {});
    syncFromLive({ silent: false });
    if (liveRef.current.winner) {
      busyRef.current = true; phaseRef.current = 'ended'; setPhase('ended');
      later(() => { if (mountedRef.current) finishBattle(); }, 450);
    }
  }, [finishBattle, later, mulliganOpen, processEvents, recordReplayAction, selectCard, showHint, syncFromLive]);

  const blocked = () => !liveRef.current || busyRef.current || phaseRef.current !== 'player' || finishedRef.current || mulliganOpen || aiAssistRef.current;

  const tryAutoPlace = useCallback((idx) => {
    if (blocked()) return;
    const live = liveRef.current;
    const inst = live.sides.player.hand[idx]; if (!inst) return;
    const info = getPlayCost(live, 'player', idx); const v = info.variant;
    if (info.cost > live.sides.player.energy) { sfx('error'); showHint('能量不足'); return; }
    const slot = autoPlaceSlot(live, 'player', v);
    if (slot < 0) { sfx('error'); showHint('战场已满'); return; }
    if (v.target && v.target !== 'none') {
      if (legalTargets(live, 'player', idx).length === 0) { sfx('error'); showHint('没有合法目标'); return; }
      selectedRef.current = inst.uid; setSelectedUid(inst.uid); setPlaceSlot(slot); sfx('select');
      showHint(`已自动放到${slotLabel(slot)}，请点击金色光环目标`);
      return;
    }
    doPlay(idx, null, slot);
  }, [doPlay, showHint]);

  const attemptPlace = useCallback((slot) => {
    if (blocked()) return;
    const live = liveRef.current;
    const uid = selectedRef.current; if (!uid) return;
    const idx = live.sides.player.hand.findIndex((c) => c.uid === uid);
    if (idx < 0) return;
    const inst = live.sides.player.hand[idx];
    const card = getCard(inst.cardId); const v = getVariant(card, inst.upgraded);
    if (v.type !== 'unit') return;
    if (live.sides.player.board[slot]) { sfx('error'); showHint('该位置已有单位'); return; }
    const info = getPlayCost(live, 'player', idx);
    if (info.cost > live.sides.player.energy) { sfx('error'); showHint('能量不足'); return; }
    if (v.target && v.target !== 'none') {
      if (legalTargets(live, 'player', idx).length === 0) { sfx('error'); showHint('没有合法目标'); return; }
      setPlaceSlot(slot); sfx('select'); showHint('位置已选，请点击金色光环目标');
      return;
    }
    doPlay(idx, null, slot);
  }, [doPlay, showHint]);

  const cardClick = useCallback((idx) => {
    if (blocked()) return;
    const live = liveRef.current;
    const inst = live.sides.player.hand[idx]; if (!inst) return;
    const info = getPlayCost(live, 'player', idx);
    const card = info.card, v = info.variant;
    if (v.unplayable) { sfx('error'); showHint('这张牌无法打出'); return; }
    if (info.cost > live.sides.player.energy) { sfx('error'); showHint('能量不足'); return; }
    const needsTarget = v.target && v.target !== 'none';
    if (v.type === 'unit') {
      if (live.sides.player.board.every((u) => u !== null)) { sfx('error'); showHint('战场已满'); return; }
      if (needsTarget && legalTargets(live, 'player', idx).length === 0) { sfx('error'); showHint('没有合法目标'); return; }
      if (selectedRef.current === inst.uid) { tryAutoPlace(idx); return; }
      selectCard(inst.uid); setPlaceSlot(null); sfx('select');
      showHint('选择站位：前排先接战，中排次之，后排受保护；远程单位优先放后排');
      return;
    }
    if (!needsTarget) { doPlay(idx, null); return; }
    if (selectedRef.current === inst.uid) { selectCard(null); setPlaceSlot(null); sfx('click'); return; }
    if (legalTargets(live, 'player', idx).length === 0) { sfx('error'); showHint('没有合法目标'); return; }
    selectCard(inst.uid); setPlaceSlot(null); sfx('select');
  }, [doPlay, selectCard, showHint, tryAutoPlace]);

  const attemptTarget = useCallback((side, slot) => {
    if (blocked()) return;
    const live = liveRef.current;
    const uid = selectedRef.current;
    if (!uid) return;
    const idx = live.sides.player.hand.findIndex((c) => c.uid === uid);
    if (idx < 0) return;
    const inst = live.sides.player.hand[idx];
    const card = getCard(inst.cardId); const v = getVariant(card, inst.upgraded);
    if (!v.target || v.target === 'none') return;
    if (v.type === 'unit' && placeSlotRef.current == null) { sfx('error'); showHint('先为这个单位选择站位'); return; }
    const legal = legalTargets(live, 'player', idx).some((t) => t.side === side && t.slot === slot);
    if (!legal) { sfx('error'); showHint('不能以该单位为目标'); return; }
    doPlay(idx, { side, slot }, v.type === 'unit' ? placeSlotRef.current : null);
  }, [doPlay, showHint]);

  const attemptDropPlay = useCallback((idx) => {
    if (blocked()) return;
    const live = liveRef.current;
    const inst = live.sides.player.hand[idx]; if (!inst) return;
    const card = getCard(inst.cardId); const v = getVariant(card, inst.upgraded);
    if (v.type === 'unit') { tryAutoPlace(idx); return; }
    if (v.target && v.target !== 'none') { selectCard(inst.uid); setPlaceSlot(null); showHint('请把牌拖到金色光环目标上'); }
    else cardClick(idx);
  }, [cardClick, selectCard, showHint, tryAutoPlace]);

  actionsRef.current = { cardClick, attemptTarget, attemptDropPlay, attemptPlace, tryAutoPlace };
  actionsRef.current.selectCard = selectCard;

  // pointer drag for hand cards
  useEffect(() => {
    const onMove = (e) => {
      const d = dragRef.current; if (!d) return;
      const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) > 9) {
        d.moved = true;
        actionsRef.current.selectCard?.(d.uid);
      }
      if (d.moved) {
        setDragGhost({ x: e.clientX, y: e.clientY, startX: d.startX, startY: d.startY, idx: d.idx, uid: d.uid });
      }
    };
    const onUp = (e) => {
      const d = dragRef.current; if (!d) return;
      dragRef.current = null;
      setDragGhost(null);
      if (!d.moved) {
        actionsRef.current.cardClick?.(d.idx);
        return;
      }
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const placeEl = el?.closest?.('[data-place-slot]');
      if (placeEl) { const slot = parseInt(placeEl.getAttribute('data-place-slot'), 10); actionsRef.current.attemptPlace?.(slot); return; }
      const unitEl = el?.closest?.('[data-unit]');
      if (unitEl) {
        const side = unitEl.getAttribute('data-side'); const slot = parseInt(unitEl.getAttribute('data-slot'), 10);
        actionsRef.current.attemptTarget?.(side, slot);
        return;
      }
      if (el?.closest?.('[data-drop="play"]')) { actionsRef.current.attemptDropPlay?.(d.idx); return; }
      // dropped nowhere useful
      actionsRef.current.selectCard?.(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp); };
  }, []);

  const onCardPointerDown = useCallback((e, idx, uid) => {
    if (e.button !== 0) return;
    if (!liveRef.current || busyRef.current || phaseRef.current !== 'player' || finishedRef.current || mulliganRef.current || aiAssistRef.current) return;
    e.preventDefault();
    dragRef.current = { idx, uid, startX: e.clientX, startY: e.clientY, moved: false };
  }, []);

  // keyboard
  useEffect(() => {
    const onKey = (e) => {
      if (confirmSurrender || showDeck || outcome || mulliganOpen) return;
      if (e.key === 'Escape') { actionsRef.current.selectCard?.(null); }
      else if (e.code === 'Space') { e.preventDefault(); actionsRef.current.endTurn?.(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmSurrender, showDeck, outcome, mulliganOpen]);

  // Tactical orders are only available during the human player's planning phase.
  useEffect(() => {
    if (phase !== 'player' || aiAssist || mulliganOpen) {
      setTactics(null);
      setBatchMode(false); setBatchSelected([]); setBatchFocus(false);
      unitDragRef.current = null; setUnitDrag(null);
    }
  }, [phase, aiAssist, mulliganOpen]);

  // ---------- combat replay ----------
  const applyCombatEventToVisual = useCallback((vis, ev) => {
    const applyTarget = (t, fn) => {
      if (!t) return;
      if (t.leader) { fn(null, vis.sides[t.side]); return; }
      const u = vis.sides[t.side]?.board?.[t.slot]; if (u) fn(u, vis.sides[t.side]);
    };
    switch (ev.type) {
      case 'damage': applyTarget(ev.target, (u, side) => { if (u) { u.hp = ev.hpAfter; if (ev.shieldAfter != null) u.shield = ev.shieldAfter; } else { side.hp = ev.hpAfter; if (ev.shieldAfter != null) side.shield = ev.shieldAfter; } }); break;
      case 'heal': applyTarget(ev.target, (u, side) => { if (u) u.hp = ev.hpAfter; else side.hp = ev.hpAfter; }); break;
      case 'buff': applyTarget(ev.target, (u) => { if (u) { u.atk = ev.atkAfter; u.hp = ev.hpAfter; u.maxHp = ev.maxHpAfter ?? u.maxHp; } }); break;
      case 'shield': applyTarget(ev.target, (u, side) => { if (u) u.shield = ev.shieldAfter; else side.shield = ev.shieldAfter; }); break;
      case 'status': applyTarget(ev.target, (u, side) => { if (u) u.status[ev.status] = (u.status[ev.status] || 0) + (ev.status === 'frost' ? 1 : (ev.amt || 1)); else side.status[ev.status] = (side.status[ev.status] || 0) + (ev.amt || 1); }); break;
      case 'keyword': applyTarget(ev.target, (u) => { if (u) { if (KEYWORDS[ev.keyword]?.valued) u.kw[ev.keyword] = (typeof u.kw[ev.keyword] === 'number' ? u.kw[ev.keyword] : 0) + (ev.value || 1); else u.kw[ev.keyword] = true; } }); break;
      case 'ward': applyTarget(ev.target, (u) => { if (u) u.kw.ward = false; }); break;
      case 'death': { const side = vis.sides[ev.side]; if (side.board[ev.slot] && side.board[ev.slot].uid === ev.uid) side.board[ev.slot] = null; break; }
      case 'summon': { const side = vis.sides[ev.side]; if (side.board[ev.slot] === null && ev.unit) side.board[ev.slot] = JSON.parse(JSON.stringify(ev.unit)); break; }
      default: break;
    }
  }, []);

  const replayCombat = useCallback(async (vis, events) => {
    const stage = stageRef.current;
    const waitUntil = async (ms) => { await wait(ms); };
    for (let i = 0; i < events.length; i++) {
      if (!mountedRef.current) return;
      const ev = events[i];
      if (ev.type === 'gameOver' || ev.type === 'roundStart' || ev.type === 'draw' || ev.type === 'combatEnd') continue;
      if (ev.type === 'attack') {
        sfx('slash');
        let animMs = 560;
        if (stage) animMs = stage.triggerAttack(ev) || 560;
        const card = CARD_MAP[ev.attackerName] ? null : null;
        pushLog(ev.leader ? `${sideName(ev.side)}的「${ev.attackerName}」攻向主将` : `${sideName(ev.side)}的「${ev.attackerName}」发起攻击`, ev.side === 'player' ? 'player' : 'enemy');
        await wait(Math.min(430, animMs * 0.44));
        continue;
      }
      // ordinary events
      accumulateEvent(ev);
      applyCombatEventToVisual(vis, ev);
      if (ev.type === 'damage') {
        if (stage) stage.playEventFx(ev);
        const anc = anchorForTarget(ev.target);
        if (ev.amt > 0) {
          spawnFloat(anc, `${ev.amt}`, ev.blocked > 0 ? 'dmg-block' : 'dmg');
          if (ev.blocked > 0) spawnFloat({ x: anc.x + 3, y: anc.y - 4 }, `格挡 ${ev.blocked}`, 'block');
        }
        sfxForEvent(ev, true);
        setView(structuredClone(vis));
        if (ev.amt >= 6) await wait(140); else await wait(85);
        const line = describeEvent(ev); if (line) pushLog(line, ev.target?.side === 'player' ? 'enemy' : 'player');
      } else if (ev.type === 'death') {
        if (stage) stage.syncUnits(vis, { silent: true });
        setView(structuredClone(vis));
        sfx('death');
        pushLog(describeEvent(ev), ev.side === 'player' ? 'enemy' : 'player');
        await wait(130);
      } else if (ev.type === 'summon') {
        if (stage) { stage.playEventFx(ev); stage.syncUnits(vis, { silent: false }); }
        setView(structuredClone(vis));
        sfx('summon');
        const line = describeEvent(ev); if (line) pushLog(line, ev.side === 'player' ? 'player' : 'enemy');
        await wait(210);
      } else {
        if (stage) stage.playEventFx(ev);
        const line = describeEvent(ev); if (line) pushLog(line, ev.side === 'player' ? 'player' : ev.side === 'enemy' ? 'enemy' : 'info');
        if (ev.type === 'heal') { if (ev.amt > 0) spawnFloat(anchorForTarget(ev.target), `+${ev.amt}`, 'heal'); sfx('heal'); }
        else if (ev.type === 'shield') { if (ev.amt > 0) spawnFloat(anchorForTarget(ev.target), `护盾 +${ev.amt}`, 'shield'); sfx('shield'); }
        else if (ev.type === 'buff') { if (stage) stage.playEventFx(ev); }
        else if (ev.type === 'status') { sfxForEvent(ev, true); }
        else if (ev.type === 'fatigue') { spawnFloat(anchorForTarget({ side: ev.side, leader: true }), `疲劳 ${ev.amt}`, 'dmg'); }
        // any event that changes visible state? keywords/status/shield/buff/heal
        if (['heal', 'shield', 'buff', 'status', 'keyword', 'ward'].includes(ev.type)) {
          setView(structuredClone(vis));
          if (ev.type === 'ward') spawnFloat(anchorForTarget(ev.target), '不屈', 'ward');
          await wait(55);
        }
      }
    }
    if (!mountedRef.current) return;
    if (stage) stage.syncUnits(vis, { silent: true });
  }, [accumulateEvent, anchorForTarget, applyCombatEventToVisual, describeEvent, pushLog, sfxForEvent, sideName, spawnFloat, wait]);

  // ---------- end turn / AI ----------
  const runTurnFlow = useCallback(async () => {
    if (!liveRef.current || finishedRef.current) return;
    busyRef.current = true; phaseRef.current = 'busy'; setPhase('busy');
    selectCard(null); setHoverInfo(null); stageRef.current?.setHighlights(null, 'none');
    const aiLevel = launch?.enemy?.botLevel || launch?.meta?.aiLevel || 2;
    const enemyName = launch?.enemy?.leaderName || '对手';
    showBanner('对手的回合', `${enemyName} · AI ${LEVEL_NAMES[Math.max(0, Math.min(4, aiLevel - 1))]} 正在推演…`, 'enemy', 0);
    await wait(360);
    if (!mountedRef.current) return;
    let plan = [];
    try {
      if (typeof requestIdleCallback === 'function') {
        await new Promise((res) => requestIdleCallback(() => res(null), { timeout: 80 }));
      } else { await wait(20); }
      // Enemy AI plans tactical orders (hold / charge / focus / move) with the retrained KamiNet policy.
      plan = planAITurn(liveRef.current, 'enemy', aiLevel, { tactics: true });
    } catch (err) { console.warn('AI plan failed', err); plan = []; }
    if (!mountedRef.current) return;
    let played = 0;
    for (const action of plan) {
      if (liveRef.current.winner) break;
      const before = liveRef.current;
      const info = actionReplayInfo(before, 'enemy', action);
      const evs = [];
      const res = applyAction(before, 'enemy', action, evs);
      if (!res.ok) break;
      played += 1;
      if (info) recordReplayAction('enemy', info);
      processEvents(evs, {});
      syncFromLive({ silent: false });
      await wait(470);
      if (!mountedRef.current) return;
    }
    if (played === 0) {
      pushLog(`${enemyName}按兵不动。`, 'enemy');
      await wait(220);
    }
    if (!mountedRef.current) return;
    if (!liveRef.current.winner) {
      // combat
      setBanner(null);
      const roundNo = liveRef.current.round;
      const vis = structuredClone(liveRef.current);
      const evs = [];
      runCombat(liveRef.current, evs);
      setView(structuredClone(vis));
      stageRef.current?.syncUnits(vis, { silent: true });
      showBanner('开战！', '近战逐排推进（前→中→后），远程优先打后排 · 先手与站位决定胜负', 'combat', 0);
      await wait(240);
      if (!mountedRef.current) return;
      await replayCombat(vis, evs);
      if (!mountedRef.current) return;
      if (bannerTimer.current) clearTimeout(bannerTimer.current);
      setBanner(null);
      commitReplayTurn(vis, roundNo);
      syncFromLive({ silent: true });
      refreshWinRate();
    } else {
      commitReplayTurn(liveRef.current, liveRef.current.round);
      refreshWinRate();
    }
    if (!mountedRef.current) return;
    if (liveRef.current.winner) {
      busyRef.current = true; phaseRef.current = 'ended'; setPhase('ended');
      await finishBattle();
    } else {
      busyRef.current = false; phaseRef.current = 'player'; setPhase('player');
      showBanner(`第 ${liveRef.current.round} 回合`, '你的回合 · 能量已恢复并抽 1 张牌', 'player', 1100);
      sfx('draw');
    }
  }, [actionReplayInfo, commitReplayTurn, finishBattle, launch, processEvents, pushLog, recordReplayAction, refreshWinRate, replayCombat, selectCard, showBanner, syncFromLive, wait]);

  const endTurn = useCallback(async () => {
    if (!liveRef.current || busyRef.current || phaseRef.current !== 'player' || finishedRef.current || mulliganOpen || aiAssistRef.current) return;
    if (liveRef.current.winner) return;
    sfx('click');
    await runTurnFlow();
  }, [mulliganOpen, runTurnFlow]);

  // "AI 代打": let the trained KamiNet (神域) play the player's side. It runs a whole turn, resolves opponent + combat,
  // then starts the next turn automatically until toggled off or the battle ends.
  const playerAssistTurn = useCallback(async () => {
    if (assistRunningRef.current || !aiAssistRef.current || mulliganRef.current) return;
    assistRunningRef.current = true;
    try {
      while (aiAssistRef.current && mountedRef.current && !finishedRef.current && phaseRef.current === 'player' && liveRef.current && !liveRef.current.winner) {
        if (mulliganRef.current) break;
        busyRef.current = true; phaseRef.current = 'busy'; setPhase('busy');
        selectCard(null); setHoverInfo(null); stageRef.current?.setHighlights(null, 'none');
        showBanner('AI 代打中', 'KamiNet · 神域 正在为你规划本回合', 'player', 0);
        await wait(220);
        if (!mountedRef.current) return;
        let plan = [];
        try {
          if (typeof requestIdleCallback === 'function') {
            await new Promise((res) => requestIdleCallback(() => res(null), { timeout: 80 }));
          } else { await wait(20); }
          // AI 代打 uses the same tactical planner as the enemy AI (orders + moves + cards).
          plan = planAITurn(liveRef.current, 'player', 5, { tactics: true });
        } catch (err) { console.warn('AI assist plan failed', err); plan = []; }
        if (!mountedRef.current) return;
        for (const action of plan) {
          if (!mountedRef.current) return;
          if (liveRef.current.winner) break;
          if (action.kind === 'end') break;
          const before = liveRef.current;
          // Highlight this step (source card / target / end-turn) with its KamiNet policy probability
          // and alternatives before applying it, so the viewer can read the decision.
          if (aiAssistRef.current) {
            try {
              const highlight = buildAiHighlight(before, 'player', action);
              await showAiHighlight(highlight, aiHighlightDwellMs());
            } catch (err) { console.warn('AI assist highlight failed', err); clearAiHighlight(); }
            if (!mountedRef.current) return;
            if (!liveRef.current || liveRef.current !== before || liveRef.current.winner) break;
          }
          const info = actionReplayInfo(before, 'player', action);
          const evs = [];
          const res = applyAction(before, 'player', action, evs);
          if (!res.ok) break;
          if (info) recordReplayAction('player', { ...info, ai: true });
          processEvents(evs, {});
          syncFromLive({ silent: false });
          await wait(430);
          if (!mountedRef.current) return;
        }
        if (!mountedRef.current) return;
        // Ending the turn is a decision too: show its policy probability above the end-turn button.
        if (aiAssistRef.current && liveRef.current && !liveRef.current.winner) {
          try {
            const highlight = buildAiHighlight(liveRef.current, 'player', { kind: 'end' });
            await showAiHighlight(highlight, aiHighlightDwellMs());
          } catch (err) { console.warn('AI assist highlight failed', err); clearAiHighlight(); }
          if (!mountedRef.current) return;
        }
        clearAiHighlight();
        if (!mountedRef.current) return;
        if (liveRef.current.winner) {
          phaseRef.current = 'ended'; setPhase('ended'); busyRef.current = true;
          await finishBattle();
          break;
        }
        await runTurnFlow();
        if (!aiAssistRef.current || finishedRef.current || !mountedRef.current) break;
        await wait(240);
      }
    } finally {
      assistRunningRef.current = false;
      clearAiHighlight();
      if (mountedRef.current && phaseRef.current === 'player' && !finishedRef.current) setPhase('player');
    }
  }, [actionReplayInfo, aiHighlightDwellMs, buildAiHighlight, clearAiHighlight, finishBattle, processEvents, recordReplayAction, runTurnFlow, selectCard, showAiHighlight, showBanner, syncFromLive, wait]);

  useEffect(() => {
    if (!aiAssist || mulliganOpen || phase !== 'player' || finishedRef.current) return;
    if (assistRunningRef.current) return;
    const id = setTimeout(() => {
      if (aiAssistRef.current && !assistRunningRef.current && !finishedRef.current) playerAssistTurn();
    }, 140);
    return () => clearTimeout(id);
  }, [aiAssist, mulliganOpen, phase, view?.round, playerAssistTurn]);

  actionsRef.current.endTurn = endTurn;

  const toggleAiAssist = () => {
    if (!aiAssist) {
      sfx('click');
      aiAssistRef.current = true; setAiAssist(true);
      if (phaseRef.current === 'player' && !mulliganRef.current && liveRef.current && !finishedRef.current) {
        setTimeout(() => playerAssistTurn(), 80);
      }
    } else {
      sfx('click');
      aiAssistRef.current = false; setAiAssist(false);
      showHint('已关闭 AI 代打：本回合结束后由你接管');
    }
  };
  const toggleWinRate = () => {
    const next = !showWinRate;
    setShowWinRate(next);
    updateSettings({ winrateHud: next });
    sfx('click');
  };

  const surrender = () => {
    setConfirmSurrender(false);
    if (busyRef.current || finishedRef.current) return;
    aiAssistRef.current = false; setAiAssist(false);
    finishedRef.current = true; busyRef.current = true; phaseRef.current = 'ended'; setPhase('ended');
    selectCard(null); stageRef.current?.setHighlights(null, 'none');
    sfx('defeat');
    setWinRate(0);
    try { finishReplay('enemy'); } catch (e) { console.warn('replay save failed', e); }
    const out = applyBattleResult({ mode: launch.mode, winner: 'enemy', playerHp: 0, stats: { ...statsRef.current } });
    setOutcome(out || { mode: launch.mode, win: false, jadeGained: 0, surrendered: true });
  };

  const toggleMulliganCard = (i) => {
    setMulliganSel((prev) => {
      if (prev.includes(i)) return prev.filter((x) => x !== i);
      if (prev.length >= 4) { showHint('最多换掉 4 张'); return prev; }
      sfx('select');
      return [...prev, i].sort((a, b) => a - b);
    });
  };
  const afterMulligan = () => {
    // The opening hand is now final: refresh the HUD and use this as the replay's starting win rate.
    const wr = refreshWinRate();
    if (replayRef.current) replayRef.current.winRateStart = wr;
    setMulliganOpen(false); setMulliganSel([]); setPlaceSlot(null);
    showBanner('第 1 回合', '你的回合 · 能量 1 起步，每回合 +1', 'player', 1400);
    setCutin(true);
    later(() => { if (mountedRef.current) setCutin(false); }, 1800);
    sfx('draw');
  };
  const confirmMulligan = () => {
    const live = liveRef.current; if (!live) return;
    const sel = [...mulliganSel];
    const res = mulligan(live, 'player', sel, []);
    if (res.ok && sel.length) pushLog(`开局换牌：换掉 ${sel.length} 张并重新抽牌`, 'player');
    syncFromLive({ silent: true });
    afterMulligan();
  };
  const skipMulligan = () => {
    const live = liveRef.current;
    if (live) mulligan(live, 'player', [], []);
    afterMulligan();
  };

  // ---------- tactical orders (KAMIDAI v2 auto-battler commands) ----------
  const applyTacticOrder = (slot, order, detail, label) => {
    const live = liveRef.current;
    if (!live || blocked()) return;
    const unit = live.sides.player.board[slot]; if (!unit) return;
    const events = [];
    const res = setUnitOrder(live, 'player', slot, order, events);
    if (!res.ok) { sfx('error'); showHint(res.error || '无法下达指令'); return; }
    recordReplayAction('player', { name: label, upgraded: false, cardId: null, target: detail });
    pushLog(`${unit.name}：${detail}`, 'player');
    setTactics(null);
    syncFromLive({ silent: false });
    sfx(order.kind === 'hold' ? 'shield' : 'select');
  };
  const selectTacticCommand = (kind) => {
    if (!tactics) return;
    const live = liveRef.current; if (!live || blocked()) return;
    const unit = live.sides.player.board[tactics.slot]; if (!unit) { setTactics(null); return; }
    if (kind === 'focus') {
      setTactics({ slot: tactics.slot, mode: 'focus' });
      showHint('集火：点击一个金色光环敌方单位');
      sfx('click');
      return;
    }
    if (kind === 'move') {
      setTactics({ slot: tactics.slot, mode: 'move' });
      showHint('换位：点击任意高亮位置（空位移动 / 有友军则交换）');
      sfx('click');
      return;
    }
    if (kind === 'hold') {
      applyTacticOrder(tactics.slot, { kind: 'hold' }, '固守（获得 2 护盾，本回合不主动攻击）', '指令·固守');
      return;
    }
    if (kind === 'charge') {
      applyTacticOrder(tactics.slot, { kind: 'charge' }, '强攻（本回合攻击 +2）', '指令·强攻');
    }
  };
  const moveTacticsUnit = (toSlot) => {
    if (!tactics || tactics.mode !== 'move') return;
    const live = liveRef.current; if (!live || blocked()) return;
    const fromSlot = tactics.slot;
    const unit = live.sides.player.board[fromSlot]; if (!unit) { setTactics(null); return; }
    const other = live.sides.player.board[toSlot];
    const events = [];
    const res = moveUnit(live, 'player', fromSlot, toSlot, events);
    if (!res.ok) { sfx('error'); showHint(res.error || '无法换位'); return; }
    const detail = other ? `换位「${slotLabel(toSlot)}」并与「${other.name}」交换` : `换位到「${slotLabel(toSlot)}」`;
    recordReplayAction('player', { name: '指令·换位', upgraded: false, cardId: null, target: `${unit.name} ${detail}` });
    pushLog(`${unit.name} ${detail}`, 'player');
    setTactics(null);
    syncFromLive({ silent: false });
    sfx('select');
  };
  // ---------- v3.5: drag-to-reposition + multi-unit batch orders ----------
  const performUnitMove = (fromSlot, toSlot, label = '拖拽·换位') => {
    const live = liveRef.current; if (!live || blocked()) return;
    if (fromSlot === toSlot) return;
    const unit = live.sides.player.board[fromSlot]; if (!unit) return;
    const other = live.sides.player.board[toSlot];
    const events = [];
    const res = moveUnit(live, 'player', fromSlot, toSlot, events);
    if (!res.ok) { sfx('error'); showHint(res.error || '无法换位'); return; }
    const detail = other ? `换位到「${slotLabel(toSlot)}」并与「${other.name}」交换` : `移动到「${slotLabel(toSlot)}」`;
    recordReplayAction('player', { name: '指令·' + label, upgraded: false, cardId: null, target: `${unit.name} ${detail}` });
    pushLog(`${unit.name} ${detail}`, 'player');
    const fseq = ++unitFlashSeq.current;
    setUnitFlash([fromSlot, toSlot]);
    later(() => { if (unitFlashSeq.current === fseq) setUnitFlash([]); }, 650);
    setTactics(null); setUnitDrag(null);
    syncFromLive({ silent: false });
    sfx('select');
  };
  const toggleBatchSlot = (slot) => {
    const live = liveRef.current; if (!live || blocked()) return;
    const unit = live.sides.player.board[slot]; if (!unit) return;
    setTactics(null);
    setBatchSelected((prev) => prev.includes(slot) ? prev.filter((s) => s !== slot) : [...prev, slot]);
    sfx('select');
  };
  const applyBatchOrder = (kind) => {
    const live = liveRef.current; if (!live || blocked()) return;
    const targetSlots = batchSelected.filter((slot) => {
      const u = live.sides.player.board[slot];
      return !!u && !live.sides.player.orderUsed?.[u.uid];
    });
    if (!targetSlots.length) { sfx('error'); showHint('请先选择尚未下令的己方单位'); return; }
    const events = [];
    const applied = [];
    for (const slot of targetSlots) {
      const u = live.sides.player.board[slot];
      const res = setUnitOrder(live, 'player', slot, { kind }, events);
      if (res.ok) applied.push(u.name);
    }
    if (!applied.length) {
      sfx('error');
      showHint(kind === 'charge' ? '所选单位中没有可强攻的近战单位' : '所选单位本回合都已下过指令');
      return;
    }
    const label = kind === 'hold' ? '固守' : '强攻';
    recordReplayAction('player', { name: '指令·批量' + label, upgraded: false, cardId: null, target: applied.join('、') });
    pushLog(`批量指令 · ${label}：${applied.join('、')}`, 'player');
    setBatchSelected([]); setBatchFocus(false); setTactics(null);
    syncFromLive({ silent: false });
    sfx(kind === 'hold' ? 'shield' : 'select');
  };
  const beginBatchFocus = () => {
    const live = liveRef.current; if (!live || blocked()) return;
    const ok = batchSelected.some((slot) => {
      const u = live.sides.player.board[slot];
      return !!u && !live.sides.player.orderUsed?.[u.uid];
    });
    if (!ok) { sfx('error'); showHint('请先选择尚未下令的己方单位'); return; }
    setTactics(null); setBatchFocus(true);
    showHint('批量集火：点击一个敌方单位，所有已选单位将优先攻击它');
    sfx('click');
  };
  const applyBatchFocusTarget = (targetSlot) => {
    const live = liveRef.current; if (!live || blocked()) return;
    const target = live.sides.enemy.board[targetSlot]; if (!target) return;
    const targetSlots = batchSelected.filter((slot) => {
      const u = live.sides.player.board[slot];
      return !!u && !live.sides.player.orderUsed?.[u.uid];
    });
    const events = [];
    const applied = [];
    for (const slot of targetSlots) {
      const u = live.sides.player.board[slot];
      const res = setUnitOrder(live, 'player', slot, { kind: 'focus', target: { side: 'enemy', slot: targetSlot, uid: target.uid } }, events);
      if (res.ok) applied.push(u.name);
    }
    if (!applied.length) { sfx('error'); showHint('所选单位本回合都已下过指令'); return; }
    recordReplayAction('player', { name: '指令·批量集火', upgraded: false, cardId: null, target: `${applied.join('、')} → 「${target.name}」` });
    pushLog(`批量集火「${target.name}」：${applied.join('、')}`, 'player');
    setBatchFocus(false); setBatchSelected([]); setTactics(null);
    syncFromLive({ silent: false });
    sfx('select');
  };
  const toggleBatchMode = () => {
    const next = !batchMode;
    setTactics(null); setBatchFocus(false); setBatchSelected([]);
    if (next) selectCard(null);
    setBatchMode(next);
    showHint(next ? '批量模式：点击己方单位多选，再统一固守 / 强攻 / 集火；拖拽己方棋子可直接换位' : '');
    sfx('click');
  };
  const onUnitPointerDown = (e, side, slot) => {
    if (side !== 'player' || e.button !== 0) return;
    if (batchMode || tactics || selectedRef.current || blocked()) return;
    if (phaseRef.current !== 'player') return;
    const live = liveRef.current; if (!live?.sides?.player?.board?.[slot]) return;
    unitDragRef.current = { fromSlot: slot, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
  };
  unitActionsRef.current = {
    drop: (fromSlot, toSlot) => performUnitMove(fromSlot, toSlot),
    slots: () => { const s = slotsRef.current; return s?.ground?.player || s?.player || null; },
  };
  useEffect(() => {
    const onMove = (e) => {
      const d = unitDragRef.current; if (!d) return;
      const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
      d.lastX = e.clientX; d.lastY = e.clientY;
      if (!d.moved && Math.hypot(dx, dy) > 9) d.moved = true;
      if (d.moved) setUnitDrag({ fromSlot: d.fromSlot, x: e.clientX, y: e.clientY });
    };
    const onUp = (e) => {
      const d = unitDragRef.current; if (!d) return;
      unitDragRef.current = null;
      setUnitDrag(null);
      if (!d.moved) return;
      unitDragSuppressRef.current = true;
      setTimeout(() => { unitDragSuppressRef.current = false; }, 160);
      const pos = unitActionsRef.current.slots?.(); if (!pos) return;
      // Some touch browsers report clientX/Y = 0 on the final pointerup; use the last move point.
      const ux = d.moved && d.lastX != null ? d.lastX : e.clientX;
      const uy = d.moved && d.lastY != null ? d.lastY : e.clientY;
      let best = null, bestD = Infinity;
      for (let s = 0; s < 5; s++) {
        if (s === d.fromSlot || !pos[s]) continue;
        const sx = (pos[s].x / 100) * window.innerWidth, sy = (pos[s].y / 100) * window.innerHeight;
        const dist = Math.hypot(ux - sx, uy - sy);
        if (dist < bestD) { bestD = dist; best = s; }
      }
      const limit = Math.max(64, Math.min(130, Math.min(window.innerWidth, window.innerHeight) * 0.22));
      if (best != null && bestD <= limit) unitActionsRef.current.drop?.(d.fromSlot, best);
    };
    const onCancel = () => { unitDragRef.current = null; setUnitDrag(null); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  const handleUnitClick = (side, slot) => {
    const live = liveRef.current;
    if (!live) return;
    if (unitDragSuppressRef.current) { unitDragSuppressRef.current = false; return; }
    if (selectedRef.current) { attemptTarget(side, slot); return; }
    if (batchFocus && side === 'enemy') { applyBatchFocusTarget(slot); return; }
    if (batchMode) {
      if (side === 'player') toggleBatchSlot(slot);
      else showHint('批量模式：先点击己方单位多选，再选择批量指令或集火目标');
      return;
    }
    if (tactics?.mode === 'focus' && side === 'enemy') {
      const target = live.sides.enemy.board[slot]; if (!target) return;
      applyTacticOrder(tactics.slot, { kind: 'focus', target: { side: 'enemy', slot, uid: target.uid } }, `集火「${target.name}」`, '指令·集火');
      return;
    }
    if (selectedRef.current) { attemptTarget(side, slot); return; }
    if (tactics?.mode === 'move') return;
    if (side === 'player') {
      if (blocked()) return;
      const unit = live.sides.player.board[slot]; if (!unit) return;
      setTactics((prev) => (prev?.slot === slot && prev.mode === 'menu' ? null : { slot, mode: 'menu' }));
      sfx('select');
      return;
    }
    if (!blocked()) showHint('点击我方单位可下达战术指令：集火 / 强攻 / 固守 / 换位');
  };

  // ---------- render ----------
  if (!launch || !view) return <div className="battle-screen battle-loading"><div className="loading-glyph">神</div><p>布阵中…</p></div>;
  const P = view.sides.player, E = view.sides.enemy;
  const hand = P.hand;
  const selInst = selectedIdx >= 0 ? hand[selectedIdx] : null;
  const selPlayInfo = selInst ? getPlayCost(view, 'player', selectedIdx) : null;
  const selVariant = selPlayInfo?.variant || null;
  const selIsUnit = !!selVariant && selVariant.type === 'unit';
  const selNeedsTarget = !!selVariant && !!selVariant.target && selVariant.target !== 'none';
  const placingMode = !!selInst && selIsUnit && placeSlot == null && phase === 'player' && !busyRef.current && !finishedRef.current && !mulliganOpen && !aiAssist;
  let validTargets = [];
  if (selInst && liveRef.current && !(selIsUnit && placeSlot == null)) validTargets = legalTargets(liveRef.current, 'player', selectedIdx);
  const targetSet = new Set(validTargets.map((t) => `${t.side}:${t.slot}`));
  if (tactics?.mode === 'focus') {
    E.board.forEach((u, s) => { if (u) targetSet.add(`enemy:${s}`); });
  }
  const tokenTargeting = targeting || tactics?.mode === 'focus';
  const maxEnergy = 10 + (P.mods || []).filter((m) => m.type === 'energyMax').reduce((a, m) => a + (m.value || 0), 0);
  const playerRelics = (launch.player.relics || []).map((id) => RELICS[id]).filter(Boolean);
  const aiLevel = launch.enemy?.botLevel || launch.meta?.aiLevel || 2;
  const isCampaign = launch.mode === 'campaign';
  const isChallenge = launch.mode === 'challenge';
  const isArena = launch.mode === 'arena';
  const wrPct = winRate != null && Number.isFinite(winRate) ? Math.round(winRate) : null;
  const wrTone = winRate == null ? 'na' : winRate >= 60 ? 'good' : winRate <= 40 ? 'bad' : 'even';
  const enemyHandCount = E.hand.length;
  const canEnd = phase === 'player' && !busyRef.current && !finishedRef.current && !mulliganOpen && !aiAssist;
  const sortedLogs = logs.slice(-4);
  const emptySlots = [0, 1, 2, 3, 4].filter((s) => !P.board[s]);
  const tacticsUnit = tactics ? P.board[tactics.slot] : null;
  const tacticsUnitRole = tacticsUnit ? unitRoleInfo(tacticsUnit) : null;
  const tacticsUsed = tacticsUnit ? !!P.orderUsed?.[tacticsUnit.uid] : false;
  const tacticsOrder = tacticsUnit ? P.orders?.[tacticsUnit.uid] : null;
  const batchEligibleSlots = batchSelected.filter((s) => {
    const u = P.board[s];
    return !!u && !P.orderUsed?.[u.uid];
  });
  const batchMeleeEligible = batchEligibleSlots.some((s) => P.board[s]?.range !== 'ranged');
  const batchAssignable = batchMode && phase === 'player' && !finishedRef.current && !aiAssist && !mulliganOpen;
  // AI 代打 highlight: which unit(s) / leader / hand card are framed by the current step.
  const aiRoleFor = (side, slot) => {
    if (!aiHighlight) return null;
    const isSource = aiHighlight.source?.kind === 'unit' && aiHighlight.source.side === side && aiHighlight.source.slot === slot;
    const isTarget = !!aiHighlight.target && !aiHighlight.target.leader && aiHighlight.target.side === side && aiHighlight.target.slot === slot;
    if (isSource && isTarget) return 'both';
    return isSource ? 'source' : isTarget ? 'target' : null;
  };
  const aiLeaderTarget = (side) => !!aiHighlight && !!aiHighlight.target && !!aiHighlight.target.leader && aiHighlight.target.side === side;
  const aiEndTurnSource = !!aiHighlight && aiHighlight.source?.kind === 'endTurn';
  const laneLabels = (side) => {
    if (!slots?.ground?.[side]) return null;
    const all = slots.ground[side].filter(Boolean);
    if (!all.length) return null;
    // All three rows share one left gutter, so the single-slot mid row never lands on top of the front-row pads.
    const gutter = Math.max(4, Math.min(...all.map((p) => p.x)) - 11.5);
    const make = (idx, label, cls) => {
      const pts = idx.map((i) => slots.ground[side][i]).filter(Boolean);
      if (!pts.length) return null;
      const y = pts.reduce((a, p) => a + p.y, 0) / pts.length;
      return <span key={cls} className={`lane-tag ${side} ${cls}`} style={{ left: `${gutter}%`, top: `${y}%` }}>{label}</span>;
    };
    return <>{make([0, 1], ROW_LABEL.front, 'front')}{make([2], ROW_LABEL.mid, 'mid')}{make([3, 4], ROW_LABEL.back, 'back')}</>;
  };

  return (
    <div className="battle-screen">
      <BattleScene heroId={launch.heroId} quality={profile.settings.quality} onSlots={handleSlots} onStage={handleStage} />
      <div className="battle-tint" />
      {cutin && (
        <div className="battle-cutin" aria-hidden="true">
          <div className="bc-side player">
            <img src={heroArtUrl(launch.heroId)} alt="" />
            <div className="bc-name"><b>{sideHero.name}</b><span>{sideHero.epithet}</span></div>
          </div>
          <div className="bc-vs">VS</div>
          <div className="bc-side enemy">
            <img src={heroArtUrl(launch.enemy?.heroId || launch.heroId)} alt="" />
            <div className="bc-name"><b>{enemyHero.name}</b><span>{enemyHero.title}</span></div>
          </div>
        </div>
      )}
      <div className="board-dropzone" data-drop="play" onClick={() => {
        if (!selectedRef.current || blocked()) return;
        const live = liveRef.current; if (!live) return;
        const inst = live.sides.player.hand.find((c) => c.uid === selectedRef.current); if (!inst) return;
        const idx = live.sides.player.hand.findIndex((c) => c.uid === inst.uid);
        const v = getVariant(getCard(inst.cardId), inst.upgraded);
        if (v.type === 'unit') {
          if (placeSlotRef.current != null) { if (v.target && v.target !== 'none') showHint('请点击金色光环目标'); return; }
          tryAutoPlace(idx); return;
        }
        if (!v.target || v.target === 'none') doPlay(idx, null); else showHint('请选择一个金色光环标记的目标');
      }}>
      </div>

      {/* enemy HUD */}
      <div className="battle-hud-top">
        <div className={`leader-panel enemy ${phase === 'busy' ? 'acting' : ''} ${aiLeaderTarget('enemy') ? 'aihl-leader-target' : ''}`}>
          <div className="lp-portrait anime" title={enemyHero.name}>
            <HeroPortrait heroId={launch.enemy?.heroId || launch.heroId} size={56} />
          </div>
          <div className="lp-main">
            <div className="lp-name-row"><b>{enemyHero.name}</b><span className="lp-title">{enemyHero.title}</span><span className="lp-ai">AI · {LEVEL_NAMES[Math.max(0, Math.min(4, aiLevel - 1))]}</span></div>
            <div className="lp-hpbar enemy"><div className="lp-hpfill" style={{ width: `${Math.max(0, (E.hp / E.maxHp) * 100)}%` }} /><span>{E.hp} / {E.maxHp}</span></div>
            <div className="lp-sub">
              {E.shield > 0 && <span className="lp-shield">◈ 护盾 {E.shield}</span>}
              {(E.status.vuln > 0) && <span className="lp-status st-vuln">易伤 {E.status.vuln}</span>}
              {(E.status.weak > 0) && <span className="lp-status st-weak">虚弱 {E.status.weak}</span>}
              <span className="lp-energy">能量 {E.energy}</span>
              <span className="lp-handcount"><span className="card-back-mini" /><span className="card-back-mini" /> 手牌 {enemyHandCount}</span>
            </div>
          </div>
        </div>

        <div className="round-badge">
          <div className="round-emblem"><span>{view.round}</span></div>
          <div className="round-text"><b>第 {view.round} 回合</b><i>{phase === 'busy' ? '对手行动中' : phase === 'ended' ? '战斗结束' : '你的回合'}</i></div>
        </div>

        <div className="battle-tools">
          <button className="tool-btn" onClick={() => { sfx('click'); setShowDeck(true); }} title="查看牌组"><span>牌</span><em>牌库 {P.deck.length}</em></button>
          <button className={`tool-btn ${batchMode ? 'active' : ''}`} onClick={toggleBatchMode} title="批量操作：点击己方单位多选，再统一固守 / 强攻 / 集火；拖拽己方棋子到任意高亮位置可直接换位（每单位每回合 1 次）"><span>批</span><em>{batchMode ? `已选 ${batchSelected.length}` : '批量'}</em></button>
          <button className={`tool-btn ${aiAssist ? 'active' : ''}`} onClick={toggleAiAssist} title="让训练过的 KamiNet·神域 代替你出牌、下达战术指令（固守/强攻/集火/换位）并打完本场战斗，可随时点击停止（每一步操作前会用金色框标出所选手牌/单位/目标，并显示策略头选择率与备选）"><span>智</span><em>{aiAssist ? '代打中' : 'AI代打'}</em></button>
          <button className={`tool-btn ${showWinRate ? 'active' : ''}`} onClick={toggleWinRate} title="显示 / 隐藏 KamiNet 胜率指示：对双方视角各做一次价值头前向推理并归一化（你的视角，不含搜索），仅作参考"><span>率</span><em>{showWinRate ? '胜率 开' : '胜率 关'}</em></button>
          <button className="tool-btn" onClick={() => { syncSpeed(speed >= 3 ? 1 : speed === 1 ? 1.5 : speed === 1.5 ? 2 : 3); sfx('click'); }} title="切换战斗速度"><span>速</span><em>{speed}×</em></button>
          <button className="tool-btn danger" onClick={() => { if (phase === 'player' && !busyRef.current) { sfx('click'); setConfirmSurrender(true); } }} title="认输并结束战斗"><span>降</span><em>认输</em></button>
        </div>
      </div>

      {/* unit overlays */}
      <div className="units-layer">
        {[0, 1, 2, 3, 4].map((slot) => {
          const u = E.board[slot]; if (!u) return null;
          const pos = slots?.enemy?.[slot];
          const key = `enemy:${slot}`;
          return <UnitToken key={u.uid} unit={u} side="enemy" slot={slot} pos={pos} targetable={targetSet.has(key)} targeting={tokenTargeting} onTarget={attemptTarget} onClick={handleUnitClick} aiRole={aiRoleFor('enemy', slot)} batchMode={batchMode}
            order={E.orders?.[u.uid] || null}
            onHover={(unit, card, side, sl) => setHoverInfo({ unit, card, side, slot: sl })} onLeave={() => setHoverInfo(null)} />;
        })}
        {[0, 1, 2, 3, 4].map((slot) => {
          const u = P.board[slot]; if (!u) return null;
          const pos = slots?.player?.[slot];
          const key = `player:${slot}`;
          return <UnitToken key={u.uid} unit={u} side="player" slot={slot} pos={pos} targetable={targetSet.has(key)} targeting={tokenTargeting} onTarget={attemptTarget} onClick={handleUnitClick} aiRole={aiRoleFor('player', slot)}
            onPointerDown={onUnitPointerDown} batchSelected={batchSelected.includes(slot)} dragging={unitDrag?.fromSlot === slot} batchMode={batchMode} flash={unitFlash.includes(slot)}
            order={P.orders?.[u.uid] || null}
            onHover={(unit, card, side, sl) => setHoverInfo({ unit, card, side, slot: sl })} onLeave={() => setHoverInfo(null)} />;
        })}
      </div>
      <div className="lane-labels">{laneLabels('enemy')}{laneLabels('player')}</div>
      {unitDrag && (
        <>
          <div className="unit-drag-ghost" style={{ left: unitDrag.x, top: unitDrag.y }}>
            <b>{P.board[unitDrag.fromSlot]?.name || '棋子'}</b><span>拖到高亮位置换位</span>
          </div>
          <div className="placement-layer tactics-layer unit-drag-layer" aria-label="拖拽换位落点">
            {[0, 1, 2, 3, 4].map((slot) => {
              if (slot === unitDrag.fromSlot) return null;
              const pos = slots?.ground?.player?.[slot]; if (!pos) return null;
              const occupied = P.board[slot];
              const rk = slotRow(slot);
              return <div key={slot} className={`place-slot ${rk} ${occupied ? 'occupied' : ''}`} style={{ left: `${pos.x}%`, top: `${pos.y}%` }}>
                <b>{slotLabel(slot)}</b><span>{occupied ? '交换' : '移动'}</span>
              </div>;
            })}
          </div>
        </>
      )}
      {placingMode && (
        <div className="placement-layer">
          {emptySlots.map((slot) => {
            const pos = slots?.ground?.player?.[slot]; if (!pos) return null;
            const rk = slotRow(slot);
            return (
              <button key={slot} className={`place-slot ${rk}`} style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                data-place-slot={slot} onClick={(e) => { e.stopPropagation(); attemptPlace(slot); }}>
                <b>{slotLabel(slot)}</b><span>放置到此</span>
              </button>
            );
          })}
        </div>
      )}
      {tactics?.mode === 'move' && (
        <div className="placement-layer tactics-layer">
          {[0, 1, 2, 3, 4].map((slot) => {
            if (slot === tactics.slot) return null;
            const pos = slots?.ground?.player?.[slot]; if (!pos) return null;
            const occupied = P.board[slot];
            const rk = slotRow(slot);
            return (
              <button key={slot} className={`place-slot ${rk} ${occupied ? 'occupied' : ''}`} style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                onClick={(e) => { e.stopPropagation(); moveTacticsUnit(slot); }}>
                <b>{slotLabel(slot)}</b><span>{occupied ? '交换' : '换位'}</span>
              </button>
            );
          })}
        </div>
      )}
      {tactics && phase === 'player' && !finishedRef.current && (
        <div className={`unit-command-panel mode-${tactics.mode}`}>
          {tactics.mode === 'menu' && tacticsUnit ? (
            <>
              <div className="ucp-head">
                <span className="ucp-kicker">战术指令</span>
                <b>{tacticsUnit.name}</b>
                <em>{tacticsUnitRole?.name} · {tacticsUnit.range === 'ranged' ? '远程' : '近战'} · 每单位每回合 1 次</em>
                {tacticsOrder && <i className="ucp-active">已下令：{tacticsOrder.kind === 'focus' ? '集火' : tacticsOrder.kind === 'hold' ? '固守' : '强攻'}</i>}
                <button className="ucp-x" onClick={() => setTactics(null)} aria-label="关闭指令面板">×</button>
              </div>
              <div className="ucp-actions">
                <button className="ucp-btn" disabled={tacticsUsed} onClick={() => selectTacticCommand('focus')}><b>集火</b><span>指定一个优先攻击的敌方单位</span></button>
                <button className="ucp-btn" disabled={tacticsUsed || tacticsUnit.range === 'ranged'} onClick={() => selectTacticCommand('charge')}><b>强攻</b><span>{tacticsUnit.range === 'ranged' ? '仅近战单位可用' : '本回合攻击 +2，抢血斩杀'}</span></button>
                <button className="ucp-btn" disabled={tacticsUsed} onClick={() => selectTacticCommand('hold')}><b>固守</b><span>获得 2 护盾，本回合不主动攻击</span></button>
                <button className="ucp-btn" disabled={tacticsUsed} onClick={() => selectTacticCommand('move')}><b>换位</b><span>移动到空位或与友军互换位置</span></button>
              </div>
              <div className="ucp-foot">{tacticsUsed ? '本回合已下过指令，下回合可再次指挥。' : '近战逐排推进（前→中→后），远程优先打后排；守护会强制敌方优先攻击自己。指令在回合结束后清除。'}</div>
            </>
          ) : (
            <div className="ucp-targeting">
              <b>{tactics.mode === 'focus' ? '集火 · 选择敌方目标' : '换位 · 选择落点'}</b>
              <span>{tactics.mode === 'focus' ? '点击金色光环敌方单位。你的单位会优先攻击它（合法攻击范围内）。' : '点击任意高亮位置：空位移动，已有友军则交换；双方都会消耗本回合指令。'}</span>
              <button className="btn small ghost" onClick={() => setTactics({ slot: tactics.slot, mode: 'menu' })}>返回</button>
              <button className="btn small ghost" onClick={() => setTactics(null)}>取消</button>
            </div>
          )}
        </div>
      )}

      {batchAssignable && (
        <div className="unit-command-panel batch-panel">
          <div className="ucp-head">
            <span className="ucp-kicker">批量指令</span>
            <b>已选 {batchSelected.length} 个单位</b>
            <em>每单位每回合 1 次</em>
            <button className="ucp-x" onClick={() => { setBatchMode(false); setBatchFocus(false); setBatchSelected([]); }} aria-label="退出批量模式">×</button>
          </div>
          {batchFocus ? (
            <div className="ucp-targeting">
              <b>批量集火 · 选择敌方目标</b>
              <span>点击一个敌方单位；仅对尚未下令的已选单位生效。</span>
              <button className="btn small ghost" onClick={() => setBatchFocus(false)}>返回</button>
              <button className="btn small ghost" onClick={() => { setBatchFocus(false); setBatchSelected([]); }}>取消</button>
            </div>
          ) : (
            <>
              <div className="ucp-actions">
                <button className="ucp-btn" disabled={!batchEligibleSlots.length} onClick={() => applyBatchOrder('hold')}><b>全部固守</b><span>获得 2 护盾，本回合不主动攻击</span></button>
                <button className="ucp-btn" disabled={!batchMeleeEligible} onClick={() => applyBatchOrder('charge')}><b>全部强攻</b><span>近战攻击 +2；远程自动跳过</span></button>
                <button className="ucp-btn" disabled={!batchEligibleSlots.length} onClick={beginBatchFocus}><b>集火目标</b><span>为已选单位指定共同优先目标</span></button>
                <button className="ucp-btn" onClick={() => { setBatchMode(false); setBatchFocus(false); setBatchSelected([]); }}><b>结束批量</b><span>退出多选，保留已下指令</span></button>
              </div>
              <div className="ucp-foot">{batchSelected.length ? '点击己方单位可勾选 / 取消；按住己方棋子拖到任意高亮位置可直接换位。' : '尚未选择单位：点击己方单位多选；按住己方棋子拖拽也能直接换位。'}</div>
            </>
          )}
        </div>
      )}

      {castFx && (
        <div className="cast-fx" key={castFx.key} aria-hidden="true">
          <div className="cast-fx-card"><Card card={CARD_MAP[castFx.cardId]} upgraded={castFx.upgraded} className="cast-fx-inner" /></div>
          <div className="cast-fx-label">打出 · {castFx.name}{castFx.upgraded ? '+' : ''}</div>
        </div>
      )}

      {/* combat log */}
      <div className="battle-log">
        {sortedLogs.map((l) => <div key={l.id} className={`log-line ${l.kind}`}>{l.text}</div>)}
      </div>

      {banner && (
        <div className={`turn-banner ${banner.kind}`}>
          <div className="tb-line" /><div className="tb-text"><b>{banner.text}</b><span>{banner.sub}</span></div><div className="tb-line" />
        </div>
      )}

      {/* floats */}
      <div className="float-layer">
        {floats.map((f) => <div key={f.id} className={`float-text ${f.kind}`} style={{ left: `${f.x}%`, top: `${f.y}%` }}>{f.text}</div>)}
      </div>

      {/* AI 代打 step highlight: yellow frame + KamiNet policy probability of the chosen step and its alternatives */}
      {aiHighlight && (
        <div className="aihl-layer" aria-live="polite">
          <div
            className={`aihl-label ${aiHighlight.label?.mode === 'above' ? 'anchored' : 'top-center'}`}
            style={aiHighlight.label?.mode === 'above' ? { left: `${aiHighlight.label.x}px`, top: `${aiHighlight.label.y}px` } : undefined}
          >
            <div className="aihl-head">
              <span className="aihl-tag">AI 选择：</span>
              <b className="aihl-action">{aiHighlight.mainText}</b>
              {aiHighlight.targetText && <span className="aihl-target-text">{aiHighlight.targetText}</span>}
              {aiHighlight.placementText && <span className="aihl-placement">{aiHighlight.placementText}</span>}
              <span className={`aihl-pct ${aiHighlight.pct === '—' ? 'na' : ''}`}>（{aiHighlight.pct}）</span>
            </div>
            {aiHighlight.alts.length > 0 && (
              <div className="aihl-alts">
                <span className="aihl-alts-label">备选：</span>
                {aiHighlight.alts.map((a, i) => (
                  <React.Fragment key={i}>
                    {i > 0 && <span className="aihl-sep"> · </span>}
                    <span className="aihl-alt">{a.text} <em>{a.pct}</em></span>
                  </React.Fragment>
                ))}
                {aiHighlight.moreAlts > 0 && <span className="aihl-more"> …</span>}
              </div>
            )}
            {aiHighlight.note && <div className="aihl-note">{aiHighlight.note}</div>}
          </div>
        </div>
      )}

      {/* enemy play reveal */}
      {enemyReveal && (
        <div className="enemy-reveal" key={enemyReveal.cardId + enemyReveal.name}>
          <div className="er-label">对手打出</div>
          {CARD_MAP[enemyReveal.cardId] && <Card card={CARD_MAP[enemyReveal.cardId]} upgraded={enemyReveal.upgraded} className="er-card" />}
        </div>
      )}

      {/* unit hover card */}
      {hoverInfo && CARD_MAP[hoverInfo.card?.id] && !dragGhost && (
        <div className={`unit-hover-panel ${hoverInfo.side}`}>
          <Card card={hoverInfo.card} upgraded={hoverInfo.unit.upgraded} className="unit-hover-card" />
          <div className="uhp-keywords">
            <div className="uhp-role"><b>{unitRoleInfo(hoverInfo.unit).name}</b><span>{unitRoleInfo(hoverInfo.unit).desc}</span></div>
            {Object.entries(hoverInfo.unit.kw || {}).filter(([, v]) => v).map(([k, v]) => (
              <div key={k}><b>{KEYWORDS[k]?.name || k}{KEYWORDS[k]?.valued ? ' ' + v : ''}</b><span>{KEYWORDS[k]?.desc}</span></div>
            ))}
            {!Object.keys(hoverInfo.unit.kw || {}).filter((k) => hoverInfo.unit.kw[k]).length && <span className="uhp-empty">没有特殊关键词</span>}
          </div>
        </div>
      )}

      {/* player HUD bottom-left */}
      <div className="player-hud">
        {showWinRate && (
          <div className={`wr-hud ${wrTone}`} title="KamiNet 胜率：对双方视角各做一次 KamiNet 价值头前向推理，并归一化为你的胜率估计（0–100）。不含搜索，不是终局判定，数值仅供实时参考，请以相对变化为主。">
            <div className="wr-hud-head">
              <span className="wr-hud-kami">KamiNet</span> <span className="wr-hud-label">胜率</span>
              <b className="wr-hud-pct">{wrPct != null ? `${wrPct}%` : '—'}</b>
            </div>
            <div className="wr-hud-bar" role="progressbar" aria-label="KamiNet 胜率估计" aria-valuemin={0} aria-valuemax={100} aria-valuenow={wrPct ?? 0}>
              <i style={{ width: `${wrPct != null ? Math.max(0, Math.min(100, wrPct)) : 0}%` }} />
              <u />
            </div>
          </div>
        )}
        <div className={`leader-panel player ${aiLeaderTarget('player') ? 'aihl-leader-target' : ''}`}>
          <div className="lp-portrait anime" title={sideHero.name}>
            <HeroPortrait heroId={launch.heroId} size={56} />
          </div>
          <div className="lp-main">
            <div className="lp-name-row"><b>{sideHero.name}</b><span className="lp-title">{profile.title}</span></div>
            <div className="lp-hpbar player"><div className="lp-hpfill" style={{ width: `${Math.max(0, (P.hp / P.maxHp) * 100)}%` }} /><span>{P.hp} / {P.maxHp}</span></div>
            <div className="lp-sub">
              {P.shield > 0 && <span className="lp-shield">◈ 护盾 {P.shield}</span>}
              {(P.status.vuln > 0) && <span className="lp-status st-vuln">易伤 {P.status.vuln}</span>}
              {(P.status.weak > 0) && <span className="lp-status st-weak">虚弱 {P.status.weak}</span>}
              {playerRelics.map((r) => <span key={r.id} className="lp-relic" title={`${r.name}：${r.desc}`}>{r.glyph}</span>)}
            </div>
          </div>
        </div>
        <div className="energy-row" title="基础能量 = 当前回合数：第 1 回合 1 点，之后每回合 +1，最高 10；遗物与卡牌可以额外提供能量。">
          <div className="energy-orb"><span className="energy-num">{P.energy}</span><i>/{maxEnergy}</i><em>能量</em></div>
          <div className="energy-pips">
            {Array.from({ length: Math.min(12, maxEnergy) }).map((_, i) => <span key={i} className={`pip ${i < P.energy ? 'on' : ''}`} />)}
          </div>
        </div>
      </div>

      {/* hand */}
      <div className={`hand-area ${busyRef.current ? 'busy' : ''}`}>
        {hand.length === 0 && <div className="hand-empty">手牌已空 · 点击「结束回合」让单位开战</div>}
        {hand.map((inst, idx) => {
          const card = CARD_MAP[inst.cardId]; if (!card) return null;
          const info = getPlayCost(view, 'player', idx);
          const v = info.variant;
          const playable = isCardPlayable(view, idx);
          const n = hand.length;
          const winW = typeof window !== 'undefined' ? window.innerWidth : 1680;
          const narrowHand = winW <= 1024;
          // Spread the fan across the full hand area so every card's name and text stay readable.
          const cardW = narrowHand ? 108 : Math.max(164, Math.min(214, winW * 0.13));
          const handW = narrowHand ? winW * 0.96 : Math.min(1160, winW * 0.77);
          const spacing = narrowHand
            ? Math.max(50, Math.min(64, (handW - cardW - 16) / Math.max(1, n - 1)))
            : Math.max(84, Math.min(198, (handW - cardW - 30) / Math.max(1, n - 1)));
          const mid = (n - 1) / 2;
          const angle = (idx - mid) * Math.min(3.4, 24 / Math.max(1, n));
          const lift = Math.abs(idx - mid) * 2.4;
          const isSel = selectedUid === inst.uid;
          const aihlSource = !!aiHighlight && aiHighlight.source?.kind === 'hand'
            && (aiHighlight.source.uid ? aiHighlight.source.uid === inst.uid : aiHighlight.source.index === idx);
          return (
            <div key={inst.uid}
              className={`hand-card ${isSel ? 'selected' : ''} ${playable ? '' : 'unplayable'} ${info.discounted ? 'discounted' : ''} ${v.target && v.target !== 'none' ? 'targeted' : ''} ${dragGhost?.uid === inst.uid ? 'dragging' : ''} ${aihlSource ? 'aihl-source' : ''}`}
              data-hand-uid={inst.uid}
              data-hand-index={idx}
              style={{ left: `calc(50% + ${(idx - mid) * spacing}px)`, transform: `translateX(-50%) rotate(${angle}deg) translateY(${lift}px)`, zIndex: isSel ? 60 : 10 + idx }}
              onPointerDown={(e) => onCardPointerDown(e, idx, inst.uid)}
              onPointerEnter={() => sfx('hover')}
            >
              <Card card={card} upgraded={inst.upgraded} costOverride={info.cost} playable={playable} selected={isSel} className="hand-card-inner" />
            </div>
          );
        })}
      </div>

      {/* hint bar + end turn */}
      <div className="battle-bottom-center">
        <div className={`battle-hint ${hintMsg ? 'warn' : ''}`}>
          {hintMsg ? hintMsg : batchMode ? (batchFocus ? '批量集火：点击一个敌方单位 · Esc 取消' : `批量模式：点击己方单位多选（已选 ${batchSelected.length}）· 拖拽己方棋子可换位 · 再选择集体指令`) : tactics?.mode === 'focus' ? '集火：点击一个金色光环敌方单位 · Esc 取消' : tactics?.mode === 'move' ? '换位：点击一个高亮位置 · Esc 取消' : placingMode ? '选择站位：前排先接战，中排次之，后排受保护（远程优先后排）· 再点一次卡牌自动放置 · Esc 取消' : targeting ? '点击金色光环目标 · 按 Esc 取消' : '点选手牌 → 单位先选站位，指向牌再选目标 · 点击己方单位可下达战术指令 · 空格结束回合'}
        </div>
      </div>
      <div className="end-turn-wrap">
        <button className={`end-turn-btn ${canEnd ? '' : 'disabled'} ${aiEndTurnSource ? 'aihl-source' : ''}`} disabled={!canEnd} onClick={endTurn} title="结束回合 (空格)">
          <span className="etb-glyph">终</span><span className="etb-text"><b>结束回合</b><small>牌库 {P.deck.length} · 弃牌 {P.discard.length}</small></span>
        </button>
        {busyRef.current && phase !== 'ended' && <div className="ai-thinking"><i /><i /><i /><span>{aiAssist ? 'AI 代打中…' : '对手正在行动…'}</span></div>}
      </div>

      {/* drag ghost */}
      {dragGhost && (() => {
        const inst = hand[dragGhost.idx]; const card = inst && CARD_MAP[inst.cardId]; if (!card) return null;
        const info = getPlayCost(view, 'player', dragGhost.idx);
        const v = info.variant; const isTgt = v.target && v.target !== 'none';
        return (
          <>
            {isTgt && <svg className="drag-svg"><path d={`M ${dragGhost.startX} ${dragGhost.startY} Q ${(dragGhost.startX + dragGhost.x) / 2} ${dragGhost.startY - 80} ${dragGhost.x} ${dragGhost.y - 20}`} stroke="rgba(255,214,138,0.85)" strokeWidth="4" fill="none" strokeLinecap="round" strokeDasharray="10 8" /><circle cx={dragGhost.x} cy={dragGhost.y - 20} r="8" fill="rgba(255,214,138,0.9)" /></svg>}
            <div className="drag-ghost" style={{ left: dragGhost.x, top: dragGhost.y }}>
              <Card card={card} upgraded={inst.upgraded} costOverride={info.cost} />
            </div>
          </>
        );
      })()}

      {/* deck viewer */}
      <DeckViewerModal open={showDeck} onClose={() => setShowDeck(false)} deck={launch.player.deck}
        title={`当前牌组 · ${launch.player.deck.length} 张`} subtitle={`${sideHero.name} · 点击「结束回合」后对手出牌，随后场上单位自动开战`} />

      {/* surrender modal */}
      <Modal open={confirmSurrender} onClose={() => setConfirmSurrender(false)} className="confirm-modal">
        <div className="modal-heading"><GlyphMedallion glyph="降" size={44} color="#ff8f7a" /><div><div className="kicker">SURRENDER</div><h2>确认认输？</h2></div></div>
      <p className="confirm-text">认输将直接判定本场战斗失败{launch.mode === 'ranked' ? '，并扣除排位分' : launch.mode === 'campaign' ? '，本次远征将就此中断' : isArena ? '，本次竞技场将记为一场失败' : '；神域挑战为休闲模式，不影响段位分与天梯战绩'}。</p>
        <div className="modal-actions"><div style={{ flex: 1 }} /><button className="btn ghost" onClick={() => setConfirmSurrender(false)}>继续战斗</button><button className="btn danger" onClick={surrender}>确认认输</button></div>
      </Modal>

      {/* outcome overlay */}
      {mulliganOpen && !outcome && (
        <div className="mulligan-overlay">
          <div className="mulligan-panel">
            <div className="ui-modal-head">
              <div><h2>开局换牌</h2><p>选择最多 4 张不想保留的手牌，确认后重新抽取；被换掉的牌会洗回牌库。能量从 1 开始、每回合 +1。</p></div>
              <span className="ui-modal-count">已选 {mulliganSel.length} / 4</span>
            </div>
            <div className="mulligan-hand">
              {P.hand.map((inst, i) => {
                const c = CARD_MAP[inst.cardId]; if (!c) return null;
                const sel = mulliganSel.includes(i);
                return (
                  <button key={inst.uid} className={`mulligan-card ${sel ? 'selected' : ''}`} onClick={() => toggleMulliganCard(i)}>
                    <Card card={c} upgraded={inst.upgraded} className="mulligan-card-inner" />
                    <span className="mulligan-mark">{sel ? '换掉' : '保留'}</span>
                  </button>
                );
              })}
            </div>
            <div className="mulligan-tip">建议：换掉高费或暂时用不上的牌，留 1–2 张低费牌保证开局有牌可出。</div>
            <div className="ui-modal-actions">
              <span className="hint-text">换牌不消耗能量，仅限开局一次。</span>
              <div style={{ flex: 1 }} />
              <button className="btn ghost" onClick={skipMulligan}>保留全部手牌</button>
              <button className="btn primary big" onClick={confirmMulligan}>确认换牌（{mulliganSel.length}）</button>
            </div>
          </div>
        </div>
      )}

      {/* outcome overlay */}
      {outcome && (
        <div className={`battle-end-overlay ${outcome.win ? 'win' : 'lose'}`}>
          <div className="beo-rays" />
          <div className="beo-inner">
            <div className="beo-kanji">{outcome.win ? '勝' : '敗'}</div>
            <div className="beo-kicker">{outcome.win ? 'VICTORY' : 'DEFEAT'}</div>
            <h2 className="beo-title">{isArena ? (outcome.win ? '竞技场胜利' : '竞技场落败') : isChallenge ? (outcome.win ? '挑战胜利' : '挑战失败') : isCampaign ? (outcome.win ? '战斗胜利' : '远征中断') : (outcome.win ? '天梯胜利' : '天梯落败')}</h2>
            <p className="beo-sub">{isArena ? (outcome.win ? '胜场已记录，返回竞技场继续挑战。' : '败场已记录，返回竞技场再战。') : isChallenge ? (outcome.win ? '你战胜了 KamiNet·神域！休闲挑战不影响段位分。' : '神域棋手技高一筹，重整牌组再来挑战。') : isCampaign ? (outcome.win ? '战利品已经备好，前往领取。' : '胜负乃兵家常事。调整牌组，再战一场。') : (outcome.win ? '段位分已更新。' : '对手显然有备而来。')}</p>
            <div className="beo-stats">
              <div><span>打出卡牌</span><b>{statsRef.current.cardsPlayed}</b></div>
              <div><span>造成伤害</span><b>{statsRef.current.damageDealt}</b></div>
              {outcome.jadeGained > 0 && <div><span>获得灵玉</span><b className="gold">+{outcome.jadeGained}</b></div>}
              {launch.mode === 'ranked' && outcome.mmrAfter != null && (
                <div><span>段位分</span><b className={outcome.mmrDelta >= 0 ? 'jade' : 'red'}>{outcome.mmrBefore} → {outcome.mmrAfter} <i>({outcome.mmrDelta >= 0 ? '+' : ''}{outcome.mmrDelta})</i></b></div>
              )}
              {launch.mode === 'ranked' && outcome.tierAfter && outcome.tierAfter.idx !== outcome.tierBefore.idx && (
                <div><span>段位变化</span><b className="gold">{outcome.tierBefore.name} → {outcome.tierAfter.name}</b></div>
              )}
              {isArena && outcome.arenaWins != null && (
                <div><span>竞技场战绩</span><b className={outcome.win ? 'jade' : 'red'}>{outcome.arenaWins} 胜 {outcome.arenaLosses} 负{outcome.arenaEnded ? ' · 已结算' : ''}</b></div>
              )}
            </div>
            {outcome.win && launch.mode === 'campaign' && (
              <div className="beo-rewards">
                <span>灵玉 +{outcome.jadeGained}</span>
                {outcome.relicReward && <span>遗物「{RELICS[outcome.relicReward]?.name}」</span>}
                {outcome.packReward > 0 && <span>卡包券 ×{outcome.packReward}</span>}
                <span>卡牌三选一</span>
              </div>
            )}
            <div className="beo-actions">
              <button className="btn ghost" onClick={() => { sfx('click'); const rid = replayIdRef.current; leaveBattle(outcome); nav('replays', { replayId: rid }); }}>查看复盘</button>
              <button className="btn primary big" onClick={() => { sfx('click'); leaveBattle(outcome); }}>
              {isArena ? '返回竞技场' : isChallenge ? '返回 KamiNet 实验室' : isCampaign ? (outcome.win ? '领取战利品' : '返回主页') : '返回天梯'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function makeBattle(launch) {
  return createBattle({
    seed: launch.meta.seed,
    kind: launch.mode,
    meta: launch.meta,
    player: {
      heroId: launch.player.heroId, leaderName: launch.player.leaderName, deck: launch.player.deck,
      hp: launch.player.hp, maxHp: launch.player.maxHp, mods: launch.player.mods, relics: launch.player.relics || [],
    },
    enemy: {
      heroId: launch.enemy.heroId, leaderName: launch.enemy.leaderName, deck: launch.enemy.deck,
      hp: launch.enemy.hp, maxHp: launch.enemy.maxHp, mods: launch.enemy.mods || [], bot: { level: launch.enemy.botLevel },
    },
  });
}
