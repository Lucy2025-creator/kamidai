// @ts-nocheck
// KAMIDAI v5.1 · 应用外壳：标题（全模式）→ 选将 → 路线地图（含奖励/营火/商店/事件/宝箱/神龛/锻造坊/赌坊）→ 炉石式对局 → 结算
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRun, enterNode, startBattle, finishBattle } from './run.js';
import { HEROES } from './cards.js';
import V5Map, { V5DeckModal } from './V5Map.tsx';
import V5Battle from './V5Battle.tsx';
import { V5Reward, V5Rest, V5Shop, V5Event, V5Treasure, V5End } from './V5Overlays.tsx';
import { V5Title, V5Select } from './V5Home.tsx';
import V5Modes from './V5Modes.jsx';
import { loadProfile, saveProfile } from './profile.js';
import { TipLayer, hideTip } from './ui/Tips.tsx';

const SAVE_KEY = 'kamidai_v5_run_v1';

function sanitizeForSave(run) {
  if (!run) return null;
  const copy = JSON.parse(JSON.stringify(run));
  if (copy.pending && copy.pending.type === 'battle') {
    copy.pending = null;
    if (Array.isArray(copy.path) && copy.path.length) {
      copy.path.pop();
      copy.current = copy.path.length ? copy.path[copy.path.length - 1] : null;
    } else copy.current = null;
  }
  return copy;
}

function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const run = JSON.parse(raw);
    if (!run || run.v !== 5 || run.dead || run.won) return null;
    if (!run.maps || !run.maps.length) return null;
    return run;
  } catch (e) { return null; }
}

export default function V5App() {
  const [phase, setPhase] = useState('home'); // home | select | map | battle | run-end | modes
  const [modeTab, setModeTab] = useState('battle');
  const [rev, setRev] = useState(0);
  const bump = useCallback(() => setRev((x) => x + 1), []);
  const runRef = useRef(null);
  const battleRef = useRef(null);
  const [saved, setSaved] = useState(() => loadSave());
  const [deckOpen, setDeckOpen] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [profile, setProfileState] = useState(() => loadProfile());
  const [toastMsg, setToastMsg] = useState('');
  const toastTimer = useRef(null);
  const setProfile = useCallback((updater) => {
    setProfileState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      saveProfile(next);
      return next;
    });
  }, []);
  const toast = useCallback((msg) => {
    setToastMsg(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), 1900);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const persist = useCallback((run) => {
    try {
      if (!run || run.dead || run.won) localStorage.removeItem(SAVE_KEY);
      else localStorage.setItem(SAVE_KEY, JSON.stringify(sanitizeForSave(run)));
    } catch (e) { /* 忽略存储失败 */ }
  }, []);

  const startNew = (heroId) => {
    const seed = (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
    const run = createRun({ heroId, seed });
    runRef.current = run;
    battleRef.current = null;
    persist(run);
    setPhase('map');
    bump();
  };

  const continueRun = () => {
    const run = saved || loadSave();
    if (!run) { setSaved(null); return; }
    runRef.current = run;
    persist(run);
    setPhase('map');
    bump();
  };

  const goHome = () => {
    persist(runRef.current);
    setSaved(loadSave());
    setPhase('home');
    bump();
  };

  const pickNode = (nodeId) => {
    const run = runRef.current; if (!run || run.pending) return;
    const res = enterNode(run, nodeId);
    if (res?.error) return;
    persist(run);
    if (res.type === 'battle') {
      const st = startBattle(run);
      if (!st) return;
      battleRef.current = st;
      setPhase('battle');
    }
    bump();
  };

  const onBattleFinish = (state) => {
    const run = runRef.current; if (!run) return;
    const won = state.winner === 'player';
    const res = finishBattle(run, state);
    battleRef.current = null;
    persist(run);
    if (won) {
      const pend = run.pending;
      const isBoss = !!(pend?.isBoss || pend?.nodeType === 'boss');
      const isElite = pend?.nodeType === 'elite';
      const coinGain = isBoss ? 45 : isElite ? 25 : 14;
      setProfile((p) => ({ ...p, coins: p.coins + coinGain }));
      toast(`战斗胜利 · 金币 +${coinGain}`);
    }
    if (!res || !res.won) { setPhase('run-end'); bump(); return; }
    setPhase('map');
    bump();
  };

  const onOverlayDone = (res) => {
    const run = runRef.current;
    persist(run);
    if (res?.won) { setPhase('run-end'); bump(); return; }
    bump();
  };

  const abandon = () => {
    const run = runRef.current;
    if (run) { run.dead = true; run.pending = null; }
    persist(null);
    setSaved(null);
    setConfirmAbandon(false);
    runRef.current = null;
    setPhase('home');
    bump();
  };

  // ---------------------------------------------------------------- 渲染
  const run = runRef.current;
  let body = null;
  let overlayActive = false;

  if (phase === 'home') {
    body = <V5Title saved={saved} profile={profile} onNew={() => { setPhase('select'); bump(); }} onContinue={continueRun} onMode={(m) => { setModeTab(m); setPhase('modes'); bump(); }} />;
  } else if (phase === 'select') {
    body = <V5Select onBack={() => { setPhase('home'); bump(); }} onStart={startNew} />;
  } else if (phase === 'modes') {
    body = (
      <div className="v5-mode-shell">
        <V5Modes initialMode={modeTab} profile={profile} setProfile={setProfile} toast={toast}
          onExpedition={() => { setPhase('select'); bump(); }}
          onExit={() => { setPhase('home'); setRev((x) => x + 1); bump(); }} />
      </div>
    );
  } else if (phase === 'battle' && run && battleRef.current) {
    body = <V5Battle run={run} state={battleRef.current} onFinish={onBattleFinish} />;
  } else if (phase === 'run-end' && run) {
    body = <V5End run={run} onHome={() => { setSaved(null); runRef.current = null; battleRef.current = null; setPhase('home'); bump(); }} />;
  } else if (phase === 'map' && run) {
    const pend = run.pending;
    overlayActive = !!pend;
    let overlay = null;
    if (pend && pend.type === 'reward') overlay = <V5Reward run={run} onDone={onOverlayDone} />;
    else if (pend && pend.type === 'rest') overlay = <V5Rest run={run} onDone={onOverlayDone} />;
    else if (pend && pend.type === 'shop') overlay = <V5Shop run={run} onDone={onOverlayDone} />;
    else if (pend && pend.type === 'event') overlay = <V5Event run={run} onDone={onOverlayDone} />;
    else if (pend && pend.type === 'treasure') overlay = <V5Treasure run={run} onDone={onOverlayDone} />;
    body = (
      <>
        <V5Map run={run} onPick={pickNode} onDeck={() => setDeckOpen(true)} onAbandon={() => setConfirmAbandon(true)} onMenu={goHome} />
        {overlay}
        {overlayActive && (
          <button className="v5-float-deck v5-btn sm" onClick={(e) => { e.stopPropagation(); setDeckOpen(true); }}>牌组一览 · {run.deck.length} 张</button>
        )}
        {deckOpen && <V5DeckModal run={run} shuffled={overlayActive} onClose={() => setDeckOpen(false)} />}
        {confirmAbandon && (
          <div className="v5-modal-mask" onClick={() => setConfirmAbandon(false)}>
            <div className="v5-modal sm" onClick={(e) => e.stopPropagation()}>
              <div className="v5-modal-head">放弃本次远征？</div>
              <p className="v5-modal-text">当前进度（第 {run.act + 1} 幕 · {run.deck.length} 张牌）将被清除。</p>
              <div className="v5-modal-actions">
                <button className="v5-btn ghost" onClick={() => setConfirmAbandon(false)}>再想想</button>
                <button className="v5-btn red" onClick={abandon}>确认放弃</button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  } else {
    body = <V5Title saved={saved} profile={profile} onNew={() => { setPhase('select'); bump(); }} onContinue={continueRun} onMode={(m) => { setModeTab(m); setPhase('modes'); bump(); }} />;
  }

  return (
    <div className="v5-root" onClickCapture={() => hideTip()} onPointerDownCapture={(e) => { if (e.target && e.target.closest && e.target.closest('button')) hideTip(); }}>
      <div className="v5-bg" aria-hidden="true" />
      {body}
      {toastMsg && <div className="v5-toast">{toastMsg}</div>}
      <TipLayer />
    </div>
  );
}