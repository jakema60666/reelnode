import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment, readJsonStrictSync } from './securityR2.mjs';
import { WEB_BRIDGE_REGISTRY } from './videoRegistry.mjs';

export const SLOT_ROLE_ORDER = Object.freeze([
  'hero',
  'co_star',
  'prop',
  'location',
  'last_frame',
]);

export const CONTINUITY_QA_KEYS = Object.freeze([
  'face_identity',
  'hair_marks',
  'wardrobe_palette',
  'scene_lighting_layout',
  'props_continuity',
  'subtitle_free',
]);

const QA_KEY_LABELS = Object.freeze({
  face_identity: 'Face / Identity match',
  hair_marks: 'Hair & distinctive marks',
  wardrobe_palette: 'Wardrobe & color palette',
  scene_lighting_layout: 'Scene lighting & layout',
  props_continuity: 'Props & continuity',
  subtitle_free: 'Subtitle-free frame check',
});

const VAGUE_FILLER_PATTERNS = [
  /\bethereal\b/gi,
  /\bsoulful\b/gi,
  /\bbreathtaking\b/gi,
  /\bdreamy\b/gi,
  /\bmasterpiece\b/gi,
  /\bstunning\b/gi,
  /\bcinematic vibes?\b/gi,
  /\bpoetic\b/gi,
  /\bmagical\b/gi,
  /\bemotionally charged\b/gi,
  /空灵/g,
  /绝美/g,
  /史诗感/g,
  /氛围感/g,
  /唯美/g,
  /治愈/g,
];

function cleanStr(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function cleanList(v) {
  if (Array.isArray(v)) {
    return v.map((item) => cleanStr(item)).filter(Boolean);
  }
  if (typeof v === 'string') {
    return v.split(/[,，、;；]/).map((item) => cleanStr(item)).filter(Boolean);
  }
  return [];
}

/**
 * Pure visual-only sanitization/validation helper.
 * Never mutates locked passport fields; returns warnings and an optional stripped string.
 */
export function validateVisualDescription(text, { mode = 'warn' } = {}) {
  const input = String(text ?? '');
  const matched = [];
  let sanitized = input;
  for (const re of VAGUE_FILLER_PATTERNS) {
    re.lastIndex = 0;
    const hits = input.match(re);
    if (hits && hits.length > 0) {
      for (const h of hits) {
        if (!matched.includes(h)) matched.push(h);
      }
      if (mode === 'strip') {
        re.lastIndex = 0;
        sanitized = sanitized.replace(re, ' ');
      }
    }
  }
  sanitized = sanitized.replace(/\s+/g, ' ').replace(/\s+([,.;:，。；：])/g, '$1').trim();
  return {
    ok: true,
    hasWarnings: matched.length > 0,
    warnings: matched.map((term) => `Vague non-visual filler detected: "${term}"`),
    matchedTerms: matched,
    text: mode === 'strip' ? sanitized : input,
  };
}

export function normalizeCharacterPassport(input = {}) {
  const idCheck = assertSafeSegment(cleanStr(input.id || 'hero'));
  if (!idCheck.ok) return { ok: false, error: `INVALID_CHARACTER_ID:${idCheck.error}` };

  const passport = {
    id: idCheck.value,
    kind: 'character',
    name: cleanStr(input.name || idCheck.value),
    faceShape: cleanStr(input.faceShape),
    hair: cleanStr(input.hair),
    eyes: cleanStr(input.eyes),
    marks: cleanList(input.marks),
    build: cleanStr(input.build),
    wardrobe: cleanStr(input.wardrobe),
    colorPalette: cleanList(input.colorPalette),
    voiceId: cleanStr(input.voiceId),
    negativeTraits: cleanList(input.negativeTraits),
    masterAnchorPath: cleanStr(input.masterAnchorPath || input.masterAnchorRef),
    masterAnchorRef: cleanStr(input.masterAnchorPath || input.masterAnchorRef),
    locked: input.locked !== false,
  };

  const visualText = [
    passport.faceShape,
    passport.hair,
    passport.eyes,
    passport.marks.join(', '),
    passport.build,
    passport.wardrobe,
  ].filter(Boolean).join('. ');
  const check = validateVisualDescription(visualText, { mode: 'warn' });

  return { ok: true, passport, warnings: check.warnings };
}

export function normalizeScenePassport(input = {}) {
  const idCheck = assertSafeSegment(cleanStr(input.id || 'scene_main'));
  if (!idCheck.ok) return { ok: false, error: `INVALID_SCENE_ID:${idCheck.error}` };

  const passport = {
    id: idCheck.value,
    kind: 'scene',
    name: cleanStr(input.name || idCheck.value),
    location: cleanStr(input.location),
    architecture: cleanStr(input.architecture),
    lighting: cleanStr(input.lighting),
    timeOfDay: cleanStr(input.timeOfDay),
    colorGrading: cleanStr(input.colorGrading),
    props: cleanList(input.props),
    cameraStyle: cleanStr(input.cameraStyle),
    negativeTraits: cleanList(input.negativeTraits),
    masterAnchorPath: cleanStr(input.masterAnchorPath || input.masterAnchorRef),
    masterAnchorRef: cleanStr(input.masterAnchorPath || input.masterAnchorRef),
    locked: input.locked !== false,
  };

  const visualText = [
    passport.location,
    passport.architecture,
    passport.lighting,
    passport.timeOfDay,
    passport.colorGrading,
    passport.props.join(', '),
    passport.cameraStyle,
  ].filter(Boolean).join('. ');
  const check = validateVisualDescription(visualText, { mode: 'warn' });

  return { ok: true, passport, warnings: check.warnings };
}

function consistencyFileFor(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || ''));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const filePath = path.resolve(dataDir, 'projects', pCheck.value, 'consistency.json');
  return { ok: true, projectId: pCheck.value, filePath };
}

export function loadConsistencyState(dataDir, projectId = 'default') {
  const loc = consistencyFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  if (!fs.existsSync(loc.filePath)) {
    return {
      ok: true,
      projectId: loc.projectId,
      state: { version: '1.0.0', projectId: loc.projectId, characters: {}, scenes: {}, qaHistory: [] },
    };
  }
  try {
    const parsed = readJsonStrictSync(loc.filePath);
    return {
      ok: true,
      projectId: loc.projectId,
      state: {
        version: parsed.version || '1.0.0',
        projectId: loc.projectId,
        characters: parsed.characters && typeof parsed.characters === 'object' ? parsed.characters : {},
        scenes: parsed.scenes && typeof parsed.scenes === 'object' ? parsed.scenes : {},
        qaHistory: Array.isArray(parsed.qaHistory) ? parsed.qaHistory : [],
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 500,
      code: err.code || 'CORRUPT_JSON',
      projectId: loc.projectId,
      error: err.message,
      backupPath: err.backupPath,
    };
  }
}

export function saveConsistencyState(dataDir, projectId, state) {
  const loc = consistencyFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  fs.mkdirSync(path.dirname(loc.filePath), { recursive: true });
  const tmp = `${loc.filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    version: '1.0.0',
    projectId: loc.projectId,
    characters: state?.characters || {},
    scenes: state?.scenes || {},
    qaHistory: Array.isArray(state?.qaHistory) ? state.qaHistory.slice(-200) : [],
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmp, loc.filePath);
  return { ok: true, projectId: loc.projectId, path: loc.filePath, state: payload };
}

export function upsertCharacterPassport(dataDir, projectId, input = {}) {
  const norm = normalizeCharacterPassport(input);
  if (!norm.ok) return norm;
  const loaded = loadConsistencyState(dataDir, projectId);
  if (!loaded.ok) return loaded;
  loaded.state.characters[norm.passport.id] = norm.passport;
  const saved = saveConsistencyState(dataDir, projectId, loaded.state);
  if (!saved.ok) return saved;
  return { ok: true, passport: norm.passport, warnings: norm.warnings, projectId: saved.projectId };
}

export function upsertScenePassport(dataDir, projectId, input = {}) {
  const norm = normalizeScenePassport(input);
  if (!norm.ok) return norm;
  const loaded = loadConsistencyState(dataDir, projectId);
  if (!loaded.ok) return loaded;
  loaded.state.scenes[norm.passport.id] = norm.passport;
  const saved = saveConsistencyState(dataDir, projectId, loaded.state);
  if (!saved.ok) return saved;
  return { ok: true, passport: norm.passport, warnings: norm.warnings, projectId: saved.projectId };
}

/**
 * Deterministic, word-for-word identical identity block compiler.
 * Contains zero timestamps or random values so every shot receives the exact same text.
 */
export function compileIdentityBlock(passport, kind = '') {
  if (!passport || typeof passport !== 'object') return '';
  const resolvedKind = kind || passport.kind || 'character';

  if (resolvedKind === 'scene') {
    const lines = [`[SCENE_LOCK:${cleanStr(passport.id || passport.name || 'scene')}]`];
    if (passport.location) lines.push(`Location: ${cleanStr(passport.location)}`);
    if (passport.architecture) lines.push(`Architecture: ${cleanStr(passport.architecture)}`);
    if (passport.lighting) lines.push(`Lighting: ${cleanStr(passport.lighting)}`);
    if (passport.timeOfDay) lines.push(`Time of Day: ${cleanStr(passport.timeOfDay)}`);
    if (passport.colorGrading) lines.push(`Color Grading: ${cleanStr(passport.colorGrading)}`);
    const props = cleanList(passport.props);
    if (props.length > 0) lines.push(`Props: ${props.join(', ')}`);
    if (passport.cameraStyle) lines.push(`Camera Style: ${cleanStr(passport.cameraStyle)}`);
    const neg = cleanList(passport.negativeTraits);
    if (neg.length > 0) lines.push(`Avoid: ${neg.join(', ')}`);
    lines.push('[/SCENE_LOCK]');
    return lines.join('\n');
  }

  const lines = [`[IDENTITY_LOCK:${cleanStr(passport.id || passport.name || 'character')}]`];
  if (passport.name) lines.push(`Name: ${cleanStr(passport.name)}`);
  if (passport.faceShape) lines.push(`Face Shape: ${cleanStr(passport.faceShape)}`);
  if (passport.hair) lines.push(`Hair: ${cleanStr(passport.hair)}`);
  if (passport.eyes) lines.push(`Eyes: ${cleanStr(passport.eyes)}`);
  const marks = cleanList(passport.marks);
  if (marks.length > 0) lines.push(`Marks: ${marks.join(', ')}`);
  if (passport.build) lines.push(`Build: ${cleanStr(passport.build)}`);
  if (passport.wardrobe) lines.push(`Wardrobe: ${cleanStr(passport.wardrobe)}`);
  const palette = cleanList(passport.colorPalette);
  if (palette.length > 0) lines.push(`Palette: ${palette.join(', ')}`);
  if (passport.voiceId) lines.push(`Voice ID: ${cleanStr(passport.voiceId)}`);
  const neg = cleanList(passport.negativeTraits);
  if (neg.length > 0) lines.push(`Avoid: ${neg.join(', ')}`);
  lines.push('[/IDENTITY_LOCK]');
  return lines.join('\n');
}

/**
 * Single-beat SCAM prompt composer (Subject, Composition, Action, Mood)
 * with immutable identity block(s) and locked technical tail defaulting to `(no subtitles)`.
 */
export function composeScamPrompt({
  characterPassports = [],
  scenePassport = null,
  scam = {},
  modelPreset = 'omni-flow-web',
  aspectRatio = '9:16',
  styleTail = '',
  includeNoSubtitles = true,
  stripFiller = false,
} = {}) {
  const blocks = [];
  for (const cp of Array.isArray(characterPassports) ? characterPassports : []) {
    const b = compileIdentityBlock(cp, 'character');
    if (b) blocks.push(b);
  }
  if (scenePassport) {
    const sb = compileIdentityBlock(scenePassport, 'scene');
    if (sb) blocks.push(sb);
  }

  const mode = stripFiller ? 'strip' : 'warn';
  const sCheck = validateVisualDescription(cleanStr(scam.subject), { mode });
  const cCheck = validateVisualDescription(cleanStr(scam.composition), { mode });
  const aCheck = validateVisualDescription(cleanStr(scam.action), { mode });
  const mCheck = validateVisualDescription(cleanStr(scam.mood), { mode });

  const scamLines = [
    `Subject: ${sCheck.text || 'primary character'}`,
    `Composition: ${cCheck.text || 'medium shot, balanced framing'}`,
    `Action: ${aCheck.text || 'holds natural steady pose'}`,
    `Mood: ${mCheck.text || 'focused, grounded lighting'}`,
  ];

  const techParts = [];
  if (modelPreset) techParts.push(`Model: ${cleanStr(modelPreset)}`);
  if (aspectRatio) techParts.push(`Aspect Ratio: ${cleanStr(aspectRatio)}`);
  if (styleTail) techParts.push(cleanStr(styleTail));
  if (includeNoSubtitles) techParts.push('(no subtitles)');

  const prompt = [
    ...blocks,
    scamLines.join('\n'),
    `[TECH_LOCK] ${techParts.join(' | ')}`,
  ].filter(Boolean).join('\n\n');

  const warnings = [
    ...sCheck.warnings,
    ...cCheck.warnings,
    ...aCheck.warnings,
    ...mCheck.warnings,
  ];

  return {
    ok: true,
    prompt,
    identityBlockCount: blocks.length,
    warnings,
    noSubtitlesLocked: Boolean(includeNoSubtitles),
  };
}

/**
 * Fixed slot-order reference pack compiler (`@Image1`, `@Image2`, ...).
 * Honors model maxRefs limit (default 5 for Omni compatibility).
 */
export function compileReferencePack({
  slots = [],
  modelPreset = 'omni-flow-web',
  maxSlots = 5,
  requireMasterAnchors = true,
} = {}) {
  const modelMeta = WEB_BRIDGE_REGISTRY[modelPreset];
  const modelMaxRefs = typeof modelMeta?.maxRefs === 'number' ? modelMeta.maxRefs : maxSlots;
  const effectiveMax = Math.max(1, Math.min(Number(maxSlots) || 5, modelMaxRefs));

  if (!Array.isArray(slots)) {
    return { ok: false, status: 400, error: 'INVALID_SLOTS_ARRAY' };
  }

  const seenRoles = new Set();
  for (const s of slots) {
    const role = cleanStr(s?.role).toLowerCase();
    if (!SLOT_ROLE_ORDER.includes(role)) {
      return {
        ok: false,
        status: 400,
        error: `INVALID_SLOT_ROLE:${role || 'empty'} (allowed: ${SLOT_ROLE_ORDER.join(', ')})`,
        allowedRoles: SLOT_ROLE_ORDER,
      };
    }
    if (seenRoles.has(role)) {
      return {
        ok: false,
        status: 409,
        error: `DUPLICATE_SLOT_ROLE:${role}`,
      };
    }
    seenRoles.add(role);

    const anchorRef = cleanStr(s?.path || s?.anchorPath || s?.url);
    if (requireMasterAnchors && role !== 'last_frame' && !anchorRef) {
      return {
        ok: false,
        status: 400,
        error: `MISSING_MASTER_ANCHOR:${role}`,
      };
    }
  }

  if (slots.length > effectiveMax) {
    return {
      ok: false,
      status: 400,
      error: `REF_LIMIT_EXCEEDED:${slots.length}>${effectiveMax}`,
      maxRefs: effectiveMax,
      modelPreset,
    };
  }

  const ordered = [...slots]
    .map((s) => ({
      role: cleanStr(s.role).toLowerCase(),
      path: cleanStr(s.path || s.anchorPath || s.url),
      label: cleanStr(s.label || s.role),
      id: cleanStr(s.id || ''),
    }))
    .sort((a, b) => SLOT_ROLE_ORDER.indexOf(a.role) - SLOT_ROLE_ORDER.indexOf(b.role))
    .map((item, idx) => ({
      slotIndex: idx + 1,
      token: `@Image${idx + 1}`,
      ...item,
    }));

  const slotHeader = ordered.map((s) => `${s.token}=${s.role}(${s.label})`).join(', ');
  return {
    ok: true,
    modelPreset,
    maxRefs: effectiveMax,
    count: ordered.length,
    slots: ordered,
    slotHeader,
  };
}

/**
 * Ready-to-use Character Turnaround Sheet preset.
 */
export function buildCharacterTurnaroundPreset(characterPassport, { aspectRatio = '16:9', styleTail = '' } = {}) {
  const identityBlock = compileIdentityBlock(characterPassport, 'character');
  const tail = [
    aspectRatio ? `Aspect Ratio: ${cleanStr(aspectRatio)}` : '',
    styleTail ? cleanStr(styleTail) : '',
    '(no subtitles)',
  ].filter(Boolean).join(' | ');

  const prompt = [
    identityBlock,
    'Single-image 4-view Character Turnaround Sheet (horizontal layout, one image, solid neutral gray background):',
    '4 horizontal turnaround views arranged side-by-side: front (正面), 3/4 three-quarter (四分之三), side profile (侧面), back (背面).',
    'Equal height and shared baseline across all 4 views; same character and same outfit throughout.',
    'Optional face close-up row beneath the full-body turnaround strip for expression consistency.',
    'Even flat studio lighting, zero dramatic shadows, no text labels, no watermarks.',
    `[TECH_LOCK] ${tail}`,
  ].filter(Boolean).join('\n\n');

  return { ok: true, preset: 'character_turnaround', aspectRatio, prompt };
}

/**
 * Ready-to-use Scene 9-Panel Multi-Angle Anchor Grid preset.
 */
export function buildSceneAnchorGridPreset(scenePassport, { aspectRatio = '16:9', styleTail = '' } = {}) {
  const sceneBlock = compileIdentityBlock(scenePassport, 'scene');
  const tail = [
    aspectRatio ? `Aspect Ratio: ${cleanStr(aspectRatio)}` : '',
    styleTail ? cleanStr(styleTail) : '',
    '(no subtitles)',
  ].filter(Boolean).join(' | ');

  const panels = [
    '1. Establishing wide shot (full layout & architecture)',
    '2. Reverse angle wide shot (opposite wall & exit geometry)',
    '3. Over-the-shoulder axis A (left foreground anchor)',
    '4. Over-the-shoulder axis B (right foreground anchor)',
    '5. Mid-shot focal zone (primary action area)',
    '6. Close-up lighting reference (key light direction & falloff)',
    '7. Key prop close-up (locked texture & color)',
    '8. High-angle blocking overview (spatial distances)',
    '9. Low-angle atmosphere reference (consistent time-of-day sky/ceiling)',
  ];

  const prompt = [
    sceneBlock,
    'Scene 9-Panel Multi-Angle Anchor Grid (3x3 uniform borders, identical time-of-day & color grading across every panel):',
    panels.join('\n'),
    'Zero characters obstructing geometry, no text labels, no watermarks.',
    `[TECH_LOCK] ${tail}`,
  ].filter(Boolean).join('\n\n');

  return { ok: true, preset: 'scene_9_grid', aspectRatio, panels, prompt };
}

/**
 * Agent per-shot Continuity QA checklist gate.
 * Compares each take strictly against the master anchor sheet (never previous_take) to prevent cumulative drift.
 */
export function evaluateContinuityQa({
  projectId = 'default',
  shotId = '',
  nodeId = '',
  takeId = '',
  masterAnchorRef = '',
  masterAnchorPath = '',
  comparedAgainst = 'master_anchor',
  checks = {},
} = {}) {
  const resolvedAnchor = cleanStr(masterAnchorRef || masterAnchorPath);
  if (comparedAgainst !== 'master_anchor') {
    return {
      ok: false,
      status: 400,
      error: 'DRIFT_PREVENTION_VIOLATION:must_compare_against_master_anchor',
      comparedAgainst,
    };
  }
  if (!resolvedAnchor) {
    return { ok: false, status: 400, error: 'MISSING_MASTER_ANCHOR_REF' };
  }

  const checklist = [];
  const driftItems = [];

  for (const key of CONTINUITY_QA_KEYS) {
    const raw = checks[key];
    const pass = typeof raw === 'boolean' ? raw : Boolean(raw?.pass);
    const note = typeof raw === 'object' && raw !== null ? cleanStr(raw.note) : '';
    const item = {
      key,
      label: QA_KEY_LABELS[key],
      pass,
      note,
    };
    checklist.push(item);
    if (!pass) {
      driftItems.push({
        key,
        label: item.label,
        reason: note || `${item.label} drifted from master anchor`,
      });
    }
  }

  const verdict = driftItems.length === 0 ? 'PASS' : 'REWORK';
  const reworkFeedback = verdict === 'REWORK'
    ? `Rework against master anchor (${resolvedAnchor}): ${driftItems.map((d) => `[${d.key}] ${d.reason}`).join('; ')}`
    : '';

  return {
    ok: true,
    projectId: cleanStr(projectId),
    shotId: cleanStr(shotId),
    nodeId: cleanStr(nodeId),
    takeId: cleanStr(takeId),
    masterAnchorRef: resolvedAnchor,
    masterAnchorPath: resolvedAnchor,
    comparedAgainst: 'master_anchor',
    verdict,
    checklist,
    driftItems,
    reworkFeedback,
    evaluatedAt: new Date().toISOString(),
  };
}

export function createConsistencyMcpHandlers(dataDir) {
  return {
    consistency_upsert_passport(params = {}) {
      const projectId = params.projectId || 'default';
      if (params.kind === 'scene') {
        return upsertScenePassport(dataDir, projectId, params.passport || params);
      }
      return upsertCharacterPassport(dataDir, projectId, params.passport || params);
    },
    consistency_compile_shot(params = {}) {
      const projectId = params.projectId || 'default';
      const loaded = loadConsistencyState(dataDir, projectId);
      if (!loaded.ok) return loaded;
      const charIds = Array.isArray(params.characterIds) ? params.characterIds : [];
      const characterPassports = charIds.map((id) => loaded.state.characters[id]).filter(Boolean);
      const scenePassport = params.sceneId ? loaded.state.scenes[params.sceneId] || null : null;

      const promptOut = composeScamPrompt({
        characterPassports,
        scenePassport,
        scam: params.scam || {},
        modelPreset: params.modelPreset || 'omni-flow-web',
        aspectRatio: params.aspectRatio || '9:16',
        styleTail: params.styleTail || '',
        includeNoSubtitles: params.includeNoSubtitles !== false,
        stripFiller: Boolean(params.stripFiller),
      });

      let refPack = null;
      if (Array.isArray(params.slots)) {
        refPack = compileReferencePack({
          slots: params.slots,
          modelPreset: params.modelPreset || 'omni-flow-web',
          maxSlots: params.maxSlots || 5,
          requireMasterAnchors: params.requireMasterAnchors !== false,
        });
        if (!refPack.ok) return refPack;
      }

      return { ok: true, ...promptOut, referencePack: refPack };
    },
    consistency_evaluate_qa(params = {}) {
      const result = evaluateContinuityQa(params);
      if (!result.ok) return result;
      const loaded = loadConsistencyState(dataDir, params.projectId || 'default');
      if (loaded.ok) {
        loaded.state.qaHistory.push(result);
        saveConsistencyState(dataDir, params.projectId || 'default', loaded.state);
      }
      return result;
    },
    consistency_presets(params = {}) {
      const projectId = params.projectId || 'default';
      const loaded = loadConsistencyState(dataDir, projectId);
      if (!loaded.ok) return loaded;
      if (params.kind === 'scene') {
        const scene = loaded.state.scenes[params.id];
        if (!scene) return { ok: false, status: 404, error: `SCENE_NOT_FOUND:${params.id}` };
        return buildSceneAnchorGridPreset(scene, params);
      }
      const ch = loaded.state.characters[params.id];
      if (!ch) return { ok: false, status: 404, error: `CHARACTER_NOT_FOUND:${params.id}` };
      return buildCharacterTurnaroundPreset(ch, params);
    },
  };
}
