import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { CHINESE_CHARS_PER_SEC_NOMINAL } from '../src/core/segmentRules.js';
import {
  H3_TASK_TYPES,
  H3_RETENTION_TERMS,
  H3_CAMERA_MOVEMENTS,
  mapH3CameraMovement,
  mapH3RetentionTerm,
} from '../src/core/protocolPromptCompiler.js';
import {
  assertSafeOutboundUrlWithDns,
  fetchPinnedSafeUrl,
  isLoopbackLiteralIp,
  readStreamWithLimit,
} from './securityR2.mjs';

export { H3_TASK_TYPES, H3_RETENTION_TERMS, H3_CAMERA_MOVEMENTS, mapH3CameraMovement, mapH3RetentionTerm };

export const H3_LIMITS = {
  minDurationSec: 4,
  maxDurationSec: 15,
  fps: 24,
  fl2vaMaxKeyframes: 2,
  ref2vaMaxImages: 9,
  ref2vaMaxVideos: 3,
  ref2vaMaxAudio: 3,
  ref2vaMaxTotal: 12,
  defaultMp: 0.65,
  standardMp: 0.98,
  highMp: 1.2,
  ultraMp: 2.0,
};

export const H3_MODES = ['t2va', 'i2va', 'fl2va', 'ref2va'];
export const H3_TARGETS = ['local_comfyui', 'local_metal', 'cloud_runpod', 'cloud_serverless'];

const VALID_QUALITY_TIERS = {
  fast: 0.65,
  standard: 0.98,
  high: 1.2,
  ultra: 2.0,
};

const EXCLUDED_REGIONS = new Set([
  'EU', 'UK', 'GB', 'KR', 'SOUTH KOREA', 'KOREA', 'US', 'USA', 'UNITED STATES',
  'DE', 'FR', 'IT', 'ES', 'NL', 'SE', 'PL', 'BE', 'AT', 'IE', 'DK', 'FI', 'PT',
]);

export const H3_COMPUTE_PROFILES = {
  '8gb': {
    tier: '8gb',
    label: '8 GB VRAM (Experimental)',
    target: 'local_comfyui',
    quantization: 'pruned_int8_convrot + aggressive_cpu_offload',
    textEncoder: 'nvfp4_awq',
    steps: 6,
    recommendedMp: 0.65,
    maxRecommendedDurationSec: 6,
    experimental: true,
    notes: 'Experimental low-VRAM path; enable tiled VAE decode and CPU offload.',
    endpointHint: 'http://<host>:8188',
  },
  '12-16gb': {
    tier: '12-16gb',
    label: '12–16 GB VRAM (Quantized + Offload)',
    target: 'local_comfyui',
    quantization: 'pruned_int8_convrot + block_offload',
    textEncoder: 'nvfp4_awq',
    steps: 8,
    recommendedMp: 0.65,
    maxRecommendedDurationSec: 10,
    experimental: false,
    notes: 'Use block-level offload with Turbo 6–8 steps at 0.65 MP for predictable latency.',
    endpointHint: 'http://<host>:8188',
  },
  '24gb': {
    tier: '24gb',
    label: '24 GB VRAM (RTX 3090 / 4090 Sweet Spot)',
    target: 'local_comfyui',
    quantization: 'pruned_int8_convrot',
    textEncoder: 'nvfp4_awq',
    steps: 8,
    recommendedMp: 0.98,
    maxRecommendedDurationSec: 15,
    experimental: false,
    notes: 'Recommended local profile: pruned_int8_convrot + nvfp4_awq + Turbo 6–8 steps.',
    endpointHint: 'http://<host>:8188',
  },
  '48gb+': {
    tier: '48gb+',
    label: '48 GB+ VRAM (Workstation Higher Precision)',
    target: 'local_comfyui',
    quantization: 'bf16_or_fp8_e4m3fn',
    textEncoder: 'fp8_or_bf16',
    steps: 8,
    recommendedMp: 1.2,
    maxRecommendedDurationSec: 15,
    experimental: false,
    notes: 'Higher precision weights without aggressive offload; supports 1.2–2.0 MP runs.',
    endpointHint: 'http://<host>:8188',
  },
  datacenter: {
    tier: 'datacenter',
    label: 'Datacenter H200 / B200 (vdn-minimax-h3 8-step)',
    target: 'cloud_serverless',
    quantization: 'bf16_native_vdn',
    textEncoder: 'bf16_native',
    steps: 8,
    recommendedMp: 2.0,
    maxRecommendedDurationSec: 15,
    experimental: false,
    notes: 'High-throughput vdn-minimax-h3 8-step deployment via cloud worker or RunPod.',
    endpointHint: 'https://<cloud-worker-host>',
  },
  apple_silicon: {
    tier: 'apple_silicon',
    label: 'Apple Silicon (antirez/h3.c Metal-native)',
    target: 'local_metal',
    quantization: 'metal_q8_native',
    textEncoder: 'metal_native',
    steps: 8,
    recommendedMp: 0.65,
    maxRecommendedDurationSec: 10,
    experimental: false,
    notes: 'Runs locally through antirez/h3.c Metal-native runtime using unified memory.',
    endpointHint: 'http://<host>:8188',
  },
};

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Recommend an optimal MiniMax H3 local/cloud compute profile based on hardware specs.
 */
function parseGbNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const m = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)/);
    return m ? Number(m[1]) : 0;
  }
  return 0;
}

export function recommendH3Profile(hardware = {}) {
  const outer = hardware && typeof hardware === 'object' ? hardware : {};
  const hw = outer.hardware && typeof outer.hardware === 'object' ? { ...outer.hardware, ...outer } : outer;
  const platform = cleanStr(hw.platform || hw.os || hw.arch || hw.vendor || hw.chip || hw.device || '').toLowerCase();
  const gpuName = cleanStr(hw.gpu || hw.gpuName || '').toLowerCase();
  const vramGb = parseGbNumber(hw.vramGb ?? hw.vram ?? 0);
  const unifiedMemoryGb = parseGbNumber(hw.unifiedMemoryGb ?? hw.ramGb ?? 0);
  const mode = cleanStr(hw.mode || 'fl2va').toLowerCase();

  let selectedKey = '24gb';
  if (
    hw.appleSilicon === true ||
    /apple|m1|m2|m3|m4|metal|arm64/.test(`${platform} ${gpuName}`)
  ) {
    selectedKey = 'apple_silicon';
  } else if (
    hw.datacenter === true ||
    /h200|b200|h100|a100|datacenter|cloud/.test(`${platform} ${gpuName}`) ||
    vramGb >= 80
  ) {
    selectedKey = 'datacenter';
  } else if (vramGb >= 48) {
    selectedKey = '48gb+';
  } else if (vramGb >= 20) {
    selectedKey = '24gb';
  } else if (vramGb >= 12) {
    selectedKey = '12-16gb';
  } else if (vramGb > 0 && vramGb < 12) {
    selectedKey = '8gb';
  } else if (unifiedMemoryGb >= 24 && !gpuName) {
    selectedKey = 'apple_silicon';
  }

  const profile = { ...H3_COMPUTE_PROFILES[selectedKey] };
  const conditioning = {
    fl2va: {
      maxKeyframes: H3_LIMITS.fl2vaMaxKeyframes,
      rule: '0–2 keyframes matching canvas aspect ratio',
    },
    ref2va: {
      maxImages: H3_LIMITS.ref2vaMaxImages,
      maxVideos: H3_LIMITS.ref2vaMaxVideos,
      maxAudio: H3_LIMITS.ref2vaMaxAudio,
      maxTotal: H3_LIMITS.ref2vaMaxTotal,
      preserveSlotOrder: true,
      rule: 'Up to 9 images + 3 videos + 3 audio (max 12 files total), preserving exact slot order',
    },
  };

  return {
    ok: true,
    profile,
    requestedMode: H3_MODES.includes(mode) ? mode : 'fl2va',
    conditioning,
    licenseNotice: checkH3RegionNotice(hw.region || ''),
  };
}

/**
 * Return a concise, non-blocking licensing reminder for MiniMax H3 Community License territorial exclusions.
 */
export function checkH3RegionNotice(region = '') {
  const code = cleanStr(String(region || '')).toUpperCase();
  const excluded = Boolean(code && EXCLUDED_REGIONS.has(code));
  return {
    region: code || 'unspecified',
    inExcludedTerritory: excluded,
    blocking: false,
    message: excluded
      ? `Notice: Region "${code}" falls under MiniMax H3 Community License territorial exclusions (EU, UK, South Korea, USA). Verify licensing before commercial or hosted use; local experimentation is not blocked.`
      : 'MiniMax H3 Community License excludes EU, UK, South Korea, and USA territories. Verify commercial eligibility for your deployment region.',
  };
}

function validateOutboundEndpointUrl(endpointUrl) {
  const raw = cleanStr(endpointUrl);
  if (!raw) {
    return { ok: false, status: 400, code: 'invalid_url', error: 'endpointUrl is required' };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, status: 400, code: 'invalid_url', error: `Invalid endpointUrl: "${raw}"` };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_url',
      error: `Unsupported protocol "${parsed.protocol}" (expected http: or https:)`,
    };
  }
  if (parsed.username || parsed.password || raw.includes('@')) {
    return { ok: false, status: 400, code: 'invalid_url', error: 'endpointUrl must not contain userinfo (@)' };
  }
  return { ok: true, url: parsed };
}

async function validateHealthEndpointUrl(endpointUrl, opts = {}) {
  const basic = validateOutboundEndpointUrl(endpointUrl);
  if (!basic.ok) return basic;

  const allowLocalEndpoint = opts.allowLocalEndpoint === true;
  const rawHost = basic.url.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  // Explicit loopback opt-in: only pure loopback IP literals (127.0.0.0/8 or ::1) are allowed.
  // Private RFC1918, link-local/metadata (169.254.169.254), unspecified (0.0.0.0 / ::),
  // and DNS names resolving to private IPs are ALWAYS rejected.
  if (allowLocalEndpoint && net.isIP(host) && isLoopbackLiteralIp(host)) {
    return { ok: true, url: basic.url, isLocalLoopback: true };
  }

  const ssrf = await assertSafeOutboundUrlWithDns(basic.url.toString());
  if (!ssrf.ok) {
    return {
      ok: false,
      status: 403,
      code: 'blocked_ssrf',
      error: ssrf.error,
    };
  }
  return { ok: true, url: new URL(ssrf.url), isLocalLoopback: false };
}

/**
 * Compile a validated MiniMax H3 job specification for local ComfyUI, Metal, RunPod, or serverless workers.
 */
export function compileH3JobSpec(input = {}) {
  const errors = [];
  const mode = cleanStr(input.mode || 't2va').toLowerCase();
  const target = cleanStr(input.target || 'local_comfyui').toLowerCase();

  if (!H3_MODES.includes(mode)) {
    errors.push(`mode must be one of ${H3_MODES.join(', ')} (got "${mode}")`);
  }
  if (!H3_TARGETS.includes(target)) {
    errors.push(`target must be one of ${H3_TARGETS.join(', ')} (got "${target}")`);
  }

  const promptBase = cleanStr(input.prompt);
  if (!promptBase) {
    errors.push('prompt is required');
  }

  const durationSec = input.durationSec === undefined ? 5 : Number(input.durationSec);
  if (!Number.isFinite(durationSec) || durationSec < H3_LIMITS.minDurationSec || durationSec > H3_LIMITS.maxDurationSec) {
    errors.push(`durationSec must be between ${H3_LIMITS.minDurationSec} and ${H3_LIMITS.maxDurationSec} (got ${input.durationSec})`);
  }
  const frames = Number.isFinite(durationSec) ? Math.round(durationSec * H3_LIMITS.fps) : 0;

  // Validate megapixels / quality preset
  let megapixels = H3_LIMITS.defaultMp;
  if (input.megapixels !== undefined) {
    const mp = Number(input.megapixels);
    if (!Number.isFinite(mp) || mp < 0.3 || mp > 2.0) {
      errors.push(`megapixels must be between 0.3 and 2.0 (got ${input.megapixels})`);
    } else {
      megapixels = mp;
    }
  } else if (input.qualityTier) {
    const qKey = cleanStr(input.qualityTier).toLowerCase();
    if (VALID_QUALITY_TIERS[qKey] !== undefined) {
      megapixels = VALID_QUALITY_TIERS[qKey];
    } else {
      errors.push(`qualityTier must be one of ${Object.keys(VALID_QUALITY_TIERS).join(', ')} (got "${input.qualityTier}")`);
    }
  }

  // Conditioning validation: FL2VA vs Ref2VA
  const keyframes = Array.isArray(input.keyframes) ? input.keyframes : [];
  if (mode === 'fl2va' && keyframes.length > H3_LIMITS.fl2vaMaxKeyframes) {
    errors.push(`fl2va supports at most ${H3_LIMITS.fl2vaMaxKeyframes} keyframes (got ${keyframes.length})`);
  }

  const refImages = Array.isArray(input.refImages) ? input.refImages : [];
  const refVideos = Array.isArray(input.refVideos) ? input.refVideos : [];
  const refAudio = Array.isArray(input.refAudio)
    ? input.refAudio
    : (Array.isArray(input.audioRefs) ? input.audioRefs : []);
  const refTotal = refImages.length + refVideos.length + refAudio.length;

  if (mode === 'ref2va') {
    if (refImages.length > H3_LIMITS.ref2vaMaxImages) {
      errors.push(`ref2va supports at most ${H3_LIMITS.ref2vaMaxImages} images (got ${refImages.length})`);
    }
    if (refVideos.length > H3_LIMITS.ref2vaMaxVideos) {
      errors.push(`ref2va supports at most ${H3_LIMITS.ref2vaMaxVideos} videos (got ${refVideos.length})`);
    }
    if (refAudio.length > H3_LIMITS.ref2vaMaxAudio) {
      errors.push(`ref2va supports at most ${H3_LIMITS.ref2vaMaxAudio} audio clips (got ${refAudio.length})`);
    }
    if (refTotal > H3_LIMITS.ref2vaMaxTotal) {
      errors.push(`ref2va supports at most ${H3_LIMITS.ref2vaMaxTotal} total reference files (got ${refTotal})`);
    }
  }

  // Preserve exact slot order for Ref2VA
  const orderedRefs = [];
  if (Array.isArray(input.orderedRefs) && input.orderedRefs.length > 0) {
    if (mode === 'ref2va' && input.orderedRefs.length > H3_LIMITS.ref2vaMaxTotal) {
      errors.push(`orderedRefs exceeds max ${H3_LIMITS.ref2vaMaxTotal} files (got ${input.orderedRefs.length})`);
    }
    for (let i = 0; i < input.orderedRefs.length; i++) {
      orderedRefs.push({ slot: i + 1, ...input.orderedRefs[i] });
    }
  } else {
    let slot = 1;
    for (const ref of refImages) orderedRefs.push({ slot: slot++, kind: 'image', ref });
    for (const ref of refVideos) orderedRefs.push({ slot: slot++, kind: 'video', ref });
    for (const ref of refAudio) orderedRefs.push({ slot: slot++, kind: 'audio', ref });
  }

  // Validate optional explicit endpoint URL (never log secrets)
  const rawEndpoint = cleanStr(input.endpointUrl || '');
  if (rawEndpoint) {
    const epCheck = validateOutboundEndpointUrl(rawEndpoint);
    if (!epCheck.ok) errors.push(epCheck.error);
  }

  if (errors.length > 0) {
    return { ok: false, status: 400, errors, error: errors.join('; ') };
  }

  // Append [background_audio] block cleanly when ambience/SFX tags are provided
  const audioTags = [];
  if (Array.isArray(input.backgroundAudio)) {
    for (const item of input.backgroundAudio) {
      const s = cleanStr(String(item ?? ''));
      if (s) audioTags.push(s);
    }
  } else if (typeof input.backgroundAudio === 'string' && input.backgroundAudio.trim()) {
    audioTags.push(input.backgroundAudio.trim());
  }
  if (Array.isArray(input.ambience)) {
    for (const item of input.ambience) {
      const s = cleanStr(String(item ?? ''));
      if (s) audioTags.push(s);
    }
  }
  if (Array.isArray(input.sfx)) {
    for (const item of input.sfx) {
      const s = cleanStr(String(item ?? ''));
      if (s) audioTags.push(s);
    }
  }

  const dialogue = cleanStr(input.dialogue);
  const cameraMovement = mapH3CameraMovement(input.cameraMovement || input.movement || input.camera || '');
  const rawTaskType = cleanStr(input.taskType || (mode === 't2va' ? 'keyframe completion' : 'reference generation')).toLowerCase();
  const taskType = H3_TASK_TYPES.includes(rawTaskType) ? rawTaskType : 'reference generation';
  const visualRetention = mapH3RetentionTerm(input.visualRetention || (mode === 'fl2va' ? 'partially_preserved' : 'fully_preserved'), 'visual');
  const audioRetention = mapH3RetentionTerm(input.audioRetention || 'reference', 'audio');

  const hasReusableRefs = mode === 'ref2va' || mode === 'fl2va' || mode === 'i2va' || refTotal > 0 || keyframes.length > 0;
  const keyMode = input.schemaKeys === 3
    ? '3-key'
    : (input.schemaKeys === 6 ? '6-key' : (hasReusableRefs ? '6-key' : '3-key'));
  const keys = keyMode === '3-key'
    ? ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']
    : ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];

  const closingAction = cleanStr(input.closingAction || '微微收眼停顿');
  const cleanDlg = dialogue.replace(/^[^：:]+[：:]/, '').replace(/[“”「」]/g, '').trim();
  const dlgLang = cleanStr(input.dialogueLanguage || 'Chinese');
  const closedLipsPhrase = cleanDlg ? `${closingAction}，嘴唇闭合` : '无台词，嘴唇全程闭合';
  const lipLock = {
    hasDialogue: Boolean(cleanDlg),
    speakerTag: cleanDlg ? '(S1)' : null,
    closingAction: cleanDlg ? closingAction : null,
    closedLipsPhrase,
  };
  const dlgSegment = cleanDlg
    ? ` (S1): <d>[${dlgLang}] ${cleanDlg}</d> ${closedLipsPhrase}。`
    : ` ${closedLipsPhrase}。`;

  const bgAudioText = audioTags.length > 0 ? [...new Set(audioTags)].join(', ') : '';
  const soundscape = bgAudioText || 'Natural ambient sound.';
  const bgm = cleanStr(input.bgm) || 'N/A';

  let compiledPrompt;
  if (input.structuredPrompt === false) {
    compiledPrompt = bgAudioText
      ? `${promptBase}\n[background_audio] ${bgAudioText}`
      : promptBase;
  } else if (keyMode === '3-key') {
    compiledPrompt = [
      `integrated_multimodal_description: [Shot 1] ${cameraMovement}. ${promptBase}${dlgSegment}`,
      `overall_soundscape: ${soundscape}`,
      `non_diegetic_music: ${bgm}`,
      ...(bgAudioText ? [`[background_audio] ${bgAudioText}`] : []),
    ].join('\n');
  } else {
    const subjLines = refImages.length > 0
      ? refImages.map((_, i) => `<Subject ${i + 1}> from <Picture ${i + 1}>, appears in [Shot 1].`)
      : ['<Subject 1> generic identity reference, appears in [Shot 1].'];
    const retLines = [`${visualRetention}: identity, outfit, scene anchors.`];
    if (refAudio.length > 0) retLines.push(`<Audio 1> ${audioRetention}: speaker timbre.`);
    compiledPrompt = [
      'subject_definitions:', subjLines.join('\n'),
      'summary:', `[${taskType}] A single continuous shot.`,
      'retention_analysis:', retLines.join(' '),
      'detailed_description:', `[Shot 1] ${cameraMovement}. ${promptBase}${dlgSegment}`,
      'overall_soundscape:', soundscape,
      'non_diegetic_music:', bgm,
      ...(bgAudioText ? [`[background_audio] ${bgAudioText}`] : []),
    ].join('\n');
  }

  const profileRec = recommendH3Profile(input.hardware || {});
  const envEndpointKey =
    target === 'cloud_runpod' ? 'RUNPOD_H3_ENDPOINT'
      : target === 'cloud_serverless' ? 'MINIMAX_H3_ENDPOINT'
        : 'COMFYUI_H3_ENDPOINT';

  const warnings = [];
  if (dialogue && durationSec > 0) {
    const cjkMatches = dialogue.match(/[\u4e00-\u9fff]/g) || [];
    const cjkChars = cjkMatches.length;
    const charsPerSec = Math.round((cjkChars / durationSec) * 100) / 100;
    if (charsPerSec > CHINESE_CHARS_PER_SEC_NOMINAL) {
      const suggestedMinSec = Math.ceil((cjkChars / CHINESE_CHARS_PER_SEC_NOMINAL) * 10) / 10;
      warnings.push({
        code: 'DIALOGUE_TOO_FAST_SWALLOW_RISK',
        charsPerSec,
        cjkChars,
        durationSec,
        suggestedMinSec,
        message: `Chinese dialogue pacing is ${charsPerSec} CJK chars/sec (> ${CHINESE_CHARS_PER_SEC_NOMINAL.toFixed(1)}); risk of swallowed syllables. Lengthen durationSec to at least ${suggestedMinSec}s or split the shot.`,
      });
    }
  }

  const hasVoiceLock = mode === 'ref2va' && refAudio.length > 0;
  const voiceLockSlot = hasVoiceLock ? '<Audio 1>' : null;
  const audioGuidance = hasVoiceLock
    ? 'Reference <Audio 1> to lock speaker voice timbre across shots.'
    : null;

  const upscaleRecommended = target.startsWith('local_') && megapixels <= H3_LIMITS.standardMp;
  if (upscaleRecommended) {
    warnings.push({
      code: 'LOCAL_768P_UPSCALE_RECOMMENDED',
      megapixels,
      target,
      message: `Local target "${target}" at ${megapixels} MP (768p-class native output) benefits from a post-upscale pass (e.g. RelayVSR 4K) for sharp final delivery.`,
    });
  }

  return {
    ok: true,
    warnings,
    job: {
      provider: 'minimax-h3',
      mode,
      target,
      prompt: compiledPrompt,
      durationSec,
      fps: H3_LIMITS.fps,
      frames,
      megapixels,
      aspectRatio: cleanStr(input.aspectRatio || '9:16'),
      steps: Number(input.steps || profileRec.profile.steps || 8),
      quantization: profileRec.profile.quantization,
      keyframes: mode === 'fl2va' ? keyframes.slice(0, H3_LIMITS.fl2vaMaxKeyframes) : [],
      orderedRefs: mode === 'ref2va' ? orderedRefs : [],
      endpointRef: rawEndpoint || process.env[envEndpointKey] || profileRec.profile.endpointHint,
      hasApiKeyEnv: Boolean(
        process.env.MINIMAX_H3_API_KEY || process.env.RUNPOD_API_KEY
      ),
      upscaleRecommended,
      voiceLockSlot,
      audioGuidance,
      keyMode,
      keys,
      taskType,
      cameraMovement,
      retention: { visual: visualRetention, ...(refAudio.length > 0 ? { audio: audioRetention } : {}) },
      lipLock,
      warnings,
      licenseNotice: checkH3RegionNotice(input.region || ''),
    },
  };
}

const H3_HEALTH_MAX_BYTES = 1 * 1024 * 1024;

function fetchLocalLoopbackHealth(probeUrl, { timeoutMs, maxBytes }) {
  const isHttps = probeUrl.protocol === 'https:';
  const transport = isHttps ? https : http;
  const port = probeUrl.port ? Number(probeUrl.port) : (isHttps ? 443 : 80);
  const reqPath = `${probeUrl.pathname}${probeUrl.search}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = transport.request(
      {
        protocol: probeUrl.protocol,
        hostname: probeUrl.hostname.startsWith('[') && probeUrl.hostname.endsWith(']')
          ? probeUrl.hostname.slice(1, -1)
          : probeUrl.hostname,
        port,
        path: reqPath,
        method: 'GET',
        headers: { Accept: 'application/json', Host: probeUrl.host },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          if (settled) return;
          settled = true;
          resolve({ ok: false, status, text: '', redirected: true });
          return;
        }
        readStreamWithLimit(res, maxBytes)
          .then(({ text }) => {
            if (settled) return;
            settled = true;
            resolve({ ok: status >= 200 && status < 300, status, text, redirected: false });
          })
          .catch((err) => {
            req.destroy();
            finishErr(err);
          });
      },
    );
    req.setTimeout(timeoutMs, () => {
      const err = new Error(`UPSTREAM_TIMEOUT: ${timeoutMs}ms`);
      err.code = 'UPSTREAM_TIMEOUT';
      req.destroy(err);
      finishErr(err);
    });
    req.on('error', finishErr);
    req.end();
  });
}

/**
 * Safely probe a MiniMax H3 worker /health or ComfyUI /system_stats endpoint without throwing.
 */
export async function checkH3EndpointHealth(endpointUrl, opts = {}) {
  const target = cleanStr(opts.target || 'local_comfyui').toLowerCase();
  const timeoutMs = Math.max(200, Math.min(15000, Number(opts.timeoutMs || 2500)));

  const urlCheck = await validateHealthEndpointUrl(endpointUrl, {
    allowLocalEndpoint: opts.allowLocalEndpoint === true,
  });
  if (!urlCheck.ok) {
    return {
      ok: false,
      target,
      status: urlCheck.code || 'invalid_url',
      httpStatus: urlCheck.status || 400,
      progress: null,
      error: urlCheck.error,
    };
  }

  const probePath = String(opts.probePath || (target === 'local_comfyui' ? '/system_stats' : '/health')).trim();
  if (!probePath.startsWith('/') || probePath.startsWith('//')) {
    return {
      ok: false,
      target,
      status: 'invalid_url',
      httpStatus: 400,
      progress: null,
      error: 'probePath must be a relative path starting with a single "/"',
    };
  }
  const probeUrl = new URL(probePath, urlCheck.url.origin);
  if (probeUrl.origin !== urlCheck.url.origin || !['http:', 'https:'].includes(probeUrl.protocol)) {
    return {
      ok: false,
      target,
      status: 'blocked_ssrf',
      httpStatus: 403,
      progress: null,
      error: 'SSRF 拦截：probePath 不允许跨源跳转',
    };
  }

  try {
    // Public/hostname endpoints ALWAYS go through fetchPinnedSafeUrl (DNS IP pinning,
    // redirect rejection, timeout, streaming byte cap). Explicit loopback IP literals
    // with allowLocalEndpoint=true skip DNS lookup (no rebinding) while keeping
    // redirect rejection, timeout, and streaming byte cap.
    const res = urlCheck.isLocalLoopback
      ? await fetchLocalLoopbackHealth(probeUrl, { timeoutMs, maxBytes: H3_HEALTH_MAX_BYTES })
      : await fetchPinnedSafeUrl(probeUrl.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs,
        maxBytes: H3_HEALTH_MAX_BYTES,
      });

    if (res.redirected || (res.status >= 300 && res.status < 400)) {
      return {
        ok: false,
        target,
        status: 'blocked_redirect',
        httpStatus: 403,
        progress: null,
        error: '安全拦截：禁止上游重定向',
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        target,
        status: `http_${res.status}`,
        progress: null,
        error: `Endpoint returned HTTP ${res.status}`,
      };
    }
    let data = null;
    try {
      data = res.text ? JSON.parse(res.text) : null;
    } catch {
      data = null;
    }
    const progress = typeof data?.progress === 'number' ? data.progress : null;
    return {
      ok: true,
      target,
      status: 'healthy',
      progress,
      error: null,
    };
  } catch (err) {
    if (err?.code === 'SSRF_BLOCKED') {
      return {
        ok: false,
        target,
        status: 'blocked_ssrf',
        httpStatus: 403,
        progress: null,
        error: err.message,
      };
    }
    if (err?.code === 'RESPONSE_TOO_LARGE') {
      return {
        ok: false,
        target,
        status: 'response_too_large',
        httpStatus: 502,
        progress: null,
        error: err.message,
      };
    }
    const isTimeout = err?.code === 'UPSTREAM_TIMEOUT' || err?.name === 'AbortError';
    return {
      ok: false,
      target,
      status: isTimeout ? 'timeout' : 'unreachable',
      progress: null,
      error: err?.message || String(err),
    };
  }
}

/**
 * MCP handlers for Round 23: h3_recommend_profile & h3_compile_job.
 */
export function createH3McpHandlers() {
  return {
    h3_recommend_profile: async (args = {}) => recommendH3Profile(args.hardware || args),
    h3_compile_job: async (args = {}) => compileH3JobSpec(args.job || args),
  };
}
