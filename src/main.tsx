import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './v5/v5-base.css';
import './v5/v5-ui.css';
import './v5/v5-plus.css';
import './v5/v5-mobile.css';
import './v5/v5-hs.css';   // v5.4 · 炉石移动端风格 UI 重设计（最后加载，覆盖前者）

createRoot(document.getElementById('root')!).render(<App />);