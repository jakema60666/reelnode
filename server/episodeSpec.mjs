import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeSegment } from './securityR2.mjs';

export const EPISODE_SPEC_VERSION = '1.0';
export const VALID_ENTRY_KINDS = ['idea', 'novel', 'script', 'storyboard'];
export const VALID_ASPECT_RATIOS = ['9:16', '16:9', '1:1', '3:4', '4:3'];
export const VALID_VOICE_MODES = ['native', 'vc_convert', 'tts_lipsync'];

const DEFAULT_PROJECT_ID = 'default';
const NON_SEMANTIC_PUNCT_RE = /[\s\u3000.,!?;:'"`~@#$%^&*()_+\-=[\]{}|\\/<>，。！？；：、‘’“”（）【】《》—–…·「」『』]/g;

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function normalizeStringArray(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map((x) => cleanStr(String(x ?? ''))).filter(Boolean);
}

/**
 * Normalize whitespace and non-semantic punctuation before hashing a field.
 */
export function normalizeSemanticText(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeSemanticText(item))
      .filter(Boolean)
      .sort()
      .join('|');
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return keys
      .map((k) => `${k}:${normalizeSemanticText(value[k])}`)
      .join('|');
  }
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(NON_SEMANTIC_PUNCT_RE, '');
}

function hashSemantic(value) {
  return crypto
    .createHash('sha256')
    .update(normalizeSemanticText(value), 'utf-8')
    .digest('hex')
    .slice(0, 16);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Validate a canonical EpisodeSpec v1.0 object.
 * Returns { ok, errors, spec } with actionable error strings.
 */
export function validateEpisodeSpec(spec) {
  const errors = [];
  if (!isPlainObject(spec)) {
    return { ok: false, errors: ['spec must be a JSON object'], spec: null };
  }

  const version = cleanStr(spec.version || EPISODE_SPEC_VERSION);
  if (version !== EPISODE_SPEC_VERSION) {
    errors.push(`version must be "${EPISODE_SPEC_VERSION}" (got "${version}")`);
  }

  const projectId = cleanStr(spec.projectId || DEFAULT_PROJECT_ID);
  const projCheck = assertSafeSegment(projectId);
  if (!projCheck.ok) {
    errors.push(`projectId is invalid: ${projCheck.error}`);
  }

  const entryKind = cleanStr(spec.entryKind || 'script');
  if (!VALID_ENTRY_KINDS.includes(entryKind)) {
    errors.push(`entryKind must be one of ${VALID_ENTRY_KINDS.join(', ')} (got "${entryKind}")`);
  }

  const title = cleanStr(spec.title);
  if (!title) {
    errors.push('title must be a non-empty string');
  }

  const aspectRatio = cleanStr(spec.aspectRatio || '9:16');
  if (!VALID_ASPECT_RATIOS.includes(aspectRatio)) {
    errors.push(`aspectRatio must be one of ${VALID_ASPECT_RATIOS.join(', ')} (got "${aspectRatio}")`);
  }

  const characters = Array.isArray(spec.characters) ? spec.characters : [];
  if (spec.characters !== undefined && !Array.isArray(spec.characters)) {
    errors.push('characters must be an array');
  }
  const seenCharIds = new Set();
  const normalizedCharacters = characters.map((c, idx) => {
    if (!isPlainObject(c)) {
      errors.push(`characters[${idx}] must be an object`);
      return null;
    }
    const id = cleanStr(c.id);
    const name = cleanStr(c.name);
    if (!id) errors.push(`characters[${idx}].id is required`);
    else if (seenCharIds.has(id)) errors.push(`duplicate character id "${id}"`);
    else seenCharIds.add(id);
    if (!name) errors.push(`characters[${idx}].name is required`);
    const voiceMode = cleanStr(c.voiceMode || 'native');
    if (!VALID_VOICE_MODES.includes(voiceMode)) {
      errors.push(`characters[${idx}].voiceMode must be one of ${VALID_VOICE_MODES.join(', ')} (got "${voiceMode}")`);
    }
    return {
      id,
      name,
      stage: cleanStr(c.stage || 'base'),
      visualSummary: cleanStr(c.visualSummary),
      voiceId: cleanStr(c.voiceId),
      refAudioPath: cleanStr(c.refAudioPath),
      voiceMode: VALID_VOICE_MODES.includes(voiceMode) ? voiceMode : 'native',
    };
  }).filter(Boolean);

  const scenes = Array.isArray(spec.scenes) ? spec.scenes : [];
  if (spec.scenes !== undefined && !Array.isArray(spec.scenes)) {
    errors.push('scenes must be an array');
  }
  const seenSceneIds = new Set();
  const normalizedScenes = scenes.map((s, idx) => {
    if (!isPlainObject(s)) {
      errors.push(`scenes[${idx}] must be an object`);
      return null;
    }
    const id = cleanStr(s.id);
    const name = cleanStr(s.name);
    if (!id) errors.push(`scenes[${idx}].id is required`);
    else if (seenSceneIds.has(id)) errors.push(`duplicate scene id "${id}"`);
    else seenSceneIds.add(id);
    if (!name) errors.push(`scenes[${idx}].name is required`);
    return {
      id,
      name,
      stage: cleanStr(s.stage || 'base'),
      lighting: cleanStr(s.lighting),
      timeOfDay: cleanStr(s.timeOfDay),
    };
  }).filter(Boolean);

  let voiceMap = {};
  if (spec.voiceMap !== undefined) {
    if (!isPlainObject(spec.voiceMap)) {
      errors.push('voiceMap must be an object mapping characterId to voiceId');
    } else {
      const vmEntries = [];
      for (const [rawKey, rawVal] of Object.entries(spec.voiceMap)) {
        const k = cleanStr(rawKey);
        if (!k) continue;
        if (isPlainObject(rawVal)) {
          const vmMode = cleanStr(rawVal.voiceMode || 'native');
          if (!VALID_VOICE_MODES.includes(vmMode)) {
            errors.push(`voiceMap["${k}"].voiceMode must be one of ${VALID_VOICE_MODES.join(', ')} (got "${vmMode}")`);
          }
          vmEntries.push([k, {
            voiceId: cleanStr(rawVal.voiceId),
            refAudioPath: cleanStr(rawVal.refAudioPath),
            voiceMode: VALID_VOICE_MODES.includes(vmMode) ? vmMode : 'native',
          }]);
        } else {
          vmEntries.push([k, cleanStr(String(rawVal ?? ''))]);
        }
      }
      voiceMap = Object.fromEntries(vmEntries);
    }
  }

  if (!Array.isArray(spec.shots)) {
    errors.push('shots must be an array');
  }
  const rawShots = Array.isArray(spec.shots) ? spec.shots : [];
  const seenShotIds = new Set();
  const normalizedShots = rawShots.map((sh, idx) => {
    if (!isPlainObject(sh)) {
      errors.push(`shots[${idx}] must be an object`);
      return null;
    }
    const shotId = cleanStr(sh.shotId);
    if (!shotId) errors.push(`shots[${idx}].shotId is required`);
    else if (seenShotIds.has(shotId)) errors.push(`duplicate shotId "${shotId}"`);
    else seenShotIds.add(shotId);

    const order = sh.order === undefined ? idx + 1 : Number(sh.order);
    if (!Number.isFinite(order) || order < 0) {
      errors.push(`shots[${idx}].order must be a non-negative number`);
    }

    const durationSec = sh.durationSec === undefined ? 3 : Number(sh.durationSec);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      errors.push(`shots[${idx}].durationSec must be a positive number`);
    }

    const sceneId = cleanStr(sh.sceneId);
    const sceneRef = cleanStr(sh.sceneRef || sceneId);

    return {
      shotId,
      sceneId,
      order,
      visualPrompt: cleanStr(sh.visualPrompt),
      camera: cleanStr(sh.camera),
      dialogue: cleanStr(sh.dialogue),
      speakerId: cleanStr(sh.speakerId),
      props: normalizeStringArray(sh.props),
      durationSec,
      characterRefs: normalizeStringArray(sh.characterRefs),
      sceneRef,
    };
  }).filter(Boolean);

  if (errors.length > 0) {
    return { ok: false, valid: false, errors, warnings: [], spec: null };
  }

  const warnings = [];
  for (const sh of normalizedShots) {
    if (!sh.dialogue || !(sh.durationSec > 0)) continue;
    const cjkMatches = sh.dialogue.match(/[\u4e00-\u9fff]/g) || [];
    const cjkChars = cjkMatches.length;
    const charsPerSec = Math.round((cjkChars / sh.durationSec) * 100) / 100;
    if (charsPerSec > 4.0) {
      const suggestedMinSec = Math.ceil((cjkChars / 4.0) * 10) / 10;
      warnings.push({
        code: 'DIALOGUE_TOO_FAST_SWALLOW_RISK',
        shotId: sh.shotId,
        cjkChars,
        durationSec: sh.durationSec,
        charsPerSec,
        suggestedMinSec,
        message: `Shot "${sh.shotId}" dialogue pacing is ${charsPerSec} CJK chars/sec (> 4.0); consider lengthening durationSec to at least ${suggestedMinSec}s or splitting the shot.`,
      });
    }
  }

  return {
    ok: true,
    valid: true,
    errors: [],
    warnings,
    spec: {
      version: EPISODE_SPEC_VERSION,
      projectId,
      entryKind,
      title,
      aspectRatio,
      characters: normalizedCharacters,
      scenes: normalizedScenes,
      voiceMap,
      shots: normalizedShots,
    },
  };
}

const SCENE_HEADING_RE = /^(?:(INT\.|EXT\.|INT\/EXT\.|I\/E\.)\s*(.+)|(?:第[一二三四五六七八九十百\d]+场|场景\s*\d*)[\s：:.-]*(.*))$/i;
const SHOT_CALLOUT_RE = /^(?:(CLOSE\s+ON|INSERT|POV|WIDE|MEDIUM|MCU|ECU|TWO\s+SHOT|特写|近景|中景|全景|远景|俯拍|仰拍|镜头))[\s：:.-]*(.*)$/i;
const SPEAKER_COLON_RE = /^([A-Za-z\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5·\s]{0,18})[:：]\s*(.+)$/;
const FOUNTAIN_SPEAKER_RE = /^[A-Z][A-Z0-9_\s]{1,24}(?:\s*\([^)]+\))?$/;

function makeSlugId(prefix, text, fallbackIndex) {
  const ascii = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  if (ascii) return `${prefix}_${ascii}`;
  return `${prefix}_${String(fallbackIndex).padStart(2, '0')}`;
}

/**
 * Lightweight pure-JS parser converting mixed Chinese/Fountain script text into an EpisodeSpec draft.
 * Zero external LLM calls.
 */
export function parseScriptToEpisodeSpec(rawText, opts = {}) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text
    .split('\n')
    .filter((line) => !/^\s*`{3,}[a-zA-Z0-9_-]*\s*$/.test(line));
  const projectId = cleanStr(opts.projectId || DEFAULT_PROJECT_ID);
  const title = cleanStr(opts.title || 'Untitled Episode');
  const aspectRatio = VALID_ASPECT_RATIOS.includes(cleanStr(opts.aspectRatio))
    ? cleanStr(opts.aspectRatio)
    : '9:16';
  const entryKind = VALID_ENTRY_KINDS.includes(cleanStr(opts.entryKind))
    ? cleanStr(opts.entryKind)
    : 'script';

  const scenes = [];
  const sceneByName = new Map();
  const characters = [];
  const charByName = new Map();
  const shots = [];

  let currentScene = null;
  let pendingCamera = '';
  let pendingVisual = '';
  let pendingFountainSpeaker = '';

  function ensureScene(name, hint = '') {
    const cleanName = cleanStr(name) || `Scene ${scenes.length + 1}`;
    const key = normalizeSemanticText(cleanName) || cleanName;
    if (sceneByName.has(key)) return sceneByName.get(key);
    const id = makeSlugId('scene', cleanName, scenes.length + 1);
    let timeOfDay = '';
    if (/night|夜/i.test(cleanName + ' ' + hint)) timeOfDay = 'night';
    else if (/day|日|白天/i.test(cleanName + ' ' + hint)) timeOfDay = 'day';
    else if (/dusk|黄昏|傍晚/i.test(cleanName + ' ' + hint)) timeOfDay = 'dusk';
    else if (/dawn|黎明|清晨/i.test(cleanName + ' ' + hint)) timeOfDay = 'dawn';
    const scene = {
      id,
      name: cleanName,
      stage: 'base',
      lighting: timeOfDay === 'night' ? 'low-key night' : '',
      timeOfDay,
    };
    scenes.push(scene);
    sceneByName.set(key, scene);
    return scene;
  }

  function ensureCharacter(rawName) {
    const cleanName = cleanStr(rawName.replace(/\([^)]*\)/g, ''));
    if (!cleanName) return null;
    const key = normalizeSemanticText(cleanName) || cleanName;
    if (charByName.has(key)) return charByName.get(key);
    const id = makeSlugId('char', cleanName, characters.length + 1);
    const char = {
      id,
      name: cleanName,
      stage: 'base',
      visualSummary: '',
      voiceId: '',
      refAudioPath: '',
      voiceMode: 'native',
    };
    characters.push(char);
    charByName.set(key, char);
    return char;
  }

  function pushShot({ visualPrompt = '', camera = '', dialogue = '', speakerId = '', characterRefs = [] }) {
    if (!currentScene) {
      currentScene = ensureScene('Default Scene');
    }
    const order = shots.length + 1;
    const shotId = `shot_${String(order).padStart(3, '0')}`;
    const refs = [...new Set([...(speakerId ? [speakerId] : []), ...characterRefs])];
    const wordCount = cleanStr(dialogue).length;
    const durationSec = dialogue
      ? Math.max(2, Math.min(12, Math.round((wordCount / 4.5 + 1.2) * 10) / 10))
      : 3;
    shots.push({
      shotId,
      sceneId: currentScene.id,
      order,
      visualPrompt: cleanStr(visualPrompt),
      camera: cleanStr(camera),
      dialogue: cleanStr(dialogue),
      speakerId,
      props: [],
      durationSec,
      characterRefs: refs,
      sceneRef: currentScene.id,
    });
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      pendingFountainSpeaker = '';
      continue;
    }

    // 1. Scene heading
    const sceneMatch = line.match(SCENE_HEADING_RE);
    if (sceneMatch) {
      if (pendingVisual || pendingCamera) {
        pushShot({ visualPrompt: pendingVisual, camera: pendingCamera });
        pendingVisual = '';
        pendingCamera = '';
      }
      const prefix = cleanStr(sceneMatch[1] || '');
      const rest = cleanStr(sceneMatch[2] || sceneMatch[3] || line);
      const heading = prefix ? `${prefix} ${rest}` : rest || line;
      currentScene = ensureScene(heading, line);
      pendingFountainSpeaker = '';
      continue;
    }

    // 2. Pending Fountain uppercase speaker dialogue line
    if (pendingFountainSpeaker) {
      if (/^\([^)]+\)$/.test(line)) {
        pendingVisual = [pendingVisual, line].filter(Boolean).join(' ');
        continue;
      }
      const char = ensureCharacter(pendingFountainSpeaker);
      pushShot({
        visualPrompt: pendingVisual || `${char.name} speaks`,
        camera: pendingCamera,
        dialogue: line,
        speakerId: char.id,
      });
      pendingVisual = '';
      pendingCamera = '';
      pendingFountainSpeaker = '';
      continue;
    }

    // 3. Explicit shot callout (CLOSE ON / INSERT / POV / 特写 / 近景 / 全景...)
    const shotMatch = line.match(SHOT_CALLOUT_RE);
    if (shotMatch) {
      if (pendingVisual || pendingCamera) {
        pushShot({ visualPrompt: pendingVisual, camera: pendingCamera });
      }
      pendingCamera = cleanStr(shotMatch[1]);
      pendingVisual = cleanStr(shotMatch[2]) || `${pendingCamera} shot`;
      continue;
    }

    // 4. Inline speaker:dialogue (supports Chinese colon ： and ASCII colon :)
    const colonMatch = line.match(SPEAKER_COLON_RE);
    if (colonMatch) {
      const candidateSpeaker = cleanStr(colonMatch[1]);
      const speech = cleanStr(colonMatch[2]);
      const lower = candidateSpeaker.toLowerCase();
      if (!['cut to', 'fade in', 'fade out', 'note', 'music', 'sfx', '音效', '音乐', '旁白备注'].includes(lower)) {
        const char = ensureCharacter(candidateSpeaker);
        pushShot({
          visualPrompt: pendingVisual || `${char.name} speaking in ${currentScene ? currentScene.name : 'scene'}`,
          camera: pendingCamera,
          dialogue: speech,
          speakerId: char.id,
        });
        pendingVisual = '';
        pendingCamera = '';
        continue;
      }
    }

    // 5. Fountain uppercase speaker heading
    if (FOUNTAIN_SPEAKER_RE.test(line) && !line.endsWith('.') && line.length <= 28) {
      pendingFountainSpeaker = line;
      continue;
    }

    // 6. Action / visual description line
    pendingVisual = [pendingVisual, line].filter(Boolean).join(' ');
  }

  if (pendingVisual || pendingCamera) {
    pushShot({ visualPrompt: pendingVisual, camera: pendingCamera });
  }

  const spec = {
    version: EPISODE_SPEC_VERSION,
    projectId,
    entryKind,
    title,
    aspectRatio,
    characters,
    scenes,
    voiceMap: {},
    shots,
  };

  return validateEpisodeSpec(spec);
}

function addStale(staleMap, shotId, targets, reason) {
  if (!shotId || !targets.length) return;
  if (!staleMap.has(shotId)) {
    staleMap.set(shotId, { targets: new Set(), reasons: new Set() });
  }
  const entry = staleMap.get(shotId);
  for (const t of targets) entry.targets.add(t);
  if (reason) entry.reasons.add(reason);
}

/**
 * Field-level semantic STALE diff between two EpisodeSpec objects.
 * Ignores whitespace and non-semantic punctuation changes.
 */
export function diffEpisodeSpecs(prevSpec, nextSpec) {
  const prevShots = Array.isArray(prevSpec?.shots) ? prevSpec.shots : [];
  const nextShots = Array.isArray(nextSpec?.shots) ? nextSpec.shots : [];

  const prevShotMap = new Map(prevShots.map((s) => [s.shotId, s]));
  const nextShotMap = new Map(nextShots.map((s) => [s.shotId, s]));

  const addedShots = [];
  const removedShots = [];
  const modifiedShots = [];
  const unchangedShots = [];
  const staleMap = new Map();

  // Check global character stage / visual / voiceId changes
  const prevChars = new Map((Array.isArray(prevSpec?.characters) ? prevSpec.characters : []).map((c) => [c.id, c]));
  const nextChars = new Map((Array.isArray(nextSpec?.characters) ? nextSpec.characters : []).map((c) => [c.id, c]));
  const changedCharVisual = new Set();
  const changedCharVoice = new Set();
  const changedCharVoiceTargets = new Map();

  function markVoiceTargets(charId, targets) {
    if (!charId) return;
    changedCharVoice.add(charId);
    if (!changedCharVoiceTargets.has(charId)) {
      changedCharVoiceTargets.set(charId, new Set());
    }
    const bucket = changedCharVoiceTargets.get(charId);
    for (const t of targets) bucket.add(t);
  }

  function extractVoiceEntry(entry) {
    if (isPlainObject(entry)) {
      return {
        voiceId: cleanStr(entry.voiceId),
        refAudioPath: cleanStr(entry.refAudioPath),
        voiceMode: cleanStr(entry.voiceMode || 'native'),
      };
    }
    return {
      voiceId: cleanStr(String(entry ?? '')),
      refAudioPath: '',
      voiceMode: 'native',
    };
  }

  for (const [id, nc] of nextChars.entries()) {
    const pc = prevChars.get(id);
    if (!pc) continue;
    if (hashSemantic(pc.stage) !== hashSemantic(nc.stage) || hashSemantic(pc.visualSummary) !== hashSemantic(nc.visualSummary)) {
      changedCharVisual.add(id);
    }
    const pVoiceMode = cleanStr(pc.voiceMode || 'native');
    const nVoiceMode = cleanStr(nc.voiceMode || 'native');
    if (hashSemantic(pc.voiceId) !== hashSemantic(nc.voiceId)) {
      markVoiceTargets(id, ['audio', 'captions', 'lipsync']);
    }
    if (hashSemantic(pc.refAudioPath) !== hashSemantic(nc.refAudioPath)) {
      markVoiceTargets(id, ['audio', 'lipsync']);
    }
    if (pVoiceMode !== nVoiceMode) {
      const involvesTts = pVoiceMode === 'tts_lipsync' || nVoiceMode === 'tts_lipsync';
      markVoiceTargets(id, involvesTts ? ['audio', 'captions', 'lipsync'] : ['audio', 'lipsync']);
    }
  }

  // Check voiceMap changes
  const prevVoiceMap = isPlainObject(prevSpec?.voiceMap) ? prevSpec.voiceMap : {};
  const nextVoiceMap = isPlainObject(nextSpec?.voiceMap) ? nextSpec.voiceMap : {};
  const allVoiceKeys = new Set([...Object.keys(prevVoiceMap), ...Object.keys(nextVoiceMap)]);
  for (const charId of allVoiceKeys) {
    const pv = extractVoiceEntry(prevVoiceMap[charId]);
    const nv = extractVoiceEntry(nextVoiceMap[charId]);
    if (hashSemantic(pv.voiceId) !== hashSemantic(nv.voiceId)) {
      markVoiceTargets(charId, ['audio', 'captions', 'lipsync']);
    }
    if (hashSemantic(pv.refAudioPath) !== hashSemantic(nv.refAudioPath)) {
      markVoiceTargets(charId, ['audio', 'lipsync']);
    }
    if (pv.voiceMode !== nv.voiceMode) {
      const involvesTts = pv.voiceMode === 'tts_lipsync' || nv.voiceMode === 'tts_lipsync';
      markVoiceTargets(charId, involvesTts ? ['audio', 'captions', 'lipsync'] : ['audio', 'lipsync']);
    }
  }

  // Check global scene stage / lighting / timeOfDay changes
  const prevScenes = new Map((Array.isArray(prevSpec?.scenes) ? prevSpec.scenes : []).map((s) => [s.id, s]));
  const nextScenes = new Map((Array.isArray(nextSpec?.scenes) ? nextSpec.scenes : []).map((s) => [s.id, s]));
  const changedScenes = new Set();
  for (const [id, ns] of nextScenes.entries()) {
    const ps = prevScenes.get(id);
    if (!ps) continue;
    if (
      hashSemantic(ps.stage) !== hashSemantic(ns.stage) ||
      hashSemantic(ps.lighting) !== hashSemantic(ns.lighting) ||
      hashSemantic(ps.timeOfDay) !== hashSemantic(ns.timeOfDay)
    ) {
      changedScenes.add(id);
    }
  }

  for (const shotId of prevShotMap.keys()) {
    if (!nextShotMap.has(shotId)) {
      removedShots.push(shotId);
    }
  }

  for (const [shotId, ns] of nextShotMap.entries()) {
    const ps = prevShotMap.get(shotId);
    if (!ps) {
      addedShots.push(shotId);
      addStale(staleMap, shotId, ['image', 'video', 'audio', 'captions', 'lipsync', 'timeline'], 'shot_added');
      continue;
    }

    const fieldChanges = [];

    const dialogueChanged =
      hashSemantic(ps.dialogue) !== hashSemantic(ns.dialogue) ||
      hashSemantic(ps.speakerId) !== hashSemantic(ns.speakerId);
    if (dialogueChanged) {
      fieldChanges.push('dialogue');
      addStale(staleMap, shotId, ['audio', 'captions', 'lipsync'], 'dialogue_or_speaker_changed');
    }

    const visualChanged =
      hashSemantic(ps.visualPrompt) !== hashSemantic(ns.visualPrompt) ||
      hashSemantic(ps.camera) !== hashSemantic(ns.camera) ||
      hashSemantic(ps.characterRefs) !== hashSemantic(ns.characterRefs) ||
      hashSemantic(ps.sceneRef || ps.sceneId) !== hashSemantic(ns.sceneRef || ns.sceneId) ||
      hashSemantic(ps.props) !== hashSemantic(ns.props);
    if (visualChanged) {
      fieldChanges.push('visual');
      addStale(staleMap, shotId, ['image', 'video'], 'visual_changed');
    }

    const durationChanged = Number(ps.durationSec) !== Number(ns.durationSec);
    if (durationChanged) {
      fieldChanges.push('durationSec');
      addStale(staleMap, shotId, ['video', 'timeline'], 'duration_changed');
    }

    // Apply referenced character stage/visual changes
    const refs = new Set([...(Array.isArray(ns.characterRefs) ? ns.characterRefs : []), ns.speakerId].filter(Boolean));
    for (const cid of refs) {
      if (changedCharVisual.has(cid)) {
        fieldChanges.push(`character_stage:${cid}`);
        addStale(staleMap, shotId, ['image', 'video'], `character_visual_changed:${cid}`);
      }
    }
    if (ns.speakerId && changedCharVoice.has(ns.speakerId)) {
      fieldChanges.push(`voice:${ns.speakerId}`);
      const targets = changedCharVoiceTargets.has(ns.speakerId)
        ? Array.from(changedCharVoiceTargets.get(ns.speakerId))
        : ['audio', 'captions', 'lipsync'];
      addStale(staleMap, shotId, targets, `voice_changed:${ns.speakerId}`);
    }

    // Apply referenced scene stage/lighting/timeOfDay changes
    const sRef = ns.sceneRef || ns.sceneId;
    if (sRef && changedScenes.has(sRef)) {
      fieldChanges.push(`scene_stage:${sRef}`);
      addStale(staleMap, shotId, ['image', 'video'], `scene_changed:${sRef}`);
    }

    if (fieldChanges.length > 0) {
      modifiedShots.push({ shotId, fields: [...new Set(fieldChanges)] });
    } else {
      unchangedShots.push(shotId);
    }
  }

  const staleTargets = Array.from(staleMap.entries()).map(([shotId, info]) => ({
    shotId,
    targets: Array.from(info.targets),
    reasons: Array.from(info.reasons),
  }));

  let impact = 'none';
  if (addedShots.length > 0 || removedShots.length > 0) impact = 'structural';
  else if (staleTargets.length > 0) impact = 'partial';

  return {
    impact,
    addedShots,
    removedShots,
    modifiedShots,
    unchangedShots,
    staleTargets,
  };
}

function getEpisodeSpecFilePath(dataDir, projectId) {
  const safeId = cleanStr(projectId || DEFAULT_PROJECT_ID);
  const check = assertSafeSegment(safeId);
  if (!check.ok) {
    return { ok: false, error: `Invalid projectId: ${check.error}`, filePath: '' };
  }
  const projectDir = path.join(path.resolve(dataDir), 'projects', safeId);
  return { ok: true, filePath: path.join(projectDir, 'episode-spec.json'), projectDir };
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Load persisted episode-spec.json for a project.
 */
export function getEpisodeSpec(dataDir, projectId = DEFAULT_PROJECT_ID) {
  const target = getEpisodeSpecFilePath(dataDir, projectId);
  if (!target.ok) return { ok: false, status: 400, error: target.error };
  if (!fs.existsSync(target.filePath)) {
    return { ok: true, exists: false, revision: 0, spec: null, path: target.filePath };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(target.filePath, 'utf-8'));
    const revision = Number(raw?._revision || 1);
    const spec = raw?.spec || raw;
    return { ok: true, exists: true, revision, spec, updatedAt: raw?._updatedAt || null };
  } catch (err) {
    return { ok: false, status: 500, error: `Failed to read episode-spec.json: ${err?.message || String(err)}` };
  }
}

/**
 * Validate, semantically diff against prior revision, and atomically persist episode-spec.json.
 */
export function saveEpisodeSpec(dataDir, projectId, inputSpec) {
  const effectiveProjectId = cleanStr(projectId || inputSpec?.projectId || DEFAULT_PROJECT_ID);
  const candidate = isPlainObject(inputSpec) ? { ...inputSpec, projectId: effectiveProjectId } : inputSpec;
  const validated = validateEpisodeSpec(candidate);
  if (!validated.ok) {
    return { ok: false, status: 400, errors: validated.errors, error: validated.errors.join('; ') };
  }

  const target = getEpisodeSpecFilePath(dataDir, effectiveProjectId);
  if (!target.ok) return { ok: false, status: 400, error: target.error };

  const prev = getEpisodeSpec(dataDir, effectiveProjectId);
  const prevSpec = prev.ok && prev.exists ? prev.spec : null;
  const diff = prevSpec ? diffEpisodeSpecs(prevSpec, validated.spec) : {
    impact: validated.spec.shots.length > 0 ? 'structural' : 'none',
    addedShots: validated.spec.shots.map((s) => s.shotId),
    removedShots: [],
    modifiedShots: [],
    unchangedShots: [],
    staleTargets: validated.spec.shots.map((s) => ({
      shotId: s.shotId,
      targets: ['image', 'video', 'audio', 'captions', 'lipsync', 'timeline'],
      reasons: ['initial_create'],
    })),
  };

  const revision = (prev.ok ? prev.revision : 0) + 1;
  const updatedAt = new Date().toISOString();
  writeJsonAtomic(target.filePath, {
    _revision: revision,
    _updatedAt: updatedAt,
    spec: validated.spec,
  });

  return {
    ok: true,
    revision,
    updatedAt,
    spec: validated.spec,
    diff,
    warnings: validated.warnings,
  };
}

/**
 * MCP handlers for Round 22: lean episode_spec_upsert & episode_spec_diff.
 */
export function createEpisodeSpecMcpHandlers(dataDir) {
  return {
    episode_spec_upsert: async (args = {}) => {
      const projectId = cleanStr(args.projectId || args.spec?.projectId || DEFAULT_PROJECT_ID);
      return saveEpisodeSpec(dataDir, projectId, args.spec || {});
    },
    episode_spec_diff: async (args = {}) => {
      const projectId = cleanStr(args.projectId || DEFAULT_PROJECT_ID);
      const nextRaw = args.nextSpec || args.spec;
      const validatedNext = validateEpisodeSpec(isPlainObject(nextRaw) ? { ...nextRaw, projectId } : nextRaw);
      if (!validatedNext.ok) {
        return { ok: false, status: 400, errors: validatedNext.errors, error: validatedNext.errors.join('; ') };
      }
      let prevSpec = args.prevSpec || null;
      if (!prevSpec) {
        const current = getEpisodeSpec(dataDir, projectId);
        if (!current.ok) return current;
        prevSpec = current.spec || { shots: [], characters: [], scenes: [], voiceMap: {} };
      }
      return {
        ok: true,
        projectId,
        diff: diffEpisodeSpecs(prevSpec, validatedNext.spec),
      };
    },
  };
}
