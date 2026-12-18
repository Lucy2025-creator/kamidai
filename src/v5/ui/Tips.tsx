// @ts-nocheck
// KAMIDAI v5.1 · 全局悬浮 / 长按提示层（技能、状态、关键词、卡牌、遗物、药水、地图节点通用）
// v6.4：自适应视口定位 —— 任何位置弹出都不会超出浏览器下沿/左右边界，超高时可滚动。
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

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
  return {
    onMouseEnter: (e) => { showTip(node, e.clientX, e.clientY); },
    onMouseMove: (e) => { if (tipState.open) moveTip(e.clientX, e.clientY); },
    onMouseLeave: hideTip,
    onPointerDown: (e) => {
      if (opts.onPointerDown) opts.onPointerDown(e);
      if (e.pointerType === 'touch') {
        clearLongPress();
        lpStart = { x: e.clientX, y: e.clientY };
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (!window.__v5Dragging && lpStart) { lpShownAt = Date.now(); showTip(node, lpStart.x, lpStart.y); }
          lpStart = null;
        }, 420);
      }
    },
    onPointerUp: () => { clearLongPress(); },
    onPointerCancel: () => { clearLongPress(); hideTip(); },
    onContextMenu: (e) => { e.preventDefault(); showTip(node, e.clientX, e.clientY); },
  };
}

export function TipLayer() {
  const [st, setSt] = useState(tipState);
  const [pos, setPos] = useState(null); // { left, top, maxH }
  const ref = useRef(null);
  useEffect(() => {
    listener = (s) => { setPos(null); setSt(s); };
    return () => { listener = null; };
  }, []);
  // 点击任意处 / 触屏松开后延迟关闭
  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setTimeout(() => hideTip(), 140); };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);
  // 渲染后测量真实尺寸，再按视口钳制（优先右下；放不下则翻到左上；最终 clamp 到 8px 边距内）
  useLayoutEffect(() => {
    if (!st.open || !st.node) return;
    const el = ref.current;
    if (!el) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const pad = 8, gapX = 16, gapY = 14;
    const maxH = Math.max(160, vh - pad * 2);
    el.style.maxHeight = maxH + 'px';
    const r = el.getBoundingClientRect();
    const w = r.width, h = Math.min(r.height, maxH);
    let left = st.x + gapX;
    if (left + w > vw - pad) {
      // 右侧放不下：先试左侧
      if (st.x - gapX - w >= pad) left = st.x - gapX - w;
      else left = vw - pad - w;
    }
    left = Math.max(pad, Math.min(vw - pad - w, left));
    let top = st.y + gapY;
    if (top + h > vh - pad) {
      if (st.y - gapY - h >= pad) top = st.y - gapY - h;   // 翻到光标上方
      else top = Math.max(pad, vh - pad - h);               // 仍放不下：贴底（配合 maxHeight 滚动）
    }
    top = Math.max(pad, Math.min(vh - pad - h, top));
    setPos({ left: Math.round(left), top: Math.round(top), maxH });
  }, [st.open, st.node, st.x, st.y]);
  if (!st.open || !st.node) return null;
  const style = pos
    ? { left: pos.left, top: pos.top, maxHeight: pos.maxH }
    : { left: st.x, top: st.y, maxHeight: Math.max(160, (typeof window !== 'undefined' ? window.innerHeight : 800) - 16), visibility: 'hidden' };
  return (
    <div ref={ref} className="v5-tip-layer" style={style} onMouseLeave={hideTip} onClick={(e) => e.stopPropagation()}>
      {st.node}
    </div>
  );
}