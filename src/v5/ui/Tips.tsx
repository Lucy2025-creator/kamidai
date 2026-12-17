// @ts-nocheck
// KAMIDAI v5.1 · 全局悬浮 / 长按提示层（技能、状态、关键词、卡牌、遗物、药水、地图节点通用）
import React, { useEffect, useRef, useState } from 'react';

let listener = null;
let tipState = { open: false, node: null, x: 0, y: 0 };

function emit() { if (listener) listener({ ...tipState }); }

export function showTip(node, clientX = 0, clientY = 0) {
  tipState = { open: true, node, x: clientX, y: clientY };
  emit();
}
export function moveTip(clientX, clientY) {
  if (!tipState.open) return;
  tipState = { ...tipState, x: clientX, y: clientY };
  emit();
}
export function hideTip() {
  if (!tipState.open) return;
  tipState = { open: false, node: null, x: 0, y: 0 };
  emit();
}

let lpTimer = null;
let lpStart = null;
let lpShownAt = 0;
function clearLongPress() {
  if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
  lpStart = null;
}
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => {
    if (lpStart && Math.hypot(e.clientX - lpStart.x, e.clientY - lpStart.y) > 10) clearLongPress();
  }, true);
  window.addEventListener('pointerup', () => {
    clearLongPress();
    if (lpShownAt && Date.now() - lpShownAt < 900) setTimeout(() => hideTip(), 160);
  }, true);
  window.addEventListener('pointercancel', () => clearLongPress(), true);
  window.addEventListener('blur', () => clearLongPress());
  // 长按查看描述后松手不应触发卡牌选中/出牌：捕获阶段吞掉紧随其后的一次 click
  window.addEventListener('click', (e) => {
    if (lpShownAt && Date.now() - lpShownAt < 800) {
      lpShownAt = 0;
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
}

/** 返回可展开到任意元素上的事件处理（悬浮即时显示 / 触屏长按 420ms 显示；拖动超过 10px 自动取消长按） */
export function tip(node, opts = {}) {
  if (!node) return {};
  const place = (x, y) => {
    const w = opts.w || 280;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const x2 = Math.max(8, Math.min(vw - w - 8, x + 18));
    const y2 = Math.max(8, Math.min(vh - 220, y + 16));
    return [x2, y2];
  };
  return {
    onMouseEnter: (e) => { const [x, y] = place(e.clientX, e.clientY); showTip(node, x, y); },
    onMouseMove: (e) => { if (tipState.open) moveTip(e.clientX, e.clientY); },
    onMouseLeave: hideTip,
    onPointerDown: (e) => {
      if (opts.onPointerDown) opts.onPointerDown(e);
      if (e.pointerType === 'touch') {
        clearLongPress();
        lpStart = { x: e.clientX, y: e.clientY };
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (!window.__v5Dragging && lpStart) { const [x, y] = place(lpStart.x, lpStart.y); lpShownAt = Date.now(); showTip(node, x, y); }
          lpStart = null;
        }, 420);
      }
    },
    onPointerUp: () => { clearLongPress(); },
    onPointerCancel: () => { clearLongPress(); hideTip(); },
    onContextMenu: (e) => { e.preventDefault(); const [x, y] = place(e.clientX, e.clientY); showTip(node, x, y); },
  };
}

export function TipLayer() {
  const [st, setSt] = useState(tipState);
  const ref = useRef(null);
  useEffect(() => {
    listener = (s) => setSt(s);
    return () => { listener = null; };
  }, []);
  // 点击任意处 / 触屏松开后延迟关闭
  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setTimeout(() => hideTip(), 140); };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);
  if (!st.open || !st.node) return null;
  return (
    <div ref={ref} className="v5-tip-layer" style={{ left: st.x, top: st.y }} onMouseLeave={hideTip} onClick={(e) => e.stopPropagation()}>
      {st.node}
    </div>
  );
}