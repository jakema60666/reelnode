/**
 * ReelNode Q4 — Character Wardrobe Core Module (Pure ESM, Zero External Deps)
 *
 * Self-built implementation inspired by film costume/wardrobe Bible workflows
 * and character-consistency locking concepts.
 *
 * Responsibilities:
 *   1. Immutable signature traits (identity anchors locked across outfit changes)
 *   2. Structured multi-outfit catalog per character (clothing, hair, accessories, makeup, shoes, palette, extraPrompt)
 *   3. Immutable outfit version history, new version creation, and audit-preserving rollback (new revision)
 *   4. Idempotent prompt composition: [[IDENTITY_LOCK: ...]] + [[OUTFIT: ...]]
 *      Coexists cleanly with Q3 [[LIGHTING: ...]] and existing segmentPrompt fields.
 *   5. Shot binding (shotId -> characterId + outfitId + version)
 */

export const TRAIT_CATEGORIES = Object.freeze([
  'face',
  'hair',
  'body',
  'skin',
  'mark',
  'style',
]);

export const TRAIT_CATEGORY_LABELS = Object.freeze({
  face: '五官骨相',
  hair: '发际线/发质',
  body: '身形比例',
  skin: '肤色',
  mark: '标志印记',
  style: '气质风格',
});

export const OUTFIT_SLOT_KEYS = Object.freeze([
  'clothing',
  'hair',
  'accessories',
  'makeup',
  'shoes',
  'palette',
  'extraPrompt',
]);

export const IDENTITY_LOCK_REGEX = /\[\[IDENTITY_LOCK:[\s\S]*?\]\]/gi;
export const OUTFIT_BLOCK_REGEX = /\[\[OUTFIT:[\s\S]*?\]\]/gi;
export const LIGHTING_BLOCK_REGEX = /\[\[LIGHTING:[\s\S]*?\]\]/gi;

function clone(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(clone);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = clone(v);
  }
  return out;
}

function nowIso(ts) {
  return ts ? String(ts) : new Date().toISOString();
}

function slugId(prefix, raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function uniqueId(prefix, label, existingSet) {
  const base = slugId(prefix, label);
  if (!existingSet || !existingSet.has(base)) return base;
  let i = 2;
  while (existingSet.has(`${base}_${i}`)) i += 1;
  return `${base}_${i}`;
}

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

export function normalizeTrait(input = {}, index = 0) {
  const label = String(input.label || input.name || '').trim();
  const category = TRAIT_CATEGORIES.includes(input.category) ? input.category : 'face';
  const promptTag = String(input.promptTag || input.tag || label).trim();
  const id = String(input.id || '').trim() || `trait_${index + 1}_${slugId('t', label || promptTag)}`;
  // Signature traits default to locked: true so outfit edits never erase identity anchors.
  const locked = input.locked === undefined ? true : Boolean(input.locked);
  return {
    id,
    label: label || promptTag || `特征 ${index + 1}`,
    category,
    promptTag: promptTag || label,
    locked,
  };
}

export function normalizeOutfitFields(input = {}) {
  const paletteRaw = input.palette;
  let palette = [];
  if (Array.isArray(paletteRaw)) {
    palette = paletteRaw.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 8);
  } else if (typeof paletteRaw === 'string') {
    palette = paletteRaw
      .split(/[,，、;；\s]+/)
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 8);
  }
  return {
    clothing: String(input.clothing || '').trim(),
    hair: String(input.hair || '').trim(),
    accessories: String(input.accessories || '').trim(),
    makeup: String(input.makeup || '').trim(),
    shoes: String(input.shoes || '').trim(),
    palette,
    extraPrompt: String(input.extraPrompt || input.prompt || '').trim(),
  };
}

export function summarizeOutfitFields(fields = {}) {
  const parts = [];
  if (fields.clothing) parts.push(fields.clothing.slice(0, 28));
  if (fields.hair) parts.push(`发型:${fields.hair.slice(0, 16)}`);
  if (fields.accessories) parts.push(`配饰:${fields.accessories.slice(0, 16)}`);
  if (fields.makeup) parts.push(`妆容:${fields.makeup.slice(0, 16)}`);
  if (fields.shoes) parts.push(`鞋履:${fields.shoes.slice(0, 14)}`);
  if (Array.isArray(fields.palette) && fields.palette.length) {
    parts.push(`色调:${fields.palette.slice(0, 3).join('/')}`);
  }
  if (!parts.length && fields.extraPrompt) {
    parts.push(fields.extraPrompt.slice(0, 36));
  }
  return parts.join(' · ') || '空造型快照';
}

export function createEmptyWardrobeState(projectId = 'default') {
  return {
    version: 1,
    projectId: sanitizeProjectId(projectId),
    characters: {},
    shotBindings: {},
    updatedAt: null,
  };
}

export function normalizeCharacterEntry(input = {}) {
  const characterId = String(input.characterId || input.id || '').trim() || slugId('char', input.name || 'character');
  const traits = Array.isArray(input.traits)
    ? input.traits.map((t, i) => normalizeTrait(t, i)).filter((t) => t.label || t.promptTag)
    : [];
  const outfits = Array.isArray(input.outfits)
    ? input.outfits.map((o) => normalizeOutfitEntry(o)).filter(Boolean)
    : [];
  let activeOutfitId = input.activeOutfitId ? String(input.activeOutfitId).trim() : null;
  if (activeOutfitId && !outfits.some((o) => o.outfitId === activeOutfitId)) {
    activeOutfitId = outfits[0] ? outfits[0].outfitId : null;
  }
  return {
    characterId,
    name: String(input.name || characterId).trim(),
    role: String(input.role || '').trim(),
    avatarHint: String(input.avatarHint || '').trim(),
    traits,
    activeOutfitId,
    activeVersion: input.activeVersion ? Number(input.activeVersion) : null,
    outfits,
    updatedAt: input.updatedAt || null,
  };
}

export function normalizeOutfitEntry(input = {}) {
  if (!input || typeof input !== 'object') return null;
  const outfitId = String(input.outfitId || input.id || '').trim() || slugId('outfit', input.name || 'look');
  const history = Array.isArray(input.history) && input.history.length
    ? input.history.map((snap, idx) => ({
      version: Number(snap.version) || idx + 1,
      note: String(snap.note || '').trim() || `v${Number(snap.version) || idx + 1}`,
      createdAt: snap.createdAt || nowIso(),
      rolledBackFrom: snap.rolledBackFrom ? Number(snap.rolledBackFrom) : null,
      fields: normalizeOutfitFields(snap.fields || snap),
      summary: String(snap.summary || summarizeOutfitFields(normalizeOutfitFields(snap.fields || snap))),
    }))
    : [
      {
        version: Number(input.currentVersion) || 1,
        note: '初始造型版本',
        createdAt: input.createdAt || nowIso(),
        rolledBackFrom: null,
        fields: normalizeOutfitFields(input.fields || input),
        summary: summarizeOutfitFields(normalizeOutfitFields(input.fields || input)),
      },
    ];
  const latestVersion = history.reduce((m, s) => Math.max(m, s.version), 1);
  const currentVersion = Number(input.currentVersion) && history.some((s) => s.version === Number(input.currentVersion))
    ? Number(input.currentVersion)
    : latestVersion;
  const currentSnap = history.find((s) => s.version === currentVersion) || history[history.length - 1];
  return {
    outfitId,
    name: String(input.name || outfitId).trim(),
    tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    currentVersion,
    latestVersion,
    fields: clone(currentSnap.fields),
    history,
    createdAt: input.createdAt || history[0].createdAt,
    updatedAt: input.updatedAt || currentSnap.createdAt,
  };
}

export function normalizeWardrobeState(raw = {}, projectId = 'default') {
  const pid = sanitizeProjectId(raw.projectId || projectId);
  const characters = {};
  if (raw && raw.characters && typeof raw.characters === 'object') {
    for (const [key, entry] of Object.entries(raw.characters)) {
      const normalized = normalizeCharacterEntry({ ...entry, characterId: entry?.characterId || key });
      characters[normalized.characterId] = normalized;
    }
  }
  const shotBindings = {};
  if (raw && raw.shotBindings && typeof raw.shotBindings === 'object') {
    for (const [sid, b] of Object.entries(raw.shotBindings)) {
      if (b && typeof b === 'object') {
        shotBindings[String(sid)] = clone(b);
      }
    }
  }
  return {
    version: 1,
    projectId: pid,
    characters,
    shotBindings,
    updatedAt: raw && raw.updatedAt ? raw.updatedAt : null,
  };
}

export function getCharacter(state, characterId) {
  if (!state || !state.characters) return null;
  return state.characters[String(characterId || '').trim()] || null;
}

export function ensureCharacterInState(state, character = {}) {
  const next = normalizeWardrobeState(state, state?.projectId || 'default');
  const cid = String(character.characterId || character.id || '').trim() || slugId('char', character.name || 'character');
  if (!next.characters[cid]) {
    next.characters[cid] = normalizeCharacterEntry({ ...character, characterId: cid });
  } else if (character.name && !next.characters[cid].name) {
    next.characters[cid].name = String(character.name).trim();
  }
  return { state: next, character: next.characters[cid] };
}

/**
 * Upsert immutable signature traits for a character.
 * Existing locked traits cannot be silently overwritten unless `allowUpdateLocked: true`.
 */
export function upsertSignatureTraits(state, characterId, traitsInput, options = {}) {
  const cid = String(characterId || '').trim();
  if (!cid) return { ok: false, error: '缺少 characterId', code: 'MISSING_CHARACTER_ID' };
  const list = Array.isArray(traitsInput) ? traitsInput : [traitsInput];
  const { state: next, character } = ensureCharacterInState(state, {
    characterId: cid,
    name: options.characterName || cid,
    role: options.role || '',
  });
  const ts = nowIso(options.timestamp);
  const existingById = new Map(character.traits.map((t) => [t.id, t]));
  const rejected = [];

  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const normalized = normalizeTrait(raw, character.traits.length + i);
    if (!normalized.label && !normalized.promptTag) continue;

    if (existingById.has(normalized.id)) {
      const prev = existingById.get(normalized.id);
      if (prev.locked && !options.allowUpdateLocked) {
        // Respect immutable lock: reject mutation unless explicitly permitted
        rejected.push({ id: prev.id, reason: '签名特征已锁定，不可被覆盖' });
        continue;
      }
      const merged = {
        ...prev,
        ...normalized,
        locked: raw.locked === undefined ? prev.locked : Boolean(raw.locked),
      };
      existingById.set(normalized.id, merged);
    } else {
      const ids = new Set(existingById.keys());
      const id = raw.id ? normalized.id : uniqueId('trait', normalized.label, ids);
      existingById.set(id, { ...normalized, id });
    }
  }

  character.traits = Array.from(existingById.values());
  character.updatedAt = ts;
  next.updatedAt = ts;

  return {
    ok: true,
    state: next,
    character: clone(character),
    rejected,
  };
}

export function addSignatureTrait(state, characterId, trait, options = {}) {
  return upsertSignatureTraits(state, characterId, [trait], options);
}

export function lockSignatureTrait(state, characterId, traitId, locked = true, options = {}) {
  const next = normalizeWardrobeState(state, state?.projectId || 'default');
  const character = getCharacter(next, characterId);
  if (!character) return { ok: false, error: '未找到指定角色', code: 'CHARACTER_NOT_FOUND' };
  const target = character.traits.find((t) => t.id === String(traitId || '').trim());
  if (!target) return { ok: false, error: '未找到签名特征', code: 'TRAIT_NOT_FOUND' };
  target.locked = Boolean(locked);
  const ts = nowIso(options.timestamp);
  character.updatedAt = ts;
  next.updatedAt = ts;
  return { ok: true, state: next, character: clone(character), trait: clone(target) };
}

/**
 * Create a new outfit (starting at version v1 with immutable history snapshot).
 */
export function createOutfit(state, characterId, outfitInput = {}, options = {}) {
  const cid = String(characterId || '').trim();
  if (!cid) return { ok: false, error: '缺少 characterId', code: 'MISSING_CHARACTER_ID' };
  const name = String(outfitInput.name || '').trim();
  if (!name) return { ok: false, error: '造型名称不能为空', code: 'MISSING_OUTFIT_NAME' };

  const { state: next, character } = ensureCharacterInState(state, {
    characterId: cid,
    name: options.characterName || outfitInput.characterName || cid,
    role: options.role || '',
  });
  const ts = nowIso(options.timestamp);
  const existingIds = new Set(character.outfits.map((o) => o.outfitId));
  const outfitId = outfitInput.outfitId
    ? String(outfitInput.outfitId).trim()
    : uniqueId('outfit', name, existingIds);

  if (existingIds.has(outfitId)) {
    return { ok: false, error: `造型 ID 已存在: ${outfitId}`, code: 'DUPLICATE_OUTFIT_ID' };
  }

  const fields = normalizeOutfitFields(outfitInput.fields || outfitInput);
  const note = String(outfitInput.note || '初始造型').trim();
  const snapshot = {
    version: 1,
    note,
    createdAt: ts,
    rolledBackFrom: null,
    fields: clone(fields),
    summary: summarizeOutfitFields(fields),
  };

  const outfit = {
    outfitId,
    name,
    tags: Array.isArray(outfitInput.tags)
      ? outfitInput.tags.map((t) => String(t).trim()).filter(Boolean)
      : [],
    currentVersion: 1,
    latestVersion: 1,
    fields: clone(fields),
    history: [snapshot],
    createdAt: ts,
    updatedAt: ts,
  };

  character.outfits.push(outfit);
  if (outfitInput.setActive || !character.activeOutfitId) {
    character.activeOutfitId = outfitId;
    character.activeVersion = 1;
  }
  character.updatedAt = ts;
  next.updatedAt = ts;

  return { ok: true, state: next, character: clone(character), outfit: clone(outfit) };
}

/**
 * Append a new immutable version snapshot to an existing outfit.
 * Previous snapshots are never mutated.
 */
export function createOutfitVersion(state, characterId, outfitId, patch = {}, note = '', options = {}) {
  const next = normalizeWardrobeState(state, state?.projectId || 'default');
  const character = getCharacter(next, characterId);
  if (!character) return { ok: false, error: '未找到指定角色', code: 'CHARACTER_NOT_FOUND' };
  const outfit = character.outfits.find((o) => o.outfitId === String(outfitId || '').trim());
  if (!outfit) return { ok: false, error: '未找到指定造型', code: 'OUTFIT_NOT_FOUND' };

  const ts = nowIso(options.timestamp);
  const prevSnap = outfit.history.find((s) => s.version === outfit.currentVersion)
    || outfit.history[outfit.history.length - 1];
  const baseFields = prevSnap ? prevSnap.fields : outfit.fields;
  const rawPatch = patch && patch.fields ? patch.fields : patch;
  const mergedInput = { ...clone(baseFields) };
  for (const key of OUTFIT_SLOT_KEYS) {
    if (rawPatch && rawPatch[key] !== undefined) {
      mergedInput[key] = rawPatch[key];
    }
  }
  const fields = normalizeOutfitFields(mergedInput);
  const nextVersion = outfit.latestVersion + 1;
  const versionNote = String(note || patch?.note || `更新至 v${nextVersion}`).trim();

  const snapshot = {
    version: nextVersion,
    note: versionNote,
    createdAt: ts,
    rolledBackFrom: null,
    fields: clone(fields),
    summary: summarizeOutfitFields(fields),
  };

  outfit.history = [...outfit.history, snapshot];
  outfit.latestVersion = nextVersion;
  outfit.currentVersion = nextVersion;
  outfit.fields = clone(fields);
  if (patch && patch.name && String(patch.name).trim()) {
    outfit.name = String(patch.name).trim();
  }
  outfit.updatedAt = ts;
  if (character.activeOutfitId === outfit.outfitId) {
    character.activeVersion = nextVersion;
  }
  character.updatedAt = ts;
  next.updatedAt = ts;

  return { ok: true, state: next, character: clone(character), outfit: clone(outfit), version: clone(snapshot) };
}

/**
 * Audit-preserving rollback: restores fields from targetVersion by creating a
 * brand-new revision `v(latest+1)` with `rolledBackFrom: targetVersion`.
 * Existing history snapshots are NEVER deleted or rewritten.
 */
export function rollbackOutfitVersion(state, characterId, outfitId, targetVersion, note = '', options = {}) {
  const next = normalizeWardrobeState(state, state?.projectId || 'default');
  const character = getCharacter(next, characterId);
  if (!character) return { ok: false, error: '未找到指定角色', code: 'CHARACTER_NOT_FOUND' };
  const outfit = character.outfits.find((o) => o.outfitId === String(outfitId || '').trim());
  if (!outfit) return { ok: false, error: '未找到指定造型', code: 'OUTFIT_NOT_FOUND' };

  const tv = Number(targetVersion);
  const targetSnap = outfit.history.find((s) => s.version === tv);
  if (!targetSnap) {
    return { ok: false, error: `未找到历史版本 v${targetVersion}`, code: 'VERSION_NOT_FOUND' };
  }

  const ts = nowIso(options.timestamp);
  const nextVersion = outfit.latestVersion + 1;
  const restoredFields = clone(targetSnap.fields);
  const snapshot = {
    version: nextVersion,
    note: String(note || `回退至 v${tv}`).trim(),
    createdAt: ts,
    rolledBackFrom: tv,
    fields: restoredFields,
    summary: summarizeOutfitFields(restoredFields),
  };

  outfit.history = [...outfit.history, snapshot];
  outfit.latestVersion = nextVersion;
  outfit.currentVersion = nextVersion;
  outfit.fields = clone(restoredFields);
  outfit.updatedAt = ts;
  if (character.activeOutfitId === outfit.outfitId) {
    character.activeVersion = nextVersion;
  }
  character.updatedAt = ts;
  next.updatedAt = ts;

  return {
    ok: true,
    state: next,
    character: clone(character),
    outfit: clone(outfit),
    version: clone(snapshot),
    rolledBackFrom: tv,
  };
}

/**
 * Mark an outfit (and optionally specific version) as the character's active default look.
 */
export function setActiveOutfit(state, characterId, outfitId, version = null, options = {}) {
  const next = normalizeWardrobeState(state, state?.projectId || 'default');
  const character = getCharacter(next, characterId);
  if (!character) return { ok: false, error: '未找到指定角色', code: 'CHARACTER_NOT_FOUND' };
  const outfit = character.outfits.find((o) => o.outfitId === String(outfitId || '').trim());
  if (!outfit) return { ok: false, error: '未找到指定造型', code: 'OUTFIT_NOT_FOUND' };

  const resolvedVersion = version ? Number(version) : outfit.currentVersion;
  const snap = outfit.history.find((s) => s.version === resolvedVersion);
  if (!snap) {
    return { ok: false, error: `未找到造型版本 v${resolvedVersion}`, code: 'VERSION_NOT_FOUND' };
  }

  const ts = nowIso(options.timestamp);
  character.activeOutfitId = outfit.outfitId;
  character.activeVersion = snap.version;
  character.updatedAt = ts;
  next.updatedAt = ts;

  return { ok: true, state: next, character: clone(character), outfit: clone(outfit), activeVersion: snap.version };
}

export function getOutfitVersion(outfit, version = null) {
  if (!outfit || !Array.isArray(outfit.history) || !outfit.history.length) return null;
  const v = version ? Number(version) : Number(outfit.currentVersion);
  const found = outfit.history.find((s) => s.version === v) || outfit.history[outfit.history.length - 1];
  return clone(found);
}

export function listOutfitsSummary(character) {
  if (!character || !Array.isArray(character.outfits)) return [];
  return character.outfits.map((o) => ({
    outfitId: o.outfitId,
    name: o.name,
    isActive: character.activeOutfitId === o.outfitId,
    currentVersion: o.currentVersion,
    latestVersion: o.latestVersion,
    versionCount: o.history.length,
    palette: [...(o.fields?.palette || [])],
    summary: summarizeOutfitFields(o.fields),
    updatedAt: o.updatedAt,
  }));
}

/**
 * Strip existing [[IDENTITY_LOCK: ...]] and [[OUTFIT: ...]] blocks WITHOUT
 * touching [[LIGHTING: ...]] or any other segmentPrompt structure.
 */
export function stripWardrobeBlocks(prompt = '') {
  return String(prompt ?? '')
    .replace(IDENTITY_LOCK_REGEX, '')
    .replace(OUTFIT_BLOCK_REGEX, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Build the immutable signature traits lock block.
 * Only locked signature traits are included, ensuring changing outfits never loses identity.
 */
export function buildIdentityLockBlock(character) {
  if (!character) return '';
  const lockedTraits = (character.traits || []).filter((t) => t && t.locked !== false && (t.promptTag || t.label));
  if (!lockedTraits.length) return '';
  const tags = lockedTraits.map((t) => String(t.promptTag || t.label).trim()).filter(Boolean);
  if (!tags.length) return '';
  const label = String(character.name || character.characterId || '角色').trim();
  return `[[IDENTITY_LOCK: ${label} | ${tags.join(', ')}]]`;
}

/**
 * Build the outfit block for the selected outfit + version snapshot.
 */
export function buildOutfitBlock(character, outfit, versionSnapshot = null) {
  if (!outfit) return '';
  const snap = versionSnapshot || getOutfitVersion(outfit);
  const fields = snap ? snap.fields : (outfit.fields || {});
  const verNum = snap ? snap.version : (outfit.currentVersion || 1);
  const parts = [`${outfit.name} v${verNum}`];
  if (fields.clothing) parts.push(`服装: ${fields.clothing}`);
  if (fields.hair) parts.push(`发型: ${fields.hair}`);
  if (fields.accessories) parts.push(`配饰: ${fields.accessories}`);
  if (fields.makeup) parts.push(`妆容: ${fields.makeup}`);
  if (fields.shoes) parts.push(`鞋履: ${fields.shoes}`);
  if (Array.isArray(fields.palette) && fields.palette.length) {
    parts.push(`色调: ${fields.palette.join('/')}`);
  }
  if (fields.extraPrompt) parts.push(fields.extraPrompt);
  return `[[OUTFIT: ${parts.join(' | ')}]]`;
}

/**
 * Idempotently compose [[IDENTITY_LOCK: ...]] + [[OUTFIT: ...]] with basePrompt.
 * Never duplicates wardrobe blocks and preserves any existing [[LIGHTING: ...]] block.
 */
export function composeWardrobePrompt(basePrompt = '', character = null, outfit = null, version = null) {
  const original = String(basePrompt ?? '').trim();
  const cleaned = stripWardrobeBlocks(original);

  const identityBlock = buildIdentityLockBlock(character);
  const resolvedOutfit = outfit
    || (character && character.activeOutfitId
      ? (character.outfits || []).find((o) => o.outfitId === character.activeOutfitId)
      : (character?.outfits?.[0] || null));
  const versionSnap = resolvedOutfit ? getOutfitVersion(resolvedOutfit, version || character?.activeVersion) : null;
  const outfitBlock = resolvedOutfit ? buildOutfitBlock(character, resolvedOutfit, versionSnap) : '';

  const fragment = [identityBlock, outfitBlock].filter(Boolean).join('\n');

  // Preserve [[LIGHTING: ...]] block verbatim wherever it sits, placing wardrobe blocks ahead of it
  const lightingMatches = cleaned.match(LIGHTING_BLOCK_REGEX) || [];
  const baseWithoutLighting = cleaned.replace(LIGHTING_BLOCK_REGEX, '').trim();

  const sections = [];
  if (baseWithoutLighting) sections.push(baseWithoutLighting);
  if (fragment) sections.push(fragment);
  if (lightingMatches.length) sections.push(lightingMatches.join('\n'));

  const composedPrompt = sections.join('\n').trim();
  return {
    basePrompt: cleaned,
    identityBlock,
    outfitBlock,
    fragment,
    composedPrompt,
    version: versionSnap ? versionSnap.version : null,
    outfitId: resolvedOutfit ? resolvedOutfit.outfitId : null,
    outfitName: resolvedOutfit ? resolvedOutfit.name : null,
    changed: composedPrompt !== original,
  };
}

/**
 * Apply character + outfit + version binding to a target shotId.
 */
export function applyWardrobeToShot(state, payload = {}, options = {}) {
  const shotId = String(payload.shotId || '').trim();
  if (!shotId) return { ok: false, error: '缺少 shotId', code: 'MISSING_SHOT_ID' };
  const characterId = String(payload.characterId || '').trim();
  if (!characterId) return { ok: false, error: '缺少 characterId', code: 'MISSING_CHARACTER_ID' };

  const next = normalizeWardrobeState(state, state?.projectId || 'default');
  const character = getCharacter(next, characterId);
  if (!character) return { ok: false, error: '未找到指定角色', code: 'CHARACTER_NOT_FOUND' };

  const outfitId = String(payload.outfitId || character.activeOutfitId || '').trim();
  const outfit = character.outfits.find((o) => o.outfitId === outfitId);
  if (!outfit) return { ok: false, error: '未找到指定造型', code: 'OUTFIT_NOT_FOUND' };

  const targetVersion = payload.version ? Number(payload.version) : outfit.currentVersion;
  const versionSnap = outfit.history.find((s) => s.version === targetVersion);
  if (!versionSnap) {
    return { ok: false, error: `未找到造型版本 v${targetVersion}`, code: 'VERSION_NOT_FOUND' };
  }

  const sourcePrompt = payload.basePrompt !== undefined
    ? String(payload.basePrompt)
    : (payload.existingShot?.prompt || payload.existingShot?.image_prompt || next.shotBindings[shotId]?.basePrompt || '');

  const composed = composeWardrobePrompt(sourcePrompt, character, outfit, versionSnap.version);
  const ts = nowIso(options.timestamp);

  const binding = {
    shotId,
    characterId: character.characterId,
    characterName: character.name,
    outfitId: outfit.outfitId,
    outfitName: outfit.name,
    version: versionSnap.version,
    basePrompt: composed.basePrompt,
    identityBlock: composed.identityBlock,
    outfitBlock: composed.outfitBlock,
    fragment: composed.fragment,
    composedPrompt: composed.composedPrompt,
    lockedTraitsCount: (character.traits || []).filter((t) => t.locked !== false).length,
    boundAt: ts,
  };

  next.shotBindings[shotId] = binding;
  next.updatedAt = ts;

  const shotOut = payload.existingShot && typeof payload.existingShot === 'object'
    ? {
      ...payload.existingShot,
      wardrobe: {
        characterId: binding.characterId,
        outfitId: binding.outfitId,
        version: binding.version,
      },
      prompt: composed.composedPrompt,
      ...(typeof payload.existingShot.image_prompt === 'string'
        ? {
          image_prompt: composeWardrobePrompt(payload.existingShot.image_prompt, character, outfit, versionSnap.version).composedPrompt,
        }
        : {}),
      ...(typeof payload.existingShot.video_prompt === 'string'
        ? {
          video_prompt: composeWardrobePrompt(payload.existingShot.video_prompt, character, outfit, versionSnap.version).composedPrompt,
        }
        : {}),
    }
    : null;

  return {
    ok: true,
    state: next,
    binding: clone(binding),
    composedPrompt: composed.composedPrompt,
    shot: shotOut,
  };
}

/**
 * Rich initial demo wardrobe data for immediate showcase & offline file:// mode.
 */
export function createDefaultDemoWardrobeState(projectId = 'default') {
  const t0 = '2026-12-26T08:00:00.000Z';
  const t1 = '2026-12-26T09:15:00.000Z';
  const t2 = '2026-12-26T10:00:00.000Z';

  return normalizeWardrobeState(
    {
      version: 1,
      projectId,
      characters: {
        char_linwan: {
          characterId: 'char_linwan',
          name: '林晚',
          role: '女主 · 悬疑记者',
          avatarHint: '25岁东亚女性，清冷锐利',
          activeOutfitId: 'outfit_rain_trench',
          activeVersion: 2,
          traits: [
            { id: 't_tear_mole', label: '左眼泪痣', category: 'mark', promptTag: '左眼下方小巧泪痣', locked: true },
            { id: 't_bone_face', label: '清冷鹅蛋脸骨相', category: 'face', promptTag: '东亚女性清冷鹅蛋脸，高挺鼻梁，下颌线清晰', locked: true },
            { id: 't_skin_tone', label: '冷白皮', category: 'skin', promptTag: '自然冷白肤色，细腻皮肤纹理', locked: true },
            { id: 't_body_ratio', label: '纤细高挑身形', category: 'body', promptTag: '168cm 纤细高挑比例，肩颈线条利落', locked: true },
          ],
          outfits: [
            {
              outfitId: 'outfit_daily',
              name: '常服',
              tags: ['日常', '编辑部'],
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t0,
              updatedAt: t0,
              fields: {
                clothing: '米白色针织开衫内搭深灰高领衫，直筒深蓝牛仔裤',
                hair: '黑色中长直发低马尾，留少量碎发',
                accessories: '银色细框眼镜，皮质复古腕表',
                makeup: '清透伪素颜淡妆，豆沙色哑光唇釉',
                shoes: '棕色系带乐福鞋',
                palette: ['#E8E1D5', '#3B4252', '#2B3A67'],
                extraPrompt: '日常新闻编辑部通勤感，衣料自然褶皱',
              },
              history: [
                {
                  version: 1,
                  note: '初版日常通勤造型',
                  createdAt: t0,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '米白色针织开衫内搭深灰高领衫，直筒深蓝牛仔裤',
                    hair: '黑色中长直发低马尾，留少量碎发',
                    accessories: '银色细框眼镜，皮质复古腕表',
                    makeup: '清透伪素颜淡妆，豆沙色哑光唇釉',
                    shoes: '棕色系带乐福鞋',
                    palette: ['#E8E1D5', '#3B4252', '#2B3A67'],
                    extraPrompt: '日常新闻编辑部通勤感，衣料自然褶皱',
                  },
                  summary: '米白色针织开衫内搭深灰高领衫 · 色调:#E8E1D5/#3B4252',
                },
              ],
            },
            {
              outfitId: 'outfit_rain_trench',
              name: '雨夜风衣',
              tags: ['夜戏', '主线'],
              currentVersion: 2,
              latestVersion: 2,
              createdAt: t0,
              updatedAt: t2,
              fields: {
                clothing: '深炭灰防水双排扣长款风衣，内搭黑色高领针织，雨湿肩部反光',
                hair: '微湿黑色中长发披肩，发尾贴脸颊',
                accessories: '银色耳骨夹，黑色皮质斜挎采访包，透明长柄伞',
                makeup: '冷调电影妆，眼尾微晕染',
                shoes: '黑色切尔西防水短靴',
                palette: ['#1F242D', '#4A5568', '#94A3B8'],
                extraPrompt: '霓虹雨夜质感，布料被雨水打湿略微深色化',
              },
              history: [
                {
                  version: 1,
                  note: '初版雨夜风衣（偏浅灰）',
                  createdAt: t0,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '卡其灰长款风衣，内搭黑色高领针织',
                    hair: '黑色中长发披肩',
                    accessories: '黑色皮质斜挎采访包',
                    makeup: '自然淡妆',
                    shoes: '黑色短靴',
                    palette: ['#6B7280', '#1F2937'],
                    extraPrompt: '雨夜街头氛围',
                  },
                  summary: '卡其灰长款风衣，内搭黑色高领针织 · 色调:#6B7280/#1F2937',
                },
                {
                  version: 2,
                  note: '深化炭灰风衣并补充湿发与透明伞',
                  createdAt: t2,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '深炭灰防水双排扣长款风衣，内搭黑色高领针织，雨湿肩部反光',
                    hair: '微湿黑色中长发披肩，发尾贴脸颊',
                    accessories: '银色耳骨夹，黑色皮质斜挎采访包，透明长柄伞',
                    makeup: '冷调电影妆，眼尾微晕染',
                    shoes: '黑色切尔西防水短靴',
                    palette: ['#1F242D', '#4A5568', '#94A3B8'],
                    extraPrompt: '霓虹雨夜质感，布料被雨水打湿略微深色化',
                  },
                  summary: '深炭灰防水双排扣长款风衣 · 湿发 · 透明伞',
                },
              ],
            },
            {
              outfitId: 'outfit_gala_dress',
              name: '晚宴礼服',
              tags: ['晚宴', '反转'],
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t1,
              updatedAt: t1,
              fields: {
                clothing: '酒红色丝绒露肩修身长礼服，高开叉设计',
                hair: '优雅低盘发，两侧留S型法式刘海',
                accessories: '碎钻水滴耳坠，黑色丝绒手拿包',
                makeup: '复古红唇，微光大地眼影',
                shoes: '香槟金细带高跟凉鞋',
                palette: ['#5C162E', '#D4AF37', '#111827'],
                extraPrompt: '高级晚宴丝绒光泽与暗调奢华氛围',
              },
              history: [
                {
                  version: 1,
                  note: '初版酒红丝绒晚宴装',
                  createdAt: t1,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '酒红色丝绒露肩修身长礼服，高开叉设计',
                    hair: '优雅低盘发，两侧留S型法式刘海',
                    accessories: '碎钻水滴耳坠，黑色丝绒手拿包',
                    makeup: '复古红唇，微光大地眼影',
                    shoes: '香槟金细带高跟凉鞋',
                    palette: ['#5C162E', '#D4AF37', '#111827'],
                    extraPrompt: '高级晚宴丝绒光泽与暗调奢华氛围',
                  },
                  summary: '酒红色丝绒露肩修身长礼服 · 色调:#5C162E/#D4AF37',
                },
              ],
            },
          ],
          updatedAt: t2,
        },
        char_shenyan: {
          characterId: 'char_shenyan',
          name: '沈砚',
          role: '男主 · 刑警顾问',
          avatarHint: '29岁东亚男性，冷峻克制',
          activeOutfitId: 'outfit_suit_black',
          activeVersion: 1,
          traits: [
            { id: 't_brow_scar', label: '右眉骨浅疤', category: 'mark', promptTag: '右眉骨处一道细长浅疤', locked: true },
            { id: 't_jawline', label: '硬朗下颌骨相', category: 'face', promptTag: '29岁东亚男性，立体眉骨，冷峻利落下颌线', locked: true },
            { id: 't_tall_frame', label: '宽肩修长身形', category: 'body', promptTag: '185cm 宽肩窄腰精干身形', locked: true },
          ],
          outfits: [
            {
              outfitId: 'outfit_suit_black',
              name: '黑色西装',
              tags: ['正式', '审讯'],
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t0,
              updatedAt: t0,
              fields: {
                clothing: '剪裁合体的纯黑羊毛西装外套，炭灰衬衫解开第一颗扣子',
                hair: '利落黑色短碎发，额角微露',
                accessories: '钛金属机械腕表',
                makeup: '干净无妆感，轻微青茬下巴',
                shoes: '黑色牛津皮鞋',
                palette: ['#0F172A', '#334155', '#CBD5E1'],
                extraPrompt: '克制冷峻的现代都市刑侦质感',
              },
              history: [
                {
                  version: 1,
                  note: '初版黑色西装造型',
                  createdAt: t0,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '剪裁合体的纯黑羊毛西装外套，炭灰衬衫解开第一颗扣子',
                    hair: '利落黑色短碎发，额角微露',
                    accessories: '钛金属机械腕表',
                    makeup: '干净无妆感，轻微青茬下巴',
                    shoes: '黑色牛津皮鞋',
                    palette: ['#0F172A', '#334155', '#CBD5E1'],
                    extraPrompt: '克制冷峻的现代都市刑侦质感',
                  },
                  summary: '纯黑羊毛西装外套 · 炭灰衬衫',
                },
              ],
            },
            {
              outfitId: 'outfit_battle_damaged',
              name: '战损装',
              tags: ['高潮', '动作'],
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t1,
              updatedAt: t1,
              fields: {
                clothing: '深色夹克肩部撕裂带灰尘，内搭白T恤渗出暗红血迹',
                hair: '凌乱汗湿黑色短发贴于额头',
                accessories: '左手手腕缠绕白色绷带',
                makeup: '颧骨擦伤与少量灰尘血污战损妆',
                shoes: '沾泥黑色战术靴',
                palette: ['#1C1917', '#7F1D1D', '#A8A29E'],
                extraPrompt: '高强度追逐搏斗后的真实疲惫与战损细节',
              },
              history: [
                {
                  version: 1,
                  note: '初版战损造型',
                  createdAt: t1,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '深色夹克肩部撕裂带灰尘，内搭白T恤渗出暗红血迹',
                    hair: '凌乱汗湿黑色短发贴于额头',
                    accessories: '左手手腕缠绕白色绷带',
                    makeup: '颧骨擦伤与少量灰尘血污战损妆',
                    shoes: '沾泥黑色战术靴',
                    palette: ['#1C1917', '#7F1D1D', '#A8A29E'],
                    extraPrompt: '高强度追逐搏斗后的真实疲惫与战损细节',
                  },
                  summary: '深色夹克肩部撕裂 · 战损擦伤妆',
                },
              ],
            },
          ],
          updatedAt: t1,
        },
      },
      shotBindings: {},
      updatedAt: t2,
    },
    projectId,
  );
}
