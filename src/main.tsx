import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './v5/v5-base.css';
import './v5/v5-ui.css';
import './v5/v5-plus.css';
import './v5/v5-mobile.css';
import './v5/v5-hs.css';   // v5.4 · 炉石移动端风格 UI 重设计（最后加载，覆盖前者）
import './v5/v6-redesign.css'; // v6 · 真实卡面 + 木质棋盘 + 视差动效 + 专家 AI 面板
import './v5/v62-battle.css'; // v6.2 · 炉石式对局界面（网格布局 / 高清卡面 / 出牌演出）
import './v5/v64-battle.css'; // v6.4 · 炉石式对战区重做（1280×800 / 430×900 设计画布 + 视差 + 拖拽箭头）

createRoot(document.getElementById('root')!).render(<App />);
