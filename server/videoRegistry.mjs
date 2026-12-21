/**
 * 可插拔视频模型注册表（API BYOK 可选兜底）
 * + 第一类网页订阅桥接模式（Web Bridge / 零 API Key：Nano Banana 3 / Veo / Omni / Google Flow）
 * + 视频后处理扩展槽（Neural Lip-Sync / 2x-4x-6x Upscale / 60fps Frame Interpolation）
 */
export const WEB_BRIDGE_REGISTRY = {
  'nano-banana-3-web': {
    id: 'nano-banana-3-web',
    kind: 'image',
    label: 'Nano Banana 3 · Gemini 网页',
    mode: 'WEB_BRIDGE',
    requiresApiKey: false,
    defaultUrl: 'https://gemini.google.com/app',
    urlEnvKey: 'GEMINI_WEB_URL',
    defaultExt: 'png',
    aspectRatios: ['16:9', '9:16', '3:4', '1:1', '4:3'],
  },
  'veo-web': {
    id: 'veo-web',
    kind: 'video',
    label: 'Veo · Gemini 网页',
    mode: 'WEB_BRIDGE',
    requiresApiKey: false,
    defaultUrl: 'https://gemini.google.com/app',
    urlEnvKey: 'GEMINI_WEB_URL',
    defaultExt: 'mp4',
    maxRefs: 3,
    durationRange: [4, 8],
  },
  'omni-flow-web': {
    id: 'omni-flow-web',
    kind: 'video',
    label: 'Omni · Google Flow',
    mode: 'WEB_BRIDGE',
    requiresApiKey: false,
    defaultUrl: 'https://labs.google/fx/tools/flow',
    urlEnvKey: 'GOOGLE_FLOW_URL',
    defaultExt: 'mp4',
    maxRefs: 5,
    nativeAudioSync: true,
    durationRange: [8, 10],
  },
  'flow-veo-web': {
    id: 'flow-veo-web',
    kind: 'video',
    label: 'Veo · Google Flow',
    mode: 'WEB_BRIDGE',
    requiresApiKey: false,
    defaultUrl: 'https://labs.google/fx/tools/flow',
    urlEnvKey: 'GOOGLE_FLOW_URL',
    defaultExt: 'mp4',
    maxRefs: 3,
    durationRange: [5, 8],
  },
};

export function resolveWebBridgeProvider(providerId, env = process.env) {
  const meta = WEB_BRIDGE_REGISTRY[providerId];
  if (!meta) return { ok: false, error: `UNKNOWN_WEB_PROVIDER:${providerId}` };
  const overrideUrl = String(env[meta.urlEnvKey] || '').trim();
  const targetUrl = overrideUrl || meta.defaultUrl;
  return {
    ok: true,
    mode: 'WEB_BRIDGE',
    requiresApiKey: false,
    providerId: meta.id,
    targetUrl,
    meta: { ...meta, targetUrl },
  };
}

export const VIDEO_ADAPTER_REGISTRY = {
  'veo-3.1-generate-preview': { label: 'Veo 3.1', envKey: 'GEMINI_API_KEY', ratePerSec720p: 0.30, ratePerSec1080p: 0.40 },
  'gemini-omni-flow': { label: 'Gemini Omni (Flow)', envKey: 'GEMINI_API_KEY', ratePerSec720p: 0.35, ratePerSec1080p: 0.48 },
  'gemini-omni-flash-flow': { label: 'Gemini Omni Flash (Flow)', envKey: 'GEMINI_API_KEY', ratePerSec720p: 0.12, ratePerSec1080p: 0.18 },
  'kling-3.0': { label: 'Kling 3.0', envKey: 'KLING_API_KEY', ratePerSec720p: 0.18, ratePerSec1080p: 0.28 },
  'seedance-2.0': { label: 'Seedance 2.0', envKey: 'SEEDANCE_API_KEY', ratePerSec720p: 0.16, ratePerSec1080p: 0.24 },
  'wan-2.6': { label: 'Wan 2.6', envKey: 'WAN_API_KEY', ratePerSec720p: 0.10, ratePerSec1080p: 0.16 },
};

export const POST_PROCESS_REGISTRY = {
  'neural-lipsync': {
    label: 'Neural Lip-Sync（口型同步）',
    mode: 'EXTERNAL_BYOK_ENDPOINT',
    envKey: 'LIPSYNC_API_URL',
    keyEnv: 'LIPSYNC_API_KEY',
    ratePerSec: 0.08,
    supportedModes: ['portrait', 'multi-speaker'],
  },
  'video-upscale': {
    label: 'Video Upscale（2×/4×/6× 超分）',
    mode: 'EXTERNAL_BYOK_ENDPOINT',
    envKey: 'UPSCALE_API_URL',
    keyEnv: 'UPSCALE_API_KEY',
    ratePerSec: 0.05,
    scales: [2, 4, 6],
  },
  'frame-interp-60fps': {
    label: '60fps Frame Interpolation（补帧）',
    mode: 'EXTERNAL_BYOK_ENDPOINT',
    envKey: 'INTERP_API_URL',
    keyEnv: 'INTERP_API_KEY',
    ratePerSec: 0.04,
    targetFps: 60,
  },
};

export function resolveVideoAdapter(modelId, env = process.env, demoMode = false) {
  if (WEB_BRIDGE_REGISTRY[modelId]) {
    return resolveWebBridgeProvider(modelId, env);
  }
  const meta = VIDEO_ADAPTER_REGISTRY[modelId];
  if (!meta) return { ok: false, error: `UNKNOWN_MODEL:${modelId}` };
  if (demoMode) return { ok: true, mode: 'demo', modelId, meta };
  const key = String(env[meta.envKey] || '').trim();
  if (!key) {
    return { ok: false, error: `MISSING_ENV:${meta.envKey}`, modelId, meta };
  }
  return { ok: true, mode: 'api', modelId, meta };
}

export function estimateVideoAdapterCost(modelId, durationSec = 5, resolution = '1080p') {
  if (WEB_BRIDGE_REGISTRY[modelId]) return 0; // Web subscription bridge = $0 API cost
  const meta = VIDEO_ADAPTER_REGISTRY[modelId] || VIDEO_ADAPTER_REGISTRY['veo-3.1-generate-preview'];
  const rate = resolution === '720p' ? meta.ratePerSec720p : meta.ratePerSec1080p;
  return Number((Math.max(1, Number(durationSec) || 5) * rate).toFixed(4));
}

export function resolvePostProcessAdapter(adapterId, env = process.env, demoMode = false) {
  const meta = POST_PROCESS_REGISTRY[adapterId];
  if (!meta) return { ok: false, error: `UNKNOWN_POST_ADAPTER:${adapterId}` };
  if (demoMode) {
    return { ok: true, mode: 'demo', adapterId, executionType: meta.mode, meta };
  }
  const url = String(env[meta.envKey] || '').trim();
  if (!url) {
    return { ok: false, error: `MISSING_ENV:${meta.envKey}`, adapterId, executionType: meta.mode, meta };
  }
  const apiKey = String(env[meta.keyEnv] || '').trim();
  if (!apiKey) {
    return { ok: false, error: `MISSING_ENV:${meta.keyEnv}`, adapterId, executionType: meta.mode, meta };
  }
  return { ok: true, mode: 'api', adapterId, executionType: meta.mode, endpointConfigured: true, meta };
}

export function estimatePostProcessCost(adapterId, durationSec = 5, options = {}) {
  const meta = POST_PROCESS_REGISTRY[adapterId];
  if (!meta) return 0;
  const sec = Math.max(1, Number(durationSec) || 5);
  let multiplier = 1;
  if (adapterId === 'video-upscale') {
    const scale = Number(options.scale || 2);
    multiplier = scale >= 6 ? 2.5 : scale >= 4 ? 1.6 : 1;
  }
  return Number((sec * meta.ratePerSec * multiplier).toFixed(4));
}
