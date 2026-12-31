/**
 * ReelNode Q3 — Visual Lighting Preset Picker Core (Pure ESM, Zero Dependencies)
 *
 * Provides:
 * - 24 Key Light Presets (azimuth, elevation, hardness, colorTempK, promptTag, promptDesc)
 * - 9 Rim Light Presets (azimuth, elevation, hardness, colorTempK, colorHex, promptTag, promptDesc)
 * - Validation, selection combination/clear, and idempotent prompt composition
 *   that preserves existing segmentPrompt / image_prompt / video_prompt structures.
 * - Top-down azimuth coordinate math shared by SVG dial and preset mini-icons.
 *
 * Self-built implementation using standard cinematography & studio lighting terminology
 * (Rembrandt, Butterfly/Paramount, Loop, Split, Chiaroscuro, High-Key/Low-Key, etc.).
 */

export const LIGHTING_CATALOG_VERSION = 1;
export const KEY_LIGHT_COUNT = 24;
export const RIM_LIGHT_COUNT = 9;

export const LIGHTING_MARKER_PREFIX = '[[LIGHTING:';
export const LIGHTING_MARKER_SUFFIX = ']]';
const LIGHTING_BLOCK_REGEX = /\s*\[\[LIGHTING:[\s\S]*?\]\]\s*/g;

export const KEY_LIGHT_PRESETS = Object.freeze([
  {
    id: 'key_rembrandt_left',
    name: '伦勃朗光（左）',
    nameEn: 'Rembrandt Left',
    azimuthDeg: -45,
    elevationDeg: 45,
    hardness: 'medium',
    colorTempK: 4200,
    colorHex: '#fde68a',
    promptTag: '伦勃朗左45°',
    promptDesc: 'Rembrandt lighting from camera-left 45° elevated key, classic cheek triangle highlight, sculpted shadow side',
  },
  {
    id: 'key_rembrandt_right',
    name: '伦勃朗光（右）',
    nameEn: 'Rembrandt Right',
    azimuthDeg: 45,
    elevationDeg: 45,
    hardness: 'medium',
    colorTempK: 4200,
    colorHex: '#fde68a',
    promptTag: '伦勃朗右45°',
    promptDesc: 'Rembrandt lighting from camera-right 45° elevated key, classic cheek triangle highlight, sculpted shadow side',
  },
  {
    id: 'key_butterfly',
    name: '蝴蝶光（派拉蒙）',
    nameEn: 'Butterfly / Paramount',
    azimuthDeg: 0,
    elevationDeg: 55,
    hardness: 'soft',
    colorTempK: 5200,
    colorHex: '#fef3c7',
    promptTag: '正面高柔光',
    promptDesc: 'butterfly paramount lighting high directly in front, subtle butterfly shadow under nose, flattering cheekbone glow',
  },
  {
    id: 'key_loop_left',
    name: '环形光（左）',
    nameEn: 'Loop Left',
    azimuthDeg: -30,
    elevationDeg: 35,
    hardness: 'soft',
    colorTempK: 5000,
    colorHex: '#fef9c3',
    promptTag: '左前30°柔光',
    promptDesc: 'loop lighting from camera-left 30° slightly elevated, soft short shadow beside nose, balanced portrait modeling',
  },
  {
    id: 'key_loop_right',
    name: '环形光（右）',
    nameEn: 'Loop Right',
    azimuthDeg: 30,
    elevationDeg: 35,
    hardness: 'soft',
    colorTempK: 5000,
    colorHex: '#fef9c3',
    promptTag: '右前30°柔光',
    promptDesc: 'loop lighting from camera-right 30° slightly elevated, soft short shadow beside nose, balanced portrait modeling',
  },
  {
    id: 'key_split_left',
    name: '分割光（左）',
    nameEn: 'Split Left',
    azimuthDeg: -90,
    elevationDeg: 10,
    hardness: 'hard',
    colorTempK: 3800,
    colorHex: '#fcd34d',
    promptTag: '左90°半明半暗',
    promptDesc: 'dramatic split lighting strictly from camera-left 90°, half face brightly lit and half plunged in deep shadow',
  },
  {
    id: 'key_split_right',
    name: '分割光（右）',
    nameEn: 'Split Right',
    azimuthDeg: 90,
    elevationDeg: 10,
    hardness: 'hard',
    colorTempK: 3800,
    colorHex: '#fcd34d',
    promptTag: '右90°半明半暗',
    promptDesc: 'dramatic split lighting strictly from camera-right 90°, half face brightly lit and half plunged in deep shadow',
  },
  {
    id: 'key_front_flat',
    name: '正面顺光',
    nameEn: 'Front Flat Key',
    azimuthDeg: 0,
    elevationDeg: 15,
    hardness: 'soft',
    colorTempK: 5600,
    colorHex: '#f8fafc',
    promptTag: '均匀顺光',
    promptDesc: 'even front flat soft key light aligned with camera axis, minimal harsh shadows, clean editorial clarity',
  },
  {
    id: 'key_side_back_left',
    name: '左侧逆光',
    nameEn: 'Side-Back Left',
    azimuthDeg: -135,
    elevationDeg: 30,
    hardness: 'hard',
    colorTempK: 4000,
    colorHex: '#fed7aa',
    promptTag: '左后逆光',
    promptDesc: 'strong three-quarter side-backlight from rear-left, bright grazing contour along cheek and shoulder, moody front falloff',
  },
  {
    id: 'key_side_back_right',
    name: '右侧逆光',
    nameEn: 'Side-Back Right',
    azimuthDeg: 135,
    elevationDeg: 30,
    hardness: 'hard',
    colorTempK: 4000,
    colorHex: '#fed7aa',
    promptTag: '右后逆光',
    promptDesc: 'strong three-quarter side-backlight from rear-right, bright grazing contour along cheek and shoulder, moody front falloff',
  },
  {
    id: 'key_top_overhead',
    name: '戏剧顶光',
    nameEn: 'Top Overhead',
    azimuthDeg: 0,
    elevationDeg: 85,
    hardness: 'hard',
    colorTempK: 4500,
    colorHex: '#e2e8f0',
    promptTag: '垂直顶光',
    promptDesc: 'harsh overhead top-down spotlight, deep eye socket shadows, tense theatrical cinema atmosphere',
  },
  {
    id: 'key_under_horror',
    name: '低位底光',
    nameEn: 'Under / Uplight',
    azimuthDeg: 0,
    elevationDeg: -40,
    hardness: 'hard',
    colorTempK: 3200,
    colorHex: '#fdba74',
    promptTag: '低位反打',
    promptDesc: 'eerie low-angle uplight rising from beneath the chin, inverted facial shadows, suspenseful dramatic mood',
  },
  {
    id: 'key_high_key_beauty',
    name: '高调柔光',
    nameEn: 'High-Key Soft',
    azimuthDeg: 15,
    elevationDeg: 30,
    hardness: 'soft',
    colorTempK: 5800,
    colorHex: '#f1f5f9',
    promptTag: '明亮高调',
    promptDesc: 'high-key diffused studio lighting, low contrast ratio, airy bright highlights, clean translucent skin tones',
  },
  {
    id: 'key_low_key_noir',
    name: '低调黑色电影',
    nameEn: 'Low-Key Noir',
    azimuthDeg: -70,
    elevationDeg: 40,
    hardness: 'hard',
    colorTempK: 3600,
    colorHex: '#cbd5e1',
    promptTag: '高反差低调',
    promptDesc: 'low-key film noir hard key light, steep shadow ratio, deep ink-black negative fill, crisp silver-halide contrast',
  },
  {
    id: 'key_window_slat_left',
    name: '窗格百叶斜射',
    nameEn: 'Window Slat Left',
    azimuthDeg: -60,
    elevationDeg: 32,
    hardness: 'hard',
    colorTempK: 4800,
    colorHex: '#e0f2fe',
    promptTag: '百叶窗影',
    promptDesc: 'angled window Venetian blind gobo light from camera-left, crisp parallel shadow stripes across face and background',
  },
  {
    id: 'key_neon_duotone',
    name: '霓虹双色主光',
    nameEn: 'Neon Duotone',
    azimuthDeg: -50,
    elevationDeg: 20,
    hardness: 'medium',
    colorTempK: 7500,
    colorHex: '#38bdf8',
    promptTag: '赛博双色',
    promptDesc: 'stylized neon duotone key lighting with cyan-blue wash from left and subtle magenta bounce, glossy cyberpunk ambience',
  },
  {
    id: 'key_golden_hour_side',
    name: '黄金时刻侧光',
    nameEn: 'Golden Hour Side',
    azimuthDeg: 75,
    elevationDeg: 12,
    hardness: 'soft',
    colorTempK: 3200,
    colorHex: '#fbbf24',
    promptTag: '暖金低角度',
    promptDesc: 'low-angle golden hour sunlight raking from the right, warm amber skin glow, long poetic atmospheric shadows',
  },
  {
    id: 'key_overcast_diffuse',
    name: '阴天漫射光',
    nameEn: 'Overcast Diffuse',
    azimuthDeg: 0,
    elevationDeg: 65,
    hardness: 'soft',
    colorTempK: 6500,
    colorHex: '#dbeafe',
    promptTag: '自然柔漫射',
    promptDesc: 'soft overcast natural daylight overhead, wraparound shadowless diffusion, subtle cool neutral cinematic palette',
  },
  {
    id: 'key_moonlight_cool',
    name: '月光冷调',
    nameEn: 'Moonlight Cool',
    azimuthDeg: 120,
    elevationDeg: 48,
    hardness: 'medium',
    colorTempK: 8000,
    colorHex: '#93c5fd',
    promptTag: '清冷月色',
    promptDesc: 'cool blue moonlight key from upper rear-right, silver-blue highlights, quiet nocturnal shadows',
  },
  {
    id: 'key_candle_warm',
    name: '烛火暖晕',
    nameEn: 'Candlelight Warm',
    azimuthDeg: -25,
    elevationDeg: -10,
    hardness: 'soft',
    colorTempK: 2200,
    colorHex: '#fb923c',
    promptTag: '低位暖烛光',
    promptDesc: 'intimate warm candlelight glow from low front-left, rapid golden falloff into deep cozy darkness',
  },
  {
    id: 'key_streetlamp_sodium',
    name: '街灯钠黄顶斜',
    nameEn: 'Sodium Streetlamp',
    azimuthDeg: 40,
    elevationDeg: 70,
    hardness: 'hard',
    colorTempK: 2700,
    colorHex: '#f59e0b',
    promptTag: '复古钠黄灯',
    promptDesc: 'steep overhead sodium-vapor streetlamp pool of light, gritty amber-ochre tone, deep urban night shadows',
  },
  {
    id: 'key_chiaroscuro_side',
    name: '明暗对比侧光',
    nameEn: 'Chiaroscuro Side',
    azimuthDeg: -80,
    elevationDeg: 25,
    hardness: 'hard',
    colorTempK: 3400,
    colorHex: '#fcd34d',
    promptTag: '油画强对比',
    promptDesc: 'painterly chiaroscuro strong side key light, luminous warm highlights carved directly against rich velvety darkness',
  },
  {
    id: 'key_short_light_dramatic',
    name: '短光立体塑形',
    nameEn: 'Short Light',
    azimuthDeg: 55,
    elevationDeg: 38,
    hardness: 'medium',
    colorTempK: 4600,
    colorHex: '#fde68a',
    promptTag: '窄面塑形',
    promptDesc: 'cinematic short lighting illuminating the far side of the face turned from camera, slimming sculpted three-dimensional depth',
  },
  {
    id: 'key_broad_light_open',
    name: '宽光开阔明亮',
    nameEn: 'Broad Light',
    azimuthDeg: -35,
    elevationDeg: 28,
    hardness: 'soft',
    colorTempK: 5400,
    colorHex: '#fef3c7',
    promptTag: '宽面柔和',
    promptDesc: 'broad portrait lighting hitting the camera-facing side of the face, open expressive illumination with gentle falloff',
  },
]);

export const RIM_LIGHT_PRESETS = Object.freeze([
  {
    id: 'rim_back_left',
    name: '左后轮廓光',
    nameEn: 'Back-Left Rim',
    azimuthDeg: -140,
    elevationDeg: 30,
    hardness: 'medium',
    colorTempK: 5600,
    colorHex: '#e0f2fe',
    promptTag: '左后白边',
    promptDesc: 'crisp back-left rim light separating left jawline, hair, and shoulder from dark background',
  },
  {
    id: 'rim_back_right',
    name: '右后轮廓光',
    nameEn: 'Back-Right Rim',
    azimuthDeg: 140,
    elevationDeg: 30,
    hardness: 'medium',
    colorTempK: 5600,
    colorHex: '#e0f2fe',
    promptTag: '右后白边',
    promptDesc: 'crisp back-right rim light separating right jawline, hair, and shoulder from dark background',
  },
  {
    id: 'rim_top_back',
    name: '正后顶逆光',
    nameEn: 'Top-Back Hair Light',
    azimuthDeg: 180,
    elevationDeg: 60,
    hardness: 'soft',
    colorTempK: 5400,
    colorHex: '#f8fafc',
    promptTag: '发丝顶逆',
    promptDesc: 'soft top-back hair light crowning head and shoulders directly from behind for clean figure-ground separation',
  },
  {
    id: 'rim_double_edge',
    name: '双侧对称轮廓光',
    nameEn: 'Dual Edge Rim',
    azimuthDeg: 130,
    secondaryAzimuthDeg: -130,
    elevationDeg: 25,
    hardness: 'hard',
    colorTempK: 5600,
    colorHex: '#bae6fd',
    promptTag: '双侧勾边',
    promptDesc: 'symmetric dual edge kicker rim lights from both rear-left and rear-right outlining silhouette cleanly',
  },
  {
    id: 'rim_cool_cyan',
    name: '冷青色轮廓光',
    nameEn: 'Cool Cyan Rim',
    azimuthDeg: 150,
    elevationDeg: 28,
    hardness: 'hard',
    colorTempK: 8500,
    colorHex: '#22d3ee',
    promptTag: '冷青霓虹边',
    promptDesc: 'razor-sharp cool cyan rim light tracing hair and shoulder edges for sci-fi depth contrast',
  },
  {
    id: 'rim_warm_amber',
    name: '暖琥珀轮廓光',
    nameEn: 'Warm Amber Rim',
    azimuthDeg: -150,
    elevationDeg: 22,
    hardness: 'medium',
    colorTempK: 2900,
    colorHex: '#fbbf24',
    promptTag: '暖金勾边',
    promptDesc: 'warm golden-amber rim light grazing rear-left silhouette like sunset backlight',
  },
  {
    id: 'rim_neon_magenta',
    name: '霓虹洋红轮廓光',
    nameEn: 'Neon Magenta Rim',
    azimuthDeg: 135,
    elevationDeg: 18,
    hardness: 'hard',
    colorTempK: 9000,
    colorHex: '#f472b6',
    promptTag: '洋红赛博边',
    promptDesc: 'vivid neon magenta rim light carving electric edge highlights along hair and coat collar',
  },
  {
    id: 'rim_hard_crisp',
    name: '强硬锐利勾边',
    nameEn: 'Hard Crisp Edge',
    azimuthDeg: -125,
    elevationDeg: 35,
    hardness: 'hard',
    colorTempK: 6000,
    colorHex: '#f1f5f9',
    promptTag: '强硬切边',
    promptDesc: 'high-intensity narrow hard specular rim light creating a stark graphic outline on shadow side',
  },
  {
    id: 'rim_soft_halo',
    name: '柔雾发丝光',
    nameEn: 'Soft Halo Backlight',
    azimuthDeg: 175,
    elevationDeg: 50,
    hardness: 'soft',
    colorTempK: 4800,
    colorHex: '#fde68a',
    promptTag: '柔雾光晕',
    promptDesc: 'dreamy soft halo rim backlight wrapping delicately through hair strands with gentle atmospheric bloom',
  },
]);

const KEY_LIGHT_MAP = new Map(KEY_LIGHT_PRESETS.map((p) => [p.id, p]));
const RIM_LIGHT_MAP = new Map(RIM_LIGHT_PRESETS.map((p) => [p.id, p]));

export function getLightingCatalog() {
  return {
    version: LIGHTING_CATALOG_VERSION,
    keyCount: KEY_LIGHT_PRESETS.length,
    rimCount: RIM_LIGHT_PRESETS.length,
    keyLights: KEY_LIGHT_PRESETS,
    rimLights: RIM_LIGHT_PRESETS,
  };
}

export function getKeyLightById(id) {
  if (!id) return null;
  return KEY_LIGHT_MAP.get(String(id).trim()) || null;
}

export function getRimLightById(id) {
  if (!id) return null;
  return RIM_LIGHT_MAP.get(String(id).trim()) || null;
}

/**
 * Validates key/rim selection IDs. Empty/null means "not selected".
 * Non-empty unknown IDs fail validation explicitly.
 */
export function validateLightingSelection({ keyLightId = null, rimLightId = null } = {}) {
  const normKey = keyLightId == null || String(keyLightId).trim() === '' ? null : String(keyLightId).trim();
  const normRim = rimLightId == null || String(rimLightId).trim() === '' ? null : String(rimLightId).trim();

  if (normKey && !KEY_LIGHT_MAP.has(normKey)) {
    return {
      ok: false,
      error: `未知的主光位预设 ID: ${normKey}`,
      code: 'INVALID_KEY_LIGHT_ID',
    };
  }
  if (normRim && !RIM_LIGHT_MAP.has(normRim)) {
    return {
      ok: false,
      error: `未知的轮廓光预设 ID: ${normRim}`,
      code: 'INVALID_RIM_LIGHT_ID',
    };
  }

  return {
    ok: true,
    keyLightId: normKey,
    rimLightId: normRim,
    keyLight: normKey ? KEY_LIGHT_MAP.get(normKey) : null,
    rimLight: normRim ? RIM_LIGHT_MAP.get(normRim) : null,
  };
}

/**
 * Converts azimuth angle (deg) to top-down 2D plot coordinates.
 * Convention:
 * - 0° = camera axis (bottom center, facing subject)
 * - -90° = camera left
 * - +90° = camera right
 * - ±180° = directly behind subject (top center)
 */
export function computePlotPosition(azimuthDeg = 0, radius = 38, cx = 50, cy = 50) {
  const rad = (Number(azimuthDeg || 0) * Math.PI) / 180;
  const x = cx + Math.sin(rad) * radius;
  const y = cy + Math.cos(rad) * radius;
  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
  };
}

/**
 * Strips any previously injected [[LIGHTING: ...]] marker block from prompt text.
 */
export function stripLightingBlock(prompt = '') {
  const raw = String(prompt ?? '');
  if (!raw) return '';
  return raw
    .replace(LIGHTING_BLOCK_REGEX, ' ')
    .replace(/,\s*,+/g, ', ')
    .replace(/,\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Builds the deterministic marker-wrapped lighting fragment for prompt composition.
 */
export function buildLightingPromptFragment({ keyLightId = null, rimLightId = null } = {}) {
  const check = validateLightingSelection({ keyLightId, rimLightId });
  if (!check.ok) {
    throw new Error(check.error);
  }
  const parts = [];
  if (check.keyLight) {
    parts.push(`Key(${check.keyLight.nameEn}, ${check.keyLight.azimuthDeg}°/${check.keyLight.elevationDeg}°, ${check.keyLight.colorTempK}K): ${check.keyLight.promptDesc}`);
  }
  if (check.rimLight) {
    parts.push(`Rim(${check.rimLight.nameEn}, ${check.rimLight.azimuthDeg}°/${check.rimLight.elevationDeg}°, ${check.rimLight.colorTempK}K): ${check.rimLight.promptDesc}`);
  }
  if (parts.length === 0) return '';
  return `${LIGHTING_MARKER_PREFIX} ${parts.join('; ')} ${LIGHTING_MARKER_SUFFIX}`;
}

/**
 * Idempotently replaces (or appends/clears) the lighting block inside a prompt string.
 * Does not stack duplicates on repeated calls and leaves segmentPrompt / image_prompt /
 * video_prompt structural content intact.
 */
export function composeLightingPrompt(basePrompt = '', selection = {}) {
  const check = validateLightingSelection(selection);
  if (!check.ok) {
    return { ok: false, error: check.error, code: check.code };
  }

  const cleaned = stripLightingBlock(basePrompt);
  const fragment = buildLightingPromptFragment({
    keyLightId: check.keyLightId,
    rimLightId: check.rimLightId,
  });

  let composedPrompt = cleaned;
  if (fragment) {
    composedPrompt = cleaned ? `${cleaned}, ${fragment}` : fragment;
  }

  return {
    ok: true,
    keyLightId: check.keyLightId,
    rimLightId: check.rimLightId,
    keyLight: check.keyLight,
    rimLight: check.rimLight,
    basePrompt: cleaned,
    fragment,
    composedPrompt,
    changed: composedPrompt !== String(basePrompt ?? '').trim(),
  };
}

/**
 * Applies lighting selection to a shot object or record without destroying
 * existing segmentPrompt, image_prompt, or video_prompt fields.
 */
export function applyLightingToShot(shot = {}, selection = {}) {
  const check = validateLightingSelection(selection);
  if (!check.ok) {
    return { ok: false, error: check.error, code: check.code };
  }

  const sourcePrompt = selection.basePrompt !== undefined
    ? selection.basePrompt
    : (shot.basePrompt ?? shot.prompt ?? shot.image_prompt ?? '');

  const composed = composeLightingPrompt(sourcePrompt, {
    keyLightId: check.keyLightId,
    rimLightId: check.rimLightId,
  });

  const next = {
    ...shot,
    keyLightId: check.keyLightId,
    rimLightId: check.rimLightId,
    basePrompt: composed.basePrompt,
    composedPrompt: composed.composedPrompt,
    fragment: composed.fragment,
    updatedAt: new Date().toISOString(),
  };

  if (typeof shot.image_prompt === 'string') {
    next.image_prompt = composeLightingPrompt(shot.image_prompt, {
      keyLightId: check.keyLightId,
      rimLightId: check.rimLightId,
    }).composedPrompt;
  }
  if (typeof shot.video_prompt === 'string') {
    next.video_prompt = composeLightingPrompt(shot.video_prompt, {
      keyLightId: check.keyLightId,
      rimLightId: check.rimLightId,
    }).composedPrompt;
  }

  return { ok: true, shot: next, ...composed };
}

/**
 * Clears lighting selection and strips lighting block from prompt fields.
 */
export function clearLightingFromShot(shot = {}) {
  return applyLightingToShot(shot, { keyLightId: null, rimLightId: null });
}

/* ---------------------------------------------------------------------------
 * Zero-AI deterministic photography parameter inference (R92)
 * Infers lighting_style / depth_of_field / movement from shot text clues
 * ONLY when corresponding manual fields are missing (never overwrites user values).
 * ------------------------------------------------------------------------- */

const GENERIC_LIGHTING_PLACEHOLDER_RE = /^(?:待填|自然侧光主照|侧逆暖光点亮轮廓|自然主光与层次轮廓光)$/;

const INFER_LIGHTING_RULES = Object.freeze([
  { id: 'neon_duotone', style: '霓虹赛博双色光，冷青与洋红反光交错', regex: /(?:霓虹|赛博|cyberpunk|neon|酒吧灯|迪厅|电玩|灯箱倒影)/i },
  { id: 'candle_oil_warm', style: '低位暖色火光主照，近亮远暗快速衰减', regex: /(?:烛光|烛火|蜡烛|油灯|煤油灯|灯笼|火光|篝火|火把|壁炉|炉火|candle|lantern|firelight)/i },
  { id: 'moonlight_cool', style: '清冷月光高侧逆照，银蓝高光与静谧暗部', regex: /(?:月光|月色|满月|银白月|残月|月影|moonlight)/i },
  { id: 'streetlamp_sodium', style: '街灯钠黄顶斜光，局部暖琥珀光池与深暗街影', regex: /(?:路灯|街灯|钠灯|巷灯|昏黄灯光|streetlamp|sodium)/i },
  { id: 'overhead_fluorescent', style: '冷白顶置硬光，眼窝微暗的写实压迫感', regex: /(?:日光灯|荧光灯|冷白灯|审讯|无影灯|手术灯|电梯顶灯|医院走廊|顶灯直打|overhead|fluorescent)/i },
  { id: 'window_slat', style: '百叶窗/格栅斜射硬光，明暗条纹切割层次', regex: /(?:百叶窗|窗格光|光栅|斑驳树影|斜射光束|破窗光束|gobo|blinds)/i },
  { id: 'golden_hour', style: '黄金时刻低角度暖侧光，长影与琥珀色轮廓', regex: /(?:黄昏|夕阳|日落|落日|晚霞|暮色|余晖|天黑前|黄金时刻|golden\s*hour|sunset|dusk)/i },
  { id: 'dawn_morning', style: '清晨破晓低角度柔逆光，冷暖过渡通透', regex: /(?:清晨|黎明|破晓|晨光|朝霞|朝阳|日出|拂晓|dawn|sunrise|morning\s*mist)/i },
  { id: 'overcast_fog', style: '阴天/雨雾漫射柔光，低饱和冷灰无硬影', regex: /(?:阴天|阴雨|暴雨|大雨|细雨|雨幕|浓雾|薄雾|雾气|雾霭|雪天|大雪|灰蒙|overcast|fog|mist|rain)/i },
  { id: 'low_key_noir', style: '低调高反差侧逆光，深邃负补光与清晰明暗交界', regex: /(?:深夜|午夜|半夜|黑夜|夜晚|夜里|入夜|天黑后|夜幕|漆黑|地牢|地下室|隧道|暗巷|惊悚|悬疑|诡异|阴森|压抑|noir|low[- ]?key|night)/i },
  { id: 'high_key_bright', style: '高调明亮均匀光，低反差通透肤色', regex: /(?:高调|明亮|阳光明媚|晴朗|晴空|正午|烈日|艳阳|雪地|沙滩|白昼|high[- ]?key|bright\s*day)/i },
  { id: 'natural_day_soft', style: '柔和自然侧光，明暗层次平衡过渡', regex: /(?:白天|午后|上午|下午|室内|客厅|书房|教室|办公室|走廊|庭院|院落|自然光|天光|daylight)/i },
]);

const INFER_DOF_RULES = Object.freeze([
  { id: 'extreme_shallow', value: '极浅景深（f/1.4-f/2.0，背景强烈虚化）', regex: /(?:大特写|极特写|微距|眼部特写|唇部特写|手部特写|细节特写|extreme\s*close|macro|\bECU\b)/i },
  { id: 'shallow', value: '浅景深（f/2.0-f/2.8，主体清晰背景柔化）', regex: /(?:特写|近景|中近景|背景虚化|浅景深|bokeh|shallow|close[- ]?up|\bMCU\b|\bCU\b)/i },
  { id: 'deep', value: '深景深（f/8.0-f/11，前中后景通透）', regex: /(?:大远景|远景|全景|建立镜|广角|航拍|鸟瞰|深景深|wide\s*shot|establishing|\bEWS\b|\bELS\b|\bWS\b)/i },
  { id: 'medium', value: '中等景深（f/4.0-f/5.6，主体与近景锚点清晰）', regex: /(?:中景|半身|双人|过肩|medium\s*shot|\bMS\b|\bOTS\b)/i },
]);

const INFER_MOVEMENT_RULES = Object.freeze([
  { id: 'orbit', value: 'orbit', regex: /(?:orbit|arc\s*(?:shot|move)?|环绕|弧线移|绕拍|旋转镜)/i },
  { id: 'handheld', value: 'handheld', regex: /(?:handheld|shake|晃动|手持|摇晃|颤动|呼吸感跟拍)/i },
  { id: 'push', value: 'push', regex: /(?:push(?:[-_\s]*in)?|dolly[-_\s]*in|zoom[-_\s]*in|缓推|推进|推镜|急推|前推|慢推|推近|拉近)/i },
  { id: 'pull', value: 'pull', regex: /(?:pull(?:[-_\s]*out)?|dolly[-_\s]*out|zoom[-_\s]*out|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉)/i },
  { id: 'pan', value: 'pan', regex: /(?:pan|tilt|track(?:ing)?|whip\s*pan|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|俯仰摇|横移|跟拍)/i },
  { id: 'static', value: 'static', regex: /(?:static|fixed|locked[-_\s]*off|固定|定格|静止|机位不动|三脚架)/i },
]);

function pickStr(...vals) {
  for (const v of vals) {
    const s = typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim());
    if (s) return s;
  }
  return '';
}

/**
 * Deterministically infers lighting_style, depth_of_field, and movement from
 * shot metadata (atmosphere, time, description, action, angle, shot_type).
 * Never overwrites non-empty manual values. Never fabricates a "窗侧天光" default.
 */
export function inferPhotographyParams(shot = {}, opts = {}) {
  const s = shot && typeof shot === 'object' ? shot : {};
  const manualLighting = pickStr(s.lighting_style, s.lighting, opts.lighting_style, opts.lighting);
  const manualDof = pickStr(s.depth_of_field, s.depthOfField, opts.depth_of_field, opts.depthOfField);
  const manualMovement = pickStr(s.movement, opts.movement);

  const hasManualLighting = Boolean(manualLighting) && !GENERIC_LIGHTING_PLACEHOLDER_RE.test(manualLighting);
  const hasManualDof = Boolean(manualDof) && manualDof !== '待填';
  const hasManualMovement = Boolean(manualMovement) && manualMovement !== '待填';

  const lightCorpus = [
    s.atmosphere, opts.atmosphere,
    s.time, s.timeOfDay, opts.time, opts.timeOfDay,
    s.description, s.visual, s.action,
    s.scene, s.location,
  ].filter(Boolean).join(' ');

  const frameCorpus = [
    s.shot_type, s.shotType, s.shotSize, s.camera,
    s.angle, s.angle_s, s.composition,
    s.description, s.action,
  ].filter(Boolean).join(' ');

  const moveCorpus = [
    s.movement, s.camera, s.angle, s.angle_s,
    s.shot_type, s.shotType,
    s.description, s.action,
  ].filter(Boolean).join(' ');

  let lighting_style = manualLighting;
  let lightingRule = null;
  if (!hasManualLighting) {
    for (const rule of INFER_LIGHTING_RULES) {
      if (rule.regex.test(lightCorpus)) {
        lighting_style = rule.style;
        lightingRule = rule.id;
        break;
      }
    }
    if (!lightingRule) lighting_style = '';
  }

  let depth_of_field = manualDof;
  let dofRule = null;
  if (!hasManualDof) {
    for (const rule of INFER_DOF_RULES) {
      if (rule.regex.test(frameCorpus)) {
        depth_of_field = rule.value;
        dofRule = rule.id;
        break;
      }
    }
    if (!dofRule) depth_of_field = '';
  }

  let movement = manualMovement;
  let movementRule = null;
  if (!hasManualMovement) {
    for (const rule of INFER_MOVEMENT_RULES) {
      if (rule.regex.test(moveCorpus)) {
        movement = rule.value;
        movementRule = rule.id;
        break;
      }
    }
    if (!movementRule) movement = '';
  }

  return {
    lighting_style,
    depth_of_field,
    movement,
    inferred: {
      lighting_style: !hasManualLighting && Boolean(lightingRule),
      depth_of_field: !hasManualDof && Boolean(dofRule),
      movement: !hasManualMovement && Boolean(movementRule),
    },
    sources: {
      lighting_style: hasManualLighting ? 'manual' : (lightingRule ? 'inferred' : 'none'),
      depth_of_field: hasManualDof ? 'manual' : (dofRule ? 'inferred' : 'none'),
      movement: hasManualMovement ? 'manual' : (movementRule ? 'inferred' : 'none'),
    },
    matchedRules: {
      lighting_style: lightingRule,
      depth_of_field: dofRule,
      movement: movementRule,
    },
  };
}
