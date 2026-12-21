import React, { useEffect, useRef, useState } from 'react';
import {
  CAMERA_PRESETS,
  createDefaultStageObjects,
  projectPoint3D,
  fovToFocalLengthMm,
  buildKeyframeMetadata,
} from '../lib/directorStage3d.js';

export interface DirectorStageModalProps {
  open: boolean;
  onClose: () => void;
  onExportFrame: (payload: { dataUrl: string; metadata: ReturnType<typeof buildKeyframeMetadata> }) => void;
}

export const DirectorStageModal: React.FC<DirectorStageModalProps> = ({ open, onClose, onExportFrame }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [camera, setCamera] = useState({ ...CAMERA_PRESETS.wide });
  const [objects, setObjects] = useState(() => createDefaultStageObjects());

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#090b10';
    ctx.fillRect(0, 0, w, h);

    // Draw floor grid
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.lineWidth = 1;
    for (let i = -5; i <= 5; i++) {
      const a = projectPoint3D([i, 0, -5], camera, w, h);
      const b = projectPoint3D([i, 0, 5], camera, w, h);
      if (a && b) {
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      const c = projectPoint3D([-5, 0, i], camera, w, h);
      const d = projectPoint3D([5, 0, i], camera, w, h);
      if (c && d) {
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
      }
    }

    // Painter's algorithm sort
    const sorted = [...objects].map((o) => {
      const p = projectPoint3D([o.x, o.y + (o.h || 0.7) / 2, o.z], camera, w, h);
      return { o, depth: p ? p.z : 9999 };
    }).sort((a, b) => b.depth - a.depth);

    for (const { o } of sorted) {
      if (o.type === 'mannequin') {
        const foot = projectPoint3D([o.x, 0, o.z], camera, w, h);
        const shoulder = projectPoint3D([o.x, o.h * 0.78, o.z], camera, w, h);
        const head = projectPoint3D([o.x, o.h * 0.92, o.z], camera, w, h);
        if (!foot || !shoulder || !head) continue;
        const bodyW = Math.max(8, (o.r || 0.28) * 1.6 * shoulder.scale);
        ctx.fillStyle = o.color;
        ctx.fillRect(shoulder.x - bodyW / 2, shoulder.y, bodyW, Math.max(12, foot.y - shoulder.y));
        ctx.beginPath();
        ctx.arc(head.x, head.y, Math.max(5, (o.r || 0.28) * 0.65 * head.scale), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(o.label, head.x, head.y - 12);
      } else {
        const base = projectPoint3D([o.x, o.h / 2, o.z], camera, w, h);
        if (!base) continue;
        const bw = Math.max(10, (o.w || 0.7) * base.scale);
        const bh = Math.max(10, (o.h || 0.6) * base.scale);
        ctx.fillStyle = o.color;
        ctx.fillRect(base.x - bw / 2, base.y - bh / 2, bw, bh);
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.strokeRect(base.x - bw / 2, base.y - bh / 2, bw, bh);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(o.label, base.x, base.y - bh / 2 - 6);
      }
    }

    // HUD
    ctx.fillStyle = 'rgba(15,23,42,0.78)';
    ctx.fillRect(10, 10, 290, 24);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '11px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`AZ:${Math.round(camera.azimuth)}° PITCH:${Math.round(camera.pitch)}° ${fovToFocalLengthMm(camera.fovDeg)}mm FOV:${Math.round(camera.fovDeg)}°`, 18, 26);
  }, [open, camera, objects]);

  if (!open) return null;

  const handleAddMannequin = () => {
    const idx = objects.filter((o) => o.type === 'mannequin').length + 1;
    setObjects((prev) => [...prev, { id: `actor_${Date.now()}`, type: 'mannequin', label: `角色 ${idx}`, x: (Math.random() - 0.5) * 4, y: 0, z: (Math.random() - 0.5) * 3, h: 1.72, r: 0.28, color: '#34d399' }]);
  };

  const handleAddProp = () => {
    const idx = objects.filter((o) => o.type === 'box').length + 1;
    setObjects((prev) => [...prev, { id: `prop_${Date.now()}`, type: 'box', label: `道具 ${idx}`, x: (Math.random() - 0.5) * 4, y: 0, z: (Math.random() - 0.5) * 3, w: 0.7, h: 0.65, d: 0.7, color: '#fbbf24' }]);
  };

  const handleExport = () => {
    if (!canvasRef.current) return;
    const dataUrl = canvasRef.current.toDataURL('image/png');
    const metadata = buildKeyframeMetadata(camera, objects, canvasRef.current.width, canvasRef.current.height);
    onExportFrame({ dataUrl, metadata });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ width: 720 }}>
        <div className="modal-header">
          <h3>3D 导演台 · 机位调度</h3>
          <button onClick={onClose}>关闭</button>
        </div>
        <canvas ref={canvasRef} width={680} height={340} style={{ width: '100%', borderRadius: 8, border: '1px solid #334155' }} />
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          {Object.values(CAMERA_PRESETS).map((p) => (
            <button key={p.id} onClick={() => setCamera({ ...p })}>{p.label}</button>
          ))}
          <button onClick={handleAddMannequin}>+ 人物站位</button>
          <button onClick={handleAddProp}>+ 道具箱</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginTop: 10 }}>
          <label>方位角 {Math.round(camera.azimuth)}°
            <input type="range" min={-180} max={180} value={camera.azimuth} onChange={(e) => setCamera({ ...camera, azimuth: Number(e.target.value) })} />
          </label>
          <label>俯仰角 {Math.round(camera.pitch)}°
            <input type="range" min={-35} max={60} value={camera.pitch} onChange={(e) => setCamera({ ...camera, pitch: Number(e.target.value) })} />
          </label>
          <label>焦段 FOV {Math.round(camera.fovDeg)}° ({fovToFocalLengthMm(camera.fovDeg)}mm)
            <input type="range" min={20} max={90} value={camera.fovDeg} onChange={(e) => setCamera({ ...camera, fovDeg: Number(e.target.value) })} />
          </label>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button onClick={handleExport}>导出机位参考帧 PNG</button>
        </div>
      </div>
    </div>
  );
};
