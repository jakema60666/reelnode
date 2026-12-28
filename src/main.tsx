import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DirectorStageModal } from './components/DirectorStageModal';

// The production canvas is reelnode-mvp.html (served by server/index.mjs);
// this React entry hosts the 3D director stage for the Electron shell.
const App: React.FC = () => {
  const [stageOpen, setStageOpen] = useState(false);
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>ReelNode · 无限画布 AI 视频创作台</h1>
      <p>画布主界面见 reelnode-mvp.html；此处为 Electron 壳的 React 入口。</p>
      <button onClick={() => setStageOpen(true)}>打开 3D 导演台</button>
      <DirectorStageModal
        open={stageOpen}
        onClose={() => setStageOpen(false)}
        onExportFrame={() => setStageOpen(false)}
      />
    </main>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) createRoot(rootEl).render(<App />);
