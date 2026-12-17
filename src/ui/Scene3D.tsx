// @ts-nocheck
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Stage3D } from './stage/Stage3D.ts';

// ---------------------------------------------------------------------------
// WebGL capability probe. Three r163+ requires WebGL2; embedded webviews
// (in-app browsers, remote desktops, GPU-blocked profiles) often return null
// for `getContext('webgl2')`, which used to throw inside WebGLRenderer and
// take the whole app down through the error boundary. When that happens we
// render a lightweight 2D scene and feed DOM overlays a fixed slot layout.
// ---------------------------------------------------------------------------
function webgl2Available() {
  try {
    if (typeof document === 'undefined') return false;
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return false;
    try { gl.getExtension('WEBGL_lose_context')?.loseContext?.(); } catch (e) { /* ignore */ }
    return true;
  } catch (e) { return false; }
}

const FB_THEME = {
  blade: { top: '#0a0718', horizon: '#b43e55', glow: '#ffcf7a' },
  shrine: { top: '#0b0a24', horizon: '#c65f7d', glow: '#ffd6e2' },
  oni: { top: '#100611', horizon: '#b4432a', glow: '#ffc45c' },
  onmyo: { top: '#070d1c', horizon: '#3f6fb4', glow: '#9fd8ff' },
  shinobi: { top: '#06110f', horizon: '#2f8f7a', glow: '#a9ffe1' },
};

// Fallback slot layout (percent of the scene). Slots 0-1 front, 2 mid, 3-4 back — same as Stage3D.
const FB_X = [38, 62, 50, 38, 62];
const FB_UNIT_Y = { enemy: [34, 34, 27, 20, 20], player: [60, 60, 67, 74, 74] };
const FB_GROUND_Y = { enemy: [39, 39, 33, 26, 26], player: [66, 66, 73, 80, 80] };

export function makeFallbackSlots() {
  const out = { player: [], enemy: [], ground: { player: [], enemy: [] } };
  for (const side of ['player', 'enemy']) {
    for (let i = 0; i < 5; i++) {
      out[side].push({ x: FB_X[i], y: FB_UNIT_Y[side][i] });
      out.ground[side].push({ x: FB_X[i], y: FB_GROUND_Y[side][i] });
    }
  }
  return out;
}

export class FallbackStage {
  constructor(opts = {}) {
    this.mode = opts.mode || 'battle';
    this.fallback2d = true;
    this.onSlots = opts.onSlots || null;
    this.slotProjection = makeFallbackSlots();
    this._disposed = false;
    this._onResize = () => this.emitSlots();
    if (this.onSlots) {
      window.addEventListener('resize', this._onResize);
      this._raf = requestAnimationFrame(() => this.emitSlots());
    }
  }
  emitSlots() { if (!this._disposed && this.onSlots) this.onSlots(this.slotProjection); }
  setHero() {}
  syncUnits() {}
  playEventFx() {}
  setHighlights() {}
  triggerAttack() { return 460; }
  leaderAnchorPct(side) { return { x: 50, y: side === 'enemy' ? 13 : 89 }; }
  unitAnchorPct(ref) {
    if (!ref) return { x: 50, y: 50 };
    return { x: FB_X[ref.slot] ?? 50, y: FB_UNIT_Y[ref.side]?.[ref.slot] ?? 50 };
  }
  dispose() {
    this._disposed = true;
    try { cancelAnimationFrame(this._raf); } catch (e) { /* ignore */ }
    window.removeEventListener('resize', this._onResize);
  }
}

function FallbackScene({ mode = 'home', heroId = 'shrine' }) {
  const t = FB_THEME[heroId] || FB_THEME.shrine;
  return (
    <div className={`scene3d scene3d-fallback ${mode === 'home' ? 'home-scene' : 'battle-scene'} fb-mode-${mode}`}
      style={{ '--fb-top': t.top, '--fb-horizon': t.horizon, '--fb-glow': t.glow }}>
      <div className="fb2d-sky" />
      <div className="fb2d-glow" />
      <div className="fb2d-moon" />
      <div className="fb2d-ridge far" />
      <div className="fb2d-ridge near" />
      <div className="fb2d-torii" aria-hidden="true"><i /><i /><b /><b /></div>
      {mode === 'home'
        ? <div className="fb2d-hero" style={{ backgroundImage: `url(/art/hero_${heroId}.jpg)` }} />
        : <div className="fb2d-board" aria-hidden="true"><i /><i /><i /></div>}
      <div className="scene-vignette" />
      <div className="fb2d-badge">2D 兼容模式 · 当前环境未启用 WebGL，3D 场景已切换为 2D 兼容画面</div>
    </div>
  );
}

export function HomeScene({ heroId = 'shrine', quality = 'high' }) {
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const [failed, setFailed] = useState(false);
  const canGL = useMemo(() => webgl2Available(), []);
  useEffect(() => {
    if (!canGL || failed || !canvasRef.current) return;
    let stage;
    try {
      stage = new Stage3D(canvasRef.current, { mode: 'home', heroId, quality });
    } catch (e) {
      console.warn('WebGL unavailable, switching to 2D fallback', e);
      setFailed(true);
      return;
    }
    stageRef.current = stage;
    return () => { try { stage.dispose(); } catch (e) { /* ignore */ } stageRef.current = null; };
  }, [quality, canGL, failed]);
  useEffect(() => {
    if (stageRef.current) { try { stageRef.current.setHero(heroId); } catch (e) { /* ignore */ } }
  }, [heroId]);
  if (!canGL || failed) return <FallbackScene mode="home" heroId={heroId} />;
  return (
    <div className="scene3d home-scene">
      <canvas ref={canvasRef} className="scene3d-canvas" />
      <div className="scene-vignette" />
    </div>
  );
}

export function BattleScene({ heroId, quality = 'high', onSlots, onStage }) {
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const [failed, setFailed] = useState(false);
  const canGL = useMemo(() => webgl2Available(), []);
  const useFallback = !canGL || failed;

  // Real 3D stage
  useEffect(() => {
    if (useFallback || !canvasRef.current) return;
    let stage;
    try {
      stage = new Stage3D(canvasRef.current, { mode: 'battle', heroId, quality, onSlots });
    } catch (e) {
      console.warn('WebGL unavailable, switching to 2D fallback', e);
      setFailed(true);
      return;
    }
    stageRef.current = stage;
    onStage && onStage(stage);
    return () => { try { stage.dispose(); } catch (e) { /* ignore */ } stageRef.current = null; onStage && onStage(null); };
  }, [quality, useFallback]);

  // 2D fallback stage: same slot contract as Stage3D so placement, tokens and tactics overlays still work.
  useEffect(() => {
    if (!useFallback) return;
    const stage = new FallbackStage({ mode: 'battle', onSlots });
    onStage && onStage(stage);
    return () => { try { stage.dispose(); } catch (e) { /* ignore */ } onStage && onStage(null); };
  }, [useFallback]);

  useEffect(() => {
    if (stageRef.current) { try { stageRef.current.setHero(heroId); } catch (e) { /* ignore */ } }
  }, [heroId]);

  if (useFallback) return <FallbackScene mode="battle" heroId={heroId} />;
  return (
    <div className="scene3d battle-scene">
      <canvas ref={canvasRef} className="scene3d-canvas" />
      <div className="scene-vignette battle-vignette" />
    </div>
  );
}