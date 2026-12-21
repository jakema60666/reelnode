/**
 * Round 2 竞品超越功能纯函数模块：
 * - Outpaint 扩图几何计算
 * - Inpaint/Erase 蒙版校验
 * - Multi-Angle 8x4x3 环绕矩阵生成器
 * - 模板脱敏导出（剥离 API Key、绝对路径、内联二进制 Base64）
 */
const RATIO_MAP = {
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:3': 4 / 3,
  '3:4': 3 / 4,
  '21:9': 21 / 9,
};

export function computeOutpaintGeometry(srcW, srcH, targetRatio = '16:9', anchor = 'center') {
  const ratio = RATIO_MAP[targetRatio] || (16 / 9);
  const srcRatio = srcW / Math.max(1, srcH);
  let outW = srcW;
  let outH = srcH;
  if (ratio > srcRatio) outW = Math.round(srcH * ratio);
  else outH = Math.round(srcW / ratio);

  const extraX = Math.max(0, outW - srcW);
  const extraY = Math.max(0, outH - srcH);
  const padLeft = anchor === 'left' ? 0 : (anchor === 'right' ? extraX : Math.floor(extraX / 2));
  const padTop = anchor === 'top' ? 0 : (anchor === 'bottom' ? extraY : Math.floor(extraY / 2));

  return {
    outW, outH,
    padLeft, padRight: extraX - padLeft,
    padTop, padBottom: extraY - padTop,
  };
}

export function validateMaskPayload(mask = {}) {
  const feather = Number(mask.featherPx ?? 8);
  if (!Number.isFinite(feather) || feather < 0 || feather > 32) {
    return { ok: false, error: '羽化半径必须在 0–32px 之间' };
  }
  const hasArea = Array.isArray(mask.strokes) && mask.strokes.length > 0;
  if (!hasArea) return { ok: false, error: '请先绘制需要重绘/擦除的蒙版区域' };
  const prompt = String(mask.prompt || '').trim() || '无缝擦除选定区域并智能补全背景光影与纹理';
  return { ok: true, featherPx: feather, mode: mask.mode || 'erase', prompt };
}

export const ORBIT_PRESETS = {
  turnaround4: [
    { id: 'front', label: '正面 0°' }, { id: 'right', label: '右侧 90°' },
    { id: 'back', label: '背面 180°' }, { id: 'left', label: '左侧 270°' },
  ],
  orbit8: [
    { id: 'a0', label: '0°' }, { id: 'a45', label: '45°' }, { id: 'a90', label: '90°' }, { id: 'a135', label: '135°' },
    { id: 'a180', label: '180°' }, { id: 'a225', label: '225°' }, { id: 'a270', label: '270°' }, { id: 'a315', label: '315°' },
  ],
  cinematic12: Array.from({ length: 12 }, (_, i) => ({ id: `c_${i}`, label: `角度 ${i + 1}` })),
};

export function buildOrbitMatrix(preset = 'turnaround4', selectedIds = null, unitCostUsd = 0.04) {
  const all = ORBIT_PRESETS[preset] || ORBIT_PRESETS.turnaround4;
  const picked = Array.isArray(selectedIds) && selectedIds.length > 0
    ? all.filter((item) => selectedIds.includes(item.id))
    : all;
  return {
    preset,
    count: picked.length,
    angles: picked,
    estimatedCostUsd: Number((picked.length * unitCostUsd).toFixed(4)),
  };
}

export function sanitizeTemplateExport(subgraph) {
  const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|authorization)/i;
  const ABS_PATH_RE = /^(\/Users\/|\/home\/|[A-Za-z]:\\)/;
  const BASE64_RE = /^data:[a-z0-9/+-]+;base64,/i;

  function clean(val, key = '') {
    if (SECRET_KEY_RE.test(key)) return undefined;
    if (typeof val === 'string') {
      if (BASE64_RE.test(val)) return '';
      if (ABS_PATH_RE.test(val)) return '';
      return val.replace(/AIza[0-9A-Za-z_-]{20,}/g, '').replace(/sk-[0-9A-Za-z_-]{16,}/g, '');
    }
    if (Array.isArray(val)) return val.map((item) => clean(item));
    if (val && typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        const cleaned = clean(v, k);
        if (cleaned !== undefined) out[k] = cleaned;
      }
      return out;
    }
    return val;
  }

  return clean(subgraph);
}
