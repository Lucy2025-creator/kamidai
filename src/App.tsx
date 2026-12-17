// @ts-nocheck
// KAMIDAI v5 · 入口：炉石传说式对局 × 杀戮尖塔式路线；全部 2D（CSS/SVG）渲染，不依赖 WebGL
import React from 'react';
import V5App from './v5/V5App.tsx';

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('KAMIDAI runtime error', error, info); }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 60, color: '#f4ead6', fontFamily: 'serif', background: '#120e1c', minHeight: '100vh' }}>
          <h1 style={{ fontSize: 36 }}>神代牌战遇到了意外</h1>
          <p style={{ opacity: 0.8 }}>请刷新页面重试。你的远征进度已保存在本地。</p>
          <pre style={{ whiteSpace: 'pre-wrap', opacity: 0.6, fontSize: 12 }}>{String(this.state.error?.stack || this.state.error)}</pre>
          <button onClick={() => location.reload()} style={{ padding: '12px 24px', marginTop: 20 }}>刷新页面</button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <V5App />
    </ErrorBoundary>
  );
}