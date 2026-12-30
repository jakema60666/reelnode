import React from 'react';
import { createRoot } from 'react-dom/client';

// Production canvas entry is reelnode-mvp.html (served by server/index.mjs).
// This shell is no longer a production entry: redirect under http(s), show instructions under file:.
const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
if (isHttp && !window.location.pathname.endsWith('/reelnode-mvp.html')) {
  window.location.replace('/reelnode-mvp.html');
}

const ShellNotice: React.FC = () => (
  <main style={{ fontFamily: 'system-ui, sans-serif', padding: 32, maxWidth: 640, margin: '0 auto', lineHeight: 1.6 }}>
    <h1>ReelNode · 无限画布 AI 视频创作台</h1>
    <p>生产画布入口已统一为 <code>reelnode-mvp.html</code>，本页面不再作为生产画布使用。</p>
    <ul>
      <li>本地服务端模式：运行 <code>npm run server</code>，访问 <code>http://127.0.0.1:8787/reelnode-mvp.html</code>。</li>
      <li>Electron 桌面端：会自动优先连接本地服务端或直接加载内置 <code>reelnode-mvp.html</code>。</li>
    </ul>
  </main>
);

const rootEl = document.getElementById('root');
if (!isHttp && rootEl) {
  createRoot(rootEl).render(<ShellNotice />);
}
